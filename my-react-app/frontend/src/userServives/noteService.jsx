import { db } from "../../../firebase";
import {
  addDoc, collection, deleteDoc, doc, getCountFromServer, getDoc, getDocs,
  limit, orderBy, query, runTransaction, serverTimestamp, startAfter, where,
} from "firebase/firestore";
import { legacyLikedBy } from "../_note/noteLikes";

export { getNoteLikeCount, isNoteLikedBy } from "../_note/noteLikes";

/**
 * sharedNotes 集合的資料存取層。原本 _note/index.jsx（新增分享筆記）與
 * _note/noteshare.jsx（分頁查詢、按讚、刪除）各自內嵌原始 Firestore 讀寫，
 * 這裡集中成單一資料來源，跟 userServive.jsx／uploadDb.jsx 同樣的模式。
 */
const SHARED_NOTES_COLLECTION = "sharedNotes";
// 按讚子集合（F12）：sharedNotes/{noteId}/likes/{uid}，文件 ID 就是按讚者 uid，只有本人讀得到。
const LIKES_SUBCOLLECTION = "likes";

// firestore.rules 的 sharedNotes list 規則：每次查詢最多 50 筆（F12）。
// 分頁查詢與總筆數查詢都要帶 limit，且不能超過這個值，否則整個查詢會被拒絕。
export const SHARED_NOTES_QUERY_LIMIT = 50;

function likeDocRef(noteId, uid) {
  return doc(db, SHARED_NOTES_COLLECTION, noteId, LIKES_SUBCOLLECTION, uid);
}

// 分頁 tab 對應的 Firestore orderBy 欄位（sharedNotes 建立時一律會寫入
// createdAt/likes，見 shareNote()，故 orderBy 不會漏掉正常建立的筆記）
const SORT_FIELD = { latest: "createdAt", hot: "likes", my: "createdAt" };

function buildFilterConstraints(filter, myUid) {
  const constraints = [where("deleted", "==", false)];
  if (filter === "my") constraints.push(where("uid", "==", myUid));
  constraints.push(orderBy(SORT_FIELD[filter], "desc"));
  return constraints;
}

/** 新增一則分享筆記。 */
export async function shareNote({ pages, preview, image, uid, username, avatarUrl }) {
  return addDoc(collection(db, SHARED_NOTES_COLLECTION), {
    pages,
    preview,
    image: image || "",
    createdAt: serverTimestamp(),
    likes: 0,
    uid,
    username,
    avatarUrl,
    deleted: false,
  });
}

/**
 * 依 filter tab 做游標分頁查詢。afterDoc 傳前一頁最後一筆的 QueryDocumentSnapshot
 * 即為下一頁；不傳則從第一頁開始。多查 1 筆用來判斷 hasMore，回傳時已切回
 * pageSize 筆。
 */
export async function fetchSharedNotesPage({ filter, myUid, afterDoc, pageSize }) {
  const constraints = [
    ...buildFilterConstraints(filter, myUid),
    ...(afterDoc ? [startAfter(afterDoc)] : []),
    limit(Math.min(pageSize + 1, SHARED_NOTES_QUERY_LIMIT)),
  ];
  const snap = await getDocs(query(collection(db, SHARED_NOTES_COLLECTION), ...constraints));
  const rows = [];
  snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
  const hasMore = rows.length > pageSize;
  const notes = rows.slice(0, pageSize);
  const lastDoc = snap.docs[Math.min(pageSize, snap.docs.length) - 1] || null;
  return { notes, hasMore, lastDoc };
}

/**
 * 依 filter tab 算目前符合條件的總筆數，僅供分頁頁碼顯示參考。
 * count() 也走 list 規則，必須帶 limit（F12），所以最多只數到 SHARED_NOTES_QUERY_LIMIT 筆；
 * 數到上限代表實際筆數可能更多，回傳 null，畫面就只顯示「第 N 頁」、不顯示總頁數。
 */
