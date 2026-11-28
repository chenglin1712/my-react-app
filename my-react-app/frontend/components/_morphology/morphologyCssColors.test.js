import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 稽核 D1-06（WP-12 驗證後修正）：路徑改用 import.meta.url，不依賴 process.cwd()（eslint no-undef，且非根目錄執行會找不到檔）。
// 在 jsdom 環境下 new URL(相對路徑, import.meta.url) 會得到非 file 的 URL（The URL must be of scheme file），
// 所以比照 css 資料夾其他測試，直接對 import.meta.url 字串做 fileURLToPath 再用 path.resolve 組路徑。
// 稽核 D1-06：詞素面板不再用舊紅、舊藍、舊金與寫死的淡紫，避免變成頁面上第二、第三個強調色。
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../static/css/_morphology/index.css'), 'utf8');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('_morphology/index.css 色彩', () => {
  test('沒有寫死色碼', () => {
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
  test.each(['--yy-red', '--yy-blue', '--yy-gold', '--yy-green', '--yy-ink', '--yy-cream'])('不使用舊色 %s', (token) => {
    expect(code).not.toContain(`var(${token}`);
  });
  test('焦點框一律用 --yy-ui-focus-ring，不自己畫藍框', () => {
    const outlines = code.match(/outline:[^;]+;/g) ?? [];
    expect(outlines.length).toBeGreaterThan(0);
    outlines.forEach((o) => expect(o).toContain('var(--yy-ui-focus-ring)'));
  });
  test('重疊詞綴用虛線加淡階底，不只靠顏色區分', () => {
    expect(code).toMatch(/\.yy-morph-seg-redup\s*\{[^}]*var\(--yy-calm-tint-olive-3\)[^}]*dashed/);
  });
});
