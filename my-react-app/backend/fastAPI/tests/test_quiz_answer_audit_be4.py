"""稽核 BE4-10（逾時後事件補記）、BE4-11（句子填空不帶正解）、BE4-12／F14（IRT 模型由伺服器持有）。"""
import threading
import time
from unittest.mock import patch

import pytest

from fastAPI.routes.quiz import answer_flow, flags, generator, irt_state_store, rule_state_store
from fastAPI.routes.quiz import diagnosis as G
from fastAPI.routes.quiz.schemas import WordDTO
from fastAPI.tests.test_quiz_diagnosis import UID
from fastAPI.tests.test_quiz_rule_flow import (  # noqa: F401  （fixture 也要匯入才能用）
    ALL_ON, MA_ID, _context, _diag, _env, _fill_setup, _flags, _submit, client, store,
)

IRT_ON = {flags.IRT_SERVER_STATE: True}


@pytest.fixture
def irt_store():
    memory = irt_state_store.MemoryStore()
    irt_state_store.set_store_for_tests(memory)
    yield memory
    irt_state_store.set_store_for_tests(None)


class _EventTable:
    """模擬事件表的 (pseudonym, nonce) 唯一鍵：同一個 nonce 只會留下第一筆。"""

    def __init__(self, fail_first=False):
        self.rows = {}
        self.calls = 0
        self._fail_first = fail_first
        self._lock = threading.Lock()

    def __call__(self, uid, event):
        with self._lock:
            self.calls += 1
            if self._fail_first and self.calls == 1:
                raise RuntimeError("postgres blip")
            if (uid, event["nonce"]) in self.rows:
                return False
            self.rows[(uid, event["nonce"])] = event
            return True


def _record(diag, table):
    return answer_flow.update_and_record(diag, "amis", UID, {"time_spent": 3.0}, pred_ability=0.5, ability_before=0.5)


# ---------------------------------------------------------------------------
# BE4-10
# ---------------------------------------------------------------------------

class TestEventsAfterTimeout:
    def test_timeout_then_resubmit_records_exactly_one_event_with_the_real_update(self, store):
        table = _EventTable()
        release = threading.Event()
        real_apply = store.apply

        def slow_apply(*args, **kwargs):
            release.wait(5)
            return real_apply(*args, **kwargs)

        with _flags(**ALL_ON), patch.object(answer_flow.research_events, "record_skill_event", side_effect=table):
            with patch.object(store, "apply", side_effect=slow_apply), patch.object(answer_flow, "MODEL_UPDATE_TIMEOUT", 0.05):
                first = _record(_diag("correct"), table)
            assert first == {"unavailable": "timeout"}
            release.set()
            for _ in range(200):                      # 背景工作跑完：交易提交後才寫事件
                if table.rows:
                    break
                time.sleep(0.01)
            second = _record(_diag("correct"), table)    # 前端重送同一題
        assert second == {"duplicate": True}
        assert len(table.rows) == 1
        event = table.rows[(UID, "n1")]
        assert event["p_before"] is not None and event["p_after"] is not None
        assert store.load(UID, "amis").skills[MA_ID]["n"] == 1

    def test_a_lost_event_write_is_backfilled_on_resubmit_with_the_original_numbers(self, store):
        table = _EventTable(fail_first=True)
        with _flags(**ALL_ON), patch.object(answer_flow.research_events, "record_skill_event", side_effect=table):
            first = _record(_diag("correct"), table)
            assert first["n"] == 1 and table.rows == {}
            assert _record(_diag("correct"), table) == {"duplicate": True}
            assert _record(_diag("correct"), table) == {"duplicate": True}
        event = table.rows[(UID, "n1")]
        assert len(table.rows) == 1
        assert event["p_before"] == round(first["before"], 4) and event["p_after"] == round(first["after"], 4)

    def test_a_busy_pool_writes_nothing_and_the_retry_applies_and_records_once(self, store):
        from fastAPI.routes.quiz import deadline
        table = _EventTable()
        exhausted = threading.BoundedSemaphore(1)
        exhausted.acquire()
        with _flags(**ALL_ON), patch.object(answer_flow.research_events, "record_skill_event", side_effect=table):
            with patch.object(deadline, "_slots", exhausted):
                assert _record(_diag("correct"), table) == {"unavailable": "busy"}
            assert table.rows == {}
            assert _record(_diag("correct"), table)["n"] == 1
        assert len(table.rows) == 1

    def test_without_the_skill_flag_events_are_recorded_directly_as_before(self, store):
        table = _EventTable()
        with _flags(**{flags.DIAGNOSIS: True, flags.EVENTS: True}), \
                patch.object(answer_flow.research_events, "record_skill_event", side_effect=table):
            assert _record(_diag("correct"), table) is None
        assert len(table.rows) == 1 and table.rows[(UID, "n1")]["p_before"] is None

    def test_flags_off_touch_nothing(self, store):
        table = _EventTable()
        with _flags(), patch.object(answer_flow.research_events, "record_skill_event", side_effect=table):
            assert _record(_diag("correct"), table) is None
        assert table.calls == 0 and store.load(UID, "amis") == rule_state_store.RuleState()


