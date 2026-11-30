import { useEffect, useRef } from "react";
import { announce } from "@utils/announce";

export const PULL_LIMIT = 40;          // 畫面上拉到這個距離（px）以上放開才會重新整理（手指約要拉 80px）
const MAX_PULL = 64;                   // 畫面上最多顯示拉多遠（再拉也不會更遠）
const DAMPING = 0.5;                   // 手指移動 2px，畫面才動 1px
const REFRESHING_MIN_MS = 600;         // 「重新整理中」至少顯示這麼久（refresh 本身是同步觸發，沒有明確的完成時間）
const LABELS = { pulling: "下拉重新整理", ready: "放開即可重新整理", refreshing: "重新整理中…" };

/**
 * 手機「下拉重新整理」（P6-3）。只在觸控裝置、頁面已經捲到最上面、而且手指是從上往下拉時才啟動；
 * 水平滑動、往上捲、頁面還能往上捲、多指縮放都不理它。
 * 每個手勢都有按鈕備援：頁面上本來就有「重新整理」按鈕，沒有手勢也能完成所有操作。
 * 稽核 D2-19：指示器不再用 state 驅動（原本每個畫面幀 setPull 會讓整個筆記分享頁含卡片格線重繪）。
 * 回傳 { indicatorRef }：把它掛在指示器元素上，hook 直接寫 --ns-pull（拉了多遠）、data-state
 * （"idle" | "pulling" | "ready" | "refreshing"）與文字，完全不經過 React 的 state。
 * 放手觸發後進入 "refreshing"（顯示「重新整理中…」並公告），至少顯示 REFRESHING_MIN_MS 才淡出。
 *
 * 和瀏覽器自己的下拉（會整頁重載、iOS 還有橡皮筋）不能同時發生：
 * - 啟用期間在 <html> 設 overscroll-behavior-y: contain（要設在真正捲動的根節點上才有效），離開時還原；
 * - 確認是「從最上面往下拉」之後，在 touchmove 呼叫 preventDefault，把原生的下拉擋下來
 *   （所以這個監聽不能是 passive；只有在確定要接手時才擋，一般的捲動完全不受影響）。
 */
export function usePullToRefresh(onRefresh, { enabled = true } = {}) {
  const indicatorRef = useRef(null);
  const stateRef = useRef("idle");
  const refreshingRef = useRef(false);
  const timerRef = useRef(0);
  const startRef = useRef(null);       // { x, y } 手指按下的位置；null 表示沒有在追蹤
  const pullRef = useRef(0);
  const frameRef = useRef(0);
  const refreshRef = useRef(onRefresh);

  useEffect(() => { refreshRef.current = onRefresh; });

  // 直接寫指示器（不 setState）：位置用 CSS 變數，狀態用 data-state；idle 時保留最後的文字，淡出才不會先變空白
  const paint = (state, distance) => {
    const el = indicatorRef.current;
    if (!el) return;
    el.style.setProperty("--ns-pull", `${distance}px`);
    if (stateRef.current === state) return;
    stateRef.current = state;
    el.dataset.state = state;
    if (LABELS[state]) el.textContent = LABELS[state];
  };

  useEffect(() => {
    if (!enabled) return undefined;
    const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    if (!coarse) return undefined;

    // 稽核 D2-19 驗證修正：卸載或停用後，進行中的 onRefresh Promise 之後才完成時，不設計時器、不公告、不寫 DOM
    let active = true;
    const root = document.documentElement;
    const previousOverscroll = root.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = "contain";

    // 畫面更新一個畫面幀只做一次：touchmove 很密
    const publish = () => {
      frameRef.current = 0;
      const distance = pullRef.current;
      paint(distance <= 0 ? "idle" : distance >= PULL_LIMIT ? "ready" : "pulling", distance);
    };
    const schedule = () => {
      if (!frameRef.current) frameRef.current = requestAnimationFrame(publish);
    };

    const reset = () => {
      startRef.current = null;
      pullRef.current = 0;
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      if (!refreshingRef.current) paint("idle", 0);
    };

    // 放手觸發重新整理：指示器停在門檻位置顯示「重新整理中…」，完成（且至少 REFRESHING_MIN_MS）後淡出
    const startRefresh = () => {
      refreshingRef.current = true;
      paint("refreshing", PULL_LIMIT);
      announce("重新整理中");
      const startedAt = Date.now();
      const finish = () => {
        if (!active) return;
        const wait = Math.max(0, REFRESHING_MIN_MS - (Date.now() - startedAt));
        timerRef.current = setTimeout(() => {
          if (!active) return;
          refreshingRef.current = false;
          paint("idle", 0);
          announce("已重新整理");
        }, wait);
      };
      let pending;
      try { pending = refreshRef.current?.(); } catch { /* 觸發失敗也要讓指示器收起來 */ }
      Promise.resolve(pending).then(finish, finish);
    };

    const onStart = (event) => {
      // 只追蹤單指；頁面還沒捲到最上面就不算（iOS 橡皮筋時 scrollY 可能是負的，那也算在最上面）
      if (event.touches.length !== 1 || window.scrollY > 0) { startRef.current = null; return; }
      startRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    };

    const onMove = (event) => {
      const start = startRef.current;
      if (!start) return;
      if (event.touches.length !== 1) { reset(); return; }
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      // 往上、或橫向比直向多：不是下拉
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) {
        if (pullRef.current > 0) reset();
        return;
      }
      // 拉的途中頁面如果又被捲動了，就放棄
      if (window.scrollY > 0) { reset(); return; }
      if (event.cancelable) event.preventDefault();       // 接手了：擋掉瀏覽器自己的下拉與橡皮筋
      pullRef.current = Math.min(MAX_PULL, dy * DAMPING);
      schedule();
    };

    const onEnd = (event) => {
      // 還有其他手指按在螢幕上：這不是「放開」，整個手勢作廢
      if (event.touches && event.touches.length > 0) { reset(); return; }
      const shouldRefresh = startRef.current !== null && pullRef.current >= PULL_LIMIT;
      reset();
      if (shouldRefresh && !refreshingRef.current) startRefresh();
    };

    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", reset, { passive: true });
    return () => {
      active = false;
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", reset);
      root.style.overscrollBehaviorY = previousOverscroll;
      clearTimeout(timerRef.current);
      refreshingRef.current = false;
      reset();                                            // 停用（例如開了彈窗）或卸載時，不留下拉到一半的狀態
    };
  }, [enabled]);

  return { indicatorRef };
}