export async function fetchSharedNotesCount({ filter, myUid }) {
  const constraints = [where("deleted", "==", false)];
  if (filter === "my") constraints.push(where("uid", "==", myUid));
  constraints.push(limit(SHARED_NOTES_QUERY_LIMIT));
  const countSnap = await getCountFromServer(query(collection(db, SHARED_NOTES_COLLECTION), ...constraints));
  const count = countSnap.data().count;
  return count >= SHARED_NOTES_QUERY_LIMIT ? null : count;
}

/** 依 id 直接讀單筆分享筆記的完整內容（不依賴該筆是否已在目前分頁快取中）。 */
export async function fetchSharedNoteById(id) {
  const snap = await getDoc(doc(db, SHARED_NOTES_COLLECTION, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/**
 * 查自己對這幾則筆記按過讚沒有（F12：改查自己的 likes/{uid} 子集合文件，規則只允許讀本人那一筆）。
 * 回傳 { [noteId]: boolean }。單筆讀取失敗就當成沒按過，不影響其他筆。
 * 尚未遷移的舊文件仍以 likedBy 為準（見 isNoteLikedBy）。
 */
export async function fetchMyNoteLikes(noteIds, uid) {
  if (!uid || !Array.isArray(noteIds) || noteIds.length === 0) return {};
  const entries = await Promise.all(noteIds.map(async (noteId) => {
    try {
      const snap = await getDoc(likeDocRef(noteId, uid));
      return [noteId, snap.exists()];
    } catch (e) {
      console.error("Fetch my like error:", e);
      return [noteId, false];
    }
  }));
  return Object.fromEntries(entries);
}

/** 舊資料遷移完成前，likedBy 裡已有自己卻沒有子集合文件時，規則不允許取消，丟這個錯誤碼。 */
export const LEGACY_LIKE_PENDING = "note-like/legacy-pending";

/**
 * 切換按讚狀態（F12）。在 transaction 內讀伺服器上最新的筆記與自己的 likes/{uid} 文件再決定
 * 新增/移除，並在同一個 transaction 裡寫子集合文件與 likes ±1——規則用 existsAfter／getAfter
 * 核對兩者必須同一批變動。不是呼叫端自己拿舊的 note 物件算好再覆寫，不同分頁/裝置同時按讚
 * 才不會互相蓋掉。回傳 { likes, liked }，呼叫端用這個回傳值同步畫面，不要自己再算一次。
 */
export async function toggleNoteLike(noteId, uid) {
  const noteRef = doc(db, SHARED_NOTES_COLLECTION, noteId);
  const likeRef = likeDocRef(noteId, uid);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(noteRef);
    if (!snap.exists()) {
      throw new Error("這則筆記已經不存在了");
    }
    const likeSnap = await tx.get(likeRef);
    const data = snap.data();
    const currentLikes = typeof data.likes === "number" ? data.likes : 0;
    if (likeSnap.exists()) {
      const newLikes = Math.max(0, currentLikes - 1);
      tx.delete(likeRef);
      tx.update(noteRef, { likes: newLikes });
      return { likes: newLikes, liked: false };
    }
    if (legacyLikedBy(data, uid)) {
      // 舊 likedBy 裡已經有自己（尚未遷移）：規則不允許再 +1，也還沒有子集合文件可以刪
      throw Object.assign(new Error("按讚資料更新中，請稍後再試"), { code: LEGACY_LIKE_PENDING });
    }
    const newLikes = currentLikes + 1;
    tx.set(likeRef, { createdAt: serverTimestamp() });
    tx.update(noteRef, { likes: newLikes });
    return { likes: newLikes, liked: true };
  });
}

/**
 * 作者刪除自己分享的筆記：真的刪除文件（稽核 FE6-02）。
 * 原本寫的是 updateDoc({ deleted: true })，但規則的作者分支只允許改 pages／preview／image，
 * 只有審核角色能改 deleted，所以一般作者的刪除一定被 permission-denied。
 * 規則（作者可刪除「未下架」的筆記）與規則測試本來就支援 deleteDoc；deleted=true 只代表 staff 下架。
 */
export async function deleteSharedNote(noteId) {
  return deleteDoc(doc(db, SHARED_NOTES_COLLECTION, noteId));
}
