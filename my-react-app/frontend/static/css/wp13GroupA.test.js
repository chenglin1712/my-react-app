// @vitest-environment node
//
// WP-13 A 組（遊戲、首頁、搜尋樣式）守門：D1-01／02／03／09、D2-01／02／05／12／14／20／21。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(ROOT, "..", "..");
const read = (...p) => readFileSync(join(FRONTEND, ...p), "utf8").replace(/\r\n/g, "\n");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

const rulesOf = (text) => {
  const rules = [];
  const stack = [];
  let buf = "";
  for (const ch of strip(text)) {
    if (ch === "{") { stack.push(buf.trim().replace(/\s+/g, " ")); buf = ""; }
    else if (ch === "}") {
      const prelude = stack.pop();
      if (prelude !== undefined && !prelude.startsWith("@")) rules.push({ selector: prelude, body: buf, atRules: stack.filter((p) => p.startsWith("@")) });
      buf = "";
    } else buf += ch;
  }
  return rules;
};
const find = (rules, selector, at) => rules.find((r) => r.selector === selector && (at ? r.atRules.some((a) => at.test(a)) : r.atRules.length === 0));

describe("D1-01／D1-02 遊戲專區 bento", () => {
  const rules = rulesOf(read("static", "css", "_game", "index.css"));

  it("桌面大卡不被拉伸成右欄三卡總高（align-self: start）", () => {
    expect(find(rules, ".gamehub-card--feature").body).toMatch(/align-self:\s*start/);
  });

  it("手機：卡片區側邊留白 16px（--yy-space-4），大卡封面改 16/7、不 sticky", () => {
    const m = /max-width:\s*720px/;
    expect(find(rules, ".gamehub-grid-section", m).body).toMatch(/padding-inline:\s*var\(--yy-space-4\)/);
    expect(find(rules, ".gamehub-card--feature .gamehub-card-cover", m).body).toMatch(/aspect-ratio:\s*16 \/ 7/);
    expect(find(rules, ".gamehub-card--feature", m).body).toMatch(/position:\s*static/);
  });
});

describe("D1-03／D1-09 對比", () => {
  it("過期日期用 --yy-calm-block-accent 原色，不再混 75%", () => {
    const rules = rulesOf(read("static", "css", "_home", "calendar.css"));
    expect(find(rules, '.exam-card[data-state="past"] .exam-date').body).toMatch(/color:\s*var\(--yy-calm-block-accent\);/);
  });

  it("敘事未啟用步驟不整步降透明度：只有標題退到 0.6，編號與說明走顏色", () => {
    const rules = rulesOf(read("static", "css", "_home", "story.css"));
    expect(find(rules, ".home-story__step").body).not.toMatch(/opacity:/);
    const title = find(rules, ".home-story__step b, .home-story__step h3").body;
    expect(Number(title.match(/opacity:\s*([\d.]+)/)[1])).toBeGreaterThanOrEqual(0.6);
    expect(find(rules, ".home-story__step.is-on b, .home-story__step.is-on h3").body).toMatch(/opacity:\s*1/);
    expect(find(rules, ".home-story__num").body).toMatch(/color:\s*var\(--yy-calm-text-sub\)/);
  });
});

describe("D2-01 hover 上浮要排除減少動態", () => {
  const files = [
    ["_game", "zone.css"],
    ["_game", "gameTribeSelect.css"],
    ["_game", "pronunciation.css"],
    ["_game", "sentence.css"],
    ["_game", "listening.css"],
    ["_quiz", "quiz_panel_start.css"],
    ["_home", "promoVideo.css"],
  ];
  files.forEach(([dir, name]) => {
    it(`${dir}/${name}：hover 位移或縮放要嘛包在 no-preference 內，要嘛在減少動態下有 transform: none 的重設`, () => {
      const rules = rulesOf(read("static", "css", dir, name));
      const hits = rules.filter((r) => /:hover/.test(r.selector) && /transform:\s*(translate|scale)/.test(r.body));
      expect(hits.length).toBeGreaterThan(0);
      hits.forEach((r) => {
        if (r.atRules.some((x) => /prefers-reduced-motion:\s*no-preference/.test(x))) return;
        const reset = rules.some((q) => q.atRules.some((x) => /prefers-reduced-motion:\s*reduce/.test(x)) && /transform:\s*none/.test(q.body) && q.selector.split(",").map((x) => x.trim()).includes(r.selector));
        expect(reset, r.selector).toBe(true);
      });
    });
  });

  it("報頭「原語」沒有 hover／active 的位移與縮放（D2-14）", () => {
    const rules = rulesOf(read("static", "css", "_home", "masthead.css"));
    expect(rules.filter((r) => /\.home-mast__ch:(hover|active)/.test(r.selector))).toHaveLength(0);
    expect(find(rules, ".home-mast__ch").body).not.toMatch(/transition/);
  });
});

