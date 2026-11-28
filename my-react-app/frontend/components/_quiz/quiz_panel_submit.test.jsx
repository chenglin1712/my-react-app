import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import Panel_Submit from './quiz_panel_submit';

const mockNavigate = vi.fn();
let mockLocationState;
// 稽核 FE4-14：成績單頁要拿網址上的等級比對 sessionStorage 暫存
let mockLevel = '1';
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ state: mockLocationState }),
  useParams: () => ({ level: mockLevel }),
}));

vi.mock('../../src/userServives/uploadDb', () => ({
  getQuizSubmitById: vi.fn(),
  countScore: (results) => {
    if (!results || results.length === 0) return 0;
    const correct = results.filter((r) => r.isCorrect).length;
    return Math.round((correct / results.length) * 100);
  },
}));
vi.mock('../../src/userServives/authContext', () => ({
  useAuth: () => ({ userData: { firestoreData: { name: '小明' } } }),
}));

// 四個題型各自的 fallback 資料，直接透過 location.state.fallback 驗證四種
// ResultRenderer（拆分自原本一長串巢狀 ternary）都還跟原本行為一致，不需要
// 額外 mock Firestore 的 getQuizSubmitById 讀取路徑。
function renderWithFallback(fallback) {
  mockLocationState = { fallback };
  return render(<Panel_Submit tribe="tayal" />);
}

describe('Panel_Submit 的四種題型 ResultRenderer（FR-4a：從巢狀 ternary 拆出來）', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
  });

  test('初級（true_false）：顯示圖片＋單詞，答對/答錯樣式正確', async () => {
    const { container } = renderWithFallback({
      title: '初級',
      questions: [{ question_ab: 'qay', image: 'qay.png' }],
      answers: [1],
      correctAnswers: [1],
    });

    expect(await screen.findByText('qay')).toBeInTheDocument();
    expect(container.querySelector('.quiz-user-answer')).toHaveClass('correct');
    expect(container.querySelector('.quiz-user-answer')).toHaveTextContent('O');
  });

  test('中級（choice）：顯示圖片選項，找不到對應圖片時改顯示選項文字，不畫空 src 的破圖', async () => {
    renderWithFallback({
      title: '中級',
      questions: [{ question_ab: 'q', question_ch: '問題', images: { A: 'a.png' } }],
      answers: [1],
      correctAnswers: [2],
    });

    expect(await screen.findByText('問題')).toBeInTheDocument();
    const images = screen.getAllByRole('img');
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute('src', 'a.png');
    expect(screen.getByText('選項 B')).toBeInTheDocument();
  });

  test('中級（choice）未作答時「你的答案」顯示「未作答」文字，不渲染 img（稽核 FE4-15）', async () => {
    const { container } = renderWithFallback({
      title: '中級',
      questions: [{ question_ab: 'q', question_ch: '問題', images: { A: 'a.png', B: 'b.png' } }],
      answers: [null],
      correctAnswers: [2],
    });

    expect(await screen.findByText('問題')).toBeInTheDocument();
    expect(container.querySelector('.quiz-user-answer2')).toBeNull();
    expect(container.querySelector('.quiz-user-answer-text')).toHaveTextContent('未作答');
    container.querySelectorAll('img').forEach((img) => expect(img.getAttribute('src')).toBeTruthy());
    expect(screen.getByAltText('正確答案：選項 B')).toHaveAttribute('src', 'b.png');
  });

  test('中高級（matching）：依 answers 顯示「全對」／「有錯」／「未作答」', async () => {
    renderWithFallback({
      title: '中高級',
      questions: [{ pairs: [{ cn: '你好', word: { word: 'lokah' } }] }],
      answers: [2],
      correctAnswers: [1],
    });

    expect(await screen.findByText(/配合題：你好→lokah/)).toBeInTheDocument();
    expect(screen.getByText('有錯')).toBeInTheDocument();
  });

  test('高級（cloze）：顯示短文與選項文字', async () => {
    renderWithFallback({
      title: '高級',
      questions: [{ passage_ab: 'a＿＿＿b', passage_ch: '中文短文', options: ['選項一', '選項二'] }],
      answers: [1],
      correctAnswers: [2],
    });

    expect(await screen.findByText('中文短文')).toBeInTheDocument();
    expect(screen.getByText('選項一')).toBeInTheDocument();
    expect(screen.getByText('選項二')).toBeInTheDocument();
  });

  test('未作答（answers[i] 為 null）時中高級題目顯示「未作答」而不是「有錯」', async () => {
    renderWithFallback({
      title: '中高級',
      questions: [{ pairs: [{ cn: '你好', word: { word: 'lokah' } }] }],
      answers: [null],
      correctAnswers: [1],
    });

    expect(await screen.findByText('未作答')).toBeInTheDocument();
  });
});

