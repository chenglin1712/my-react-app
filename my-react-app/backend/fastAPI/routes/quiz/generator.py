"""候選字排序後，怎麼組成四種題型（配對、翻譯、填空、排序）的出題邏輯。
依賴 repository.py 拿詞彙資料／快取好的釋義音檔，依賴 irt.py 算難度分數；
本身不做任何 DB 存取或 HTTP 呼叫。"""
import logging
import random
import secrets
from dataclasses import dataclass, replace
from typing import Dict, List

from . import diagnosis, irt, repository, rule_selection
from .irt import (
    compute_Bq,
    compute_Dq_and_bw,
    compute_P_theta,
    compute_delta_w,
    compute_score,
    compute_Tw,
    compute_smoothed_error_rate,
)
from .repository import _get_audio, _get_real_cn
from .schemas import WordDTO

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class TokenOptions:
    """出題時要不要替句子填空題附上診斷 token（見 diagnosis.py）。None＝不附。"""
    tribe: str
    uid: str = ""
    policy: str = diagnosis.POLICY_BASELINE


def _sample_others(all_words_list, exclude_names, k):
    """從詞庫裡不放回地隨機抽 k 個名字不在 exclude_names 的詞（不足 k 個就回傳全部符合的）。
    以前是先建出 N 個元素的新清單再整份洗牌、只取前 k 個，每題 O(N)；詞庫大時改成隨機取索引、
    遇到被排除或重複的就略過，期望 O(k)。被排除的詞很多（異常情況）時退回完整做法，結果仍正確。"""
    if k <= 0:
        return []
    n = len(all_words_list)
    picked, tried = [], set()
    attempts = 0
    while len(picked) < k and len(tried) < n and attempts < 20 * k + 20:
        attempts += 1
        i = random.randrange(n)
        if i in tried:
            continue
        tried.add(i)
        candidate = all_words_list[i]
        if candidate.name not in exclude_names:
            picked.append(candidate)
    if len(picked) < k:
        pool = [o for o in all_words_list if o.name not in exclude_names]
        picked = random.sample(pool, min(k, len(pool)))
    return picked


TRANSLATE_DISTRACTOR_COUNT = 3


def _distinct_real_cns(all_words_list):
    """詞庫裡所有「真實釋義」的中文，去重複（保留第一次出現的順序）。

    單詞翻譯題的干擾選項從這份清單抽：抽的單位是「中文文字」而不是「詞」，所以選項不會有
    「未知」、不會彼此重複，也不會和正解相同。以前是抽詞再取中文：沒有釋義的詞變成「未知」，
    不同詞共用同一個中文意思（例如 qsya 與 qsya' 都是「水」）時選項會重複，而重複的選項都等於
    正解，點哪個都算對。整份出題只建一次（O(詞庫大小)），每題再從裡面抽。"""
    seen, out = set(), []
    for word in all_words_list:
        cn = _get_real_cn(word)
        if cn is not None and cn not in seen:
            seen.add(cn)
            out.append(cn)
    return out


def _build_translate_options(w, all_words_list, cn_pool=None):
    """回傳 (正解中文, 打亂後的四個選項)；這個詞沒有釋義、或湊不滿三個不同的干擾選項時回傳 None。

    cn_pool：_distinct_real_cns() 的結果。連續出很多題時由呼叫端建一次傳進來，不要每題重掃詞庫。"""
    correct_cn = _get_real_cn(w)
    if correct_cn is None:
        return None
    pool = cn_pool if cn_pool is not None else _distinct_real_cns(all_words_list)
    # 多抽一個：萬一抽到的剛好是正解，丟掉它仍然有三個。池子裡的中文互不相同，所以不會有重複。
    sampled = random.sample(pool, min(TRANSLATE_DISTRACTOR_COUNT + 1, len(pool)))
    distractors = [cn for cn in sampled if cn != correct_cn][:TRANSLATE_DISTRACTOR_COUNT]
    if len(distractors) < TRANSLATE_DISTRACTOR_COUNT:
        return None
    opts = [correct_cn] + distractors
    random.shuffle(opts)
    return correct_cn, opts

