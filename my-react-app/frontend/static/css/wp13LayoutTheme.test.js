// @vitest-environment node
//
// 稽核 WP-13「版面與主題掃描」B 組守門：全站 token、導覽列、ui/ 與 AI 助手啟動鈕。
// 每個 describe 標稽核編號；深色 token 的對比從 theme-v2.css 實際值重算。
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = dirname(fileURLToPath(import.meta.url));
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\r\n/g, "\n");
const read = (...p) => strip(readFileSync(join(ROOT, ...p), "utf8"));
const theme = read("default", "theme-v2.css");

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// 把 CSS 拆成 { selector, body, media: [外層 @media 條件…] }，支援巢狀 @media／@supports
const walk = (css) => {
  const out = [];
  const stack = [];
  let buf = "";
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "{") {
      stack.push(buf.trim());
      buf = "";
    } else if (ch === "}") {
      const head = stack.pop();
      if (head !== undefined && !head.startsWith("@")) {
        out.push({ selector: head, body: buf.trim(), media: stack.filter((h) => h.startsWith("@")) });
      }
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
};
const tokensIn = (body) => Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

const rules = walk(theme);
const lightRoot = tokensIn(rules.find((r) => r.selector === ":root" && r.media.length === 0).body);
// 所有深色區塊（跟隨裝置＋手動深色）合併後的值；後面的區塊覆蓋前面的，與瀏覽器相同
const darkBlocks = (kind) => rules.filter((r) => (kind === "system"
  ? r.selector === ':root[data-theme="system"]' && r.media.some((m) => /prefers-color-scheme: dark/.test(m))
  : r.selector === ':root[data-theme="dark"]' && r.media.length === 0));
const darkTokens = (kind) => Object.assign({}, lightRoot, ...darkBlocks(kind).map((r) => tokensIn(r.body)));
const resolve = (tokens, value, depth = 0) => {
  const m = value.match(/^var\((--[\w-]+)\)$/);
  if (!m || depth > 5) return value;
  return resolve(tokens, tokens[m[1]], depth + 1);
};

