import { useState } from "react";
import { Languages, Check, CircleCheck, CircleX } from "lucide-react";
import { CirclePlay } from 'lucide-react';
import useAuthorizedAudioPlayback from "../../hooks/useAuthorizedAudioPlayback";
import { playCorrectSound } from "../../utils/correctSound";
import { announce } from "../../utils/announce";

export default function WordTranslation({ question, selected, checked, onSelect, onConfirm }) {
  const [result, setResult] = useState("");
  const { playAudio, stopAudio } = useAuthorizedAudioPlayback();

  const handleSelect = (word) => {
    const newSelection = selected === word ? null : word;
    onSelect(newSelection);
  };

  const handleConfirm = () => {
    stopAudio();
    const isCorrect = selected === question.answer;
    setResult(isCorrect ? "correct" : "wrong");
    onSelect?.({
      result: isCorrect,
      userAnswer: selected,
      correctAnswer: question.answer,
      question: question.tayal.word,
      answer: question.options,
    });
    onConfirm?.(true);
    // FE4-04：確認鈕被結果文字取代，報讀器不會自己念出結果；用全站常駐的 live region 公告。
    announce(isCorrect ? `正確。正確答案：${question.answer}` : `錯誤。正確答案：${question.answer}`);
    if (isCorrect) {
      playCorrectSound();
    }
  };

  // FE4-03：確認後父層的 selected 會換成作答結果物件，使用者選的詞在 userAnswer 裡。
  const chosenWord = checked && selected && typeof selected === "object" ? selected.userAnswer : selected;

  const getOptionClass = (word) => {
    if (!checked) return chosenWord === word ? "selected" : "";
    if (word === question.answer) return "correct";
    if (chosenWord === word && word !== question.answer) return "wrong";
    return "";
  };

  // FE4-03：確認後選項的對錯原本只靠顏色，補上報讀器念得到的文字。
  const getOptionStatusText = (word) => {
    if (!checked) return "";
    if (word === question.answer) return chosenWord === word ? "（你的答案，正確）" : "（正確答案）";
    if (chosenWord === word) return "（你的答案，錯誤）";
    return "";
  };

  return (
    <div className="text-center" style={{ minHeight: "400px" }}>
      <h5 className="fw-bolder mb-4" style={{ display: 'flex', alignItems: 'center', justifyContent: "center" }}>
        <Languages />&nbsp;單詞翻譯
      </h5>

      <h2 className="fw-bolder mb-4" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
        {question.tayal.word}
        {question.tayal.audio && (
          <button
            type="button"
            className="quiz-audio-btn"
            onClick={() => playAudio(question.tayal.audio)}
            aria-label="播放語音"
          >
            <CirclePlay size={20} className="yy-icon yy-text-blue" aria-hidden="true" />
          </button>
        )}
      </h2>

      {/* FE4-03：「再點一次取消」的切換鈕，用 aria-pressed 揭露已選取（與基礎測驗題型一致）。 */}
      <div className="options-list" role="group" aria-label="選項">
        {question.options.map((opt) => (
          <button
            type="button"
            key={opt}
            onClick={() => !checked && handleSelect(opt)}
            className={`custom-btn ${getOptionClass(opt)}`}
            aria-pressed={chosenWord === opt}
          >
            {opt}
            {getOptionStatusText(opt) && (
              <span className="visually-hidden">{getOptionStatusText(opt)}</span>
            )}
          </button>
        ))}
      </div>

      {!checked ? (
        <button type="button" onClick={handleConfirm} className="confirm-btn" disabled={!selected}>
          <Check />&nbsp;確認
        </button>
      ) : (
        <>
          {result === "correct" ? (
            <h4 className="fw-bolder mb-4 yy-text-success yy-correct-pop"><CircleCheck />&nbsp; 正確</h4>
          ) : (
            <h4 className="fw-bolder mb-4 yy-text-danger"><CircleX />&nbsp;  錯誤</h4>
          )}
          <h4 className="fw-bolder mb-4 ">
            正確答案：{question.answer}
          </h4>
        </>
      )}

    </div>
  );
}