def _build_word_translate_question(w, all_words_list, question_id, difficulty=None, meta=None, cn_pool=None):
    """做不出這題（沒有釋義、干擾選項不夠）時回傳 None，呼叫端要換下一個詞。"""
    built = _build_translate_options(w, all_words_list, cn_pool)
    if built is None:
        return None
    correct_cn, opts = built
    return {
        "id": question_id,
        "type": "word-translate",
        # 欄位名一定要叫 answer，不能叫 cn：前端 wordTranslation.jsx 判分／
        # 顯示正確答案都是讀 question.answer（quiz_recommon_question.jsx
        # 攤平 payload 時直接展開成 question 的頂層欄位）。這裡原本叫 cn，
        # 兩邊對不上，question.answer 永遠是 undefined，導致這個題型不管
        # 選什麼都被判成答錯——是這次連帶抓到、獨立於題目本身邏輯的 bug。
        "payload": {"tayal": {"word": w.name, "audio": _get_audio(w)},
                    "answer": correct_cn, "options": opts},
        "difficulty": difficulty,
        "meta": meta,
    }

def _get_sentence_fill_payload(w, all_words_list, distractor_source=None):
    """嘗試從句子範例建立填空題；若無資料回傳 None。

    distractor_source（見 distractors.py）有給、而且造得出候選錯誤詞形時，干擾項優先用
    「同一個詞根換別的詞綴」造的詞形，不夠 3 個才用隨機別的詞補。"""
    built = _build_sentence_fill(w, all_words_list, distractor_source)
    return built[0] if built else None


def _build_sentence_fill(w, all_words_list, distractor_source=None):
    """同 _get_sentence_fill_payload，但多回傳引擎造的干擾項清單（診斷 token 需要）：(payload, engine)。"""
    items = repository._word_explanations_cache.get(w.id, [])
    for item in items:
        for sent in (item.get("sentenceItems") or []):
            orig = (sent.get("originalSentence") or "").strip()
            ch_sent = (sent.get("chineseSentence") or "").strip()
            if not orig or w.name not in orig:
                continue
            blank_sent = orig.replace(w.name, "___", 1)
            sent_audios = sent.get("audioItems") or []
            sent_audio = sent_audios[0].get("fileId") if sent_audios else None
            engine = distractor_source.for_word(w.name, 3) if distractor_source is not None else []
            engine_words = {d.word for d in engine}
            extra = _sample_others(all_words_list, {w.name} | engine_words, 3 - len(engine))
            distractors = [{"word": d.word, "audio": None} for d in engine]
            distractors += [{"word": o.name, "audio": _get_audio(o)} for o in extra]
            options = [{"word": w.name, "audio": _get_audio(w)}] + distractors
            if engine:
                # 引擎造的詞形沒有音檔；只要有任何一個，整題都不附音檔，免得「有沒有喇叭圖示」洩漏答案。
                for opt in options:
                    opt["audio"] = None
            random.shuffle(options)
            payload = {
                "tayal": {"word": w.name, "exsentence": orig, "sentence": blank_sent,
                          "cn": ch_sent, "audio": sent_audio},
                "options": options,
                "answer": w.name,
            }
            if engine:
                # 作答後給使用者看的說明：這些是「候選」錯誤形，不是保證不存在的詞。
                payload["distractorNotes"] = {d.word: d.note for d in engine}
            return payload, engine
    return None

def _get_sentence_order_payload(w, all_words_list):
    """嘗試從句子範例建立排序題；若無資料回傳 None"""
    items = repository._word_explanations_cache.get(w.id, [])
    for item in items:
        for sent in (item.get("sentenceItems") or []):
            orig = (sent.get("originalSentence") or "").strip()
            ch_sent = (sent.get("chineseSentence") or "").strip()
            if not orig:
                continue
            words_in_sent = orig.split()
            if len(words_in_sent) < 2:
                continue
            sent_audios = sent.get("audioItems") or []
            sent_audio = sent_audios[0].get("fileId") if sent_audios else None
            word_list = [{"word": ww, "audio": None} for ww in words_in_sent]
            return {
                "tayal": {"word": w.name, "sentence": orig, "cn": ch_sent, "audio": sent_audio},
                "words": word_list,
                "answer": words_in_sent,
            }
    return None