describe('Panel_Submit 的儲存失敗提示', () => {
  const fallback = {
    title: '初級',
    questions: [{ question_ab: 'qay', image: 'qay.png' }],
    answers: [1],
    correctAnswers: [1],
  };

  test('作答結果沒存進資料庫（saveFailed）時，結果頁明說這是暫存結果', async () => {
    mockLocationState = { fallback: { ...fallback, saveFailed: true } };
    render(<Panel_Submit tribe="tayal" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('作答結果儲存失敗');
    expect(screen.getByText('qay')).toBeInTheDocument();
  });

  test('導頁狀態遺失、只剩 sessionStorage 的暫存時，提示仍然會出現', async () => {
    mockLocationState = undefined;
    mockLevel = '1';
    // 稽核 FE4-14：暫存要帶族語、等級與時間，跟網址一致才會被採用
    sessionStorage.setItem('quizFallback', JSON.stringify({ ...fallback, tribe: 'tayal', level: '1', savedAt: Date.now(), saveFailed: true }));
    try {
      render(<Panel_Submit tribe="tayal" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('作答結果儲存失敗');
    } finally {
      sessionStorage.removeItem('quizFallback');
    }
  });

  test('正常儲存時不顯示這則提示', async () => {
    mockLocationState = { fallback };
    render(<Panel_Submit tribe="tayal" />);

    expect(await screen.findByText('qay')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('成績頁的無障礙（審查項 P1-7、P1-8）', () => {
  test('每題都有「答對」或「答錯」的文字，不只靠顏色與圖示', async () => {
    renderWithFallback({
      title: '初級',
      questions: [
        { question_ab: 'qay', image: 'qay.png' },
        { question_ab: 'lokah', image: 'lokah.png' },
      ],
      answers: [1, 2],
      correctAnswers: [1, 1],
    });

    expect(await screen.findByText('答對')).toBeInTheDocument();
    expect(screen.getByText('答錯')).toBeInTheDocument();
  });

  test('所有圖片都有有意義的 alt（初級用單詞，中級說明是你選的還是正確答案）', async () => {
    renderWithFallback({
      title: '初級',
      questions: [{ question_ab: 'qay', image: 'qay.png' }],
      answers: [1],
      correctAnswers: [1],
    });
    const trueFalseImg = await screen.findByRole('img');
    expect(trueFalseImg).toHaveAttribute('alt', '圖片：qay');
  });

  test('中級的兩張選項圖分別標明「你選的答案」與「正確答案」', async () => {
    renderWithFallback({
      title: '中級',
      questions: [{ question_ab: 'q', question_ch: '問題', images: { A: 'a.png', B: 'b.png' } }],
      answers: [1],
      correctAnswers: [2],
    });
    expect(await screen.findByAltText('你選的答案：選項 A')).toBeInTheDocument();
    expect(screen.getByAltText('正確答案：選項 B')).toBeInTheDocument();
  });
});

describe('Panel_Submit 成績摘要（E-6，P2-58）', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
  });

  const fallback = {
    title: '初級',
    questions: [
      { question_ab: 'q1', image: '1.png' },
      { question_ab: 'q2', image: '2.png' },
      { question_ab: 'q3', image: '3.png' },
    ],
    answers: [1, 2, 1],
    correctAnswers: [1, 1, 2],
  };

  test('顯示「N / M 題答對」，並列出答錯的題號連結', async () => {
    renderWithFallback(fallback);
    expect(await screen.findByText('1 / 3 題答對')).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.textContent)).toEqual(['第 2 題', '第 3 題']);
    expect(links[0]).toHaveAttribute('href', '#submit-q-2');
  });

  test('全部答對時不顯示答錯題號區', async () => {
    renderWithFallback({ ...fallback, answers: [1, 1, 2] });
    expect(await screen.findByText('3 / 3 題答對')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '答錯的題目' })).not.toBeInTheDocument();
  });

  test('不再有沒有作用的「中」按鈕', async () => {
    renderWithFallback({
      title: '中級',
      questions: [{ question_ab: 'q', question_ch: '問題', images: { A: 'a.png' } }],
      answers: [1],
      correctAnswers: [1],
    });
    await screen.findByText('問題');
    expect(screen.queryByRole('button', { name: '中' })).not.toBeInTheDocument();
  });
});

