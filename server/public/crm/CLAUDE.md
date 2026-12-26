# CRM web UI (vanilla JS, no build)

Files: `index.html`, `app.js` (≈450 KB — search it, don't read whole), `app.css`, `i18n.js` (every new string needs `[uk, ru, en]`),
`swarm.js` (login screen), `seasons.js`, `schema.js`. Served by `server.ts` (`CRM_FILES`). API → `presentation/http/CLAUDE.md`.
Check UI changes in the browser (desktop + phone width). Test: `npm run test:stage11`.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Stage 11** (README «Етап 11»): iOS-style CRM shell — `public/crm/{index.html,app.css,app.js,i18n.js}` only, no
migration. Phone (< 768 px): tab bar + «Ще» list, bottom sheets; desktop: sidebar + right panel (`#drawer`). Themes are
`light`/`dark`/auto(null); legacy `stanley` maps to `dark` (localStorage and server prefs; the server still accepts it).
Every new UI string needs a `P` entry `[uk, ru, en]` in `i18n.js` (`test:stage11` checks index.html + a phrase list).
Ads: `AdsService` takes `demoAllowed` (false in production) and exposes `connected`; demo rows (`accountId "demo"`)
are never snapshotted/counted, `dashboard.marketing.adsConnected` / `analytics.marketing.adsConnected` drive the
«Реклама не підключена» card. `GET /orders?receipt=1` + `dashboard.attention.receipts` feed «Потрібна дія».
Test: `npm run test:stage11` (optional Playwright part runs if `playwright` resolves).

**Login screen** (`public/crm/swarm.js`, served via `CRM_FILES` in `server.ts`): Canvas 2D «Swarm Rebuild» — ~300 procedurally drawn
tumbler stickers (no image files), 10 s intro once per browser session (`sessionStorage stanley_crm_swarm_seen`, later ×4 speed), skip
button / Esc, `prefers-reduced-motion` → final frame, stops and frees memory when `#login` gets `hidden` (MutationObserver). The form keeps
the old ids (`#loginForm`, `#loginName`, `#loginToken`, `#loginError`) and the same `/api/crm/login`. No self sign-up: the
«Створити акаунт» / «Забули пароль?» links only show help text.

**Seasonal effect** (`public/crm/seasons.js`, served via `CRM_FILES`): after login only (never on the login screen). Season from the
Kyiv date (Dec–Feb winter … Sep–Nov autumn); per-user prefs `season` (null = «Авто» | winter | spring | summer | autumn | off) and
`seasonLevel` (null/subtle = half | normal: 60 desktop / 25 phone) in `/me/prefs` (`PrefsSchema` in `crm-routes.ts`), switches in
Налаштування → Оформлення (`i18n.js` keeps them, calls `CRM_SEASONS.refresh()`). Own Canvas 2D, all sprites procedural (snow, cherry
petals, dandelion seeds, maple/oak/birch/ginkgo leaves), 3 depth layers, noise wind with gusts. The same file runs as a Web Worker
(OffscreenCanvas; CSP allows same-origin workers, no `blob:`), else main thread (`sessionStorage stanley_crm_seasons_main=1` forces it,
for recording). Two `pointer-events: none` canvases: behind the cards (z −1) and a 35 % sharp-layers-only one over them (z 14, under bars,
sheets and toasts). Pauses on hidden tab / phone drawer; `prefers-reduced-motion` → off; frame cost > 4 ms (or < 20 fps) twice in the
first seconds → half, then off for the session (`stanley_crm_seasons_weak`). Test: `npm run test:seasons` (no DB).

**26.12.2026:** Dialogs: `openDialog` ignores a late answer of another client; unsent replies live in `dlg.drafts` (memory only, cleared on
logout), order notes in `state.notes` + confirm on close. Orders carry `ttnRequest` (`pending` | `expired` > 24 h | `rejected`,
`server/src/domain/ttn-request.ts`) → «ТТН чекає в Posta». Mono token: empty save is refused (400 without `clear: true`); removal is the
separate «Вимкнути оплату Mono» button. Autopilot: «Зараз» asks first; empty «Час» on an approved post means «now» after a confirm.
