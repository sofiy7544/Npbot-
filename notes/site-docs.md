# Storefront `docs/` — notes for AI (kept OUT of docs/: everything in docs/ is public on the site) (GitHub Pages, stanleybrand.com.ua)

Static, no build: `cd docs && python3 -m http.server 8000`. Published from the live branch (see root CLAUDE.md).
- SPA = `index.html` + `app.js` (catalog, cart, checkout, hash routes). `shop.html`, `catalog.html`, `product.html` are
  redirect stubs for old links — keep them.
- `site-config.js` — hub URL (`STANLEY_API_BASE`), brand, pixels. `order-api.js` — posts orders to the hub (one POST,
  20 s timeout, no retry queue; a buyer's repeat submit is idempotent by order id), NP autocomplete. `catalog-sync.js` — prices/stock from `/api/public/catalog`. `track.js` — funnel analytics. `go/` — landing (own `config.js`).
- Payment texts: card only via Mono (no FOP transfer); keep in sync with `server/src/domain/shop-rules.ts`.
- Images in `img/` (AVIF via `scripts/make-avif.mjs`); `img/` is ~10 MB — don't list it whole.
- Probably unused (needs the owner's yes before deleting): `account-v3-patch.{js,css}`, part of `img/IMG_*.webp`, `img/cases/*`.

**22.12.2026 (audit) — `/go/`:** `landing.js` hides a model when none of its colours has a CRM `sku` (Quencher 30 oz is hidden;
its entry stays in `go/config.js` — add the SKUs and it is back; `?model=q30` opens the default model). Fallback prices in
`go/config.js` must equal CRM prices (ProTour 30 oz 2999, 20 oz 1999). The server rule for unknown SKUs is unchanged.

**26.12.2026 (audit, packages «Сайт»/«Екран CRM»):**
- `docs/np-number.js` (`window.npNumberFromText`) is a copy of `warehouseNumberFromText` in `server/src/domain/np-warehouses.ts`
  («вул. Садова 5» is not branch 5). `site-buyer.test.ts` runs the same cases through both; no regex lookbehind (Safari < 16.4).
- `POST /api/orders` returns `orderToken` (`ord_<id>_<HMAC>`, keyed with TG_BOT_TOKEN — never with the owner password) and, when Mono gave no link, `payRetry`. The site shows
  «Отримати посилання на оплату» → `POST /api/orders/pay-link` and «Статус замовлення в Telegram» → `t.me/<bot>?start=<orderToken>`
  (links the order to that Telegram; an order already linked to another chat is not taken over). Duplicates get both only if the phone matches.
- Availability in the static catalogue is not trusted: until `/api/public/catalog` answers the page says «Наявність уточнюється».
- NP hints down → visible message, 30 s pause; the branch must have a number or be picked from the list.
- Accessories by size: 40oz → ornament only, ProTour 30 → carry-all only, ProTour 20 → none (same rule 3 in `SalesAgent.ts`).
- Test with the DB: `npm run test:site-buyer`.

**28.12.2026 (design audit):**
- `docs/pages.css` = shared look (tokens, header, footer, buttons — same values as the inline CSS of `index.html`) for the separate pages
  `contacts.html`, `b2b.html`, `privacy.html`, `404.html`. Change a colour in `index.html` → change it there too.
- The checkout button shows what is paid by card NOW (`dueNowText` in `app.js`): COD → «зараз 200 ₴», full payment → the whole sum.
- Colour and accessory names in the Mini App come from `server/src/domain/product-labels.ts`; its test compares them with `docs/app.js` and
  `docs/catalog-map.js`. Orders keep the CRM names.

## Вид 28.12.2026 (один стиль на сайті, лендингу й окремих сторінках)

- Спільні правила: біле тло, товар на `#F5F5F3`, акцент — зелений `#1F4032` (логотип, верхня смуга, підвал, іконки), кути 8px,
  головна кнопка чорна, системний шрифт. Токени повторено в `index.html`, `pages.css` і в кінці `go/assets/landing.css` — міняти разом.
- Головна: темна сцена з новорічним роликом (на комп'ютері — `cinema/assets/hero-ny-film.mp4`, на телефоні — `img/hero/ny-hero.mp4`).
  Після свят: замінити кадри `img/hero/ny-*-wide.webp`, `ny-start/ny-end.webp` і ролики; у `cinema/assets` є несезонний `hero-film.mp4`.
- Термокухлі й аксесуари — окремі ряди (`gridHtml(list, true)` = рядок, що на телефоні гортається вбік). `pickSection` — порівняння моделей.
- `IG_PHOTOS` — лише знімки без старого водяного знака.
- Сторінка товару: ліворуч фото, опис і питання, праворуч блок покупки (липкий); аксесуар, що підходить, — одразу під кнопкою.

**28.12.2026 — сторінки товарів для Google (`docs/p/`):**
- `node scripts/build-product-pages.mjs` збирає `docs/p/<sku>.html`, `p/index.html`, `p/products.json` і рядки `/p/` у `sitemap.xml`. Назви, кольори й
  фото — з `app.js`, описи — з `catalog-data.json`, ціни й наявність — з CRM. Файли в `docs/p/` руками не правити (крім `p.css`, `p.js`).
  Змінили ціну в CRM, текст або фото — запустити ще раз; `google-feed.test.ts` (`npm run test:orders`) падає, якщо файли застаріли.
- `HOLD` у скрипті — товари, де фото не збігається з кольором / моделлю: без сторінки й без показу в Google, доки власник не звірить.
  `GTIN` — штрихкоди з коробок (перевіряється контрольна цифра); вигадувати не можна.
- Ціна й наявність є в самому HTML (вимога Google); `p.js` міняє їх, лише якщо в CRM інакше. «Купити» кладе товар у `dua_cart` → `/#checkout`.
- Товарний файл: `GET /api/public/google-feed.xml` (`SiteService.googleFeed`, `domain/google-feed.ts`) = тексти з `p/products.json` + ціни й
  наявність з CRM. Сайт недоступний і копії немає → 503.
