import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SentenceSpeak from './sentenceSpeak';
import { apiPost } from '../../utils/apiClient';
import { ANNOUNCE_EVENT } from '../../utils/announce';

/** sentenceSpeak.jsx 內嵌了一份獨立的錄音狀態機（沒有共用
 * _game/pronunciation/useAudioRecorder.js）。這裡涵蓋：停止錄音會真正釋放
 * 麥克風、錄音的 blob URL 會在重新錄音/unmount 時釋放、要求麥克風權限被拒
 * 時會顯示錯誤而不是丟出未處理的 rejection。 */
vi.mock('lottie-web', () => ({ default: { loadAnimation: () => ({ addEventListener: vi.fn(), destroy: vi.fn() }) } }));
vi.mock('../../utils/authAudio', () => ({ createAuthorizedAudio: vi.fn() }));
vi.mock('../../utils/apiClient', () => ({ apiPost: vi.fn() }));
vi.mock('../../utils/correctSound', () => ({ playCorrectSound: vi.fn() }));

class FakeMediaRecorder {
  constructor(stream) {
    this.stream = stream;
    this.ondataavailable = null;
    this.onstop = null;
  }
  start() {}
  stop() {
    this.onstop?.();
  }
}

const QUESTION = { tayal: { sentence: 'balay', audio: 'audio-1' }, answer: 'balay' };

describe('SentenceSpeak 錄音', () => {
  let fakeTracks;
  let revokeObjectURL;

  beforeEach(() => {
    fakeTracks = [{ stop: vi.fn() }];
    window.navigator.mediaDevices = {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => fakeTracks }),
    };
    window.MediaRecorder = FakeMediaRecorder;
    window.URL.createObjectURL = vi.fn(() => 'blob:fake-url');
    revokeObjectURL = vi.fn();
    window.URL.revokeObjectURL = revokeObjectURL;
  });

  test('停止錄音會釋放麥克風的每個 track', async () => {
    const user = userEvent.setup();
    render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));
    expect(await screen.findByLabelText('停止錄音')).toBeInTheDocument();

    await user.click(screen.getByLabelText('停止錄音'));

    expect(fakeTracks[0].stop).toHaveBeenCalledTimes(1);
  });

  test('重新錄音時會 revoke 上一段錄音的 blob URL', async () => {
    const user = userEvent.setup();
    render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));
    await user.click(await screen.findByLabelText('停止錄音'));
    expect(await screen.findByText('重新錄音')).toBeInTheDocument();

    await user.click(screen.getByText('重新錄音'));

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');
  });

  test('unmount 時會釋放麥克風並 revoke 錄音的 blob URL', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));
    await user.click(await screen.findByLabelText('停止錄音'));

    unmount();

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');
  });

  test('要求麥克風權限被拒絕時顯示錯誤訊息，而不是丟出未處理的 rejection', async () => {
    window.navigator.mediaDevices.getUserMedia = vi.fn().mockRejectedValue(new Error('Permission denied'));
    const user = userEvent.setup();
    render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));

    expect(await screen.findByRole('alert')).toHaveTextContent('無法使用麥克風');
  });

  // 稽核 FE4-04：評分完成後要念出對錯，與其餘四種題型一致
  test.each([
    [true, 92, '正確。分數：92'],
    [false, 31, '錯誤。分數：31'],
  ])('評分完成（passed=%s）公告「%s」', async (passed, score, expected) => {
    apiPost.mockResolvedValueOnce({ success: true, passed, score });
    const handler = vi.fn();
    window.addEventListener(ANNOUNCE_EVENT, handler);
    const user = userEvent.setup();
    render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));
    await user.click(await screen.findByLabelText('停止錄音'));
    await user.click(screen.getByRole('button', { name: '確認' }));

    await waitFor(() => expect(handler.mock.calls.map((c) => c[0].detail.message)).toContain(expected));
    window.removeEventListener(ANNOUNCE_EVENT, handler);
  });

  test('評分失敗（success=false）不公告對錯', async () => {
    apiPost.mockResolvedValueOnce({ success: false, error: 'x' });
    const handler = vi.fn();
    window.addEventListener(ANNOUNCE_EVENT, handler);
    const user = userEvent.setup();
    render(<SentenceSpeak question={QUESTION} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByLabelText('開始錄音'));
    await user.click(await screen.findByLabelText('停止錄音'));
    await user.click(screen.getByRole('button', { name: '確認' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('比對失敗');
    const messages = handler.mock.calls.map((c) => c[0].detail.message);
    expect(messages.some((m) => m.startsWith('正確') || m.startsWith('錯誤'))).toBe(false);
    window.removeEventListener(ANNOUNCE_EVENT, handler);
  });
});