# ---------------------------------------------------------------------------
# BE4-11
# ---------------------------------------------------------------------------

def _generate(hide):
    words, source = _fill_setup()
    picker = generator._CandidatePicker([{"word": words[0]}])
    return generator._generate_sentence_fill_questions(picker, words, 1, distractor_source=source,
                                                       token_options=generator.TokenOptions("amis", UID),
                                                       hide_answer=hide)[0]


class TestHiddenAnswer:
    def test_hidden_payload_has_no_answer_or_anything_that_gives_it_away(self):
        payload = _generate(True)["payload"]
        assert "answer" not in payload and "distractorNotes" not in payload and payload["serverGraded"] is True
        assert "word" not in payload["tayal"] and "exsentence" not in payload["tayal"] and payload["tayal"]["audio"] is None
        assert "mafilo" not in payload["tayal"]["sentence"] and payload["questionToken"]

    def test_the_hidden_details_travel_inside_the_encrypted_token(self):
        q = _generate(True)
        ctx = G.decode_token(q["payload"]["questionToken"])
        assert ctx.target == "mafilo" and ctx.reveal["audio"] == "s" and ctx.reveal["notes"]

    def test_hidden_questions_get_an_opaque_id_bound_into_the_token(self):
        q = _generate(True)
        assert q["id"].startswith("sf-") and "w0" not in q["id"]
        assert G.decode_token(q["payload"]["questionToken"]).question_id == q["id"]
        assert _generate(False)["id"] == "sf-w0-0"

    def test_default_keeps_the_old_payload(self):
        payload = _generate(False)["payload"]
        assert payload["answer"] == "mafilo" and payload["tayal"]["word"] == "mafilo" and "serverGraded" not in payload
        assert G.decode_token(payload["questionToken"]).reveal is None

    def test_without_a_token_the_answer_is_never_hidden(self, monkeypatch):
        monkeypatch.delenv(G.SECRET_ENV)
        payload = _generate(True)["payload"]
        assert payload["answer"] == "mafilo" and "serverGraded" not in payload

    def test_generate_endpoint_hides_only_when_the_skill_flag_is_on(self, client, store):
        words = [WordDTO(id=f"w{i}", name=f"word{i}", frequency=i + 1) for i in range(40)]
        for on, expected in (({flags.DIAGNOSIS: True}, None), (ALL_ON, True)):
            with _flags(**on), patch("fastAPI.routes.quiz.api.load_all_words", return_value=words), \
                    patch("fastAPI.routes.quiz.api._generate_sentence_fill_questions", return_value=[]) as gen:
                body = client.post("/api/v1/quiz/generate_quiz_frontend?tribe=amis", json={}).json()
            assert gen.call_args.kwargs.get("hide_answer") is expected
            assert body["model_owner"] is None

    def test_submit_grades_on_the_server_and_returns_the_answer(self, client, store):
        _, _, ctx = _context()
        with _flags(**ALL_ON):
            body = _submit(client, ctx, "mafilo", word_name="", correct=False, server_graded=True).json()
        assert body["graded"]["answer"] == "mafilo" and body["graded"]["correct"] is True
        assert body["diagnosis"]["status"] == "correct" and "mafilo" in body["updated_user_errors"]

    def test_a_wrong_choice_is_graded_wrong_whatever_the_client_claims(self, client, store):
        _, engine, ctx = _context()
        with _flags(**ALL_ON):
            body = _submit(client, ctx, engine[0].word, word_name="", correct=True, server_graded=True).json()
        assert body["graded"] == {"answer": "mafilo", "correct": False, "audio": None, "notes": {}}
        assert body["updated_user_errors"]["mafilo"]["errors"] == 1

    def test_a_token_for_someone_else_gives_no_grade(self, client, store):
        from dataclasses import replace
        _, _, ctx = _context()
        other = replace(ctx, uid="someone-else")
        with _flags(**ALL_ON):
            resp = _submit(client, other, "mafilo", word_name="", server_graded=True)
        assert resp.status_code == 400

    def test_flag_off_submit_has_no_grade(self, client, store):
        _, _, ctx = _context()
        with _flags():
            body = _submit(client, ctx, "mafilo").json()
        assert body["graded"] is None and body["model_owner"] is None


