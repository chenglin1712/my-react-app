import { describe, expect, test } from 'vitest';
import { pickHeroCard } from './heroCardContent';

// 稽核 FE2-02：沒有影片時第一屏左欄的備援資料
describe('pickHeroCard', () => {
  const base = { hero_image_url: 'https://res.cloudinary.com/demo/hero.jpg', hero_link_url: '/announcements', hero_title_override: ' 本月主打 ' };

  test('有可用的圖片才有主打圖卡；標題去空白，連結分成站內／外部', () => {
    expect(pickHeroCard(base)).toEqual({
      imageUrl: base.hero_image_url, title: '本月主打', link: { href: '/announcements', external: false },
    });
    expect(pickHeroCard({ ...base, hero_link_url: 'https://example.org/x' }).link).toEqual({ href: 'https://example.org/x', external: true });
  });

  test('沒有圖片或圖片網址不合格：不算有主打圖卡（只有標題或連結的卡片是空框）', () => {
    ['', null, 'javascript:alert(1)', '//evil.example/a.jpg', 'http://example.org/a.jpg'].forEach((hero_image_url) => {
      expect(pickHeroCard({ ...base, hero_image_url }), String(hero_image_url)).toBeNull();
    });
    [null, undefined, {}].forEach((config) => expect(pickHeroCard(config)).toBeNull());
  });

  test('連結不安全或空白：圖卡仍在，但沒有連結', () => {
    ['/\\evil.com', '//evil.com', '/.//evil.com', 'javascript:alert(1)', ''].forEach((hero_link_url) => {
      expect(pickHeroCard({ ...base, hero_link_url }).link, hero_link_url).toBeNull();
    });
  });
});
