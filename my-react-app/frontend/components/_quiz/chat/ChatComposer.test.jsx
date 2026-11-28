import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChatComposer, { CHAT_MESSAGE_MAX, chatCountLevel } from './ChatComposer';

// 稽核 FE4-08：輸入框要有字數上限（對應後端 max_length=1000），接近上限才出現剩餘字數
const Harness = ({ initial = '', ...props }) => {
  const [value, setValue] = useState(initial);
  return <ChatComposer value={value} onChange={(e) => setValue(e.target.value)} onSubmit={() => {}} label="輸入訊息" {...props} />;
};

describe('ChatComposer 字數上限', () => {
  test('上限預設 1000 字，與後端一致', () => {
    render(<Harness />);
    expect(CHAT_MESSAGE_MAX).toBe(1000);
    expect(screen.getByLabelText('輸入訊息')).toHaveAttribute('maxlength', '1000');
  });

  // 可見計數（aria-hidden，逐字更新）與常駐的 role=status 門檻公告是兩個元素
  const visibleHint = (container) => container.querySelector('.chat-composer-hint');

  test('離上限還遠時不顯示剩餘字數', () => {
    const { container } = render(<Harness initial={'a'.repeat(500)} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(visibleHint(container)).toBeEmptyDOMElement();
  });

  test('剩 100 字以內才出現剩餘字數；可見計數對報讀器隱藏，公告在 aria-live 區域', () => {
    const { container } = render(<Harness initial={'a'.repeat(950)} />);
    expect(visibleHint(container)).toHaveTextContent('還能輸入 50 字');
    expect(visibleHint(container)).toHaveAttribute('aria-hidden', 'true');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('剩下 50 字以內');
    expect(status).toHaveAttribute('aria-live', 'polite');
  });

  test('滿 1000 字時說已達上限', () => {
    const { container } = render(<Harness initial={'a'.repeat(1000)} />);
    expect(visibleHint(container)).toHaveTextContent('已達 1000 字上限');
    expect(screen.getByRole('status')).toHaveTextContent('已達 1000 字上限');
  });

  test('chatCountLevel 只在 100、50、10、0 四段換值', () => {
    expect([500, 101].map(chatCountLevel)).toEqual([null, null]);
    expect([100, 51].map(chatCountLevel)).toEqual([100, 100]);
    expect([50, 11].map(chatCountLevel)).toEqual([50, 50]);
    expect([10, 1].map(chatCountLevel)).toEqual([10, 10]);
    expect([0, -3].map(chatCountLevel)).toEqual([0, 0]);
  });

  // 稽核 FE4-08：逐字輸入時，aria-live 區只在跨門檻才換內容
  test('逐字輸入：可見計數每字更新，但 role=status 的文字只在跨過門檻時改變', () => {
    const { container } = render(<Harness initial={'a'.repeat(898)} />);
    const input = screen.getByLabelText('輸入訊息');
    const status = screen.getByRole('status');
    const seen = [];
    for (let len = 899; len <= 1000; len += 1) {
      fireEvent.change(input, { target: { value: 'a'.repeat(len) } });
      if (len >= 900) expect(visibleHint(container)).toHaveTextContent(len === 1000 ? '已達 1000 字上限' : `還能輸入 ${1000 - len} 字`);
      if (seen[seen.length - 1] !== status.textContent) seen.push(status.textContent);
    }
    // 899 字（剩 101）空白；其後只會出現 100、50、10、0 四次公告
    expect(seen).toEqual(['', '剩下 100 字以內', '剩下 50 字以內', '剩下 10 字以內', '已達 1000 字上限。']);
  });

  test('同一門檻內再打字，公告區的文字節點不被重寫', () => {
    render(<Harness initial={'a'.repeat(940)} />);
    const input = screen.getByLabelText('輸入訊息');
    const status = screen.getByRole('status');
    const records = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    fireEvent.change(input, { target: { value: 'a'.repeat(941) } });
    fireEvent.change(input, { target: { value: 'a'.repeat(942) } });
    expect(records.length).toBe(0);
    observer.disconnect();
  });

  test('超長貼上會被截斷並明說', () => {
    const { container } = render(<Harness initial={'a'.repeat(990)} />);
    const input = screen.getByLabelText('輸入訊息');
    input.setSelectionRange(990, 990);
    fireEvent.paste(input, { clipboardData: { getData: () => 'b'.repeat(50) } });
    // jsdom 不會自己截斷貼上，這裡模擬瀏覽器依 maxlength 截斷後的結果
    fireEvent.change(input, { target: { value: 'a'.repeat(990) + 'b'.repeat(10) } });
    expect(screen.getByRole('status')).toHaveTextContent('貼上的內容太長，已截到 1000 字');
    expect(visibleHint(container)).toHaveTextContent('貼上的內容太長，已截到 1000 字');
  });

  test('沒超過的貼上不顯示截斷訊息', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByLabelText('輸入訊息'));
    await user.paste('短短一句');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('自訂 maxLength 會套用', () => {
    render(<Harness maxLength={20} initial={'a'.repeat(5)} />);
    expect(screen.getByLabelText('輸入訊息')).toHaveAttribute('maxlength', '20');
    // 剩 15 字：落在 50 這一段（11～50）
    expect(screen.getByRole('status')).toHaveTextContent('剩下 50 字以內');
  });
});
