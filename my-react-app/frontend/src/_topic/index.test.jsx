import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TopicPage from './index';

const ARTICLE = {
  id: 7, title: '織紋裡的語言', summary: '一段導言', image_url: 'https://res.cloudinary.com/demo/a.jpg',
  image_caption: '織布的手', category_label: '專題', source_label: '編輯部',
  published_at: '2026-10-09',
  content: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '小標' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '第二段第一行' }, { type: 'hardBreak' }, { type: 'text', text: '粗體字', marks: [{ type: 'bold' }] }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '項目一' }] }] }] },
      { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '一句引用' }] }] },
      { type: 'image', attrs: { src: 'https://res.cloudinary.com/demo/body.jpg', alt: '內文圖', title: '內文圖說' } },
    ],
  },
};

const renderAt = (path = '/topics/7') => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/topics/:id" element={<TopicPage />} />
      <Route path="/" element={<p>首頁</p>} />
    </Routes>
  </MemoryRouter>,
);

const respond = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('本期專題文章頁', () => {
  test('顯示標籤、h1 標題、導言、署名與日期、圖說、分段與小標內文', async () => {
    const fetchMock = vi.fn(() => respond(200, ARTICLE));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderAt();
    expect(await screen.findByRole('heading', { level: 1, name: '織紋裡的語言' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/adminapi/public/featured-topics/7/', expect.objectContaining({ signal: expect.anything() }));
    expect(screen.getByText('專題')).toBeInTheDocument();
    expect(screen.getByText('一段導言')).toBeInTheDocument();
    expect(screen.getByText('編輯部')).toBeInTheDocument();
    expect(screen.getByText('2026 年 10 月 9 日')).toHaveAttribute('datetime', '2026-10-09');
    expect(screen.getByText('織布的手').tagName).toBe('FIGCAPTION');
    expect(screen.getByRole('heading', { level: 2, name: '小標' })).toBeInTheDocument();
    expect(screen.getByText('第一段')).toBeInTheDocument();
    expect(container.querySelector('.tpage-body strong').textContent).toBe('粗體字');
    expect(container.querySelector('.tpage-body br')).not.toBeNull();
    expect(screen.getByText('項目一').closest('ul')).not.toBeNull();
    expect(container.querySelector('.tpage-body blockquote').textContent).toBe('一句引用');
    expect(screen.getByAltText('內文圖')).toHaveAttribute('src', 'https://res.cloudinary.com/demo/body.jpg');
    expect(screen.getByText('內文圖說').tagName).toBe('FIGCAPTION');
    await waitFor(() => expect(document.title).toBe('織紋裡的語言｜原語'));
  });

  test('內文裡的 HTML 當成純文字顯示；不安全的圖片與連結整個略過', async () => {
    const content = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '壞連結', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
        { type: 'image', attrs: { src: 'https://evil.example/a.jpg' } },
        { type: 'script', content: [] },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, content, image_url: '' })));
    const { container } = renderAt();
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('.tpage-body img')).toBeNull();
    expect(container.querySelector('.tpage-body a')).toBeNull();
    expect(screen.getByText('壞連結')).toBeInTheDocument();
  });

  test('正文裡的連結：站內路徑用路由連結，https 另開新視窗', async () => {
    const link = (href, text) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] });
    const content = { type: 'doc', content: [{ type: 'paragraph', content: [link('/quiz/select', '去測驗'), link('https://example.org/x', '外部')] }] };
    vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, content })));
    renderAt();
    expect(await screen.findByRole('link', { name: '去測驗' })).toHaveAttribute('href', '/quiz/select');
    const external = screen.getByRole('link', { name: /外部/ });
    expect(external).toHaveAttribute('target', '_blank');
    expect(external).toHaveAttribute('rel', 'noopener noreferrer');
  });

  // 稽核 FE2-14：後端詳情只檢查已發布，不檢查內文，正文區不能留白
  test('已發布但沒有內文的專題：文章頁照常有標題，正文區顯示「內容籌備中」', async () => {
    const empties = [
      {},
      null,
      { type: 'doc', content: [] },
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }, { type: 'paragraph' }] },
    ];
    for (const content of empties) {
      vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, content })));
      const view = renderAt();
      expect(await screen.findByRole('heading', { level: 1, name: '織紋裡的語言' })).toBeInTheDocument();
      const body = view.container.querySelector('.tpage-body');
      expect(body, JSON.stringify(content)).toHaveTextContent('內容籌備中，請稍後再來。');
      view.unmount();
    }
  });

  test('有內文時不顯示籌備中說明', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, ARTICLE)));
    renderAt();
    expect(await screen.findByText('第一段')).toBeInTheDocument();
    expect(screen.queryByText('內容籌備中，請稍後再來。')).toBeNull();
  });

  test('內文只有一張圖也算有內容，不顯示籌備中', async () => {
    const content = { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://res.cloudinary.com/demo/body.jpg', alt: '只有圖' } }] };
    vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, content })));
    renderAt();
    expect(await screen.findByAltText('只有圖')).toBeInTheDocument();
    expect(screen.queryByText('內容籌備中，請稍後再來。')).toBeNull();
  });

  // 稽核 FE2-17：頭圖與首頁專題卡片用同一支網址檢查
  test('頭圖網址不合格（javascript:、協定相對、反斜線、http）：不輸出圖區，文章照常', async () => {
    for (const image_url of ['javascript:alert(1)', '//evil.example/a.jpg', '/\\evil.example/a.jpg', 'http://example.org/a.jpg', 'data:image/png;base64,AAAA']) {
      vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, image_url })));
      const view = renderAt();
      await screen.findByRole('heading', { level: 1 });
      expect(view.container.querySelector('.tpage-figure'), image_url).toBeNull();
      expect(screen.getByText('第一段')).toBeInTheDocument();
      view.unmount();
    }
  });

  test('頭圖是合格的 https 網址：照常顯示', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, ARTICLE)));
    const { container } = renderAt();
    await screen.findByRole('heading', { level: 1 });
    expect(container.querySelector('.tpage-figure img')).toHaveAttribute('src', ARTICLE.image_url);
  });

  test('沒有圖、導言、署名時對應區塊整個不輸出，不留空框', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, { ...ARTICLE, image_url: '', summary: '', source_label: '', category_label: '', published_at: '' })));
    const { container } = renderAt();
    await screen.findByRole('heading', { level: 1 });
    expect(container.querySelector('.tpage-figure')).toBeNull();
    expect(container.querySelector('.tpage-lede')).toBeNull();
    expect(container.querySelector('.tpage-byline')).toBeNull();
    expect(container.querySelector('.tpage-kicker')).toBeNull();
  });

  test('圖片載入失敗就隱藏整個圖區，文章照常閱讀', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, ARTICLE)));
    const { container } = renderAt();
    await screen.findByRole('heading', { level: 1 });
    fireEvent.error(container.querySelector('.tpage-figure img'));
    expect(container.querySelector('.tpage-figure')).toBeNull();
    expect(screen.getByText('第一段')).toBeInTheDocument();
  });

  test('載入中先顯示骨架與報讀文字', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const { container } = renderAt();
    expect(container.querySelectorAll('.yy-skeleton').length).toBeGreaterThan(0);
    expect(screen.getByRole('status')).toHaveTextContent('載入中');
  });

  test('404：顯示找不到，有回首頁連結，沒有重新載入鈕', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(404, { detail: 'x' })));
    renderAt();
    expect(await screen.findByRole('heading', { level: 1, name: '找不到這篇專題' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '回首頁' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: '重新載入' })).toBeNull();
  });

  test('其他失敗：顯示錯誤與重新載入，按了會重打並恢復', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(() => (fail ? respond(500, {}) : respond(200, ARTICLE))));
    renderAt();
    expect(await screen.findByRole('alert')).toHaveTextContent('目前無法載入專題');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '重新載入' }));
    expect(await screen.findByRole('heading', { level: 1, name: '織紋裡的語言' })).toBeInTheDocument();
  });

  test('網路錯誤也走錯誤畫面，不是空白', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    renderAt();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  test('網址的 id 會編碼後才送出請求', async () => {
    const fetchMock = vi.fn(() => respond(404, {}));
    vi.stubGlobal('fetch', fetchMock);
    renderAt('/topics/a%2Fb');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/adminapi/public/featured-topics/a%2Fb/');
  });
});

describe('本文目錄（Apple 化步驟 4-9）', () => {
  const h2 = (t) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });
  const withHeadings = (n) => ({ ...ARTICLE, content: { type: 'doc', content: Array.from({ length: n }, (_, i) => h2(`小標${i + 1}`)) } });

  test('h2 少於 3 個不顯示目錄', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, withHeadings(2))));
    renderAt();
    await screen.findByRole('heading', { level: 2, name: '小標2' });
    expect(screen.queryByRole('navigation', { name: '本文目錄' })).toBeNull();
  });

  test('3 個以上顯示目錄，每個連結指向真的有那個 id 的標題', async () => {
    vi.stubGlobal('fetch', vi.fn(() => respond(200, withHeadings(3))));
    const { container } = renderAt();
    const toc = await screen.findByRole('navigation', { name: '本文目錄' });
    const links = toc.querySelectorAll('a');
    expect(links).toHaveLength(3);
    links.forEach((a, i) => expect(container.querySelector(a.getAttribute('href'))).toHaveTextContent(`小標${i + 1}`));
  });
});