class _CandidatePicker:
    """依 Score 排序後的候選字清單，依序挑出下一個「尚未用過」的候選字。
    四種題型的出題迴圈共用同一個實例，確保同一次出題不會有兩題用到同一個字。"""
    def __init__(self, candidates_sorted):
        self._candidates = candidates_sorted
        self._idx = 0
        self._used = set()

    def peek(self, n: int) -> list:
        """往後看最多 n 個「尚未用過」的候選字，不消耗任何一個（適性選題用，見 rule_selection.py）。"""
        out = []
        i = self._idx
        while i < len(self._candidates) and len(out) < n:
            if self._candidates[i]["word"].name not in self._used:
                out.append(self._candidates[i])
            i += 1
        return out

    def take(self, candidate) -> None:
        """把指定的候選字標記為已用（不一定是排序最前面的那一個）。"""
        self._used.add(candidate["word"].name)

    def next_where(self, predicate):
        """依序找第一個「尚未用過、而且符合條件」的候選字，標記為已用並回傳；沒有就回 None。

        不符合條件的候選字原封不動：它們不會被標成已用，後面的題型（句子填空、句子排序）
        還是可以挑到。單詞翻譯／配對題需要真實釋義，如果直接用 next() 再自己略過，
        釋義缺很多的詞庫會在這兩種題型就把候選字耗光，後面的題型沒詞可用。"""
        i = self._idx
        while i < len(self._candidates):
            c = self._candidates[i]
            if c["word"].name not in self._used and predicate(c):
                self._used.add(c["word"].name)
                return c
            i += 1
        return None

    def next(self):
        while self._idx < len(self._candidates) and self._candidates[self._idx]["word"].name in self._used:
            self._idx += 1
        if self._idx >= len(self._candidates):
            return None
        c = self._candidates[self._idx]
        self._idx += 1
        self._used.add(c["word"].name)
        return c


def _build_user_model(user_data: dict) -> dict:
    return {
        "ability": user_data.get("ability", 0.5),
        "user_errors": user_data.get("user_errors", {}),
        "favorites": user_data.get("favorites", {}),
        "explorations": user_data.get("explorations", {}),
        "type_stats": user_data.get("type_stats", {
            "word-translate": {"e":0,"n":0},
            "word-match": {"e":0,"n":0},
            "sentence-fill": {"e":0,"n":0},
            "sentence-order": {"e":0,"n":0},
        })
    }

def _compute_avg_time(user_model: dict) -> float:
    all_avg_times = [sum(ue.get("recent_times", []))/len(ue.get("recent_times", []))
                     for ue in user_model.get("user_errors", {}).values() if ue.get("recent_times")]
    return sum(all_avg_times)/len(all_avg_times) if all_avg_times else 1.0

def _score_candidates(all_words: List[WordDTO], user_model: dict, theta: float, t_avg_all: float, fprime_map: Dict[str, float]) -> list:
    candidates = []
    # 題型統計只跟使用者有關、跟單詞無關：算一次就好（原本每個詞都重算一次，O(N·T)）。
    # 各候選共用同一個 Dt_map 物件；下游只讀不改。
    type_stats = user_model.get("type_stats", {})
    Dt_map = {tname: compute_smoothed_error_rate(st.get("e",0), st.get("n",0)) for tname, st in type_stats.items()}
    Dt_example = Dt_map.get("word-translate", 0.5)
    a_q = irt.TYPE_AQ.get("word-translate",1.0)
    for w in all_words:
        name = w.name
        ue = user_model.get("user_errors", {}).get(name, {})
        e_w, n_w = ue.get("errors",0), ue.get("attempts",0)
        recent_results, recent_times = ue.get("recent_results", []), ue.get("recent_times", [])
        Dw = compute_smoothed_error_rate(e_w, n_w)
        fprime = fprime_map.get(name, 0.0)
        Dq_example, bw_example = compute_Dq_and_bw(Dw, Dt_example, fprime)
        Ptheta_example = compute_P_theta(theta, bw_example, a_q, irt.DEFAULT_GUESS)
        Delta_w = compute_delta_w(recent_results, e_w, n_w)
        T_w = compute_Tw(recent_times, t_avg_all)
        F_w = 1.0 if user_model.get("favorites", {}).get(name) else 0.0
        R_w = user_model.get("explorations", {}).get(name, 0.0)
        Bq = compute_Bq(F_w, R_w, Delta_w, T_w, fprime)
        Score = compute_score(Ptheta_example, Bq)

        candidates.append({"word": w, "Dw":Dw, "Dt_map":Dt_map, "fprime":fprime,
                           "recent_results":recent_results, "recent_times":recent_times,
                           "e_w": e_w, "n_w": n_w, "Dq_example":Dq_example, "bw_example":bw_example,
                           "Ptheta_example":Ptheta_example, "Delta_w":Delta_w, "T_w":T_w, "Bq":Bq, "Score":Score})

    return sorted(candidates, key=lambda x: x["Score"], reverse=True)


