import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WordTranslation from './wordTranslation';
import { createAuthorizedAudio } from '../../utils/authAudio';
import { ANNOUNCE_EVENT } from '../../utils/announce';

/** wordTranslation.jsx 現在透過共用的 useAuthorizedAudioPlayback 播放語音
 * （原本是 5 個 _quiz_questions 元件各自複製的一份，換音檔／確認作答時停止
 * 播放只呼叫 pause()，沒有 revoke，每切換一次語音就洩漏一個 blob URL）。 */
vi.mock('../../utils/authAudio', () => ({ createAuthorizedAudio: vi.fn() }));
vi.mock('lottie-web', () => ({ default: { loadAnimation: () => ({ addEventListener: vi.fn(), destroy: vi.fn() }) } }));
vi.mock('../../utils/correctSound', () => ({ playCorrectSound: vi.fn() }));

function fakeAudio() {
  return { pause: vi.fn(), play: vi.fn().mockResolvedValue(undefined), revokeObjectUrl: vi.fn() };
}

const QUESTION = {
  tayal: { word: 'balay', audio: 'audio-1' },
  options: ['好', '壞'],
  answer: '好',
};

describe('WordTranslation 音檔播放', () => {
  beforeEach(() => {
    createAuthorizedAudio.mockReset();
  });

  test('點確認、停止播放中的題目音檔時會 revoke blob URL', async () => {
    const audio = fakeAudio();
    createAuthorizedAudio.mockResolvedValueOnce(audio);
    const user = userEvent.setup();

    render(<WordTranslation question={QUESTION} selected="好" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '播放語音' }));
    expect(createAuthorizedAudio).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '確認' }));

    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(audio.revokeObjectUrl).toHaveBeenCalledTimes(1);
  });
});

describe('WordTranslation 無障礙狀態（FE4-03、FE4-04）', () => {
  test('選項用 aria-pressed 揭露已選取', () => {
    render(<WordTranslation question={QUESTION} selected="壞" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('button', { name: '壞', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '好', pressed: false })).toBeInTheDocument();
  });

  test('確認後選項帶對錯文字，使用者選的選項仍是 pressed', () => {
    render(<WordTranslation question={QUESTION} selected={{ result: true, userAnswer: '好' }} checked onSelect={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('button', { name: '好（你的答案，正確）', pressed: true })).toHaveClass('correct');
    expect(screen.getByRole('button', { name: '壞', pressed: false })).not.toHaveClass('wrong');
  });

  test('按確認後念出對錯與正確答案', async () => {
    const handler = vi.fn();
    window.addEventListener(ANNOUNCE_EVENT, handler);
    const user = userEvent.setup();
    render(<WordTranslation question={QUESTION} selected="好" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '確認' }));
    expect(handler.mock.calls.map((c) => c[0].detail.message)).toContain('正確。正確答案：好');
    window.removeEventListener(ANNOUNCE_EVENT, handler);
  });
});

describe('WordTranslation 答對回饋（E-6，P2-54）', () => {
  test('答對只在「正確」標題做輕量 pop，不再出現全螢幕成功動畫', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WordTranslation question={QUESTION} selected="好" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '確認' }));
    rerender(<WordTranslation question={QUESTION} selected="好" checked onSelect={vi.fn()} onConfirm={vi.fn()} />);

    expect(screen.getByText(/正確$/, { selector: 'h4' })).toHaveClass('yy-correct-pop');
    expect(document.querySelector('.yy-success-overlay')).toBeNull();
    expect(screen.queryByText('答案正確！')).not.toBeInTheDocument();
  });
});
