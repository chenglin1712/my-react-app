import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import RecommendedQuizQuestion from './quiz_recommon_question';
import { apiPost } from '../../utils/apiClient';
import { loadQuizModel, saveQuizModel } from './quizModelService';

const mockNavigate = vi.fn();
const mockConfirm = vi.hoisted(() => vi.fn());
vi.mock('@components/ui/ConfirmDialog', () => ({ confirmAction: mockConfirm }));
let mockLocationState = null;
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ state: mockLocationState }),
}));
let mockAuth = { userData: { uid: 'user-1' }, loading: false };
vi.mock('../../src/userServives/authContext', () => ({
  useAuth: () => mockAuth,
}));
vi.mock('../../utils/apiClient', () => ({
  apiPost: vi.fn(),
}));
vi.mock('./quizModelService', () => ({
  loadQuizModel: vi.fn(),
  saveQuizModel: vi.fn(),
}));
vi.mock('./quizResultAnalysis', () => ({
  getWordNameForQuestion: () => 'word',
  buildResultAnalysis: () => ({ analysis: 'analysis', suggestion: 'suggestion' }),
}));

// 五個真正的題型元件牽涉太多細節，換成一個簡化版：按下按鈕就回報固定的
// 作答結果並直接 onConfirm，讓測試能推進到下一題／結束測驗。
// fillRenders 記錄這個題型元件被渲染幾次（FE4-17：計時器不該讓題型元件每秒重渲染）。
const fillRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../_quiz_questions/sentenceFill', () => ({
  default: ({ question, onSelect, onConfirm, onGrade }) => {
    fillRenders.count += 1;
    return (
      <button
        type="button"
        onClick={async () => {
          // 稽核 BE4-11：伺服器判分的題目，按確認時交給父層的 onGrade 判分
          if (question?.serverGraded) {
            const graded = await onGrade('a');
            onSelect({ result: graded.correct, question: 'q', answer: 'a', userAnswer: 'a', correctAnswer: graded.answer });
            onConfirm();
            return;
          }
          onSelect({ result: true, question: 'q', answer: 'a', userAnswer: 'a', correctAnswer: 'a' });
          onConfirm();
        }}
      >
        作答
      </button>
    );
  },
}));
vi.mock('../_quiz_questions/sentenceSpeak', () => ({ default: () => null }));
vi.mock('../_quiz_questions/sentenceOrder', () => ({ default: () => null }));
vi.mock('../_quiz_questions/wordMatch', () => ({ default: () => null }));
// 單字翻譯：用來驗證「不是句子填空的題型不會送出診斷用的欄位」
vi.mock('../_quiz_questions/wordTranslation', () => ({
  default: ({ onSelect, onConfirm }) => (
    <button
      type="button"
      onClick={() => {
        onSelect({ result: true, question: 'q', answer: 'a', userAnswer: 'x', correctAnswer: 'a' });
        onConfirm();
      }}
    >
      翻譯作答
    </button>
  ),
}));

function generateResponse(questions) {
  return { questions };
}

