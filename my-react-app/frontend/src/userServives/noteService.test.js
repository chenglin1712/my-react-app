import { describe, test, expect, vi, beforeEach } from 'vitest';

// F12（稽核 BE5-08／FE6-21）：按讚改存 sharedNotes/{id}/likes/{uid} 子集合、列表查詢要帶 limit。
// 這裡把 Firestore SDK 換成簡單的假物件，只驗證資料層送出去的寫入與查詢形狀。
const fs = vi.hoisted(() => ({
  addDoc: vi.fn(),
  collection: vi.fn((_db, ...path) => ({ path: path.join('/') })),
  deleteDoc: vi.fn(),
  doc: vi.fn((_db, ...path) => ({ path: path.join('/') })),
  getCountFromServer: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn((n) => ({ type: 'limit', n })),
  orderBy: vi.fn((f, d) => ({ type: 'orderBy', f, d })),
  query: vi.fn((col, ...constraints) => ({ col, constraints })),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
  startAfter: vi.fn((d) => ({ type: 'startAfter', d })),
  where: vi.fn((f, op, v) => ({ type: 'where', f, op, v })),
}));
vi.mock('firebase/firestore', () => fs);
vi.mock('../../../firebase', () => ({ db: {} }));

const {
  shareNote, fetchSharedNotesPage, fetchSharedNotesCount, fetchMyNoteLikes, toggleNoteLike,
  getNoteLikeCount, isNoteLikedBy, LEGACY_LIKE_PENDING, SHARED_NOTES_QUERY_LIMIT,
} = await import('./noteService');

const snap = (data) => ({ exists: () => data !== null, data: () => data });

function runTx({ note, like }) {
  const tx = { get: vi.fn(), set: vi.fn(), update: vi.fn(), delete: vi.fn() };
  tx.get.mockImplementation((ref) => Promise.resolve(
    ref.path.includes('/likes/') ? snap(like) : snap(note),
  ));
  fs.runTransaction.mockImplementation((_db, fn) => fn(tx));
  return tx;
}

describe('noteService（F12 按讚子集合與列表上限）', () => {
  beforeEach(() => {
    Object.values(fs).forEach((fn) => fn.mockClear());
  });

  test('shareNote 不再寫入 likedBy', async () => {
    await shareNote({ pages: [], preview: '', image: '', uid: 'u', username: '匿名', avatarUrl: null });
    const data = fs.addDoc.mock.calls[0][1];
    expect(data).not.toHaveProperty('likedBy');
    expect(data.likes).toBe(0);
  });

  test('分頁查詢一定帶 where deleted==false 與不超過上限的 limit', async () => {
    fs.getDocs.mockResolvedValue({ forEach: () => {}, docs: [] });
    await fetchSharedNotesPage({ filter: 'hot', myUid: 'u', pageSize: 8 });
    const constraints = fs.query.mock.calls[0].slice(1);
    expect(constraints).toContainEqual({ type: 'where', f: 'deleted', op: '==', v: false });
    expect(constraints).toContainEqual({ type: 'limit', n: 9 });
    await fetchSharedNotesPage({ filter: 'latest', myUid: 'u', pageSize: 500 });
    expect(fs.query.mock.calls[1].slice(1)).toContainEqual({ type: 'limit', n: SHARED_NOTES_QUERY_LIMIT });
  });

  test('總筆數查詢帶 limit；數到上限回傳 null（不顯示總頁數）', async () => {
    fs.getCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 12 }) });
    await expect(fetchSharedNotesCount({ filter: 'latest' })).resolves.toBe(12);
    const constraints = fs.query.mock.calls[0].slice(1);
    expect(constraints).toContainEqual({ type: 'where', f: 'deleted', op: '==', v: false });
    expect(constraints).toContainEqual({ type: 'limit', n: SHARED_NOTES_QUERY_LIMIT });
    fs.getCountFromServer.mockResolvedValueOnce({ data: () => ({ count: SHARED_NOTES_QUERY_LIMIT }) });
    await expect(fetchSharedNotesCount({ filter: 'latest' })).resolves.toBeNull();
  });

  test('按讚：同一個 transaction 建立自己的 likes/{uid} 並 likes +1', async () => {
    const tx = runTx({ note: { uid: 'author', likes: 2 }, like: null });
    await expect(toggleNoteLike('n1', 'me')).resolves.toEqual({ likes: 3, liked: true });
    expect(tx.set).toHaveBeenCalledWith({ path: 'sharedNotes/n1/likes/me' }, { createdAt: 'SERVER_TS' });
    expect(tx.update).toHaveBeenCalledWith({ path: 'sharedNotes/n1' }, { likes: 3 });
    expect(tx.update.mock.calls[0][1]).not.toHaveProperty('likedBy');
  });

  test('取消讚：同一個 transaction 刪掉自己的 like 文件並 likes -1', async () => {
    const tx = runTx({ note: { uid: 'author', likes: 3 }, like: { createdAt: 1 } });
    await expect(toggleNoteLike('n1', 'me')).resolves.toEqual({ likes: 2, liked: false });
    expect(tx.delete).toHaveBeenCalledWith({ path: 'sharedNotes/n1/likes/me' });
    expect(tx.update).toHaveBeenCalledWith({ path: 'sharedNotes/n1' }, { likes: 2 });
  });

  test('舊 likedBy 裡有自己但還沒遷移：丟 LEGACY_LIKE_PENDING，不寫入', async () => {
    const tx = runTx({ note: { uid: 'author', likes: 1, likedBy: ['me'] }, like: null });
    await expect(toggleNoteLike('n1', 'me')).rejects.toMatchObject({ code: LEGACY_LIKE_PENDING });
    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  test('筆記不存在時丟錯', async () => {
    runTx({ note: null, like: null });
    await expect(toggleNoteLike('gone', 'me')).rejects.toThrow('這則筆記已經不存在了');
  });

  test('fetchMyNoteLikes 逐筆查自己的 like 文件，單筆失敗當成沒按過', async () => {
    fs.getDoc.mockImplementation((ref) => {
      if (ref.path === 'sharedNotes/a/likes/me') return Promise.resolve(snap({}));
      if (ref.path === 'sharedNotes/b/likes/me') return Promise.resolve(snap(null));
      return Promise.reject(new Error('offline'));
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(fetchMyNoteLikes(['a', 'b', 'c'], 'me')).resolves.toEqual({ a: true, b: false, c: false });
    spy.mockRestore();
    await expect(fetchMyNoteLikes(['a'], null)).resolves.toEqual({});
  });

  test('讀讚數：likes 缺值退回舊 likedBy 長度；是否按過相容舊 likedBy', () => {
    expect(getNoteLikeCount({ likes: 4, likedBy: ['a'] })).toBe(4);
    expect(getNoteLikeCount({ likedBy: ['a', 'b'] })).toBe(2);
    expect(getNoteLikeCount({})).toBe(0);
    expect(isNoteLikedBy({ likedBy: ['me'] }, 'me', false)).toBe(true);
    expect(isNoteLikedBy({}, 'me', true)).toBe(true);
    expect(isNoteLikedBy({}, 'me', undefined)).toBe(false);
  });
});
