import { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiPost } from "../../utils/apiClient";
import { useAuth } from "../../src/userServives/authContext";
import { loadQuizModel, saveQuizModel } from "./quizModelService";
import { getWordNameForQuestion, buildResultAnalysis } from "./quizResultAnalysis";
import QuestionRenderer, { QUESTION_COMPONENTS } from "./quiz_recommon_question_renderer";
import "../../static/css/_quiz/quiz_recommon_question.css";
import "../../static/css/_quiz/quiz_focus.css";
import { apiUrl } from "../../utils/apiUrls";
import { confirmAction } from "@components/ui/ConfirmDialog";
import { useQuizFocusMode } from "./useQuizFocusMode";

const LOGIN_REQUIRED_MESSAGE = "請先登入後再開始測驗。";

// 每次作答一個 ID（稽核 BE4-12）：伺服器持有學習模型時，同一次作答重送不會重複計入。只能用英數、底線、連字號。
function newAttemptId() {
  const raw = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}

export default function RecommendedQuizQuestion({ tribe = "tayal" }) {
  const { userData, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  // 結果頁「練這條」帶來的指定詞綴（只在那一次導頁有；一般開始測驗沒有）
  const focusRule = useLocation().state?.focusRule;

  const [questionList, setQuestionList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  // 使用者的 IRT 學習模型（ability/user_errors/type_stats...），從 Firestore
  // users/{uid}.quiz_model 讀入，測驗過程中逐題更新，結束時寫回，
  // 讓下一次測驗的出題難度延續這一次的結果。放在 ref 而非 state：
  // 這份資料只餵給後端 API，不影響畫面渲染，不需要觸發 re-render。
  const userModelRef = useRef({});
  // 每題作答後後端回傳的詞素診斷（只有句子填空且功能開啟時才有），測驗結束時交給結果頁顯示。
  const ruleFeedbackRef = useRef([]);
  // 稽核 BE4-12：後端回 model_owner === "server" 代表 IRT 學習模型由伺服器持有並更新，前端就不能再把
  // 自己手上的那份寫回 Firestore（會蓋掉別的分頁寫進伺服器的進度）。旗標關閉時一直是 false，照舊寫回。
  const serverModelRef = useRef(false);
  // 稽核 BE4-11：伺服器判分的句子填空在按「確認」時就已送出作答；這裡暫存那次的回應，「下一題」時直接沿用，不再送一次。
  const presubmittedRef = useRef(null);
  const attemptIdRef = useRef(null);

  const [current, setCurrent] = useState(0);
  const [checked, setChecked] = useState(false);
  const [selected, setSelected] = useState(null);
  const [userAnswers, setUserAnswers] = useState([]);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [saveWarning, setSaveWarning] = useState("");

  // 作答專注模式（與基礎測驗一致，P4-10）：題目真的載入、可以作答之後才收起全站導覽與測驗選單。
  // 載入中與載入失敗的畫面沒有「離開測驗」，導覽要留著當出口。
  const quizReady = !loading && !loadError && questionList.length > 0;
  useQuizFocusMode(quizReady);

  // 計時（FE4-17）：只記開始時間，在 handleNext 用 Date.now() 相減。原本是兩個每秒
  // setInterval 更新的 state，畫面上從不顯示，卻讓整個作答頁連同題型元件（含 dnd-kit
  // 的例句排列）每秒重新渲染一次。放 ref 不會觸發渲染，計時的意義不變：
  // 從題目可以作答起算，每換一題重新計算單題耗時。
  const quizStartRef = useRef(null);
  const questionStartRef = useRef(null);
  const elapsedSeconds = (startRef) =>
    startRef.current == null ? 0 : Math.floor((Date.now() - startRef.current) / 1000);

  // 載入失敗時「重新載入」用（FE4-18）：改變這個值就會重跑下面的載入 effect。
  const [reloadKey, setReloadKey] = useState(0);

  // 焦點管理（FE4-04）：題型元件按「確認」後，確認鈕會被結果文字取代而卸載，焦點會掉到 body；
  // 改把焦點移到「下一題」鈕。換題後「下一題」鈕又變成 disabled，焦點移到新題目的題號。
  const nextButtonRef = useRef(null);
  const stepLabelRef = useRef(null);
  const prevCurrentRef = useRef(current);

  useEffect(() => {
    if (checked) nextButtonRef.current?.focus();
  }, [checked]);

  useEffect(() => {
    if (prevCurrentRef.current === current) return;
    prevCurrentRef.current = current;
    stepLabelRef.current?.focus();
  }, [current]);

  useEffect(() => {
    let cancelled = false;

    // 切換族語／使用者身分就是換一份新的測驗——上一份測驗殘留的作答進度、
    // 計時、IRT 模型都要歸零，不然新題目載入後可能沿用舊測驗的 current／
    // answers／計時，current 甚至可能超出新題數。
    setCurrent(0);
    setChecked(false);
    setSelected(null);
    setUserAnswers([]);
    quizStartRef.current = null;
    questionStartRef.current = null;
    setSaveWarning("");
    userModelRef.current = {};
    ruleFeedbackRef.current = [];
    serverModelRef.current = false;
    presubmittedRef.current = null;
    attemptIdRef.current = null;

    const loadQuiz = async () => {
      // 登入狀態還在確認：維持「載入中」。確認完仍沒有使用者（未登入或登入已過期）：
      // 不能留在載入中（初始值是 true，提早 return 就永遠不會變），要明確告訴使用者。
      if (authLoading) return;
      if (!userData?.uid) {
        setLoadError(LOGIN_REQUIRED_MESSAGE);
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const storedModel = await loadQuizModel(userData.uid);
        if (cancelled) return;
        userModelRef.current = storedModel;

        const data = await apiPost(
          apiUrl('GENERATE_QUIZ'),
          storedModel,
          { params: focusRule ? { tribe, focus_rule: focusRule } : { tribe } }
        );
        if (cancelled) return;
        serverModelRef.current = data.model_owner === "server";

        // canonical 的 id/type/difficulty/meta 要放在 payload 之後展開，
        // 不然如果 payload 裡剛好也帶了同名欄位，會因為物件字面量後寫的
        // 屬性覆蓋前面，把這裡指定的正確值蓋掉。
        const flat = (data.questions || []).map((q) => ({
          ...q.payload,
          id: q.id,
          type: q.type,
          difficulty: q.difficulty,
          meta: q.meta,
        }));
        setQuestionList(flat);
      } catch (err) {
        console.error("載入薦讀測驗題目失敗:", err.data ?? err.message);
        if (!cancelled) setLoadError("題目載入失敗，請稍後再試。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadQuiz();
    return () => { cancelled = true; };
  }, [userData?.uid, authLoading, tribe, focusRule, reloadKey]);

  // 題目載入完成、且真的有題目可作答才開始計時——載入失敗或題目為空時不計時
  // （沿用原本計時器的條件）。重新載入、換族語都會先讓 quizReady 變回 false，再變 true 時重新起算。
  useEffect(() => {
    if (!quizReady) return;
    const now = Date.now();
    quizStartRef.current = now;
    questionStartRef.current = now;
  }, [quizReady]);

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const submitAnswer = (currentQ, { correct, userAnswer, questionTime, serverGraded }) => {
    if (!attemptIdRef.current) attemptIdRef.current = newAttemptId();
    return apiPost(
      apiUrl('SUBMIT_QUIZ_ANSWER'),
      {
        user_data: userModelRef.current,
        answer: {
          question_id: currentQ.id,
          question_type: currentQ.type,
          word_name: getWordNameForQuestion(currentQ),
          correct: !!correct,
          time_spent: questionTime,
          attempt_id: attemptIdRef.current,
          // 句子填空才有：所選的選項，以及出題時伺服器簽發的診斷 token（沒有就省略）。
          ...(currentQ.type === "sentence-fill" && userAnswer
            ? { selected_option: userAnswer, question_token: currentQ.questionToken || undefined }
            : {}),
          ...(serverGraded ? { server_graded: true } : {}),
        },
      },
      { params: { tribe } }
    );
  };

  // 稽核 BE4-11：題目沒附正解時，句子填空按「確認」就呼叫這裡，由伺服器判分並帶回正解。
  // 失敗就丟出例外，讓題型元件顯示「再按一次確認」；同一題重送沿用同一個 attempt_id 與 token，伺服器不會重複計入。
  const gradeOnServer = async (userAnswer) => {
    const currentQ = questionList[current];
    const questionTime = elapsedSeconds(questionStartRef);
    const data = await submitAnswer(currentQ, { correct: false, userAnswer, questionTime, serverGraded: true });
    if (!data?.graded) throw new Error("伺服器沒有回傳判分結果");
    presubmittedRef.current = { id: currentQ.id, data, questionTime };
    return data.graded;
  };

  const applySubmitResponse = (currentQ, data) => {
    userModelRef.current = data.user_model;
    if (data.model_owner === "server") serverModelRef.current = true;
    if (data.diagnosis) {
      ruleFeedbackRef.current.push({ id: currentQ.id, diagnosis: data.diagnosis, ruleUpdate: data.rule_update || null });
    }
  };

  const handleNext = async () => {
    // isAdvancing 防止快速連點「下一題」造成同一題答案被記錄兩次、
    // 同一次作答送兩次 API。
    if (!selected || isAdvancing) return;
    setIsAdvancing(true);
    const presubmitted = presubmittedRef.current?.id === questionList[current]?.id ? presubmittedRef.current : null;
    // 在送出 API 之前就取時間：單題耗時不該把等待伺服器回應的時間算進去（與原本每秒累加的 state 一致）。
    // 伺服器判分的題目在按「確認」時就送出了，用那時候的時間。
    const questionTime = presubmitted ? presubmitted.questionTime : elapsedSeconds(questionStartRef);
    const totalTime = elapsedSeconds(quizStartRef);

    try {
      // 使用各題型回傳的正確狀態
      const isCorrect = selected?.result;

      // 更新答題紀錄，加入 questionTime
      const currentQ = questionList[current];
      const updatedAnswers = [
        ...userAnswers,
        {
          id: currentQ.id,
          type: currentQ.type,
          question: selected.question,
          answer: selected.answer,
          userAnswer: selected.userAnswer,
          correct: isCorrect,
          correctAnswer: selected.correctAnswer,
          timeSpent: questionTime, // ✅ 記錄作答時間
        },
      ];
      setUserAnswers(updatedAnswers);

      // 把這題的作答結果送回 IRT 引擎，更新 ability/user_errors，
      // 下一次 generate_quiz_frontend（不論是這次測驗還是下一次）都會依最新結果出題
      try {
        const data = presubmitted
          ? presubmitted.data
          : await submitAnswer(currentQ, {
            correct: isCorrect, userAnswer: selected.userAnswer, questionTime, serverGraded: !!currentQ.serverGraded,
          });
        applySubmitResponse(currentQ, data);
      } catch (err) {
        // 原本這裡失敗只 console，畫面完全不會顯示——使用者以為這次的
        // 學習進度有存到，實際上適性出題的模型沒有更新到。不擋下作答流程
        // （不然使用者會因為分析服務的問題被卡住），但要讓他們知道。
        console.error("提交答題紀錄失敗:", err.data ?? err.message);
        setSaveWarning("這次的作答結果可能沒有真的存進學習模型，適性出題可能不會反映最新進度。");
      }

      presubmittedRef.current = null;
      attemptIdRef.current = null;
      if (current + 1 < questionList.length) {
        setCurrent(current + 1);
        setChecked(false);
        setSelected(null);
        questionStartRef.current = Date.now(); // 下一題時間從現在起算
      } else {
        // 測驗結束，把最新的學習模型寫回 Firestore，下次測驗才能接續進度。
        // 伺服器持有模型（稽核 BE4-12）時每題都已由伺服器寫入，前端不再寫回。
        let modelSaveFailed = false;
        if (userData?.uid && !serverModelRef.current) {
          try {
            await saveQuizModel(userData.uid, userModelRef.current);
          } catch (err) {
            console.error("儲存學習模型失敗:", err.message);
            modelSaveFailed = true;
          }
        }

        // 測驗結束 → 導向結果頁
        const correctCount = updatedAnswers.filter((a) => a.correct).length;
        const accuracy = Math.round((correctCount / questionList.length) * 100);
        const { analysis, suggestion } = buildResultAnalysis(updatedAnswers);

        navigate("../result", {
          state: {
            totalTime: formatTime(totalTime),
            accuracy,
            userAnswers: updatedAnswers,
            analysis,
            suggestion,
            modelSaveFailed,
            tribe,
            ruleFeedback: ruleFeedbackRef.current,
          },
        });
      }
    } finally {
      setIsAdvancing(false);
    }
  };

  if (loading) {
    return (
      <div className="recommon-card" style={{ justifyContent: "center" }}>
        <p>題目載入中，請稍候...</p>
      </div>
    );
  }

  if (loadError || questionList.length === 0) {
    // FE4-18：原本只有一行文字，使用者只能自己重新整理或從側欄離開。比照基礎測驗與情境練習
    // 提供「重新載入」；未登入時重新載入也不會成功，只給回到選單的出口。
    const canRetry = loadError !== LOGIN_REQUIRED_MESSAGE;
    return (
      <div className="recommon-card" style={{ justifyContent: "center" }}>
        <p>{loadError || "目前沒有可用的題目，請稍後再試。"}</p>
        <div className="d-flex flex-wrap justify-content-center gap-2 mt-3">
          {canRetry && (
            <button type="button" className="custom-btn" onClick={() => setReloadKey((k) => k + 1)}>
              重新載入
            </button>
          )}
          <button type="button" className="custom-btn" onClick={() => navigate("..")}>
            返回測驗選單
          </button>
        </div>
      </div>
    );
  }

  const currentQuestion = questionList[current];

  // 後端回傳了目前無法呈現的題型時，與其讓使用者卡在一個「下一題」永遠
  // disabled 的畫面（未知題型沒有辦法呼叫 onConfirm），不如提供明確的
  // 離開出口。是否應該改成「跳過這一題」由產品決定，這裡先不臆測。
  if (!QUESTION_COMPONENTS[currentQuestion.type]) {
    return (
      <div className="recommon-card" style={{ justifyContent: "center" }}>
        <p>這一題的題型暫時無法顯示，請返回測驗選單重新開始。</p>
        <button type="button" className="custom-btn mt-3" onClick={() => navigate("..")}>
          返回測驗選單
        </button>
      </div>
    );
  }

  const leaveQuiz = async () => {
    const ok = await confirmAction({
      title: "離開測驗？",
      message: <p className="mb-0">未完成的測驗將不會儲存。</p>,
      confirmLabel: "離開測驗",
      cancelLabel: "繼續作答",
    });
    if (ok) navigate("..");
  };

  return (
    <div className="recommon-card">
      {/* 專注模式收起了導覽與側欄，這裡是唯一的出口 */}
      <button type="button" className="recommon-leave" onClick={leaveQuiz}>離開測驗</button>

      {/* 進度條 */}
      <div
        className="recommon-progress"
        role="progressbar"
        aria-label="作答進度"
        aria-valuemin="0"
        aria-valuemax={questionList.length}
        aria-valuenow={current + 1}
      >
        <div
          className="recommon-progress-fill"
          style={{ transform: `scaleX(${(current + 1) / questionList.length})` }}
        />
      </div>

      <h6 className="recommon-step-label" ref={stepLabelRef} tabIndex={-1}>
        第 {current + 1} / {questionList.length} 題
      </h6>

      {saveWarning && (
        <p className="quiz-recommon-save-warning" role="alert">
          {saveWarning}
        </p>
      )}

      {/* 題目區 */}
      <div className="flex flex-col items-center justify-center w-full overflow-auto">
        <QuestionRenderer
          // 題型元件（尤其 SentenceOrder／SentenceSpeak／WordMatch）自己持有一份
          // 只在掛載時初始化、或沒被完整重設的本地狀態（拖曳排序的字庫、錄音結果、
          // 配對進度……）。連續兩題剛好是同一種題型時 React 會沿用同一個元件實體，
          // 沒有 key 的話上一題的殘留狀態會被新題目繼承。用 key 強制每一題都重新掛載，
          // 跟 quiz_panel.jsx 的 MatchingQuestion 用 key={currentQuestionIndex} 是同一招。
          key={`${current}:${currentQuestion.id}`}
          question={currentQuestion}
          selected={selected}
          checked={checked}
          onSelect={(val) => setSelected(val)}
          onConfirm={() => { setChecked(true); }}
          onGrade={gradeOnServer}
        />
      </div>

      {/* 下一題按鈕 */}
      <div className="w-full flex justify-center mt-6" style={{ textAlign: "center" }}>
        <button
          type="button"
          ref={nextButtonRef}
          onClick={handleNext}
          className={`custom-btn mt-3 ${!checked || isAdvancing ? "opacity-50 cursor-not-allowed" : ""}`}
          disabled={!checked || isAdvancing}
          style={{ cursor: !checked || isAdvancing ? "not-allowed" : "pointer" }}
        >
          {current === questionList.length - 1 ? "結束測驗" : "下一題"}
        </button>
      </div>
    </div>
  );
}
