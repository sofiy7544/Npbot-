# CLAUDE.md

Guide for AI agents working in this repository. Read it fully before changing code. It describes how the system
**really** is (last full revision: 18.12.2026); keep it true when you change the architecture.

## 1. What this is

One product for the StanSmay shop (Stanley tumblers, Ukraine, stanleybrand.com.ua). Owner is not a programmer;
all customer/manager-facing text is Ukrainian (CRM also ru/en via `i18n.js`). Match the language of nearby strings.

| Part | Folder | Runs where |
|---|---|---|
| **Hub server** ("stanley-hub"): site orders, CRM API + UI, Telegram bot + Mini App, Nova Poshta TTN/status sync, Mono acquiring, AI sales agent, content autopilot, warehouse, finance | `server/` | Railway (Docker, one replica), auto-deploy from the live branch |
| **Storefront** — static SPA, no build step | `docs/` | GitHub Pages (custom domain `docs/CNAME`) |
| Handover / business notes | `notes/`, root `README.md` (owner guide), `PROJECT_STATUS.md` | — |

Customer channels → one order model: site cart (`docs/app.js` → `POST /api/orders`), landing `/go/`, Telegram Mini App
(`/tg/`), AI dialog in the Telegram bot, manual orders in CRM. **Channels have different rules** (see §8): identify the
channel by `Order.externalId` prefix — `site:` (site cart; `/go/` may be callback), `tg:` (Mini App), `conv-…` (bot dialog),
`crm:` (manual). `Order.source` is attribution only.

## 2. Stack

TypeScript (ESM, `module: NodeNext`, strict) · Node 20 · Fastify 5 · grammY (long polling) · Prisma 5 / Postgres ·
Redis (ioredis; BullMQ worker optional) · zod (env + all HTTP input) · pino · sharp (images) · Anthropic / OpenAI SDK.
Front-ends: vanilla JS, no bundler (`server/public/crm`, `server/public/tg`, `docs/`). Tests: plain `tsx` scripts with
`assert` (vitest is installed but unused). No formatter; ESLint = real bugs as errors, style as warnings.

## 3. Architecture (server/src) — clean / hexagonal, pragmatic

```
shared/          config (zod env), logger (pino), Result/AppError, kyiv-time, html (esc), client-ip, serial, site-url, telegram-webapp
domain/          PURE rules, no I/O: order-status, shop-rules, site-payment, sales-playbook, group-posts, parcel, stock,
                 finance-rules, text-similarity, np-document/np-cities/np-warehouses, value-objects (Phone, Money) …
application/
  ports/         interfaces the use-cases need (nova-poshta, notifier, channel-sender, llm, repositories)
  use-cases/     one folder per area: orders, payments, conversations, miniapp, bot, admin, warehouse, purchases,
                 finance, clients, marketing, threads, social, integrations, analytics, media, waitlist, site, health
infrastructure/  adapters: nova-poshta (HTTP + mock), telegram (notifiers, bot), persistence (Prisma repos), redis,
                 ai, meta, threads, media, catalog, security (SecretBox), config (RuntimeConfig), parser (text orders)
presentation/
  http/          Fastify routes: server.ts (site orders, NP lookups, static), crm-routes.ts (auth hook + core) and
                 per-area files (crm-orders-, crm-product-, crm-admin-, stage10-, finance-, purchase-, warehouse-,
                 marketing-, threads-, social-, social-browser-, analytics-, integration-, live-, miniapp-, meta-, mono-routes)
  bot/           grammY handlers, views, shop-commands (menus / commands)
jobs/            BullMQ worker + NP warehouse sync CLI (optional process)
helper/          local Social Browser helper (runs on the manager's Mac, not on the server)
legacy/          the first bot (pre-hexagonal). NOT used in production — see src/legacy/README.md
main.ts          entry: HTTP + bot + timers in ONE process;  main.container.ts — composition root (wires everything)
```

Dependency direction: `presentation → application → domain`, `infrastructure → application/ports + domain`,
everything may use `shared/`. `main.container.ts` is the only place that knows concrete classes.
Checked facts (18.12.2026): **no import cycles**; `domain/` imports only `shared/`. Known, accepted exceptions:
~20 imports `application/use-cases → infrastructure` (mostly types: SecretBox, CatalogItem, ThreadsClient errors,
AnthropicClient/OpenAIClient, RuntimeConfig, ContentRenderer). Don't add new ones — put a type/port in `application/ports/`.

