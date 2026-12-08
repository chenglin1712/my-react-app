import { describe, expect, test } from 'vitest';
import {
  conflictCopyTitle, findUnsyncedIds, hasDataImages, isBlankNote, NOTE_LIMITS, reconcile, validateForCloud,
} from './noteSyncCore';

const local = (id, overrides = {}) => ({ id, title: `標題${id}`, content: `<p>內容${id}</p>`, editedAt: 1000, ...overrides });
const cloud = (id, overrides = {}) => ({ id, title: `標題${id}`, content: `<p>內容${id}</p>`, editedAt: 1000, createdAtMs: 10, ...overrides });
const meta = (overrides = {}) => ({ synced: {}, pendingDeletes: [], failed: {}, ...overrides });
const NOW = 5000;

const run = (l, c, m) => reconcile({ local: l, cloud: c, meta: m, now: NOW });
/** 衝突副本的 id 固定成 copy1、copy2…，方便斷言。 */
const runIds = (l, c, m) => {
  let n = 0;
  return reconcile({ local: l, cloud: c, meta: m, now: NOW, makeId: () => `copy${(n += 1)}` });
};

describe('isBlankNote', () => {
  test('沒有標題、沒有文字、沒有圖片才算空白', () => {
    expect(isBlankNote({ id: 'a', title: '', content: '<p></p>' })).toBe(true);
    expect(isBlankNote({ id: 'a', title: '  ', content: '<p>&nbsp;</p>' })).toBe(true);
    expect(isBlankNote({ id: 'a', title: '', content: '' })).toBe(true);
    expect(isBlankNote({ id: 'a', title: '有標題', content: '<p></p>' })).toBe(false);
    expect(isBlankNote({ id: 'a', title: '', content: '<p>字</p>' })).toBe(false);
    expect(isBlankNote({ id: 'a', title: '', content: '<p><img src="https://x/y.png"></p>' })).toBe(false);
  });
});

describe('validateForCloud', () => {
  test('標題 100 字以內、內容 100 KB 以內才可以', () => {
    expect(validateForCloud({ title: '字'.repeat(100), content: '<p>x</p>' })).toBeNull();
    expect(validateForCloud({ title: '字'.repeat(101), content: '<p>x</p>' }).code).toBe('title_too_long');
  });

  test('中文每字 3 位元組：約 34,000 字就超過 100 KB，但字元數遠低於規則的字元上限', () => {
    const big = '字'.repeat(35000); // 105,000 位元組
    expect(big.length).toBeLessThan(NOTE_LIMITS.CONTENT_CHARS);
    expect(validateForCloud({ title: '', content: big }).code).toBe('content_too_large');
    expect(validateForCloud({ title: '', content: '字'.repeat(34000) })).toBeNull();
  });

  test('超過字元上限一律拒絕', () => {
    expect(validateForCloud({ title: '', content: 'a'.repeat(100001) }).code).toBe('content_too_large');
  });
});

describe('hasDataImages', () => {
  test('只在有內嵌 data:image 時回傳 true', () => {
    expect(hasDataImages('<p><img src="data:image/png;base64,AAAA"></p>')).toBe(true);
    expect(hasDataImages("<img alt='x' src='data:image/jpeg;base64,AAAA'>")).toBe(true);
    expect(hasDataImages('<img src="https://res.cloudinary.com/x.png">')).toBe(false);
    expect(hasDataImages('<p>data:image/png</p>')).toBe(false);
    expect(hasDataImages(undefined)).toBe(false);
  });
});

describe('findUnsyncedIds', () => {
  test('沒同步過、或編輯時間比同步時新的才算，空白頁不算', () => {
    const notes = [
      local('new'),
      local('same', { editedAt: 1000 }),
      local('edited', { editedAt: 2000 }),
      { id: 'blank', title: '', content: '<p></p>' },
    ];
    const m = meta({ synced: { same: 1000, edited: 1000 } });
    expect(findUnsyncedIds(notes, m)).toEqual(['new', 'edited']);
  });

  test('失敗過、之後沒再編輯的頁先略過；再編輯就重新嘗試', () => {
    const m = meta({ failed: { a: { code: 'unknown', editedAt: 1000 } } });
    expect(findUnsyncedIds([local('a', { editedAt: 1000 })], m)).toEqual([]);
    expect(findUnsyncedIds([local('a', { editedAt: 1001 })], m)).toEqual(['a']);
  });
});

