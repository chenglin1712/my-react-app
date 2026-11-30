import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePullToRefresh, PULL_LIMIT } from './usePullToRefresh';

// 稽核 D2-19：hook 不再回傳 pull／state，改直接寫指示器元素（data-state 與 --ns-pull）；測試掛一個真的元素來讀
function withIndicator(hookProps) {
    const utils = renderHook((props) => usePullToRefresh(...(props ?? hookProps)), { initialProps: hookProps });
    const el = document.createElement('div');
    utils.result.current.indicatorRef.current = el;
    return { ...utils, el, state: () => el.dataset.state ?? 'idle', pull: () => parseFloat(el.style.getPropertyValue('--ns-pull') || '0') };
}

// jsdom 沒有觸控事件的建構子：用一般 Event 再補上 touches
function touch(type, points) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    event.touches = points.map(([clientX, clientY]) => ({ clientX, clientY }));
    act(() => { window.dispatchEvent(event); });
    return event;
}

const mockCoarse = (coarse) => {
    window.matchMedia = (query) => ({ matches: /pointer: coarse/.test(query) ? coarse : false, addEventListener() {}, removeEventListener() {} });
};

beforeEach(() => {
    mockCoarse(true);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    vi.stubGlobal('requestAnimationFrame', (cb) => { cb(); return 0; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.documentElement.style.overscrollBehaviorY = ''; });

describe('usePullToRefresh（P6-3）', () => {
    test('在最上面往下拉過門檻再放開：重新整理一次，指示器歸零', () => {
        const onRefresh = vi.fn();
        const { state, pull } = withIndicator([onRefresh]);
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 120]]);
        expect(state()).toBe('pulling');
        touch('touchmove', [[100, 100 + PULL_LIMIT * 2 + 4]]);
        expect(state()).toBe('ready');
        touch('touchend', []);
        expect(onRefresh).toHaveBeenCalledTimes(1);
        // 放手後不是瞬間消失：進入「重新整理中」並停在門檻位置
        expect(state()).toBe('refreshing');
        expect(pull()).toBe(PULL_LIMIT);
    });

    test('沒拉到門檻就放開：不重新整理', () => {
        const onRefresh = vi.fn();
        renderHook(() => usePullToRefresh(onRefresh));
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 130]]);
        touch('touchend', []);
        expect(onRefresh).not.toHaveBeenCalled();
    });

    test('頁面還沒捲到最上面、往上滑、橫向滑、雙指縮放：都不算下拉', () => {
        const onRefresh = vi.fn();
        const { state } = withIndicator([onRefresh]);

        Object.defineProperty(window, 'scrollY', { value: 300, configurable: true });
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 300]]);
        touch('touchend', []);
        Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });

        touch('touchstart', [[100, 300]]);
        touch('touchmove', [[100, 100]]);                    // 往上
        touch('touchend', []);

        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[260, 150]]);                    // 橫向比直向多
        touch('touchend', []);

        touch('touchstart', [[100, 100], [140, 100]]);       // 兩指
        touch('touchmove', [[100, 300], [140, 300]]);
        touch('touchend', []);

        expect(onRefresh).not.toHaveBeenCalled();
        expect(state()).toBe('idle');
    });

    test('拉的途中又變成往上、或手勢被系統取消：歸零，不重新整理', () => {
        const onRefresh = vi.fn();
        const { pull } = withIndicator([onRefresh]);
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 220]]);
        touch('touchmove', [[100, 90]]);
        expect(pull()).toBe(0);
        touch('touchend', []);
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 220]]);
        touch('touchcancel', []);
        touch('touchend', []);
        expect(onRefresh).not.toHaveBeenCalled();
    });

    test('滑鼠裝置（不是觸控）與停用時完全不啟動', () => {
        const onRefresh = vi.fn();
        mockCoarse(false);
        renderHook(() => usePullToRefresh(onRefresh));
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 300]]);
        touch('touchend', []);
        mockCoarse(true);
        renderHook(() => usePullToRefresh(onRefresh, { enabled: false }));
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 300]]);
        touch('touchend', []);
        expect(onRefresh).not.toHaveBeenCalled();
    });

    test('卸載後不再監聽', () => {
        const onRefresh = vi.fn();
        const { unmount } = renderHook(() => usePullToRefresh(onRefresh));
        unmount();
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 300]]);
        touch('touchend', []);
        expect(onRefresh).not.toHaveBeenCalled();
    });

    test('接手下拉時擋下瀏覽器自己的下拉（preventDefault）；一般的往上捲動完全不攔', () => {
        renderHook(() => usePullToRefresh(vi.fn()));
        touch('touchstart', [[100, 100]]);
        expect(touch('touchmove', [[100, 140]]).defaultPrevented).toBe(true);
        touch('touchend', []);
        touch('touchstart', [[100, 300]]);
        expect(touch('touchmove', [[100, 200]]).defaultPrevented).toBe(false);
        touch('touchend', []);
    });

    test('啟用期間 <html> 的 overscroll-behavior-y 是 contain，離開（卸載或停用）時還原', () => {
        document.documentElement.style.overscrollBehaviorY = 'auto';
        const { unmount, rerender } = renderHook(({ on }) => usePullToRefresh(vi.fn(), { enabled: on }), { initialProps: { on: true } });
        expect(document.documentElement.style.overscrollBehaviorY).toBe('contain');
        rerender({ on: false });
        expect(document.documentElement.style.overscrollBehaviorY).toBe('auto');
        rerender({ on: true });
        unmount();
        expect(document.documentElement.style.overscrollBehaviorY).toBe('auto');
    });

    test('拉到一半被停用（例如開了彈窗）：指示器歸零，不留舊狀態', () => {
        const fn = vi.fn();
        const { rerender, state, pull } = withIndicator([fn, { enabled: true }]);
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 220]]);
        expect(state()).toBe('ready');
        rerender([fn, { enabled: false }]);
        expect(pull()).toBe(0);
        expect(state()).toBe('idle');
    });

    test('第二根手指按上去、再放開其中一根：整個手勢作廢，不重新整理', () => {
        const onRefresh = vi.fn();
        renderHook(() => usePullToRefresh(onRefresh));
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 220]]);
        touch('touchend', [[100, 220]]);      // 還有一根手指在螢幕上
        expect(onRefresh).not.toHaveBeenCalled();
    });

    test('稽核 D2-19：拖動中不 setState（hook 回傳的物件參照不變、不觸發重繪）', () => {
        let renders = 0;
        const { result } = renderHook(() => { renders += 1; return usePullToRefresh(vi.fn()); });
        const first = result.current;
        touch('touchstart', [[100, 100]]);
        touch('touchmove', [[100, 120]]);
        touch('touchmove', [[100, 160]]);
        touch('touchmove', [[100, 220]]);
        touch('touchend', []);
        expect(renders).toBe(1);
        expect(result.current).toBe(first);
    });

    test('稽核 D2-19：重新整理中至少顯示一段時間，之後回到 idle 並公告完成', async () => {
        vi.useFakeTimers();
        try {
            const events = [];
            const listener = (e) => events.push(e.detail.message);
            window.addEventListener('yy:announce', listener);
            const { state } = withIndicator([vi.fn()]);
            touch('touchstart', [[100, 100]]);
            touch('touchmove', [[100, 100 + PULL_LIMIT * 2]]);
            touch('touchend', []);
            expect(state()).toBe('refreshing');
            expect(events).toContain('重新整理中');
            act(() => { vi.advanceTimersByTime(100); });
            expect(state()).toBe('refreshing');
            await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
            expect(state()).toBe('idle');
            window.removeEventListener('yy:announce', listener);
        } finally {
            vi.useRealTimers();
        }
    });

    test('稽核 D2-19 驗證修正：onRefresh 進行中卸載，Promise 之後完成也不設計時器、不公告、不寫 DOM', async () => {
        vi.useFakeTimers();
        try {
            const events = [];
            const listener = (e) => events.push(e.detail.message);
            window.addEventListener('yy:announce', listener);
            let resolveRefresh;
            const onRefresh = () => new Promise((resolve) => { resolveRefresh = resolve; });
            const { unmount, el } = withIndicator([onRefresh]);
            touch('touchstart', [[100, 100]]);
            touch('touchmove', [[100, 100 + PULL_LIMIT * 2]]);
            touch('touchend', []);
            expect(el.dataset.state).toBe('refreshing');
            unmount();
            const stateAtUnmount = el.dataset.state;
            const timersBefore = vi.getTimerCount();
            await act(async () => { resolveRefresh(); await vi.advanceTimersByTimeAsync(2000); });
            expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBefore);
            expect(events).not.toContain('已重新整理');
            expect(el.dataset.state).toBe(stateAtUnmount);
            window.removeEventListener('yy:announce', listener);
        } finally {
            vi.useRealTimers();
        }
    });
});
