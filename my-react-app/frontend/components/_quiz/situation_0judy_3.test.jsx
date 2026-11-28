import { describe, test, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SituationDashboard from './situation_0judy_3';

vi.mock('recharts', () => {
  const Passthrough = ({ children }) => <div>{children}</div>;
  return {
    PieChart: Passthrough,
    Pie: ({ data }) => (
      <div data-testid="pie-data">
        {data.map((d) => <span key={d.name}>{d.name}</span>)}
      </div>
    ),
    Cell: () => null,
    ComposedChart: Passthrough,
    Bar: () => null,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
    Legend: () => null,
    ResponsiveContainer: Passthrough,
    LabelList: () => null,
  };
});

describe('SituationDashboard（回歸測試：原本未知的題型 key 會讓 typeMap[key] 是 undefined 進而拋錯）', () => {
  test('typeRatio 出現 typeMap 沒有的 key 時，用保底標籤顯示而不是拋錯', () => {
    expect(() => render(
      <SituationDashboard
        data={[]}
        typeRatio={{ trueFalse: 50, someNewType: 50 }}
      />
    )).not.toThrow();

    expect(screen.getAllByText('是非').length).toBeGreaterThan(0);
    expect(screen.getAllByText('其他題型').length).toBeGreaterThan(0);
  });

  test('typeRatio 是 undefined 時不丟例外，圖表位置顯示「尚無資料」', () => {
    expect(() => render(<SituationDashboard data={[]} typeRatio={undefined} />)).not.toThrow();
    expect(screen.getAllByText('尚無資料').length).toBe(2);
  });

  test('「其他題型」的保底顏色取 --yy-calm-text-sub token（稽核 D1-05：不寫死色碼；文字用 --yy-data-on，兩種主題對比 ≥ 4.5:1）', () => {
    render(<SituationDashboard data={[]} typeRatio={{ unknownType: 5 }} />);
    const swatch = document.querySelector('.situation-legend-color');
    // 原本寫死 #6B5A47；更早的 #B0B0B0 搭白字只有 2.1:1
    expect(swatch.style.backgroundColor).toBe('var(--yy-calm-text-sub)');
  });
});
