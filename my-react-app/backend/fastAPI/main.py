import logging
import logging.config
import os
import random
import threading
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from .routes import crawler, vision, dictionary, quiz, listening, sentence, auth, internal, translation, morphology, features
from .routes.pronunciation import model as pronunciation_model
from .routes.quiz import deadline as quiz_deadline
from dictionary_db.connect import SessionLocal
from .rate_limit import limiter
from .routes.dictionary import access as dictionary_access
from . import background_refresh, feature_flags
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from config.llm import get_usage_recorder, set_usage_recorder
from config.logging import get_logging_config
from .ai_usage_events import record_ai_usage
from config.sentry_init import init_sentry
from config.cors import get_allowed_origins
from config.debug_flag import is_debug
from config.internal_api import secret_problem

load_dotenv()

# 結構化 JSON log + rotation（見 config/logging.py），Django 端共用同一套設定
# （core/settings.py 的 LOGGING）。原本只有 run_fastapi.py 這個本機開發用的
# 啟動腳本會呼叫，正式環境直接用 `uvicorn fastAPI.main:app` 啟動時從未套用，
# 等於正式環境的 FastAPI log 全部落回 uvicorn 預設的純文字輸出（沒有 JSON
# 格式、沒有 rotation）。搬到這裡讓 main.py 本身在任何啟動方式下都會套用。
logging.config.dictConfig(get_logging_config("fastapi.log"))

logger = logging.getLogger(__name__)

# 錯誤追蹤／告警（選用，設定 SENTRY_DSN 後才會啟用）。共用邏輯見
# config/sentry_init.py（Django 端 core/settings.py 呼叫同一個函式）。
def _fastapi_sentry_integrations():
    from sentry_sdk.integrations.starlette import StarletteIntegration
    from sentry_sdk.integrations.fastapi import FastApiIntegration
    return [StarletteIntegration(), FastApiIntegration()]


init_sentry(_fastapi_sentry_integrations)


# 部署時同時起多個 instance／worker（rolling deploy、或單純多開幾個
# uvicorn worker），全部在同一瞬間對辭典 DB 做全表掃描，會疊加成一次尖峰
# 負載。listening/sentence/quiz/dictionary 這四個快取都是 process-local
# 的純 Python 記憶體結構（見各自 warm_cache() 的實作），不是跨 process
# 共用的快取，沒辦法真的做到「只熱一次」——每個 process 本來就需要自己那份
# 記憶體副本。能做、且不需要引入共享快取／協調服務這種更大架構改動的，是
# 加一點隨機延遲把「大家幾乎同時熱」錯開成「大家在一個小時間窗內分散著
# 熱」，降低尖峰負載（P4 review BE-24）。0 代表關閉 jitter（例如本機開發
# 單一 process 時不需要）。
_WARM_CACHE_JITTER_MAX_SECONDS = float(os.getenv("WARM_CACHE_JITTER_MAX_SECONDS", "5"))

# 發音比對用的 wav2vec2 模型原本是第一次請求才懶載入（下載權重 + 初始化），第一位
# 使用者要等很久，模型下載失敗時 /ready 也照樣回 200。PRELOAD_PRONUNCIATION_MODEL=true
# 時改成啟動時在背景預熱就載入，並讓 /ready 把「模型載入成功」納入就緒條件。
# 預設關閉：本機開發、測試不會因此去下載數百 MB 的權重；正式環境在
# docker-compose.prod.yml 打開。
_PRELOAD_PRONUNCIATION_MODEL = os.getenv("PRELOAD_PRONUNCIATION_MODEL", "false").lower() == "true"

# 預載失敗時的有限次數重試（退避：2、4 秒…）。暫時性的失敗（讀檔偶發錯誤、記憶體壓力）
# 不該讓 /ready 永久回 503，否則部署會被判失敗並回滾；真的壞掉（權重檔損毀）重試幾次仍會
# 失敗，/ready 維持 503，部署照樣會被擋下，這是我們要的。
_PRELOAD_ATTEMPTS = 3
_PRELOAD_BACKOFF_SECONDS = 2.0


def _preload_pronunciation_model() -> bool:
    """載入發音比對模型；成功回 True，重試用盡仍失敗回 False。"""
    for attempt in range(1, _PRELOAD_ATTEMPTS + 1):
        try:
            pronunciation_model.get_wav2vec2()
            return True
        except Exception:
            logger.exception("發音比對模型預載失敗（第 %d／%d 次）", attempt, _PRELOAD_ATTEMPTS)
            if attempt < _PRELOAD_ATTEMPTS:
                time.sleep(_PRELOAD_BACKOFF_SECONDS * attempt)
    logger.error("發音比對模型預載重試用盡，/ready 會維持 503")
    return False


