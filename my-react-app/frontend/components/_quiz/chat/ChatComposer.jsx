import { useState } from "react";
import "../../../static/css/_quiz/chatComposer.css";

// 兩個助手共用的輸入列（路線圖 #36）：文字輸入框加上輸入法安全的 Enter 送出。
// 版面由呼叫端決定：className 是外層容器、inputClassName 是輸入框，leading（例如拍照鈕）放在輸入框前面，
// children（送出／停止鈕）放在後面。等待回覆時不 disabled 輸入框，只標 aria-busy，焦點才不會掉回 body（審查項 P1-6）。

// 稽核 FE4-08：後端 message／text 都是 CharField(max_length=1000)（backend/AIModel/serializers.py），
// 超過會回 400。前端先擋在輸入端，學生不必等送出失敗才知道。
export const CHAT_MESSAGE_MAX = 1000;
// 剩餘字數只在接近上限時才出現，平常不佔版面也不吵螢幕閱讀器
export const CHAT_COUNT_THRESHOLD = 100;

// 稽核 FE4-08：報讀器只在剩餘字數跨過這幾個門檻時公告（由大到小）
export const CHAT_ANNOUNCE_THRESHOLDS = [100, 50, 10, 0];
// 回傳目前落在哪一段門檻（remaining <= 門檻的最小者）；離上限還遠時回傳 null
export const chatCountLevel = (remaining) => {
    let level = null;
    CHAT_ANNOUNCE_THRESHOLDS.forEach((t) => { if (remaining <= t) level = t; });
    return level;
};

// 組字中（注音、拼音）的 Enter 是選字，不是送出；keyCode 229 是部分瀏覽器（Safari）組字結束後那一下 Enter 的標記。
const isSubmitKey = (event) => event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229;

export default function ChatComposer({
    value, onChange, onSubmit, placeholder, label, busy = false,
    className, inputClassName, inputRef, describedBy, leading = null, children,
    maxLength = CHAT_MESSAGE_MAX,
}) {
    const [pasteTruncated, setPasteTruncated] = useState(false);
    const length = value?.length ?? 0;
    const remaining = maxLength - length;

    // 瀏覽器會無聲截斷超長貼上，所以在 paste 時自己算一次，截斷了就明說
    const handlePaste = (event) => {
        const text = event.clipboardData?.getData?.("text") ?? "";
        const target = event.target;
        const selected = (target?.selectionEnd ?? 0) - (target?.selectionStart ?? 0);
        setPasteTruncated(length - selected + text.length > maxLength);
    };

    const handleChange = (event) => {
        if (pasteTruncated && event.target.value.length < maxLength) setPasteTruncated(false);
        onChange?.(event);
    };

    let hint = "";
    if (pasteTruncated && remaining <= 0) hint = `貼上的內容太長，已截到 ${maxLength} 字。`;
    else if (remaining <= CHAT_COUNT_THRESHOLD) hint = remaining <= 0 ? `已達 ${maxLength} 字上限。` : `還能輸入 ${remaining} 字`;

    // 稽核 FE4-08（驗證後修正）：可見的計數每打一個字就更新，但給報讀器的 aria-live 只在跨過門檻
    // （100、50、10、0）時才換內容，不然剩 100 字以內每按一鍵就念一次。
    const level = chatCountLevel(remaining);
    let announcement = "";
    if (pasteTruncated && remaining <= 0) announcement = hint;
    else if (level === 0) announcement = `已達 ${maxLength} 字上限。`;
    else if (level != null) announcement = `剩下 ${level} 字以內`;

    return (
        <div className={[className, "chat-composer-host"].filter(Boolean).join(" ")}>
            {leading}
            <input
                ref={inputRef}
                type="text"
                value={value}
                onChange={handleChange}
                onPaste={handlePaste}
                onKeyDown={(event) => { if (isSubmitKey(event)) onSubmit(); }}
                placeholder={placeholder}
                className={inputClassName}
                aria-label={label}
                aria-describedby={describedBy}
                aria-busy={busy}
                maxLength={maxLength}
            />
            {/* 可見計數：逐字更新，對報讀器隱藏（避免每個字都被念出） */}
            <span className="chat-composer-hint" aria-hidden="true" data-limit={remaining <= 0 || undefined}>
                {hint}
            </span>
            {/* 常駐的公告區：容器永遠存在，aria-live 才會在內容出現時被念出；只在跨過門檻時換內容；polite 不打斷使用者輸入 */}
            <span className="visually-hidden" role="status" aria-live="polite">
                {announcement}
            </span>
            {children}
        </div>
    );
}