Why it is built like this: one small shop, one server, one owner → a **single process** (Telegram polling and the in-process
TTN lock require exactly one instance), business rules as **pure functions in `domain/`** so they are cheap to test, and
use-cases receive their collaborators through constructors so tests can fake Telegram/NP/Mono/LLM.

Errors: use-cases return `Result<T>` (`shared/result.ts`, `AppError` with a code) where a caller must decide; services
with HTTP-facing failures throw their own `XError { status }` and each route file maps them in a local `fail()`.
Never swallow an error silently in money/TTN/stock flows — at least `log.warn(...)`.

## 4. Where things are (module map)

| Need | Look in |
|---|---|
| Order create/update/status/payment recording | `application/use-cases/orders/OrderService.ts` (+ `domain/site-payment.ts`, `domain/shop-rules.ts`) |
| TTN create / delete / NP status sync | `orders/CreateTtnForOrderUseCase.ts`, `DeleteTtnForOrderUseCase.ts`, `SyncOrderStatusesUseCase.ts`, `TtnApprovalService.ts`; NP HTTP: `infrastructure/nova-poshta/NovaPoshtaHttpClient.ts`; parcel size `domain/parcel.ts` |
| Mono acquiring (pay links, webhook) | `application/use-cases/payments/MonoAcquiringService.ts`, `presentation/http/mono-routes.ts`, wiring `onPaid` in `main.container.ts` |
| Messages to work groups (Posta, Чеки, ПОСТАВКИ, Платежі ФОП) | texts `domain/group-posts.ts`; chats `admin/TelegramChatService.ts`; wiring in `main.container.ts` |
| AI sales agent (bot dialogs) | `conversations/SalesAgent.ts`, `HandleIncomingMessageUseCase.ts`, `domain/sales-playbook.ts` |
| Telegram bot commands / buttons | `presentation/bot/handlers.ts`, `shop-commands.ts`; customer orders `application/use-cases/bot/CustomerOrders.ts` |
| Mini App | `public/tg/*`, `presentation/http/miniapp-routes.ts`, `miniapp/MiniAppService.ts`, `domain/miniapp.ts` |
| CRM API | `presentation/http/crm-routes.ts` (auth + owner-only lists) + `crm-*-routes.ts`; UI `public/crm/app.js` (+ `i18n.js`) |
| Stock / inventory | `warehouse/StockService.ts` + `stock-rules.ts`, `InventoryService.ts` |
| Env config | `shared/config.ts` (zod); runtime keys stored encrypted: `infrastructure/config/RuntimeConfig.ts` + `security/SecretBox.ts` |
| DB schema | `server/prisma/schema.prisma`, migrations `server/prisma/migrations/*` |

## 5. Rules for changing code

- **Find the area first** (table above) and follow the pattern of the neighbouring files. New business rule → pure
  function in `domain/` + a test; new use-case → `application/use-cases/<area>/`; new external API → adapter in
  `infrastructure/` behind a port; new CRM endpoints → the area's `crm-*-routes.ts` (or a new `<area>-routes.ts`
  registered from `crm-routes.ts`). Owner-only? add it to an `*_OWNER_ONLY` list — the hook in `crm-routes.ts` is the
  single place that enforces roles (on the decoded path).
- Reuse shared helpers: `esc` (`shared/html.ts`) for Telegram HTML, `idOf`/`badRequest`/`badInput` (`presentation/http/route-helpers.ts`),
  `kyivDate/kyivHour/kyivTime` (`shared/kyiv-time.ts`), `Phone` (`domain/value-objects/Phone.ts`). Money formats differ on purpose
  per channel — don't "unify" customer-visible text.
- ESM imports end in `.js`. All HTTP input through zod (`.strict()` where possible).
- Telegram: the bot writes to groups **only** when the owner set the chat ACTIVE (`TelegramChatService.purposeChat`,
  `ChatModeGuard`); everything from people is escaped (`esc`).
- Idempotency matters: double clicks, webhook retries, two managers. Use the existing patterns — conditional `updateMany`
  claims, unique `Setting` keys (`ttn.decision:<id>`, `mono.paid:<invoiceId>`), `OrderEvent` markers, `TTN_INFLIGHT`.
- Migrations are **additive only**; Prisma applies folders alphabetically (see Gotchas).
- Don't move files or rename for looks. Don't touch `src/legacy/`. Keep behaviour, API contracts, UI and data as they are
  unless the task is to change them.
- Repo is **public**: no real phones/names/tokens in code, tests or docs (tests use `+380670000000`-style fakes).

## 6. Commands (in `server/`)