describe('Panel_Submit 只採用同一族語、等級且未過期的暫存（稽核 FE4-14）', () => {
  const stored = (overrides = {}) => ({
    title: '高級',
    tribe: 'tayal',
    level: '4',
    savedAt: Date.now(),
    questions: [{ passage_ab: 'a＿b', passage_ch: '上一份的短文', options: ['甲', '乙'] }],
    answers: [1],
    correctAnswers: [1],
    ...overrides,
  });

  beforeEach(() => {
    mockLocationState = undefined;
    mockLevel = '4';
    sessionStorage.clear();
  });

  test('族語、等級一致且在時效內：顯示暫存的結果', async () => {
    sessionStorage.setItem('quizFallback', JSON.stringify(stored()));
    render(<Panel_Submit tribe="tayal" />);
    expect(await screen.findByText('上一份的短文')).toBeInTheDocument();
  });

  test.each([
    ['等級不同', { level: '2' }],
    ['族語不同', { tribe: 'amis' }],
    ['已過期（超過一小時）', { savedAt: Date.now() - 2 * 60 * 60 * 1000 }],
    ['舊格式沒有 level／savedAt', { level: undefined, savedAt: undefined }],
  ])('%s：不採用暫存，改顯示找不到結果的提示', async (_name, overrides) => {
    sessionStorage.setItem('quizFallback', JSON.stringify(stored(overrides)));
    render(<Panel_Submit tribe="tayal" />);
    expect(await screen.findByText(/找不到這次測驗的作答結果/)).toBeInTheDocument();
    expect(screen.queryByText('上一份的短文')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回開始測驗' })).toBeInTheDocument();
  });

  test('導頁狀態本身帶來的結果照常顯示，不受暫存比對影響', async () => {
    sessionStorage.setItem('quizFallback', JSON.stringify(stored({ level: '2' })));
    mockLocationState = { fallback: stored({ questions: [{ passage_ab: 'x', passage_ch: '這次的短文', options: ['甲'] }] }) };
    render(<Panel_Submit tribe="tayal" />);
    expect(await screen.findByText('這次的短文')).toBeInTheDocument();
  });
});

describe('成績單 CSS 的手機斷點（稽核 FE4-12）', () => {
  test('720px 以下題目列可換行、選項圖不超出容器、用時等資訊列可換行', async () => {
    const { readFileSync } = await import('node:fs');
    // vitest 從專案根目錄執行
    const css = readFileSync('frontend/static/css/_quiz/quiz_panel_submit.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const mobile = css.match(/@media \(max-width: 720px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(mobile).toMatch(/\.submit-question-result\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(mobile).toMatch(/\.user-info-row\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(mobile).toMatch(/\.paper-header\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.quiz-user-answer2,\s*\.quiz-correct-answer2\s*\{[^}]*max-width:\s*100%/);
  });
});

describe('Panel_Submit 分數環（Apple 化步驟 4-6c）', () => {
  const fb = (answers) => ({
    title: '初級',
    questions: answers.map((_, i) => ({ question_ab: `w${i}`, image: `w${i}.png` })),
    answers,
    correctAnswers: answers.map(() => 1),
  });

  test('環的填滿比例等於答對比例（3 題對 1 題 → 33），純裝飾 aria-hidden，文字摘要照舊', async () => {
    const { container } = renderWithFallback(fb([1, 2, 2]));
    await screen.findByText('1 / 3 題答對');
    const ring = container.querySelector('.score-ring');
    expect(ring.style.getPropertyValue('--ring-pct')).toBe('33');
    expect(ring.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(ring.querySelector('.score')).toBeInTheDocument();
  });

  test('全對 100、全錯 0', async () => {
    const a = renderWithFallback(fb([1, 1]));
    await screen.findByText('2 / 2 題答對');
    expect(a.container.querySelector('.score-ring').style.getPropertyValue('--ring-pct')).toBe('100');
    a.unmount();
    const z = renderWithFallback(fb([2, 2]));
    await screen.findByText('0 / 2 題答對');
    expect(z.container.querySelector('.score-ring').style.getPropertyValue('--ring-pct')).toBe('0');
  });
});
