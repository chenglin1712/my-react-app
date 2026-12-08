"""適性測驗端點——薄薄一層路由組裝，實際邏輯都在 irt.py（超參數與計算
公式）、repository.py（詞彙資料存取）、generator.py（出題邏輯）。也在這裡
掛上 ..pronunciation 的 /compare_audio/ 端點，讓對外 URL 維持跟拆分前
一樣的 /api/v1/quiz/compare_audio/（見 main.py 的 include_router）。"""
import logging
import random

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from config import rule_skill_model as R
from fastAPI import rate_limit_config
from fastAPI.rate_limit import limiter
from config.tribes import TRIBE_IDS, TRIBES
from dictionary_db.connect import get_db

from .. import auth, pronunciation
from . import distractors, flags, irt
from . import answer_flow, irt_state_store, research_events, rule_state_store
from . import diagnosis as quiz_diagnosis
from .generator import (
    TokenOptions,
    _CandidatePicker,
    _build_user_model,
    _compute_avg_time,
    _generate_sentence_fill_questions,
    _generate_sentence_order_questions,
    _generate_word_match_questions,
    _generate_word_translate_questions,
    _score_candidates,
)
from .irt import (
    _compute_type_counts,
    _refresh_irt_config_if_stale,
    compute_Dq_and_bw,
    compute_P_theta,
    compute_smoothed_error_rate,
    normalized_freq_map_for,
    update_theta,
)
from .repository import load_all_words, warm_cache
from . import rule_selection
from .rule_selection import RulePolicy
from .schemas import (
    GenerateQuizResponse,
    QuizQuestion,
    SubmitAnswerFrontendReq,
    SubmitAnswerResp,
    UserModelReq,
)

logger = logging.getLogger(__name__)
router = APIRouter()
_TRIBE_BY_SLUG = {t.slug: t for t in TRIBES}
router.include_router(pronunciation.router)


def _ability_prediction(user_model: dict, word_name: str, qtype: str, fprime: float) -> float:
    """目前單一能力值（IRT）對「這位使用者答對這一題」的預測，只用作答【之前】的統計。"""
    ue = (user_model.get("user_errors") or {}).get(word_name) or {}
    stats = (user_model.get("type_stats") or {}).get(qtype) or {}
    dw = compute_smoothed_error_rate(ue.get("errors", 0), ue.get("attempts", 0))
    dt = compute_smoothed_error_rate(stats.get("e", 0), stats.get("n", 0))
    _, bw = compute_Dq_and_bw(dw, dt, fprime)
    return compute_P_theta(user_model.get("ability", 0.5), bw, irt.TYPE_AQ.get(qtype, 1.0), irt.DEFAULT_GUESS)


_warned_missing_secret = False


def _token_options(tribe: str, uid: str):
    """診斷 token 的出題選項。旗標關閉回傳 None；旗標開了卻沒有可用的密鑰（QUIZ_TOKEN_SECRET 沒設定或太弱）
    也回傳 None（出題照常，只是沒有詞素診斷），並記一次警告，讓維運人員知道為什麼旗標開了卻沒有效果。"""
    global _warned_missing_secret
    if not flags.enabled(flags.DIAGNOSIS):
        return None
    if quiz_diagnosis.signing_secret() is None:
        if not _warned_missing_secret:
            _warned_missing_secret = True
            logger.warning("quiz_morphology_diagnosis 已開啟，但 QUIZ_TOKEN_SECRET 沒設定或不合格（至少 32 個字元），"
                           "句子填空題不會附診斷 token")
        return None
    return TokenOptions(tribe, uid)


def _rule_policy(source, tribe: str, uid: str, focus_rule: str | None = None):
    """適性選題：旗標開、有干擾項來源、而且讀得到這位使用者的規則熟練度才啟用；任何一項不成立就是 None
    （照原本的難度排序出題）。focus_rule 有給（結果頁的「練這條」）時，改成優先挑測得到那條規則的詞。"""
    if source is None or not uid or not flags.enabled(flags.ADAPTIVE):
        return None
    try:
        store = rule_state_store.get_store()
        if store is None:
            return None
        skills = store.load(uid, tribe).skills
        # 格式不對、或不是這個族語的規則 ID 就當作沒指定（不讓亂填的值觸發一整輪無效掃描）
        parsed = R.parse_rule_id(focus_rule) if focus_rule else None
        if parsed and parsed[0] == tribe:
            return rule_selection.FocusRulePolicy(source.kit, tribe, skills, focus_rule)
        return RulePolicy(source.kit, tribe, skills)
    except Exception:
        logger.exception("quiz rule policy setup failed")
        return None


