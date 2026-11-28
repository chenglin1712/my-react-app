import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AnnouncementsPage from './index';

// 列表端點不帶內文與 tribes，只有 has_body（稽核 FE2-09）
const item = (id, over = {}) => ({
  id, title: `公告${id}`, category: 'announcement', cover_image_url: '',
  link_url: '', is_pinned: false, publish_at: '2026-10-01T00:00:00Z', display_date_text: `2026/10/${String(id).padStart(2, '0')}`,
  source_tag: '', has_body: false, ...over,
});

// 假的公開端點：依 category、limit、offset 切片，count 是符合條件的總數；
// /announcements/<id>/ 是單則端點，回 bodies[id]
function stubApi(all, bodies = {}) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url) => {
    calls.push(url);
    const detail = /\/public\/announcements\/(\d+)\/$/.exec(url);
    if (detail) {
      const id = Number(detail[1]);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ...item(id), has_body: true, body: bodies[id] ?? '' }) });
    }
    const params = new URL(url, 'http://x').searchParams;
    const category = params.get('category');
    const limit = Number(params.get('limit'));
    const offset = Number(params.get('offset'));
    const filtered = category ? all.filter((a) => a.category === category) : all;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: filtered.length, results: filtered.slice(offset, offset + limit) }) });
  }));
  return calls;
}

const renderPage = () => render(<MemoryRouter><AnnouncementsPage /></MemoryRouter>);

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('所有公告頁', () => {
  test('標題是 h1，有回首頁連結；列出公告，每則是 h2 標題加日期與分類標籤', async () => {
    stubApi([item(1), item(2, { category: 'exam' })]);
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: '最新公告' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /回首頁/ })).toHaveAttribute('href', '/');
    expect(await screen.findByRole('heading', { level: 2, name: '公告1' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('2026/10/01')).toBeInTheDocument();
    expect(within(screen.getByRole('list')).getByText('考試')).toHaveAttribute('data-tag', '考試');
    expect(screen.getByRole('status')).toHaveTextContent('全部共 2 則');
  });

  test('有網址的公告是另開新視窗的連結，沒網址的不是連結', async () => {
    stubApi([item(1, { link_url: 'https://example.org/a' }), item(2)]);
    renderPage();
    const link = await screen.findByRole('link', { name: /公告1/ });
    expect(link).toHaveAttribute('href', 'https://example.org/a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveTextContent('（另開新視窗）');
    expect(screen.queryByRole('link', { name: /公告2/ })).toBeNull();
  });

  test('載入中先顯示骨架，不是空白', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const { container } = renderPage();
    expect(container.querySelectorAll('.ann-skeleton__row').length).toBeGreaterThan(0);
    expect(screen.getByRole('status')).toHaveTextContent('載入中');
  });

  test('超過一頁：先載入 20 則，按「載入更多」接著載，沒有重複，載完就沒有按鈕', async () => {
    const all = Array.from({ length: 25 }, (_, i) => item(i + 1));
    const calls = stubApi(all);
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    const more = screen.getByRole('button', { name: '載入更多（還有 5 則）' });
    fireEvent.click(more);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(25));
    expect(calls[1]).toContain('offset=20');
    expect(screen.queryByRole('button', { name: /載入更多/ })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('全部共 25 則');
  });

  test('分類篩選：目前分類 aria-pressed，換分類回第一頁並只顯示該分類', async () => {
    const calls = stubApi([item(1), item(2, { category: 'exam', title: '考試公告' }), item(3, { category: 'activity' })]);
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    const group = screen.getByRole('group', { name: '公告分類' });
    expect(within(group).getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: '考試' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(screen.getByRole('heading', { name: '考試公告' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: '考試' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'false');
    expect(calls.at(-1)).toContain('category=exam');
    expect(calls.at(-1)).toContain('offset=0');
    expect(screen.getByRole('status')).toHaveTextContent('考試共 1 則');
  });

  test('這個分類沒有公告：顯示說明，不是空白', async () => {
    stubApi([item(1)]);
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    fireEvent.click(screen.getByRole('button', { name: '活動' }));
    expect(await screen.findByText('「活動」目前沒有公告。')).toBeInTheDocument();
  });

  test('完全沒有公告：顯示「目前沒有公告。」', async () => {
    stubApi([]);
    renderPage();
    expect(await screen.findByText('目前沒有公告。')).toBeInTheDocument();
  });

  test('第一頁載入失敗：顯示錯誤與重新載入，按了會重打並恢復', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(() => (fail
      ? Promise.resolve({ ok: false, status: 500 })
      : Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 1, results: [item(1)] }) }))));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('目前無法載入公告');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '重新載入' }));
    expect(await screen.findByRole('heading', { name: '公告1' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('載入更多失敗：已載入的留著，顯示錯誤，按鈕還在可以再試', async () => {
    const all = Array.from({ length: 25 }, (_, i) => item(i + 1));
    let fail = false;
    vi.stubGlobal('fetch', vi.fn((url) => {
      if (fail) return Promise.resolve({ ok: false, status: 500 });
      const params = new URL(url, 'http://x').searchParams;
      const offset = Number(params.get('offset'));
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 25, results: all.slice(offset, offset + 20) }) });
    }));
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: /載入更多/ }));
    expect(await screen.findByText('載入更多失敗，請再試一次。')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /載入更多/ }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(25));
    expect(screen.queryByText('載入更多失敗，請再試一次。')).toBeNull();
  });

  test('翻頁時伺服器清單往前插了新公告：重疊的不重複顯示，下一頁照伺服器位置接著要', async () => {
    const offsets = [];
    vi.stubGlobal('fetch', vi.fn((url) => {
      const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
      offsets.push(offset);
      // 第一頁 id 1..20；第二頁因為前面多了一則，回來的第一筆（id 20）和上一頁尾端重複
      const results = offset === 0
        ? Array.from({ length: 20 }, (_, i) => item(i + 1))
        : Array.from({ length: 6 }, (_, i) => item(i + 20));
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 26, results }) });
    }));
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    fireEvent.click(screen.getByRole('button', { name: /載入更多/ }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(25));
    expect(new Set(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).size).toBe(25);
    expect(offsets).toEqual([0, 20]);
  });

  test('連按「載入更多」只送出一次請求', async () => {
    const all = Array.from({ length: 25 }, (_, i) => item(i + 1));
    const calls = stubApi(all);
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    const more = screen.getByRole('button', { name: /載入更多/ });
    fireEvent.click(more);
    fireEvent.click(more);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(25));
    expect(calls.filter((u) => u.includes('offset=20'))).toHaveLength(1);
  });

  test('快速換分類：舊請求晚回來的資料不會蓋掉新分類', async () => {
    let resolveAll;
    vi.stubGlobal('fetch', vi.fn((url) => {
      const category = new URL(url, 'http://x').searchParams.get('category');
      if (!category) return new Promise((resolve) => { resolveAll = () => resolve({ ok: true, json: () => Promise.resolve({ count: 1, results: [item(1, { title: '舊的全部' })] }) }); });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 1, results: [item(2, { category: 'exam', title: '新的考試' })] }) });
    }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '考試' }));
    expect(await screen.findByRole('heading', { name: '新的考試' })).toBeInTheDocument();
    resolveAll();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('heading', { name: '舊的全部' })).toBeNull();
    expect(screen.getByRole('heading', { name: '新的考試' })).toBeInTheDocument();
  });

  // 稽核 FE2-15：排序是刻意的「本站自建在前、置頂優先」，說明文字要照實寫
  test('頁面說明與實際排序一致，不寫「新的在前面」', async () => {
    stubApi([item(1)]);
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    expect(screen.getByText(/本站發布的消息在前（置頂的最優先）/)).toBeInTheDocument();
    expect(screen.queryByText(/新的在前面/)).toBeNull();
  });
});