describe('reconcile：首次同步（遷移）', () => {
  test('本機有、雲端沒有、從沒同步過：上傳；空白頁不上傳', () => {
    const r = run([local('a'), { id: 'b', title: '', content: '<p></p>' }], [], meta());
    expect(r.toPush).toEqual(['a']);
    expect(r.toDelete).toEqual([]);
    expect(r.changed).toBe(true); // 有其他筆記時，沒上傳過的空白頁被拿掉
    expect(r.local.map((n) => n.id)).toEqual(['a']);
  });

  test('只有一張預設空白頁時保留它，不上傳', () => {
    const blank = { id: 'b', title: '', content: '<p></p>' };
    const r = run([blank], [], meta());
    expect(r.toPush).toEqual([]);
    expect(r.local).toEqual([blank]);
    expect(r.changed).toBe(false);
  });

  test('雲端有、本機沒有：拉回本機，依建立時間排在後面', () => {
    const r = run([local('a')], [cloud('c2', { createdAtMs: 20 }), cloud('c1', { createdAtMs: 10 })], meta());
    expect(r.local.map((n) => n.id)).toEqual(['a', 'c1', 'c2']);
    expect(r.markSynced).toMatchObject({ c1: 1000, c2: 1000 });
    expect(r.changedIds).toEqual(['c1', 'c2']);
  });

  test('另一台裝置新增的頁拉進來時，這台沒用過的空白預設頁會被拿掉', () => {
    const blank = { id: 'b', title: '', content: '<p></p>' };
    const r = run([blank], [cloud('c1')], meta());
    expect(r.local.map((n) => n.id)).toEqual(['c1']);
  });
});

describe('reconcile：兩邊都有', () => {
  test('內容相同：記為已同步，不上傳，編輯時間對齊雲端', () => {
    const r = run([local('a', { editedAt: 900 })], [cloud('a', { editedAt: 1000 })], meta());
    expect(r.toPush).toEqual([]);
    expect(r.markSynced).toEqual({ a: 1000 });
    expect(r.local[0].editedAt).toBe(1000);
  });

  test('只有雲端變動：取雲端版本', () => {
    const r = run([local('a', { editedAt: 1000 })], [cloud('a', { title: '新標題', editedAt: 2000 })], meta({ synced: { a: 1000 } }));
    expect(r.local[0]).toMatchObject({ title: '新標題', editedAt: 2000 });
    expect(r.changedIds).toEqual(['a']);
    expect(r.toPush).toEqual([]);
    expect(r.notices).toEqual([]);
  });

  test('只有本機變動：上傳', () => {
    const r = run([local('a', { title: '改過', editedAt: 2000 })], [cloud('a', { editedAt: 1000 })], meta({ synced: { a: 1000 } }));
    expect(r.toPush).toEqual(['a']);
    expect(r.local[0].title).toBe('改過');
  });

  test('兩邊都改過（舊同步紀錄沒有 baseRev）：雲端版本留在原頁，本機版本另存衝突副本並提示', () => {
    const r = runIds(
      [local('a', { title: '本機改', editedAt: 2000 })],
      [cloud('a', { title: '雲端改', editedAt: 3000 })],
      meta({ synced: { a: 1000 } }),
    );
    expect(r.local.map((n) => n.id)).toEqual(['a', 'copy1']);
    expect(r.local[0].title).toBe('雲端改');
    expect(r.local[1].title).toMatch(/^本機改（衝突副本 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}）$/);
    expect(r.toPush).toEqual(['copy1']);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({ kind: 'conflict-copy', id: 'a' });
    expect(r.notices[0].message).toContain('衝突副本');
  });

  test('兩邊都改過、本機時鐘較晚也一樣：不再以裝置時鐘決定誰覆蓋誰', () => {
    const r = runIds(
      [local('a', { title: '本機改', editedAt: 4000 })],
      [cloud('a', { title: '雲端改', editedAt: 3000 })],
      meta({ synced: { a: 1000 } }),
    );
    expect(r.local[0].title).toBe('雲端改');
    expect(r.local[1]).toMatchObject({ id: 'copy1', content: '<p>內容a</p>' });
    expect(r.toPush).toEqual(['copy1']);
  });

  test('比同步紀錄更舊的雲端資料（延遲抵達的舊快照）不會蓋掉本機', () => {
    const r = run(
      [local('a', { title: '剛同步的新版', editedAt: 3000 })],
      [cloud('a', { title: '舊版', editedAt: 1000 })],
      meta({ synced: { a: 3000 } }),
    );
    expect(r.local[0].title).toBe('剛同步的新版');
    expect(r.changedIds).toEqual([]);
    expect(r.toPush).toEqual(['a']);
  });

  test('同步關閉期間改過內容（編輯時間沒動）：視為本機有修改並補上編輯時間', () => {
    const r = run(
      [local('a', { title: '離線改', editedAt: 1000 })],
      [cloud('a', { title: '舊', editedAt: 1000 })],
      meta({ synced: { a: 1000 } }),
    );
    expect(r.toPush).toEqual(['a']);
    expect(r.local[0].editedAt).toBe(NOW);
  });

  test('從沒同步過、兩邊內容不同（例如重新安裝後同一個 id）：兩邊都保留', () => {
    const r = runIds([{ id: 'a', title: '舊本機', content: '<p>x</p>' }], [cloud('a', { title: '雲端', editedAt: 2000 })], meta());
    expect(r.local[0].title).toBe('雲端');
    expect(r.local[1]).toMatchObject({ id: 'copy1', content: '<p>x</p>' });
    expect(r.notices[0].kind).toBe('conflict-copy');
  });
});

