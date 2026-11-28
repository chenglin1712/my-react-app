// 稽核 FE4-01：基礎測驗作答中，站內換頁與瀏覽器上一頁要先詢問；繳交、按「離開測驗」確認後不能被自己攔第二次。
// 用 createMemoryRouter + RouterProvider（與正式入口 createBrowserRouter 同一套 data router 機制），
// 這樣 useUnsavedChangesGuard 才會真的掛上 useBlocker。沒有 data router 時的 beforeunload 行為見 quiz_panel.test.jsx。
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Link, RouterProvider, createMemoryRouter } from 'react-router-dom';

vi.mock('../../src/userServives/authContext', () => ({ useAuth: () => ({ userData: { uid: 'test-uid' } }) }));

const { confirmMock } = vi.hoisted(() => ({ confirmMock: vi.fn() }));
vi.mock('@components/ui/ConfirmDialog', () => ({ confirmAction: confirmMock }));

vi.mock('./useQuizPanelData', () => ({ useQuizPanelData: vi.fn() }));
vi.mock('../../src/userServives/uploadDb', () => ({ uploadSituationDB: vi.fn() }));
vi.mock('../../utils/apiClient', () => ({ trackEvent: vi.fn() }));

import Panel from './quiz_panel';
import { useQuizPanelData } from './useQuizPanelData';
import { uploadSituationDB } from '../../src/userServives/uploadDb';

const QUESTION = { question_ab: 'Q1', image: 'img.png', answer: 1 };

function hookState(overrides = {}) {
  return {
    data: { parts: [{ type: 'true_false', title: '初級', intro: '說明', questions: [QUESTION] }] },
    dataLen: 1,
    isLoading: false,
    quizInfo: { id: 'quiz-1', ans: [1] },
    savedQuestions: [{ ...QUESTION }],
    uploadFailed: false,
    userAnswers: [1],
    userStars: ['F'],
    currentQuestionIndex: 0,
    setCurrentQuestionIndex: vi.fn(),
    handleStar: vi.fn(),
    handleAnswer: vi.fn(),
    retry: vi.fn(),
    ...overrides,
  };
}

function renderPanel() {
  const router = createMemoryRouter([
    { path: '/quiz', element: <p>等級選擇頁</p> },
    {
      path: '/quiz/:level',
      element: (
        <>
          <Link to="/other">站內其他頁</Link>
          <Panel tribe="tayal" />
        </>
      ),
    },
    { path: '/quiz/:level/submit', element: <p>成績單頁</p> },
    { path: '/other', element: <p>其他頁內容</p> },
  ], { initialEntries: ['/quiz', '/quiz/1'], initialIndex: 1 });
  render(<RouterProvider router={router} />);
  return router;
}

// 稽核 FE4-01（驗證後修正）：站內換頁被攔下時改用測驗語氣的確認框（不再是後台的「尚未儲存的變更」）。
// 它與「離開測驗」按鈕的確認框同標題，靠說明文字（你的作答還沒有繳交…）區分。
const GUARD_MESSAGE = '你的作答還沒有繳交，離開後目前的作答會遺失。';
const guardPrompts = () => confirmMock.mock.calls.filter(([opts]) => opts?.message?.props?.children === GUARD_MESSAGE);

describe('Panel 在 data router 底下的離開攔截（稽核 FE4-01）', () => {
  beforeEach(() => {
    confirmMock.mockReset();
    uploadSituationDB.mockReset();
    sessionStorage.clear();
  });

  test('有作答進度時點站內連結會先詢問，取消就留在作答頁', async () => {
    confirmMock.mockResolvedValue(false);
    useQuizPanelData.mockReturnValue(hookState());
    const router = renderPanel();

    fireEvent.click(screen.getByRole('link', { name: '站內其他頁' }));
    await waitFor(() => expect(guardPrompts()).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/quiz/1'));
    expect(screen.getByRole('button', { name: '離開測驗' })).toBeInTheDocument();
    // 文案是給學生看的測驗語氣，不是後台的「放棄變更並離開」
    expect(guardPrompts()[0][0]).toMatchObject({ title: '離開測驗？', confirmLabel: '離開測驗', cancelLabel: '繼續作答' });
    expect(confirmMock.mock.calls.some(([opts]) => opts?.title === '尚未儲存的變更')).toBe(false);
  });

  test('瀏覽器上一頁也會被攔，確認後才真的離開', async () => {
    confirmMock.mockResolvedValue(true);
    useQuizPanelData.mockReturnValue(hookState());
    const router = renderPanel();

    act(() => { router.navigate(-1); });
    await waitFor(() => expect(guardPrompts()).toHaveLength(1));
    expect(await screen.findByText('等級選擇頁')).toBeInTheDocument();
  });

  test('還沒作答時換頁不詢問', async () => {
    confirmMock.mockResolvedValue(false);
    useQuizPanelData.mockReturnValue(hookState({ userAnswers: [null] }));
    renderPanel();

    fireEvent.click(screen.getByRole('link', { name: '站內其他頁' }));
    expect(await screen.findByText('其他頁內容')).toBeInTheDocument();
    expect(guardPrompts()).toHaveLength(0);
  });

  test('繳交後直接進成績單，不會被自己的攔截多問一次', async () => {
    confirmMock.mockResolvedValue(true);
    uploadSituationDB.mockResolvedValueOnce('situation-1');
    useQuizPanelData.mockReturnValue(hookState());
    const router = renderPanel();

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '繳交試卷' })[0]);
    });

    expect(await screen.findByText('成績單頁')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/quiz/1/submit');
    expect(guardPrompts()).toHaveLength(0);
  });

  test('按「離開測驗」並確認後直接離開，只問「離開測驗？」那一次', async () => {
    confirmMock.mockResolvedValue(true);
    useQuizPanelData.mockReturnValue(hookState());
    renderPanel();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '離開測驗' }));
    });

    expect(await screen.findByText('等級選擇頁')).toBeInTheDocument();
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0][0].title).toBe('離開測驗？');
  });
});
