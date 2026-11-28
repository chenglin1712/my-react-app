import { useState, useEffect, useMemo } from "react";
import { Link as LinkIcon, Volume2, CircleCheck, CircleX } from "lucide-react";
import useAuthorizedAudioPlayback from "../../hooks/useAuthorizedAudioPlayback";
import { playCorrectSound } from "../../utils/correctSound";
import { announce } from "../../utils/announce";

// Fisher–Yates shuffle
function shuffle(arr) {
  const newArr = [...arr];
  for (let i = newArr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newArr[i], newArr[j]] = [newArr[j], newArr[i]];
  }
  return newArr;
}

export default function WordMatch({ question, _selected, _checked, onSelect, onConfirm }) {
  // 配對用「這一組配對在題目裡的順序」當 id，而不是中文/泰雅語文字本身——
  // 句子/單字重複翻譯時（例如兩組配對剛好中文相同）文字當 key 會互相衝突，
  // 選到其中一個時無法分辨使用者選的是哪一組。
  const pairTokens = useMemo(
    () => question.pairs.map((p, i) => ({ id: i, cn: p.cn, tayal: p.tayal })),
    [question],
  );
  const tokenById = useMemo(
    () => Object.fromEntries(pairTokens.map((t) => [t.id, t])),
    [pairTokens],
  );

  const [matches, setMatches] = useState({});
  const [selectedToken, setSelectedToken] = useState(null);
  const [isFinished, setIsFinished] = useState(false);
  const [wrongPair, setWrongPair] = useState(null);
  const { playAudio, stopAudio } = useAuthorizedAudioPlayback();


  // 左右欄位各自獨立隨機排序
  const [leftList, setLeftList] = useState([]);
  const [rightList, setRightList] = useState([]);

  useEffect(() => {
    const ids = pairTokens.map((t) => t.id);
    setLeftList(shuffle(ids));
    setRightList(shuffle(ids));
  }, [pairTokens]);

  const handleSelect = (id, isCn) => {
    if (isFinished) return;

    if (!selectedToken) {
      setSelectedToken({ id, isCn });
      return;
    }
    if (selectedToken.isCn === isCn) {
      setSelectedToken({ id, isCn });
      return;
    }

    const cnId = isCn ? id : selectedToken.id;
    const tayalId = isCn ? selectedToken.id : id;

    if (cnId === tayalId) {
      // 兩邊選到同一組配對的 id，就是正確配對
      const newMatches = { ...matches, [cnId]: tayalId };
      setMatches(newMatches);
      setSelectedToken(null);

      if (Object.keys(newMatches).length === question.pairs.length) {
        setIsFinished(true);
        stopAudio();
        // FE4-04：結果文字是作答完才出現的，報讀器不會自己念；用全站常駐的 live region 公告。
        announce("全部配對正確");
        onSelect?.({
          result: true,
          userAnswer: Object.fromEntries(
            Object.entries(newMatches).map(([c, t]) => [tokenById[c].cn, tokenById[t].tayal.word]),
          ),
          correctAnswer: question.pairs,
          question: question.pairs,
          answer: question.pairs,
        });
        playCorrectSound();
        onConfirm?.(true);
      } else {
        // FE4-03：配對成功只靠按鈕變色，報讀器使用者不知道這一組已經配好。
        announce(`「${tokenById[cnId].cn}」與「${tokenById[tayalId].tayal.word}」配對正確`);
      }
    } else {
      // 配錯一組就整題結束並顯示正解：DESIGN.md 階段 6「已確認為設計、不是瑕疵」明文定案，
      // 與基礎配合題（quiz_matching_question.jsx，配錯可再選）刻意不同，稽核 FE4-05 不改規則。
      setWrongPair({ cnId, chosenTayalId: tayalId });
      setIsFinished(true);
      stopAudio();
      announce(`錯誤。「${tokenById[cnId].cn}」的正解是「${tokenById[cnId].tayal.word}」`);
      onSelect?.({
        result: false,
        userAnswer: { [tokenById[cnId].cn]: tokenById[tayalId].tayal.word },
        correctAnswer: tokenById[cnId].tayal.word,
        question: question.pairs,
        answer: question.pairs,
      });
      onConfirm?.(true);
    }
  };

  const getButtonClass = (id, isCn) => {
    if (isFinished) {
      if (wrongPair) {
        if (isCn) {
          if (id === wrongPair.cnId) return "custom-btn wrong";
          if (matches[id] !== undefined) return "custom-btn selected";
        } else {
          if (id === wrongPair.chosenTayalId) return "custom-btn wrong";
          if (id === wrongPair.cnId) return "custom-btn correct";
          if (Object.values(matches).includes(id)) return "custom-btn selected";
        }
      } else {
        return "custom-btn correct";
      }
    } else {
      if (isCn && selectedToken?.id === id && selectedToken.isCn) return "custom-btn selected";
      if (!isCn && selectedToken?.id === id && !selectedToken.isCn) return "custom-btn selected";
      // matches 的值是 id，第 0 組的 id 是 0（falsy）；原本用 matches[id] 判斷，第 0 組中文配好了也不會變色。
      if (isCn && matches[id] !== undefined) return "custom-btn selected";
      if (!isCn && Object.values(matches).includes(id)) return "custom-btn selected";
    }
    return "custom-btn";
  };

  // FE4-03：選取、已配對、配錯原本只靠 className 的顏色呈現。正確配對的兩邊 id 相同，
  // 所以「跟誰配對」就是同一個 id 的另一欄。
  const isPressed = (id, isCn) =>
    !isFinished && selectedToken?.id === id && selectedToken.isCn === isCn;
  const getStatusText = (id, isCn) => {
    if (isFinished && wrongPair) {
      if (isCn && id === wrongPair.cnId) return "（配錯）";
      if (!isCn && id === wrongPair.chosenTayalId) return "（配錯）";
    }
    const matched = isCn ? matches[id] !== undefined : Object.values(matches).includes(id);
    if (!matched) return "";
    return isCn
      ? `（已與「${tokenById[id].tayal.word}」配對）`
      : `（已與「${tokenById[id].cn}」配對）`;
  };
  const renderStatus = (id, isCn) => {
    const text = getStatusText(id, isCn);
    return text ? <span className="visually-hidden">{text}</span> : null;
  };

  return (
    <div className="text-center" style={{ minHeight: "400px" }}>
      <h5 className="fw-bolder mb-4" style={{ display: 'flex', alignItems: 'center', justifyContent: "center" }}>
        <LinkIcon /> &nbsp;配對題
      </h5>

      <div className="options-grid">
        {/* 中文 */}
        <div className="left" role="group" aria-label="中文">
          {leftList.map((id) => (
            <button
              type="button"
              key={id}
              className={getButtonClass(id, true)}
              onClick={() => handleSelect(id, true)}
              disabled={isFinished}
              aria-pressed={isPressed(id, true)}
            >
              {tokenById[id].cn}
              {renderStatus(id, true)}
            </button>
          ))}
        </div>

        {/* 族語 */}
        <div className="right" role="group" aria-label="族語">
          {rightList.map((id) => (
            <button
              type="button"
              key={id}
              className={getButtonClass(id, false)}
              onClick={(e) => {
                handleSelect(id, false);
                e.stopPropagation();
                playAudio(tokenById[id].tayal.audio);
              }}
              disabled={isFinished}
              aria-pressed={isPressed(id, false)}
            >
              {tokenById[id].tayal.word}
              {tokenById[id].tayal.audio && (
                <span className="cursor-pointer text-sm" aria-hidden="true">
                  &nbsp;
                  <Volume2 size={15} className="inline ml-1" />
                </span>
              )}
              {renderStatus(id, false)}
            </button>
          ))}
        </div>
      </div>

      {isFinished && (
        <div className="mt-4 font-bold">
          {wrongPair ? (
            <>
              <h4 className="fw-bolder mb-4 yy-text-danger">
                <CircleX />&nbsp; 錯誤
              </h4>
              <h4 className="fw-bolder mb-4">
                {tokenById[wrongPair.cnId].cn} → 正解是{" "}
                <span className="fw-bolder mb-4 yy-text-success">{tokenById[wrongPair.cnId].tayal.word}</span>
              </h4>
            </>
          ) : (
            <h4 className="fw-bolder mb-4 yy-text-success yy-correct-pop">
              <CircleCheck />&nbsp; 全部配對正確
            </h4>
          )}
          <h4 className="fw-bolder mb-4">
            全部正解：
            {question.pairs.map((p) => (
              <span className="fw-bolder" key={p.cn}>
                <br /> {p.cn} → {p.tayal.word}
              </span>
            ))}
          </h4>
        </div>
      )}

      {/* 成功動畫 */}
    </div>
  );
}