def _generate_word_translate_questions(picker: _CandidatePicker, all_words: List[WordDTO], theta: float, count: int) -> list:
    generated = []
    cn_pool = _distinct_real_cns(all_words)   # 整份出題只建一次
    while len(generated) < count:
        # 只挑有真實釋義的候選字；沒有釋義的留給別的題型，不在這裡耗掉
        c = picker.next_where(lambda cand: _get_real_cn(cand["word"]) is not None)
        if not c: break
        w = c["word"]
        Dt = c["Dt_map"].get("word-translate", 0.5)
        Dq, bw = compute_Dq_and_bw(c["Dw"], Dt, c["fprime"])
        a_q = irt.TYPE_AQ.get("word-translate", 1.0)
        Ptheta = compute_P_theta(theta, bw, a_q, irt.DEFAULT_GUESS)
        question = _build_word_translate_question(
            w, all_words, f"wt-{w.id}-{len(generated)}",
            difficulty=bw, meta={"Ptheta": Ptheta, "Bq": c["Bq"], "Dq": Dq},
            cn_pool=cn_pool,
        )
        if question is None:
            break   # 候選字都有釋義了，還做不出題就只剩「不同的中文意思不到四種」，每個詞都一樣做不出來
        generated.append(question)
    return generated

def _generate_word_match_questions(picker: _CandidatePicker, count: int) -> list:
    """每題取 5 個單詞組成配對題。

    每個中文標籤在同一題裡只能出現一次、而且必須是真實釋義：畫面上兩顆一模一樣的按鈕，
    只有一顆算對，使用者會以為自己答對卻被判錯。沒有釋義或中文重複的詞直接略過，換下一個。"""
    generated = []
    for i in range(count):
        group, seen_cn = [], set()

        def usable(cand):
            # 有真實釋義、而且中文和這一組已經挑的都不同；不符合的候選字原封不動留給別的題型
            cn = _get_real_cn(cand["word"])
            return cn is not None and cn not in seen_cn

        while len(group) < 5:
            c = picker.next_where(usable)
            if not c: break
            cn = _get_real_cn(c["word"])
            seen_cn.add(cn)
            group.append((c, cn))
        if not group: break
        pairs = [{"cn": cn,
                  "tayal": {"word": gc["word"].name, "audio": _get_audio(gc["word"])}}
                 for gc, cn in group]
        generated.append({
            "id": f"wm-{i}",
            "type": "word-match",
            "payload": {"pairs": pairs},
            "difficulty": None,
            "meta": None
        })
    return generated

