import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { CONFIRM_LEAVE_MS, confirmAction } from './ConfirmDialog';

const open = (options) => {
    let promise;
    act(() => { promise = confirmAction(options); });
    return promise;
};

describe('confirmAction（站內確認視窗）', () => {
    // 每個測試結束都等退場完成：新視窗會等上一個卸載才掛上，殘留的舊視窗會被下一個測試誤抓
    afterEach(async () => { await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); });

    test('按確認回傳 true，並把視窗收掉', async () => {
        const result = open({ title: '刪除公告', message: '確定要刪除嗎？', confirmLabel: '刪除公告' });
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText('確定要刪除嗎？')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: '刪除公告' }));
        await expect(result).resolves.toBe(true);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    test('按取消回傳 false', async () => {
        const result = open({ title: '刪除', message: '確定？' });
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
        await expect(result).resolves.toBe(false);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    test('按右上角關閉也算取消', async () => {
        const result = open({ title: '刪除', message: '確定？' });
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
        await expect(result).resolves.toBe(false);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); // 等退場完，下一個測試才不會抓到舊視窗
    });

    test('requireText：輸入符合的文字之前，確認按鈕是停用的', async () => {
        const result = open({ title: '刪除', message: '確定？', confirmLabel: '刪除', requireText: '刪除' });
        const dialog = await screen.findByRole('dialog');
        const confirm = within(dialog).getByRole('button', { name: '刪除' });
        expect(confirm).toBeDisabled();

        fireEvent.change(within(dialog).getByLabelText(/請輸入「刪除」以確認/), { target: { value: '刪' } });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText(/請輸入「刪除」以確認/), { target: { value: '刪除' } });
        expect(confirm).not.toBeDisabled();
        fireEvent.click(confirm);
        await expect(result).resolves.toBe(true);
    });

    test('已有一個確認視窗時再呼叫，直接回傳 false，不會疊出第二個視窗', async () => {
        const first = open({ title: '交卷', message: '確定？', confirmLabel: '送出' });
        await screen.findByRole('dialog');
        const second = open({ title: '交卷', message: '確定？', confirmLabel: '送出' });
        await expect(second).resolves.toBe(false);
        expect(screen.getAllByRole('dialog')).toHaveLength(1);

        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '送出' }));
        await expect(first).resolves.toBe(true);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        // 關掉之後可以再開
        const third = open({ title: '再開', message: '確定？' });
        await screen.findByRole('dialog');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
        await expect(third).resolves.toBe(false);
    });
});

// 稽核 D2-22：進出場與其他浮層一致；鍵盤觸發與減少動態瞬間出現、瞬間消失
describe('confirmAction 的進出場（稽核 D2-22）', () => {
    const originalMatchMedia = window.matchMedia;
    afterEach(() => {
        window.matchMedia = originalMatchMedia;
        vi.restoreAllMocks();
        document.querySelectorAll('[data-testid="trigger"]').forEach((el) => el.remove());
    });

    test('滑鼠觸發：有進場 class（不是 is-instant），按取消後先換成 is-leaving，160ms 後才移除', async () => {
        const result = open({ title: '刪除', message: '確定？' });
        const dialog = await screen.findByRole('dialog');
        const modal = dialog.closest('.modal');
        expect(modal).toHaveClass('yy-confirm');
        expect(modal).not.toHaveClass('is-instant');
        expect(document.querySelector('.modal-backdrop')).toHaveClass('yy-confirm-backdrop');
        fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
        await expect(result).resolves.toBe(false);
        await waitFor(() => expect(document.querySelector('.yy-confirm')).toHaveClass('is-leaving'));
        expect(document.querySelector('.yy-confirm-backdrop')).toHaveClass('is-leaving');
        expect(CONFIRM_LEAVE_MS).toBe(160);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    test('鍵盤觸發（觸發鈕是 :focus-visible）：加 is-instant，關閉時不經過 is-leaving', async () => {
        const trigger = document.createElement('button');
        trigger.dataset.testid = 'trigger';
        document.body.appendChild(trigger);
        trigger.focus();
        const realMatches = Element.prototype.matches;
        vi.spyOn(trigger, 'matches').mockImplementation(function (sel) { return sel === ':focus-visible' ? true : realMatches.call(this, sel); });
        const result = open({ title: '刪除', message: '確定？' });
        const dialog = await screen.findByRole('dialog');
        expect(dialog.closest('.modal')).toHaveClass('is-instant');
        expect(document.querySelector('.modal-backdrop')).toHaveClass('is-instant');
        fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
        await expect(result).resolves.toBe(false);
        expect(document.querySelector('.yy-confirm.is-leaving')).toBeNull();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    test('減少動態：關閉時不經過 is-leaving，直接移除', async () => {
        window.matchMedia = vi.fn().mockImplementation((q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));
        const result = open({ title: '刪除', message: '確定？' });
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
        await expect(result).resolves.toBe(false);
        expect(document.querySelector('.yy-confirm.is-leaving')).toBeNull();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
});

// 稽核 D2-22 驗證修正：連續確認時，第二個視窗不能被上一個視窗的退場拉走焦點
describe('連續兩次 confirmAction', () => {
    afterEach(() => { document.querySelectorAll('[data-testid="trigger"]').forEach((el) => el.remove()); });

    test('第二個視窗在第一個退場完卸載後，焦點仍在第二個視窗內，不被還原到觸發鈕', async () => {
        const trigger = document.createElement('button');
        trigger.dataset.testid = 'trigger';
        document.body.appendChild(trigger);
        trigger.focus();

        const first = open({ title: '第一步', message: '確定？', confirmLabel: '第一步確認' });
        const firstDialog = await screen.findByRole('dialog');
        fireEvent.click(within(firstDialog).getByRole('button', { name: '第一步確認' }));
        await expect(first).resolves.toBe(true);

        // 呼叫端在 await 之後馬上開第二個（useReviewableContentCrud 的做法）
        const second = open({ title: '第二步', message: '再確認？', confirmLabel: '第二步確認' });
        // jsdom 不會做 Bootstrap 的焦點還原：第一個視窗的容器一被移除，就模擬「把焦點還原到觸發鈕」
        let restored = false;
        const observer = new MutationObserver((records) => {
            if (!restored && records.some((record) => record.removedNodes.length > 0)) {
                restored = true;
                trigger.focus();
            }
        });
        observer.observe(document.body, { childList: true });
        const secondDialog = await screen.findByRole('dialog', { name: '第二步' });
        // 兩個視窗並存到第一個退場卸載為止
        await waitFor(() => expect(document.querySelectorAll('.yy-confirm')).toHaveLength(1));
        await waitFor(() => expect(secondDialog.contains(document.activeElement)).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_LEAVE_MS + 50));
        expect(secondDialog.contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(trigger);
        expect(restored).toBe(true);
        observer.disconnect();

        fireEvent.click(within(secondDialog).getByRole('button', { name: '第二步確認' }));
        await expect(second).resolves.toBe(true);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
});