def _warm_caches(app: FastAPI):
    """listening/sentence/quiz/dictionary 都用「第一次請求時全表掃描一次、之後吃快取」的策略，
    在背景執行緒預先跑一次，讓全表掃描的成本落在部署當下，
    而不是留給部署後第一批使用者的請求承擔。
    每個快取各自 try/except，避免其中一個失敗就連帶讓後面的快取都沒被預熱到。

    完成後（不管每個快取各自成功或失敗）把 app.state.caches_warm 設成
    True，給 /ready 讀取——/health 只代表「process 活著、能回應 HTTP」
    （liveness），不代表關鍵資料已經預熱完成；冷啟動當下如果 load balancer
    只看 /health 就開始導流量，最早幾個使用者請求仍然會撞上未預熱的全表
    掃描慢路徑。/ready 讓 load balancer 可以選擇在這段期間暫緩導流量進來
    （readiness，見規劃文件 P4 review BE-24）。"""
    if _WARM_CACHE_JITTER_MAX_SECONDS > 0:
        time.sleep(random.uniform(0, _WARM_CACHE_JITTER_MAX_SECONDS))

    # 稽核 BE4-06／16：會花錢的旗標在第一次成功載入前一律視為關閉，這裡在背景預熱執行緒先同步讀一次，
    # 縮短重啟後翻譯回 403 的空窗（沒有設定資料庫時什麼都不做）。
    try:
        feature_flags.preload()
    except Exception:
        logger.exception("FeatureFlag 預載失敗，之後由背景更新補上")

    ok_caches = {}
    db = SessionLocal()
    try:
        for name, warm in (
            ("listening", listening.warm_cache),
            ("sentence", sentence.warm_cache),
            ("quiz", quiz.warm_cache),
            ("dictionary", dictionary.warm_cache),
        ):
            try:
                warm(db)
                ok_caches[name] = True
            except Exception:
                ok_caches[name] = False
                logger.exception("%s 快取預熱失敗", name)
                # 四個預熱共用同一個 Session：Postgres 的交易一旦出錯就進入 aborted 狀態，不 rollback 的話
                # 後面的快取會連帶失敗，/ready 因此永遠 503
                try:
                    db.rollback()
                except Exception:
                    logger.exception("預熱失敗後 rollback 也失敗")
    finally:
        db.close()
    # 稽核 BE4-15：「嘗試過預熱」不等於「資料庫連得上」。辭典與測驗是最核心的資料，至少要有一個成功才算就緒；
    # 兩個都失敗幾乎一定是資料庫連不上，這時 /ready 要回 503，部署的健康檢查才擋得住有問題的版本。
    app.state.caches_usable = ok_caches.get("dictionary", False) or ok_caches.get("quiz", False)

    if _PRELOAD_PRONUNCIATION_MODEL:
        app.state.pronunciation_model_ready = _preload_pronunciation_model()
    app.state.caches_warm = True