def _attach_diagnosis_token(payload: dict, question_id: str, w, engine, distractor_source,
                            token_options: "TokenOptions", hide_answer: bool = False) -> None:
    """替題目附上簽章 token；任何一步失敗都只記 log，題目照常出（沒有 token 就只是少了詞素診斷）。

    hide_answer（稽核 BE4-11，規則熟練度旗標開啟時）：token 簽發成功才把正解與會洩漏正解的欄位（完整例句、
    目標詞、整句音檔、錯誤形說明）從題目拿掉，改放進加密的 token，作答回應再帶回；沒有 token 就照舊附正解
    （伺服器無從判分，只能沿用前端判分）。"""
    try:
        reveal = None
        if hide_answer:
            reveal = {"audio": (payload.get("tayal") or {}).get("audio"), "notes": dict(payload.get("distractorNotes") or {})}
        ctx = diagnosis.build_context(question_id, token_options.tribe, w.name,
                                      [o["word"] for o in payload["options"]], engine,
                                      distractor_source.kit, uid=token_options.uid, policy=token_options.policy)
        if reveal is not None:
            ctx = replace(ctx, reveal=reveal)
        token = diagnosis.encode_token(ctx)
        if token:
            payload["questionToken"] = token
            if hide_answer:
                _strip_answer(payload)
    except Exception:
        logger.exception("diagnosis token generation failed for %r", getattr(w, "name", None))


def _strip_answer(payload: dict) -> None:
    payload.pop("answer", None)
    payload.pop("distractorNotes", None)
    tayal = payload.get("tayal") or {}
    for key in ("word", "exsentence"):
        tayal.pop(key, None)
    tayal["audio"] = None            # 整句音檔會念出正解；作答後由回應帶回
    payload["serverGraded"] = True


def _generate_sentence_fill_questions(picker: _CandidatePicker, all_words: List[WordDTO], count: int,
                                      distractor_source=None, token_options: "TokenOptions | None" = None,
                                      rule_policy=None, hide_answer: bool = False) -> list:
    """rule_policy（見 rule_selection.py）有給時，目標詞改依規則熟練度挑；沒挑到合適的就照原本排序。"""
    generated = []
    fill_done = 0
    fallback = []
    while fill_done < count:
        picked = rule_policy.pick(picker) if rule_policy is not None else None
        if picked is not None:
            c, rule, policy = picked
        else:
            c, rule = picker.next(), None
            policy = rule_selection.POLICY_FALLBACK if rule_policy is not None else None
        if not c: break
        w = c["word"]
        built = _build_sentence_fill(w, all_words, distractor_source)
        if built:
            payload, engine = built
            # 不附正解時（稽核 BE4-11），題目 ID 也不能帶詞的 ID（前端可能用它查出目標詞）：改用隨機的不透明 ID。
            # token 簽進的是同一個 ID，作答時照樣比對；正解由 token 內的目標詞還原。旗標關閉時維持原本格式。
            question_id = f"sf-{secrets.token_hex(8)}" if hide_answer else f"sf-{w.id}-{fill_done}"
            if rule_policy is not None:
                rule_policy.commit(rule)
            if token_options is not None and distractor_source is not None:
                options = replace(token_options, policy=policy) if policy else token_options
                _attach_diagnosis_token(payload, question_id, w, engine, distractor_source, options, hide_answer)
            generated.append({
                "id": question_id,
                "type": "sentence-fill",
                "payload": payload,
                "difficulty": None,
                "meta": None
            })
            fill_done += 1
        else:
            fallback.append(c)
    # 若句子資料不足，以 word-translate 補足
    for c in fallback[:count - fill_done]:
        w = c["word"]
        question = _build_word_translate_question(w, all_words, f"sf-fb-{w.id}")
        if question is not None:
            generated.append(question)
    return generated

def _generate_sentence_order_questions(picker: _CandidatePicker, all_words: List[WordDTO], count: int) -> list:
    generated = []
    order_done = 0
    fallback = []
    while order_done < count:
        c = picker.next()
        if not c: break
        w = c["word"]
        payload = _get_sentence_order_payload(w, all_words)
        if payload:
            generated.append({
                "id": f"so-{w.id}-{order_done}",
                "type": "sentence-order",
                "payload": payload,
                "difficulty": None,
                "meta": None
            })
            order_done += 1
        else:
            fallback.append(c)
    # 若句子資料不足，以 word-translate 補足
    for c in fallback[:count - order_done]:
        w = c["word"]
        question = _build_word_translate_question(w, all_words, f"so-fb-{w.id}")
        if question is not None:
            generated.append(question)
    return generated
