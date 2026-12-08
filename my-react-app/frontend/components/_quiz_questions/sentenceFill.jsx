import { useState } from "react";
import { RectangleEllipsis, Volume2, Check, CircleCheck, CircleX } from "lucide-react";
import { CirclePlay } from 'lucide-react';
import useAuthorizedAudioPlayback from "../../hooks/useAuthorizedAudioPlayback";
import { playCorrectSound } from "../../utils/correctSound";
import { announce } from "../../utils/announce";

export default function SentenceFill({ question, selected, checked, onSelect, onConfirm, onGrade }) {
  const [result, setResult] = useState("");
  const { playAudio, stopAudio } = useAuthorizedAudioPlayback();
  // 稽核 BE4-11：規則熟練度功能開啟時，題目不附正解（serverGraded），按「確認」才送到伺服器判分，
  // 正解、錯誤形說明、整句音檔都由回應帶回。沒有 serverGraded 的題目照舊在前端判分。
  const serverGraded = !!question.serverGraded;
  const [graded, setGraded] = useState(null);
  const [grading, setGrading] = useState(false);
  const [gradeError, setGradeError] = useState("");
  const answerWord = serverGraded ? graded?.answer : question.answer;
  const sentenceAudio = question.tayal.audio || graded?.audio || null;

  const handleSelect = (word) => {
    const newSelection = selected === word ? null : word;
    onSelect(newSelection);
  };

  const finish = (isCorrect, correctAnswer) => {
    setResult(isCorrect ? "correct" : "wrong");
    onSelect?.({
      result: isCorrect,
      userAnswer: selected,
      correctAnswer,
      question: question.tayal.sentence,
      answer: question.options,
    });
    onConfirm?.(true);
    // FE4-04：確認鈕按下後被結果文字取代，報讀器不會自己念出新出現的結果；用全站常駐的
    // live region 公告對錯與正確答案（臨時渲染的 role=status 很多報讀器不念，見 utils/announce.js）。
    announce(isCorrect ? `正確。正確答案：${correctAnswer}` : `錯誤。正確答案：${correctAnswer}`);
    if (isCorrect) {
      playCorrectSound();
    }
  };

  const handleConfirm = async () => {
    stopAudio();
    if (!serverGraded) {
      finish(selected === question.answer, question.answer);
      return;
    }
    if (grading || !onGrade) return;
    setGrading(true);
    setGradeError("");
    try {
      const outcome = await onGrade(selected);
      setGraded(outcome);
      finish(!!outcome.correct, outcome.answer);
    } catch {
      setGradeError("判分失敗，請檢查網路後再按一次「確認」。");
    } finally {
      setGrading(false);
    }
  };

  // FE4-03：確認之後父層的 selected 會換成作答結果物件，使用者選的詞在 userAnswer 裡；
  // 原本直接拿 selected 和選項比，確認後永遠比不到，選錯的選項也不會標成 wrong。
  const chosenWord = checked && selected && typeof selected === "object" ? selected.userAnswer : selected;

  // 只顯示真的出現在選項裡的錯誤形說明（後端沒帶 distractorNotes 就是原本的隨機干擾項，什麼都不多顯示）。
  const optionWords = new Set((question.options || []).map((opt) => opt.word));
  const notesSource = serverGraded ? graded?.notes : question.distractorNotes;
  const distractorNotes = Object.entries(notesSource || {}).filter(([word]) => optionWords.has(word));

  const getOptionClass = (word) => {
    if (!checked) return chosenWord === word ? "selected" : "";
    if (word === answerWord) return "correct";
    if (chosenWord === word && word !== answerWord) return "wrong";
    return "";
  };

  // FE4-03：確認後選項的對錯原本只靠顏色，補上報讀器念得到的文字。
  const getOptionStatusText = (word) => {
    if (!checked) return "";
    if (word === answerWord) return chosenWord === word ? "（你的答案，正確）" : "（正確答案）";
    if (chosenWord === word) return "（你的答案，錯誤）";
    return "";
  };

  return (
    <div className="text-center" style={{ minHeight: "400px" }}>
      <h5 className="fw-bolder mb-4" style={{ display: 'flex', alignItems: 'center', justifyContent: "center" }}>
        <RectangleEllipsis />&nbsp; 句子填空
      </h5>
      <h2 className="fw-bolder mb-4" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
        {question.tayal.sentence}
        {sentenceAudio && (
          <button
            type="button"
            className="quiz-audio-btn"
            onClick={() => playAudio(sentenceAudio)}
            aria-label="播放句子語音"
          >
            <CirclePlay size={20} className="yy-icon yy-text-blue" aria-hidden="true" />
          </button>
        )}
      </h2>

      {/* FE4-03：選項是「再點一次取消」的切換鈕，用 aria-pressed 揭露哪個已選取（與基礎測驗的
          是非、選擇、填空題一致）；選取原本只靠 className 的顏色，報讀器聽不出來。 */}
      <div className="options-list" role="group" aria-label="選項">
        {question.options.map((opt) => (
          <button
            type="button"
            key={opt.word}
            onClick={(e) => {
              if (!checked) handleSelect(opt.word);
              e.stopPropagation();
              playAudio(opt.audio);
            }}
            className={`custom-btn ${getOptionClass(opt.word)}`}
            aria-pressed={chosenWord === opt.word}
          >
            {opt.word}
            {opt.audio && (
              <span className="cursor-pointer text-sm" aria-hidden="true">
                &nbsp;
                <Volume2 size={15} className="inline ml-1" />
              </span>
            )}
            {getOptionStatusText(opt.word) && (
              <span className="visually-hidden">{getOptionStatusText(opt.word)}</span>
            )}
          </button>
        ))}
      </div>

      {!checked ? (
        <>
          <button type="button" onClick={handleConfirm} className="confirm-btn" disabled={!selected || grading}>
            <Check />&nbsp;{grading ? "判分中…" : "確認"}
          </button>
          {gradeError && <p className="yy-text-danger mt-2" role="alert">{gradeError}</p>}
        </>
      ) : (
        <>
          {result === "correct" ? (
            <h4 className="fw-bolder mb-4 yy-text-success yy-correct-pop"><CircleCheck />&nbsp; 正確</h4>
          ) : (
            <h4 className="fw-bolder mb-4 yy-text-danger"><CircleX />&nbsp;  錯誤</h4>
          )}
          <h4 className="fw-bolder mb-4 ">
            正確答案：{answerWord}
          </h4>
          {distractorNotes.length > 0 && (
            <div className="text-start mx-auto mb-4" style={{ maxWidth: "32rem" }}>
              <p className="fw-bold mb-1">錯誤選項是怎麼造出來的</p>
              <ul className="mb-1 ps-3">
                {distractorNotes.map(([word, note]) => (
                  <li key={word}><strong>{word}</strong>：{note}</li>
                ))}
              </ul>
              <p className="yy-text-muted small mb-0">
                這些是依詞綴規則造出的「候選」錯誤形，辭典與例句中都找不到；
                但辭典不可能收錄所有詞形，不代表它在族語裡一定不存在。
              </p>
            </div>
          )}
        </>
      )}

    </div>
  );
}
