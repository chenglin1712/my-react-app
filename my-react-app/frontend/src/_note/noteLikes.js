/**
 * 分享筆記按讚的純函式（F12，不碰 Firestore，元件與資料層共用）。
 * 按讚者清單已從公開的筆記文件搬到 sharedNotes/{id}/likes/{uid} 子集合，筆記文件只留讚數 likes；
 * 尚未遷移的舊文件可能還帶著 likedBy 陣列，這裡負責相容。
 */

/** 筆記的讚數：以 likes 為準；缺值的舊文件退回舊 likedBy 的長度。 */
export function getNoteLikeCount(note) {
  if (typeof note?.likes === "number" && Number.isFinite(note.likes)) return Math.max(0, note.likes);
  return Array.isArray(note?.likedBy) ? note.likedBy.length : 0;
}

/** 舊的 likedBy 欄位裡有沒有這個 uid（尚未遷移的舊文件才會有這個欄位）。 */
export function legacyLikedBy(note, uid) {
  return Boolean(uid) && Array.isArray(note?.likedBy) && note.likedBy.includes(uid);
}

/** 這個 uid 是否按過這則筆記：子集合查到的結果，或尚未遷移的舊 likedBy。 */
export function isNoteLikedBy(note, uid, likedFromSubcollection) {
  return likedFromSubcollection === true || legacyLikedBy(note, uid);
}
