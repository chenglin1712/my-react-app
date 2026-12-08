"""把 sharedNotes 舊的 likedBy 陣列搬到 likes 子集合（稽核 BE5-08／FE6-21，F12）。

舊資料：sharedNotes/{noteId} 文件上有 likedBy（按讚者 uid 陣列，公開可讀）與 likes（讚數）。
新資料：sharedNotes/{noteId}/likes/{uid}（文件 ID 即按讚者 uid，只有本人讀得到），
筆記文件只留 likes（＝子集合筆數）。

預設是 dry-run，只列出會做什麼、不寫入任何東西。
  python scripts/migrate_shared_note_likes.py            # dry-run
  python scripts/migrate_shared_note_likes.py --apply    # 真的寫入

--apply 對每則筆記在「同一個批次」裡一次完成三件事：建立缺少的 likes/{uid} 子集合文件、
把 likes 設成子集合的實際筆數、移除 likedBy 欄位。不分兩階段，是因為「子集合已建、likedBy 還在」
的中間狀態會出問題：使用者取消讚只會刪掉子集合文件，likedBy 仍在，畫面會繼續顯示已按讚，
重跑腳本還會把讚補回去。
（按讚者超過單一批次上限時，前面幾批只建立子集合文件，likes 與移除 likedBy 一定在最後一批；
中途失敗時 likedBy 還在、重跑會接續完成，不會遺失資料。）

讚數不會重複計入：likes 不是在舊值上加，而是直接設成「子集合既有文件 ∪ likedBy 裡的合法 uid」
的不重複筆數（舊 likes 本來就已包含 likedBy 裡的人）。可重複執行（冪等）。

--remove-legacy-field 是舊版相容旗標，現在 --apply 本來就會移除 likedBy，加不加都一樣。

憑證：使用 Firebase Admin SDK，讀環境變數 FIREBASE_SERVICE_ACCOUNT_PATH（與 backend/config/firebase_init.py
相同），沒有設定時退回 Google 預設憑證（GOOGLE_APPLICATION_CREDENTIALS 等）。不要把金鑰寫進這支腳本。
需要套件 firebase-admin（backend/requirements 已包含）。
"""
import argparse
import os
import sys

COLLECTION = "sharedNotes"
LIKES_SUBCOLLECTION = "likes"
BATCH_LIMIT = 450  # Firestore 單一批次上限 500 筆寫入，留餘裕


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description=(
            "把 sharedNotes 的 likedBy 陣列搬到 sharedNotes/{id}/likes/{uid} 子集合（預設 dry-run）。"
            "--apply 時每則筆記在同一批次內建立子集合、校正 likes、移除 likedBy。"
        ),
    )
    parser.add_argument(
        "--apply", action="store_true",
        help="真的寫入 Firestore（每則筆記同一批次：建立子集合＋校正 likes＋移除 likedBy）；沒有這個旗標只做 dry-run",
    )
    parser.add_argument(
        "--remove-legacy-field", action="store_true",
        help="相容用旗標，已不需要：--apply 本來就會移除 likedBy（需搭配 --apply）",
    )
    parser.add_argument("--project", help="Firebase 專案 ID（不填則用憑證裡的專案）")
    parser.add_argument("--limit", type=int, default=None, help="最多處理幾則筆記（測試用）")
    args = parser.parse_args(argv)
    if args.remove_legacy_field and not args.apply:
        parser.error("--remove-legacy-field 必須搭配 --apply")
    if args.limit is not None and args.limit <= 0:
        parser.error("--limit 必須是正整數")
    return args


def init_firestore(project=None):
    try:
        import firebase_admin
        from firebase_admin import credentials, firestore
    except ImportError:
        raise SystemExit("找不到 firebase-admin，請先在後端虛擬環境安裝（pip install firebase-admin）")

    if not firebase_admin._apps:
        sa_path = os.getenv("FIREBASE_SERVICE_ACCOUNT_PATH")
        cred = credentials.Certificate(sa_path) if sa_path else credentials.ApplicationDefault()
        options = {"projectId": project} if project else None
        firebase_admin.initialize_app(cred, options)
    return firestore.client(), firestore


def valid_uids(liked_by, author_uid):
    """likedBy 裡合法的 uid：非空字串、去重、排除作者本人（舊規則本來就不允許作者替自己按讚）。"""
    if not isinstance(liked_by, list):
        return []
    seen = []
    for uid in liked_by:
        if isinstance(uid, str) and uid and "/" not in uid and uid != author_uid and uid not in seen:
            seen.append(uid)
    return seen


