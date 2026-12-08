// @vitest-environment node
//
// Firestore 規則的行為測試。原本 CI 完全沒有涵蓋 firestore.rules——每次修規則
// 都是我手動跑 `firebase emulators:start` 確認語法沒錯，但語法正確不代表邏輯
// 正確：例如 sharedNotes 的 create 規則若被不小心改壞（uid 檢查被拿掉、或改成
// 永遠是 true），語法一樣合法，只有實際跑一次「用別人的 uid 建立文件應該被拒絕」
// 才抓得到。這裡直接對著模擬器跑真正的讀寫，驗證這波稽核修好的兩個
// sharedNotes 規則（作者身份、欄位/大小驗證）與既有的 quizs 規則沒有再被改壞。
//
// 執行方式：firebase emulators:exec --only firestore "npm run test:rules"
// （emulators:exec 會先啟動模擬器、跑完測試後自動關掉，不需要另外手動啟動）。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, increment, FieldPath } from 'firebase/firestore';
import {
  saveNote, deleteNote, readNoteFromServer, subscribeNotes, classifyError, NoteLimitError,
} from './frontend/src/_note/sync/cloudNotesRepo.js';

let testEnv;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'yuanyu-app-rules-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

const validQuiz = {
  title: '測驗標題',
  tribe: 'tayal',
  createdAt: serverTimestamp(),
  data: [{ q: '1' }],
};

const validSharedNote = (uid) => ({
  pages: [{ title: '第一頁', content: '<p>內容</p>' }],
  preview: '<p>內容</p>',
  uid,
  username: '匿名',
  createdAt: serverTimestamp(),
  likes: 0,
  deleted: false,
});

const validReport = (reporterUid, overrides = {}) => ({
  targetType: 'note',
  targetId: 'note123',
  targetTribe: '',
  reporterUid,
  reason: 'inappropriate',
  reasonText: '',
  status: 'pending',
  createdAt: serverTimestamp(),
  ...overrides,
});

// 檢舉的目標必須真的存在（稽核 BE5-07），建立檢舉前先在規則外放好被檢舉的文件。
const seedReportTargets = async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'sharedNotes/note123'), { uid: 'carol', deleted: false });
    await setDoc(doc(fs, 'sharedNotes/note456'), { uid: 'carol', deleted: false });
    await setDoc(doc(fs, 'pronunciations/tayal/recordings/rec1'), { uid: 'carol', word: 'huzil', score: 88 });
  });
};

describe('quizs 規則（只有伺服器能寫，S-06）', () => {
  test('登入者不能自己建立測驗（即使內容完整合法）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'quizs/q1'), validQuiz));
  });

  test('未登入不能建立', async () => {
    const anon = testEnv.unauthenticatedContext();
    await assertFails(setDoc(doc(anon.firestore(), 'quizs/q1'), validQuiz));
  });

  test('登入者可以讀（伺服器建立的文件，繞過規則寫入）；未登入不能讀', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'quizs/q1'), { ...validQuiz, createdAt: new Date(), userId: 'alice' });
    });
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('bob').firestore(), 'quizs/q1')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'quizs/q1')));
  });

  test('登入者不能修改或刪除已存在的測驗', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'quizs/q1'), { ...validQuiz, createdAt: new Date(), userId: 'alice' });
    });
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(updateDoc(doc(alice.firestore(), 'quizs/q1'), { title: '改掉' }));
    await assertFails(deleteDoc(doc(alice.firestore(), 'quizs/q1')));
  });
});

describe('sharedNotes create 規則', () => {
  test('已登入、uid 是本人、內容完整合法時可以建立', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'sharedNotes/n1'), validSharedNote('alice')));
  });

  test('夾帶白名單以外的欄位會被拒絕（稽核 RUL-4）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), isOfficial: true })
    );
  });

  test('username 是本人 users 文件的 name 時可以建立，冒用別人的名字會被拒絕', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), { name: '小愛' });
      await setDoc(doc(ctx.firestore(), 'users/bob'), { name: '小波' });
    });
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(
      setDoc(doc(alice.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), username: '小愛' })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/n2'), { ...validSharedNote('alice'), username: '小波' })
    );
  });

  test('avatarUrl 與 image 必須是 https 網址，null 與空字串可以', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const url = 'https://res.cloudinary.com/demo/image/upload/a.png';
    await assertSucceeds(
      setDoc(doc(alice.firestore(), 'sharedNotes/ok1'), { ...validSharedNote('alice'), avatarUrl: url, image: url })
    );
    await assertSucceeds(
      setDoc(doc(alice.firestore(), 'sharedNotes/ok2'), { ...validSharedNote('alice'), avatarUrl: null, image: '' })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad1'), { ...validSharedNote('alice'), avatarUrl: 'http://evil.example/p.gif' })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad2'), { ...validSharedNote('alice'), image: 'javascript:alert(1)' })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad3'), { ...validSharedNote('alice'), image: url + 'a'.repeat(500) })
    );
  });

  test('pages 第一頁或最後一頁不是物件、title 超長會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const page = { title: 't', content: '<p>x</p>' };
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad1'), { ...validSharedNote('alice'), pages: ['字串'] })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad2'), { ...validSharedNote('alice'), pages: [page, 'x'] })
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/bad3'), {
        ...validSharedNote('alice'), pages: [{ title: 'x'.repeat(501), content: '' }],
      })
    );
  });

  test('uid 冒充別人會被拒絕（這波修好的作者身份驗證）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'sharedNotes/n1'), validSharedNote('bob')));
  });

  test('未登入不能建立', async () => {
    const anon = testEnv.unauthenticatedContext();
    await assertFails(setDoc(doc(anon.firestore(), 'sharedNotes/n1'), validSharedNote('anyone')));
  });

  test('缺少必填欄位（pages）會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const { pages: _drop, ...incomplete } = validSharedNote('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'sharedNotes/n1'), incomplete));
  });

  test('建立時就帶正數 likes 會被拒絕（這波修好的初始狀態驗證）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), likes: 100 }));
  });

  test('建立時就標成 deleted:true 會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), deleted: true }));
  });

  test('createdAt 不是真正的伺服器時間會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), createdAt: new Date() })
    );
  });
});

describe('sharedNotes update 規則（按讚完整性）', () => {
  const seedNote = async (noteId, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `sharedNotes/${noteId}`), {
        ...validSharedNote('alice'),
        ...overrides,
      });
    });
  };

  // F12：按讚＝同一批寫入裡「建立/刪除自己的 likes/{uid}」＋「筆記 likes ±1」。
  const likeBatch = (fs, noteId, uid, { likes, create = true, likeUid = uid } = {}) => {
    const batch = writeBatch(fs);
    const likeRef = doc(fs, `sharedNotes/${noteId}/likes/${likeUid}`);
    if (create) batch.set(likeRef, { createdAt: serverTimestamp() });
    else batch.delete(likeRef);
    batch.update(doc(fs, `sharedNotes/${noteId}`), { likes });
    return batch.commit();
  };
  const seedLike = async (noteId, uid) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `sharedNotes/${noteId}/likes/${uid}`), { createdAt: new Date() });
    });
  };

  test('非作者按讚：同一批建立自己的 like 文件並 likes +1 可以成功', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(likeBatch(bob, 'n1', 'bob', { likes: 1 }));
  });

  test('非作者取消讚：同一批刪掉自己的 like 文件並 likes -1 可以成功', async () => {
    await seedNote('n1', { likes: 1 });
    await seedLike('n1', 'bob');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(likeBatch(bob, 'n1', 'bob', { likes: 0, create: false }));
  });

  test('只改 likes、沒有同批寫 like 文件會被拒絕（偽造讚數）', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(updateDoc(doc(bob, 'sharedNotes/n1'), { likes: 1 }));
  });

  test('likes 一次跳超過 1 會被拒絕', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 9999 }));
  });

  test('只建立 like 文件、不同批 likes +1 會被拒絕', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(setDoc(doc(bob, 'sharedNotes/n1/likes/bob'), { createdAt: serverTimestamp() }));
  });

  test('按讚子集合只能本人寫：替別人建立 like 文件會被拒絕（冒名按讚）', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 1, likeUid: 'carol' }));
  });

  test('按讚子集合只能本人寫：刪掉別人的 like 文件會被拒絕', async () => {
    await seedNote('n1', { likes: 1 });
    await seedLike('n1', 'carol');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 0, create: false, likeUid: 'carol' }));
  });

  test('已經按過讚的人不能再 +1（like 文件已存在）', async () => {
    await seedNote('n1', { likes: 1 });
    await seedLike('n1', 'bob');
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 2 }));
  });

  test('直接改 likedBy 會被拒絕（舊欄位不再接受寫入）', async () => {
    await seedNote('n1', { likedBy: [] });
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(updateDoc(doc(bob, 'sharedNotes/n1'), { likedBy: ['bob'] }));
    await assertFails(updateDoc(doc(bob, 'sharedNotes/n1'), { likes: 1, likedBy: ['bob'] }));
  });

  test('建立筆記時帶 likedBy 會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'sharedNotes/n2'), { ...validSharedNote('alice'), likedBy: [] }));
  });

  test('舊 likedBy 裡已經有自己（尚未遷移）時不能再 +1，避免重複計算', async () => {
    await seedNote('n1', { likes: 1, likedBy: ['bob'] });
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 2 }));
  });

  test('like 文件只有本人讀得到；別人與未登入讀不到，也不能列出誰按過讚', async () => {
    await seedNote('n1', { likes: 1 });
    await seedLike('n1', 'bob');
    const { collection, getDocs } = await import('firebase/firestore');
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('bob').firestore(), 'sharedNotes/n1/likes/bob')));
    await assertFails(getDoc(doc(testEnv.authenticatedContext('carol').firestore(), 'sharedNotes/n1/likes/bob')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'sharedNotes/n1/likes/bob')));
    await assertFails(getDocs(collection(testEnv.authenticatedContext('bob').firestore(), 'sharedNotes/n1/likes')));
  });

  test('作者不能對自己的筆記按讚（跟 noteshare.jsx 的 isMine 判斷一致）', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice').firestore();
    await assertFails(likeBatch(alice, 'n1', 'alice', { likes: 1 }));
  });

  test('已下架的筆記不能被按讚（下架＝凍結，等 staff 恢復前不開放任何互動）', async () => {
    await seedNote('n1', { deleted: true });
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertFails(likeBatch(bob, 'n1', 'bob', { likes: 1 }));
  });

  test('作者本人可以編輯 preview（內容欄位）', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { preview: '<p>改過的內容</p>' })
    );
  });
});

