import { useState } from 'react';
import '../../static/css/ui/stepBar.css';

// 步驟流程條：銅褐圓點 + 實線連接（P4-6）：目前為實心、完成為實心加勾、未到為空心；走過的連線由左往右填滿。
// 語意是有序清單（ol）；目前這一步標 aria-current="step"，完成的步驟在菱形裡顯示勾號，
// 並用看不見的文字讓報讀器也知道「已完成」，不再只靠顏色與陰影區分。
//
// variant="segments"（Apple 化步驟 4-4）：分段進度條。每一步是一小段橫條，走過與目前這一步填滿，
// 標籤在橫條下方；完成的步驟標籤前面有勾號、目前這一步標籤加粗，狀態不只靠顏色。預設仍是菱形。
// 稽核 D2-18：已完成的連線直接是滿的，只有「剛完成」的那幾段（is-just-done）播填滿動畫。
// 剛完成 = 上一次 render 的 current 到這一次 current 之間的步驟；第一次掛載（換頁重新掛載）只算通往目前步驟的那一段，
// 所以進到第 3 步時第 1 段不會跟著清空重填。往回走（current 變小）時沒有剛完成的段。
// 用「render 期間比較上一次的值」記錄（React 官方建議的作法），不用 effect，避免先畫一幀錯的狀態。
const useJustDoneFrom = (current) => {
  const [prev, setPrev] = useState(current);
  const [from, setFrom] = useState(current - 1);
  if (current !== prev) {
    setPrev(current);
    setFrom(current > prev ? prev : current);
  }
  return from;
};

const StepBar = ({ steps, current, ariaLabel = '步驟', variant = 'diamond' }) => {
  const justDoneFrom = useJustDoneFrom(current);
  return variant === 'segments' ? (
    <ol className="yy-stepbar yy-stepbar--segments" aria-label={ariaLabel}>
      {steps.map((label, i) => {
        const num = i + 1;
        const active = current === num;
        const done = current > num;
        return (
          <li
            key={label}
            className={`yy-segstep${active ? ' is-active' : ''}${done ? ' is-done' : ''}`}
            aria-current={active ? 'step' : undefined}
          >
            <span className="yy-segstep-bar" aria-hidden="true"><span className="yy-segstep-fill" /></span>
            <span className="yy-segstep-label">
              <span className="yy-segstep-num" aria-hidden="true">{done ? '✓' : num}</span>
              {label}
              {done && <span className="visually-hidden">（已完成）</span>}
              {active && <span className="visually-hidden">（目前步驟）</span>}
            </span>
          </li>
        );
      })}
    </ol>
  ) : (
    <ol className="yy-stepbar" aria-label={ariaLabel}>
      {steps.map((label, i) => {
        const num = i + 1;
        const active = current === num;
        const done = current > num;
        const justDone = done && num >= justDoneFrom;
        return (
          <li
            key={label}
            className={`yy-step-item${done ? ' is-done' : ''}${justDone ? ' is-just-done' : ''}`}
            aria-current={active ? 'step' : undefined}
          >
            <div className="yy-step">
              <div className={`yy-step-dot${active ? ' active' : ''}${done ? ' done' : ''}`}>
                <span aria-hidden="true">{done ? '✓' : num}</span>
              </div>
              <span className="yy-step-label">
                {label}
                {done && <span className="visually-hidden">（已完成）</span>}
                {active && <span className="visually-hidden">（目前步驟）</span>}
              </span>
            </div>
            {num < steps.length && (
              <div className="yy-step-connector" aria-hidden="true">
                <span className="yy-step-connector-fill" />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
};

export default StepBar;
