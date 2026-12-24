"""Sentry 初始化，Django 與 FastAPI 共用。

原本 core/settings.py（Django）與 fastAPI/main.py（FastAPI）各自複製貼上一份
幾乎相同的 sentry_sdk.init(...)——dsn 讀取、environment 預設值邏輯、
traces_sample_rate、個資收集設定、LoggingIntegration 全部一樣，只有
框架專屬的 integrations（DjangoIntegration vs StarletteIntegration+
FastApiIntegration）不同。FastAPI 端原本的註解甚至寫著「與 Django 端
core/settings.py 同一套邏輯」，等於承認了這是重複——這裡統一成一份。
"""
import os
from typing import Callable, List

from config.debug_flag import is_debug

# sentry-sdk 3 移除了 send_default_pii，改用 data_collection，而且預設值收得比以前多
# （使用者身分、cookie、請求／回應內容、AI 對話內容、資料庫參數），這裡逐項關掉。
# 和原本 send_default_pii=False 的差異：請求內容（request body）原本會附上，現在不附（較嚴格，除錯時少一項資料）。
# cookie 不能照官方遷移指南用 denylist：舊版完全不送，denylist 只會遮掉名字符合的。
# 堆疊裡的區域變數一律不收（stack_frame_variables=False）：框架內部的 scope／request／body 變數裡有
# Authorization、cookie 與請求內容，上面那些欄位的開關擋不到，依名稱過濾也比對不到（ASGI 的 header 是一串 pair）。
# 代價是 Sentry 上只看得到出錯位置與原始碼前後幾行，看不到當下的變數值。
_DENY_PERSONAL = {"mode": "denylist", "terms": ["forwarded", "-ip", "remote-", "via", "-user"]}
DATA_COLLECTION = {
    "user_info": False,
    "http_bodies": [],
    "graphql": {"document": False, "variables": False},
    "gen_ai": {"inputs": False, "outputs": False},
    "mcp": {"inputs": False, "outputs": False},
    "database_query_data": False,
    "queues": False,
    "http_headers": {"request": _DENY_PERSONAL},
    "cookies": {"mode": "off"},
    "url_query_params": _DENY_PERSONAL,
    "stack_frame_variables": False,
}


def init_sentry(build_extra_integrations: Callable[[], List]) -> None:
    """SENTRY_DSN 沒設定時完全不做事（維持原行為）。build_extra_integrations
    是無參數 callable，回傳該框架專屬的 integrations 清單，只有在真的要初始化
    Sentry 時才會被呼叫，避免沒用到 Sentry 時也匯入框架專屬的 integration 模組。
    """
    dsn = os.getenv("SENTRY_DSN")
    if not dsn:
        return

    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration

    debug = is_debug()
    sentry_sdk.init(
        dsn=dsn,
        environment=os.getenv("SENTRY_ENVIRONMENT", "production" if not debug else "development"),
        integrations=[
            *build_extra_integrations(),
            # 結構化 log（config/logging.py）本來就會記錄的 ERROR 等級以上訊息，
            # 一併送一份到 Sentry 當成事件，不用另外在每個 view/端點補呼叫。
            # sentry-sdk 3 的參數名稱改了：breadcrumb_level 是舊的 level；新的 level 是 Sentry Logs，不使用。
            LoggingIntegration(breadcrumb_level=None, level=None, event_level="ERROR"),
        ],
        traces_sample_rate=float(os.getenv("SENTRY_TRACES_SAMPLE_RATE", "0")),
        data_collection=DATA_COLLECTION,
        # 3.x 預設改成 True（文字訊息事件也附堆疊），維持原本行為。
        attach_stacktrace=False,
    )