// 這批測試涵蓋這輪修好的洞：作者分支原本沒有 affectedKeys() 限制，等於作者
// 可以改任意欄位——包含自行把 staff 剛下架的 deleted:true 改回 false（繞過
// 審核機制）、偽造 likes、把 uid/username 改成別人、繞過 create 當初的長度
// 限制。這裡逐一驗證這些操作現在全部會被拒絕，只有 pages/preview/image
// 仍然開放給作者編輯。
describe('sharedNotes update 規則（作者只能改內容欄位）', () => {
  const seedNote = async (noteId, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `sharedNotes/${noteId}`), {
        ...validSharedNote('alice'),
        ...overrides,
      });
    });
  };

  test('作者可以一次同時修改 pages、preview、image', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), {
        pages: [{ title: '改過的標題', content: '<p>改過的內容</p>' }],
        preview: '<p>改過的內容</p>',
        image: 'https://res.cloudinary.com/demo/image/upload/new.jpg',
      })
    );
  });

  test('作者不能把已下架的筆記自行恢復（這波修好的核心洞）', async () => {
    await seedNote('n1', { deleted: true });
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { deleted: false })
    );
  });

  test('作者不能透過一般 update 把 likes 改成任意數字', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { likes: 9999 })
    );
  });

  test('作者不能把筆記的 uid 改成別人（轉嫁歸屬）', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { uid: 'bob' })
    );
  });

  test('作者不能改 username', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { username: '換了一個名字' })
    );
  });

  test('作者不能改 createdAt', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc, serverTimestamp: freshTimestamp } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { createdAt: freshTimestamp() })
    );
  });

  test('作者把 pages 清空會被拒絕（繞過 create 當初的長度限制）', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { pages: [] })
    );
  });

  test('作者把 preview 改到超過長度上限會被拒絕', async () => {
    await seedNote('n1');
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { preview: 'x'.repeat(5001) })
    );
  });

  test('非作者不能修改 pages/preview/image（作者限定，不是任何登入者都能編輯）', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(bob.firestore(), 'sharedNotes/n1'), { preview: '<p>不是我的筆記</p>' })
    );
  });

  test('已下架的筆記，作者也不能編輯內容（下架＝凍結，避免 staff 恢復時看到的'
    + '不是當初下架當下的那份內容，獨立審查覆核找到的問題）', async () => {
    await seedNote('n1', { deleted: true });
    const alice = testEnv.authenticatedContext('alice');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(alice.firestore(), 'sharedNotes/n1'), { preview: '<p>趁下架時偷改</p>' })
    );
  });
});

describe('sharedNotes update 規則（staff 寫入 deleted 的型別）', () => {
  const seedNote = async (noteId, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `sharedNotes/${noteId}`), {
        ...validSharedNote('alice'),
        ...overrides,
      });
    });
  };

  test('staff 把 deleted 寫成字串會被拒絕（型別不對可能讓文件永久對外隱藏）', async () => {
    await seedNote('n1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(staffBob.firestore(), 'sharedNotes/n1'), { deleted: 'true' })
    );
  });

  test('staff 把 deleted 寫成 null 會被拒絕', async () => {
    await seedNote('n1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(staffBob.firestore(), 'sharedNotes/n1'), { deleted: null })
    );
  });
});

describe('sharedNotes read 規則（軟刪除）', () => {
  test('deleted:true 的筆記讀不到（即使知道文件 ID 直接讀取）', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'sharedNotes/deleted-note'), {
        ...validSharedNote('alice'),
        deleted: true,
      });
    });
    const bob = testEnv.authenticatedContext('bob');
    const { getDoc } = await import('firebase/firestore');
    await assertFails(getDoc(doc(bob.firestore(), 'sharedNotes/deleted-note')));
  });

  test('沒有 deleted 欄位的舊文件仍然讀得到（軟刪除上線前建立的資料不受影響）', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const { uid: _drop, ...legacyNote } = validSharedNote('alice');
      await setDoc(doc(ctx.firestore(), 'sharedNotes/legacy-note'), { uid: 'alice', ...legacyNote });
    });
    const bob = testEnv.authenticatedContext('bob');
    const { getDoc } = await import('firebase/firestore');
    await assertSucceeds(getDoc(doc(bob.firestore(), 'sharedNotes/legacy-note')));
  });
});

// 後台管理系統的 isStaff()/isAdmin()：角色透過 authenticatedContext 的第二個
// 參數模擬 Firebase custom claims（模擬器會把它合併進 request.auth.token，
// 跟正式環境 set_custom_user_claims() 寫入的位置一致）。這裡只驗證「規則本身
// 有沒有正確依角色放行/擋下」，不驗證角色是怎麼被指派的（那是後端 adminapi
// 的責任，屬於 Python 端測試範圍）。
describe('users 規則（staff 角色）', () => {
  test('一般使用者讀不到別人的資料（維持原本行為）', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), { name: 'Alice' });
    });
    const bob = testEnv.authenticatedContext('bob');
    const { getDoc } = await import('firebase/firestore');
    await assertFails(getDoc(doc(bob.firestore(), 'users/alice')));
  });

  test('staff 角色（editor）可以讀別人的資料', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), { name: 'Alice' });
    });
    const staffBob = testEnv.authenticatedContext('bob', { role: 'editor' });
    const { getDoc } = await import('firebase/firestore');
    await assertSucceeds(getDoc(doc(staffBob.firestore(), 'users/alice')));
  });

  test('沒有 role claim 的一般登入使用者不算 staff', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), { name: 'Alice' });
    });
    const bob = testEnv.authenticatedContext('bob', {});
    const { getDoc } = await import('firebase/firestore');
    await assertFails(getDoc(doc(bob.firestore(), 'users/alice')));
  });

  test('staff（含 owner）仍然不能寫別人的資料——管理動作只能走後端 Admin SDK，前端不開放直寫', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), { name: 'Alice' });
    });
    const staffBob = testEnv.authenticatedContext('bob', { role: 'owner' });
    await assertFails(setDoc(doc(staffBob.firestore(), 'users/alice'), { name: 'Hacked' }));
  });
});

describe('users/{uid}/quizRuleState 規則（規則熟練度狀態，只有後端能寫）', () => {
  const path = 'users/alice/quizRuleState/amis';
  const state = { skills: {}, confusions: {}, revision: 1, nonces: ['n1'] };
  let getDoc;
  let deleteDoc;

  beforeAll(async () => {
    ({ getDoc, deleteDoc } = await import('firebase/firestore'));
  });

  test('本人可以讀自己的狀態', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), path), state);
    });
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(getDoc(doc(alice.firestore(), path)));
  });

  test('別人不能讀', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), path), state);
    });
    const bob = testEnv.authenticatedContext('bob');
    await assertFails(getDoc(doc(bob.firestore(), path)));
  });

  test('未登入不能讀', async () => {
    const anon = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(anon.firestore(), path)));
  });

  test('staff 也不能讀（這是個人學習資料，後台用不到）', async () => {
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    await assertFails(getDoc(doc(staffBob.firestore(), path)));
  });

  test('本人也不能寫（防止自己改熟練度或繞過 nonce 去重）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), path), state));
  });

  test('本人也不能刪除', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), path), state);
    });
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(deleteDoc(doc(alice.firestore(), path)));
  });

  test('staff 與別人都不能寫', async () => {
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    await assertFails(setDoc(doc(staffBob.firestore(), path), state));
  });

  test('users 主文件的規則不受影響：本人仍可建立格式正確的 users 文件', async () => {
    const alice = testEnv.authenticatedContext('alice', { email: 'alice@example.com' });
    await assertSucceeds(setDoc(doc(alice.firestore(), 'users/alice'), validUser()));
  });
});

// ---- users 寫入限制（S-07）：欄位白名單、型別與大小、email／joinDate 不可改、不可刪 ----
const validUser = (overrides = {}) => ({
  name: 'Alice',
  email: 'alice@example.com',
  identity: '學生',
  favorites: [
    { id: 1, title: '基礎詞彙', content: [] },
    { id: 2, title: '日常對話', content: [] },
    { id: 3, title: '旅遊用語', content: [] },
  ],
  user_errors: {},
  joinDate: '2026-10-26T00:00:00.000Z',
  avatarUrl: null,
  ...overrides,
});