def plan_note(note_snap):
    """回傳 (要新建的 uid 清單, 新的 likes, 是否有 likedBy 欄位, 舊 likes)。

    新的 likes ＝ 子集合既有文件 ∪ likedBy 合法 uid 的不重複筆數，直接取代舊值（不是累加），
    所以舊 likes 已含的舊讚者不會被算兩次。
    """
    data = note_snap.to_dict() or {}
    has_legacy = "likedBy" in data
    existing = {d.id for d in note_snap.reference.collection(LIKES_SUBCOLLECTION).list_documents()}
    wanted = valid_uids(data.get("likedBy"), data.get("uid"))
    to_create = [uid for uid in wanted if uid not in existing]
    new_likes = len(existing) + len(to_create)
    return to_create, new_likes, has_legacy, data.get("likes")


def migrate(db, firestore_mod, apply=False, limit=None, out=sys.stdout):
    stats = {"notes": 0, "legacy": 0, "likes_created": 0, "likes_fixed": 0, "failed": 0, "legacy_removed": 0}
    query = db.collection(COLLECTION)
    if limit:
        query = query.limit(limit)

    for note_snap in query.stream():
        stats["notes"] += 1
        try:
            to_create, new_likes, has_legacy, old_likes = plan_note(note_snap)
        except Exception as exc:  # noqa: BLE001 — 單筆失敗記下來，不中斷整批
            stats["failed"] += 1
            print(f"[失敗] {note_snap.id}: 讀取失敗 {exc}", file=out)
            continue
        needs_fix = old_likes != new_likes
        if not has_legacy and not to_create and not needs_fix:
            continue
        print(
            f"{'[寫入]' if apply else '[dry-run]'} {note_snap.id}: 新建 {len(to_create)} 筆 like，"
            f"likes {old_likes} -> {new_likes}{'，移除 likedBy' if has_legacy else ''}",
            file=out,
        )
        if not apply:
            stats["legacy"] += 1 if has_legacy else 0
            stats["likes_created"] += len(to_create)
            stats["likes_fixed"] += 1 if needs_fix else 0
            continue
        try:
            # 每則筆記同一批次：子集合文件＋likes＋移除 likedBy。按讚者太多時前面幾批只建子集合，
            # likes 與移除 likedBy 一定放在最後一批，最後一批成功才代表這則筆記搬完。
            chunks = [to_create[i:i + BATCH_LIMIT] for i in range(0, len(to_create), BATCH_LIMIT)] or [[]]
            for index, chunk in enumerate(chunks):
                batch = db.batch()
                for uid in chunk:
                    like_ref = note_snap.reference.collection(LIKES_SUBCOLLECTION).document(uid)
                    batch.set(like_ref, {"createdAt": firestore_mod.SERVER_TIMESTAMP})
                if index == len(chunks) - 1:
                    final = {"likes": new_likes}
                    if has_legacy:
                        final["likedBy"] = firestore_mod.DELETE_FIELD
                    batch.update(note_snap.reference, final)
                batch.commit()
            stats["likes_created"] += len(to_create)
            stats["likes_fixed"] += 1 if needs_fix else 0
            stats["legacy"] += 1 if has_legacy else 0
            stats["legacy_removed"] += 1 if has_legacy else 0
        except Exception as exc:  # noqa: BLE001
            stats["failed"] += 1
            print(f"[失敗] {note_snap.id}: 寫入失敗 {exc}（likedBy 仍保留，重跑即可接續）", file=out)

    print(
        f"完成（{'已寫入' if apply else 'dry-run，未寫入'}）：掃描 {stats['notes']} 則，含 likedBy {stats['legacy']} 則，"
        f"新建 like {stats['likes_created']} 筆，校正 likes {stats['likes_fixed']} 則，失敗 {stats['failed']} 則，"
        f"移除 likedBy {stats['legacy_removed']} 則",
        file=out,
    )
    return stats


def main(argv=None):
    # Windows 主控台預設編碼不一定能輸出中文（--help 也會用到）
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    args = parse_args(argv)
    db, firestore_mod = init_firestore(args.project)
    stats = migrate(db, firestore_mod, apply=args.apply, limit=args.limit)
    return 1 if stats["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
