# Telegram bot (grammY)

- `handlers.ts` — all handlers. grammY runs them in registration order: the `message:text` handler and the catch-all
  `callback_query:data` must stay LAST. Guards (`isAdmin`, `isStaff`, chat checks) are closures at the top.
- `shop-commands.ts` — command menus per scope + menu button: customers get «🛍 Магазин» (Mini App), the 2 admins
  (`ADMIN_TG_IDS`) get a commands menu with admin commands only. `views.ts`, `threads-links-view.ts` — message texts.
- Customer «my orders» + self-cancel buttons → `application/use-cases/bot/CustomerOrders.ts` (rules in `domain/customer-cancel.ts`).
- Bot writes to groups only when the chat is ACTIVE; everything from people goes through `esc`.
- Tests: `smoke:e2e`, `test:bot-roles`, `test:stage5`, `test:stage12`.