```bash
npm run dev            # tsx watch src/main.ts (needs Postgres + Redis; TG_BOT_DISABLED=true for no bot)
npm run build          # tsc -p tsconfig.json → dist/ (tests excluded)
npm run lint           # tsc -p tsconfig.check.json (src + tests + scripts) && eslint .   → expect 0 errors (≈144 style warnings)
npm test               # = npm run test:all (needs DATABASE_URL + REDIS_URL of a LOCAL test DB)
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run smoke:e2e      # real grammY handlers, fake Telegram, NP mock
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run test:bot-roles
```
Single groups: `test:orders` (pure domain + parser), `test:payments` (Mono, no DB), `test:stage2` … `test:stage13`,
`test:content`, `test:dialogs`, `test:seasons`, `test:migrations` (no DB). Not in `test:all` (need a running server or a
separate DB): `test:qa`, `test:stage7api`, `test:group-posts`, `test:social`, `test:social-browser`, `test:purchase-api`,
`test:finance-api`. Legacy parser: `test:parser:legacy`.

## 7. Mandatory checks before you say "done"

1. `npm run lint` → 0 errors.  2. `npm run test:all` → exit 0.  3. `smoke:e2e` and `test:bot-roles` pass.
4. `npm run build` succeeds.  5. If you touched UI: open it (CRM `/crm`, Mini App `/tg/`, site) and look.
Report honestly what ran and what did not. Never claim a check you didn't run.

