import { Link } from "react-router-dom";
import "../../static/css/_home/promoVideo.css";

/**
 * 首頁主打圖卡：沿用宣傳影片的外框與疊字樣式（同一個位置、同一種視覺），只是內容換成一張圖。
 * 有連結時整張卡可點；圖片載入失敗交給呼叫端決定退回什麼（onImageError），不留破圖。
 */
const HomeHeroCard = ({ hero, onImageError }) => {
    const { imageUrl, title, link } = hero;
    const stage = (
        <div className="home-promo__stage">
            <img className="home-promo__cover" src={imageUrl} alt="" decoding="async" fetchPriority="high" onError={onImageError} />
            {title && (
                <div className="home-promo__cap">
                    <h2 className="home-promo__title">{title}</h2>
                </div>
            )}
        </div>
    );
    // 沒有標題時連結就沒有文字可念，給一個說明用的名稱
    const linkLabel = title ? undefined : "前往主打內容";
    let content = stage;
    if (link && !link.external) {
        content = <Link className="home-hero__link" to={link.href} aria-label={linkLabel}>{stage}</Link>;
    } else if (link) {
        content = (
            <a className="home-hero__link" href={link.href} target="_blank" rel="noopener noreferrer" aria-label={linkLabel ? `${linkLabel}（另開新視窗）` : undefined}>
                {stage}
                {title && <span className="visually-hidden">（另開新視窗）</span>}
            </a>
        );
    }
    return (
        <section className="home-promo home-hero" aria-label="主打">
            <div className="home-promo__frame">{content}</div>
        </section>
    );
};

export default HomeHeroCard;