describe('reconcile：伺服器版本號（rev）', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  test('單裝置：只有本機改、雲端版本號等於 baseRev，不算衝突，照常上傳', () => {
    const r = runIds(
      [local('a', { title: '改過', editedAt: 2000 })],
      [cloud('a', { editedAt: 1000, rev: 3 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 } }),
    );
    expect(r.toPush).toEqual(['a']);
    expect(r.local.map((n) => n.id)).toEqual(['a']);
    expect(r.notices).toEqual([]);
  });

  test('單裝置：本機時鐘比雲端紀錄慢，只要版本號沒變就不算衝突', () => {
    const r = runIds(
      [local('a', { title: '改過', editedAt: 1500 })],
      [cloud('a', { editedAt: 9000, rev: 3 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 }, seen: { a: 9000 } }),
    );
    expect(r.toPush).toEqual(['a']);
    expect(r.notices).toEqual([]);
  });

  test('雲端版本號前進、本機沒改：取雲端版本並記下新的 rev，即使雲端 editedAt 比較舊', () => {
    const r = runIds(
      [local('a', { editedAt: 5000 })],
      [cloud('a', { title: '別台改', editedAt: 100, rev: 4 })],
      meta({ synced: { a: 5000 }, revs: { a: 3 } }),
    );
    expect(r.local[0].title).toBe('別台改');
    expect(r.markRevs).toEqual({ a: 4 });
    expect(r.notices).toEqual([]);
  });

  test('兩裝置衝突：雲端版本號前進、本機也改過 → 產生副本，兩邊內容都在（含 data:image）', () => {
    const mine = `<p>本機</p><img src="${PNG}">`;
    const r = runIds(
      [local('a', { title: '筆記', content: mine, editedAt: 9000 })],
      [cloud('a', { title: '筆記', content: '<p>雲端</p>', editedAt: 2000, rev: 4 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 } }),
    );
    expect(r.local).toHaveLength(2);
    expect(r.local[0]).toMatchObject({ id: 'a', content: '<p>雲端</p>' });
    expect(r.local[1]).toMatchObject({ id: 'copy1', content: mine, editedAt: NOW });
    expect(r.local[1].title).toMatch(/^筆記（衝突副本 /);
    expect(r.markRevs.a).toBe(4);
    expect(r.toPush).toEqual(['copy1']);
    expect(r.changedIds).toEqual(['a']);
    expect(r.conflictCopies).toEqual([{ sourceId: 'a', id: 'copy1' }]);
  });

  test('副本不會再次觸發衝突：副本上傳後再比對一次，什麼都不用做', () => {
    const first = runIds(
      [local('a', { title: '本機', editedAt: 9000 })],
      [cloud('a', { title: '雲端', rev: 4 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 } }),
    );
    const copy = first.local[1];
    const m = meta({ synced: { a: first.markSynced.a, [copy.id]: copy.editedAt }, revs: { a: 4, [copy.id]: 1 } });
    const second = runIds(first.local, [cloud('a', { title: '雲端', rev: 4 }), { ...copy, rev: 1, createdAtMs: 20 }], m);
    expect(second.notices).toEqual([]);
    expect(second.toPush).toEqual([]);
    expect(second.changed).toBe(false);
    expect(second.local.map((n) => n.id)).toEqual(['a', copy.id]);
  });

  test('舊資料沒有版本號：雲端 rev 視為 0，baseRev 0 時不會誤判成衝突', () => {
    const r = runIds(
      [local('a', { title: '改過', editedAt: 2000 })],
      [cloud('a', { editedAt: 1000 })], // 沒有 rev 欄位
      meta({ synced: { a: 1000 }, revs: { a: 0 } }),
    );
    expect(r.toPush).toEqual(['a']);
    expect(r.notices).toEqual([]);
  });

  test('舊資料：同步紀錄與雲端都沒有版本號、內容相同時記下 rev 0，不產生副本', () => {
    const r = runIds([local('a')], [cloud('a')], meta({ synced: { a: 1000 } }));
    expect(r.markRevs).toEqual({ a: 0 });
    expect(r.local).toHaveLength(1);
    expect(r.notices).toEqual([]);
  });

  test('延遲抵達的舊快照（rev 比 baseRev 小）不算雲端變動，也不會把 rev 紀錄往回改', () => {
    const r = runIds(
      [local('a', { title: '新版', editedAt: 3000 })],
      [cloud('a', { title: '舊版', rev: 2 })],
      meta({ synced: { a: 3000 }, revs: { a: 5 } }),
    );
    expect(r.local[0].title).toBe('新版');
    expect(r.notices).toEqual([]);
    const same = runIds([local('a')], [cloud('a', { rev: 2 })], meta({ synced: { a: 1000 }, revs: { a: 5 } }));
    expect(same.markRevs).toEqual({ a: 5 });
  });

  test('寫入被伺服器擋下後（baseRev = -1）：本機有改就另存副本，不丟本機版本', () => {
    const r = runIds(
      [local('a', { title: '本機', editedAt: 2000 })],
      [cloud('a', { title: '雲端', rev: 1 })],
      meta({ synced: { a: 1000 }, revs: { a: -1 } }),
    );
    expect(r.local.map((n) => n.title)).toEqual(['雲端', expect.stringMatching(/^本機（衝突副本 /)]);
    expect(r.markRevs.a).toBe(1);
  });

  test('舊版前端改內容（rev 不變、editedAt 變新）：仍算雲端有變，本機沒改就取雲端，不會被本機蓋掉', () => {
    const r = runIds(
      [local('a', { editedAt: 1000 })],
      [cloud('a', { title: '舊版前端改', editedAt: 3000, rev: 3 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 }, seen: { a: 1000 } }),
    );
    expect(r.local).toHaveLength(1);
    expect(r.local[0].title).toBe('舊版前端改');
    expect(r.toPush).toEqual([]);
    expect(r.markSeen.a).toBe(3000);
  });

  test('舊版前端改內容（rev 不變）而本機也改過：產生副本，兩邊都在', () => {
    const r = runIds(
      [local('a', { title: '本機改', editedAt: 2000 })],
      [cloud('a', { title: '舊版前端改', editedAt: 3000, rev: 3 })],
      meta({ synced: { a: 1000 }, revs: { a: 3 } }),
    );
    expect(r.local.map((n) => n.title)).toEqual(['舊版前端改', expect.stringMatching(/^本機改（衝突副本 /)]);
    expect(r.toPush).toEqual(['copy1']);
  });

  test('自己寫入時雲端 editedAt 被調高（裝置時鐘較慢）：seen 記的是雲端值，之後再改不會誤判衝突', () => {
    const r = runIds(
      [local('a', { title: '再改', editedAt: 1500 })],
      [cloud('a', { title: '剛送出的', editedAt: 9000, rev: 4 })],
      meta({ synced: { a: 1200 }, revs: { a: 4 }, seen: { a: 9000 } }),
    );
    expect(r.toPush).toEqual(['a']);
    expect(r.notices).toEqual([]);
  });

  test('頁面被刪除後重建（rev 變小、editedAt 較新）、本機沒改過：直接取雲端並重設 baseRev，不產生副本', () => {
    const r = runIds(
      [local('a', { editedAt: 1000 })],
      [cloud('a', { title: '重建後', editedAt: 4000, rev: 1 })],
      meta({ synced: { a: 1000 }, revs: { a: 7 }, seen: { a: 1000 } }),
    );
    expect(r.local).toHaveLength(1);
    expect(r.local[0].title).toBe('重建後');
    expect(r.markRevs.a).toBe(1);
    expect(r.notices).toEqual([]);
  });

  test('寫入被擋（baseRev = -1）但本機沒改過：直接取雲端，不產生副本', () => {
    const r = runIds(
      [local('a', { editedAt: 1000 })],
      [cloud('a', { title: '雲端', rev: 1 })],
      meta({ synced: { a: 1000 }, revs: { a: -1 } }),
    );
    expect(r.local).toHaveLength(1);
    expect(r.local[0].title).toBe('雲端');
    expect(r.markRevs.a).toBe(1);
  });

  test('雲端內容和本機相同（rev 變小或變大都一樣）：不產生副本，只更新紀錄', () => {
    const r = runIds([local('a')], [cloud('a', { rev: 9 })], meta({ synced: { a: 1000 }, revs: { a: 2 } }));
    expect(r.local).toHaveLength(1);
    expect(r.notices).toEqual([]);
    expect(r.markRevs.a).toBe(9);
  });

  test('衝突副本標題太長時截短原標題，整體不超過 100 字', () => {
    const t = conflictCopyTitle({ title: '字'.repeat(100) }, NOW);
    expect([...t].length).toBeLessThanOrEqual(NOTE_LIMITS.TITLE_CHARS);
    expect(t).toContain('（衝突副本 ');
  });
});

