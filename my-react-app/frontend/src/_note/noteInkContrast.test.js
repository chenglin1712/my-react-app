import { describe, test, expect } from "vitest";
import { contrastOnWhite, readableNoteInk, NOTE_INK_MIN_CONTRAST } from "./noteInkContrast";

// 稽核 D1-11
describe("readableNoteInk", () => {
  test("對比不足的舊色（亮紅、亮藍、橘）改成主文字色", () => {
    for (const c of ["#ff0000", "rgb(255, 165, 0)", "orange", "#09f"]) {
      const out = readableNoteInk(`<p><span style="color: ${c}; font-size: 16px">很開心</span></p>`);
      expect(out).toContain("color: var(--yy-calm-text)");
      expect(out).toContain("font-size: 16px");
    }
  });

  test("對比足夠的色（純黑、新色票）原樣保留", () => {
    for (const c of ["#000000", "rgb(0, 0, 0)", "#7E5239", "#2F4A6D", "#292D31"]) {
      const html = `<span style="color: ${c}">字</span>`;
      expect(readableNoteInk(html)).toBe(html);
    }
    expect(contrastOnWhite("#7E5239")).toBeGreaterThanOrEqual(NOTE_INK_MIN_CONTRAST);
  });

  test("有自訂底色（螢光筆）或看不懂的顏色不處理，沒有顏色的 HTML 原樣回傳", () => {
    const marked = `<span style="color: #ff0; background-color: #222">字</span>`;
    expect(readableNoteInk(marked)).toBe(marked);
    const hsl = `<span style="color: hsl(0 100% 50%)">字</span>`;
    expect(readableNoteInk(hsl)).toBe(hsl);
    expect(readableNoteInk("<p>純文字</p>")).toBe("<p>純文字</p>");
    expect(readableNoteInk(undefined)).toBeUndefined();
  });
});
