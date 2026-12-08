import { sanitizeNoteHtml } from "@utils/sanitizeNoteHtml";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "@hooks/useFocusTrap";
import { useOnlineStatus } from "@hooks/useOnlineStatus";
import OfflineNotice from "@components/ui/OfflineNotice";
import { isBlankNote } from "../sync/noteSyncCore";
import { readableNoteInk } from "../noteInkContrast";
import { getNoteLikeCount } from "../noteLikes";

const REPORT_REASONS = [
  { value: "inappropriate", label: "不當內容" },
  { value: "wrong_content", label: "內容錯誤" },
  { value: "spam", label: "垃圾內容" },
  { value: "other", label: "其他" },
];

/** 分享筆記的詳情彈窗（點卡片或從分享連結進入都會開這個）。
 *
 * 檢舉按鈕刻意不像 canLike／canDelete 那樣依登入狀態隱藏——未登入訪客
 * （例如透過 /share/:id 公開連結進來的人）也看得到，點選後由 onReport
 * 自行判斷登入狀態並導去 /login（跟 noteshare.jsx 的 toggleLike 同一種
 * 「先讓看得到，點了才擋」的處理方式），而不是像按讚那樣直接不給看到入口。
 */
export default function NoteModal({ note, canLike, iLike, canDelete, onToggleLike, onDelete, onClose, onReport }) {
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportReason, setReportReason] = useState("inappropriate");
  const [reportText, setReportText] = useState("");
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const online = useOnlineStatus();

  // 切到另一則筆記時（同一個 Modal 實例被重新指派 note），先前那則的檢舉表單
  // 狀態不該留著跨到這一則筆記上。
  useEffect(() => {
    setShowReportForm(false);
    setReportReason("inappropriate");
    setReportText("");
  }, [note.id]);

  const submitReport = async () => {
    if (reportReason === "other" && !reportText.trim()) return;
    setReportSubmitting(true);
    try {
      await onReport(note, reportReason, reportReason === "other" ? reportText.trim() : "");
      // 只有 onReport 沒有丟例外（代表真的送出成功）才關閉/清空表單。
      setShowReportForm(false);
      setReportReason("inappropriate");
      setReportText("");
    } catch {
      // 失敗時 onReport 自己已經顯示過錯誤訊息（toast），這裡什麼都不做，
      // 只是不要清空/關閉表單，讓使用者看得到表單還在、可以重試。
    } finally {
      setReportSubmitting(false);
    }
  };

  const pages = useMemo(() => (Array.isArray(note.pages) ? note.pages.filter(Boolean) : []), [note.pages]);
  // 消毒只依筆記內容算一次。檢舉說明每打一個字都會重新 render，若在 render 裡逐頁消毒，
  // 整份筆記（最大約 900 KB）每個按鍵都要再處理一遍。
  // 空白與否要看消毒之後實際會顯示的內容：被消毒器整段濾掉的標籤不能算有內容。
  // 分享筆記是別人寫的，圖片只收 Cloudinary 與內嵌圖，擋掉外部追蹤圖（稽核 FE-1）
  const safePages = useMemo(() => pages.map((pg) => {
    const safeHtml = sanitizeNoteHtml(typeof pg.content === "string" ? pg.content : "", { strictImages: true });
    // 稽核 D1-11：空白判斷用消毒後的內容；顯示用的另算（對比不足的舊文字色改主文字色，不改存檔）
    return { safeHtml: readableNoteInk(safeHtml), blank: isBlankNote({ title: "", content: safeHtml }) };
  }), [pages]);
  const modalTitleId = "note-modal-title";

  const handleMaskClick = () => {
    if (reportSubmitting) return; // 檢舉送出中先不讓背景點選關閉，避免中斷送出結果的回饋
    onClose();
  };

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && !reportSubmitting) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, reportSubmitting]);

  const modalRef = useRef(null);
  // 開啟時把焦點移進彈窗、Tab 只在彈窗內循環，關閉後焦點回到原本點開它的卡片。
  // 初始焦點必須由 hook 負責：先自己 focus() 再呼叫 hook，hook 記到的「開啟前焦點」就是彈窗本身（P2-69）
  useFocusTrap(modalRef);

  return (
    <div className="ns-modal-mask" onClick={handleMaskClick}>
      <div
        ref={modalRef}
        className="ns-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={modalTitleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={modalTitleId} className="ns-modal-title">{pages[0]?.title || "筆記內容"}</h2>
        <p className="ns-modal-sub">
          分享者：{note.username || "匿名者"} ❤️ {getNoteLikeCount(note)}
        </p>

        {/* 已下架的筆記只有管理人員讀得到（firestore.rules 的 read 規則）；沒有標示的話，管理人員會以為
            它仍然公開，也可能對它按讚（規則會擋，只得到泛用錯誤）（稽核 FE6-19）。 */}
        {note.deleted === true && (
          <p className="ns-modal-sub" role="status">
            此筆記已下架，只有管理人員看得到。
          </p>
        )}

        {/* 稽核 FE6-17：不再用 aria-label 蓋掉可見文字（語音控制唸可見的「收回讚」要對得到），
            狀態改由 aria-pressed 表達 */}
        {canLike && note.deleted !== true && (
          <div style={{ marginBottom: "0.75rem" }}>
            <button
              type="button"
              className={`ns-like-btn ${iLike ? "is-liked" : ""}`}
              onClick={(e) => onToggleLike(e, note, "modal")}
              aria-pressed={iLike}
            >
              {iLike ? "收回讚" : "按讚"}
            </button>
          </div>
        )}

        {/* 沒有任何頁面時，原本整個內容區是空的，分不出是空筆記還是載入失敗 */}
        {pages.length === 0 && (
          <p className="ns-modal-empty">這則筆記沒有可顯示的內容</p>
        )}

        {safePages.map(({ safeHtml, blank }, i) => (
          <div key={i} className="ns-modal-page">
            <div className="ns-page-label">第 {i + 1} 頁</div>
            {blank ? (
              <p className="ns-modal-empty">這一頁沒有內容</p>
            ) : (
              <div className="ns-modal-content" dangerouslySetInnerHTML={{ __html: safeHtml }} />
            )}
          </div>
        ))}

        <div className="ns-modal-actions">
          {canDelete && (
            <button type="button" className="ns-btn danger" onClick={onDelete}>
              刪除筆記
            </button>
          )}
          {note.deleted !== true && (
            <button type="button" className="ns-btn" onClick={() => setShowReportForm((v) => !v)}>
              檢舉
            </button>
          )}
          <button type="button" className="ns-btn" onClick={onClose}>
            關閉
          </button>
        </div>

        {showReportForm && (
          <div className="ns-report-form">
            <p className="ns-report-title">請選擇檢舉原因</p>
            {REPORT_REASONS.map((r) => (
              <label key={r.value} className="ns-report-option">
                <input
                  type="radio"
                  name="note-report-reason"
                  value={r.value}
                  checked={reportReason === r.value}
                  onChange={(e) => setReportReason(e.target.value)}
                />
                {r.label}
              </label>
            ))}
            {reportReason === "other" && (
              <textarea
                className="ns-report-text"
                placeholder="請簡短說明檢舉原因"
                value={reportText}
                onChange={(e) => setReportText(e.target.value)}
                maxLength={500}
                aria-label="補充說明"
              />
            )}
            <div className="ns-report-actions">
              <button
                type="button"
                className="ns-btn"
                disabled={reportSubmitting}
                onClick={() => setShowReportForm(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="ns-btn danger"
                disabled={reportSubmitting || !online || (reportReason === "other" && !reportText.trim())}
                aria-describedby={online ? undefined : "report-offline"}
                onClick={submitReport}
              >
                {reportSubmitting ? "送出中…" : "送出檢舉"}
              </button>
            </div>
            <OfflineNotice online={online} id="report-offline" action="送出檢舉" />
          </div>
        )}
      </div>
    </div>
  );
}
