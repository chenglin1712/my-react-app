import News from "../../components/_home/news"
import HomeStory from "../../components/_home/HomeStory"
import { resolveStory } from "../../components/_home/storyContent"
import "../../static/css/_home/index.css"
import CertificationSection from "../../components/_home/calendar"
import { pickExamSchedule } from "../../components/_home/examScheduleContent"
import { useEffect, useState } from 'react';
import RevealOnView from "../../components/ui/RevealOnView";
import HomeTicker from "../../components/_home/Ticker";
import NoticeBar from "../../components/_home/NoticeBar";
import HomeMasthead from "../../components/_home/Masthead";
import HomePromoVideo, { HomePromoPlaceholder } from "../../components/_home/PromoVideo";
import HomeHeroCard from "../../components/_home/HeroCard";
import { pickHeroCard } from "../../components/_home/heroCardContent";
import FeaturedTopics from "../../components/_home/FeaturedTopics";
import { pickFeaturedTopics, DEMO_TOPICS } from "../../components/_home/featuredTopicsContent";
import { pickPromoVideo } from "../../components/_home/promoVideoContent";
import { useHomeNavSlot } from "../homeNavSlot";
import HomeIntro from "../../components/_home/HomeIntro";
import WeeklyDigestCard from "../../components/WeeklyDigestCard";
import { pickMastheadContent, HOME_LEDE } from "../../components/_home/mastheadContent";
import { mapAnnouncementToNewsItem, HOME_NEWS_MAX } from "../../components/_home/announcementContent";
import { apiUrl } from "../../utils/apiUrls";

// 後台首頁版位設定（見 backend/adminapi 的 HomepageConfig）還沒抓回來之前
// 就先用這組預設值渲染——刻意跟後端 model 的欄位預設值一致，這樣設定還沒
// 載入完成的那一瞬間畫面長相跟載入完成後（後台從沒改過設定時）完全一樣，
// 不會有「先顯示一種樣子、資料回來後又跳成另一種樣子」的畫面閃動。
const DEFAULT_HOMEPAGE_CONFIG = {
    show_news_section: true, show_calendar_section: true, news_display_count: 6,
    // 報頭與跑馬燈（S6-1，HOMEPAGE_CONTRACT.md 4.1）：預設全空，與後端預設一致，
    // 設定載入前、載入失敗、後台從沒填過時都不輸出跑馬燈、標語、引言
    marquee_items: [], show_marquee: true,
    tagline: '', show_tagline: true,
    quote_text: '', show_quote: true,
    // 宣傳影片（S6-2）：沒有啟用中的影片就是 null，宣傳區不輸出
    promo_video: null,
    // 頂部通知條（步驟 2-6）：後端只在已啟用、有文字、在有效期間內時給 {text, link_url}，其餘 null
    notice: null,
    // 捲動敘事（步驟 5-5）：null = 用前台內建的預設文案，見 storyContent.js 的 resolveStory
    story: null,
};

// 後台公告（backend/adminapi 的 Announcement，見 /adminapi/public/announcements/）
// 是首頁最新消息唯一的資料來源：爬蟲抓到的活動/考試消息會被後台同步機制
// （adminapi/crawler_sync.py）匯入成真正的 Announcement 資料列（source='crawler'），
// 首頁不再直接打 /crawler/news/——避免同一則活動被「即時爬蟲」跟「已匯入的後台公告」同時顯示兩次。
// 轉成 News.jsx 形狀的 mapping 在 announcementContent.js，「所有公告」頁共用同一份。