**Production rules (owner's):** deploy (push to the live branch) only after the owner's explicit «да», with a fresh DB
backup first; never change keys/tokens/payment settings, repo visibility, Pages/DNS/Railway settings or git history yourself;
never print secrets or customer PII (first 4 chars + where it lives); prod DB reads are read-only.

## 8. Critical business constraints (don't break)

- **Payment: customers pay ONLY by the Mono acquiring link** (Apple Pay / Google Pay / card) in all channels. FOP
  requisites are stored but never sent. Mono webhook money is credited only after `confirmPaid` (status re-checked with
  our token) and once per invoice.
- **Site orders: payment first** — no CONFIRMED/SHIPPED/TTN until paid (site `site:` orders only).
- **COD:** may be `isPaid` only when the whole goods sum is paid; TTN COD = `total − shippingCost − prepaidAmount`;
  the owner's NP account uses «Контроль оплати» (`AfterpaymentOnGoodsCost`).
- **Every TTN goes to the Posta group** (or admin DMs if Posta isn't ACTIVE / refuses).
- Stock: reserve on order, release on cancel, ship on SHIPPED — through `StockService` only.
- Exactly **one** server instance (Telegram 409, in-process locks).

---

## 9. Feature notes (by stage) — details and file pointers

**Stage 2** (README «Етап 2»): Meta webhook (`/webhooks/meta`) + Telegram customer DMs →
`Conversation`/`Message` → `HandleIncomingMessageUseCase` → `SalesAgent` (Claude, manual tool loop:
search_catalog, np_find_city, np_find_warehouses, create_order → `OrderService.create()`,
handoff_to_manager) → reply via `ChannelSender`. CRM tab «Діалоги». Stage 3 — market analytics.

**Stage 7**: order attribution (`Order.source/utm/landing/callback`, `site-order.ts` `attribution()`; landing `/go/`
sends `order.mode: "callback"`). Threads: `infrastructure/threads/ThreadsClient.ts` (graph.threads.com),
`application/use-cases/threads/` — `ThreadsService` (OAuth, token refresh, publish, replies → drafts; only a
`manager:` author may send to THREADS — enforced in `ConversationService.sendToCustomer`), `ThreadsObserver` +
pure `observer-rules.ts` (caps, spacing, skip rules, near-duplicate). Site links are always https (`shared/site-url.ts`).

**Stage 8** (README «Етап 8», `server/APP-REVIEW-THREADS.md`): AI auto-replies under OUR OWN Threads posts —
`ThreadsAutoReply` (implements `ThreadsAutoGate`) + pure `auto-reply-rules.ts` (100/day, ≥60 s + jitter, ≤500 chars,
links only site+utm / bot, catalog prices, personal data, near-duplicate, hand-off reasons). The ONLY non-manager author
allowed to send to THREADS is `ai:auto`, and only via the gate (THREADS channel, reply to a comment in that
conversation under one of our media ids, setting `threadsReplies.auto` on — default ON, «⛔ Зупинити все» turns it
off). Hand-off → `ReplyDraft.handoff` + `TelegramAdminNotifier` (admin DMs only; groups stay guarded by ChatModeGuard).
`ThreadsLinks` — posts by link (bot `/threads`, admins in DM only; CRM «Додати пост»): oEmbed is display-only per Meta
terms (never stored / sent to AI), text is pasted by the owner; shared memory `threads/memory.ts`.
Migration `7_threads_auto_links`. Test: `npm run test:stage8`.

**Stage 9** (README «Етап 9», `server/INTEGRATIONS.md#етап-9-команда-склад-аналітика`): manager logins — `StaffService`
(scrypt, lockout `failedLogins/lockedUntil`, DB sessions `CrmSession`, token `s2.*`; owner `s1` / `ADMIN_API_TOKEN`
unchanged). Owner-only routes are enforced in the crm `onRequest` hook (`/settings*`, `/analytics*`, GET
`/marketing/ads`, POST `/products`, `/products/import-site`, PATCH `/warehouse/settings`); a manager's PATCH
`/products/:id` accepts only stock fields. Warehouse — `application/use-cases/warehouse/`: `StockService` + pure
`stock-rules.ts` (`Order.stockState` RESERVED→RELEASED/SHIPPED→RETURNED, claimed with a conditional `updateMany`,
journal `StockMovement`; NULL `stockQty` = untracked), `InventoryService` + `inventory-rules.ts` (monthly count on the
1st 10:00 Kyiv, admin DMs only; posting to ПОСТАВКИ only if the option is on AND the owner set that chat ACTIVE).
`infrastructure/telegram/AdminReach.ts` remembers admins who never pressed Start (CRM hint). Analytics —
`application/use-cases/analytics/` (`AnalyticsService`, pure `analytics-rules.ts`, manual `CompetitorOffer`, no fetching).
Migration `8_staff_stock_analytics`. Test: `npm run test:stage9`.

**Stage 10** (README «Етап 10», `server/INTEGRATIONS.md#етап-10-…`): shop voice + funnel — pure
`domain/sales-playbook.ts` (verbatim templates, `detectHandoff` rules run BEFORE the LLM, `paymentDetailsLeak`,
`stockClaimIssue`, follow-up rules) and `domain/shop-rules.ts` (Instagram terms: COD with 200 prepay or full payment to
ФОП, NP 20 грн + 2% paid by recipient, delivery at NP tariffs NOT in the total; `paymentState`). Requisites live ONLY in
the encrypted setting `secret.requisites` (`RequisitesService`, owner-only) and are sent by the server tool
`send_requisites`, never written by the LLM nor kept in its history. A receipt photo/PDF only sets `receiptAt`
(«чек отримано — перевірити») — payment is never auto-confirmed. Temperature hours + old-price gating
(`oldPriceVerified`) + card footer per channel: `domain/product-specs.ts` (single source). Site orders are repriced
from CRM `Product.price` in `server.ts acceptOrder`. Clients: `clients/ClientService` (import ≤5000, idempotent by
phone, segments via `domain/client-segments.ts`, Meta audience CSV). `waitlist/WaitlistService` (bot notifies once,
private chats only), `conversations/FollowUpService` (one follow-up, 10–21 Kyiv). `media/MediaLibrary` (bytea, sharp
1600/400, `/media/lib/:id(.jpg|_thumb.jpg)`, autopilot pick by tags); `ContentService.create` takes `text`/`mediaId`
(text-only = THREADS only). NP: public lookups never use mock in production (keyless real NP, 503 on failure).
Routes: `presentation/http/stage10-routes.ts`. Migration `9_stage10`. Test: `npm run test:stage10`.

**Stage 11** (README «Етап 11»): iOS-style CRM shell — `public/crm/{index.html,app.css,app.js,i18n.js}` only, no
migration. Phone (< 768 px): tab bar + «Ще» list, bottom sheets; desktop: sidebar + right panel (`#drawer`). Themes are
`light`/`dark`/auto(null); legacy `stanley` maps to `dark` (localStorage and server prefs; the server still accepts it).
Every new UI string needs a `P` entry `[uk, ru, en]` in `i18n.js` (`test:stage11` checks index.html + a phrase list).
Ads: `AdsService` takes `demoAllowed` (false in production) and exposes `connected`; demo rows (`accountId "demo"`)
are never snapshotted/counted, `dashboard.marketing.adsConnected` / `analytics.marketing.adsConnected` drive the
«Реклама не підключена» card. `GET /orders?receipt=1` + `dashboard.attention.receipts` feed «Потрібна дія».
Test: `npm run test:stage11` (optional Playwright part runs if `playwright` resolves).

**Stage 12** (README «Етап 12»): Telegram Mini App shop at `/tg/` — static `public/tg/{index.html,app.css,app.js}`
(no inline handlers: strict CSP in `presentation/http/miniapp-routes.ts`, X-Frame-Options removed via `reply.raw`).
`shared/telegram-webapp.ts` verifies `initData` (HMAC key = HMAC("WebAppData", bot token), ≤ 24 h) and the signed
`requestContact` response. Orders go through `server.ts acceptOrder(..., tweak)` (source `TELEGRAM`, utm
`telegram_miniapp`, CRM prices), then `MiniAppService.afterOrder` (never throws): links the TELEGRAM conversation,
links `Customer.tgUserId` **only** for a Telegram-verified phone of the same user, DMs confirmation + requisites from
`RequisitesService` (else «менеджер надішле»), alerts admins. `CustomerOrderUpdates.onStatus` (via the order hooks
wrapper in `main.container.ts`) DMs confirmed / shipped+TTN / delivered once each (`OrderEvent customer_dm:<kind>`,
no TTN in NP mock mode). Grouping/texts: `domain/miniapp.ts`. Bot: menu button synced in `shop-commands.ts`
(`tg.menu_button_synced`), short `/start` with one web_app button, first AI reply gets `shopButton`. No migration.
Test: `npm run test:stage12`.

**Stage 13** (README «Етап 13»): availability is one rule everywhere — `domain/stock.ts isSellable` (inStock flag AND
free stock = stockQty − reservedQty > 0 when tracked); used by `productToCatalogItem`, `SiteService.publicCatalog`,
`ShopBotQueries`, `ContentService`, the integration dry-run. `StockService.setQty` turns `inStock` back on when free
stock becomes > 0 (migration `10_stock_flag` did it once for existing rows). NP lookups: `domain/np-warehouses.ts`
(`rankWarehouses`: exact number, then prefix, then address; restricted «тільки для мешканців» last; `/api/np/warehouses`
returns `restricted`). `withPayment` adds `terms` (orderTerms) for the CRM card. Customer-facing bot texts are Ukrainian
(`langOf` → "uk"; menu descriptions still per language_code); Mini App is Ukrainian-only.

**Finance** (owner-only, `/api/crm/finance*` in `OWNER_ONLY`): pure `domain/finance-rules.ts` (definitions in its header:
revenue = DELIVERED by closedAt; COGS by cost effective at order date from `ProductCostChange`; PURCHASE/REFUND expenses are
cash-only; cash-in derived from orders so a payment is never counted twice; profit is `null` when a cost or FX rate is
missing). Cost lives ONLY in `ProductCostChange` — never add it to `Product` (products are read by the site, bot, AI and
managers). `FinanceService` + `presentation/http/finance-routes.ts`; UI tab `finance`. Tests: `src/domain/finance-rules.test.ts`
(in `test:dashboard`), `npm run test:finance-api` (needs `QA_DATABASE_URL` of an empty local test DB).

**Purchases** (owner-only, `/api/crm/purchases*` and `/suppliers*` in `OWNER_ONLY`): pure `domain/purchase-rules.ts`,
`purchases/PurchaseService.ts`. Receive = one transaction: conditional claim DRAFT|ORDERED → RECEIVED (exactly once) +
`StockService.receiveInTx` (atomic `stockQty + qty`, journal kind `purchase`); optional new cost via `FinanceService.setCost`.
Payments are `Expense` rows (category PURCHASE, `purchaseId`), cash-only; the purchase row is locked `FOR UPDATE` so
payments never exceed the total. Suppliers are archived, never deleted. Test: `npm run test:purchase-api` (local server + DB).

**Work groups** (`TelegramChat.purpose`, bot writes only when the owner set the chat ACTIVE — `TelegramChatService.purposeChat`):
Posta = "shipping" — `orders/TtnApprovalService` (setting `ttn.confirmInPosta`): CRM/group «Створити ТТН» only posts a card with
`ttnc_ok|no:<orderId>` buttons (admins only); decision claimed once via Setting key `ttn.decision:<eventId>`; failure releases it.
Чеки = "payments" — `receiptGroup` in `HandleIncomingMessageUseCase` (copies the Telegram file); admin DM only as fallback.
«Оплату отримано» (18.12.2026, owner): `OrderService.onPaymentConfirmed(order, actor)` → `paymentPost` in `main.container.ts` →
`group-posts.ts paymentReceivedText` (Kyiv date, prepayment, COD left, total) to Чеки AND every ACTIVE chat with purpose
"payments_log" (CRM groups table, checkbox «Оплати», e.g. «Платежі ФОП»; never overwrites shipping/payments/supplies).
ПОСТАВКИ = "supplies" — `PurchaseService.announceArrival`. Group texts: `domain/group-posts.ts`. Tests: `test:group-posts`, `test:bot-roles`.

**Social Engine** (`notes/social-engine/`): no Meta app needed, no unofficial libraries (audit in `github-audit.md`). Pure
`domain/social.ts` — capability matrix (AVAILABLE only with evidence: an automatic message in the last 30 days; manual
messages never count), handle normalization, match scoring (auto-link only a single ≥ 0.9 match). `social/SocialService.ts`,
routes `/api/crm/social/{capabilities,intake/preview,intake}` (owner + managers). Manual dialogs are `Conversation.externalThreadId
= "manual:<handle>"`, aiEnabled false, followUpAt set: `ConversationService.sendToCustomer` NEVER sends to them — non-manager
authors get `channel.manual_only`, a manager reply is only recorded (`meta.sentManually`). Test: `npm run test:social`.

**Social Browser** (`notes/social-browser/`): human-operated browser workspaces for Instagram / Facebook / Threads. The browser
runs ONLY on the manager's Mac — the local helper `server/src/helper/` (`npm run helper -- pair <CRM url>`, then `npm run helper`;
playwright-core is a devDependency, never loaded by the server) polls `/api/helper/*` with its own token (`shp_…`, stored as sha256 in
`SocialHelper`). One Chrome profile per account (`profiles/<uuid>`, chmod 700, Keychain encryption kept: `--use-mock-keychain` and
`--password-store=basic` are removed). No stealth, no CAPTCHA solving, no auto-login, no sending, no cookies to the server.
Pure rules `domain/social-browser.ts` (`detectState`: AUTHENTICATED only when the page shows THIS account's profile link; official
https domains only). `social/SocialBrowserService.ts` — accounts, command queue (claimed exactly once, account bound to the first helper,
TTL 2 min), journal `SocialAccountEvent`. Routes `presentation/http/social-browser-routes.ts`; create/rename/delete accounts and helpers
are owner-only. Delete = helper wipes the profile first. Migration `9z_social_browser`. Test: `npm run test:social-browser` (real Chrome, headless).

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

**Autopilot quality gate** (`domain/content-quality.ts`, migration `9z_content_quality`): `ContentService.publishOne` checks every
post right before it goes out — product still sellable (AI posts), empty/stub/AI-refusal text, Ukrainian (AI texts), prices in the
text = `Product.price`/old price/200/20, Threads ≤ 500 (no silent clipping anywhere), near-duplicate of Threads posts from 30 days.
A failed check = FAILED at once + admin DM (`deps.alert`); in «auto» mode a flagged draft is NOT queued. Retries (attempts > 0) first
look for the post on Instagram / Facebook / Threads (`findRecent`) and never publish blind if that lookup fails; posts stuck in
PUBLISHING > 15 min go back as retries. After success every channel is re-read (`verify*`) → `checkNote` ("ok" or the mismatch) + DM.
Autopilot photos come only from media tagged with this exact product (`photoMatchesProduct`); production refuses a card without the
product photo (`requireProductPhoto`). Threads posts: `threadsFormat` — 4 useful (tip/question/story/compare/fact, text only, no price
or links) per 1 «sell» (`nextThreadsFormat`). «⛔ Зупинити все» also turns off `autopilot.threads` and removes Threads from the queue.
Test: `npm run test:content`.

**Dialog channels** (`domain/dialog-channels.ts`, setting `dialogs.channels`, default `["TELEGRAM"]`, CRM → Налаштування →
«Діалоги: канали», change → `AuditLog settings.dialogs_channels`): a disabled channel deletes nothing — incoming messages/comments are
saved silently (no AI, no hold-ack, no profile lookup, no alerts), hidden from `ConversationService.list/unreadTotal/get` (get → `{disabled:true}`),
dashboard «Потрібна дія» and the daily report; `sendToCustomer` refuses any author (`channel.disabled`); follow-ups, Threads drafts and
`ThreadsAutoReply` stop (`threadsReplies.auto` itself untouched); `SocialService.intake` refuses; «Соцмережі» menu hidden when only Telegram
is on. Services without the source (old tests) see all channels. Test: `npm run test:dialogs`.

**Daily report**: `domain/daily-report.ts` + `admin/DailyReportService.ts` — admin DMs only, from 21:00 Kyiv, once per day
(PK row `report.daily:<day>` in `Setting`; removed again if nobody got it so the next tick retries). Setting `report.daily`.

**COD + «paid»** (18.12.2026, SB-1028): `shop-rules.ts codPaidShortfall` — a COD order may be marked `isPaid` only when the whole
goods sum is paid; `OrderService.update` refuses otherwise (`validation.cod_paid_partial`), `CreateTtnForOrderUseCase` and
`TtnApprovalService.request` refuse a TTN for such a record (it would go out without COD). CRM: COD orders show «Передоплату
отримано» (prepaidAmount = prepayRequired) and «Оплачено повністю» (isPaid + prepaidAmount = total, with confirm) instead of the toggle.

**Customer orders / self-cancel** (18.12.2026): `application/use-cases/bot/CustomerOrders.ts` + pure `domain/customer-cancel.ts`. AI tool `my_orders`
sends the client their open orders; in Telegram unpaid ones get «❌ Скасувати» buttons (`oca:<id>` → confirm `ocx|ocn:<id>`,
handler in `handlers.ts`, private chats only; `/order` shows the same buttons). Owner = `Customer.tgUserId` or the TELEGRAM
conversation of that user. Cancellable only NEW/CONFIRMED, not paid, prepaidAmount 0, no receipt, no live shipment — else manager.
Cancel goes through `OrderService.update` (stock released, event actor `customer:telegram:<id>`), confirmation is recorded in the
dialog (author `system`), admins get a DM. `ChannelTarget.buttons` / `sendToCustomer(..., { buttons })` add inline buttons
(Telegram only). Tests: `test:stage10` (7.1c), `scripts/bot-roles.test.ts`.

**Site orders: payment first** (18.12.2026, `notes/site-payment-first.md`): pure `domain/site-payment.ts`. Applies ONLY to orders
from the site cart (`externalId` "site:…", any attribution `source`, not `callback`); Mini App ("tg:…"), bot dialogs ("conv-…"),
CRM ("crm:…") keep their own rules — channels have different rules, don't widen it. Until paid (COD: prepayment ≥ 200 / whole
sum if cheaper; PREPAID: isPaid) `OrderService.update` refuses CONFIRMED/SHIPPED (`validation.site_unpaid`), `CreateTtnForOrderUseCase`
and `TtnApprovalService.request` refuse a TTN. Recording the payment on a NEW site order auto-confirms it. Mono webhook →
`OrderService.recordOnlinePayment` (site only, amount ≥ due) records prepayment/isPaid itself. Site + server reject phones whose
last 7 digits are all the same (`sitePhoneLooksFake`). CRM: `sitePayWait` hides the main action and shows a notice. Test: `test:stage10` (7.1d, 9.2).

