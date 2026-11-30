// 稽核 D1-11：分享區顯示舊筆記時，白底對比不足的自訂文字色改用主文字色。
// 只改「顯示」：存檔的筆記資料不動；輸入必須是已經過 sanitizeNoteHtml 的 HTML（本檔不做消毒，只換顏色宣告）。
// 判斷方式是 WCAG 對比公式（相對亮度），不是比對固定色單：新色票（--yy-note-ink-*）本來就是 6.0 到 13.9:1，
// 舊筆記的亮紅、亮藍、橘等才會被換掉；對比夠的舊色（例如純黑）維持原樣。

// 一般文字的 WCAG AA 下限
export const NOTE_INK_MIN_CONTRAST = 4.5;
const SURFACE_LUMINANCE = 1; // 白底的相對亮度

// 編輯器舊版與瀏覽器常見的具名色（其餘具名色不處理，維持原樣）
const NAMED = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], blue: [0, 0, 255], green: [0, 128, 0],
  orange: [255, 165, 0], yellow: [255, 255, 0], lime: [0, 255, 0], cyan: [0, 255, 255], aqua: [0, 255, 255],
  magenta: [255, 0, 255], fuchsia: [255, 0, 255], pink: [255, 192, 203], gold: [255, 215, 0],
  gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], purple: [128, 0, 128],
  navy: [0, 0, 128], maroon: [128, 0, 0], olive: [128, 128, 0], teal: [0, 128, 128],
};

export function parseCssColor(value) {
  const text = String(value || "").trim().toLowerCase();
  if (NAMED[text]) return NAMED[text];
  let m = text.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (hex.length !== 6 && hex.length !== 8) return null;
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }
  m = text.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/);
  if (m) return [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)));
  return null;
}

function luminance([r, g, b]) {
  const [R, G, B] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

// 這個文字色放在白底上的對比；看不懂的顏色回傳 null（不處理）
export function contrastOnWhite(value) {
  const rgb = parseCssColor(value);
  if (!rgb) return null;
  return (SURFACE_LUMINANCE + 0.05) / (luminance(rgb) + 0.05);
}

// 把 style="…color:X…" 裡對比不足的文字色換成 var(--yy-calm-text)。有自訂底色的（螢光筆）不動，因為對比要看那個底色。
export function readableNoteInk(html) {
  if (typeof html !== "string" || !html.includes("color")) return html;
  return html.replace(/\sstyle="([^"]*)"/gi, (whole, style) => {
    if (/background(-color)?\s*:/i.test(style)) return whole;
    const next = style.replace(/(^|;)(\s*)color\s*:\s*([^;]+)/gi, (decl, lead, space, value) => {
      const ratio = contrastOnWhite(value);
      return ratio !== null && ratio < NOTE_INK_MIN_CONTRAST ? `${lead}${space}color: var(--yy-calm-text)` : decl;
    });
    return next === style ? whole : ` style="${next}"`;
  });
}