describe('reconcile：刪除', () => {
  test('同步過、雲端沒有了、本機沒再改：被別的裝置刪除，本機也移除並提示', () => {
    const r = run([local('a'), local('b')], [cloud('b')], meta({ synced: { a: 1000, b: 1000 } }));
    expect(r.local.map((n) => n.id)).toEqual(['b']);
    expect(r.forgetSynced).toEqual(['a']);
    expect(r.notices[0]).toMatchObject({ kind: 'remote-deleted', id: 'a' });
  });

  test('同步過、雲端被刪、但本機之後又改過：保留並重新上傳', () => {
    const r = run([local('a', { editedAt: 2000 })], [], meta({ synced: { a: 1000 } }));
    expect(r.local.map((n) => n.id)).toEqual(['a']);
    expect(r.toPush).toEqual(['a']);
    expect(r.forgetSynced).toEqual(['a']);
    expect(r.notices[0].kind).toBe('kept-after-remote-delete');
  });

  test('使用者在這裡刪除（pendingDeletes）：從雲端刪除，不會被拉回來', () => {
    const r = run([local('b')], [cloud('a'), cloud('b')], meta({ synced: { a: 1000, b: 1000 }, pendingDeletes: ['a'] }));
    expect(r.toDelete).toEqual(['a']);
    expect(r.local.map((n) => n.id)).toEqual(['b']);
  });

  test('雲端已經沒有的 pendingDeletes 會被清掉', () => {
    const r = run([local('b')], [cloud('b')], meta({ synced: { b: 1000 }, pendingDeletes: ['gone'] }));
    expect(r.clearPending).toEqual(['gone']);
  });

  test('安全：本機筆記因為損毀被重置、同步紀錄還在時，雲端的頁是被拉回來，不是被當成刪除', () => {
    const r = run(
      [{ id: 'fresh', title: '', content: '<p></p>' }],
      [cloud('a'), cloud('b')],
      meta({ synced: { a: 1000, b: 1000 } }), // 沒有 pendingDeletes
    );
    expect(r.toDelete).toEqual([]);
    expect(r.local.map((n) => n.id)).toEqual(['a', 'b']);
  });
});

describe('Codex 審查後補的情境', () => {
  test('isBlankNote：分隔線、影片等非文字內容不算空白（避免被當成沒用過的空白頁清掉）', () => {
    expect(isBlankNote({ title: '', content: '<p></p>' })).toBe(true);
    expect(isBlankNote({ title: '', content: '<p><br></p>' })).toBe(true);
    expect(isBlankNote({ title: '', content: '<hr>' })).toBe(false);
    expect(isBlankNote({ title: '', content: '<p><video src="x.mp4"></video></p>' })).toBe(false);
    expect(isBlankNote({ title: '', content: '<iframe src="x"></iframe>' })).toBe(false);
  });

  test('兩邊內容相同：本機編輯時間不會被較舊的雲端快照往回改', () => {
    const local = [{ id: 'a', title: 'T', content: '<p>x</p>', editedAt: 500 }];
    const cloud = [{ id: 'a', title: 'T', content: '<p>x</p>', editedAt: 300, createdAtMs: 1 }];
    const out = reconcile({ local, cloud, meta: { synced: { a: 300 }, pendingDeletes: [] }, now: 1000 });
    expect(out.local[0].editedAt).toBe(500);
    expect(out.markSynced.a).toBe(500);
  });
});
