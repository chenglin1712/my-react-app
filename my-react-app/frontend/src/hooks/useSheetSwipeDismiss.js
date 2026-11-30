import { useCallback, useEffect, useRef } from 'react';

/**
 * 手機底部 sheet 的「往下滑關閉」手勢（Apple 化 6-3）。
 *
 * 設計取捨：
 * - 只在標題列（把手所在區）開始拖：內容區要能正常捲動，不跟手勢搶。標題列上的按鈕（播放、收藏、關閉）照常是按鈕。
 * - 只在手機（觸控、筆）啟用；滑鼠不拖，桌面用關閉鈕、Esc 或點背景。
 * - 速度優先於距離：快速輕彈（速度 > 0.11 px/ms，且至少滑出 16px）就關，不必拖到一半。慢慢拖要超過 sheet 高度的 35%。
 * - 往上拖不是硬卡住，而是越拉越吃力（阻尼），放手回彈。
 * - 多指保護：只認第一根手指（isPrimary 與 pointerId），拖的途中換手指或多指觸碰不會讓 sheet 跳位置。
 * - 拖動時直接改該元素的 transform（不透過 CSS 變數，避免整個 sheet 內容重算樣式），只動 transform。
 * - 減少動態：沒有收回與回彈的動畫，直接關或直接回位；手勢本身（跟手）保留，因為那是直接操作，不是裝飾動畫。
 * - 稽核 D2-15：
 *   1. 放手速度只看最近約 100ms 的移動（VELOCITY_WINDOW_MS），先慢慢拖、最後快速一甩也算輕彈；整段平均會把它稀釋掉。
 *   2. 收回時長依「剩下的距離 ÷ 放手速度」計算並夾在 150 到 300ms，手指越快、sheet 收得越快（速度交接）。
 *   3. 回彈途中重新按住：從畫面上「現在的位置」（getComputedStyle 讀到的 translateY）接手，不會跳回 inline 的目標值。
 */
export const VELOCITY_DISMISS = 0.11; // px/ms
export const MIN_FLICK_DISTANCE = 16; // px：避免輕點時的抖動被算成高速
export const DISTANCE_RATIO = 0.35;
export const MAX_OVERSCROLL = 24; // px：往上拉最多只會移動這麼遠
export const SNAP_MS = 220;
export const VELOCITY_WINDOW_MS = 100;
export const DISMISS_MIN_MS = 150;
export const DISMISS_MAX_MS = 300;

/** 往上拉（dy < 0）時的阻尼：移動量趨近 MAX_OVERSCROLL 但永遠不會硬停；往下拉原樣跟手。 */
export const dampedOffset = (dy) => {
    if (dy >= 0) return dy;
    return -MAX_OVERSCROLL * (1 - Math.exp(dy / MAX_OVERSCROLL));
};

/** dampedOffset 的反函數：由畫面上的位移換回手指的位移，重新抓取時才能接續阻尼曲線。 */
export const undampOffset = (offset) => {
    if (offset >= 0) return offset;
    const ratio = 1 + offset / MAX_OVERSCROLL;
    if (ratio <= 0) return -MAX_OVERSCROLL * 10; // 理論上碰不到上限；保險起見給一個很大的往上拉量
    return MAX_OVERSCROLL * Math.log(ratio);
};

/**
 * velocity（px/ms）是放手速度；沒有傳時退回整段平均（dy ÷ elapsed），給沒有逐幀紀錄的呼叫端用。
 */
export const shouldDismiss = ({ dy, elapsed, height, velocity, startDy = 0 }) => {
    if (!(dy > 0)) return false;
    if (height > 0 && dy >= height * DISTANCE_RATIO) return true;
    // 稽核 D2-15 驗證修正：退回整段平均時只算「這次手指實際移動的量」(dy - startDy)；
    // 回彈途中重新按住會承接約 30px 位移，原地放手不能把承接量當成速度。移動量為 0 或不是有效數字一律視為 0。
    const moved = dy - startDy;
    const average = moved > 0 ? moved / Math.max(elapsed, 1) : 0;
    const speed = Number.isFinite(velocity) ? velocity : (Number.isFinite(average) ? average : 0);
    return dy >= MIN_FLICK_DISTANCE && speed > VELOCITY_DISMISS;
};

/** 由最近 VELOCITY_WINDOW_MS 內的移動紀錄算放手速度（往下為正）。紀錄不足兩筆時回傳 NaN。 */
export const releaseVelocity = (samples, now) => {
    if (!samples || samples.length < 2) return Number.NaN;
    const last = samples[samples.length - 1];
    const recent = samples.filter((s) => now - s.t <= VELOCITY_WINDOW_MS);
    // 最後一筆之後手指停住太久（超過窗口）：速度視為 0，不算輕彈
    if (now - last.t > VELOCITY_WINDOW_MS) return 0;
    const first = recent.length >= 2 ? recent[0] : samples[samples.length - 2];
    const dt = last.t - first.t;
    if (dt <= 0) return Number.NaN;
    return (last.y - first.y) / dt;
};

/** 收回時長：剩下的距離 ÷ 放手速度，夾在 DISMISS_MIN_MS 到 DISMISS_MAX_MS；沒有可用速度就用 SNAP_MS。 */
export const dismissDuration = ({ remaining, velocity }) => {
    if (!(velocity > 0) || !(remaining > 0)) return SNAP_MS;
    return Math.round(Math.min(DISMISS_MAX_MS, Math.max(DISMISS_MIN_MS, remaining / velocity)));
};

