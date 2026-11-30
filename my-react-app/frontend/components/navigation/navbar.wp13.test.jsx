// 稽核 WP-13 D2-10：筆記下拉用鍵盤（Enter／空白鍵，click 的 detail 為 0）或 Escape 開關時加 data-instant，
// Navbar.css 對它拿掉進出場；滑鼠點擊與 hover 照常有動態。
import { describe, test, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Navbar from './navbar';

vi.mock('../../src/userServives/authContext', () => ({
  useAuth: () => ({ userData: null }),
}));
vi.mock('./userSidebar', () => ({ default: () => <p>側欄內容</p> }));

const setup = () => {
  render(<MemoryRouter initialEntries={['/']}><Navbar /></MemoryRouter>);
  const trigger = document.querySelector('button.note-dropdown');
  const menu = document.getElementById('note-dropdown-menu');
  return { trigger, menu };
};

describe('筆記下拉：鍵盤開關不播動畫（稽核 D2-10）', () => {
  test('鍵盤開啟（detail 0）有 data-instant；滑鼠點擊（detail 1）沒有', () => {
    const { trigger, menu } = setup();
    fireEvent.click(trigger, { detail: 0 });
    expect(menu).toHaveClass('active');
    expect(menu).toHaveAttribute('data-instant');
    fireEvent.click(trigger, { detail: 1 });
    expect(menu).not.toHaveClass('active');
    expect(menu).not.toHaveAttribute('data-instant');
    fireEvent.click(trigger, { detail: 1 });
    expect(menu).toHaveClass('active');
    expect(menu).not.toHaveAttribute('data-instant');
  });

  test('Escape 收起：直接收，焦點回觸發鈕', () => {
    const { trigger, menu } = setup();
    fireEvent.click(trigger, { detail: 1 });
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(menu).not.toHaveClass('active');
    expect(menu).toHaveAttribute('data-instant');
    expect(trigger).toHaveFocus();
  });

  test('用鍵盤選下拉項目（Enter）直接收；滑鼠移入選單區清掉 data-instant', () => {
    const { trigger, menu } = setup();
    fireEvent.click(trigger, { detail: 0 });
    fireEvent.click(menu.querySelector('a.dropdown-item'), { detail: 0 });
    expect(menu).not.toHaveClass('active');
    expect(menu).toHaveAttribute('data-instant');
    fireEvent.mouseEnter(trigger.parentElement);
    expect(menu).not.toHaveAttribute('data-instant');
  });
});
