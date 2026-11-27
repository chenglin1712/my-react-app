import { describe, expect, test } from 'vitest';
import { classifyLink, isSafeHttpsUrl, isSafeInternalPath } from './safeLinks';

// 稽核 FE2-10：首頁的站內路徑判斷要擋下瀏覽器會解析成外站的各種寫法
describe('isSafeInternalPath', () => {
  test('一般站內路徑（含查詢字串、錨點）可以', () => {
    ['/', '/announcements', '/topics/7', '/search?q=a//b', '/a#b', '/a/b/'].forEach((path) => {
      expect(isSafeInternalPath(path), path).toBe(true);
    });
  });

  test('協定相對網址、反斜線、解析後變成 // 的寫法、控制字元、其他協定一律不行', () => {
    [
      '//evil.com', '/\\evil.com', '\\\\evil.com', '/.//evil.com', '/..//evil.com', '/./\\evil.com',
      'javascript:alert(1)', 'https://example.com', 'evil.com', 'announcements', '',
      '/a\tb', '/a\nb', '/a\u0000b', '/a\u007fb', '/a\u0085b', ' /a',
      null, undefined, 5, {},
    ].forEach((value) => {
      expect(isSafeInternalPath(value), JSON.stringify(value)).toBe(false);
    });
  });
});

describe('isSafeHttpsUrl', () => {
  test('只收 https、要有主機、不得夾帶帳密或反斜線', () => {
    expect(isSafeHttpsUrl('https://example.org/a?b=1')).toBe(true);
    ['http://example.org', 'https://user:pw@evil.com', 'https://user@evil.com', 'https:\\\\evil.com',
      'https:/evil.com', 'javascript:alert(1)', '//evil.com', 'https://exa\nmple.org', '', null].forEach((value) => {
      expect(isSafeHttpsUrl(value), JSON.stringify(value)).toBe(false);
    });
  });
});

describe('classifyLink', () => {
  test('站內、外部、不安全三種結果', () => {
    expect(classifyLink('/announcements')).toEqual({ href: '/announcements', external: false });
    expect(classifyLink('https://example.org/x')).toEqual({ href: 'https://example.org/x', external: true });
    ['/\\evil.com', '//evil.com', '/.//evil.com', 'javascript:alert(1)', ''].forEach((value) => {
      expect(classifyLink(value), value).toBeNull();
    });
  });
});