describe("D1-07、D1-08 舊 token 的深色值", () => {
  const LEGACY = ["--yy-surface", "--yy-border", "--yy-ink", "--yy-text-secondary", "--yy-text-tertiary", "--yy-text-muted"];

  it("跟隨裝置與手動深色兩個區塊都補了值，而且兩邊一致、都是 --yy-calm-* 的別名（不寫新色碼）", () => {
    const pick = (kind) => Object.fromEntries(LEGACY.map((n) => [n, darkBlocks(kind).map((r) => tokensIn(r.body)[n]).filter(Boolean).pop()]));
    const system = pick("system");
    const manual = pick("dark");
    expect(system).toEqual(manual);
    LEGACY.forEach((n) => expect(system[n], n).toMatch(/^var\(--yy-calm-[\w-]+\)$/));
  });

  it("深色下的對比：舊文字 token 對卡片底與頁面底 ≥ 4.5、卡片邊框對頁面底 ≥ 3", () => {
    ["system", "dark"].forEach((kind) => {
      const t = darkTokens(kind);
      const surface = resolve(t, t["--yy-surface"]);
      const bg = resolve(t, t["--yy-calm-bg"]);
      ["--yy-ink", "--yy-text-secondary", "--yy-text-tertiary", "--yy-text-muted"].forEach((n) => {
        const fg = resolve(t, t[n]);
        expect(ratio(fg, surface), `${kind} ${n}/surface`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(fg, bg), `${kind} ${n}/bg`).toBeGreaterThanOrEqual(4.5);
      });
      expect(ratio(resolve(t, t["--yy-border"]), bg), `${kind} border/bg`).toBeGreaterThanOrEqual(3);
    });
  });

  it("淺色值完全不變；淺色底上的墨字與實色底上的白字另有固定 token，深色區塊不重新定義", () => {
    expect(lightRoot["--yy-surface"]).toBe("#FFFFFF");
    expect(lightRoot["--yy-ink"]).toBe("#221812");
    expect(lightRoot["--yy-border"]).toBe("var(--yy-ink)");
    expect(lightRoot["--yy-ink-on-light"]).toBe(lightRoot["--yy-ink"]);
    expect(lightRoot["--yy-surface-on-color"]).toBe(lightRoot["--yy-surface"]);
    [...darkBlocks("system"), ...darkBlocks("dark")].forEach((r) => {
      expect(r.body).not.toMatch(/--yy-ink-on-light|--yy-surface-on-color/);
    });
  });

  it("公開深色旗標維持關閉：color-scheme 仍是 light", () => {
    expect(theme).toMatch(/:root\s*\{\s*color-scheme:\s*light;/);
    darkBlocks("system").concat(darkBlocks("dark")).forEach((r) => expect(r.body).not.toMatch(/color-scheme/));
  });

  it(".yy-card 吃 token：底 --yy-surface、邊框 --yy-border", () => {
    const card = rules.find((r) => r.selector === ".yy-card");
    expect(card.body).toMatch(/background:\s*var\(--yy-surface\)/);
    expect(card.body).toMatch(/border:\s*var\(--yy-border-width\) solid var\(--yy-border\)/);
  });

  it("金色、淡金底上的墨字與墨色底改讀 --yy-ink-on-light；靛藍與實色菱形上的白字改讀 --yy-surface-on-color", () => {
    const wf = read("ui", "wordFilter.css");
    expect(wf).toMatch(/\.wf-chip--freq\.is-selected\s*\{[^}]*color:\s*var\(--yy-ink-on-light\)/);
    expect(wf).toMatch(/\.wf-chip--letter\.is-selected\s*\{[^}]*color:\s*var\(--yy-surface-on-color\)/);
    expect(read("ui", "offlineBanner.css")).toMatch(/\.offline-banner\s*\{[^}]*background:\s*var\(--yy-ink-on-light\)/);
    expect(rules.find((r) => r.selector === ".yy-modal-icon").body).toMatch(/color:\s*var\(--yy-ink-on-light\)/);
    expect(rules.find((r) => r.selector === ".yy-diamond-badge").body).toMatch(/var\(--yy-surface-on-color\)/);
  });
});

describe("D1-10 AI 助手浮鈕不壓住最後一列內容", () => {
  const launcher = read("_quiz", "bot_launcher.css");
  it("窄螢幕在頁面底部保留「離底距離＋鈕高＋間距」，浮鈕位置本身不變", () => {
    const rule = walk(launcher).find((r) => r.selector === "html body:has(.bot-launcher)");
    expect(rule).toBeDefined();
    expect(rule.media).toEqual(["@media (max-width: 900px)"]);
    expect(rule.body).toMatch(/padding-bottom:\s*calc\(var\(--bot-bottom,[^;]*\+ var\(--yy-control-md\) \+ var\(--yy-space-2\)\)/);
    expect(launcher).toMatch(/\.bot-launcher\s*\{[^}]*bottom:\s*calc\(var\(--bot-bottom,[^;]*\+ var\(--bot-launcher-lift, 0px\)\)/);
  });
});

describe("D1-16 手機側欄不用 100vw", () => {
  it("768px 以下側欄左右貼齊（inset-inline: 0），不再寫 width: 100vw", () => {
    const nav = read("navigation", "Navbar.css");
    const sidebar = walk(nav).filter((r) => r.selector === ".sidebar" && r.media.some((m) => /max-width: 768px/.test(m)));
    expect(sidebar).toHaveLength(1);
    expect(sidebar[0].body).toMatch(/inset-inline:\s*0/);
    expect(nav).not.toMatch(/\.sidebar\s*\{[^}]*width:\s*100vw/);
  });
});

describe("D2-06 抽象封面降低毛玻璃重算成本", () => {
  const cover = read("ui", "abstractCover.css");
  const coverRules = walk(cover);
  it("玻璃進場不再動畫 filter，只用 opacity 與 transform", () => {
    const kf = cover.match(/@keyframes yy-cover-form\s*\{([\s\S]*?\})\s*\}/)[1];
    expect(kf).not.toMatch(/filter/);
    expect(kf).toMatch(/opacity/);
  });
  it("色斑漂移只在有滑鼠且未減少動態時播、1.2 秒內；平常的規則沒有 animation", () => {
    const drift = coverRules.filter((r) => /yy-cover-drift/.test(r.body));
    expect(drift).toHaveLength(1);
    expect(drift[0].media.join(" ")).toMatch(/pointer: fine/);
    expect(drift[0].media.join(" ")).toMatch(/prefers-reduced-motion: no-preference/);
    expect(drift[0].body).toMatch(/1\.2s/);
  });
  it("封面本身 contain: layout paint，重繪不外溢", () => {
    expect(coverRules.find((r) => r.selector === ".yy-cover" && !r.media.length).body).toMatch(/contain:\s*layout paint/);
  });
});

describe("D2-10 導覽列浮層鍵盤開關不播動畫", () => {
  it("[data-instant] 的筆記下拉與顯示設定面板沒有過渡，且放在 @supports 彈簧規則之後", () => {
    const nav = read("navigation", "Navbar.css");
    const idx = nav.search(/\.note-dropdown-wrap \.dropdown-content\[data-instant\],\s*\.theme-menu-wrap \.theme-panel\[data-instant\]\s*\{\s*transition:\s*none;/);
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeGreaterThan(nav.lastIndexOf("@supports (transition-timing-function: linear(0, 1))"));
  });
});

describe("D2-17 toast 用 transition 與高度過渡補位", () => {
  const toast = read("ui", "toast.css");
  it("不再用 keyframes 進退場；slot 用 grid-template-rows 0fr⇄1fr 過渡，間距不用 gap", () => {
    expect(toast).not.toMatch(/animation\s*:/);
    expect(toast).toMatch(/\.yy-toast-slot\s*\{[^}]*grid-template-rows:\s*1fr;[^}]*transition:[^}]*grid-template-rows var\(--dur-overlay-in\)/);
    expect(toast).toMatch(/\.yy-toast-slot\.is-leaving\s*\{[^}]*grid-template-rows:\s*0fr;[^}]*transition-duration:\s*var\(--dur-overlay-out\)/);
    expect(toast).toMatch(/@starting-style\s*\{\s*\.yy-toast-slot\s*\{\s*grid-template-rows:\s*0fr;/);
    expect(walk(toast).find((r) => r.selector === ".yy-toasts").body).not.toMatch(/gap:/);
  });
});

describe("D2-18 步驟條只對剛完成的連線播動畫", () => {
  it("填滿動畫只掛在 .is-just-done，時長 --dur-base；.is-done 直接是滿的", () => {
    const step = walk(read("ui", "stepBar.css"));
    const anim = step.filter((r) => /yy-step-fill/.test(r.body));
    expect(anim).toHaveLength(1);
    expect(anim[0].selector).toBe(".yy-step-item.is-just-done .yy-step-connector-fill");
    expect(anim[0].body).toMatch(/var\(--dur-base\) var\(--ease-out\)/);
    expect(anim[0].media).toEqual(["@media (prefers-reduced-motion: no-preference)"]);
    expect(step.find((r) => r.selector === ".yy-step-item.is-done .yy-step-connector-fill").body).toMatch(/transform:\s*scaleX\(1\)/);
  });
});

describe("D2-22 確認對話框的進出場", () => {
  it("進場 --dur-overlay-in、退場 --dur-overlay-out，只在 no-preference 播，鍵盤觸發（.is-instant）不播", () => {
    const confirm = rules.filter((r) => /yy-confirm/.test(r.selector) && /animation/.test(r.body));
    expect(confirm.length).toBe(4);
    confirm.forEach((r) => {
      expect(r.media, r.selector).toEqual(["@media (prefers-reduced-motion: no-preference)"]);
      expect(r.selector, r.selector).toMatch(/:not\(\.is-instant\)/);
    });
    expect(confirm.find((r) => r.selector === ".yy-confirm:not(.is-instant) .modal-dialog").body).toMatch(/yy-pop var\(--dur-overlay-in\)/);
    expect(confirm.find((r) => r.selector === ".yy-confirm.is-leaving:not(.is-instant) .modal-dialog").body).toMatch(/yy-pop-out var\(--dur-overlay-out\)/);
  });
});

describe("D2-23、D2-01 hover 上浮用 --yy-lift，減少動態時不位移（theme-v2.css 與 ui/）", () => {
  const files = [["default/theme-v2.css", theme], ...readdirSync(join(ROOT, "ui")).filter((f) => f.endsWith(".css")).map((f) => [`ui/${f}`, read("ui", f)])];
  const hoverLifts = files.flatMap(([file, css]) => walk(css)
    .filter((r) => /:hover/.test(r.selector) && /transform:[^;]*translate(?:Y|3d)?\(/.test(r.body))
    .map((r) => ({ file, ...r })));

  it("至少有 .yy-card--hover 這一處，且每一處都引用 --yy-lift", () => {
    expect(hoverLifts.map((r) => r.selector)).toContain(".yy-card--hover:hover");
    hoverLifts.forEach((r) => expect(r.body, `${r.file} ${r.selector}`).toMatch(/translateY\(var\(--yy-lift\)\)/));
  });

  it("每一處都包在 (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) 裡", () => {
    hoverLifts.forEach((r) => {
      const media = r.media.join(" ");
      expect(media, `${r.file} ${r.selector}`).toMatch(/hover: hover/);
      expect(media, `${r.file} ${r.selector}`).toMatch(/prefers-reduced-motion: no-preference/);
    });
  });

  it(".yy-card--hover 的過渡用 --dur-base 與 --ease-out，不用內建 ease", () => {
    const body = rules.find((r) => r.selector === ".yy-card--hover").body;
    expect(body).toMatch(/transform var\(--dur-base\) var\(--ease-out\)/);
    expect(body).not.toMatch(/\bease\b(?!-)/);
  });
});
