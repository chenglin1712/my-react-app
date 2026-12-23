// @vitest-environment node
//
// AI 助手開著時換頁會跟著整頁一起閃一下（回報：聊天視窗一直閃）。
// 原因：routeTransition.jsx 換頁時用 View Transitions 整頁交叉淡入，theme-v2.css 的
// ::view-transition-old/new(root) 用 mix-blend-mode: normal，舊畫面淡出比新畫面淡入快，
// 中途整頁（含右下角固定的聊天視窗）透出底色。聊天視窗換頁前後內容不變，不該跟著閃：
// 給它自己的 view-transition-name，並把它那一組的動畫關掉，換頁時原地不動。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (file) =>
  readFileSync(join(ROOT, file), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const bot = read("_quiz/bot.css");
// ::view-transition 選擇器依 designGuard 只能寫在 theme-v2.css 的換頁轉場區塊
const theme = read("default/theme-v2.css");

describe("AI 助手：換頁轉場不跟著整頁閃", () => {
  it("展開中的視窗有自己的 view-transition-name（收合的不取名，避免與 /bot 頁的那份重名）", () => {
    expect(bot).toMatch(/\.bot-overlay\[data-open="true"\]\s*\{[^}]*view-transition-name:\s*yy-bot\s*;/);
    expect(bot.match(/\.bot-overlay\s*\{([^}]*)\}/)[1]).not.toMatch(/view-transition-name/);
  });

  it("它那一組不做交叉淡入，也不做位置動畫：只顯示新畫面，原地不動", () => {
    expect(theme).toMatch(/::view-transition-group\(yy-bot\)\s*\{[^}]*animation:\s*none/);
    expect(theme).toMatch(/::view-transition-old\(yy-bot\)\s*\{[^}]*display:\s*none/);
    expect(theme).toMatch(/::view-transition-new\(yy-bot\)\s*\{[^}]*animation:\s*none/);
    expect(bot).not.toContain("::view-transition");
  });
});