describe('users 寫入限制', () => {
  const aliceCtx = () => testEnv.authenticatedContext('alice', { email: 'alice@example.com' });
  const aliceRef = (ctx) => doc(ctx.firestore(), 'users/alice');
  const seed = async (data = validUser()) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice'), data);
    });
  };

  test('建立：欄位完整且 email 與登入帳號相符才成功（大小寫不同也可以）', async () => {
    await assertSucceeds(setDoc(aliceRef(aliceCtx()), validUser()));
    const carol = testEnv.authenticatedContext('carol', { email: 'carol@example.com' });
    await assertSucceeds(setDoc(doc(carol.firestore(), 'users/carol'), validUser({ email: 'Carol@Example.com', avatarUrl: 'https://res.example.com/a.jpg' })));
  });

  test('建立：別人、未登入、email 不符、token 沒有 email 都失敗', async () => {
    const bob = testEnv.authenticatedContext('bob', { email: 'bob@example.com' });
    await assertFails(setDoc(aliceRef(bob), validUser()));
    await assertFails(setDoc(aliceRef(testEnv.unauthenticatedContext()), validUser()));
    await assertFails(setDoc(aliceRef(aliceCtx()), validUser({ email: 'victim@example.com' })));
    await assertFails(setDoc(aliceRef(testEnv.authenticatedContext('alice')), validUser()));
  });

  test('建立：缺必填欄位、多餘欄位、型別或大小錯誤都失敗', async () => {
    const ctx = aliceCtx();
    const { joinDate: _drop, ...noJoin } = validUser();
    await assertFails(setDoc(aliceRef(ctx), noJoin));
    await assertFails(setDoc(aliceRef(ctx), validUser({ role: 'owner' })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ name: '' })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ name: 'x'.repeat(101) })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ favorites: 'nope' })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ favorites: Array.from({ length: 11 }, (_, i) => ({ id: i, title: 't', content: [] })) })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ user_errors: [] })));
    await assertFails(setDoc(aliceRef(ctx), validUser({ avatarUrl: 'x'.repeat(8193) })));
  });

  test('更新：name、identity、avatarUrl 可以改', async () => {
    await seed();
    const ctx = aliceCtx();
    await assertSucceeds(updateDoc(aliceRef(ctx), { name: 'Alice2', identity: '老師', avatarUrl: 'https://res.example.com/b.jpg' }));
  });

  test('更新：email、joinDate、未知欄位不可改，也不可混在允許的欄位一起改', async () => {
    await seed();
    const ctx = aliceCtx();
    await assertFails(updateDoc(aliceRef(ctx), { email: 'other@example.com' }));
    await assertFails(updateDoc(aliceRef(ctx), { joinDate: '2000-01-01' }));
    await assertFails(updateDoc(aliceRef(ctx), { role: 'owner' }));
    await assertFails(updateDoc(aliceRef(ctx), { name: 'Alice2', role: 'owner' }));
  });

  test('更新：favorites 的收藏（整包寫回）與 user_errors 的 increment 都可以', async () => {
    await seed();
    const ctx = aliceCtx();
    const favorites = validUser().favorites.map((fav) => (fav.id === 1 ? { ...fav, content: ['lokah'] } : fav));
    await assertSucceeds(updateDoc(aliceRef(ctx), { favorites }));
    await assertSucceeds(updateDoc(aliceRef(ctx), new FieldPath('user_errors', 'lokah'), increment(1)));
    await assertSucceeds(updateDoc(aliceRef(ctx), new FieldPath('user_errors', 'lokah'), increment(1)));
  });

  test('更新：favorites 與 user_errors 超過上限、型別錯誤會失敗', async () => {
    await seed();
    const ctx = aliceCtx();
    await assertFails(updateDoc(aliceRef(ctx), { favorites: [{ id: 1, title: 't', content: Array.from({ length: 1001 }, (_, i) => `w${i}`) }] }));
    await assertFails(updateDoc(aliceRef(ctx), { favorites: [{ id: 1, title: 't', content: [], extra: 1 }] }));
    await assertFails(updateDoc(aliceRef(ctx), { user_errors: 'x' }));
    const many = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`w${i}`, 1]));
    await assertFails(updateDoc(aliceRef(ctx), { user_errors: many }));
  });

  test('更新：quiz_model 必須是 map 且頂層欄位不超過 30 個', async () => {
    await seed();
    const ctx = aliceCtx();
    await assertSucceeds(updateDoc(aliceRef(ctx), { quiz_model: { ability: 0.3, type_stats: { choice: { n: 3, e: 1 } } } }));
    await assertFails(updateDoc(aliceRef(ctx), { quiz_model: 'x' }));
    await assertFails(updateDoc(aliceRef(ctx), { quiz_model: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`k${i}`, 1])) }));
  });

  test('更新：舊文件裡不合規的舊值，不影響其他欄位的更新', async () => {
    await seed(validUser({ name: '' }));
    await assertSucceeds(updateDoc(aliceRef(aliceCtx()), { identity: '老師' }));
  });

  test('刪除：本人、staff 都不能直接刪', async () => {
    await seed();
    await assertFails(deleteDoc(aliceRef(aliceCtx())));
    await assertFails(deleteDoc(aliceRef(testEnv.authenticatedContext('bob', { role: 'owner' }))));
  });

  test('別人不能改本人的文件', async () => {
    await seed();
    const bob = testEnv.authenticatedContext('bob', { email: 'bob@example.com' });
    await assertFails(updateDoc(aliceRef(bob), { name: 'Hacked' }));
  });
});

describe('sharedNotes 規則（staff 審核）', () => {
  const seedNote = async (noteId, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `sharedNotes/${noteId}`), {
        ...validSharedNote('alice'),
        ...overrides,
      });
    });
  };

  test('staff 可以讀到已下架的筆記（審核佇列需要看得到）', async () => {
    await seedNote('n1', { deleted: true });
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { getDoc } = await import('firebase/firestore');
    await assertSucceeds(getDoc(doc(staffBob.firestore(), 'sharedNotes/n1')));
  });

  test('staff 可以把別人的筆記下架，且只改動 deleted 欄位', async () => {
    await seedNote('n1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(updateDoc(doc(staffBob.firestore(), 'sharedNotes/n1'), { deleted: true }));
  });

  test.each(['editor', 'reviewer'])('%s 角色可以下架別人的筆記（審核角色）', async (role) => {
    await seedNote('n1');
    const mod = testEnv.authenticatedContext('bob', { role });
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(updateDoc(doc(mod.firestore(), 'sharedNotes/n1'), { deleted: true }));
  });

  test.each(['analyst'])(
    '%s 角色（唯讀）不能直接下架別人的筆記（稽核 RUL-2）',
    async (role) => {
      await seedNote('n1');
      const staffBob = testEnv.authenticatedContext('bob', { role });
      const { updateDoc } = await import('firebase/firestore');
      await assertFails(updateDoc(doc(staffBob.firestore(), 'sharedNotes/n1'), { deleted: true }));
    }
  );

  test('staff 下架動作不能夾帶改動其他欄位（例如順便改內文）', async () => {
    await seedNote('n1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(staffBob.firestore(), 'sharedNotes/n1'), { deleted: true, preview: '<p>被改過</p>' })
    );
  });

  test('作者可以刪除自己未下架的筆記，已被下架的不能硬刪（稽核 RUL-6）', async () => {
    await seedNote('live', { uid: 'alice' });
    await seedNote('taken', { uid: 'alice', deleted: true });
    const alice = testEnv.authenticatedContext('alice');
    const { deleteDoc } = await import('firebase/firestore');
    await assertSucceeds(deleteDoc(doc(alice.firestore(), 'sharedNotes/live')));
    await assertFails(deleteDoc(doc(alice.firestore(), 'sharedNotes/taken')));
  });

  test('沒有 staff 角色的一般使用者不能下架別人的筆記', async () => {
    await seedNote('n1');
    const bob = testEnv.authenticatedContext('bob');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(updateDoc(doc(bob.firestore(), 'sharedNotes/n1'), { deleted: true }));
  });
});

describe('pronunciations 規則（staff 審核）', () => {
  const seedRecording = async (id, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `pronunciations/tayal/recordings/${id}`), {
        uid: 'alice',
        word: 'huzil',
        score: 88,
        ...overrides,
      });
    });
  };

  test('staff 可以刪除任何人的錄音（內容審核「移除」動作）', async () => {
    await seedRecording('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'reviewer' });
    const { deleteDoc } = await import('firebase/firestore');
    await assertSucceeds(deleteDoc(doc(staffBob.firestore(), 'pronunciations/tayal/recordings/r1')));
  });

  test('analyst（唯讀）不能刪除錄音', async () => {
    await seedRecording('r1');
    const analyst = testEnv.authenticatedContext('bob', { role: 'analyst' });
    const { deleteDoc } = await import('firebase/firestore');
    await assertFails(deleteDoc(doc(analyst.firestore(), 'pronunciations/tayal/recordings/r1')));
  });

  // 稽核 FE5-05：分享是使用者自己同意的動作，同意之後要有撤回途徑。
  test('本人可以刪除自己分享的錄音（撤回）', async () => {
    await seedRecording('r1');
    const alice = testEnv.authenticatedContext('alice');
    const { deleteDoc } = await import('firebase/firestore');
    await assertSucceeds(deleteDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1')));
  });

  test('不能刪除別人的錄音，未登入也不能刪', async () => {
    await seedRecording('r1');
    const mallory = testEnv.authenticatedContext('mallory');
    const { deleteDoc } = await import('firebase/firestore');
    await assertFails(deleteDoc(doc(mallory.firestore(), 'pronunciations/tayal/recordings/r1')));
    await assertFails(deleteDoc(doc(testEnv.unauthenticatedContext().firestore(), 'pronunciations/tayal/recordings/r1')));
  });

  test('本人不能改自己錄音的 score 或 approved（沒有任何 update 規則）', async () => {
    await seedRecording('r1');
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(updateDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), { score: 100 }));
    await assertFails(updateDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), { approved: true }));
  });
});

