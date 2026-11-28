import "../../static/css/_quiz/quiz_panel_start.css"
import { useNavigate } from "react-router-dom";
import StepBar from "../ui/StepBar";
import { QUIZ_LEVELS } from "./quizLevels";

const QUIZ_STEPS = ["選擇族語", "選擇等級", "開始作答", "成績單"];

const Panel_Start = ({ tribe = "tayal" }) => {
    const navigate = useNavigate();
    const basePath = tribe === "tayal" ? "/quiz" : `/quiz/${tribe}`;

    return (
        <div className="panel-start-container">
            <div style={{ marginBottom: 22 }}>
                <StepBar steps={QUIZ_STEPS} current={2} />
            </div>

            <div className="panel-start-card">
                <p className="panel-subtitle">請選擇你的測驗等級</p>

                <div className="level-selection">
                    {QUIZ_LEVELS.map((level) => (
                        <div
                            key={level.id}
                            className={`level-card level-${level.id} ${level.disabled ? "disabled" : ""}`}
                        >
                            {/* 推薦：膠囊小標籤加文字（P4-7），不是貼紙；標籤在卡片上緣，不蓋住等級徽章 */}
                            {level.recommended && <span className="level-recommend-tag" aria-hidden="true">推薦</span>}

                            <div className="level-card-icon">
                                <span className="level-icon-text">{level.short}</span>
                            </div>

                            <div className="level-card-title">
                                {level.name}
                                {level.recommended && <span className="visually-hidden">（推薦）</span>}
                            </div>

                            <div className="level-card-info">
                                <span className="level-type-label">{level.typeLabel}</span>
                                <span>預計時間：{level.estimatedTime}</span>
                            </div>

                            {/* 稽核 FE4-19：四顆按鈕原本名稱都是「選擇」，報讀器的按鈕清單分不出是哪個等級。
                                名稱包含可見文字「選擇」／「尚未開放」（符合「標籤含可見文字」），再補上等級與題型。 */}
                            <button
                                type="button"
                                className="level-card-btn"
                                aria-label={level.disabled ? `${level.name}（${level.typeLabel}）尚未開放` : `選擇${level.name}（${level.typeLabel}）`}
                                disabled={level.disabled}
                                onClick={() => navigate(`${basePath}/${level.id}`)}
                            >
                                {level.disabled ? "尚未開放" : "選擇"}
                            </button>
                        </div>
                    ))}
                </div>

                <div className="scenario-entry">
                    <div>
                        <span className="scenario-entry-badge">非官方分級練習</span>
                        <h3>生活情境對話</h3>
                        <p>
                            閱讀生活情境，從四個族語對話選項中選出最合適的回應，
                            每題作答後立即查看答案。
                        </p>
                    </div>
                    <button
                        type="button"
                        className="scenario-entry-btn"
                        onClick={() => navigate(`${basePath}/scenario`)}
                    >
                        開始情境練習
                    </button>
                </div>
            </div>

        </div>
    );
};
export default Panel_Start;