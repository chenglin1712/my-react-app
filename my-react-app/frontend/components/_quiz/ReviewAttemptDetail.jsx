import { CheckCircle, XCircle } from "lucide-react";
import { getReviewQuestionLabel } from "./reviewQuestionModel";

function formatDate(timestamp) {
  return timestamp?.toDate ? timestamp.toDate().toLocaleString().split(" ")[0] : "-";
}

export default function ReviewAttemptDetail({ quiz, reviewQuestions, onBack, onViewQuestion }) {
  return (
    <>
      <div className="review-quiz-header">
        <button type="button" className="back-btn" onClick={onBack}>← 返回</button>
        {/* 測驗題目本身的建立時間跟使用者實際作答的時間是兩件事，這裡要顯示
            使用者作答的那一次（answeredAt），不是題目建立時間（createdAt）。 */}
        <h3>{quiz.title} {formatDate(quiz.answeredAt)}</h3>
      </div>

      <div className="quiz-questions">
        <table className="review-table">
          <thead>
            <tr>
              <th></th>
              <th>題目</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {reviewQuestions.map(({ idx, item, isCorrect }) => (
              <tr key={idx}>
                <td>
                  {idx + 1}
                  {/* FE4-13：圖示只靠形狀與顏色，報讀器念不出結果；圖示 aria-hidden，另加隱藏文字 */}
                  {isCorrect === true && (
                    <>
                      <CheckCircle size={16} aria-hidden="true" style={{ color: "var(--yy-green)" }} />
                      <span className="review-sr-only">答對</span>
                    </>
                  )}
                  {isCorrect === false && (
                    <>
                      <XCircle size={16} aria-hidden="true" style={{ color: "var(--yy-red)" }} />
                      <span className="review-sr-only">答錯</span>
                    </>
                  )}
                </td>
                <td>{getReviewQuestionLabel(item, idx)}</td>
                <td>
                  <button type="button" className="view-btn" onClick={() => onViewQuestion(idx)}>
                    查看題目
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