// storageUrl 原本完全沒有驗證，惡意使用者可以建立一筆帶偽造 storageUrl
// （指向同一個 bucket 裡任何其他物件）的錄音文件，誘使之後的審核下架／
// 帳號刪除流程刪掉不相關的檔案（見 backend/adminapi/firebase_ops.py 的
// delete_storage_file_by_download_url() 同一輪修正）。這裡直接測 create
// 規則本身，之前的測試都用 withSecurityRulesDisabled 繞過規則造測試資料，
// 從未真正驗證過這條 create 規則。
describe('pronunciations recordings create 規則', () => {
  const validRecordingUrl = (tribe, word = 'huzil', filename = '123_alice.webm') => (
    `https://firebasestorage.googleapis.com/v0/b/yuanyu-app.appspot.com/o/`
    + `pronunciations%2F${tribe}%2F${word}%2F${filename}?alt=media&token=abc`
  );

  const validRecording = (tribe, overrides = {}) => ({
    uid: 'alice',
    tribe,
    word: 'huzil',
    score: 88,
    storageUrl: validRecordingUrl(tribe),
    createdAt: serverTimestamp(),
    ...overrides,
  });

  test('本人建立形狀合法、storageUrl 落在對應族語底下時可以成功', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('tayal'))
    );
  });

  test('uid 不是本人時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('tayal', { uid: 'bob' }))
    );
  });

  test('storageUrl 指向別的族語資料夾時被拒絕（核心安全修正案例）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'),
        validRecording('tayal', { storageUrl: validRecordingUrl('amis') })
      )
    );
  });

  test('storageUrl 指向完全不相干的物件（例如辭典媒體）時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const unrelatedUrl = 'https://firebasestorage.googleapis.com/v0/b/yuanyu-app.appspot.com/o/'
      + 'dictionary_media%2Fimportant_word_audio.mp3?alt=media';
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'),
        validRecording('tayal', { storageUrl: unrelatedUrl })
      )
    );
  });

  test('storageUrl 指向別人錄的音檔（檔名後綴是別人的 uid）時被拒絕（稽核 RUL-3）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'),
        validRecording('tayal', { storageUrl: validRecordingUrl('tayal', 'huzil', '123_bob.webm') })
      )
    );
  });

  test('uid 含正規式特殊字元時一律拒絕（a.b 不能靠 . 匹配別人的 axb 檔名）', async () => {
    const dotted = testEnv.authenticatedContext('a.b');
    await assertFails(
      setDoc(
        doc(dotted.firestore(), 'pronunciations/tayal/recordings/r1'),
        validRecording('tayal', { uid: 'a.b', storageUrl: validRecordingUrl('tayal', 'huzil', '123_axb.webm') })
      )
    );
  });

  test('storageUrl 的 uid 後綴只是自己 uid 的尾段時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'),
        validRecording('tayal', { storageUrl: validRecordingUrl('tayal', 'huzil', '123_malice.webm') })
      )
    );
  });

  test('文件內的 tribe 欄位跟路徑上的 tribe 不一致時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('amis'))
    );
  });

  test('路徑上的族語不在白名單內時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'pronunciations/klingon/recordings/r1'),
        { ...validRecording('klingon'), storageUrl: validRecordingUrl('klingon') }
      )
    );
  });

  test('createdAt 不是伺服器時間戳記時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('tayal', { createdAt: new Date() }))
    );
  });

  // 稽核 BE5-05 / BE5-01：欄位白名單。approved 只有後端審核頁能寫，使用者建立時帶了就被拒絕，
  // 偽造高分的錄音因此不會被當成其他學習者的參考音。
  test('夾帶白名單以外的欄位（含 approved）時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('tayal', { approved: true }))
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r2'), validRecording('tayal', { junk: 'x'.repeat(5000) }))
    );
  });

  test('score 型別或範圍不合法時被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r1'), validRecording('tayal', { score: 150 }))
    );
    await assertFails(
      setDoc(doc(alice.firestore(), 'pronunciations/tayal/recordings/r2'), validRecording('tayal', { score: '88' }))
    );
  });
});

// P3.6 檢舉：reports 集合的「建立」是前端直寫 Firestore（見
// frontend/src/userServives/reportService.jsx），沒有後端端點把關，這條規則
// 本身就是唯一的信任邊界，這裡要驗證跟 sharedNotes/quizs 同一種嚴謹程度。
describe('reports create 規則', () => {
  beforeEach(seedReportTargets);

  test('已登入、reporterUid 是本人、內容完整合法時可以建立', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice')));
  });

  test('recording 類型帶 targetTribe 也可以建立', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(
      setDoc(
        doc(alice.firestore(), 'reports/alice_rec1'),
        validReport('alice', { targetType: 'recording', targetId: 'rec1', targetTribe: 'tayal' }),
      )
    );
  });

  test('未登入不能建立', async () => {
    const anon = testEnv.unauthenticatedContext();
    await assertFails(setDoc(doc(anon.firestore(), 'reports/alice_note123'), validReport('anyone')));
  });

  test('reporterUid 冒充別人會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('bob')));
  });

  test('缺少必填欄位（reason）會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const { reason: _drop, ...incomplete } = validReport('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), incomplete));
  });

  test('targetType 不在白名單內會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice', { targetType: 'user' })));
  });

  test('reason 不在白名單內會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice', { reason: 'because' })));
  });

  test('建立時 status 不是 pending 會被拒絕（不能一開始就自己標成已核結）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice', { status: 'resolved' })));
  });

  test('createdAt 不是真正的伺服器時間會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice', { createdAt: new Date() }))
    );
  });

  test('夾帶額外欄位會被拒絕（hasOnly，不是 hasAll）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'reports/alice_note123'), { ...validReport('alice'), extraField: '塞垃圾' })
    );
  });

  test('note 類型的 targetTribe 不是空字串會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice', { targetTribe: 'tayal' }))
    );
  });

  test('recording 類型缺少 targetTribe（空字串）會被拒絕——不然後台永遠定位不到那筆錄音', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'reports/alice_note123'),
        validReport('alice', { targetType: 'recording', targetId: 'rec1', targetTribe: '' }),
      )
    );
  });

  test('recording 類型的 targetTribe 不在族語白名單內會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'reports/alice_rec1'),
        validReport('alice', { targetType: 'recording', targetId: 'rec1', targetTribe: 'klingon' }),
      )
    );
  });
});

describe('reports create 規則（去重與 targetId，稽核 RUL-5）', () => {
  beforeEach(seedReportTargets);

  test('文件 ID 不是 {reporterUid}_{targetId} 會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'reports/random-id'), validReport('alice')));
    await assertFails(setDoc(doc(alice.firestore(), 'reports/bob_note123'), validReport('alice')));
  });

  test('同一個人對同一個目標不能重複檢舉', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice')));
    await assertFails(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice')));
  });

  test('同一個人可以檢舉不同目標，不同人可以檢舉同一個目標', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const bob = testEnv.authenticatedContext('bob');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'reports/alice_note123'), validReport('alice')));
    await assertSucceeds(
      setDoc(doc(alice.firestore(), 'reports/alice_note456'), validReport('alice', { targetId: 'note456' }))
    );
    await assertSucceeds(setDoc(doc(bob.firestore(), 'reports/bob_note123'), validReport('bob')));
  });

  // 稽核 BE5-07：原本 targetId 只檢查長度，用隨機字串就能無限建立檢舉灌爆審核佇列。
  test('檢舉不存在的筆記會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'reports/alice_ghost'), validReport('alice', { targetId: 'ghost' }))
    );
  });

  test('檢舉不存在的錄音，或錄音存在但族語路徑不符，都會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'reports/alice_ghost'),
        validReport('alice', { targetType: 'recording', targetId: 'ghost', targetTribe: 'tayal' }),
      )
    );
    // rec1 存在於 tayal，不在 amis
    await assertFails(
      setDoc(
        doc(alice.firestore(), 'reports/alice_rec1'),
        validReport('alice', { targetType: 'recording', targetId: 'rec1', targetTribe: 'amis' }),
      )
    );
  });

  test('targetType 是 note 時，只有 pronunciations 底下有同 id 的文件不算數', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'reports/alice_rec1'), validReport('alice', { targetId: 'rec1' }))
    );
  });

  test('targetId 超過 128 字元會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const longId = 'x'.repeat(129);
    await assertFails(
      setDoc(doc(alice.firestore(), `reports/alice_${longId}`), validReport('alice', { targetId: longId }))
    );
  });
});

describe('reports read 規則', () => {
  const seedReport = async (id, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `reports/${id}`), validReport('alice', overrides));
    });
  };

  test('staff 可以讀取檢舉列表', async () => {
    await seedReport('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { getDoc } = await import('firebase/firestore');
    await assertSucceeds(getDoc(doc(staffBob.firestore(), 'reports/r1')));
  });

  test('檢舉人自己也讀不到（避免報復性騷擾，見規則註解）', async () => {
    await seedReport('r1');
    const alice = testEnv.authenticatedContext('alice');
    const { getDoc } = await import('firebase/firestore');
    await assertFails(getDoc(doc(alice.firestore(), 'reports/r1')));
  });

  test('沒有 staff 角色的一般使用者讀不到別人的檢舉', async () => {
    await seedReport('r1');
    const bob = testEnv.authenticatedContext('bob');
    const { getDoc } = await import('firebase/firestore');
    await assertFails(getDoc(doc(bob.firestore(), 'reports/r1')));
  });
});