/** 讀出元素目前畫面上的 translateY（回彈動畫進行中也準）；讀不到回傳 0。 */
export const currentTranslateY = (el) => {
    let value;
    try { value = window.getComputedStyle(el).transform || ''; } catch { return 0; }
    if (!value || value === 'none') return 0;
    const m3 = value.match(/^matrix3d\(([^)]+)\)$/);
    if (m3) return Number.parseFloat(m3[1].split(',')[13]) || 0;
    const m2 = value.match(/^matrix\(([^)]+)\)$/);
    if (m2) return Number.parseFloat(m2[1].split(',')[5]) || 0;
    const ty = value.match(/translateY\((-?[\d.]+)px\)/);
    return ty ? Number.parseFloat(ty[1]) : 0;
};

const INTERACTIVE = 'button, a, input, select, textarea, [role="button"]';

const prefersReducedMotion = () => {
    try {
        return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
        return false;
    }
};

/**
 * 回傳要展開到 sheet 標題列（Offcanvas.Header）上的事件屬性。enabled 為 false 時回傳空物件。
 * onDismiss 在手放開、判定要關的那一刻就呼叫；sheet 自己的收回動畫與 Offcanvas 的退場同時進行。
 */
export default function useSheetSwipeDismiss({ enabled, onDismiss }) {
    const drag = useRef(null);
    const dismissing = useRef(null);
    const snapId = useRef(0);
    const timers = useRef(new Set());
    const onDismissRef = useRef(onDismiss);
    useEffect(() => { onDismissRef.current = onDismiss; }, [onDismiss]);

    const later = useCallback((fn, ms) => {
        const id = setTimeout(() => { timers.current.delete(id); fn(); }, ms);
        timers.current.add(id);
    }, []);
    useEffect(() => {
        const pending = timers.current;
        return () => { pending.forEach(clearTimeout); pending.clear(); };
    }, []);

    const clearStyle = (sheet) => {
        sheet.style.transform = '';
        sheet.style.transition = '';
    };

    const onPointerDown = useCallback((event) => {
        if (drag.current) return; // 已經有一根手指在拖：多出來的手指一律忽略
        if (event.pointerType === 'mouse' || event.isPrimary === false) return;
        if (event.target?.closest?.(INTERACTIVE)) return;
        const sheet = event.currentTarget.closest('.offcanvas');
        if (!sheet || dismissing.current === sheet) return; // 已判定關閉、正在收回：不再接手
        try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* 部分環境不支援，沒有也能拖 */ }
        // 稽核 D2-15：回彈途中重新按住，先讀畫面上的位置再停掉過渡，從那裡接手（不跳回 inline 的目標值）
        const offset = sheet.style.transition && sheet.style.transition !== 'none' ? currentTranslateY(sheet) : 0;
        sheet.style.transition = 'none';
        const startDy = undampOffset(offset);
        if (offset) sheet.style.transform = `translateY(${offset}px)`;
        const t = performance.now();
        drag.current = {
            id: event.pointerId, startY: event.clientY - startDy, startTime: t, sheet, dy: startDy, startDy,
            samples: [{ t, y: event.clientY }],
        };
    }, []);

    const onPointerMove = useCallback((event) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        current.dy = event.clientY - current.startY;
        const t = performance.now();
        current.samples.push({ t, y: event.clientY });
        // 只留最近一段紀錄（多留一筆在窗口外，窗口內只有一筆時仍算得出速度）
        while (current.samples.length > 2 && t - current.samples[1].t > VELOCITY_WINDOW_MS) current.samples.shift();
        current.sheet.style.transform = `translateY(${dampedOffset(current.dy)}px)`;
    }, []);

    const finish = useCallback((event, cancelled) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        drag.current = null;
        try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* 已被釋放 */ }
        const { sheet, dy } = current;
        const now = performance.now();
        if (Number.isFinite(event.clientY) && event.clientY !== current.samples[current.samples.length - 1].y) {
            current.samples.push({ t: now, y: event.clientY });
        }
        const velocity = releaseVelocity(current.samples, now);
        const height = sheet.getBoundingClientRect?.().height || 0;
        const dismiss = !cancelled && shouldDismiss({ dy, elapsed: now - current.startTime, height, velocity, startDy: current.startDy });
        const reduced = prefersReducedMotion();
        const snap = ++snapId.current;

        if (dismiss) {
            // 立刻通知關閉：Offcanvas 的背景淡出、焦點還原與卸載計時馬上開始，和下面這段收回動畫同時進行，
            // 不會串成兩段退場（畫面已經離開卻還要再等一輪才能操作）。inline 的 transform 蓋過 Bootstrap 的退場位移，所以看到的只有這一段。
            dismissing.current = sheet;
            onDismissRef.current?.();
            const ms = dismissDuration({ remaining: height - dampedOffset(dy), velocity });
            if (!reduced) {
                sheet.style.transition = `transform ${ms}ms var(--ease-out)`;
                sheet.style.transform = 'translateY(100%)';
            }
            later(() => {
                clearStyle(sheet);
                if (dismissing.current === sheet) dismissing.current = null;
            }, ms * 2);
            return;
        }
        // 回彈
        if (reduced || dy === 0) {
            clearStyle(sheet);
            return;
        }
        sheet.style.transition = `transform ${SNAP_MS}ms var(--ease-out)`;
        sheet.style.transform = '';
        // 只清掉「這一次」回彈的過渡：中途重新抓取、再放手時，舊的計時器不能把新回彈的過渡拿掉
        later(() => { if (!drag.current && snapId.current === snap) sheet.style.transition = ''; }, SNAP_MS);
    }, [later]);

    const onPointerUp = useCallback((event) => finish(event, false), [finish]);
    const onPointerCancel = useCallback((event) => finish(event, true), [finish]);

    if (!enabled) return {};
    return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}