describe('載入更多的剩餘筆數（稽核 FE2-05）', () => {
  // 原本 21 則（id 2..22）；看完第一頁後最前面插進一則新公告（id 1），伺服器變成 22 則。
  // 第二頁 offset=20 回 [21, 22]：21 跟第一頁重複被濾掉，畫面 21 則、count 22。
  function stubInsertDuringPaging({ withHasMore }) {
    vi.stubGlobal('fetch', vi.fn((url) => {
      const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
      const body = offset === 0
        ? { count: 21, results: Array.from({ length: 20 }, (_, i) => item(i + 2)) }
        : { count: 22, results: [item(21), item(22)] };
      if (withHasMore) body.has_more = offset === 0;
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    }));
  }

  test.each([[true], [false]])('翻頁期間插入新公告，載完後按鈕消失（後端有給 has_more：%s）', async (withHasMore) => {
    stubInsertDuringPaging({ withHasMore });
    renderPage();
    await screen.findByRole('heading', { name: '公告2' });
    fireEvent.click(screen.getByRole('button', { name: '載入更多（還有 1 則）' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(21));
    expect(screen.queryByRole('button', { name: /載入更多/ })).toBeNull();
  });

  test('後端說 has_more=false 就不顯示按鈕，即使 count 比畫面多', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true, json: () => Promise.resolve({ count: 30, has_more: false, results: [item(1)] }),
    })));
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    expect(screen.queryByRole('button', { name: /載入更多/ })).toBeNull();
  });

  test('接續載入一筆都沒回來就視為到底（舊後端沒有 has_more）', async () => {
    vi.stubGlobal('fetch', vi.fn((url) => {
      const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
      const results = offset === 0 ? Array.from({ length: 20 }, (_, i) => item(i + 1)) : [];
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 25, results }) });
    }));
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    fireEvent.click(screen.getByRole('button', { name: '載入更多（還有 5 則）' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /載入更多/ })).toBeNull());
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
  });
});

