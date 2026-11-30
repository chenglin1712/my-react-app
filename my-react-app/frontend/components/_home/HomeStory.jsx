import { useEffect, useRef, useState } from "react";
import "../../static/css/_home/story.css";
import { storyProgress, stepForProgress } from "./storyMath";
import { STORY_KICKER, STORY_STEPS } from "./storyContent";

// 首頁捲動敘事「一個詞的旅程」（首頁設計稿，動態強度 9）。
// 桌面：整段釘在畫面上，隨捲動依序切換各步，左側圖樣層一層層往上蓋、大字換成該步的字。
// 手機與窄螢幕：不釘住，各步全部展開、左側只留第一層圖樣。減少動態時仍隨捲動換步，但不做任何轉場。
// 各步的文字永遠都在畫面上（沒被 display:none），報讀器與鍵盤使用者不需要捲動就能讀完整段。
// 內容（小標、步驟、織紋）由後台設定，傳進來之前已經過 resolveStory 的檢查；沒傳就用預設。

// 寬螢幕、而且視窗夠高才釘住；斷點與 story.css 的 (max-width: 900px), (max-height: 36.25em) 互補
// （FE2-07：太矮的視窗放不下釘住的舞台，CSS 改成堆疊版，這裡也要跟著不依捲動換步）
const WIDE = "(min-width: 901px) and (min-height: 36.3125em)";

// 略過連結的目標選擇器可能是後台或呼叫端傳來的字串，寫錯也不能讓點擊壞掉
const findTarget = (selector) => {
    try {
        return selector ? document.querySelector(selector) : null;
    } catch {
        return null;
    }
};

const HomeStory = ({ skipTo = "#home-topics", kicker = STORY_KICKER, steps = STORY_STEPS }) => {
    const sectionRef = useRef(null);
    const stageRef = useRef(null);
    const cueRef = useRef(null);
    const progressRef = useRef(null);
    const endRef = useRef(null);
    const count = steps.length;
    const [step, setStep] = useState(0);
    const [swapping, setSwapping] = useState(false);
    const [glyphStep, setGlyphStep] = useState(0);
    // 後台改步數後，目前停留的步驟不能超出範圍
    const current = Math.min(step, count - 1);
    const glyphIndex = Math.min(glyphStep, count - 1);

    useEffect(() => {
        const section = sectionRef.current;
        const stage = stageRef.current;
        if (!section || !stage || typeof window.matchMedia !== "function") return undefined;
        const mq = window.matchMedia(WIDE);
        let frame = 0;

        const update = () => {
            frame = 0;
            if (!mq.matches) return;
            const rect = section.getBoundingClientRect();
            const p = storyProgress({ sectionTop: rect.top, sectionHeight: rect.height, stageHeight: stage.offsetHeight });
            setStep(stepForProgress(p, count));
            // 進度條與提示用 CSS 變數直接寫在元素上，不經過 React 重繪。
            // D2-12：--story-f 只寫在進度條容器（唯一讀它的地方），不寫在舞台，免得整個子樹每幀重算樣式
            progressRef.current?.style.setProperty("--story-f", (p * count).toFixed(3));
            if (cueRef.current) {
                cueRef.current.style.setProperty("--story-p", p.toFixed(3));
                cueRef.current.dataset.done = p > 0.92 ? "true" : "false";
            }
        };
        const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(update); };

        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", onScroll);
        mq.addEventListener?.("change", onScroll);
        update();
        return () => {
            window.removeEventListener("scroll", onScroll);
            window.removeEventListener("resize", onScroll);
            mq.removeEventListener?.("change", onScroll);
            if (frame) window.cancelAnimationFrame(frame);
        };
    }, [count]);

    // 大字換步：先淡出、換字、再彈回來（淡出 180ms，字換完才上場）
    useEffect(() => {
        if (current === glyphIndex) return undefined;
        setSwapping(true);
        const t = setTimeout(() => { setGlyphStep(current); setSwapping(false); }, 180);
        return () => clearTimeout(t);
    }, [current, glyphIndex]);

    // FE2-13：#home-topics 要等專題載完才出現（也可能整段不顯示），這時錨點連結按了沒反應。
    // 目標在就照瀏覽器原本的錨點行為；不在就跳到本段結尾一定存在的錨點，焦點也移過去，鍵盤使用者從下一段接著走
    const onSkip = (event) => {
        if (findTarget(skipTo)) return;
        event.preventDefault();
        const end = endRef.current;
        if (!end) return;
        // 只用 focus() 會把錨點捲到視窗底緣，畫面停在敘事的最後；要捲到視窗上方（貼頂選單的高度由 CSS 的 scroll-margin-top 讓開）
        end.focus({ preventScroll: true });
        end.scrollIntoView?.({ block: "start" });
    };

    return (
        <>
        <section className="home-story" ref={sectionRef} aria-label={kicker} data-count={count} style={{ "--story-n": count }}>
            <div className="home-story__stage" ref={stageRef}>
                <div className="home-story__art" aria-hidden="true">
                    <div className="home-story__progress" ref={progressRef}>
                        {steps.map((s, i) => <i key={`${i}-${s.title}`}><b style={{ "--i": i }} /></i>)}
                    </div>
                    {steps.map((s, i) => (
                        <div key={`${i}-${s.title}`} className={`home-story__layer home-story__layer--${s.pattern}${i === 0 ? " is-first" : ""}${i <= current ? " is-on" : ""}`} />
                    ))}
                    <div className={`home-story__glyph${swapping ? " is-swapping" : ""}`}>{steps[glyphIndex].glyph}</div>
                </div>

                <div className="home-story__copy">
                    {/* FE2-13：首頁唯一的 h1 是刊頭，其他區段標題都是 h2；小標用 h2、各步標題用 h3，
                        報讀器用標題導覽才找得到這一段。外觀由 story.css 沿用原本的 class 與選擇器 */}
                    <h2 className="home-story__kicker">{kicker}</h2>
                    <ol className="home-story__steps">
                        {steps.map((s, i) => (
                            <li key={`${i}-${s.title}`} className={`home-story__step${i === current ? " is-on" : ""}`}>
                                <span className="home-story__num" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
                                <h3>{s.title}</h3>
                                <p>{s.text}</p>
                            </li>
                        ))}
                    </ol>
                    <span className="home-story__cue" ref={cueRef} aria-hidden="true">繼續往下捲動</span>
                    <a className="home-story__skip" href={skipTo} onClick={onSkip}>略過這一段 →</a>
                </div>
            </div>
        </section>
        {/* 略過連結的後備目標：緊接在本段之後、高度 0，不佔版面；tabIndex=-1 讓它能接焦點但不進 Tab 順序 */}
        <div className="home-story__end" ref={endRef} tabIndex={-1} />
        </>
    );
};

export default HomeStory;
