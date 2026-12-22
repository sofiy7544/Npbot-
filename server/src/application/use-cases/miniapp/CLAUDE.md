# Telegram Mini App shop (/tg/)

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Stage 12** (README «Етап 12»): Telegram Mini App shop at `/tg/` — static `public/tg/{index.html,app.css,app.js}`
(no inline handlers: strict CSP in `presentation/http/miniapp-routes.ts`, X-Frame-Options removed via `reply.raw`).
`shared/telegram-webapp.ts` verifies `initData` (HMAC key = HMAC("WebAppData", bot token), ≤ 24 h) and the signed
`requestContact` response. Orders go through `server.ts acceptOrder(..., tweak)` (source `TELEGRAM`, utm
`telegram_miniapp`, CRM prices), then `MiniAppService.afterOrder` (never throws): links the TELEGRAM conversation,
links `Customer.tgUserId` **only** for a Telegram-verified phone of the same user, DMs confirmation + Mono pay link
(`payLinkMessage`, amount `amountDueNow`; no link → `REQUISITES_BY_MANAGER` text + admin alert). FOP requisites are never
sent. `CustomerOrderUpdates.onStatus` (via the order hooks
wrapper in `main.container.ts`) DMs confirmed / shipped+TTN / delivered once each (`OrderEvent customer_dm:<kind>`,
no TTN in NP mock mode). Grouping/texts: `domain/miniapp.ts`. Bot: menu button synced in `shop-commands.ts`
(`tg.menu_button_synced`), short `/start` with one web_app button, first AI reply gets `shopButton`. No migration.
Test: `npm run test:stage12`.

**22.12.2026 (audit):** `public/tg/app.js` keeps one order id per unsent cart (`stansmay_pending_order_v1_<user>`: phone + lines,
24 h) and clears it on success — a repeat submit after a lost response hits the server's idempotency instead of creating a
second order. Not browser-tested (needs Telegram `initData`).
