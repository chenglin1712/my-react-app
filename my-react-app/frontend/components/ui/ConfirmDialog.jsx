import { useId, useState } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { createRoot } from 'react-dom/client';

/**
 * 站內確認對話框（前台、後台共用；原在 _admin/components/confirmAction）。
 *
 * 原本各頁用瀏覽器內建的 window.confirm：樣式與整個後台不一致、只能放一行純文字
 * （沒辦法寫「刪除後會怎樣」「爬蟲來源不會被重新建立」這類說明）、也沒辦法要求輸入文字確認。
 *
 * 用法（跟 window.confirm 一樣，回傳 Promise<boolean>）：
 *   if (!(await confirmAction({ title: '刪除公告', message: <p>…</p>, confirmLabel: '刪除', requireText: '刪除' }))) return;
 *
 * requireText：要求使用者輸入這段文字才能按下確認（風險較高的刪除才用）。
 */
export function ConfirmActionModal({ title, message, confirmLabel = '確認', cancelLabel = '取消', danger = true, requireText = '', onResult, instant = false, leaving = false }) {
    const [typed, setTyped] = useState('');
    const titleId = useId();
    const inputId = `${titleId}-text`;
    const confirmed = !requireText || typed.trim() === requireText;

    return (
        // 稽核 D2-22：Bootstrap 自己的 fade 時長與曲線不是站上的 token，所以仍關掉（animation={false}），
        // 進出場改由 theme-v2.css 的 .yy-confirm／.yy-confirm-backdrop 播（200 到 240ms 進、160ms 退，減少動態時不播）
        <Modal
            show
            onHide={() => onResult(false)}
            centered
            animation={false}
            backdrop="static"
            aria-labelledby={titleId}
            aria-hidden={leaving || undefined} // 退場中的視窗對輔助科技與查詢視為已關閉（下一個視窗會等它卸載才掛上）
            className={motionClass('yy-confirm', instant, leaving)}
            backdropClassName={motionClass('yy-confirm-backdrop', instant, leaving)}
        >
            <Modal.Header closeButton>
                <Modal.Title id={titleId} as="h2" className="h5">{title}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                <div>{message}</div>
                {requireText && (
                    <Form.Group className="mt-3" controlId={inputId}>
                        <Form.Label>請輸入「{requireText}」以確認</Form.Label>
                        <Form.Control
                            value={typed}
                            autoComplete="off"
                            onChange={(event) => setTyped(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' && confirmed && !event.nativeEvent.isComposing) onResult(true);
                            }}
                        />
                    </Form.Group>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Button type="button" variant="outline-secondary" onClick={() => onResult(false)}>{cancelLabel}</Button>
                <Button type="button" variant={danger ? 'danger' : 'primary'} disabled={!confirmed} onClick={() => onResult(true)}>
                    {confirmLabel}
                </Button>
            </Modal.Footer>
        </Modal>
    );
}

const motionClass = (base, instant, leaving) => `${base}${instant ? ' is-instant' : ''}${leaving ? ' is-leaving' : ''}`;

export const CONFIRM_LEAVE_MS = 160; // 與 --dur-overlay-out 同步

// 稽核 D2-22：觸發這個對話框的按鈕若是鍵盤操作（焦點是 :focus-visible），對話框直接出現與消失，
// 和單詞詳情「鍵盤開啟不動」一致；滑鼠或觸控觸發才有進出場。
const openedByKeyboard = () => {
    try {
        const el = document.activeElement;
        return Boolean(el && el !== document.body && el.matches?.(':focus-visible'));
    } catch {
        return false;
    }
};

const prefersReducedMotion = () => {
    try {
        return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
        return false;
    }
};

// 同一時間只允許一個確認視窗：快速連點（例如交卷、刪除）或畫面上已經有一個視窗時再呼叫，
// 直接當作「取消」回傳 false，不會疊出第二個視窗，也不會讓同一個動作被確認兩次。
let dialogOpen = false;

// 稽核 D2-22 驗證修正：連續確認（上一個 resolve 後馬上開下一個）時，上一個視窗還在 160ms 退場；
// 兩個 Modal 並存，上一個卸載時 Bootstrap 才把焦點還原到觸發鈕，會把剛掛上的第二個視窗的焦點拉走。
// 所以新視窗照常立刻渲染，但等上一個「完全卸載」（焦點還原做完）之後，再把焦點交回新視窗（Promise 的 resolve 時機不變）。
let previousGone = null;

export function confirmAction(options) {
    if (dialogOpen) return Promise.resolve(false);
    dialogOpen = true;
    return new Promise((resolve) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const instant = openedByKeyboard();
        let settled = false;
        let markGone;
        const gone = new Promise((done) => { markGone = done; });
        const teardown = () => {
            // 先把 Modal 渲染成空（讓它自己做焦點還原與 body 的清理），下一個 tick 再卸載整個容器
            root.render(null);
            setTimeout(() => {
                root.unmount();
                container.remove();
                markGone();
            }, 0);
        };
        const onResult = (value) => {
            if (settled) return;
            settled = true;
            dialogOpen = false;
            previousGone = gone;
            resolve(value);
            if (instant || prefersReducedMotion()) {
                teardown();
                return;
            }
            // 退場：先換成 is-leaving 播 160ms 的縮小淡出（期間不能再點），播完才卸載
            root.render(<ConfirmActionModal {...options} instant={false} leaving onResult={() => {}} />);
            setTimeout(teardown, CONFIRM_LEAVE_MS);
        };
        root.render(<ConfirmActionModal {...options} instant={instant} onResult={onResult} />);
        // 上一個視窗還在退場：等它卸載完，再把焦點拉回自己（Modal 本身的焦點容器，和第一個視窗一致）
        const waiting = previousGone;
        previousGone = null;
        waiting?.then(() => {
            const modal = container.querySelector('.modal');
            if (!settled && modal && !modal.contains(document.activeElement)) modal.focus({ preventScroll: true });
        });
    });
}