# ----------------------------
# API: 產生 quiz
# ----------------------------
@router.post("/generate_quiz_frontend", response_model=GenerateQuizResponse)
@limiter.limit(lambda: rate_limit_config.get_configured_rate("quiz_generate", "30/minute"))  # 稽核 BE4-05：每次出題都對全詞庫評分
def generate_quiz_frontend(
    request: Request,
    user_data: UserModelReq = Body(...),
    tribe: str = Query(default="tayal"),
    focus_rule: str | None = Query(default=None, max_length=200),
    db: Session = Depends(get_db),
    user: dict = Depends(auth.verify_firebase_token),
):
    # 沒被下面明確攔截的例外交給 main.py 的全域 Exception handler 處理
    # （P4 review BE-28，說明見 vision.py analyze_image()）。
    _refresh_irt_config_if_stale()
    tribe_id = TRIBE_IDS.get(tribe)
    if not tribe_id:
        raise HTTPException(status_code=400, detail=f"不支援的族語：{tribe}")
    all_words = load_all_words(db, tribe_id)
    if not all_words:
        raise HTTPException(status_code=500, detail="No words in DB")

    uid = (user or {}).get("uid", "")
    server_owned = flags.enabled(flags.IRT_SERVER_STATE)
    user_model = _build_user_model(_server_model(uid, tribe) if server_owned else user_data.model_dump())
    fprime_map = normalized_freq_map_for(tribe_id, all_words)
    t_avg_all = _compute_avg_time(user_model)
    theta = user_model.get("ability", 0.5)

    candidates_sorted = _score_candidates(all_words, user_model, theta, t_avg_all, fprime_map)
    type_count = _compute_type_counts(theta)
    picker = _CandidatePicker(candidates_sorted)

    generated = []
    generated += _generate_word_translate_questions(picker, all_words, theta, type_count["wordTranslate"])
    generated += _generate_word_match_questions(picker, type_count["wordMatch"])
    fill_source = distractors.source_for(db, _TRIBE_BY_SLUG[tribe])
    token_options = _token_options(tribe, uid)
    generated += _generate_sentence_fill_questions(
        picker, all_words, type_count["sentenceFill"],
        distractor_source=fill_source,
        token_options=token_options,
        rule_policy=_rule_policy(fill_source, tribe, uid, focus_rule),
        # 稽核 BE4-11：只在旗標開而且有 token 時（伺服器能依 token 判分）才不附正解；預設參數維持舊行為
        **({"hide_answer": True} if token_options is not None and answer_flow.hide_answers_enabled() else {}),
    )
    generated += _generate_sentence_order_questions(picker, all_words, type_count["sentenceOrder"])

    random.shuffle(generated)
    qlist = [QuizQuestion(id=q["id"], type=q["type"], payload=q["payload"],
                          difficulty=q.get("difficulty"), meta=q.get("meta"))
             for q in generated[:irt.TOTAL_QUESTIONS]]
    return {"questions": qlist, "model_owner": "server" if server_owned else None}


def _server_model(uid: str, tribe: str) -> dict:
    """出題用：讀伺服器持有的 IRT 模型（忽略請求本文）。讀不到就用空白模型出題（只影響難度排序），不退回相信前端。"""
    try:
        store = irt_state_store.get_store()
        if store is not None and uid:
            return store.load(uid, tribe).model
    except Exception:
        logger.exception("quiz IRT state load failed")
    return irt_state_store.sanitize_model(None)


