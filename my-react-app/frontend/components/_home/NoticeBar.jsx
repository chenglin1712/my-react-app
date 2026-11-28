import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import { announce } from "@utils/announce";
import { classifyLink } from "./safeLinks";
import "../../static/css/_home/notice.css";

const STORAGE_KEY = "yy-notice-dismissed";

// 通知內容的簽章：換了文字或連結就是新通知，之前關掉的人會再看到一次
// 用 JSON 串接而不是分隔字元，文字或連結裡含任何符號都不會讓兩則不同的通知產生相同簽章
const signatureOf = (notice) => JSON.stringify([notice.text, notice.link_url || ""]);

const readDismissed = () => {
    try { return window.localStorage.getItem(STORAGE_KEY); } catch { return null; }
};
const writeDismissed = (value) => {
    try { window.localStorage.setItem(STORAGE_KEY, value); } catch { /* 無痕模式等讀寫不了就只在這次瀏覽有效 */ }
};

// 關閉後焦點要去的地方（稽核 FE2-11）：關閉鈕隨通知條一起卸載，不移焦點的話鍵盤焦點會掉回 body，
// 鍵盤與報讀器使用者得從頁首重新找位置。改成移到同一個主要內容區的頁面主標題（首頁是報頭的「原語」），
// 與換頁時 RouteEffects 的焦點處理同一個目標；沒有標題就退回主要內容區本身。
const focusTargetIn = (scope) => {
    const main = scope?.closest?.("main") ?? document.getElementById("main-content");
    return main?.querySelector("h1") ?? main ?? null;
};

/**
 * 首頁頂部通知條：後台（首頁顯示設定）啟用、有文字、在有效期間內才有資料。
 * 訪客可以關閉，關閉狀態記在這台裝置（localStorage），同一則通知不再出現；內容一換就再出現。
 * 連結：站內路徑用 <Link>，https 用一般 <a>（另開分頁、noopener），其他（javascript:、//、/\ 等）一律當純文字，
 * 後端驗證之外的第二道防線（判斷規則見 safeLinks.js，稽核 FE2-10）。文字一律以純文字渲染。
 */
const NoticeBar = ({ notice }) => {
    const [closedNow, setClosedNow] = useState(false);
    const asideRef = useRef(null);
    // 關閉當下記住焦點目標：通知條卸載後就找不到它所在的主要內容區了
    const focusTargetRef = useRef(null);

    useEffect(() => {
        if (!closedNow) return;
        const target = focusTargetRef.current;
        focusTargetRef.current = null;
        if (target && target.isConnected) {
            // 標題本來不能聚焦：加 tabIndex=-1 讓程式可以把焦點放上去，但不會多出一個 Tab 停留點
            if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
            target.focus({ preventScroll: true });
        }
        // 焦點移到標題時報讀器只會念標題，另外公告一次讓使用者知道關閉成功
        announce("已關閉通知");
    }, [closedNow]);

    if (!notice || !notice.text || closedNow) return null;
    const signature = signatureOf(notice);
    if (readDismissed() === signature) return null;

    const link = classifyLink(notice.link_url || "");
    const close = () => {
        focusTargetRef.current = focusTargetIn(asideRef.current);
        writeDismissed(signature);
        setClosedNow(true);
    };

    let body = <span className="home-notice__text">{notice.text}</span>;
    if (link && !link.external) body = <Link className="home-notice__text home-notice__link" to={link.href}>{notice.text}</Link>;
    else if (link) body = <a className="home-notice__text home-notice__link" href={link.href} target="_blank" rel="noopener noreferrer">{notice.text}<span className="visually-hidden">（另開新視窗）</span></a>;

    return (
        <aside ref={asideRef} className="home-notice" aria-label="網站通知">
            {body}
            <button type="button" className="home-notice__close" aria-label="關閉通知" onClick={close}>
                <X size={18} aria-hidden="true" />
            </button>
        </aside>
    );
};

export default NoticeBar;
