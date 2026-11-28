import "../../static/css/_quiz/quiz_panel_submit.css"
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useLocation, useParams } from "react-router-dom";
import { CheckCircle, XCircle, Star } from "lucide-react"
import { getQuizSubmitById, countScore } from "../../src/userServives/uploadDb"
import { useAuth } from "../../src/userServives/authContext"
import { TRIBE_FULL_NAME_BY_SLUG as TRIBE_NAME } from "../../src/constants/tribes"
import { QUIZ_LEVEL_ID_BY_NAME, QUIZ_LEVEL_TYPE_BY_NAME } from "./quizLevels"

// 四種題型的作答結果呈現差異頗大（圖片+單詞 vs 配對摘要 vs 短文+選項 vs
// 圖片選項），拆成各自的小型 renderer 比硬拼成同一套抽象更清楚；共用的題號/
// 對錯外框留在 Panel_Submit 本身，這裡只負責「這一題」中間那三欄要顯示什麼。
function TrueFalseResult({ item, userAnswer, correctAnswer, isCorrect }) {
    return (
        <>
            <div className="submit-question-q">
                <img decoding="async" src={item.image} alt={item.question_ab ? `圖片：${item.question_ab}` : "題目圖片"} className="submit-question-image" loading="lazy" />
                <span>{item.question_ab}</span>
            </div>
            <span className={`quiz-user-answer ${isCorrect ? "correct" : "wrong"}`}>{userAnswer}</span>
            <span className="quiz-correct-answer">{correctAnswer}</span>
        </>
    );
}

function ChoiceResult({ item, userLabel, correctLabel, isCorrect }) {
    return (
        <>
            <div className="submit-question-q2">
                <span>{item.question_ab}</span>
                <div>
                    <p style={{ margin: "0" }}>{item.question_ch}</p>
                </div>
            </div>
            {/* 稽核 FE4-15：未作答時原本會畫出 src 為空字串的破圖框；改成文字標籤，比照配合題與填空題 */}
            {userLabel && item.images?.[userLabel] ? (
                <img decoding="async" className={`quiz-user-answer2 ${isCorrect ? "correct" : "wrong"}`} src={item.images[userLabel]} alt={`你選的答案：選項 ${userLabel}`} loading="lazy" />
            ) : (
                <span className={`quiz-user-answer-text ${isCorrect ? "correct" : "wrong"}`}>{userLabel ? `選項 ${userLabel}` : "未作答"}</span>
            )}
            {/* 同一個問題的另一半：正確答案的圖片缺漏時也不要畫空 src 的破圖 */}
            {correctLabel && item.images?.[correctLabel] ? (
                <img decoding="async" className="quiz-correct-answer2" src={item.images[correctLabel]} alt={`正確答案：選項 ${correctLabel}`} loading="lazy" />
            ) : (
                <span className="quiz-correct-answer-text">{correctLabel ? `選項 ${correctLabel}` : "-"}</span>
            )}
        </>
    );
}

function MatchingResult({ item, userAnswerNum, isCorrect }) {
    return (
        <>
            <div className="submit-question-q">
                <span>配合題：{item.pairs?.map(p => `${p.cn}→${p.word.word}`).join('；')}</span>
            </div>
            <span className={`quiz-user-answer-text ${isCorrect ? "correct" : "wrong"}`}>
                {userAnswerNum === 1 ? "全對" : userAnswerNum === 2 ? "有錯" : "未作答"}
            </span>
            <span className="quiz-correct-answer-text">全對</span>
        </>
    );
}

function ClozeResult({ item, userAnswerNum, correctAnswerNum, isCorrect }) {
    return (
        <>
            <div className="submit-question-q2">
                <span>{item.passage_ab}</span>
                <div>
                    <p style={{ margin: "0" }}>{item.passage_ch}</p>
                </div>
            </div>
            <span className={`quiz-user-answer-text ${isCorrect ? "correct" : "wrong"}`}>
                {item.options?.[userAnswerNum - 1] ?? "未作答"}
            </span>
            <span className="quiz-correct-answer-text">{item.options?.[correctAnswerNum - 1] ?? "-"}</span>
        </>
    );
}

