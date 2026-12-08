import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SentenceFill from './sentenceFill';
import { createAuthorizedAudio } from '../../utils/authAudio';
import { ANNOUNCE_EVENT } from '../../utils/announce';

vi.mock('../../utils/authAudio', () => ({ createAuthorizedAudio: vi.fn() }));
vi.mock('lottie-web', () => ({ default: { loadAnimation: () => ({ addEventListener: vi.fn(), destroy: vi.fn() }) } }));
vi.mock('../../utils/correctSound', () => ({ playCorrectSound: vi.fn() }));

const QUESTION = {
  tayal: { sentence: 'balay ___ qwas', audio: 'sentence-audio' },
  options: [{ word: '好' }, { word: '壞' }],
  answer: '好',
};

describe('SentenceFill', () => {
  beforeEach(() => {
    createAuthorizedAudio.mockReset();
  });

  test('點選項目會回報給父層，再點一次同一個選項會取消選擇', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<SentenceFill question={QUESTION} selected={null} checked={false} onSelect={onSelect} onConfirm={vi.fn()} />);

    await user.click(screen.getByText('好'));
    expect(onSelect).toHaveBeenLastCalledWith('好');
  });

  test('確認答對時顯示正確、答錯時顯示錯誤，並回報完整的作答結果物件', async () => {
    const onSelect = vi.fn();
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(<SentenceFill question={QUESTION} selected="好" checked={false} onSelect={onSelect} onConfirm={onConfirm} />);

    await user.click(screen.getByRole('button', { name: '確認' }));

    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      result: true,
      userAnswer: '好',
      correctAnswer: '好',
    }));
    expect(onConfirm).toHaveBeenCalled();
  });

  test('句子旁邊的播放按鈕是真正的 button，鍵盤/滑鼠都能觸發播放語音', async () => {
    const audio = { pause: vi.fn(), play: vi.fn().mockResolvedValue(undefined), revokeObjectUrl: vi.fn() };
    createAuthorizedAudio.mockResolvedValueOnce(audio);
    const user = userEvent.setup();
    render(<SentenceFill question={QUESTION} selected={null} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '播放句子語音' }));
    expect(createAuthorizedAudio).toHaveBeenCalledTimes(1);
  });

  test('FE4-03：選項用 aria-pressed 揭露哪一個已選取', () => {
    render(<SentenceFill question={QUESTION} selected="好" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('button', { name: '好', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '壞', pressed: false })).toBeInTheDocument();
  });

  test('FE4-03：確認後父層的 selected 換成作答結果物件，仍標出使用者選的選項與對錯文字', () => {
    const result = { result: false, userAnswer: '壞', correctAnswer: '好' };
    render(<SentenceFill question={QUESTION} selected={result} checked onSelect={vi.fn()} onConfirm={vi.fn()} />);
    const wrong = screen.getByRole('button', { name: '壞（你的答案，錯誤）', pressed: true });
    expect(wrong).toHaveClass('wrong');
    expect(screen.getByRole('button', { name: '好（正確答案）', pressed: false })).toHaveClass('correct');
  });

  test('FE4-04：按確認後念出對錯與正確答案', async () => {
    const handler = vi.fn();
    window.addEventListener(ANNOUNCE_EVENT, handler);
    const user = userEvent.setup();
    render(<SentenceFill question={QUESTION} selected="壞" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '確認' }));
    expect(handler.mock.calls.map((c) => c[0].detail.message)).toContain('錯誤。正確答案：好');
    window.removeEventListener(ANNOUNCE_EVENT, handler);
  });

  describe('詞形干擾項的說明', () => {
    const WITH_NOTES = {
      ...QUESTION,
      options: [{ word: 'mafilo' }, { word: 'pafilo' }, { word: 'kafilo' }],
      answer: 'mafilo',
      distractorNotes: {
        pafilo: '詞根「filo」換成別的詞綴「pa-」（正確是「ma-」）',
        kafilo: '詞根「filo」換成別的詞綴「ka-」（正確是「ma-」）',
        notAnOption: '這個詞不在選項裡',
      },
    };

    test('作答後列出每個錯誤選項是怎麼造出來的，並聲明它們只是候選、不保證不存在', () => {
      render(<SentenceFill question={WITH_NOTES} selected="pafilo" checked onSelect={vi.fn()} onConfirm={vi.fn()} />);
      expect(screen.getByText('錯誤選項是怎麼造出來的')).toBeInTheDocument();
      expect(screen.getByText(/換成別的詞綴「pa-」/)).toBeInTheDocument();
      expect(screen.getByText(/換成別的詞綴「ka-」/)).toBeInTheDocument();
      expect(screen.getByText(/不代表它在族語裡一定不存在/)).toBeInTheDocument();
    });

    test('作答之前不顯示（說明會洩漏哪些是錯的）', () => {
      render(<SentenceFill question={WITH_NOTES} selected={null} checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} />);
      expect(screen.queryByText('錯誤選項是怎麼造出來的')).not.toBeInTheDocument();
      expect(screen.queryByText(/換成別的詞綴/)).not.toBeInTheDocument();
    });

    test('不在選項裡的說明不顯示', () => {
      render(<SentenceFill question={WITH_NOTES} selected="mafilo" checked onSelect={vi.fn()} onConfirm={vi.fn()} />);
      expect(screen.queryByText(/這個詞不在選項裡/)).not.toBeInTheDocument();
    });

    test('沒有 distractorNotes（原本的隨機干擾項）就什麼都不多顯示', () => {
      render(<SentenceFill question={QUESTION} selected="好" checked onSelect={vi.fn()} onConfirm={vi.fn()} />);
      expect(screen.getByText(/正確答案/)).toBeInTheDocument();
      expect(screen.queryByText('錯誤選項是怎麼造出來的')).not.toBeInTheDocument();
    });
  });

  describe('BE4-11：伺服器判分（題目不附正解）', () => {
    const HIDDEN = {
      tayal: { sentence: 'balay ___ qwas', audio: null },
      options: [{ word: '好' }, { word: '壞' }],
      serverGraded: true,
    };

    test('確認時交給 onGrade 判分，用回應帶回的正解顯示與回報', async () => {
      const onSelect = vi.fn();
      const onGrade = vi.fn().mockResolvedValue({ answer: '好', correct: false, audio: 'a1', notes: { 壞: '換詞綴' } });
      const user = userEvent.setup();
      const { rerender } = render(<SentenceFill question={HIDDEN} selected="壞" checked={false} onSelect={onSelect} onConfirm={vi.fn()} onGrade={onGrade} />);
      await user.click(screen.getByRole('button', { name: '確認' }));
      expect(onGrade).toHaveBeenCalledWith('壞');
      const reported = onSelect.mock.calls.at(-1)[0];
      expect(reported).toMatchObject({ result: false, userAnswer: '壞', correctAnswer: '好' });
      rerender(<SentenceFill question={HIDDEN} selected={reported} checked onSelect={onSelect} onConfirm={vi.fn()} onGrade={onGrade} />);
      expect(screen.getByText('正確答案：好')).toBeInTheDocument();
      expect(screen.getByText('錯誤選項是怎麼造出來的')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '播放句子語音' })).toBeInTheDocument();
    });

    test('判分失敗時不算作答，顯示錯誤並可再按確認', async () => {
      const onConfirm = vi.fn();
      const onGrade = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ answer: '好', correct: true });
      const user = userEvent.setup();
      render(<SentenceFill question={HIDDEN} selected="好" checked={false} onSelect={vi.fn()} onConfirm={onConfirm} onGrade={onGrade} />);
      await user.click(screen.getByRole('button', { name: '確認' }));
      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('判分失敗');
      await user.click(screen.getByRole('button', { name: '確認' }));
      expect(onConfirm).toHaveBeenCalled();
    });

    test('一般題目（有正解）不呼叫 onGrade', async () => {
      const onGrade = vi.fn();
      const user = userEvent.setup();
      render(<SentenceFill question={QUESTION} selected="好" checked={false} onSelect={vi.fn()} onConfirm={vi.fn()} onGrade={onGrade} />);
      await user.click(screen.getByRole('button', { name: '確認' }));
      expect(onGrade).not.toHaveBeenCalled();
    });
  });
});
