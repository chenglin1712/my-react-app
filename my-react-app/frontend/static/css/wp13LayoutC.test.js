import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// WP-13 C 組（版面與主題掃描）的樣式守門：點擊範圍、筆記頁邊線、例句排列動態。
const read = (rel) => fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("WP-13 C 組：點擊範圍與版面", () => {
  it("MAIN-01：收藏頁的播放音訊按鈕（共用 AudioPlayButton）至少 44×44", () => {
    const css = read("static/css/ui/audioPlayButton.css");
    expect(css).toMatch(/\.yy-audio-btn\.btn\s*\{[^}]*min-width:\s*var\(--yy-control-md\)[^}]*min-height:\s*var\(--yy-control-md\)/);
  });

  it("MAIN-02：A–Z 字母按鈕每顆至少 24px，列高改 min-height 讓矮螢幕撐開而不是壓扁", () => {
    const css = read("static/css/_search/alphabetRail.css");
    expect(css).toMatch(/\.alpha-btn\s*\{[^}]*min-height:\s*24px/);
    expect(css).toMatch(/\.alpha-rail\s*\{[^}]*min-height:\s*min\(70dvh, 640px\)/);
    expect(css).not.toMatch(/\.alpha-rail\s*\{[^}]*[^-]height:\s*min\(/);
  });

  it("MAIN-02 驗證修正：矮視窗（max-height: 760px）字母列取消 sticky、touch-action 改 pan-y，底部字母才點得到", () => {
    const css = read("static/css/_search/alphabetRail.css");
    // 預設（視窗夠高）仍是 sticky + touch-action: none，滑動選字母手勢不受影響
    expect(css).toMatch(/\.alpha-rail\s*\{[^}]*position:\s*sticky/);
    expect(css).toMatch(/\.alpha-list\s*\{[^}]*touch-action:\s*none/);
    const short = css.match(/@media \(max-height: 760px\)\s*\{([\s\S]*?)\r?\n\}/);
    expect(short).not.toBeNull();
    expect(short[1]).toMatch(/\.alpha-rail\s*\{[^}]*position:\s*static/);
    expect(short[1]).toMatch(/\.alpha-list\s*\{[^}]*touch-action:\s*pan-y/);
  });

  it("MAIN-03：手機版行事曆日期格與月份導覽鈕都有 44px 目標，且只在 900px 以下", () => {
    const css = read("static/css/_calendar/calendar_date.css");
    const mobile = css.slice(css.indexOf("@media (max-width: 900px)"));
    expect(mobile).toMatch(/\.react-calendar__month-view__days button\s*\{[^}]*min-height:\s*var\(--yy-control-md\)/);
    expect(mobile).toMatch(/\.react-calendar__navigation button\s*\{[^}]*min-width:\s*var\(--yy-control-md\)[^}]*min-height:\s*var\(--yy-control-md\)/);
  });

  it("MAIN-04：記憶頁核取方塊至少 24px、說明連結與登入頁「註冊」連結加大可點區域", () => {
    const memory = read("static/css/_memory/memory.css");
    expect(memory).toMatch(/\.memory-check input\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/);
    expect(memory).toMatch(/\.memory-muted a\s*\{[^}]*display:\s*inline-block[^}]*padding-block:\s*10px/);
    const login = read("static/css/_auth/loginForm.css");
    expect(login).toMatch(/\.login-box p a\s*\{[^}]*display:\s*inline-block[^}]*min-height:\s*24px/);
  });

  it("D1-15：筆記編輯頁內容層有左右邊線與最大寬度，桌面版加寬到 --yy-space-7", () => {
    const css = read("static/css/_note/notestyle.css");
    expect(css).toMatch(/\.note-page \.main-container\s*\{[^}]*max-width:[^}]*padding-inline:\s*var\(--yy-space-4\)/);
    expect(css).toMatch(/@media \(min-width: 900px\)\s*\{\s*\.note-page \.main-container\s*\{\s*padding-inline:\s*var\(--yy-space-7\)/);
  });

  it("D2-09：搜尋建議清單有 data-instant 時不播進場", () => {
    const css = read("static/css/_search/index.css");
    expect(css).toMatch(/\.spotlight-list\[data-instant\]\s*\{\s*animation:\s*none/);
  });

  it("D2-07／D2-08：例句排列不再有 transition: all、放大按壓或放置區縮放", () => {
    const src = read("components/_quiz_questions/sentenceOrder.jsx");
    expect(src).not.toMatch(/all 0\.4s/);
    expect(src).not.toMatch(/scale-105|active:scale/);
    expect(src).not.toMatch(/MOVE_ANIMATION_MS\s*=/);
    expect(src).toMatch(/var\(--dur-base\) var\(--ease-out\)/);
  });
});