**Card only, no FOP transfer** (18.12.2026, owner, ALL channels): customers pay only via the Mono acquiring link (Apple Pay /
Google Pay / card). `sales-playbook.ts payLinkMessage` replaced `requisitesMessage`; SalesAgent `send_requisites` (historic name)
and `MiniAppService.afterOrder` send only the link — no link → `REQUISITES_BY_MANAGER` text («посилання надішле менеджер») +
admin hint. FOP requisites stay stored (owner-only setting, leak guard) but are never sent. Texts: `shop-rules.ts` terms, `miniapp.ts`,
`shop-commands.ts`, `public/tg/app.js`, site `docs/` (+ `/go/` shows a pay button from `payUrl`). CRM: «💳 Посилання на оплату» →
`POST /api/crm/orders/:id/pay-link` (amountDueNow, event `pay_link`) for manual channels (Instagram, phone, CRM orders).

**Delete TTN** (18.12.2026, owner): `orders/DeleteTtnForOrderUseCase` + `POST /api/crm/orders/:id/ttn/delete`, CRM «🗑 Видалити ТТН» (live
shipment in status CREATED). Checks NP tracking first: only StatusCode 1 (created, not handed over) is deleted via `InternetDocument.delete`
(`NovaPoshtaClient.deleteTtn?`, by `ttnRef`); 2 (already deleted in the NP cabinet) only clears CRM; anything else is refused. Then shipment →
CANCELLED (row kept), order SHIPPED → CONFIRMED (site unpaid → NEW), stock back to reserve, a COD order wrongly marked `isPaid` loses it.
Event `ttn_deleted` / `ttn_delete_failed`. Test: `test:stage10` (7.1e).
COD on the owner's NP account: sender is a ФОП with «Контроль оплати» (`getCounterpartyOptions`: CanAfterpaymentOnGoodsCost, AfterpaymentType
PostFinance) — classic `BackwardDeliveryData` Money fails with «Передана послуга Післяплата недоступна»; `NovaPoshtaHttpClient.createTtn` sends
`AfterpaymentOnGoodsCost` instead when the sender can (option cached 6 h; lookup failure → old BackwardDeliveryData).
**Every TTN → Posta** (owner's standing rule, 18.12.2026): `CreateTtnForOrderUseCase.onCreated` (wired in `main.container.ts`) posts
`ttnDoneText` to the "shipping" chat + event `ttn_posted`; Posta not ACTIVE → admin DMs instead. Skipped only for the Posta approval
flow (`execute(..., { fromPosta: true })`, the card is edited there). **Parcel**: `domain/parcel.ts` — packaged weight + box per SKU
prefix (q40/lsf/pt30/pt20/acc-*), summed per order → TTN Weight/VolumeGeneral; unknown SKU → NP_DEFAULT_*. **Admins in the bot**:
`syncBotCommands` sets their private-chat menu button to commands (no «🛍 Магазин») and gives them only help + admin commands.

---

## 10. `server/` gotchas

- **Exactly one instance** (Telegram polling `409`; TTN locks are in-process). Telegram webhook mode is not implemented;
  setting `TG_WEBHOOK_URL` aborts startup on purpose.
- Migrations: `0_init` … `10_stock_flag` and `9z_*` (`9z_assignee`, `9z_finance`, `9z_purchases`, `9z_content_quality`,
  `9z_social_browser`) — additive only; «9z_» sorts last so it runs after the tables exist. Schema change →
  `npx prisma migrate dev --name <desc>`. **Prisma applies folders alphabetically**: `10_stock_flag` runs right after
  `0_init`; a migration touching a table created by a later-sorting folder must be guarded with
  `to_regclass('"Table"') IS NOT NULL`. `npm run test:migrations` checks this (first step of `test:all`).
- NP **mock mode** (empty `NP_API_KEY` or `NP_MOCK_MODE=true`): fake TTNs `9999…` — outside production only; in production
  lookups go to the real NP with an empty key and a mock TTN is refused.
- Courier delivery sends the address as text (`RecipientAddressName`) — not verified against the live NP API.
- Tests are tsx scripts (not vitest). They need a LOCAL Postgres + Redis (`DATABASE_URL`, `REDIS_URL` in `server/.env`);
  never point them at production.
- `infrastructure/parser/parser.ts` (production text-order parser) and `legacy/parser.ts` have diverged — the legacy one
  has the payment classifier and the extended city list. Porting is a separate, behaviour-changing decision.

## 11. `docs/` — storefront (live site)

Static, no build: `cd docs && python3 -m http.server 8000`. SPA = `index.html` + `app.js` (catalog, cart, checkout,
hash routes); `shop.html`, `catalog.html`, `product.html` are redirect stubs kept for old links. Landing `go/` (own
`config.js`). `site-config.js` — hub URL (`STANLEY_API_BASE`), brand, pixels. `order-api.js` posts orders to the hub
(retry queue) and adds NP autocomplete; `catalog-sync.js` pulls prices/stock from `/api/public/catalog`; `track.js` —
funnel analytics. Images: `img/` (AVIF variants via `scripts/make-avif.mjs`). Probably unused (verify before deleting,
needs the owner's yes): `account-v3-patch.{js,css}`, part of `img/IMG_*.webp`, `img/cases/*`.

## 12. Git & deploy

- Work branch: `dev/stansmay-crm`. **Live branch** (Railway auto-deploys it; the site is published from it):
  `claude/pensive-wozniak-n1yc27` — push there only with the owner's «да» (see §7).
  `origin/HEAD` still points to the old `claude/claude-md-docs-tkeav6` (stale layout `tg-ttn-bot/`).
- Commits end with the attribution line from the session instructions. No PRs unless asked.
- Secrets: never commit real tokens; only `*.env.example`. `.gitignore` covers `node_modules/`, `dist/`, `.env`, `logs/`,
  `tsconfig.tsbuildinfo`.

## 13. Other docs

Owner-facing: root `README.md`, `server/INTEGRATIONS.md`, `server/MARKETING.md`, `notes/social-browser/README.md`.
Business: `notes/sales-playbook.md`, `notes/site-payment-first.md`, `notes/crm/*` (architecture/audit/changelog/roadmap).
**Outdated (describe the old `tg-ttn-bot/` bot):** `server/README.md`, `server/QUICK-START.md`, `server/DEPLOY-LOCAL.md`,
`server/PRODUCTION-AUDIT.md`, `notes/PROJECT_HANDOVER.md`, `notes/crm/TESTING.md` — trust this file and the code first.
