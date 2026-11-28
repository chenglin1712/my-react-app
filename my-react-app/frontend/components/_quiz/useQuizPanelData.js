import { useEffect, useState } from "react";
import { apiGet } from "../../utils/apiClient";
import { apiUrl } from "../../utils/apiUrls";

// 依題型把後端原始題目格式整理成要存進資料庫的格式，跟畫面顯示用的欄位對應。
function formatQuestionForUpload(type, q) {
    if (type === "true_false") {
        return {
            question_ab: q.question_ab,
            image: q.image,
            audio: q.audio,
            options: { "1": "O (符合)", "2": "X (不符合)" },
            answer: q.answer,
        };
    }
    if (type === "choice") {
        return {
            question_ab: q.question_ab,
            question_ch: q.question_ch,
            audio: q.audio,
            images: { A: q.imageA, B: q.imageB, C: q.imageC },
            answer: parseInt(q.answer),
        };
    }
    if (type === "matching") {
        return { pairs: q.pairs, answer: q.answer };
    }
    if (type === "cloze") {
        return {
            passage_ab: q.passage_ab,
            passage_ch: q.passage_ch,
            options: q.options,
            answer: parseInt(q.answer),
        };
    }
    return undefined;
}

/**
 * quiz_panel.jsx 的「取得後端測驗資料 -> 整理成要存的格式 -> 寫入資料庫 -> 預先
 * 載入題目圖片」這條資料流程，以及跟著資料一起重置的作答狀態（userAnswers／
 * userStars／currentQuestionIndex，資料重新載入時必須同一時機一起重置，
 * 故意跟資料流程放在同一個 hook，不拆到呼叫端避免時機沒對齊）。
 */
/**
 * 這一頁的「身分」——切換等級或族語就是換一份測驗。
 *
 * level_ch 只是 level 的顯示用中文（見 quiz_panel.jsx），不列入身分，
 * 避免同一份測驗因為顯示字串而被誤判成兩份。
 */
const quizKeyOf = (tribe, level) => `${tribe}:${level}`;