# ---------------------------------------------------------------------------
# BE4-12／F14
# ---------------------------------------------------------------------------

def _bump_model(model):
    model["ability"] = round(model["ability"] + 0.01, 6)
    stats = model["type_stats"].setdefault("word-translate", {"e": 0, "n": 0})
    stats["n"] += 1
    return stats["n"]


class TestIrtStateStore:
    def test_two_concurrent_updates_are_both_kept(self):
        s = irt_state_store.MemoryStore()
        barrier = threading.Barrier(2)

        def slow_mutate(model):
            try:
                barrier.wait(timeout=0.5)          # 兩邊都讀到同一個版本才繼續 → 必定有一邊衝突重算
            except threading.BrokenBarrierError:
                pass
            return _bump_model(model)

        threads = [threading.Thread(target=lambda: s.apply("u", "amis", None, slow_mutate)) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        state = s.load("u", "amis")
        assert state.model["type_stats"]["word-translate"]["n"] == 2 and state.revision == 2 and s.conflicts >= 1

    def test_many_parallel_updates_lose_nothing(self):
        s = irt_state_store.MemoryStore()
        threads = [threading.Thread(target=lambda: s.apply("u", "amis", None, _bump_model)) for _ in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert s.load("u", "amis").model["type_stats"]["word-translate"]["n"] == 10

    def test_the_same_attempt_counts_once(self):
        s = irt_state_store.MemoryStore()
        assert s.apply("u", "amis", "a1", _bump_model)[0] is True
        assert s.apply("u", "amis", "a1", _bump_model)[0] is False
        assert s.load("u", "amis").model["type_stats"]["word-translate"]["n"] == 1

    def test_first_use_starts_from_the_legacy_model_and_bad_legacy_data_is_dropped(self):
        s = irt_state_store.MemoryStore(legacy={"u": {"ability": 0.8}, "bad": {"ability": "x"}})
        assert s.load("u", "amis").model["ability"] == 0.8
        assert s.load("bad", "amis").model["ability"] == 0.5

    def test_invalid_keys_raise(self):
        with pytest.raises(irt_state_store.StoreError):
            irt_state_store.MemoryStore().apply("a/b", "amis", None, _bump_model)


class TestIrtServerEndpoint:
    def test_flag_on_ignores_the_client_model_and_updates_the_server_copy(self, client, store, irt_store):
        _, _, ctx = _context()
        forged = {"ability": 0.99, "type_stats": {"sentence-fill": {"e": 0, "n": 500}}}
        with _flags(**IRT_ON):
            body = _submit(client, ctx, "mafilo", user_data=forged).json()
        assert body["model_owner"] == "server"
        assert body["user_model"]["type_stats"]["sentence-fill"] == {"e": 0, "n": 1}
        assert irt_store.load(UID, "amis").model["type_stats"]["sentence-fill"]["n"] == 1

    def test_two_tabs_answering_in_parallel_do_not_overwrite_each_other(self, client, store, irt_store):
        contexts = [_context()[2] for _ in range(4)]          # 每個分頁各自的題目（不同 nonce）
        results = []

        def answer(i):
            results.append(_submit(client, contexts[i], "mafilo", attempt_id=f"tab{i}").status_code)
        with _flags(**IRT_ON):
            threads = [threading.Thread(target=answer, args=(i,)) for i in range(4)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        assert results == [200] * 4
        model = irt_store.load(UID, "amis").model
        assert model["type_stats"]["sentence-fill"]["n"] == 4 and model["user_errors"]["mafilo"]["attempts"] == 4

    def test_a_retried_attempt_is_not_counted_twice(self, client, store, irt_store):
        _, _, ctx = _context()
        with _flags(**IRT_ON):
            _submit(client, ctx, "mafilo", attempt_id="same")
            body = _submit(client, ctx, "mafilo", attempt_id="same").json()
        assert body["user_model"]["type_stats"]["sentence-fill"]["n"] == 1

    def test_the_same_question_token_counts_once_even_with_a_new_attempt_id(self, client, store, irt_store):
        _, _, ctx = _context()
        with _flags(**IRT_ON):
            for i in range(3):
                body = _submit(client, ctx, "mafilo", attempt_id=f"forged{i}").json()
        assert body["user_model"]["type_stats"]["sentence-fill"]["n"] == 1
        assert list(irt_store.load(UID, "amis").attempts) == [f"nonce-{ctx.nonce}"]

    def test_questions_without_a_token_fall_back_to_the_attempt_id(self, client, store, irt_store):
        _, _, ctx = _context()
        with _flags(**IRT_ON):
            for attempt in ("a1", "a1", "a2"):
                body = _submit(client, ctx, "mafilo", question_type="word-translate", question_token=None,
                               selected_option=None, attempt_id=attempt).json()
        assert body["user_model"]["type_stats"]["word-translate"]["n"] == 2

    def test_generate_uses_the_server_model(self, client, store, irt_store):
        irt_store.apply(UID, "amis", None, lambda m: m.update(ability=0.9))
        words = [WordDTO(id=f"w{i}", name=f"word{i}", frequency=i + 1) for i in range(40)]
        with _flags(**IRT_ON), patch("fastAPI.routes.quiz.api.load_all_words", return_value=words), \
                patch("fastAPI.routes.quiz.api._compute_type_counts", wraps=__import__(
                    "fastAPI.routes.quiz.api", fromlist=["_compute_type_counts"])._compute_type_counts) as counts:
            body = client.post("/api/v1/quiz/generate_quiz_frontend?tribe=amis", json={"ability": 0.1}).json()
        assert body["model_owner"] == "server" and counts.call_args.args[0] == 0.9

    def test_no_store_is_a_503_not_a_silent_fallback_to_the_client(self, client, store):
        _, _, ctx = _context()
        with _flags(**IRT_ON), patch.object(irt_state_store, "get_store", return_value=None):
            assert _submit(client, ctx, "mafilo").status_code == 503

    def test_flag_off_keeps_the_client_round_trip_and_never_touches_the_store(self, client, store, irt_store):
        _, _, ctx = _context()
        with _flags():
            body = _submit(client, ctx, "mafilo", user_data={"ability": 0.7}).json()
        assert body["model_owner"] is None and body["user_model"]["type_stats"]["sentence-fill"]["n"] == 1
        assert irt_store.load(UID, "amis").revision == 0
