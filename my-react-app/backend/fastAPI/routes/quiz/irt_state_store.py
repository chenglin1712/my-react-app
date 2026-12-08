"""每位學習者的 IRT 學習模型（ability／user_errors／type_stats…）由【伺服器】持有（稽核 BE4-12／F14，
旗標 quiz_irt_server_state，預設關閉）。

旗標關閉時（原本的做法）：整份模型由前端從 users/{uid}.quiz_model 讀出、每題帶到 API、測驗結束再整份寫回。
問題：使用者能自改數字；兩個分頁同時作答，各自拿舊的模型算完再寫回，後寫的會蓋掉先寫的（lost update）。

旗標開啟時：
- 存在 Firestore `users/{uid}/quizIrtState/{族語}`（比照 rule_state_store 的 quizRuleState；firestore.rules 的
  預設拒絕規則已經擋住前端讀寫，只有 Admin SDK 能寫）；
- 每次作答在交易裡「讀取 → 套用這一題 → 寫回（revision 加一）」；revision 是版本號：交易提交時若文件已被
  別人改過（版本不同）就整個重算再試（樂觀鎖），兩個分頁同時作答兩題都會算進去，不會互相覆蓋；
- 去重鍵：附診斷 token 的句子填空用 token 裡的題目 nonce（伺服器簽發，換 attempt_id 重送也只算一次）；
  其他題型沒有伺服器簽發的題目憑證，只能用前端帶的 attempt_id（防網路重送，防不了刻意灌數字——
  那需要替每種題型都簽發 token，另案處理）。只保留最近 MAX_ATTEMPTS 筆；
- 第一次使用（伺服器還沒有這份文件）時，以 users/{uid}.quiz_model 的舊資料當起點（經 UserModelReq 驗證，
  不合格就從頭開始），之後就只用伺服器這份。

Firestore 沒設定時 get_store() 回傳 None，呼叫端要把它當成「無法更新」處理（不退回相信前端）。
"""
from __future__ import annotations

import copy
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Callable

from config import rule_skill_model as R

logger = logging.getLogger(__name__)

COLLECTION = "quizIrtState"
MODEL_VERSION = 1
MAX_ATTEMPTS = 1000              # 去重鍵（題目 nonce 或前端 attempt_id）保留筆數；正常使用 24 小時內遠低於此
ATTEMPT_RETENTION_SECONDS = 24 * 60 * 60
MAX_ATTEMPT_ID_LEN = 64
MAX_TRANSACTION_ATTEMPTS = 5
MAX_CAS_RETRIES = 20


class StoreError(Exception):
    """讀寫失敗（沒有可用的儲存、uid 不合法、Firestore 錯誤、版本衝突重試用完）。"""


@dataclass
class IrtState:
    model: dict = field(default_factory=dict)
    revision: int = 0
    attempts: dict = field(default_factory=dict)      # {attempt_id: 處理時間（epoch 秒）}


def sanitize_model(raw: object) -> dict:
    """用跟 API 請求同一套 schema（UserModelReq）驗證；不合格就從空白模型開始，不讓壞資料擋住測驗。"""
    from .schemas import UserModelReq
    if not isinstance(raw, dict):
        return UserModelReq().model_dump()
    try:
        return UserModelReq(**raw).model_dump()
    except Exception:
        logger.warning("stored IRT model failed validation; starting from an empty model")
        return UserModelReq().model_dump()


def state_from_doc(data: object) -> IrtState:
    if not isinstance(data, dict):
        return IrtState(sanitize_model(None))
    revision = data.get("revision")
    raw_attempts = data.get("attempts")
    attempts = ({a: t for a, t in raw_attempts.items()
                 if isinstance(a, str) and 0 < len(a) <= MAX_ATTEMPT_ID_LEN
                 and isinstance(t, (int, float)) and not isinstance(t, bool)}
                if isinstance(raw_attempts, dict) else {})
    return IrtState(sanitize_model(data.get("model")),
                    revision if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 0 else 0,
                    attempts)


def state_to_doc(state: IrtState) -> dict:
    return {"model": state.model, "revision": state.revision, "attempts": state.attempts, "modelVersion": MODEL_VERSION}


def _apply_to_state(state: IrtState, attempt_id: str | None, mutate: Callable[[dict], object],
                    now: float | None = None) -> tuple[bool, object]:
    """同一個 attempt_id 只套用一次；套用時 revision 加一。mutate 直接修改 state.model 並回傳摘要。"""
    if attempt_id is not None and (not isinstance(attempt_id, str) or not 0 < len(attempt_id) <= MAX_ATTEMPT_ID_LEN):
        raise StoreError("invalid attempt id")
    now = time.time() if now is None else now
    live = sorted(((a, t) for a, t in state.attempts.items() if t > now - ATTEMPT_RETENTION_SECONDS), key=lambda p: p[1])
    state.attempts = dict(live[-MAX_ATTEMPTS:])
    if attempt_id and attempt_id in state.attempts:
        return False, None
    result = mutate(state.model)
    if attempt_id:
        state.attempts[attempt_id] = now
        if len(state.attempts) > MAX_ATTEMPTS:
            oldest = min(state.attempts, key=state.attempts.get)
            del state.attempts[oldest]
    state.revision += 1
    return True, result


