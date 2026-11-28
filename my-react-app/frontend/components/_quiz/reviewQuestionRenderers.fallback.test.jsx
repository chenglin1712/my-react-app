import { describe, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TrueFalseDetail, ChoiceDetail } from './reviewQuestionRenderers';

// FE4-21：缺值不可誤導，選項編號依原索引。
describe('複習題目詳情缺值處理（FE4-21）', () => {
  test('是非題缺正確答案顯示「無資料」，不是「X（不符合）」', () => {
    render(<TrueFalseDetail item={{}} userAnswerNum={1} correctAnswerNum={null} />);
    expect(screen.getByText('無資料')).toBeInTheDocument();
    expect(screen.queryByText('X（不符合）')).not.toBeInTheDocument();
  });

  test('是非題正確答案為 2 仍顯示「X（不符合）」', () => {
    render(<TrueFalseDetail item={{}} userAnswerNum={1} correctAnswerNum={2} />);
    expect(screen.getByText('X（不符合）')).toBeInTheDocument();
  });

  test('選擇題缺 A 圖時，正確答案 2 仍標在 B 上', () => {
    const item = { images: { B: '/b.png', C: '/c.png' } };
    const { container } = render(<ChoiceDetail item={item} userAnswerNum={2} correctAnswerNum={2} />);
    const wrappers = container.querySelectorAll('.option-img-wrapper');
    expect(wrappers).toHaveLength(2);
    expect(wrappers[0]).toHaveClass('user-choice');
    expect(wrappers[0]).toHaveTextContent('B');
    expect(wrappers[0].parentElement).toHaveTextContent('正確答案');
    expect(wrappers[1].parentElement).not.toHaveTextContent('正確答案');
  });
});
