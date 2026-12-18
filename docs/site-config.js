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
 *   Сайт підставляє name у шапку, підвал, заголовки сторінок і тексти. Статичні мета-теги
 *   (<title>, og:*, twitter:*, JSON-LD) у <head> index.html JS не змінює — їх правте там.
 *   «Stanley» — це бренд товару, який ми перепродаємо, а не назва магазину.
 */
window.STANLEY_API_BASE = "https://npbot-production.up.railway.app";

window.SITE_BRAND = {
  name: "StanSmay",              // назва магазину на сайті
  telegramBot: "StanSmayBot",    // Telegram-бот магазину (без @)
  instagram: "stansmay.ua",    // Instagram (без @)
  viber: "",                     // Viber (номер без +); порожньо = на сайті не показується
  phone: "",                     // телефон для дзвінків, напр. "+380 67 000 00 00"; порожньо = не показується
};

/* Рекламні пікселі основного сайту. "" — вимкнено (нічого не завантажується).
   Лендинг /go/ бере свої з go/config.js (pixels). */
window.SITE_PIXELS = {
  meta: "1936991867285912", // Meta Pixel «StanSmay сайт» (Events Manager)
};
