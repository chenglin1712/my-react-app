import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import useSheetSwipeDismiss, {
    DISMISS_MAX_MS, DISMISS_MIN_MS, MAX_OVERSCROLL, SNAP_MS, VELOCITY_DISMISS, VELOCITY_WINDOW_MS,
    dampedOffset, dismissDuration, releaseVelocity, shouldDismiss, undampOffset,
} from './useSheetSwipeDismiss';

// jsdom 沒有 PointerEvent：補一個最小版，clientY、pointerId、pointerType、isPrimary 才讀得到
beforeEach(() => {
    if (!window.PointerEvent) {
        window.PointerEvent = class extends MouseEvent {
            constructor(type, init = {}) {
                super(type, init);
                this.pointerId = init.pointerId ?? 1;
                this.pointerType = init.pointerType ?? 'touch';
                this.isPrimary = init.isPrimary ?? true;
            }
        };
    }
    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const Sheet = ({ enabled = true, onDismiss }) => {
    const swipe = useSheetSwipeDismiss({ enabled, onDismiss });
    return (
        <div className="offcanvas" data-testid="sheet">
            <div data-testid="head" {...swipe}>
                <button type="button">收藏</button>
                <span data-testid="grip">把手</span>
            </div>
        </div>
    );
};

const touch = (el, type, clientY, extra = {}) => fireEvent(el, new window.PointerEvent(type, { bubbles: true, clientY, pointerId: 1, pointerType: 'touch', isPrimary: true, ...extra }));

let now;
const setup = (props = {}) => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onDismiss = vi.fn();
    render(<Sheet onDismiss={onDismiss} {...props} />);
    vi.spyOn(screen.getByTestId('sheet'), 'getBoundingClientRect').mockReturnValue({ height: 600 });
    return { onDismiss, head: screen.getByTestId('head'), grip: screen.getByTestId('grip'), sheet: screen.getByTestId('sheet') };
};

describe('數學規則', () => {
    test('往下原樣跟手；往上越拉越吃力，永遠不超過上限且單調', () => {
        expect(dampedOffset(80)).toBe(80);
        expect(dampedOffset(0)).toBe(0);
        const pulled = [-10, -40, -200, -2000].map(dampedOffset);
        pulled.forEach((value) => { expect(value).toBeLessThan(0); expect(value).toBeGreaterThan(-MAX_OVERSCROLL - 1e-9); });
        expect(pulled[0]).toBeGreaterThan(pulled[1]);
        expect(pulled[1]).toBeGreaterThan(pulled[2]);
    });

    test('速度門檻 0.11：夠快就關，不必拖到一半', () => {
        expect(shouldDismiss({ dy: 40, elapsed: 100, height: 600 })).toBe(true); // 0.4 px/ms
        expect(shouldDismiss({ dy: 40, elapsed: 40 / (VELOCITY_DISMISS - 0.01), height: 600 })).toBe(false);
    });

    test('輕點的抖動（很短的距離、很短的時間）不算輕彈', () => {
        expect(shouldDismiss({ dy: 4, elapsed: 8, height: 600 })).toBe(false);
    });

    test('慢慢拖要超過高度的 35%；往上或沒動不關', () => {
        expect(shouldDismiss({ dy: 209, elapsed: 5000, height: 600 })).toBe(false);
        expect(shouldDismiss({ dy: 210, elapsed: 5000, height: 600 })).toBe(true);
        expect(shouldDismiss({ dy: -300, elapsed: 50, height: 600 })).toBe(false);
        expect(shouldDismiss({ dy: 0, elapsed: 50, height: 600 })).toBe(false);
    });
});

describe('手勢', () => {
    test('拖動時 sheet 跟著手指（只改 transform），沒有動畫延遲', () => {
        const { grip, sheet } = setup();
        touch(grip, 'pointerdown', 100);
        expect(sheet.style.transition).toBe('none');
        touch(grip, 'pointermove', 160);
        expect(sheet.style.transform).toBe('translateY(60px)');
    });

    test('快速輕彈：立刻通知關閉（不串成兩段退場），同時 sheet 自己收到畫面外，之後清掉 inline 樣式', () => {
        vi.useFakeTimers();
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 80;
        touch(grip, 'pointermove', 150);
        touch(grip, 'pointerup', 150);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(sheet.style.transform).toBe('translateY(100%)');
        // 稽核 D2-15：收回時長依放手速度計算（最長 DISMISS_MAX_MS），清理時間跟著放寬
        act(() => { vi.advanceTimersByTime(DISMISS_MAX_MS * 2 + 1); });
        expect(sheet.style.transform).toBe('');
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    test('拖得不夠遠也不夠快：回彈到原位，不關', () => {
        vi.useFakeTimers();
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 2000;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        expect(sheet.style.transform).toBe('');
        act(() => { vi.advanceTimersByTime(SNAP_MS + 10); });
        expect(onDismiss).not.toHaveBeenCalled();
        expect(sheet.style.transition).toBe('');
    });

    test('往上拉有阻尼，放手回彈不關', () => {
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 300);
        touch(grip, 'pointermove', 0);
        const offset = Number.parseFloat(sheet.style.transform.replace(/[^-\d.]/g, ''));
        expect(offset).toBeLessThan(0);
        expect(offset).toBeGreaterThan(-MAX_OVERSCROLL - 1e-9);
        touch(grip, 'pointerup', 0);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    test('多指保護：第二根手指的按下與移動都被忽略，位置不跳', () => {
        const { grip, sheet } = setup();
        touch(grip, 'pointerdown', 100);
        touch(grip, 'pointermove', 140);
        touch(grip, 'pointerdown', 400, { pointerId: 2, isPrimary: false });
        touch(grip, 'pointermove', 500, { pointerId: 2, isPrimary: false });
        expect(sheet.style.transform).toBe('translateY(40px)');
        touch(grip, 'pointerup', 500, { pointerId: 2, isPrimary: false });
        touch(grip, 'pointermove', 150);
        expect(sheet.style.transform).toBe('translateY(50px)');
    });

    test('滑鼠不拖（只有觸控與筆）', () => {
        const { grip, sheet } = setup();
        touch(grip, 'pointerdown', 100, { pointerType: 'mouse' });
        touch(grip, 'pointermove', 200, { pointerType: 'mouse' });
        expect(sheet.style.transform).toBe('');
    });

    test('從標題列上的按鈕開始不拖（按鈕照常是按鈕）', () => {
        const { sheet } = setup();
        const button = screen.getByRole('button', { name: '收藏' });
        touch(button, 'pointerdown', 100);
        touch(button, 'pointermove', 200);
        expect(sheet.style.transform).toBe('');
    });

    test('沒啟用（桌面）：完全沒有事件處理', () => {
        const { grip, sheet } = setup({ enabled: false });
        touch(grip, 'pointerdown', 100);
        touch(grip, 'pointermove', 300);
        expect(sheet.style.transform).toBe('');
    });

    test('系統取消（pointercancel，例如來電）：回彈，不關', () => {
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 20;
        touch(grip, 'pointermove', 400);
        touch(grip, 'pointercancel', 400);
        expect(onDismiss).not.toHaveBeenCalled();
        expect(sheet.style.transform).toBe('');
    });

    test('減少動態：輕彈後立刻通知關閉，沒有收回動畫', () => {
        window.matchMedia = vi.fn().mockImplementation((q) => ({ matches: q.includes('reduce'), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
        const { grip, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 60;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    test('卸載後計時器被清掉，不會對已卸載的畫面動手腳', () => {
        vi.useFakeTimers();
        now = 1000;
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        const onDismiss = vi.fn();
        const { unmount } = render(<Sheet onDismiss={onDismiss} />);
        const grip = screen.getByTestId('grip');
        touch(grip, 'pointerdown', 100);
        now += 50;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        unmount();
        expect(() => act(() => { vi.advanceTimersByTime(SNAP_MS * 4); })).not.toThrow();
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});

// 稽核 D2-15：放手速度只看最近幾幀、收回時長做速度交接、回彈途中重新抓取從畫面位置接手
describe('放手速度與重新抓取（稽核 D2-15）', () => {
    test('releaseVelocity 只看最近 VELOCITY_WINDOW_MS 的移動；放手前停住太久速度是 0', () => {
        const samples = [{ t: 0, y: 0 }, { t: 2000, y: 50 }, { t: 2040, y: 90 }];
        expect(releaseVelocity(samples, 2040)).toBeCloseTo(1, 5);
        expect(releaseVelocity([{ t: 0, y: 0 }, { t: 50, y: 60 }], 50 + VELOCITY_WINDOW_MS + 1)).toBe(0);
        expect(Number.isNaN(releaseVelocity([{ t: 0, y: 0 }], 10))).toBe(true);
    });

    test('shouldDismiss 有傳放手速度時用它，不用整段平均', () => {
        expect(shouldDismiss({ dy: 90, elapsed: 2040, height: 600 })).toBe(false); // 平均 0.044
        expect(shouldDismiss({ dy: 90, elapsed: 2040, height: 600, velocity: 1 })).toBe(true);
        expect(shouldDismiss({ dy: 90, elapsed: 40, height: 600, velocity: 0 })).toBe(false);
    });

    test('收回時長 = 剩下距離 ÷ 速度，夾在 150 到 300ms；沒有速度用 SNAP_MS', () => {
        expect(dismissDuration({ remaining: 500, velocity: 2 })).toBe(250);
        expect(dismissDuration({ remaining: 500, velocity: 100 })).toBe(DISMISS_MIN_MS);
        expect(dismissDuration({ remaining: 500, velocity: 0.2 })).toBe(DISMISS_MAX_MS);
        expect(dismissDuration({ remaining: 500, velocity: Number.NaN })).toBe(SNAP_MS);
    });

    test('undampOffset 是 dampedOffset 的反函數', () => {
        [-30, -5, 0, 40].forEach((dy) => expect(undampOffset(dampedOffset(dy))).toBeCloseTo(dy, 6));
    });

    test('先慢慢拖、最後快速一甩：算輕彈並關閉，收回時長依速度縮短', () => {
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 2000;
        touch(grip, 'pointermove', 150);
        now += 40;
        touch(grip, 'pointermove', 190);
        touch(grip, 'pointerup', 190);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        // (600 − 90) ÷ 1 px/ms = 510 → 夾到上限 300；比舊的固定 220 長也合理（手指並不算極快）
        expect(sheet.style.transition).toBe(`transform ${DISMISS_MAX_MS}ms var(--ease-out)`);
    });

    test('甩得很快：收回時長取下限 150ms', () => {
        const { grip, sheet } = setup();
        touch(grip, 'pointerdown', 100);
        now += 10;
        touch(grip, 'pointermove', 140);
        touch(grip, 'pointerup', 140);
        expect(sheet.style.transition).toBe(`transform ${DISMISS_MIN_MS}ms var(--ease-out)`);
    });

    test('回彈途中重新按住：從畫面上的位置接手，不跳回原位', () => {
        vi.useFakeTimers();
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 2000;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        expect(sheet.style.transition).toContain(`${SNAP_MS}ms`); // 回彈進行中
        const real = window.getComputedStyle;
        vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (el === sheet ? { transform: 'matrix(1, 0, 0, 1, 0, 30)' } : real(el)));
        now += 50;
        touch(grip, 'pointerdown', 300);
        expect(sheet.style.transition).toBe('none');
        expect(sheet.style.transform).toBe('translateY(30px)');
        now += 50;
        touch(grip, 'pointermove', 310);
        expect(sheet.style.transform).toBe('translateY(40px)');
        // 舊回彈的計時器到期也不能把這次拖動的狀態清掉
        act(() => { vi.advanceTimersByTime(SNAP_MS + 10); });
        expect(sheet.style.transition).toBe('none');
        expect(onDismiss).not.toHaveBeenCalled();
    });

    // 稽核 D2-15 驗證修正：承接位移後原地放手，不能把承接量當成速度
    test('回彈到約 30px 時按住 50ms 後原地放手：不關閉', () => {
        vi.useFakeTimers();
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 2000;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        const real = window.getComputedStyle;
        vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (el === sheet ? { transform: 'matrix(1, 0, 0, 1, 0, 30)' } : real(el)));
        now += 50;
        touch(grip, 'pointerdown', 300);
        now += 50;
        touch(grip, 'pointerup', 300);
        expect(onDismiss).not.toHaveBeenCalled();
    });

    test('shouldDismiss：承接位移不算速度；速度為 NaN 且沒移動視為 0；正常輕彈與長距離拖曳照關', () => {
        expect(shouldDismiss({ dy: 30, elapsed: 50, height: 600, velocity: Number.NaN, startDy: 30 })).toBe(false);
        expect(shouldDismiss({ dy: 30, elapsed: 0, height: 600, velocity: Number.NaN, startDy: 30 })).toBe(false);
        expect(shouldDismiss({ dy: 70, elapsed: 50, height: 600, velocity: Number.NaN, startDy: 30 })).toBe(true); // 實際移動 40px / 50ms
        expect(shouldDismiss({ dy: 40, elapsed: 50, height: 600 })).toBe(true);
        expect(shouldDismiss({ dy: 250, elapsed: 5000, height: 600, startDy: 30 })).toBe(true);
    });

    test('從原位快速輕彈與長距離拖曳仍然關閉', () => {
        const a = setup();
        touch(a.grip, 'pointerdown', 100);
        now += 30;
        touch(a.grip, 'pointermove', 150);
        touch(a.grip, 'pointerup', 150);
        expect(a.onDismiss).toHaveBeenCalledTimes(1);
    });

    test('已判定關閉、正在收回時再按住：不接手', () => {
        const { grip, sheet, onDismiss } = setup();
        touch(grip, 'pointerdown', 100);
        now += 20;
        touch(grip, 'pointermove', 160);
        touch(grip, 'pointerup', 160);
        expect(onDismiss).toHaveBeenCalledTimes(1);
        touch(grip, 'pointerdown', 300);
        touch(grip, 'pointermove', 320);
        expect(sheet.style.transform).toBe('translateY(100%)');
    });
});