describe("D2-02 報頭進場在全站規格內", () => {
  const css = read("static", "css", "_home", "masthead.css");
  it("淡入加上移 8px、--dur-base、字間錯開不超過 80ms，沒有 filter 模糊", () => {
    const rules = rulesOf(css);
    const body = find(rules, ".home-mast__ch", /no-preference/).body;
    expect(body).toMatch(/animation:\s*home-mast-in var\(--dur-base\) var\(--ease-out\)/);
    expect(body).toMatch(/calc\(var\(--i\) \* 80ms\)/);
    const frames = strip(css).match(/@keyframes home-mast-in\s*\{[\s\S]*?\n\}/)[0];
    expect(frames).toMatch(/translateY\(8px\)/);
    expect(frames).not.toMatch(/filter|blur/);
  });
});

describe("D2-05 單詞詳情遮罩不再模糊", () => {
  it("遮罩只變暗，backdrop-filter 為 none（卡片本身已是毛玻璃）", () => {
    const rules = rulesOf(read("static", "css", "_search", "wordSheet.css"));
    const r = find(rules, ".word-sheet-backdrop.offcanvas-backdrop, .word-sheet-backdrop.modal-backdrop");
    expect(r.body).toMatch(/background-color:\s*var\(--yy-scrim\)/);
    expect(r.body).toMatch(/(?<!-webkit-)backdrop-filter:\s*none/);
    expect(r.body).not.toMatch(/blur\(/);
  });
});

describe("D2-12 敘事進度變數只寫在進度條", () => {
  it("HomeStory 不再對舞台 setProperty --story-f，改寫 progressRef", () => {
    const src = read("components", "_home", "HomeStory.jsx");
    expect(src).not.toMatch(/stage\.style\.setProperty/);
    expect(src).toMatch(/progressRef\.current\?\.style\.setProperty\("--story-f"/);
    expect(src).toMatch(/className="home-story__progress" ref=\{progressRef\}/);
  });
});

describe("D2-20 首頁第一屏不包捲到才進場", () => {
  it("第一屏三欄用 .yy-fade-up，只有本期專題仍是 RevealOnView", () => {
    const src = read("src", "_home", "index.jsx");
    expect(src.match(/<RevealOnView/g)).toHaveLength(1);
    expect(src).toMatch(/<RevealOnView><FeaturedTopics/);
    expect(src).toMatch(/className="home-first__lead yy-fade-up"/);
  });
});

describe("D2-21 開機畫面品牌字延後淡入", () => {
  it("boot-in 動畫有 300ms 延遲，且仍是 both（延遲期間維持透明起點）", () => {
    const html = readFileSync(join(FRONTEND, "..", "index.html"), "utf8");
    expect(html).toMatch(/\.boot-shell__name\s*\{[^}]*animation:\s*boot-in 600ms [^;]*\s300ms both;/);
  });
});

describe("WP-13 整合收尾：D2-11／D2-20／D2-01 殘留", () => {
  it("D2-11：首頁導覽吸附的選單左內距用 --dur-base 與 --ease-out，不用彈簧", () => {
    const rules = rulesOf(read("static", "css", "navigation", "Navbar.css"));
    const r = find(rules, ".navbar--magazine .menu", /min-width:\s*1201px/);
    expect(r.body).toMatch(/transition:\s*padding-left var\(--dur-base\) var\(--ease-out\)/);
    expect(r.body).not.toMatch(/spring/);
  });

  it("D2-20：列印時 .yy-reveal 直接顯示終態；RevealOnView 註解與實際 8px 一致", () => {
    const rules = rulesOf(read("static", "css", "default", "theme-v2.css"));
    const r = find(rules, ".yy-reveal", /^@media print/);
    expect(r.body).toMatch(/opacity:\s*1/);
    expect(r.body).toMatch(/transform:\s*none/);
    expect(read("components", "ui", "RevealOnView.jsx")).not.toMatch(/16px/);
  });

  it("D2-01：後台統計卡與情境題選項在減少動態下 hover 不位移", () => {
    const reduce = /prefers-reduced-motion:\s*reduce/;
    const dash = rulesOf(read("static", "css", "_admin", "dashboard.css"));
    expect(find(dash, ".admin-stat-link:hover", reduce).body).toMatch(/transform:\s*none/);
    const quiz = rulesOf(read("static", "css", "_quiz", "scenario_quiz.css"));
    expect(find(quiz, '.scenario-quiz-option:hover:not([aria-disabled="true"])', reduce).body).toMatch(/transform:\s*none/);
  });
});
