import {
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import "../../static/css/_quiz/situation_0judy_1.css";
import { Star } from "lucide-react";
import ChartFigure from "../ui/ChartFigure";

// 稽核 FE4-22：圖表與星星的顏色一律取設計 token（var() 在 SVG 屬性與 style 都能解析），
// 不再寫死 hex，淺深色主題才會跟著換；強調色用 --yy-calm-accent（銅褐）。
const SituationSummary = ({ summary, radarData }) => {
  const ticks = [0, 20, 40, 60, 80, 100];
  const renderRadiusTick = ({ x, y, payload }) => (
    <text x={x} y={y + 15} textAnchor="middle" className="radar-axis-tick">
      {payload.value}
    </text>
  );

  const getDifficultyLevel = (difficulty) => {
    switch (difficulty) {
      case "初級": return 1;
      case "中級": return 2;
      case "中高級": return 3;
      case "高級": return 4;
      case "優級": return 5;
      default: return 0;
    }
  };
  const difficultyLevel = getDifficultyLevel(summary.level);

  const scored = radarData.filter((d) => Number.isFinite(d.score));
  const best = scored.reduce((a, b) => (b.score > a.score ? b : a), scored[0]);
  const worst = scored.reduce((a, b) => (b.score < a.score ? b : a), scored[0]);
  const radarSummary = scored.length
    ? `共 ${scored.length} 個面向，最高是「${best.category}」${best.score} 分，最低是「${worst.category}」${worst.score} 分。`
    : "目前還沒有各面向的分數。";

  return (
    <div className="situation-summary-container">
      {/* 左邊 - 建議卡片 */}
      <div className="summary-card">
        <h2 className="summary-title">建議</h2>
        <div className="summary-item">
          <span className="label">等級：</span>
          <span className="value">{summary.level}</span>
        </div>

        <div className="summary-item">
          <span className="label">難度：</span>
          <span className="value">
            {[...Array(5)].map((_, i) => (
              <Star
                key={i}
                size={18}
                strokeWidth={2}
                fill={i < difficultyLevel ? "var(--yy-calm-accent)" : "none"}
                color="var(--yy-calm-accent)"
                style={{ marginRight: "4px" }}
              />
            ))}
          </span>
        </div>

        <div className="summary-item">
          <span className="label">作答速度：</span>
          <span className="value">{summary.speed}</span>
        </div>

        <div className="summary-advice">{summary.advice}</div>
      </div>

      {/* 右邊 - 雷達圖 */}
      <ChartFigure
        className="summary-radar"
        title="各面向分數雷達圖"
        summary={radarSummary}
        columns={[{ key: "category", label: "面向" }, { key: "score", label: "分數" }]}
        rows={radarData.map((d) => ({ category: d.category, score: Number.isFinite(d.score) ? d.score : "無資料" }))}
      >
        <ResponsiveContainer width="100%" height={350}>
          <RadarChart cx="50%" cy="50%" outerRadius="80%" data={radarData}>
            <PolarGrid stroke="var(--yy-calm-line)" strokeOpacity={0.35} />
            <PolarAngleAxis
              dataKey="category"
              tick={{ fill: "var(--yy-calm-text)", fontSize: 14 }}
            />
            <PolarRadiusAxis domain={[0, 100]} ticks={ticks} tick={renderRadiusTick} axisLine={false} />
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--yy-calm-surface)",
                borderRadius: 'var(--yy-radius-tag)',
                border: "1.5px solid var(--yy-calm-line)",
                fontSize: 14,
                boxShadow: "var(--yy-elev-3)",
              }}
              labelStyle={{ color: "var(--yy-calm-text)", fontWeight: 600 }}
            />
            <Radar
              name="分數"
              dataKey="score"
              stroke="var(--yy-calm-accent)"
              fill="var(--yy-calm-accent)"
              fillOpacity={0.3}
              strokeWidth={2}
            />
          </RadarChart>
        </ResponsiveContainer>
      </ChartFigure>
    </div>
  );
};

export default SituationSummary;