describe('reports update 規則（staff 核結/駁回）', () => {
  const seedReport = async (id, overrides = {}) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `reports/${id}`), validReport('alice', overrides));
    });
  };

  test('staff 可以核結，只改動狀態相關欄位', async () => {
    await seedReport('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(
      updateDoc(doc(staffBob.firestore(), 'reports/r1'), {
        status: 'resolved', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '已處理',
      })
    );
  });

  test('staff 可以駁回', async () => {
    await seedReport('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(
      updateDoc(doc(staffBob.firestore(), 'reports/r1'), {
        status: 'dismissed', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '',
      })
    );
  });

  test('staff 更新時把狀態改回 pending 會被拒絕（只能核結或駁回）', async () => {
    await seedReport('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(staffBob.firestore(), 'reports/r1'), {
        status: 'pending', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '',
      })
    );
  });

  test('staff 不能夾帶改動檢舉原始內容（例如 reasonText）', async () => {
    await seedReport('r1');
    const staffBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(staffBob.firestore(), 'reports/r1'), {
        status: 'resolved', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '', reasonText: '被改過',
      })
    );
  });

  test.each(['editor', 'reviewer'])('%s 角色可以核結檢舉（審核角色）', async (role) => {
    await seedReport('r1');
    const mod = testEnv.authenticatedContext('bob', { role });
    const { updateDoc } = await import('firebase/firestore');
    await assertSucceeds(
      updateDoc(doc(mod.firestore(), 'reports/r1'), {
        status: 'resolved', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '',
      })
    );
  });

  test.each(['analyst'])(
    '%s 角色（唯讀）不能直接核結檢舉（稽核 RUL-2）',
    async (role) => {
      await seedReport('r1');
      const staff = testEnv.authenticatedContext('bob', { role });
      const { updateDoc } = await import('firebase/firestore');
      await assertFails(
        updateDoc(doc(staff.firestore(), 'reports/r1'), {
          status: 'resolved', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '',
        })
      );
    }
  );

  test('resolvedBy 填別人的 uid 會被拒絕（必須是操作者本人）', async () => {
    await seedReport('r1');
    const adminBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(adminBob.firestore(), 'reports/r1'), {
        status: 'resolved', resolvedBy: 'someone-else', resolvedAt: serverTimestamp(), resolutionNote: '',
      })
    );
  });

  test('已結案的檢舉不能再被結案或改寫', async () => {
    await seedReport('r1', { status: 'resolved' });
    const adminBob = testEnv.authenticatedContext('bob', { role: 'admin' });
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(adminBob.firestore(), 'reports/r1'), {
        status: 'dismissed', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '改寫',
      })
    );
  });

  test('沒有 staff 角色的一般使用者不能核結/駁回', async () => {
    await seedReport('r1');
    const bob = testEnv.authenticatedContext('bob');
    const { updateDoc } = await import('firebase/firestore');
    await assertFails(
      updateDoc(doc(bob.firestore(), 'reports/r1'), {
        status: 'resolved', resolvedBy: 'bob', resolvedAt: serverTimestamp(), resolutionNote: '',
      })
    );
  });
});

describe('reports delete 規則', () => {
  test('任何人都不能刪除檢舉紀錄（含 staff），保留完整稽核軌跡', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'reports/r1'), validReport('alice'));
    });
    const staffBob = testEnv.authenticatedContext('bob', { role: 'owner' });
    const { deleteDoc } = await import('firebase/firestore');
    await assertFails(deleteDoc(doc(staffBob.firestore(), 'reports/r1')));
  });
});

// ---- 雲端筆記（D-1）：users/{uid}/notes ＋ users/{uid}/noteIndex/summary ----

const validCloudNote = (overrides = {}) => ({
  title: '我的筆記',
  content: '<p>內容</p>',
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  editedAt: 1760000000000,
  ...overrides,
});

const indexData = (count, lastOp, lastId) => ({
  count,
  lastOp,
  lastId,
  updatedAt: serverTimestamp(),
});

// 新增一頁 = 筆記＋計數在同一個批次。count 是「新增之後」的頁數。
const createNoteBatch = (ctx, uid, noteId, count, noteOverrides = {}, indexOverrides = {}) => {
  const db = ctx.firestore();
  const batch = writeBatch(db);
  batch.set(doc(db, `users/${uid}/notes/${noteId}`), validCloudNote(noteOverrides));
  batch.set(doc(db, `users/${uid}/noteIndex/summary`), { ...indexData(count, 'create', noteId), ...indexOverrides });
  return batch.commit();
};

const seedNote = async (uid, noteId, count) => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, `users/${uid}/notes/${noteId}`), {
      title: '舊筆記', content: '<p>x</p>', createdAt: new Date(), updatedAt: new Date(), editedAt: 1760000000000,
    });
    await setDoc(doc(db, `users/${uid}/noteIndex/summary`), {
      count, lastOp: 'create', lastId: noteId, updatedAt: new Date(),
    });
  });
};

describe('雲端筆記 users/{uid}/notes：隔離', () => {
  test('本人可以新增並讀回自己的筆記', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', 'note-1', 1));
    await assertSucceeds(getDoc(doc(alice.firestore(), 'users/alice/notes/note-1')));
  });

  test('別的帳號讀不到、也寫不進我的筆記', async () => {
    await seedNote('alice', 'note-1', 1);
    const bob = testEnv.authenticatedContext('bob');
    await assertFails(getDoc(doc(bob.firestore(), 'users/alice/notes/note-1')));
    await assertFails(createNoteBatch(bob, 'alice', 'note-2', 2));
    await assertFails(updateDoc(doc(bob.firestore(), 'users/alice/notes/note-1'), { title: '改掉', updatedAt: serverTimestamp(), editedAt: 1760000000001 }));
  });

  test('後台人員也讀不到使用者的個人筆記', async () => {
    await seedNote('alice', 'note-1', 1);
    const staff = testEnv.authenticatedContext('staff1', { role: 'admin' });
    await assertFails(getDoc(doc(staff.firestore(), 'users/alice/notes/note-1')));
  });

  test('未登入不能讀寫', async () => {
    await seedNote('alice', 'note-1', 1);
    const anon = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(anon.firestore(), 'users/alice/notes/note-1')));
    await assertFails(createNoteBatch(anon, 'alice', 'note-2', 2));
  });
});

describe('雲端筆記 users/{uid}/notes：單頁限制與形狀', () => {
  test('標題剛好 100 字元可以，101 字元會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n1', 1, { title: '字'.repeat(100) }));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, { title: '字'.repeat(101) }));
  });

  test('空標題可以（本機筆記允許沒有標題）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n1', 1, { title: '' }));
  });

  test('內容超過 100,000 字元會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n1', 1, { content: 'a'.repeat(100000) }));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, { content: 'a'.repeat(100001) }));
  });

  test('夾帶多餘欄位、缺少欄位、型別不對都會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { extra: 'x' }));
    const db = alice.firestore();
    const missing = writeBatch(db);
    const { editedAt: _omit, ...withoutEditedAt } = validCloudNote();
    missing.set(doc(db, 'users/alice/notes/n1'), withoutEditedAt);
    missing.set(doc(db, 'users/alice/noteIndex/summary'), indexData(1, 'create', 'n1'));
    await assertFails(missing.commit());
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { title: 123 }));
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { content: null }));
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { editedAt: '2026-10-14' }));
  });

  test('createdAt／updatedAt 必須是伺服器時間，不能由用戶端偽造', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { createdAt: new Date('2020-01-01') }));
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { updatedAt: new Date('2020-01-01') }));
  });

  test('editedAt 不能設在遙遠的未來，一天內的時鐘誤差可以', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { editedAt: Date.now() + 7 * 86400000 }));
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, { editedAt: 0 }));
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n1', 1, { editedAt: Date.now() + 3600000 }));
  });

  test('筆記 id 只能是英數、底線、連字號，長度 1 至 128', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', '3f2a9c1e-8b7d-4e6f-a1b2-c3d4e5f60718', 1));
    await assertFails(createNoteBatch(alice, 'alice', 'a'.repeat(129), 2));
    await assertFails(createNoteBatch(alice, 'alice', 'bad id!', 2));
  });
});

describe('雲端筆記 users/{uid}/notes：更新', () => {
  test('本人可以改標題與內容，並更新 editedAt', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(updateDoc(doc(alice.firestore(), 'users/alice/notes/n1'), {
      title: '新標題', content: '<p>新內容</p>', updatedAt: serverTimestamp(), editedAt: 1760000005000,
    }));
  });

  test('不能改 createdAt，也不能夾帶新欄位', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    const ref = doc(alice.firestore(), 'users/alice/notes/n1');
    await assertFails(updateDoc(ref, { createdAt: new Date('2020-01-01'), updatedAt: serverTimestamp(), editedAt: 1760000005000 }));
    await assertFails(updateDoc(ref, { extra: 'x', updatedAt: serverTimestamp(), editedAt: 1760000005000 }));
  });

  test('更新後標題或內容超過上限會被拒絕', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    const ref = doc(alice.firestore(), 'users/alice/notes/n1');
    await assertFails(updateDoc(ref, { title: '字'.repeat(101), updatedAt: serverTimestamp(), editedAt: 1760000005000 }));
    await assertFails(updateDoc(ref, { content: 'a'.repeat(100001), updatedAt: serverTimestamp(), editedAt: 1760000005000 }));
  });

  test('用用戶端時間當 updatedAt 會被拒絕', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(updateDoc(doc(alice.firestore(), 'users/alice/notes/n1'), {
      title: '新標題', updatedAt: new Date('2020-01-01'), editedAt: 1760000005000,
    }));
  });
});

