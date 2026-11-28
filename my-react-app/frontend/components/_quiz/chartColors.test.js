import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 稽核 D1-05／FE4-22：情境測驗兩張圖表的顏色一律取設計 token，不得再寫死色碼。
const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const strip = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

describe.each(['./situation_0judy_1.jsx', './situation_0judy_3.jsx'])('%s', (file) => {
  const code = strip(read(file));
  test('沒有 hex 色碼、rgba()、white／black 關鍵字', () => {
    expect(code).not.toMatch(HEX);
    expect(code).not.toMatch(/rgba?\(/);
    expect(code).not.toMatch(/["'](white|black)["']/);
  });
  test('有用設計 token', () => {
    expect(code).toMatch(/var\(--yy-/);
  });
});

test('情境測驗題型與表現的資料色取 --yy-data-*', () => {
  const code = read('./situation_0judy_3.jsx');
  for (const n of [1, 2, 3, 4, 5]) expect(code).toContain(`var(--yy-data-${n})`);
});
