/* Налаштування сайту. Підключається першим — до всіх інших скриптів.
 *
 * STANLEY_API_BASE — адреса сервера Stanley Hub (папка server/ репозиторію), без слеша в кінці.
 *   Замовлення:        POST {BASE}/api/orders            (order-api.js)
 *   Нова Пошта:        GET  {BASE}/api/np/cities, /api/np/warehouses (order-api.js)
 *   Ціни/наявність:    GET  {BASE}/api/public/catalog    (catalog-sync.js)
 *   Аналітика:         POST {BASE}/api/public/track      (track.js)
 *   Порожньо → замовлення не надсилаються (покупець побачить помилку з контактами).
 *
 * SITE_BRAND — назва магазину та контакти в одному місці.
 *   Щоб перейменувати магазин (напр. на «StanSmay»): змініть name тут. Сайт підставить
 *   нову назву в шапку, підвал, заголовки сторінок і тексти. Статичні мета-теги для
 *   соцмереж (<title>, og:*, twitter:*, JSON-LD) у <head> index.html прочитати JS не
 *   можуть — їх змініть пошуком-заміною «stanley_brand_ua» в index.html (лише <head>).
 */
window.STANLEY_API_BASE = "https://npbot-production.up.railway.app";

window.SITE_BRAND = {
  name: "stanley_brand_ua",      // назва магазину на сайті
  telegramBot: "StanSmayBot",    // Telegram-бот магазину (без @)
  instagram: "stanley_brand_ua", // Instagram (без @)
};