@asynccontextmanager
async def lifespan(app: FastAPI):
    # AI 用量紀錄：翻譯功能呼叫 Anthropic 的 token／延遲寫進同一張 AiUsageLog，
    # 後台「AI 用量」頁才看得到翻譯的費用（Django 端的註冊見 adminapi/apps.py）。
    # 放在啟動階段而不是模組載入時：config.llm 的記錄器是行程內的全域值，光是 import 這個模組
    # （例如 Django 的測試探索）就不該蓋掉別的服務註冊的版本。
    previous_usage_recorder = get_usage_recorder()
    set_usage_recorder(record_ai_usage)
    # 稽核 DEP-7：內部端點的密鑰太短時，端點會一律回 503；啟動時就大聲說，不要等到第一次呼叫失敗才有人發現
    secret_issue = secret_problem(os.getenv("INTERNAL_API_SECRET", ""))
    if secret_issue and not is_debug():
        logger.error("%s；/internal/* 端點會拒絕所有請求", secret_issue)
    app.state.caches_warm = False
    app.state.caches_usable = False
    app.state.pronunciation_model_ready = not _PRELOAD_PRONUNCIATION_MODEL
    # 稽核 BE4-06：設定快取（旗標、限流規則、遊戲參數）到期後的更新改在背景執行緒，請求路徑不再等資料庫或 Django。
    # 第一次請求時快取還是空的，會先用預設值回應並觸發背景載入。
    background_refresh.enable()
    # 旗標不依賴請求更新：閒置後的第一個請求不能被「資料陳舊」誤判成功能關閉（見 feature_flags.start_periodic_refresh）
    feature_flags.start_periodic_refresh()
    warm_thread = threading.Thread(target=_warm_caches, args=(app,), daemon=True)
    warm_thread.start()
    try:
        yield
    finally:
        # daemon thread 在 process 結束時會被直接砍掉，不需要（也不應該）
        # 卡住整個關閉流程等它跑完——_warm_caches() 全程唯讀，被砍掉不會留下
        # 沒收尾的寫入或半完成的資料，實際等待也幫不上忙（process 都要結束
        # 了，等完也沒有意義再繼續用這份快取）。這裡刻意不 join()：早期版本
        # 用 join(timeout=2) 阻塞關閉流程，結果讓每一次
        # `with TestClient(app):` 進出（測試套件裡非常頻繁）都多付出最多
        # 2 秒的關閉延遲，249 個 FastAPI 測試從 13 秒變成近 2 分鐘。只用
        # is_alive() 做非阻塞檢查＋記錄，一樣能在事後從 log 判斷某次啟動是
        # 不是根本沒預熱完就被關掉，不需要真的等它。
        if warm_thread.is_alive():
            logger.warning("服務關閉時快取預熱執行緒仍未完成，可能被中斷")
        # 詞素學習的背景工作（Firestore／Postgres 寫入）：不等卡住的外部呼叫，免得拖住關閉
        quiz_deadline.shutdown()
        set_usage_recorder(previous_usage_recorder)
        feature_flags.stop_periodic_refresh()
        background_refresh.disable()


# 互動式文件（/docs、/redoc）與 /openapi.json 會把所有端點、參數與內部欄位列給任何人看，
# 只在本機開發（DJANGO_DEBUG=True）開啟；正式環境一律關閉，這三個路徑直接 404。
def _docs_kwargs(debug: bool) -> dict:
    return {} if debug else {"docs_url": None, "redoc_url": None, "openapi_url": None}


app = FastAPI(lifespan=lifespan, **_docs_kwargs(is_debug()))

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
app.add_middleware(SlowAPIMiddleware)


@app.exception_handler(auth.GuestTokenError)
async def _guest_token_error_handler(request: Request, exc: auth.GuestTokenError):
    """訪客憑證不合格：401 加上機器可讀的 code，前端據此換領新憑證。其餘 HTTPException 維持 FastAPI 內建格式。"""
    return JSONResponse({"detail": exc.detail, "code": auth.GUEST_TOKEN_INVALID_CODE}, status_code=401)


@app.exception_handler(RequestValidationError)
async def _validation_error_handler(request: Request, exc: RequestValidationError):
    """請求驗證失敗一律回 422，格式維持 FastAPI 內建的 [{type, loc, msg}]。

    跟內建 handler 的差別：不把使用者送來的原始值（input）和內部的 ctx 一起回傳。
    內建 handler 會原樣回傳 input；請求裡有 NaN／Infinity 時，那個值轉不成合法的 JSON，
    本來該是 422 的回應自己炸成 500（稽核 F16）。前端只讀每一項的 msg（見 apiClient 的 extractMessage），
    不依賴 input；不回傳 input 也順便避免把使用者送來的內容原樣吐回去。"""
    errors = [{key: err[key] for key in ("type", "loc", "msg") if key in err} for err in exc.errors()]
    return JSONResponse({"detail": jsonable_encoder(errors)}, status_code=422)


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    """P4 review BE-28：vision.py／quiz/api.py／dictionary/search.py 原本
    各自在每個端點重複同一段「except Exception: log + 回傳通用 500」樣板。
    集中改成這一個全域 handler：端點不再需要自己包這段收尾，沒被端點內部
    明確攔截的例外一律落到這裡記 log、回傳通用訊息。

    HTTPException／RateLimitExceeded 不受影響——Starlette 比對 exception
    handler 時會依 exception 的 MRO 找最明確對應的那一個，這兩個各自有
    專屬 handler（FastAPI 內建的 HTTPException handler、上面剛註冊的
    RateLimitExceeded handler），永遠會比這裡的 Exception handler 先命中。"""
    logger.exception("未預期的例外：%s %s", request.method, request.url.path)
    return JSONResponse({"detail": "伺服器發生錯誤，請稍後再試"}, status_code=500)