def _apply_irt(user_model: dict, answer: dict, word_name: str, t: str, fprime: float) -> dict:
    """把這一題套用到 IRT 模型（就地修改 user_model），回傳 {pred_ability, ability_before, theta_new}。
    旗標關閉時套用在請求帶來的模型上；開啟時在伺服器交易裡套用在伺服器那份上（交易重試時會重跑，必須沒有副作用）。"""
    # 研究事件要的「作答前預測」：必須在下面更新 type_stats／user_errors【之前】，用尚未包含這一題的統計算出來；
    # 下面計算 theta 用的 Ptheta 是更新之後的統計，含有這題的答案，不能拿來當前瞻預測。
    pred_ability = _ability_prediction(user_model, word_name, t, fprime)
    type_stats = user_model.get("type_stats", {})
    user_errors = user_model.get("user_errors", {})

    # 更新 type_stats
    if t not in type_stats: type_stats[t] = {"e":0,"n":0}
    type_stats[t]["n"] += 1
    if not answer.get("correct"): type_stats[t]["e"] += 1

    # 更新 user_errors
    ue = user_errors.get(word_name, {"attempts":0,"errors":0,"recent_results":[],"recent_times":[],"avg_time":0.0})
    ue["attempts"] += 1
    if not answer.get("correct"): ue["errors"] += 1
    # 只保留最近 5 筆：用切片取尾端，不用 list.pop(0)（頭部刪除要搬動其餘元素）。
    ue["recent_results"] = (ue["recent_results"] + [0 if answer.get("correct") else 1])[-5:]
    ue["recent_times"] = (ue["recent_times"] + [answer.get("time_spent",0.0)])[-5:]
    ue["avg_time"] = sum(ue["recent_times"])/len(ue["recent_times"])
    user_errors[word_name] = ue

    # 計算 theta
    e_w, n_w = ue["errors"], ue["attempts"]
    Dw = compute_smoothed_error_rate(e_w,n_w)
    Dt = compute_smoothed_error_rate(type_stats.get(t,{}).get("e",0), type_stats.get(t,{}).get("n",0))
    Dq, bw = compute_Dq_and_bw(Dw, Dt, fprime)
    a_q = irt.TYPE_AQ.get(t,1.0)
    current_theta = user_model.get("ability",0.5)
    Ptheta = compute_P_theta(current_theta, bw, a_q, irt.DEFAULT_GUESS)
    theta_new = update_theta(current_theta, answer.get("correct"), Ptheta, irt.LEARNING_RATE)
    user_model["ability"] = theta_new
    user_model["type_stats"] = type_stats
    user_model["user_errors"] = user_errors
    return {"pred_ability": pred_ability, "ability_before": current_theta, "theta_new": theta_new}

# ----------------------------
# API: submit answer
# ----------------------------
@router.post("/submit_answer_frontend", response_model=SubmitAnswerResp)
@limiter.limit(lambda: rate_limit_config.get_configured_rate("quiz_submit_answer", "120/minute"))
def submit_answer_frontend(
    request: Request,
    body: SubmitAnswerFrontendReq = Body(...),
    tribe: str = Query(default="tayal"),
    db: Session = Depends(get_db),
    user: dict = Depends(auth.verify_firebase_token),
):
    # 沒被下面明確攔截的例外交給 main.py 的全域 Exception handler 處理
    # （P4 review BE-28，說明見 vision.py analyze_image()）。
    _refresh_irt_config_if_stale()
    tribe_id = TRIBE_IDS.get(tribe)
    if not tribe_id:
        raise HTTPException(status_code=400, detail=f"不支援的族語：{tribe}")
    answer = body.answer.model_dump()
    uid = (user or {}).get("uid", "")

    # 稽核 BE4-11：題目沒附正解（規則熟練度旗標開啟）時由伺服器依 token 判分；token 驗證過才有 graded，
    # 前端看不到目標詞，word_name 以 token 裡的為準。旗標關閉或不是這種題目時是 None，一切照舊。
    graded = answer_flow.reveal_for(answer, tribe, uid)
    if graded is not None:
        answer["word_name"] = graded["answer"]
        answer["correct"] = graded["correct"]

    word_name = answer.get("word_name")
    if not word_name:
        raise HTTPException(status_code=400, detail="word_name required")

    # 詞素診斷（加分功能，旗標關閉或出錯時是 None）。token 驗證過時，答對與否以伺服器依 token 判斷的為準，
    # 避免前端自報的 correct 讓 IRT 與詞素診斷互相矛盾。
    tribe_obj = _TRIBE_BY_SLUG[tribe]
    diagnosis = answer_flow.prepare(db, tribe_obj, answer, uid)
    answer["correct"] = answer_flow.authoritative_correct(diagnosis, answer.get("correct"))
    t = answer.get("question_type")

    all_words = load_all_words(db, tribe_id)
    fprime = normalized_freq_map_for(tribe_id, all_words).get(word_name, 0.0)

    server_owned = flags.enabled(flags.IRT_SERVER_STATE)
    if server_owned:
        # 稽核 BE4-12：忽略請求本文的 user_data，在伺服器交易裡讀取、套用、寫回（版本號樂觀鎖，多分頁不丟更新）。
        user_model, irt_result = _apply_irt_on_server(uid, tribe, answer, word_name, t, fprime)
    else:
        user_model = body.user_data.model_dump()
        irt_result = _apply_irt(user_model, answer, word_name, t, fprime)

    # 規則熟練度由伺服器持有並以交易更新（不經前端），再經同意才記錄研究事件；兩者都不影響上面的 IRT 結果。
    # 研究事件在熟練度交易提交後於同一個背景工作裡寫入（稽核 BE4-10，見 answer_flow.update_and_record）。
    rule_update = answer_flow.update_and_record(diagnosis, tribe, uid, answer, pred_ability=irt_result["pred_ability"],
                                                ability_before=irt_result["ability_before"])

    user_errors = user_model.get("user_errors", {})
    return {"new_theta": irt_result["theta_new"],
            "updated_user_errors": {word_name: user_errors.get(word_name, {})}, "user_model": user_model,
            "diagnosis": diagnosis.as_dict() if diagnosis else None, "rule_update": rule_update,
            "graded": graded, "model_owner": "server" if server_owned else None}