describe('RecommendedQuizQuestion（FR-4b）', () => {
  beforeEach(() => {
    mockLocationState = null;
    mockNavigate.mockReset();
    apiPost.mockReset();
    loadQuizModel.mockReset();
    saveQuizModel.mockReset();
    loadQuizModel.mockResolvedValue({});
    saveQuizModel.mockResolvedValue();
  });

  test('P4-10：題目載入後進入專注模式（收起導覽與側欄），離開時還原；「離開測驗」是出口，要先確認', async () => {
    apiPost.mockResolvedValue(generateResponse([{ id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }]));
    mockConfirm.mockReset();
    const { unmount } = render(<RecommendedQuizQuestion tribe="tayal" />);
    expect(document.documentElement).not.toHaveAttribute('data-quiz-focus');   // 載入中：導覽要留著
    await screen.findByRole('button', { name: '作答' });
    // 屬性是在題目渲染後的 effect 裡設上的；機器忙碌（整套測試同時跑）時，按鈕出現的當下可能還沒設好，所以要等（F20）
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-quiz-focus'));

    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '離開測驗' }));
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    expect(mockNavigate).not.toHaveBeenCalled();                               // 選「繼續作答」：留在原地

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: '離開測驗' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('..'));

    unmount();
    expect(document.documentElement).not.toHaveAttribute('data-quiz-focus');
  });

  test('P4-9：一般開始測驗不帶 focus_rule；從結果頁「練這條」進來才帶指定的詞綴', async () => {
    apiPost.mockResolvedValue(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));
    const { unmount } = render(<RecommendedQuizQuestion tribe="amis" />);
    await screen.findByRole('button', { name: '作答' });
    expect(apiPost.mock.calls[0][2]).toEqual({ params: { tribe: 'amis' } });
    unmount();

    apiPost.mockClear();
    mockLocationState = { focusRule: 'v1|amis|P|ma||0' };
    render(<RecommendedQuizQuestion tribe="amis" />);
    await screen.findByRole('button', { name: '作答' });
    expect(apiPost.mock.calls[0][2]).toEqual({ params: { tribe: 'amis', focus_rule: 'v1|amis|P|ma||0' } });
  });

  test('題目的 canonical id/type 不會被 payload 裡同名欄位覆蓋（回歸測試：原本 spread 順序反了）', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'real-id', type: 'sentence-fill', payload: { id: 'fake-id-from-payload', type: 'wrong-type' }, difficulty: 1, meta: {} },
    ]));

    render(<RecommendedQuizQuestion tribe="tayal" />);

    // type 沒有被 payload 的 "wrong-type" 蓋掉，才會正確渲染出 sentence-fill
    // 的假元件（按鈕文字「作答」），而不是掉進「未知題型」的離開畫面。
    expect(await screen.findByRole('button', { name: '作答' })).toBeInTheDocument();
  });

  test('未知題型時顯示明確的離開畫面，而不是讓「下一題」永遠 disabled 卡住', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'not-a-real-type', payload: {}, difficulty: 1, meta: {} },
    ]));

    render(<RecommendedQuizQuestion tribe="tayal" />);

    expect(await screen.findByText('這一題的題型暫時無法顯示，請返回測驗選單重新開始。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回測驗選單' }));
    expect(mockNavigate).toHaveBeenCalledWith('..');
  });

  test('切換族語會重設上一份測驗的作答進度（回歸測試：原本沒有重設 current/userAnswers）', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      { id: 'q2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));

    const { rerender } = render(<RecommendedQuizQuestion tribe="tayal" />);
    await screen.findByRole('button', { name: '作答' });

    fireEvent.click(screen.getByRole('button', { name: '作答' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下一題' }));
    });
    await waitFor(() => expect(screen.getByText('第 2 / 2 題')).toBeInTheDocument());

    // 切換族語：重新觸發載入，新測驗應該從第 1 題重新開始，不是沿用剛剛的 current=1
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));
    rerender(<RecommendedQuizQuestion tribe="amis" />);

    await waitFor(() => expect(screen.getByText('第 1 / 1 題')).toBeInTheDocument());
  });

  test('快速連點「作答」按鈕（isAdvancing）不會讓同一題被送出兩次', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      { id: 'q2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));
    let resolveSubmit;
    apiPost.mockImplementationOnce(() => new Promise((resolve) => { resolveSubmit = resolve; }));

    render(<RecommendedQuizQuestion tribe="tayal" />);
    await screen.findByRole('button', { name: '作答' });

    fireEvent.click(screen.getByRole('button', { name: '作答' }));
    const nextButton = screen.getByRole('button', { name: '下一題' });

    // 送出中按鈕應該被 disable，第二次點選不會再觸發一次提交
    fireEvent.click(nextButton);
    fireEvent.click(nextButton);
    expect(apiPost).toHaveBeenCalledTimes(2); // 產生題目 1 次 + 提交答案 1 次

    await act(async () => {
      resolveSubmit({ user_model: {} });
    });
  });

  test('提交答案失敗時顯示警告，但仍會前進到下一題', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      { id: 'q2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));
    apiPost.mockRejectedValueOnce(new Error('network down'));

    render(<RecommendedQuizQuestion tribe="tayal" />);
    await screen.findByRole('button', { name: '作答' });

    fireEvent.click(screen.getByRole('button', { name: '作答' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下一題' }));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('這次的作答結果可能沒有真的存進學習模型');
    expect(screen.getByText('第 2 / 2 題')).toBeInTheDocument();
  });

  describe('FE4-17：計時不再每秒重渲染作答頁', () => {
    // 只假造 setInterval／Date：RTL 的 findBy 靠 setTimeout 與 MutationObserver 仍可正常等待。
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      vi.setSystemTime(new Date('2026-11-27T00:00:00Z'));
    });
    afterEach(() => { vi.useRealTimers(); });

    test('時間經過時題型元件不重新渲染，交卷時仍記錄單題耗時與總時間', async () => {
      apiPost.mockResolvedValueOnce(generateResponse([{ id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }]));
      apiPost.mockResolvedValueOnce({ user_model: {} });
      render(<RecommendedQuizQuestion tribe="tayal" />);
      await screen.findByRole('button', { name: '作答' });
      // 計時在題目畫出來之後的 effect 才起算；先讓它跑完再快轉時間，否則機器忙時起點會落在快轉之後。
      await act(async () => {});

      const before = fillRenders.count;
      act(() => { vi.advanceTimersByTime(65_000); });
      expect(fillRenders.count).toBe(before);

      fireEvent.click(screen.getByRole('button', { name: '作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      expect(apiPost.mock.calls[1][1].answer.time_spent).toBe(65);
      const state = mockNavigate.mock.calls[0][1].state;
      expect(state.totalTime).toBe('1:05');
      expect(state.userAnswers[0].timeSpent).toBe(65);
    });

    test('換題後單題耗時重新起算，總時間持續累計', async () => {
      apiPost.mockResolvedValueOnce(generateResponse([
        { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
        { id: 'q2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      ]));
      apiPost.mockResolvedValue({ user_model: {} });
      render(<RecommendedQuizQuestion tribe="tayal" />);
      await screen.findByRole('button', { name: '作答' });
      // 計時在題目畫出來之後的 effect 才起算；先讓它跑完再快轉時間，否則機器忙時起點會落在快轉之後。
      await act(async () => {});

      act(() => { vi.advanceTimersByTime(10_000); });
      fireEvent.click(screen.getByRole('button', { name: '作答' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一題' })); });
      await waitFor(() => expect(screen.getByText('第 2 / 2 題')).toBeInTheDocument());

      act(() => { vi.advanceTimersByTime(3_000); });
      fireEvent.click(screen.getByRole('button', { name: '作答' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '結束測驗' })); });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());

      expect(apiPost.mock.calls[1][1].answer.time_spent).toBe(10);
      expect(apiPost.mock.calls[2][1].answer.time_spent).toBe(3);
      expect(mockNavigate.mock.calls[0][1].state.totalTime).toBe('0:13');
    });
  });

  test('FE4-04：確認後焦點移到「下一題」，換題後移到新題目的題號', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([
      { id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      { id: 'q2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
    ]));
    apiPost.mockResolvedValueOnce({ user_model: {} });
    render(<RecommendedQuizQuestion tribe="tayal" />);
    const answer = await screen.findByRole('button', { name: '作答' });
    answer.focus();

    fireEvent.click(answer);
    expect(screen.getByRole('button', { name: '下一題' })).toHaveFocus();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一題' })); });
    await waitFor(() => expect(screen.getByText('第 2 / 2 題')).toHaveFocus());
  });

  test('FE4-18：題目載入失敗時可以重新載入，重試會回到載入中再顯示題目', async () => {
    apiPost.mockRejectedValueOnce(new Error('network down'));
    render(<RecommendedQuizQuestion tribe="tayal" />);
    expect(await screen.findByText('題目載入失敗，請稍後再試。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回測驗選單' })).toBeInTheDocument();

    apiPost.mockResolvedValueOnce(generateResponse([{ id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }]));
    fireEvent.click(screen.getByRole('button', { name: '重新載入' }));
    expect(screen.getByText(/題目載入中/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '作答' })).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledTimes(2);
  });

  test('FE4-18：沒有題目時也能重新載入或返回測驗選單', async () => {
    apiPost.mockResolvedValueOnce(generateResponse([]));
    render(<RecommendedQuizQuestion tribe="tayal" />);
    expect(await screen.findByText('目前沒有可用的題目，請稍後再試。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回測驗選單' }));
    expect(mockNavigate).toHaveBeenCalledWith('..');
    expect(screen.getByRole('button', { name: '重新載入' })).toBeInTheDocument();
  });

  describe('詞素診斷（句子填空）', () => {
    async function answerOnly(question, submitResponse) {
      apiPost.mockResolvedValueOnce(generateResponse([question]));
      apiPost.mockResolvedValueOnce(submitResponse);
      render(<RecommendedQuizQuestion tribe="amis" />);
      fireEvent.click(await screen.findByRole('button', { name: '作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
    }

    const submitAnswerPayload = () => apiPost.mock.calls[1][1].answer;

    test('句子填空會把所選選項與出題時的 token 一起送出', async () => {
      await answerOnly(
        { id: 'sf-1', type: 'sentence-fill', payload: { questionToken: 'signed-token' }, difficulty: 1, meta: {} },
        { user_model: {} },
      );
      expect(submitAnswerPayload()).toMatchObject({ question_id: 'sf-1', question_type: 'sentence-fill', selected_option: 'a', question_token: 'signed-token' });
    });

    test('題目沒有 token（功能沒開）時仍送出所選選項，token 省略', async () => {
      await answerOnly({ id: 'sf-1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }, { user_model: {} });
      expect(submitAnswerPayload().selected_option).toBe('a');
      expect(submitAnswerPayload().question_token).toBeUndefined();
    });

    test('測驗結束時，結果頁會拿到每題的診斷與族語', async () => {
      const diagnosis = { status: 'classified', errorType: 'wrong_affix', targetRule: 'v1|amis|P|ma||0', selectedRule: 'v1|amis|P|pa||0' };
      await answerOnly(
        { id: 'sf-1', type: 'sentence-fill', payload: { questionToken: 't' }, difficulty: 1, meta: {} },
        { user_model: {}, diagnosis, rule_update: { rule: 'v1|amis|P|ma||0', before: 0.35, after: 0.3, n: 1 } },
      );
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      const state = mockNavigate.mock.calls[0][1].state;
      expect(state.tribe).toBe('amis');
      expect(state.ruleFeedback).toEqual([{ id: 'sf-1', diagnosis, ruleUpdate: { rule: 'v1|amis|P|ma||0', before: 0.35, after: 0.3, n: 1 } }]);
    });

    test('後端沒有回診斷（功能關閉）時，結果頁的診斷清單是空的', async () => {
      await answerOnly({ id: 'sf-1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }, { user_model: {}, diagnosis: null, rule_update: null });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      expect(mockNavigate.mock.calls[0][1].state.ruleFeedback).toEqual([]);
    });

    test('不是句子填空的題型不會送出所選選項與 token', async () => {
      apiPost.mockResolvedValueOnce(generateResponse([
        { id: 'wt-1', type: 'word-translate', payload: { questionToken: 'should-not-be-sent' }, difficulty: 1, meta: {} },
      ]));
      apiPost.mockResolvedValueOnce({ user_model: {} });
      render(<RecommendedQuizQuestion tribe="amis" />);
      fireEvent.click(await screen.findByRole('button', { name: '翻譯作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
      const answer = apiPost.mock.calls[1][1].answer;
      expect(answer.question_type).toBe('word-translate');
      expect(answer).not.toHaveProperty('selected_option');
      expect(answer.question_token).toBeUndefined();
    });

    test('切換族語重新開始測驗時，上一份測驗的診斷不會帶進新測驗的結果', async () => {
      const diagnosis = { status: 'classified', errorType: 'wrong_affix', targetRule: 'v1|amis|P|ma||0', selectedRule: 'v1|amis|P|pa||0' };
      apiPost.mockResolvedValueOnce(generateResponse([
        { id: 'old-1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
        { id: 'old-2', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} },
      ]));
      apiPost.mockResolvedValueOnce({ user_model: {}, diagnosis, rule_update: null });
      const { rerender } = render(<RecommendedQuizQuestion tribe="amis" />);
      fireEvent.click(await screen.findByRole('button', { name: '作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '下一題' }));
      });
      await waitFor(() => expect(screen.getByText('第 2 / 2 題')).toBeInTheDocument());

      apiPost.mockResolvedValueOnce(generateResponse([{ id: 'new-1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }]));
      apiPost.mockResolvedValueOnce({ user_model: {}, diagnosis: null, rule_update: null });
      rerender(<RecommendedQuizQuestion tribe="kavalan" />);
      await waitFor(() => expect(screen.getByText('第 1 / 1 題')).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: '作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      expect(mockNavigate.mock.calls[0][1].state.ruleFeedback).toEqual([]);
    });

    test('BE4-11：沒附正解的句子填空在確認時由伺服器判分，結束時不會再送一次', async () => {
      apiPost.mockResolvedValueOnce(generateResponse([
        { id: 'sf-1', type: 'sentence-fill', payload: { questionToken: 't', serverGraded: true, options: [] }, difficulty: 1, meta: {} },
      ]));
      apiPost.mockResolvedValueOnce({ user_model: { ability: 0.4 }, graded: { answer: 'mafilo', correct: false } });
      render(<RecommendedQuizQuestion tribe="amis" />);
      const confirmButton = await screen.findByRole('button', { name: '作答' });
      await act(async () => {
        fireEvent.click(confirmButton);
      });
      await waitFor(() => expect(screen.getByRole('button', { name: '結束測驗' })).toBeEnabled());
      const answer = apiPost.mock.calls[1][1].answer;
      expect(answer).toMatchObject({ server_graded: true, selected_option: 'a', question_token: 't', correct: false });
      expect(answer.attempt_id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      expect(apiPost).toHaveBeenCalledTimes(2);
      const state = mockNavigate.mock.calls[0][1].state;
      expect(state.userAnswers[0]).toMatchObject({ correct: false, correctAnswer: 'mafilo' });
    });

    test('提交失敗時不會留下診斷，測驗照常結束', async () => {
      apiPost.mockResolvedValueOnce(generateResponse([{ id: 'sf-1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }]));
      apiPost.mockRejectedValueOnce(new Error('down'));
      render(<RecommendedQuizQuestion tribe="amis" />);
      fireEvent.click(await screen.findByRole('button', { name: '作答' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
      });
      await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
      expect(mockNavigate.mock.calls[0][1].state.ruleFeedback).toEqual([]);
    });
  });
});

describe('BE4-12：學習模型由伺服器持有', () => {
  beforeEach(() => {
    mockLocationState = null;
    mockAuth = { userData: { uid: 'user-1' }, loading: false };
    mockNavigate.mockReset();
    apiPost.mockReset();
    loadQuizModel.mockReset();
    saveQuizModel.mockReset();
    loadQuizModel.mockResolvedValue({});
    saveQuizModel.mockResolvedValue();
  });

  async function finishOne(generateExtra, submitResponse) {
    apiPost.mockResolvedValueOnce({ questions: [{ id: 'q1', type: 'sentence-fill', payload: {}, difficulty: 1, meta: {} }], ...generateExtra });
    apiPost.mockResolvedValueOnce(submitResponse);
    render(<RecommendedQuizQuestion tribe="amis" />);
    fireEvent.click(await screen.findByRole('button', { name: '作答' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '結束測驗' }));
    });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
  }

  test('後端說模型由伺服器持有時，結束測驗不會把前端那份寫回 Firestore', async () => {
    await finishOne({ model_owner: 'server' }, { user_model: { ability: 0.6 }, model_owner: 'server' });
    expect(saveQuizModel).not.toHaveBeenCalled();
    expect(mockNavigate.mock.calls[0][1].state.modelSaveFailed).toBe(false);
  });

  test('只有作答回應標示伺服器持有時也不寫回', async () => {
    await finishOne({}, { user_model: { ability: 0.6 }, model_owner: 'server' });
    expect(saveQuizModel).not.toHaveBeenCalled();
  });

  test('旗標關閉（沒有 model_owner）時照舊寫回', async () => {
    await finishOne({}, { user_model: { ability: 0.6 } });
    expect(saveQuizModel).toHaveBeenCalledWith('user-1', { ability: 0.6 });
  });
});

describe('RecommendedQuizQuestion 的登入狀態', () => {
  beforeEach(() => {
    apiPost.mockReset();
    loadQuizModel.mockReset();
  });
  afterEach(() => { mockAuth = { userData: { uid: 'user-1' }, loading: false }; });

  test('登入狀態確認完仍沒有使用者：顯示請先登入，不會永遠停在載入中，也不會呼叫出題', async () => {
    mockAuth = { userData: null, loading: false };
    render(<RecommendedQuizQuestion tribe="amis" />);

    expect(await screen.findByText('請先登入後再開始測驗。')).toBeInTheDocument();
    expect(screen.queryByText(/題目載入中/)).not.toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
    // FE4-18：未登入時重新載入也不會成功，只給返回測驗選單
    expect(screen.queryByRole('button', { name: '重新載入' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回測驗選單' })).toBeInTheDocument();
  });

  test('登入狀態從確認中變成已登入：只出題一次，過程中不會出現「請先登入」', async () => {
    loadQuizModel.mockResolvedValue({});
    apiPost.mockResolvedValue({ questions: [] });
    mockAuth = { userData: null, loading: true };
    const { rerender } = render(<RecommendedQuizQuestion tribe="amis" />);
    expect(screen.queryByText('請先登入後再開始測驗。')).not.toBeInTheDocument();

    mockAuth = { userData: { uid: 'user-1' }, loading: false };
    rerender(<RecommendedQuizQuestion tribe="amis" />);

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(loadQuizModel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('請先登入後再開始測驗。')).not.toBeInTheDocument();
  });

  test('登入狀態還在確認時維持載入中，不誤報未登入', () => {
    mockAuth = { userData: null, loading: true };
    render(<RecommendedQuizQuestion tribe="amis" />);

    expect(screen.getByText(/題目載入中/)).toBeInTheDocument();
    expect(screen.queryByText('請先登入後再開始測驗。')).not.toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('P4-10：進階測驗要自己載入專注模式的樣式', () => {
  test('quiz_recommon_question.jsx 有 import quiz_focus.css（只靠基礎測驗載入的話，直接進進階測驗時導覽不會收起）', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('frontend/components/_quiz/quiz_recommon_question.jsx', 'utf8');   // vitest 從專案根目錄執行
    expect(src).toMatch(/import\s+"\.\.\/\.\.\/static\/css\/_quiz\/quiz_focus\.css"/);
  });
});