# 允許的來源：讀取/預設值邏輯見 config/cors.py（跟 Django 端 core/settings.py
# 的 CORS_ALLOWED_ORIGINS 共用同一份，避免兩邊各自維護一份一模一樣的寫法）。
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_allowed_origins(),
    # 稽核 BE4-17：全站用 Authorization: Bearer 標頭驗證，不靠 cookie，不需要允許帶憑證的跨來源請求
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# /vision、/dictionary、/quiz、/listening、/sentence 會被呼叫付費 API（Google Vision）
# 或消耗運算資源（wav2vec2 語音比對、辭典全表查詢、題目生成全表掃描），一律要求登入才能呼叫。
# 例外：辭典的唯讀詞條查詢另外掛 public_router 開放訪客（稽核 FE3-01，見下方）。
_require_login = [Depends(auth.verify_firebase_token)]

app.include_router(crawler.router, prefix="/api/v1/crawler", dependencies=_require_login)
app.include_router(vision.router, prefix="/api/v1/vision", dependencies=_require_login)
app.include_router(dictionary.router, prefix="/api/v1/dictionary", dependencies=_require_login)
# 稽核 FE3-01：單詞查詢頁對訪客公開，唯讀的詞條查詢（/key/、/suggest/、/all/）允許未登入的訪客呼叫。
# 回應只有辭典公開資料；訪客依 IP 限流、額度比登入者保守（見 routes/dictionary/search.py）。
# 帶了登入憑證的請求仍照常驗證，驗證失敗回 401、不會降級成訪客（見 routes/dictionary/access.py）。
app.include_router(
    dictionary.public_router, prefix="/api/v1/dictionary",
    dependencies=[Depends(dictionary_access.verify_firebase_token_or_anonymous)],
)
app.include_router(quiz.router, prefix="/api/v1/quiz", dependencies=_require_login)
app.include_router(listening.router, prefix="/api/v1/listening", dependencies=_require_login)
app.include_router(sentence.router, prefix="/api/v1/sentence", dependencies=_require_login)
# 族語翻譯：跟上面幾個路由同理，會呼叫付費 LLM，要求登入才能呼叫。沒有
# warm_cache 要掛進 _warm_caches()——這個功能直接查 PostgreSQL 的 pg_trgm
# 索引，不維護任何應用層側索引（見 routes/translation/__init__.py 的說明）。
# 翻譯 router 額外允許「訪客試用」（C-2）：沒帶登入憑證且訪客旗標開啟時以訪客身分通過，
# 額度在 translate 端點內扣。
app.include_router(
    translation.router, prefix="/api/v1/translation",
    dependencies=[Depends(auth.verify_firebase_token_or_guest)],
)
# 訪客憑證核發：匿名可呼叫，所以不掛上面那個依賴；端點自己檢查旗標並限流（見 translation/guest_token.py）。
app.include_router(translation.guest_token_router, prefix="/api/v1/translation")
# 詞形分析：輸入一個詞形，回傳可能的詞根／切分／詞綴功能／例句與信心（見 routes/morphology/）。
# 分析器每族第一次用到時才建立並快取，不需要掛進啟動預熱。
app.include_router(morphology.router, prefix="/api/v1/morphology", dependencies=_require_login)
# 前端要知道的功能開關（雲端筆記同步等），唯讀、要求登入。
app.include_router(features.router, prefix="/api/v1/features", dependencies=_require_login)

# 服務對服務的內部端點（目前只有辭典快取失效通知）：刻意不掛 _require_login
# ——Django 呼叫端沒有使用者 Firebase token 可以附，改用共用密鑰驗證（見
# routes/internal.py 的 _check_internal_secret），也刻意掛在 /internal 而不是
# /api/v1，避免看起來像公開 API。
app.include_router(internal.router, prefix="/internal")


@app.get("/health")
def health_check():
    """存活探測（liveness probe）：process 活著、能回應 HTTP 就算通過，
    不代表關鍵資料（辭典/測驗/聽力/句型快取）已經預熱完成——要知道是不是
    真的「準備好承接流量」，見下面的 /ready（P4 review BE-24）。"""
    return {"status": "ok"}


@app.get("/ready")
def readiness_check():
    """就緒探測（readiness probe）：關鍵資料是否已經預熱完成，讓 load
    balancer 可以選擇在「process 活著但還沒真正準備好」的這段期間暫緩導
    流量進來，不需要讓冷啟動當下最早幾個使用者請求承擔全表掃描的延遲
    （P4 review BE-24）。不需要登入，跟 /health 同一種公開探測端點性質。"""
    ready = (
        getattr(app.state, "caches_warm", False)
        and getattr(app.state, "caches_usable", False)
        and getattr(app.state, "pronunciation_model_ready", True)
    )
    return JSONResponse({"ready": ready}, status_code=200 if ready else 503)


