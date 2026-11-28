// @vitest-environment node
//
// FE4-11 守門：複習頁兩欄不可再寫死 inline 50%，且手機斷點要把兩欄堆疊。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(ROOT, "_quiz/review.css"), "utf8").split(String.fromCharCode(13)).join("");
const jsx = readFileSync(join(ROOT, "../../components/_quiz/review.jsx"), "utf8");

describe("複習頁響應式（FE4-11）", () => {
  it("review.jsx 不再用 inline style 寫死 50% 寬", () => {
    expect(jsx).not.toMatch(/width:\s*"50%"/);
    expect(jsx).toContain("review-main-col");
  });

  it("720px 以下 .review-container 改直排、左欄滿寬", () => {
    const m = css.match(/@media \(max-width: 720px\) \{([\s\S]*?)^\}/m);
    expect(m).not.toBeNull();
    expect(m[1]).toMatch(/\.review-container\s*\{[^}]*flex-direction:\s*column/);
    expect(m[1]).toMatch(/\.review-main-col\s*\{[^}]*width:\s*100%/);
  });
});