// F13：同步版本號 rev。新建必須是 1；更新只能 +1（沒有 rev 的舊文件視為 0）；不帶 rev 的舊版前端照舊可寫。
describe('雲端筆記 users/{uid}/notes：rev 版本號（F13）', () => {
  const edit = (extra = {}) => ({ title: '新標題', updatedAt: serverTimestamp(), editedAt: 1760000005000, ...extra });
  const seedWithRev = async (rev) => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'users/alice/notes/n1'), { rev });
    });
  };

  test('新建 rev=1 可以；rev 是 0、2 或非整數會被拒絕；不帶 rev 仍可建立（舊版前端相容）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n1', 1, { rev: 1 }));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, { rev: 0 }));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, { rev: 2 }));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, { rev: '1' }));
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n2', 2));
  });

  test('沒有 rev 的舊文件第一次更新寫 rev=1 可以；寫 2 會被拒絕（跳號）', async () => {
    await seedNote('alice', 'n1', 1);
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), 'users/alice/notes/n1');
    await assertFails(updateDoc(ref, edit({ rev: 2 })));
    await assertSucceeds(updateDoc(ref, edit({ rev: 1 })));
  });

  test('已有 rev 時只能 +1：跳號、倒退、非整數、刪除 rev 都會被拒絕', async () => {
    await seedNote('alice', 'n1', 1);
    await seedWithRev(3);
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), 'users/alice/notes/n1');
    await assertFails(updateDoc(ref, edit({ rev: 5 })));
    await assertFails(updateDoc(ref, edit({ rev: 2 })));
    await assertFails(updateDoc(ref, edit({ rev: 3.5 })));
    const { deleteField } = await import('firebase/firestore');
    await assertFails(updateDoc(ref, edit({ rev: deleteField() })));
    await assertSucceeds(updateDoc(ref, edit({ rev: 4 })));
  });

  test('其他欄位限制不變：帶正確 rev 也不能改 createdAt、夾帶新欄位或用用戶端時間', async () => {
    await seedNote('alice', 'n1', 1);
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), 'users/alice/notes/n1');
    await assertFails(updateDoc(ref, edit({ rev: 1, createdAt: new Date('2020-01-01') })));
    await assertFails(updateDoc(ref, edit({ rev: 1, extra: 'x' })));
    await assertFails(updateDoc(ref, edit({ rev: 1, updatedAt: new Date('2020-01-01') })));
    await assertFails(updateDoc(ref, edit({ rev: 1, editedAt: 1 })));
  });

  test('別人不能用 rev 寫我的筆記', async () => {
    await seedNote('alice', 'n1', 1);
    const bob = testEnv.authenticatedContext('bob');
    await assertFails(updateDoc(doc(bob.firestore(), 'users/alice/notes/n1'), edit({ rev: 1 })));
  });
});

describe('雲端筆記：頁數計數與每人 200 頁上限', () => {
  test('沒有同批更新計數就新增筆記會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'users/alice/notes/n1'), validCloudNote()));
  });

  test('計數必須剛好加 1（加 2 或不變都被拒絕）', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 3));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 1));
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n2', 2));
  });

  test('一個批次新增兩頁、只加 1 會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const db = alice.firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'users/alice/notes/a'), validCloudNote());
    batch.set(doc(db, 'users/alice/notes/b'), validCloudNote());
    batch.set(doc(db, 'users/alice/noteIndex/summary'), indexData(1, 'create', 'a'));
    await assertFails(batch.commit());
  });

  test('計數裡的 lastId 和實際新增的那一頁不同會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n1', 1, {}, { lastId: 'other' }));
  });

  test('已有 200 頁時再新增第 201 頁會被拒絕', async () => {
    await seedNote('alice', 'n200', 200);
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(createNoteBatch(alice, 'alice', 'n201', 201));
  });

  test('刪掉一頁之後可以再新增，回到 200 頁', async () => {
    await seedNote('alice', 'n200', 200);
    const alice = testEnv.authenticatedContext('alice');
    const db = alice.firestore();
    const del = writeBatch(db);
    del.delete(doc(db, 'users/alice/notes/n200'));
    del.set(doc(db, 'users/alice/noteIndex/summary'), indexData(199, 'delete', 'n200'));
    await assertSucceeds(del.commit());
    await assertSucceeds(createNoteBatch(alice, 'alice', 'n201', 200));
  });

  test('刪除筆記必須同批把計數減 1', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(deleteDoc(doc(alice.firestore(), 'users/alice/notes/n1')));
    const db = alice.firestore();
    const ok = writeBatch(db);
    ok.delete(doc(db, 'users/alice/notes/n1'));
    ok.set(doc(db, 'users/alice/noteIndex/summary'), indexData(0, 'delete', 'n1'));
    await assertSucceeds(ok.commit());
  });

  test('只改計數、不真的新增或刪除筆記，會被拒絕（不能偷改計數騰出名額）', async () => {
    await seedNote('alice', 'n1', 200);
    const alice = testEnv.authenticatedContext('alice');
    const ref = doc(alice.firestore(), 'users/alice/noteIndex/summary');
    await assertFails(setDoc(ref, indexData(0, 'delete', 'n1')));
    await assertFails(setDoc(ref, indexData(199, 'delete', 'n1')));
    await assertFails(setDoc(ref, indexData(201, 'create', 'ghost')));
  });

  test('計數文件不能刪除，也不能夾帶其他欄位', async () => {
    await seedNote('alice', 'n1', 1);
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(deleteDoc(doc(alice.firestore(), 'users/alice/noteIndex/summary')));
    await assertFails(createNoteBatch(alice, 'alice', 'n2', 2, {}, { extra: 'x' }));
  });

  test('別人讀不到我的計數，也改不了', async () => {
    await seedNote('alice', 'n1', 1);
    const bob = testEnv.authenticatedContext('bob');
    await assertFails(getDoc(doc(bob.firestore(), 'users/alice/noteIndex/summary')));
    await assertFails(setDoc(doc(bob.firestore(), 'users/alice/noteIndex/summary'), indexData(0, 'delete', 'n1')));
  });

  test('不在 summary 的其他計數文件一律拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'users/alice/noteIndex/other'), indexData(1, 'create', 'n1')));
  });
});

// ---- 前端的 cloudNotesRepo 對上真正的規則（模擬器）----
// 單元測試的假 repo 只能證明同步流程的邏輯；這裡直接用真的 repo 跑交易，證明
// 「交易寫入的內容」跟 firestore.rules 的計數規則真的對得起來。

