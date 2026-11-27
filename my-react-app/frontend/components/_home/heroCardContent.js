import { classifyLink } from "./safeLinks";
import { safeImageUrl } from "./featuredTopicsContent";

const cleanText = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * 公開設定的 hero_* 欄位 → 主打圖卡要用的資料（稽核 FE2-02，HOMEPAGE_CONTRACT.md 4.3）。
 * 沒有影片時第一屏左欄的備援。一定要有可用的圖片才算有主打圖卡：只有標題或連結的卡片沒有東西可看，
 * 放出去等於一塊空框。圖片網址與專題卡片共用 safeImageUrl，連結與通知條共用 classifyLink。
 */
export function pickHeroCard(config) {
    const imageUrl = safeImageUrl(config?.hero_image_url);
    if (!imageUrl) return null;
    return {
        imageUrl,
        title: cleanText(config?.hero_title_override),
        link: classifyLink(cleanText(config?.hero_link_url)),
    };
}