def _check_key(uid: str, tribe: str) -> None:
    if not uid or "/" in uid or len(uid) > 128 or tribe not in R.TRIBE_SLUGS:
        raise StoreError("invalid uid or tribe")


class MemoryStore:
    """測試與沒有 Firestore 時的行程內實作。刻意用「讀快照 → 在鎖外計算 → 提交時比對版本」的樂觀鎖，
    行為跟 Firestore 交易一樣：版本被別人改過就重算。legacy 模擬 users/{uid}.quiz_model。"""

    def __init__(self, legacy: dict | None = None):
        self._docs: dict[tuple[str, str], dict] = {}
        self._legacy = dict(legacy or {})
        self._lock = threading.Lock()
        self.conflicts = 0

    def _snapshot(self, uid: str, tribe: str) -> IrtState:
        with self._lock:
            doc = copy.deepcopy(self._docs.get((uid, tribe)))
            legacy = copy.deepcopy(self._legacy.get(uid))
        if doc is None:
            return IrtState(sanitize_model(legacy))
        return state_from_doc(doc)

    def load(self, uid: str, tribe: str) -> IrtState:
        _check_key(uid, tribe)
        return self._snapshot(uid, tribe)

    def apply(self, uid: str, tribe: str, attempt_id: str | None,
              mutate: Callable[[dict], object]) -> tuple[bool, object, IrtState]:
        _check_key(uid, tribe)
        for _ in range(MAX_CAS_RETRIES):
            state = self._snapshot(uid, tribe)
            base = state.revision
            applied, result = _apply_to_state(state, attempt_id, mutate)
            if not applied:
                return False, None, state
            with self._lock:
                current = self._docs.get((uid, tribe))
                current_rev = state_from_doc(current).revision if current is not None else 0
                if current_rev == base:
                    self._docs[(uid, tribe)] = copy.deepcopy(state_to_doc(state))
                    return True, result, state
                self.conflicts += 1
        raise StoreError("too many concurrent updates")

    def delete(self, uid: str) -> None:
        with self._lock:
            for key in [k for k in self._docs if k[0] == uid]:
                del self._docs[key]


class FirestoreStore:
    def __init__(self, client=None):
        self._client = client

    def _db(self):
        if self._client is None:
            from firebase_admin import firestore
            self._client = firestore.client()
        return self._client

    def _ref(self, uid: str, tribe: str):
        return self._db().collection("users").document(uid).collection(COLLECTION).document(tribe)

    def _legacy_ref(self, uid: str):
        return self._db().collection("users").document(uid)

    def _state(self, snap, legacy_snap) -> IrtState:
        if snap.exists:
            return state_from_doc(snap.to_dict())
        legacy = legacy_snap.to_dict() if legacy_snap is not None and legacy_snap.exists else None
        return IrtState(sanitize_model((legacy or {}).get("quiz_model")))

    def load(self, uid: str, tribe: str) -> IrtState:
        _check_key(uid, tribe)
        try:
            snap = self._ref(uid, tribe).get()
            legacy = None if snap.exists else self._legacy_ref(uid).get()
            return self._state(snap, legacy)
        except StoreError:
            raise
        except Exception as exc:
            raise StoreError(f"firestore read failed: {exc}") from exc

    def apply(self, uid: str, tribe: str, attempt_id: str | None,
              mutate: Callable[[dict], object]) -> tuple[bool, object, IrtState]:
        _check_key(uid, tribe)
        try:
            from google.cloud import firestore as gc_firestore
            ref = self._ref(uid, tribe)
            legacy_ref = self._legacy_ref(uid)

            @gc_firestore.transactional
            def run(transaction):
                snap = ref.get(transaction=transaction)
                legacy = None if snap.exists else legacy_ref.get(transaction=transaction)
                state = self._state(snap, legacy)
                applied, result = _apply_to_state(state, attempt_id, mutate)
                if applied:
                    transaction.set(ref, state_to_doc(state))
                return applied, result, state

            # Firestore 交易本身就是樂觀鎖：提交時讀過的文件被改過就整段重跑（最多 MAX_TRANSACTION_ATTEMPTS 次），
            # mutate 每次都拿到新讀的模型，不會丟掉別的分頁剛寫入的那一題。
            return run(self._db().transaction(max_attempts=MAX_TRANSACTION_ATTEMPTS))
        except StoreError:
            raise
        except Exception as exc:
            raise StoreError(f"firestore transaction failed: {exc}") from exc


_override = None
_firestore_store: FirestoreStore | None = None
_lock = threading.Lock()


def set_store_for_tests(store) -> None:
    global _override
    _override = store


def get_store():
    global _firestore_store
    if _override is not None:
        return _override
    if _firestore_store is not None:
        return _firestore_store
    with _lock:
        if _firestore_store is None:
            try:
                from config.firebase_init import ensure_firebase_initialized
                ensure_firebase_initialized()
                _firestore_store = FirestoreStore()
            except Exception:
                logger.warning("IRT state store unavailable (Firestore not configured)", exc_info=False)
                return None
    return _firestore_store
