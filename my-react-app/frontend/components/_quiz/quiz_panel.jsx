import "../../static/css/_quiz/quiz_panel.css"
import "../../static/css/_quiz/quiz_focus.css"
import { useParams, useNavigate } from "react-router-dom";
import { useEffect, useRef, useState } from 'react'
import AnswerBox from "./quiz_answerBox"
import QuizAudioButton from "./quiz_audio_button"
import MatchingQuestion from "./quiz_matching_question"
import ClozeQuestion from "./quiz_cloze_question"
import TrueFalseQuestion from "./quiz_true_false_question"
import ChoiceQuestion from "./quiz_choice_question"
import { Star, CircleHelp } from "lucide-react";
import { uploadSituationDB } from "../../src/userServives/uploadDb"
import { recordLearningActivity } from "../../src/_learning/studyStreak"
import { useAuth } from "../../src/userServives/authContext"
import { useQuizPanelData } from "./useQuizPanelData"
import { trackEvent } from "../../utils/apiClient"
import { buildQuizAnswerEvents } from "./quizAnswerTracking"
import { announce } from "@utils/announce";
import { useOnlineStatus } from "@hooks/useOnlineStatus";
import OfflineNotice from "@components/ui/OfflineNotice";
import { confirmAction } from "@components/ui/ConfirmDialog";
import { QUIZ_LEVEL_NAME_BY_ID } from "./quizLevels";
import { useQuizFocusMode } from "./useQuizFocusMode";
import { useUnsavedChangesGuard } from "../../src/_admin/hooks/useUnsavedChangesGuard";

// 稽核 FE4-01：作答中被攔下站內換頁（連結、上一頁）時的確認框；文案刻意與「離開測驗」按鈕的確認框分開（說明不同）。
const confirmLeaveQuizWithProgress = () => confirmAction({
    title: "離開測驗？",
    message: <p className="mb-0">你的作答還沒有繳交，離開後目前的作答會遺失。</p>,
    confirmLabel: "離開測驗",
    cancelLabel: "繼續作答",
});

