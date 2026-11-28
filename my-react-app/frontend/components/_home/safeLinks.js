// 首頁（通知條、主打圖卡、宣傳影片媒體路徑、專題卡片）共用的網址檢查（稽核 FE2-10）。
//
// 為什麼不再用「開頭是 / 但不是 //」的字串比對：瀏覽器的 URL 解析器會把 http(s) 網址裡的反斜線當成斜線，
// 「/\evil.com」看起來是單一斜線開頭的站內路徑，實際被解析成協定相對網址「//evil.com」而前往外站；
// 「/.//evil.com」解析後的 pathname 也會變成「//evil.com」。所以除了字串規則，還要用瀏覽器同一套
// URL 解析器確認解析結果仍是同源、且 pathname 不是 // 開頭（與 _auth/redirectTarget.js 的
// safeRedirectPath 同一套思路；那支會額外把登入頁導回首頁，用途不同，所以這裡另寫一份、不去改它）。

// 只拿來解析相對路徑的假來源，.invalid 是保留網域，不會真的連線
const PROBE_ORIGIN = "https://probe.invalid";

// 控制字元（C0、DEL、C1）：瀏覽器解析網址時會悄悄刪掉 tab、換行，讓「看起來」和「實際」的網址不一樣
const hasControlChar = (text) => {
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    }
    return false;
};

/**
 * 嚴格的站內路徑：單一斜線開頭、不含反斜線與控制字元、不是 // 開頭，
 * 而且用 URL 解析後仍是同源、pathname 不是 // 開頭。不去前後空白：多一個空白就不是乾淨的路徑。
 */
export function isSafeInternalPath(value) {
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return false;
    if (value.includes("\\") || hasControlChar(value)) return false;
    try {
        const resolved = new URL(value, PROBE_ORIGIN);
        return resolved.origin === PROBE_ORIGIN && !resolved.pathname.startsWith("//");
    } catch {
        return false;
    }
}

/** 外部連結只收 https，且不得夾帶帳密（https://user@evil 這類網址會讓訪客誤判目的地） */
export function isSafeHttpsUrl(value) {
    if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
    if (value.includes("\\") || hasControlChar(value)) return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" && !parsed.username && !parsed.password && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

/**
 * 連結分類：站內路徑 → { href, external: false }（用 <Link>）；https → { href, external: true }
 * （另開分頁、rel="noopener noreferrer"）；其餘（javascript:、//、/\、http: 等）回 null，呼叫端只顯示文字。
 */
export function classifyLink(value) {
    if (isSafeInternalPath(value)) return { href: value, external: false };
    if (isSafeHttpsUrl(value)) return { href: value, external: true };
    return null;
}