def _apply_irt_on_server(uid: str, tribe: str, answer: dict, word_name: str, t: str, fprime: float):
    store = irt_state_store.get_store()
    if store is None or not uid:
        raise HTTPException(status_code=503, detail="學習模型暫時無法更新，請稍後再試")
    try:
        applied, result, state = store.apply(uid, tribe, answer_flow.dedupe_key(answer, tribe, uid),
                                             lambda model: _apply_irt(model, answer, word_name, t, fprime))
    except irt_state_store.StoreError:
        logger.exception("quiz IRT state update failed")
        raise HTTPException(status_code=503, detail="學習模型暫時無法更新，請稍後再試")
    model = state.model
    if not applied:
        # 同一次作答（attempt_id）重送：不再計入，回傳目前的模型
        ability = model.get("ability", 0.5)
        result = {"pred_ability": _ability_prediction(model, word_name, t, fprime), "ability_before": ability,
                  "theta_new": ability}
    return model, result


# ----------------------------
# API: 詞素學習的研究資料同意、規則熟練度摘要
# ----------------------------
class ResearchConsentReq(BaseModel):
    granted: bool


@router.get("/research_consent")
@limiter.limit(lambda: rate_limit_config.get_configured_rate("quiz_research_consent_get", "60/minute"))
def get_research_consent(request: Request, user: dict = Depends(auth.verify_firebase_token)):
    """這位使用者目前有沒有同意（目前版本的）研究資料說明；enabled 是這個功能對外有沒有開放。"""
    state = research_events.consent_state((user or {}).get("uid", ""))
    state["enabled"] = flags.enabled(flags.EVENTS)
    return state


@router.put("/research_consent")
@limiter.limit(lambda: rate_limit_config.get_configured_rate("quiz_research_consent_put", "10/minute"))
def put_research_consent(request: Request, body: ResearchConsentReq, user: dict = Depends(auth.verify_firebase_token)):
    """同意或撤回；撤回會一併刪除這位使用者已記錄的全部事件。功能不可用時回 503，不假裝成功。"""
    try:
        state = research_events.set_consent((user or {}).get("uid", ""), body.granted)
    except research_events.ResearchUnavailable:
        raise HTTPException(status_code=503, detail="研究資料記錄目前無法使用，請稍後再試")
    state["enabled"] = flags.enabled(flags.EVENTS)
    return state


@router.get("/rule_summary")
@limiter.limit(lambda: rate_limit_config.get_configured_rate("quiz_rule_summary", "60/minute"))
def get_rule_summary(request: Request, tribe: str = Query(default="tayal"), user: dict = Depends(auth.verify_firebase_token)):
    """測驗結束頁用：待加強的規則（資料足夠才列）與常見混淆。旗標關閉或狀態儲存不可用時 available=False。"""
    if tribe not in TRIBE_IDS:
        raise HTTPException(status_code=400, detail=f"不支援的族語：{tribe}")
    uid = (user or {}).get("uid", "")
    try:
        store = rule_state_store.get_store()
        if not uid or store is None or not flags.enabled(flags.SKILL_UPDATE):
            return {"available": False}
        return {"available": True, **rule_state_store.summarize(store.load(uid, tribe))}
    except Exception:
        logger.exception("quiz rule summary failed")
        return {"available": False}