const Panel = ({ tribe = "tayal" }) => {
    const { level } = useParams();
    const level_ch = QUIZ_LEVEL_NAME_BY_ID[parseInt(level, 10)];
    const basePath = tribe === "tayal" ? "/quiz" : `/quiz/${tribe}`;

    const navigate = useNavigate();
    const { userData } = useAuth();

    const {
        data, dataLen, isLoading, quizInfo, savedQuestions, uploadFailed,
        userAnswers, userStars, currentQuestionIndex, setCurrentQuestionIndex,
        handleStar, handleAnswer, retry,
    } = useQuizPanelData(level, tribe);

    // 作答專注模式：只在「題目真的載入、可以作答」之後才收起全站導覽與測驗選單。
    // 載入中、資料無效、建立失敗這幾個畫面沒有「離開測驗」按鈕，導覽必須留著當出口。
    const quizReady = !isLoading && !uploadFailed && Boolean(data?.parts?.[0]?.questions?.length);
    useQuizFocusMode(quizReady);

    // 導覽被收起時，原本在導覽上的焦點會掉到 body；進入作答時把焦點移到測驗標題，鍵盤使用者從這裡接著 Tab
    const titleRef = useRef(null);
    useEffect(() => {
        if (quizReady) titleRef.current?.focus({ preventScroll: true });
    }, [quizReady]);

    const [showIntro, setShowIntro] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const online = useOnlineStatus();
    const [submitError, setSubmitError] = useState("");

    // 稽核 FE4-01：作答只存在記憶體裡，重新整理、上一頁、關分頁原本都不會警告，
    // 而且重新整理會向伺服器重新出一份新題目，原本的作答與用時全部消失。
    // 有作答進度（答過任一題或標過星）且尚未繳交時，掛上站內換頁攔截與 beforeunload。
    // 不做 sessionStorage 還原：重新整理後還原等於沿用上一份 quizId，會改變「每次進來就是一份新測驗」的出題語意
    // （也牽涉同一分頁換帳號後沿用別人的 quizId、伺服器以 createdAt 算用時），所以只做警告。
    const [submitted, setSubmitted] = useState(false);
    const hasProgress = userAnswers.some((a) => a != null) || userStars.some((s) => s === "T");
    // 稽核 FE4-01（驗證後修正）：給學生看的離開確認用測驗語氣，不用後台共用的「尚未儲存的變更」。
    const { allowNextNavigation } = useUnsavedChangesGuard(quizReady && hasProgress && !submitted, { confirm: confirmLeaveQuizWithProgress });

    // 說明面板只留 click 開關（原本 hover 與 click 兩套並存），可用 Esc 關閉
    useEffect(() => {
        if (!showIntro) return undefined;
        const onKeyDown = (event) => { if (event.key === "Escape") setShowIntro(false); };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [showIntro]);

    // 使用者主動切題（上一題、下一題、側欄題號）時，畫面整塊換內容，螢幕報讀器不會知道，
    // 用公告補上目前是第幾題（審查項 P2-99）。只在這個函式裡公告，資料重新載入造成的索引歸零不會誤報。
    const goToQuestion = (index) => {
        setCurrentQuestionIndex(index);
        announce(`第 ${index + 1} 題，共 ${dataLen} 題`);
    };

    // 標星原本是掛 onClick 的 SVG：不能聚焦、沒有名稱、沒有狀態，「重點複習」整個功能都靠它（審查項 P1-3）。
    // 改成 button，aria-pressed 表示是否已標記，切換時用公告補上結果。
    const handleToggleStar = () => {
        const wasStarred = userStars[currentQuestionIndex] === "T";
        handleStar();
        announce(wasStarred ? "已取消標記待複習" : "已標記待複習");
    };

    // 下一題
    const nextQuestion = () => {
        if (currentQuestionIndex < data.parts[0].questions.length - 1) {
            goToQuestion(currentQuestionIndex + 1);
        }
    };

    // 上一題
    const previousQuestion = () => {
        if (currentQuestionIndex > 0) {
            goToQuestion(currentQuestionIndex - 1);
        }
    };

    //答題情形傳至資料庫
    const handleUploadSituation = async () => {
        if (!quizInfo) return null;

        if (userAnswers.length == 0) {
            return await uploadSituationDB(quizInfo.id, null, null, null);
        }
        return await uploadSituationDB(quizInfo.id, quizInfo.ans, userAnswers, userStars);
    };

    // trackEvent 本身是 fire-and-forget，失敗不影響繳交流程，故意不 await。
    const trackQuizAnswers = () => {
        buildQuizAnswerEvents(data, quizInfo, userAnswers, tribe, level).forEach(
            (event) => trackEvent(event.eventType, { tribe: event.tribe, payload: event.payload }),
        );
    };

    // 點選提交——主畫面按鈕與側邊欄 AnswerBox 共用這一個函式（見 <AnswerBox
    // onSubmit={handleSubmit}>）。原本 AnswerBox 自己有一份平行的、簡化過頭
    // 的送出邏輯：只彈確認框、清計時器、直接 navigate，完全沒有呼叫
    // uploadSituationDB／trackEvent，也沒有寫 sessionStorage fallback、沒有帶
    // situationID——使用者點側邊欄那顆「繳交試卷」，作答結果會直接遺失。
    const handleSubmit = async () => {
        if (isSubmitting) return;
        const unanswered = userAnswers.filter(a => a === null).length;
        if (unanswered > 0) {
            const confirmSubmit = await confirmAction({
                title: "還有題目沒有作答",
                message: <p className="mb-0">還有 {unanswered} 題尚未作答，確定要現在繳交嗎？</p>,
                confirmLabel: "繳交試卷",
                cancelLabel: "回去作答",
                danger: false,
            });
            if (!confirmSubmit) {
                return;
            }
        }

        setIsSubmitting(true);
        setSubmitError("");
        trackQuizAnswers();

        let situationID = null;
        try {
            situationID = await handleUploadSituation();
        } catch (err) {
            console.error("儲存作答結果失敗：", err);
        }
        // 完成一次測驗算一次學習活動（P6-4）；儲存失敗不影響，因為使用者確實作答完了
        recordLearningActivity(userData?.uid, "quiz");
        if (!situationID) {
            // uploadSituationDB 失敗時回傳 undefined（它自己 catch 掉例外），
            // 不擋下導頁——既有的 sessionStorage fallback 仍能讓使用者看到這次
            // 的作答結果——但要讓使用者知道這次可能沒有真的存進資料庫，
            // 而不是讓他們以為分數已經存好了。
            setSubmitError("作答結果儲存失敗，這次的紀錄可能不會出現在「答題情形」裡。");
        }

        const fallbackData = {
            title: level_ch,
            tribe,
            // 稽核 FE4-14：成績單頁只在暫存的族語、等級與目前網址一致且未過期時才採用這份暫存
            level: String(level),
            savedAt: Date.now(),
            questions: savedQuestions,
            answers: userAnswers,
            correctAnswers: quizInfo?.ans ?? [],
            // 這個頁面馬上就會被導走，上面的 submitError 使用者看不到；放在 fallback 裡，
            // 結果頁不論是從導頁狀態或 sessionStorage 讀到這份資料，都能顯示「沒有存進資料庫」的提示
            ...(situationID ? {} : { saveFailed: true }),
        };
        try {
            sessionStorage.setItem('quizFallback', JSON.stringify(fallbackData));
        } catch (err) {
            console.error("暫存作答結果失敗：", err);
        }

        setIsSubmitting(false);
        // 稽核 FE4-01：已經繳交，解除離開攔截；dirty 要等下一次 render 才變 false，
        // 所以緊接著的這次導頁要先用 allowNextNavigation 放行，否則會被自己攔下來多問一次。
        setSubmitted(true);
        allowNextNavigation();
        navigate(`${basePath}/${level}/submit`, {
            state: {
                situationID,
                fallback: fallbackData,
            }
        });
    };

    //載入題目畫面
    if (isLoading) {
        return (
            <div className="load-container" role="status">
                <div className="load-title">題目載入中...</div>
                {/* 載入指示：CSS 轉圈（銅褐，減少動態時靜止），取代原本紅色的紙飛機動畫 */}
                <div className="load-spinner" aria-hidden="true"></div>
            </div>
        );
    } else {
        if (!data || !data.parts || !data.parts[0].questions || data.parts[0].questions.length === 0) {
            return (
                <div className="quiz-load-error text-center py-5">
                    <p>測驗資料載入失敗，請重試。</p>
                    <button onClick={retry}>重新載入</button>
                </div>
            );
        }

        // 題目建立失敗時如果只是讓繳交靜默失效，使用者會以為按鈕壞了；
        // 這裡明確擋在作答之前並給重試入口（見 useQuizPanelData 的 uploadFailed）。
        if (uploadFailed) {
            return (
                <div className="quiz-load-error text-center py-5">
                    <p>測驗建立失敗，作答結果將無法儲存，請重試。</p>
                    <button onClick={retry}>重新載入</button>
                </div>
            );
        }

        const currentQuestion = data.parts[0].questions[currentQuestionIndex];
        const currentType = data.parts[0].type;

        return (
            <div className="panel-container">
                <div className="panel-quiz-container">
                    <div className="panel-header">
                        <button
                            className="exit-btn"
                            onClick={async () => {
                                const isConfirmed = await confirmAction({
                                    title: "離開測驗？",
                                    message: <p className="mb-0">未完成的測驗將不會儲存。</p>,
                                    confirmLabel: "離開測驗",
                                    cancelLabel: "繼續作答",
                                });
                                if (isConfirmed) {
                                    // 稽核 FE4-01：使用者已在這個確認框同意放棄作答，不要再被離開攔截問第二次
                                    allowNextNavigation();
                                    navigate(basePath);
                                }
                            }}
                        >離開測驗</button>

                        <h2 ref={titleRef} tabIndex={-1}>{level_ch}</h2>

                        <div className="intro-container">
                            <button
                                type="button"
                                className="intro-btn"
                                aria-expanded={showIntro}
                                aria-controls="quiz-intro-box"
                                onClick={() => { setShowIntro(!showIntro) }}
                            >
                                <CircleHelp aria-hidden="true" />說明
                            </button>

                            {showIntro && (
                                <div className="intro-box" id="quiz-intro-box">
                                    <p className="parts-title">{data.parts[0].title.replace(/.*[:：]/, "")}</p>
                                    <p>{data.parts[0].intro}</p>
                                </div>
                            )}
                        </div>
                    </div>

                    <div>
                        <div className="question-container">
                            <div className="title-container">
                                <p><strong>題目{currentQuestionIndex + 1}：</strong></p>
                                {currentType === "true_false" && (
                                    <QuizAudioButton key={currentQuestionIndex} src={currentQuestion.audio} />
                                )}
                                {currentType === "choice" && (
                                    <p>{currentQuestion.question_ab}</p>
                                )}
                                <button
                                    type="button"
                                    className="star-btn"
                                    aria-pressed={userStars[currentQuestionIndex] === "T"}
                                    aria-label="標記待複習"
                                    onClick={handleToggleStar}
                                >
                                    <Star size={24} className={`${userStars[currentQuestionIndex] === "T" ? 'star' : ''}`} aria-hidden="true" />
                                </button>
                            </div>

                            {currentType === "true_false" && (
                                <TrueFalseQuestion
                                    question={currentQuestion}
                                    selected={userAnswers[currentQuestionIndex]}
                                    onSelect={handleAnswer}
                                />
                            )}

                            {currentType === "choice" && (
                                <ChoiceQuestion
                                    question={currentQuestion}
                                    selected={userAnswers[currentQuestionIndex]}
                                    onSelect={handleAnswer}
                                />
                            )}

                            {currentType === "matching" && (
                                <MatchingQuestion
                                    key={currentQuestionIndex}
                                    question={currentQuestion}
                                    answered={userAnswers[currentQuestionIndex] != null}
                                    resultValue={userAnswers[currentQuestionIndex]}
                                    onAnswer={handleAnswer}
                                />
                            )}

                            {currentType === "cloze" && (
                                <ClozeQuestion
                                    question={currentQuestion}
                                    selected={userAnswers[currentQuestionIndex]}
                                    onSelect={handleAnswer}
                                />
                            )}
                        </div>

                        <div className="navigation-buttons">
                            <button onClick={previousQuestion} disabled={currentQuestionIndex === 0}>
                                上一題
                            </button>
                            <button onClick={nextQuestion} disabled={currentQuestionIndex === data.parts[0].questions.length - 1}>
                                下一題
                            </button>
                        </div>
                    </div>
                    {submitError && <p className="quiz-submit-error" role="alert">{submitError}</p>}
                    <button className="submit-button" onClick={handleSubmit} disabled={isSubmitting || !online} aria-describedby={online ? undefined : "quiz-submit-offline"}>
                        {isSubmitting ? "送出中..." : "繳交試卷"}
                    </button>
                    <OfflineNotice online={online} id="quiz-submit-offline" action="繳交試卷" />
                </div>
                <AnswerBox
                    dataLen={dataLen}
                    userAnswers={userAnswers}
                    userStars={userStars}
                    currentQuestionIndex={currentQuestionIndex}
                    setCurrentQuestionIndex={goToQuestion}
                    onSubmit={handleSubmit}
                    isSubmitting={isSubmitting}
                />
            </div>
        );
    }
};
export default Panel;