// 用題型（type）分派，不是用等級的中文顯示名稱——quiz/situation 資料目前只
// 存了等級中文名稱，還沒有獨立的 questionType 欄位，QUIZ_LEVEL_TYPE_BY_NAME
// 是暫時的對照表；資料庫真的補上 questionType 欄位後這裡可以直接切換成
// 直接讀該欄位，不用再繞經等級名稱。
const RESULT_RENDERERS = {
    true_false: TrueFalseResult,
    choice: ChoiceResult,
    matching: MatchingResult,
    cloze: ClozeResult,
};

// 稽核 FE4-14：sessionStorage 的 quizFallback 只是「導頁狀態遺失時」（例如重新整理在某些瀏覽器拿不到 state）的備援。
// 原本不論族語、等級、時間一律採用，直接開書籤或歷史紀錄的 /quiz/4/submit 會顯示上一份（可能是別的等級）測驗的題目與分數，
// 標題卻是目前網址的族語。現在只有族語、等級都跟網址一致，而且在時效內才採用；舊格式（沒有 level／savedAt）一律不用。
const FALLBACK_MAX_AGE_MS = 60 * 60 * 1000;

function readStoredFallback(tribe, level) {
    let raw;
    try { raw = sessionStorage.getItem('quizFallback'); } catch { return null; }
    if (!raw) return null;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return null; }
    if (!parsed || parsed.tribe !== tribe || String(parsed.level) !== String(level)) return null;
    const age = Date.now() - Number(parsed.savedAt);
    if (!Number.isFinite(age) || age < 0 || age > FALLBACK_MAX_AGE_MS) return null;
    return parsed;
}

