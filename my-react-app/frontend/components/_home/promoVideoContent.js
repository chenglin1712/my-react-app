import { isSafeInternalPath } from "./safeLinks";

const cleanText = (value) => (typeof value === "string" ? value.trim() : "");

// 影片、封面、字幕只能是自己網域的相對路徑（HOMEPAGE_CONTRACT.md 第 1 節第 5 點）。
// 後端本來就只輸出相對路徑，前端再擋一次：外部網址、協定相對網址、反斜線一律當作沒有。
// 稽核 FE2-10：改用與通知條同一支嚴格檢查，連「/.//evil.com」這類解析後變成協定相對網址的寫法與控制字元也擋下。
export const safeMediaUrl = (value) => {
    if (typeof value !== "string") return null;
    const url = value.trim();
    return isSafeInternalPath(url) ? url : null;
};

// 這幾種連線型態下載一支最多 150MB 的影片太傷流量也太慢（稽核 FE2-06）
const SLOW_CONNECTIONS = new Set(["slow-2g", "2g", "3g"]);

/**
 * 訪客要不要省流量（稽核 FE2-06）：開了省流量模式（saveData）、連線是 2G／3G、
 * 或系統設定偏好減少資料用量（prefers-reduced-data）時回 true。
 * 這些情況下宣傳影片不自動播放，與「減少動態」走同一條路徑：只顯示封面與播放鈕，使用者按了才載入。
 * 瀏覽器不支援這些 API 時一律當作不需要省流量（維持原本的自動播放）。
 */
export function prefersDataSaving(nav = typeof navigator === "undefined" ? undefined : navigator, win = typeof window === "undefined" ? undefined : window) {
    const connection = nav?.connection;
    if (connection?.saveData === true) return true;
    if (typeof connection?.effectiveType === "string" && SLOW_CONNECTIONS.has(connection.effectiveType)) return true;
    try {
        return Boolean(win?.matchMedia?.("(prefers-reduced-data: reduce)")?.matches);
    } catch {
        return false;
    }
}

/**
 * 公開設定的 promo_video → 前台要用的樣子；沒有啟用中的影片（null、非物件）回 null。
 * 物件只要存在就保留（即使缺檔），好讓前台顯示封面、錯誤說明與逐字稿，不是整個消失。
 * available 為 false 或沒有可用的 video_url，一律視為無法播放。
 */
export function pickPromoVideo(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const videoUrl = safeMediaUrl(raw.video_url);
    const duration = Number(raw.duration_seconds);
    return {
        id: raw.id ?? null,
        title: cleanText(raw.title),
        description: cleanText(raw.description),
        transcript: typeof raw.transcript === "string" ? raw.transcript.trim() : "",
        videoUrl,
        coverUrl: safeMediaUrl(raw.cover_url),
        captionUrl: safeMediaUrl(raw.caption_url),
        durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : 0,
        playable: raw.available !== false && Boolean(videoUrl),
    };
}

/** 秒數 → m:ss（影片約 5 到 7 分鐘，不需要小時） */
export function formatClock(seconds) {
    const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
