import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import RichTextRenderer from "../../components/_topic/RichTextRenderer";
import { formatArticleDate, hasDocContent } from "../../components/_topic/richText";
import { safeImageUrl } from "../../components/_home/featuredTopicsContent";
import { SITE_NAME } from "../routeMeta";
import { useHeadingToc, TOC_MIN_ITEMS } from "../../hooks/useHeadingToc";
import "../../static/css/_topic/index.css";

// 本期專題文章頁：首頁專題卡片點進來看到的內容，不用登入。
// 讀 /adminapi/public/featured-topics/<id>/；後端只看「已發布、沒被軟刪除」（featured_topic_views.py 的
// public_featured_topic_detail），不檢查有沒有內文，其餘（草稿、待審、下架、刪除、不存在）一律 404。
// 所以「已發布但內文是空的」專題讀得到，正文區要自己顯示籌備中說明（稽核 FE2-14）。
const TopicPage = () => {
    const { id } = useParams();
    const [topic, setTopic] = useState(null);
    // loading / ready / missing（404）/ error（其他失敗，可重試）
    const [state, setState] = useState("loading");
    const [reloadKey, setReloadKey] = useState(0);
    const [imageFailed, setImageFailed] = useState(false);

    useEffect(() => {
        let active = true;
        // 換文章或離開頁面時取消還在跑的舊請求，不只是丟掉結果
        const controller = new AbortController();
        setState("loading");
        setImageFailed(false);
        fetch(`/adminapi/public/featured-topics/${encodeURIComponent(id)}/`, { signal: controller.signal })
            .then((res) => {
                if (res.status === 404) return null;
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (!active) return;
                setTopic(data);
                setState(data ? "ready" : "missing");
            })
            .catch((err) => {
                if (!active) return;
                console.error("載入專題失敗：", err);
                setState("error");
            });
        return () => { active = false; controller.abort(); };
    }, [id, reloadKey]);

    // 分頁標題跟著文章走（路由規則只知道「本期專題」）
    useEffect(() => {
        if (state === "ready" && topic?.title) document.title = `${topic.title}｜${SITE_NAME}`;
    }, [state, topic]);

    const retry = useCallback(() => setReloadKey((n) => n + 1), []);
    const bodyRef = useRef(null);
    const toc = useHeadingToc(bodyRef, state === "ready", "tpage-sec", [topic]);

    if (state === "loading") {
        return (
            <div className="yy-page tpage-page" aria-busy="true">
                <div className="tpage-skeleton" aria-hidden="true">
                    <span className="yy-skeleton tpage-skeleton__line tpage-skeleton__line--short" />
                    <span className="yy-skeleton tpage-skeleton__line tpage-skeleton__line--title" />
                    <span className="yy-skeleton tpage-skeleton__image" />
                    {[0, 1, 2, 3].map((i) => <span className="yy-skeleton tpage-skeleton__line" key={i} />)}
                </div>
                <p className="visually-hidden" role="status">載入中…</p>
            </div>
        );
    }

    if (state !== "ready") {
        return (
            <div className="yy-page tpage-page">
                <div className="tpage-state" role={state === "error" ? "alert" : undefined}>
                    <h1 className="tpage-state__title">{state === "missing" ? "找不到這篇專題" : "目前無法載入專題"}</h1>
                    <p>{state === "missing" ? "這篇專題可能已下架，或網址不正確。" : "請稍後再試。"}</p>
                    <div className="tpage-state__actions">
                        {state === "error" && <button type="button" className="tpage-btn" onClick={retry}>重新載入</button>}
                        <Link className="tpage-btn tpage-btn--ghost" to="/">回首頁</Link>
                    </div>
                </div>
            </div>
        );
    }

    const date = formatArticleDate(topic.published_at);
    // 稽核 FE2-17：頭圖與首頁專題卡片用同一支 safeImageUrl 過濾，不合格的網址就不輸出圖區
    const imageUrl = safeImageUrl(topic.image_url);
    const showImage = Boolean(imageUrl) && !imageFailed;
    // 稽核 FE2-14：已發布但沒有可讀內容（沒有文字、圖片、影片）時，正文區不留白，說明內容還在準備
    const hasBody = hasDocContent(topic.content);

    return (
        <div className="yy-page tpage-page">
            <article className="tpage-article">
                <header className="tpage-head">
                    <Link className="tpage-back" to="/">← 回首頁</Link>
                    {topic.category_label && <span className="tpage-kicker">{topic.category_label}</span>}
                    <h1 className="tpage-title">{topic.title}</h1>
                    {topic.summary && <p className="tpage-lede">{topic.summary}</p>}
                    {(topic.source_label || date) && (
                        <p className="tpage-byline">
                            {topic.source_label && <span>{topic.source_label}</span>}
                            {date && <time dateTime={topic.published_at}>{date}</time>}
                        </p>
                    )}
                </header>

                {showImage && (
                    <figure className="tpage-figure">
                        <img src={imageUrl} alt="" decoding="async" onError={() => setImageFailed(true)} />
                        {topic.image_caption && <figcaption>{topic.image_caption}</figcaption>}
                    </figure>
                )}

                {toc.length >= TOC_MIN_ITEMS && (
                    <nav className="tpage-toc" aria-label="本文目錄">
                        <p className="tpage-toc-title">本文目錄</p>
                        <ol>{toc.map((item) => <li key={item.id}><a href={`#${item.id}`}>{item.title}</a></li>)}</ol>
                    </nav>
                )}
                <div className="tpage-body" ref={bodyRef}>
                    {hasBody
                        ? <RichTextRenderer doc={topic.content} />
                        : <p className="tpage-pending">內容籌備中，請稍後再來。</p>}
                </div>

                <footer className="tpage-foot">
                    <Link className="tpage-btn tpage-btn--ghost" to="/">← 回首頁看其他專題</Link>
                </footer>
            </article>
        </div>
    );
};

export default TopicPage;