describe('cloudNotesRepo 搭配 Firestore 規則', () => {
  const note = (id, overrides = {}) => ({ id, title: `標題${id}`, content: `<p>內容${id}</p>`, editedAt: 1760000000000, ...overrides });
  const countOf = async (db) => {
    const snap = await getDoc(doc(db, 'users/alice/noteIndex/summary'));
    return snap.exists() ? snap.data().count : null;
  };

  test('第一次新增、再新增、更新、刪除，計數都正確', async () => {
    const db = testEnv.authenticatedContext('alice').firestore();

    expect(await saveNote(db, 'alice', note('n1'))).toMatchObject({ created: true, rev: 1 });
    expect(await countOf(db)).toBe(1);
    expect(await saveNote(db, 'alice', note('n2'))).toMatchObject({ created: true, rev: 1 });
    expect(await countOf(db)).toBe(2);

    expect(await saveNote(db, 'alice', note('n1', { title: '改過', editedAt: 1760000009999 }))).toMatchObject({ created: false, rev: 2 });
    expect(await countOf(db)).toBe(2);
    expect((await readNoteFromServer(db, 'alice', 'n1')).title).toBe('改過');

    expect(await deleteNote(db, 'alice', 'n1')).toEqual({ deleted: true });
    expect(await countOf(db)).toBe(1);
    expect(await readNoteFromServer(db, 'alice', 'n1')).toBeNull();
    expect(await deleteNote(db, 'alice', 'n1')).toEqual({ deleted: false });
    expect(await countOf(db)).toBe(1);

    expect(await deleteNote(db, 'alice', 'n2')).toEqual({ deleted: true });
    expect(await countOf(db)).toBe(0);
    // 刪光之後可以再新增
    expect(await saveNote(db, 'alice', note('n3'))).toMatchObject({ created: true, rev: 1 });
    expect(await countOf(db)).toBe(1);
  });

  test('已有 200 頁：repo 在送出前就擋下，丟 NoteLimitError', async () => {
    await seedNote('alice', 'n200', 200);
    const db = testEnv.authenticatedContext('alice').firestore();
    await expect(saveNote(db, 'alice', note('n201'))).rejects.toBeInstanceOf(NoteLimitError);
    expect(classifyError(new NoteLimitError())).toBe('limit');
    // 更新已存在的頁不受影響
    await expect(saveNote(db, 'alice', note('n200', { editedAt: 1760000009999 }))).resolves.toMatchObject({ created: false, rev: 1 });
  });

  test('規則會擋下 repo 送出的不合法寫入，錯誤被分類成 permission', async () => {
    const db = testEnv.authenticatedContext('alice').firestore();
    const tooLong = await saveNote(db, 'alice', note('n1', { title: '字'.repeat(101) })).catch((e) => e);
    expect(classifyError(tooLong)).toBe('permission');
    const future = await saveNote(db, 'alice', note('n1', { editedAt: Date.now() + 10 * 86400000 })).catch((e) => e);
    expect(classifyError(future)).toBe('permission');

    const bob = testEnv.authenticatedContext('bob').firestore();
    const crossUser = await saveNote(bob, 'alice', note('n1')).catch((e) => e);
    expect(classifyError(crossUser)).toBe('permission');
    expect(await countOf(testEnv.authenticatedContext('alice').firestore())).toBeNull();
  });

  test('舊版本不能覆蓋新版本：repo 看到雲端較新就不寫入並回傳雲端版本；直接繞過 repo 的舊寫入被規則擋下', async () => {
    const db = testEnv.authenticatedContext('alice').firestore();
    await saveNote(db, 'alice', note('n1', { title: '新', editedAt: 1760000200000 }));

    const result = await saveNote(db, 'alice', note('n1', { title: '舊', editedAt: 1760000100000 }));
    expect(result).toMatchObject({ created: false, stale: true, cloud: { title: '新', editedAt: 1760000200000 } });
    expect((await readNoteFromServer(db, 'alice', 'n1')).title).toBe('新');

    // 不經過 repo 的檢查，直接更新成較舊的 editedAt：規則拒絕
    await assertFails(updateDoc(doc(db, 'users/alice/notes/n1'), {
      title: '舊', content: '<p>舊</p>', updatedAt: serverTimestamp(), editedAt: 1760000100000,
    }));
    // 同一個 editedAt 或更晚都可以
    await assertSucceeds(updateDoc(doc(db, 'users/alice/notes/n1'), {
      title: '同時間', content: '<p>x</p>', updatedAt: serverTimestamp(), editedAt: 1760000200000,
    }));
  });

  test('subscribeNotes 收得到自己的筆記，別人的收不到', async () => {
    const alice = testEnv.authenticatedContext('alice').firestore();
    await saveNote(alice, 'alice', note('n1'));
    const seen = await new Promise((resolve, reject) => {
      const stop = subscribeNotes(alice, 'alice', (snapshot) => {
        if (snapshot.fromCache) return;
        stop();
        resolve(snapshot.notes);
      }, reject);
    });
    expect(seen).toEqual([expect.objectContaining({ id: 'n1', title: '標題n1', editedAt: 1760000000000 })]);

    const bob = testEnv.authenticatedContext('bob').firestore();
    const denied = await new Promise((resolve) => {
      const stop = subscribeNotes(bob, 'alice', () => {}, (err) => { stop(); resolve(err); });
    });
    expect(classifyError(denied)).toBe('permission');
  });
});

describe('users/{uid}/studyPlans/current 規則（追蹤中的讀書計畫）', () => {
  const path = 'users/alice/studyPlans/current';
  const task = (id = 't1') => ({
    id, summary: '練習詞彙', description: '前往初級測驗', start: '2026-10-23T10:00:00+08:00',
    end: '2026-10-23T10:30:00+08:00', done: false,
  });
  const plan = (overrides = {}) => ({
    title: '泰雅語一週讀書計畫', tasks: [task()], createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...overrides,
  });
  const seed = () => testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), { title: '舊計畫', tasks: [task()], createdAt: new Date(0), updatedAt: new Date(0) });
  });

  test('本人可以建立、讀取自己的計畫', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), path), plan()));
    await assertSucceeds(getDoc(doc(alice.firestore(), path)));
  });

  test('別人、staff、未登入都不能讀寫', async () => {
    await seed();
    for (const ctx of [
      testEnv.authenticatedContext('bob'), testEnv.authenticatedContext('bob', { role: 'admin' }), testEnv.unauthenticatedContext(),
    ]) {
      await assertFails(getDoc(doc(ctx.firestore(), path)));
      await assertFails(setDoc(doc(ctx.firestore(), path), plan()));
    }
  });

  test('只有 current 這一份文件可用，別的編號一律拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'users/alice/studyPlans/other'), plan()));
  });

  test('外層形狀不對會被擋：多餘欄位、缺欄位、標題空白或過長、任務 0 筆或超過 14 筆、不是列表', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const bad = [
      plan({ extra: 1 }),
      plan({ title: '' }),
      plan({ title: '字'.repeat(101) }),
      plan({ title: 123 }),
      plan({ tasks: [] }),
      plan({ tasks: Array.from({ length: 15 }, (_, i) => task(`t${i}`)) }),
      plan({ tasks: 'x' }),
      plan({ updatedAt: new Date(0) }),
    ];
    for (const data of bad) await assertFails(setDoc(doc(alice.firestore(), path), data));
    const { createdAt: _createdAt, ...missing } = plan();
    await assertFails(setDoc(doc(alice.firestore(), path), missing));
  });

  test('任務內部的形狀不對會被擋：欄位太多、缺欄位、型別錯、過長、done 不是布林、不是物件', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const { description: _description, ...noDescription } = task();
    const bad = [
      { ...task(), a: 1, b: 2 },        // 欄位超過 7 個
      noDescription,
      { ...task(), id: 'x'.repeat(65) },
      { ...task(), summary: '字'.repeat(101) },
      { ...task(), summary: 123 },
      { ...task(), description: '字'.repeat(301) },
      { ...task(), start: 20261023 },
      { ...task(), end: 'x'.repeat(41) },
      { ...task(), done: 'true' },
      { ...task(), done: 1 },
      'x',
      null,
    ];
    for (const one of bad) {
      // 壞任務放在最後一個位置，也要抓得到（逐一位置檢查沒有漏掉）
      await assertFails(setDoc(doc(alice.firestore(), path), plan({ tasks: [task('ok'), one] })));
    }
    await assertFails(setDoc(doc(alice.firestore(), path), plan({
      tasks: [...Array.from({ length: 13 }, (_, i) => task(`t${i}`)), { ...task('t13'), done: 'no' }],
    })));
  });

  test('calendarEventId 可以是字串、null 或不存在', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), path), plan({
      tasks: [{ ...task('a'), calendarEventId: 'evt-1' }, { ...task('b'), calendarEventId: null }, task('c')],
    })));
  });

  test('14 筆任務剛好可以（最壞情況：每筆都帶 calendarEventId，不能超過規則的運算式上限）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), path), plan({
      tasks: Array.from({ length: 14 }, (_, i) => ({ ...task(`t${i}`), calendarEventId: `evt-${i}` })),
    })));
  });

  test('勾選完成（更新 tasks 與 updatedAt）可以，但 createdAt 不能改', async () => {
    await seed();
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(updateDoc(doc(alice.firestore(), path), {
      tasks: [{ ...task(), done: true }], updatedAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(doc(alice.firestore(), path), { createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  });

  test('更新時 updatedAt 必須是伺服器時間', async () => {
    await seed();
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(updateDoc(doc(alice.firestore(), path), { tasks: [task()], updatedAt: new Date(0) }));
  });

  test('本人可以刪除（結束追蹤），別人不行', async () => {
    await seed();
    await assertFails(deleteDoc(doc(testEnv.authenticatedContext('bob').firestore(), path)));
    await assertSucceeds(deleteDoc(doc(testEnv.authenticatedContext('alice').firestore(), path)));
  });
});

describe('users/{uid}/weeklyDigest/current 規則（每週學習摘要）', () => {
  const path = 'users/alice/weeklyDigest/current';
  const seed = () => testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), {
      weekId: '2026-W43', summary: '這週練習得很穩。', reviewWords: [{ word: 'qutux', wrong: 2 }], dismissedAt: null,
    });
  });

  test('本人可以讀，別人、staff、未登入不行', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('alice').firestore(), path)));
    for (const ctx of [
      testEnv.authenticatedContext('bob'), testEnv.authenticatedContext('bob', { role: 'admin' }), testEnv.unauthenticatedContext(),
    ]) {
      await assertFails(getDoc(doc(ctx.firestore(), path)));
    }
  });

  test('本人可以關閉（dismissedAt 設成現在）也可以清回 null', async () => {
    await seed();
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), path);
    await assertSucceeds(updateDoc(ref, { dismissedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(ref, { dismissedAt: null }));
  });

  test('本人不能改摘要內容、複習詞，也不能把 dismissedAt 設成別的時間', async () => {
    await seed();
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), path);
    await assertFails(updateDoc(ref, { summary: '我自己寫的' }));
    await assertFails(updateDoc(ref, { reviewWords: [] }));
    await assertFails(updateDoc(ref, { dismissedAt: new Date(0) }));
    await assertFails(updateDoc(ref, { dismissedAt: serverTimestamp(), summary: 'x' }));
  });

  test('本人不能建立或刪除（只有後端排程能建立）', async () => {
    const ref = doc(testEnv.authenticatedContext('alice').firestore(), path);
    await assertFails(setDoc(ref, { weekId: 'x', summary: 'y', dismissedAt: null }));
    await seed();
    await assertFails(deleteDoc(ref));
  });

  test('只有 current 這一份文件可以讀', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/alice/weeklyDigest/other'), { summary: 'x' });
    });
    await assertFails(getDoc(doc(testEnv.authenticatedContext('alice').firestore(), 'users/alice/weeklyDigest/other')));
  });
});