export function useQuizPanelData(level, tribe) {
    const quizKey = quizKeyOf(tribe, level);

    // 資料連同「它是為了哪一份測驗抓回來的」一起存（FE-10）。原本只存
    // responseData 本身，上傳的 effect 無從得知手上這份資料對應的是哪個
    // 等級／族語，切換等級時就會拿舊題目配新標籤寫進 Firestore。
    const [dataState, setDataState] = useState({ key: null, payload: [] });
    const data = dataState.payload;

    const [dataLen, setDataLen] = useState(0);
    const [isLoading, setIsLoading] = useState(true);
    const [quizInfo, setQuizInfo] = useState(null);
    const [savedQuestions, setSavedQuestions] = useState([]);
    const [retryCount, setRetryCount] = useState(0);
    // uploadQuizDB 失敗時是回傳 null（它自己 catch 掉例外），不會拋出來。
    // 少了這個旗標，quizInfo 會停在 null，使用者按「繳交」時呼叫端的
    // `if (!quizInfo) return;` 只是靜默不動作——畫面沒有任何提示，看起來
    // 就像按鈕壞掉。這裡把失敗顯性化，讓畫面能給出錯誤與重試入口。
    // 稽核 FE4-16（驗證後修正）：原本是 effect 裡 setUploadFailed(true)，資料載入完成（isLoading=false）
    // 的那一個 render 還是 false，作答畫面會先閃一幀、再切到「測驗建立失敗」（連帶專注模式與標題焦點被觸發）。
    // 改成由「資料載入結果」直接推導：dataState 與 isLoading 在同一批次更新，這一個 render 就已經是失敗畫面。
    // 只認「這份資料是為目前這份測驗抓回來的」（FE-10），換等級時舊資料不會誤判。
    const hasQuestions = Boolean(data?.parts?.[0]?.questions);
    const uploadFailed = dataState.key === quizKey && hasQuestions
        && !(typeof data.quizId === "string" && data.quizId);

    const [userAnswers, setUserAnswers] = useState([]);
    const [userStars, setUserStars] = useState([]);
    const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);

    // 切換測驗的當下就把上一份的 quizInfo／savedQuestions 作廢。
    // quizInfo.ans 是批改用的正確答案、quizInfo.id 是要寫進 situations 的
    // 測驗文件 ID——新測驗還在載入時如果讓舊的 quizInfo 留著，使用者這段
    // 期間按繳交就會用「上一份測驗的答案」批改並記錄。呼叫端
    // （quiz_panel.jsx 的 handleUploadSituation）本來就有 `if (!quizInfo)
    // return;`，清成 null 正好讓繳交在這段期間安全地不動作。
    useEffect(() => {
        setQuizInfo(null);
        setSavedQuestions([]);
    }, [quizKey]);

    //取得後端初級測驗資料
    useEffect(() => {
        let isMounted = true;
        async function fetchData() {
            setIsLoading(true);
            try {
                const responseData = await apiGet(apiUrl('QUIZ'), { params: { level, tribe } });
                if (isMounted) {
                    setDataState({ key: quizKey, payload: responseData });
                    if (responseData && responseData.parts &&
                        responseData.parts[0] && responseData.parts[0].questions) {
                        // 稽核 FE4-16：原本這裡再 setTimeout 1000ms 才顯示題目，資料已經在手上，
                        // 使用者（連按「重新載入」也一樣）每次都白等 1 秒。改成資料一到就同步初始化。
                        // 不另設「最短顯示時間」：載入畫面只是文字加轉圈，網路請求本身就要時間，
                        // 刻意多留 300ms 只是把等待加回來；圖片已由下面的預載 effect 先行下載。
                        // isMounted 仍要檢查：使用者在請求途中切換等級／族語或按重試時，
                        // 舊請求晚回來不能用上一輪的資料蓋掉新一輪的作答進度。
                        const qLen = responseData.parts[0].questions.length;
                        setIsLoading(false);
                        setDataLen(qLen);
                        setUserAnswers(Array(qLen).fill(null));
                        setUserStars(Array(qLen).fill("F"));
                        setCurrentQuestionIndex(0);
                    } else {
                        setIsLoading(false);
                    }
                }
            } catch (error) {
                console.error('取得資料失敗: ', error);
                if (isMounted) {
                    setIsLoading(false);
                }
            }
        }
        fetchData();
        return () => {
            isMounted = false;
        };
    }, [level, tribe, retryCount, quizKey]);

    // 測驗題目由伺服器在出題時存進資料庫並回傳 quizId（S-06），前端不再自己寫入。
    // 只有「這份資料是為了目前這份測驗抓回來的」才採用（FE-10）：切換等級時 dataState 還是上一份測驗的內容，
    // 不比對 key 就會把上一份的 quizId 與答案當成新測驗的。
    useEffect(() => {
        if (dataState.key !== quizKey) return;
        if (!data || !data.parts || !data.parts[0]?.questions) return;

        const type = data.parts[0].type;
        const formatted = data.parts[0].questions.map((q) => formatQuestionForUpload(type, q));
        setSavedQuestions(formatted);
        // 伺服器沒有給 quizId（儲存失敗時整個請求會是 503，這裡是防禦）：作答結果無法儲存，要明確顯示失敗
        if (typeof data.quizId === "string" && data.quizId) {
            setQuizInfo({ id: data.quizId, ans: formatted.map((q) => q.answer) });
        } else {
            setQuizInfo(null);
        }
    }, [dataState, data, quizKey]);

    //在一開始先載入所有圖片，避免切換題目有延遲
    useEffect(() => {
        if (data?.parts?.[0]?.questions) {
            const type = data.parts[0].type;
            data.parts[0].questions.forEach((q) => {
                if (type === "true_false" && q.image) {
                    const img = new Image();
                    img.src = q.image;
                } else if (type === "choice") {
                    ["imageA", "imageB", "imageC"].forEach((key) => {
                        if (q[key]) {
                            const img = new Image();
                            img.src = q[key];
                        }
                    });
                }
            });
        }
    }, [data]);

    //點選星星
    const handleStar = () => {
        const updateStars = [...userStars];
        updateStars[currentQuestionIndex] = updateStars[currentQuestionIndex] === "T" ? "F" : "T";
        setUserStars(updateStars);
    };

    //點選選項
    const handleAnswer = (choice) => {
        const updateAns = [...userAnswers];
        updateAns[currentQuestionIndex] = choice;
        setUserAnswers(updateAns);
    };

    return {
        data, dataLen, isLoading, quizInfo, savedQuestions, uploadFailed,
        userAnswers, userStars, currentQuestionIndex, setCurrentQuestionIndex,
        handleStar, handleAnswer,
        retry: () => setRetryCount((c) => c + 1),
    };
}
