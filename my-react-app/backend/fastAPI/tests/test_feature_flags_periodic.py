"""旗標週期更新（手機偶爾「翻譯功能沒開」的根因修正）。

原本旗標只在有請求進來時才更新；閒置超過 fail-closed 門檻（訪客 2 分鐘、付費 10 分鐘）後，
第一個請求會被判成「關閉」。週期執行緒讓閒置期間旗標資料也保持新鮮。
"""
import time

import pytest

from fastAPI import feature_flags as F


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr(F, "_refresh_if_stale", lambda: None)
    monkeypatch.setattr(F, "_cache", {})
    monkeypatch.setattr(F, "_last_success", 0.0)
    monkeypatch.setattr(F, "_engine", object())  # 只要非 None，不會真的連資料庫（_fetch_flags 會被換掉）
    F.stop_periodic_refresh()
    yield
    thread = F._periodic_thread
    F.stop_periodic_refresh()
    if thread is not None:
        thread.join(timeout=2)  # 等執行緒結束，避免它在 monkeypatch 還原之後才寫入模組全域變數


def _wait_for(predicate, timeout=3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def test_idle_flag_data_is_kept_fresh_so_first_request_is_not_closed(monkeypatch):
    # 模擬閒置很久：成功時間遠超過兩個門檻
    monkeypatch.setattr(F, "_last_success", time.monotonic() - F._PAID_MAX_AGE_SECONDS - 60)
    assert F.is_enabled_fail_closed("translation_guest_enabled") is False  # 修正前：閒置後的請求就是這個結果

    def fake_fetch():
        F._cache = {"translation_guest_enabled": True, "translation_enabled": True}
        F._last_success = time.monotonic()

    monkeypatch.setattr(F, "_fetch_flags", fake_fetch)
    F.start_periodic_refresh(interval=0.01)
    assert _wait_for(lambda: F._last_success > time.monotonic() - 1)
    assert F.is_enabled_fail_closed("translation_guest_enabled") is True
    assert F.is_enabled_paid("translation_enabled") is True


def test_database_really_down_still_fails_closed(monkeypatch):
    # 週期更新一直失敗（成功時間不前進）：保護機制不變，超過門檻照樣視為關閉
    monkeypatch.setattr(F, "_cache", {"translation_guest_enabled": True})
    monkeypatch.setattr(F, "_last_success", time.monotonic() - F._FAIL_CLOSED_MAX_AGE_SECONDS - 5)
    calls = []
    monkeypatch.setattr(F, "_fetch_flags", lambda: calls.append(1))  # 沒有更新 _last_success＝讀取失敗
    F.start_periodic_refresh(interval=0.01)
    assert _wait_for(lambda: len(calls) >= 2)
    assert F.is_enabled_fail_closed("translation_guest_enabled") is False


def test_exception_in_refresh_does_not_kill_the_thread(monkeypatch):
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("boom")

    monkeypatch.setattr(F, "_fetch_flags", flaky)
    F.start_periodic_refresh(interval=0.01)
    assert _wait_for(lambda: len(calls) >= 3)


def test_start_twice_does_not_spawn_second_thread_and_stop_ends_it(monkeypatch):
    calls = []
    monkeypatch.setattr(F, "_fetch_flags", lambda: calls.append(1))
    F.start_periodic_refresh(interval=0.01)
    first = F._periodic_thread
    F.start_periodic_refresh(interval=0.01)
    assert F._periodic_thread is first
    F.stop_periodic_refresh()
    assert _wait_for(lambda: not first.is_alive())


def test_no_database_means_no_thread(monkeypatch):
    monkeypatch.setattr(F, "_engine", None)
    F.start_periodic_refresh(interval=0.01)
    assert F._periodic_thread is None