describe('situations 規則：answeredAt 必須是伺服器時間（每週摘要靠它判斷本週有沒有作答）', () => {
  const base = (over = {}) => ({ userId: 'alice', quizId: 'q1', answers: [], results: [], ...over });

  test('本人用 serverTimestamp 建立可以', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'situations/s1'), base({ answeredAt: serverTimestamp() })));
  });

  test('未來時間、過去時間、缺 answeredAt、型別不對都不行', async () => {
    const alice = testEnv.authenticatedContext('alice');
    for (const [i, value] of [new Date('2099-01-01'), new Date(0), 'now', null].entries()) {
      await assertFails(setDoc(doc(alice.firestore(), `situations/bad${i}`), base({ answeredAt: value })));
    }
    await assertFails(setDoc(doc(alice.firestore(), 'situations/noat'), base()));
  });

  test('替別人建立仍然不行', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'situations/x'), base({ userId: 'bob', answeredAt: serverTimestamp() })));
  });
});

describe('situations 規則：欄位白名單與大小（稽核 RUL-5）', () => {
  const base = (over = {}) => ({
    userId: 'alice', quizId: 'q1', answeredAt: serverTimestamp(),
    stars: [], answers: ['a'], correctAnswers: ['a'], results: [{ isCorrect: true }], ...over,
  });

  test('uploadDb.jsx 實際寫入的欄位組合可以建立（correctAnswers 為 null 也可以）', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertSucceeds(setDoc(doc(alice.firestore(), 'situations/s1'), base()));
    await assertSucceeds(setDoc(doc(alice.firestore(), 'situations/s2'), base({ correctAnswers: null })));
  });

  test('夾帶白名單以外的欄位會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(setDoc(doc(alice.firestore(), 'situations/s1'), base({ junk: 'x'.repeat(5000) })));
  });

  test('陣列欄位超過 200 筆或型別不是陣列會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    await assertFails(
      setDoc(doc(alice.firestore(), 'situations/s1'), base({ answers: Array.from({ length: 201 }, () => 'a') }))
    );
    await assertFails(setDoc(doc(alice.firestore(), 'situations/s2'), base({ results: 'x'.repeat(5000) })));
    await assertFails(setDoc(doc(alice.firestore(), 'situations/s3'), base({ correctAnswers: 'x' })));
  });
});

describe('calendar 規則：欄位白名單與大小（稽核 RUL-5）', () => {
  test('本人寫入 events 陣列可以（建立與更新），也可以刪除', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const ref = doc(alice.firestore(), 'calendar/alice');
    await assertSucceeds(setDoc(ref, { events: [{ id: 'e1', title: '複習' }] }));
    await assertSucceeds(setDoc(ref, { events: [] }));
    const { deleteDoc } = await import('firebase/firestore');
    await assertSucceeds(deleteDoc(ref));
  });

  test('夾帶 events 以外的欄位、events 不是陣列、超過 500 筆都會被拒絕', async () => {
    const alice = testEnv.authenticatedContext('alice');
    const ref = doc(alice.firestore(), 'calendar/alice');
    await assertFails(setDoc(ref, { events: [], junk: 'x' }));
    await assertFails(setDoc(ref, { events: 'x'.repeat(5000) }));
    await assertFails(setDoc(ref, { events: Array.from({ length: 501 }, (_, i) => ({ id: String(i) })) }));
  });

  test('別人不能讀寫', async () => {
    const bob = testEnv.authenticatedContext('bob');
    await assertFails(setDoc(doc(bob.firestore(), 'calendar/alice'), { events: [] }));
  });
});

// 稽核 BE5-14：以下是原本完全沒有涵蓋的規則行為（讀取權限與預設拒絕），先把「現在的行為」鎖住，
// 之後有人改規則時不會悄悄放寬。
describe('situations 讀取：只有本人', () => {
  test('本人可讀自己的答題紀錄，別人與未登入都不能讀', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'situations/s1'), { userId: 'alice', quizId: 'q1' });
    });
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('alice').firestore(), 'situations/s1')));
    await assertFails(getDoc(doc(testEnv.authenticatedContext('bob').firestore(), 'situations/s1')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'situations/s1')));
  });
});

describe('userSituation 規則：只由後端寫入，globalAverages 所有登入者可讀', () => {
  test('登入者可讀 globalAverages；只能讀自己的統計，不能讀別人的', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'userSituation/globalAverages'), { avg: 0.5 });
      await setDoc(doc(ctx.firestore(), 'userSituation/u1'), { userId: 'alice', total: 3 });
    });
    const bob = testEnv.authenticatedContext('bob').firestore();
    await assertSucceeds(getDoc(doc(bob, 'userSituation/globalAverages')));
    await assertFails(getDoc(doc(bob, 'userSituation/u1')));
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('alice').firestore(), 'userSituation/u1')));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'userSituation/globalAverages')));
  });

  test('任何前端身分都不能寫入', async () => {
    const alice = testEnv.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'userSituation/u1'), { userId: 'alice', total: 999 }));
    await assertFails(setDoc(doc(alice, 'userSituation/globalAverages'), { avg: 1 }));
  });
});

describe('sharedNotes／pronunciations 讀取與預設拒絕', () => {
  // F12（稽核 BE5-08／FE6-21）：單筆 get 維持公開（分享連結），列表 list 需登入且每次最多 50 筆。
  test('未登入可用 ID 讀單筆未下架的分享筆記（公開分享連結），但不能列表查詢', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), createdAt: new Date() });
    });
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'sharedNotes/n1')));
    const { collection, getDocs, query, where, limit } = await import('firebase/firestore');
    await assertFails(getDocs(query(collection(anon, 'sharedNotes'), where('deleted', '==', false), limit(9))));
    await assertFails(getDocs(query(collection(anon, 'sharedNotes'), where('deleted', '==', false))));
  });

  test('登入者列表查詢：帶 deleted==false 且 limit<=50 可以；沒帶 limit、超過 50 都會被拒絕', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'sharedNotes/n1'), { ...validSharedNote('alice'), createdAt: new Date() });
    });
    const bob = testEnv.authenticatedContext('bob').firestore();
    const { collection, getDocs, getCountFromServer, query, where, limit, orderBy } = await import('firebase/firestore');
    const notes = collection(bob, 'sharedNotes');
    await assertSucceeds(getDocs(query(notes, where('deleted', '==', false), orderBy('createdAt', 'desc'), limit(9))));
    await assertSucceeds(getDocs(query(notes, where('deleted', '==', false), limit(50))));
    await assertFails(getDocs(query(notes, where('deleted', '==', false), limit(51))));
    await assertFails(getDocs(query(notes, where('deleted', '==', false))));
    // 沒有 where deleted==false 的查詢：規則用 get('deleted', false) 判斷，模擬器對「缺欄位的預設值」
    // 無法靜態證明查詢會違規，實際上依結果放行；前端一律帶 where，所以不在這裡斷言（與 F12 之前的行為相同）。
    // 總筆數查詢（count）也走 list 規則：帶 limit 才行（noteService.fetchSharedNotesCount）
    await assertSucceeds(getCountFromServer(query(notes, where('deleted', '==', false), limit(50))));
  });

  test('未登入不能讀發音錄音，登入者可以', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'pronunciations/tayal/recordings/r1'), { uid: 'alice', word: 'huzil', score: 80 });
    });
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'pronunciations/tayal/recordings/r1')));
    await assertSucceeds(getDoc(doc(testEnv.authenticatedContext('bob').firestore(), 'pronunciations/tayal/recordings/r1')));
  });

  test('未知集合一律拒絕讀寫（預設拒絕）', async () => {
    const alice = testEnv.authenticatedContext('alice').firestore();
    await assertFails(setDoc(doc(alice, 'somethingNew/x1'), { a: 1 }));
    await assertFails(getDoc(doc(alice, 'somethingNew/x1')));
  });
});

// 稽核 BE5-13：validShareUsername 只比對本人 users 文件的 name，users 規則又允許本人把 name 改成任意字串，
// 所以「先改名再分享」可以冒用別人的名稱。規則層沒有名稱唯一性可以檢查，這裡把這個已知限制鎖成測試，
// 以免有人誤以為規則已經擋住。
describe('分享筆記名稱：已知限制（可先把自己的 users.name 改成別人的名字再分享）', () => {
  test('本人把 users.name 改成別人的名字後，可以用那個名字分享（刻意接受，見 firestore.rules 註解）', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/mallory'), { name: '真正的管理員', role: 'user' });
    });
    const mallory = testEnv.authenticatedContext('mallory');
    await assertSucceeds(
      setDoc(doc(mallory.firestore(), 'sharedNotes/n1'), { ...validSharedNote('mallory'), username: '真正的管理員' })
    );
  });
});

// 稽核 FE5-15：規則裡寫死的族群清單要和 backend/config/tribes.json 啟用的族群一致，
// 新增族群時漏改規則，分享與檢舉錄音會被拒絕。
describe('規則內的族群清單與 tribes.json 一致', () => {
  const enabled = JSON.parse(readFileSync('backend/config/tribes.json', 'utf8'))
    .tribes.filter((t) => t.enabled).map((t) => t.slug).sort();
  const listsIn = (file) => [...readFileSync(file, 'utf8').matchAll(/in \[((?:'[a-z]+',?\s*)+)\]/g)]
    .map((m) => [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]))
    .filter((list) => list.includes('tayal'));

  test.each(['firestore.rules', 'storage.rules'])('%s 的族群清單 = 啟用中的族群', (file) => {
    const lists = listsIn(file);
    expect(lists.length).toBeGreaterThan(0);
    lists.forEach((list) => expect([...list].sort()).toEqual(enabled));
  });
});