describe('公告內文（稽核 FE2-01）', () => {
  test('有內文的公告可以展開閱讀：第一次展開才抓單則端點，換行保留，收合再展開不重抓', async () => {
    const calls = stubApi([item(1, { has_body: true })], { 1: '第一行\n第二行' });
    renderPage();
    const toggle = await screen.findByRole('button', { name: /展開內文/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(calls.some((u) => u.endsWith('/public/announcements/1/'))).toBe(false);

    fireEvent.click(toggle);
    const text = await screen.findByText((_, el) => el?.classList?.contains('ann-body__text'));
    expect(text.textContent).toBe('第一行\n第二行');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('收合內文');
    expect(document.getElementById(toggle.getAttribute('aria-controls'))).toContainElement(text);

    fireEvent.click(toggle);
    expect(document.getElementById(toggle.getAttribute('aria-controls'))).not.toBeVisible();
    fireEvent.click(toggle);
    expect(calls.filter((u) => u.endsWith('/public/announcements/1/'))).toHaveLength(1);
  });

  test('內文當純文字顯示，不會被當成 HTML', async () => {
    stubApi([item(1, { has_body: true })], { 1: '<img src=x onerror="alert(1)"><script>alert(1)</script>' });
    const { container } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /展開內文/ }));
    expect(await screen.findByText('<img src=x onerror="alert(1)"><script>alert(1)</script>')).toBeInTheDocument();
    expect(container.querySelector('.ann-body img, .ann-body script')).toBeNull();
  });

  test('沒有內文的公告沒有展開按鈕；有外部連結又有內文的，連結照舊、另外可展開', async () => {
    stubApi([item(1), item(2, { has_body: true, link_url: 'https://example.org/a' })], { 2: '說明' });
    renderPage();
    await screen.findByRole('heading', { name: '公告1' });
    expect(screen.getAllByRole('button', { name: /展開內文/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /展開內文/ })).toHaveAccessibleName('展開內文：公告2');
    expect(screen.getByRole('link', { name: /公告2/ })).toHaveAttribute('href', 'https://example.org/a');
    fireEvent.click(screen.getByRole('button', { name: /展開內文/ }));
    expect(await screen.findByText('說明')).toBeInTheDocument();
  });

  test('內文載入失敗：顯示錯誤，按「再試一次」重抓並顯示', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn((url) => {
      if (/\/announcements\/1\/$/.test(url)) {
        return fail
          ? Promise.resolve({ ok: false, status: 500 })
          : Promise.resolve({ ok: true, json: () => Promise.resolve({ ...item(1), body: '補上的內文' }) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 1, has_more: false, results: [item(1, { has_body: true })] }) });
    }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /展開內文/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('內文載入失敗');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '再試一次' }));
    expect(await screen.findByText('補上的內文')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // 稽核 WP-11 驗證：main.jsx 有 <StrictMode>，開發環境會掛載→卸載→再掛載；
  // aliveRef 沒設回 true 時，內文永遠停在「載入中…」
  test('StrictMode 下展開內文：再掛載後請求結果仍會顯示', async () => {
    stubApi([item(1, { has_body: true })], { 1: '嚴格模式內文' });
    render(<StrictMode><MemoryRouter><AnnouncementsPage /></MemoryRouter></StrictMode>);
    fireEvent.click(await screen.findByRole('button', { name: /展開內文/ }));
    expect(await screen.findByText('嚴格模式內文')).toBeInTheDocument();
    expect(screen.queryByText('內文載入中…')).toBeNull();
  });

  test('內文請求在元件卸載後才回來：不寫 state、不出現警告', async () => {
    let resolveBody;
    vi.stubGlobal('fetch', vi.fn((url) => {
      if (/\/announcements\/1\/$/.test(url)) {
        return new Promise((resolve) => { resolveBody = () => resolve({ ok: true, json: () => Promise.resolve({ ...item(1), body: '太晚了' }) }); });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ count: 1, has_more: false, results: [item(1, { has_body: true })] }) });
    }));
    const { unmount } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /展開內文/ }));
    expect(await screen.findByText('內文載入中…')).toBeInTheDocument();
    unmount();
    resolveBody();
    await new Promise((r) => setTimeout(r, 20));
    expect(console.error).not.toHaveBeenCalled();
  });

  test('單則端點回空內文：顯示「這則公告沒有內文。」', async () => {
    stubApi([item(1, { has_body: true })], { 1: '   ' });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /展開內文/ }));
    expect(await screen.findByText('這則公告沒有內文。')).toBeInTheDocument();
  });
});