const Panel_Submit = ({ tribe = "tayal" }) => {
    const navigate = useNavigate();
    const { level } = useParams();
    const basePath = tribe === "tayal" ? "/quiz" : `/quiz/${tribe}`;
    const { userData } = useAuth();
    const [isLoad, setIsLoad] = useState(true);

    const [data, setData] = useState(null);
    const [createdAt, setCreatedAt] = useState(null);
    const [duration, setDuration] = useState(null);
    const [score, setScore] = useState(0);

    const location = useLocation();
    const quizId = location.state?.situationID;
    // 只在網址或導頁狀態改變時重讀，避免畫面停留到超過時效後某次重繪讓成績突然消失
    const stateFallback = location.state?.fallback;
    const fallback = useMemo(() => stateFallback ?? readStoredFallback(tribe, level), [stateFallback, tribe, level]);
    // 作答結果沒能存進資料庫（見 quiz_panel.jsx 的 handleSubmit）：畫面上的內容來自暫存，要明說
    const saveFailed = fallback?.saveFailed === true;

    const getDurationMMSS = (start, end) => {
        if (!start || !end) return "00:00";
        const durationMs = end.toMillis() - start.toMillis();
        if (durationMs < 0) return "00:00";
        const totalSeconds = Math.floor(durationMs / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    };

    useEffect(() => {
        const fetchData = async () => {
            try {
                const result = await getQuizSubmitById(quizId);
                if (result) {
                    setData(result);
                    if (result?.quiz?.createdAt && result?.answeredAt) {
                        setCreatedAt(result.quiz.createdAt.toDate().toLocaleDateString("zh-TW"));
                        const diff = getDurationMMSS(result.quiz.createdAt, result.answeredAt);
                        setDuration(diff);
                    }
                    setScore(countScore(result?.results ?? []));
                }
            } catch (error) {
                console.error("前端取得測驗提交錯誤: ", error);
            } finally {
                setIsLoad(false);
            }
        };

        if (quizId) {
            fetchData();
        } else {
            setIsLoad(false);
        }
    }, [quizId]);

    // 若 Firestore 資料載入失敗，從 fallback（navigation state）建構顯示資料
    const buildFallbackData = () => {
        if (!fallback?.questions?.length) return null;
        const results = fallback.correctAnswers.map((correct, i) => ({
            isCorrect: fallback.answers[i] == null ? null : fallback.answers[i] === correct
        }));
        return {
            quiz: { title: fallback.title, data: fallback.questions },
            answers: fallback.answers,
            correctAnswers: fallback.correctAnswers,
            results
        };
    };

    const displayData = data || buildFallbackData();
    const displayScore = data ? score : countScore(displayData?.results ?? []);
    // 只有一個無標籤的百分比看不出答對幾題：另外算「N / M 題答對」與答錯的題號（審查項 P2-58）
    const resultList = displayData?.results ?? [];
    const totalCount = displayData?.quiz?.data?.length ?? resultList.length;
    const correctCount = resultList.filter((r) => r?.isCorrect === true).length;
    const wrongNumbers = resultList.reduce((list, r, i) => (r?.isCorrect === false ? [...list, i + 1] : list), []);
    const unansweredNumbers = resultList.reduce((list, r, i) => (r?.isCorrect == null ? [...list, i + 1] : list), []);

    const difficulty = QUIZ_LEVEL_ID_BY_NAME[displayData?.quiz?.title] ?? 1;
    const labels = ["A", "B", "C", "D"];
    const displayName = userData?.firestoreData?.name ?? "未登入";

    return (
        <div className="submit-container">
            <div className="submit-paper">
                <div className="paper-header">
                    <div className="paper-info">
                        <p>姓名：<span className="user-info">{displayName}</span></p>
                        <div className="user-info-row">
                            <p>類型：
                                <span className="user-info">{TRIBE_NAME[tribe] ?? ""} {displayData?.quiz?.title}</span>
                                <span className="stars">
                                    {Array.from({ length: 5 }, (_, i) => (
                                        <Star
                                            key={i}
                                            size={16}
                                            color={i < difficulty ? "var(--yy-gold-mark)" : "var(--yy-border-soft)"}
                                            fill={i < difficulty ? "var(--yy-gold-mark)" : "var(--yy-border-soft)"}
                                        />
                                    ))}
                                </span>
                            </p>
                            <p>日期：<span className="user-info">{createdAt ?? new Date().toLocaleDateString("zh-TW")}</span></p>
                            <p>用時：<span className="user-info">{duration ?? "--:--"}</span></p>
                        </div>
                    </div>
                    <div className="paper-score">
                        {/* 分數環（Apple 化步驟 4-6c）：環的填滿長度就是答對比例；中間仍是原本的分數數字，文字照舊 */}
                        <div className="score-ring" style={{ "--ring-pct": Math.max(0, Math.min(100, totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0)) }}>
                            <svg className="score-ring-svg" viewBox="0 0 100 100" aria-hidden="true">
                                <circle className="score-ring-track" cx="50" cy="50" r="44" pathLength="100" />
                                <circle className="score-ring-fill" cx="50" cy="50" r="44" pathLength="100" />
                            </svg>
                            <span className="score">{displayScore}</span>
                        </div>
                        <p className="score-summary">
                            {totalCount > 0 ? `${correctCount} / ${totalCount} 題答對` : "尚無成績"}
                        </p>
                    </div>
                </div>

                <div className="paper-body">
                    {saveFailed && (
                        <p className="submit-save-failed" role="alert">
                            作答結果儲存失敗，這次的紀錄可能不會出現在「答題情形」裡。下面是暫存的結果。
                        </p>
                    )}
                    {wrongNumbers.length > 0 && (
                        <nav className="submit-wrong-nav" aria-label="答錯的題目">
                            <span>答錯 {wrongNumbers.length} 題，從這裡跳到那一題複習：</span>
                            {wrongNumbers.map((n) => (
                                <a key={n} className="submit-wrong-link" href={`#submit-q-${n}`}>第 {n} 題</a>
                            ))}
                        </nav>
                    )}
                    {unansweredNumbers.length > 0 && (
                        <nav className="submit-wrong-nav" aria-label="未作答的題目">
                            <span>未作答 {unansweredNumbers.length} 題：</span>
                            {unansweredNumbers.map((n) => (
                                <a key={n} className="submit-wrong-link" href={`#submit-q-${n}`}>第 {n} 題</a>
                            ))}
                        </nav>
                    )}
                    <div className="submit-question-header-row">
                        <span className="header-title"></span>
                        <span className="header-title"></span>
                        <span className="header-title question-title">題目</span>
                        <span className="header-title user-title">你的答案</span>
                        <span className="header-title correct-title">正確答案</span>
                    </div>
                    {isLoad ? (
                        <p>載入中...</p>
                    ) : !displayData || !displayData.quiz || !displayData.quiz.data?.length ? (
                        // 稽核 FE4-14：沒有導頁狀態、暫存又不是這個族語與等級（或已過期）時，明說原因並指出下一步，
                        // 不再拿上一份測驗的結果頂替
                        quizId ? (
                            <p className="no-results">沒有題目資料</p>
                        ) : (
                            <p className="no-results" role="status">
                                找不到這次測驗的作答結果（可能已經過期，或是別的等級、族語的測驗）。請按下方「返回開始測驗」重新作答，或到「答題情形」查看已儲存的紀錄。
                            </p>
                        )
                    ) : (
                        displayData.quiz.data.map((item, idx) => {
                            const userAnswerNum = displayData.answers[idx];
                            const userAnswer = userAnswerNum === 1 ? "O" : userAnswerNum === 2 ? "X" : "未作答";
                            const userLabel = labels[userAnswerNum - 1];

                            // 正確答案不再存在 quizs 文件的 data[i].answer（見
                            // backend/crawler/quiz_store.py 的說明），改從本人專屬的
                            // situations 文件（getQuizSubmitById 回傳的 result.correctAnswers）
                            // 或 fallback 資料讀取。
                            const correctAnswerNum = displayData.correctAnswers?.[idx];
                            const correctAnswer = correctAnswerNum === 1 ? "O" : correctAnswerNum === 2 ? "X" : "-";
                            const correctLabel = labels[correctAnswerNum - 1];

                            const isCorrect = displayData.results[idx]?.isCorrect;
                            // 資料目前只存了等級中文名稱，還沒有獨立的 questionType
                            // 欄位，用 QUIZ_LEVEL_TYPE_BY_NAME 暫時對照；找不到對應
                            // type（例如等級名稱拼錯或資料異常）就退回 ChoiceResult，
                            // 跟原本「不是前三種名稱就走 else 分支」的行為一致。
                            const ResultRenderer = RESULT_RENDERERS[QUIZ_LEVEL_TYPE_BY_NAME[displayData.quiz.title]] ?? ChoiceResult;
                            return (
                                <div key={idx} id={`submit-q-${idx + 1}`} className="submit-question-result">
                                    <div className="submit-question-header">
                                        <span className="submit-question-num">第{idx + 1}題</span>
                                        {/* 對錯原本只有圖示：沒有名稱，報讀器念不出來。圖示藏起來，改念文字（審查項 P1-7）；文字也直接顯示出來，不只靠圖示形狀與顏色（P2-100） */}
                                        <span>
                                            {isCorrect === true ? (
                                                <>
                                                    <CheckCircle style={{ color: "var(--yy-green)" }} size={20} aria-hidden="true" />
                                                    <span className="submit-result-label" style={{ color: "var(--yy-green)" }}>答對</span>
                                                </>
                                            ) : isCorrect === false ? (
                                                <>
                                                    <XCircle style={{ color: "var(--yy-red)" }} size={20} aria-hidden="true" />
                                                    <span className="submit-result-label" style={{ color: "var(--yy-red)" }}>答錯</span>
                                                </>
                                            ) : null}
                                        </span>
                                    </div>

                                    <ResultRenderer
                                        item={item}
                                        userAnswer={userAnswer}
                                        userAnswerNum={userAnswerNum}
                                        userLabel={userLabel}
                                        correctAnswer={correctAnswer}
                                        correctAnswerNum={correctAnswerNum}
                                        correctLabel={correctLabel}
                                        isCorrect={isCorrect}
                                    />
                                </div>
                            );
                        })
                    )}
                </div>

                <div className="submit-actions">
                    <button className="submit-btn-secondary" onClick={() => navigate(basePath)}>
                        返回開始測驗
                    </button>
                    <button className="submit-btn-primary" onClick={() => navigate('/quiz/situation', { state: { tribe } })}>
                        查看答題情形
                    </button>
                </div>
            </div>
        </div>
    );
};
export default Panel_Submit;
