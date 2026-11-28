import { useEffect, useId, useRef, useState } from "react";

// 稽核 FE2-01：公告內文原本在前台任何地方都看不到。列表端點為了首頁體積不帶內文（FE2-09），
// 這裡第一次展開時才打單則端點取內文，之後收合再展開不重抓。
// 內文是後台的純文字欄位：一律當文字交給 React（自動跳脫），不用 dangerouslySetInnerHTML；
// 換行以 CSS white-space: pre-line 保留。
const AnnouncementBody = ({ id, title }) => {
    const [open, setOpen] = useState(false);
    // idle | loading | done | error
    const [status, setStatus] = useState("idle");
    const [body, setBody] = useState("");
    const regionId = useId();
    // 元件卸載（換分類、離開頁面）後回來的請求不能再寫 state
    const aliveRef = useRef(true);
    // 稽核 WP-11 驗證：StrictMode 開發環境會「掛載→卸載→再掛載」，再掛載時要把旗標設回 true，
    // 否則之後所有請求結果都被丟棄、內文永遠停在「載入中…」（做法同 _auth/loginForm.jsx）
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);

    const load = () => {
        setStatus("loading");
        fetch(`/adminapi/public/announcements/${encodeURIComponent(id)}/`)
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (!aliveRef.current) return;
                setBody(typeof data.body === "string" ? data.body.trim() : "");
                setStatus("done");
            })
            .catch((err) => {
                if (!aliveRef.current) return;
                console.error("載入公告內文失敗：", err);
                setStatus("error");
            });
    };

    const toggle = () => {
        const next = !open;
        setOpen(next);
        // 失敗後收合再展開也會重試（另有「再試一次」按鈕）
        if (next && (status === "idle" || status === "error")) load();
    };

    return (
        <div className="ann-body">
            <button
                type="button"
                className="ann-body__toggle"
                aria-expanded={open}
                aria-controls={regionId}
                onClick={toggle}
            >
                {open ? "收合內文" : "展開內文"}
                <span className="visually-hidden">：{title}</span>
            </button>
            <div id={regionId} className="ann-body__content" hidden={!open}>
                {status === "loading" && <p className="ann-body__state" role="status">內文載入中…</p>}
                {status === "error" && (
                    <div className="ann-body__state" role="alert">
                        <p>內文載入失敗。</p>
                        <button type="button" className="ann-body__toggle" onClick={load}>再試一次</button>
                    </div>
                )}
                {status === "done" && (body
                    ? <p className="ann-body__text">{body}</p>
                    : <p className="ann-body__state">這則公告沒有內文。</p>)}
            </div>
        </div>
    );
};

export default AnnouncementBody;