const HomePage = () => {
    // 合併後、還沒依 news_display_count 裁切的完整清單——裁切邏輯放在
    // render 階段直接算（見下面的 newsWithImage/newsWithoutImage），不是
    // fetch 完就裁切存進 state：後台公告／爬蟲消息的 fetch 跟首頁設定的
    // fetch 是各自獨立的兩個 effect，並行時哪個先回來沒有保證，如果在
    // fetch 完當下就用「當時的」news_display_count 裁切，設定比消息晚回來
    // 時裁切用的會是尚未套用後台設定的預設值，且之後也不會重新裁切。
    const [rawNews, setRawNews] = useState([]);
    // 族語認證時程走獨立端點（爬官網日程表再套後台覆寫），失敗只影響那一欄，可重新載入
    const [examSchedule, setExamSchedule] = useState(null);
    const [scheduleLoading, setScheduleLoading] = useState(true);
    const [scheduleError, setScheduleError] = useState(false);
    const [scheduleReloadKey, setScheduleReloadKey] = useState(0);
    // 本期專題走獨立端點，失敗只是不顯示這一區，不影響設定與公告
    const [featuredTopics, setFeaturedTopics] = useState([]);
    // 專題回來之前先不畫這一區，免得先閃出示意卡再換成真的
    const [topicsSettled, setTopicsSettled] = useState(false);
    const [newsError, setNewsError] = useState(false);
    const [newsLoading, setNewsLoading] = useState(true);
    const [homepageConfig, setHomepageConfig] = useState(DEFAULT_HOMEPAGE_CONFIG);
    // 設定回來（或失敗）之前不輸出捲動敘事：它占 2 個螢幕以上的高度，後台若關掉它，先出現再消失會讓下方內容大跳一次
    const [configSettled, setConfigSettled] = useState(false);
    // 重新載入最新消息：換一個 key 讓公告的 effect 重跑
    const [reloadKey, setReloadKey] = useState(0);
    // 主打圖卡的圖片載入失敗：記下是哪一張，換圖後就重新嘗試（稽核 FE2-02）
    const [failedHeroUrl, setFailedHeroUrl] = useState(null);
    // 主選單放在報頭下方（雜誌版）：登記這個空位，Navbar 會把自己畫進來
    const registerNavSlot = useHomeNavSlot()?.setSlot;

    useEffect(() => {
        let cancelled = false;
        fetch('/adminapi/public/homepage-config/')
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (cancelled) return;
                // 後端回傳整包直接覆蓋、沒跟預設值 merge 的話，未來後端漏帶
                // 某個欄位時，那個欄位會變成 undefined 而不是退回預設值。
                setHomepageConfig({ ...DEFAULT_HOMEPAGE_CONFIG, ...data });
                setConfigSettled(true);
            })
            .catch((err) => {
                if (cancelled) return;
                // 抓不到就維持預設值——首頁不能因為這個設定端點掛掉就整頁壞掉，
                // 預設值本身就是「後台從沒動過設定」時的正確畫面。
                console.error("載入首頁版位設定失敗：", err);
                setConfigSettled(true);
            });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        let cancelled = false;
        fetch('/adminapi/public/featured-topics/')
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (cancelled) return;
                setFeaturedTopics(pickFeaturedTopics(data));
                setTopicsSettled(true);
            })
            .catch((err) => {
                if (cancelled) return;
                console.error("載入本期專題失敗：", err);
                setFeaturedTopics([]);
                setTopicsSettled(true);
            });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        let cancelled = false;
        setNewsError(false);
        setNewsLoading(true);
        // 稽核 FE2-09：首頁最多只顯示 HOME_NEWS_MAX 則，不用後端預設的 20 則（每則還附完整內文）
        fetch(`/adminapi/public/announcements/?limit=${HOME_NEWS_MAX}`)
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (cancelled) return;
                // 所有分類的公告都進最新消息（考試類的標籤是「考試」）；
                // 右欄是認證「時程」，來源是考試時程端點，不是公告。
                setRawNews((data.results ?? []).map(mapAnnouncementToNewsItem));
                setNewsLoading(false);
            })
            .catch((err) => {
                if (cancelled) return;
                console.error("載入最新消息失敗：", err);
                setNewsError(true);
                setNewsLoading(false);
            });
        return () => { cancelled = true; };
    }, [reloadKey]);

    useEffect(() => {
        let cancelled = false;
        setScheduleError(false);
        setScheduleLoading(true);
        fetch(apiUrl('EXAM_SCHEDULE'))
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (cancelled) return;
                const picked = pickExamSchedule(data);
                if (!picked) throw new Error('時程資料格式不符');
                setExamSchedule(picked);
                setScheduleLoading(false);
            })
            .catch((err) => {
                if (cancelled) return;
                console.error("載入認證時程失敗：", err);
                setScheduleError(true);
                setScheduleLoading(false);
            });
        return () => { cancelled = true; };
    }, [scheduleReloadKey]);

    // news_display_count 是後台「消息區塊顯示筆數」設定（規劃文件 §3.2.3），
    // 裁切 rawNews 的總筆數，不是各自分開裁切——圖文版跟純文字版是同一份
    // 清單依有沒有圖片分流顯示，裁切要在分流之前做，不然「顯示 6 則」實際上
    // 會變成最多顯示 12 則（圖文各 6）。
    // 首頁只放最新的幾則（最多 HOME_NEWS_MAX 則），後台設定的筆數更少時照後台的；其餘到「所有公告」頁看
    const displayedNews = rawNews.slice(0, Math.min(HOME_NEWS_MAX, homepageConfig.news_display_count));
    const newsWithImage = displayedNews.filter((item) => item.image);
    const newsWithoutImage = displayedNews.filter((item) => !item.image);

    const { marqueeItems, tagline, quote } = pickMastheadContent(homepageConfig);
    const promoVideo = pickPromoVideo(homepageConfig.promo_video);
    const story = resolveStory(homepageConfig.story);
    // 稽核 FE2-02：示意卡（示意影片、示意專題）只給開發環境看版面；正式站給訪客的首頁不放施工中內容。
    // 在 render 時讀（不是模組層級），測試才能用 vi.stubEnv 切換 dev／prod。
    const allowDemo = import.meta.env.DEV;
    const heroCandidate = pickHeroCard(homepageConfig);
    const hero = heroCandidate && heroCandidate.imageUrl !== failedHeroUrl ? heroCandidate : null;
    // 第一屏左欄的主視覺，依序退回（HOMEPAGE_CONTRACT.md 4.3）：
    // 1. 有啟用中的影片 → 宣傳影片
    // 2. 設定還沒回來 → 先留一個同尺寸的空框（不放任何文字），設定帶影片回來時版面不會往下跳
    // 3. 沒有影片但後台設了主打圖（hero_*） → 主打圖卡
    // 4. 開發環境 → 示意卡（看版面用）；正式站 → 不輸出
    let leadMedia = null;
    if (promoVideo) {
        // 有啟用中的影片才輸出；換影片或媒體路徑、可播放狀態有變，就整個重建播放狀態
        leadMedia = <HomePromoVideo key={`${promoVideo.id}|${promoVideo.videoUrl}|${promoVideo.coverUrl}|${promoVideo.playable}`} video={promoVideo} />;
    } else if (!configSettled && !allowDemo) {
        leadMedia = (
            <div className="home-promo home-promo--pending" aria-hidden="true">
                <div className="home-promo__frame"><div className="home-promo__stage" /></div>
            </div>
        );
    } else if (hero) {
        leadMedia = <HomeHeroCard key={hero.imageUrl} hero={hero} onImageError={() => setFailedHeroUrl(hero.imageUrl)} />;
    } else if (allowDemo) {
        leadMedia = <HomePromoPlaceholder />;
    }
    // 第一屏左欄：主視覺加大標題與說明。兩者都沒有（正式站沒有影片、沒有主打圖、標語也關掉）時整欄不佔位，
    // 最新消息與認證時程重新分配欄寬佔滿第一屏（契約 4.3「整區隱藏並讓最新消息與認證公告佔滿」）
    const hasLead = Boolean(leadMedia) || Boolean(tagline);
    const topicsToShow = featuredTopics.length > 0 ? featuredTopics : (allowDemo ? DEMO_TOPICS : []);
    // 第一屏各欄的相對寬度（左欄 5、消息 4、公告 3），沒有的區塊不佔欄
    const firstScreenColumns = [
        hasLead ? 5 : 0,
        homepageConfig.show_news_section ? 4 : 0,
        homepageConfig.show_calendar_section ? 3 : 0,
    ].filter(Boolean);

    return (
        <div className="yy-page homepage">
            <NoticeBar notice={homepageConfig.notice} />
            {marqueeItems.length > 0 && <HomeTicker items={marqueeItems} />}
            <HomeMasthead quote={quote} tagline={tagline} />

            {/* 主選單的位置：Navbar 在首頁會用 portal 把自己畫進這裡（見 homeNavSlot.jsx） */}
            <div ref={registerNavSlot} className="home-nav-slot" />

            {/* 每週學習摘要（#25）：登入且有未關閉的摘要才輸出，其餘情況不佔位置 */}
            <WeeklyDigestCard variant="home" />

            {/* D2-20：第一屏一開始就在畫面內，不包 RevealOnView（等 IntersectionObserver 才淡入會讓內容先是透明、延後 LCP，
                列印也會空白）；改用一次性的 .yy-fade-up，內容一開始就在、只做 8px 淡入上移。第一屏以下的本期專題仍用捲到才進場。 */}
            {/* 第一屏：宣傳影片、活動消息、族語認證公告並排（1100px 以上），較窄的螢幕直向堆疊。
                欄寬比 5:4:3，缺的區塊不佔欄，剩下的重新分配；三塊都沒有就不輸出這一層。 */}
            {firstScreenColumns.length > 0 && (
                <div
                    className="home-first"
                    style={{ "--home-first-cols": firstScreenColumns.map((fr) => `minmax(0, ${fr}fr)`).join(" ") }}
                >
                    {hasLead && (
                        <div className="home-first__lead yy-fade-up">
                            {leadMedia}
                            <HomeIntro title={tagline} lede={HOME_LEDE} />
                        </div>
                    )}
                    {homepageConfig.show_news_section && (
                        <div className="yy-fade-up" style={{ animationDelay: "70ms" }}>
                            <News
                                withImage={newsWithImage}
                                withoutImage={newsWithoutImage}
                                loading={newsLoading}
                                error={newsError}
                                onRetry={() => setReloadKey((n) => n + 1)}
                            />
                        </div>
                    )}
                    {homepageConfig.show_calendar_section && (
                        <div className="yy-fade-up" style={{ animationDelay: "140ms" }}><CertificationSection
                                schedule={examSchedule}
                                loading={scheduleLoading}
                                error={scheduleError}
                                onRetry={() => setScheduleReloadKey((n) => n + 1)}
                            /></div>
                    )}
                </div>
            )}

            {/* 捲動敘事「一個詞的旅程」（首頁設計稿）：第一屏之後、本期專題之前；桌面釘住隨捲動換步，手機堆疊 */}
            {configSettled && story.enabled && <HomeStory skipTo="#home-topics" kicker={story.kicker} steps={story.steps} />}

            {/* 本期專題（稽核 FE2-02）：0 筆或載入失敗時正式站整區隱藏，只有開發環境放三張示意卡看版面。
                外層 #home-topics 一律保留：捲動敘事的「略過這一段」連到這裡，專題隱藏時仍要有落點。 */}
            <div id="home-topics">
                {topicsSettled && topicsToShow.length > 0 && (
                    <RevealOnView><FeaturedTopics topics={topicsToShow} /></RevealOnView>
                )}
            </div>
        </div>
    );
};
export default HomePage;
