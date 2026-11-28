import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useQuizPanelData } from './useQuizPanelData';
import { apiGet } from '../../utils/apiClient';

/** 稽核 FE4-16：原本資料回來後還要再等 1000ms 的 setTimeout 才顯示題目，已移除。
 * 仍要保住的行為：使用者在請求途中切換 level／tribe，舊請求晚回來時不能用上一輪的資料蓋掉作答進度。 */
vi.mock('../../utils/apiClient', () => ({ apiGet: vi.fn() }));

function makeResponse(questionCount, marker = 'q', quizId = `quiz-${marker}`) {
  return {
    ...(quizId ? { quizId } : {}),
    parts: [{
      type: 'true_false',
      questions: Array.from({ length: questionCount }, (_, i) => ({
        id: i,
        question_ab: `${marker}-${i}`,
        answer: 1,
      })),
    }],
  };
}

describe('useQuizPanelData 的載入時機（稽核 FE4-16）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiGet.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('切換 level 後，上一輪晚回來的請求不會用舊資料蓋掉新一輪的作答進度', async () => {
    let resolveFirst;
    apiGet.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));

    const { result, rerender, unmount } = renderHook(
      ({ level }) => useQuizPanelData(level, 'tayal'),
      { initialProps: { level: 1 } }
    );

    // 第一輪請求還沒回來，使用者就切換了 level；第二輪請求也先不 resolve，維持在 loading 狀態。
    apiGet.mockImplementationOnce(() => new Promise(() => {}));
    rerender({ level: 2 });

    // 第一輪這時才回來：effect 已被清除（isMounted = false），不能採用
    await act(async () => {
      resolveFirst(makeResponse(3));
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.userAnswers).toEqual([]);
    expect(result.current.dataLen).toBe(0);

    unmount();
  });

  test('資料一回來就直接顯示題目，不再人為多等 1 秒（不推進任何計時器）', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2));

    const { result } = renderHook(() => useQuizPanelData(1, 'tayal'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.dataLen).toBe(2);
    expect(result.current.userAnswers).toEqual([null, null]);
    expect(result.current.userStars).toEqual(['F', 'F']);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('按重試時重新請求，回來後同樣直接顯示且作答進度歸零', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2));
    const { result } = renderHook(() => useQuizPanelData(1, 'tayal'));
    await act(async () => { await Promise.resolve(); });

    act(() => { result.current.handleAnswer(1); });
    expect(result.current.userAnswers).toEqual([1, null]);

    apiGet.mockResolvedValueOnce(makeResponse(3, 'retry'));
    await act(async () => {
      result.current.retry();
      await Promise.resolve();
    });

    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.userAnswers).toEqual([null, null, null]);
  });
});

/** 測驗題目由伺服器存進資料庫並隨出題回應回傳 quizId（S-06）。前端只負責採用它：
 * quizInfo.ans 是批改用的正確答案、quizInfo.id 是要寫進 situations 的測驗文件 ID，
 * 切換等級時不能讓上一份測驗的 quizId／答案殘留。 */
describe('useQuizPanelData 的 quizId（伺服器建立測驗）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiGet.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('採用回應裡的 quizId，批改用答案取自題目，且不會有上傳失敗旗標', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2, 'level1'));
    const { result } = renderHook(() => useQuizPanelData(1, 'tayal'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.quizInfo).toEqual({ id: 'quiz-level1', ans: [1, 1] });
    expect(result.current.uploadFailed).toBe(false);
    expect(result.current.savedQuestions).toHaveLength(2);
  });

  test('回應沒有 quizId 時 uploadFailed 為 true，quizInfo 維持 null', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2, 'level1', null));
    const { result } = renderHook(() => useQuizPanelData(1, 'tayal'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.uploadFailed).toBe(true);
    expect(result.current.quizInfo).toBeNull();
  });

  // 稽核 FE4-16：資料載入完成的「同一個 render」就要是失敗狀態，不能先有一幀 isLoading=false 且 uploadFailed=false
  test('沒有 quizId 時，從載入中直接進入失敗狀態，中間沒有「可作答」的 render', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2, 'level1', null));
    const frames = [];
    renderHook(() => {
      const state = useQuizPanelData(1, 'tayal');
      frames.push({ isLoading: state.isLoading, uploadFailed: state.uploadFailed, hasData: Boolean(state.data?.parts?.[0]?.questions) });
      return state;
    });
    await act(async () => { await Promise.resolve(); });

    const loaded = frames.filter((f) => !f.isLoading && f.hasData);
    expect(loaded.length).toBeGreaterThan(0);
    loaded.forEach((f) => expect(f.uploadFailed).toBe(true));
  });

  test('切換等級時立刻作廢舊的 quizInfo 與失敗旗標，避免用上一份測驗的答案批改', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2, 'level1'));
    const { result, rerender } = renderHook(
      ({ level }) => useQuizPanelData(level, 'tayal'),
      { initialProps: { level: 1 } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(result.current.quizInfo.id).toBe('quiz-level1');

    apiGet.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      rerender({ level: 2 });
      await Promise.resolve();
    });

    expect(result.current.quizInfo).toBeNull();
    expect(result.current.savedQuestions).toEqual([]);
    expect(result.current.uploadFailed).toBe(false);
  });

  test('新測驗載入完成後，採用新測驗自己的 quizId', async () => {
    apiGet.mockResolvedValueOnce(makeResponse(2, 'level1'));
    const { result, rerender } = renderHook(
      ({ level }) => useQuizPanelData(level, 'tayal'),
      { initialProps: { level: 1 } },
    );
    await act(async () => { await Promise.resolve(); });

    let resolveSecond;
    apiGet.mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    await act(async () => {
      rerender({ level: 2 });
      await Promise.resolve();
    });
    await act(async () => {
      resolveSecond(makeResponse(3, 'level2'));
      await Promise.resolve();
    });

    expect(result.current.quizInfo).toEqual({ id: 'quiz-level2', ans: [1, 1, 1] });
  });
});
