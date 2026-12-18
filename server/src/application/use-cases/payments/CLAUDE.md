# Payments — Mono acquiring only

Files: `MonoAcquiringService.ts` (token in encrypted Setting, invoices, `confirmPaid`, signature check),
`presentation/http/mono-routes.ts` (webhook), wiring `onPaid` + `claimOnce` in `main.container.ts`, amounts `domain/miniapp.ts amountDueNow`.

Invariants:
- A signed webhook is not proof the invoice is ours: money is credited only after `confirmPaid` (status re-read with OUR token,
  same reference, UAH, amount from Mono) and once per invoice (`Setting mono.paid:<invoiceId>`). Unconfirmed → only «чек на перевірку».
- Site orders: `OrderService.recordOnlinePayment` records and auto-confirms; other channels — manager confirms.
- Paid after cancellation → admin warning to refund. Tests: `npm run test:payments` (no DB).

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Card only, no FOP transfer** (18.12.2026, owner, ALL channels): customers pay only via the Mono acquiring link (Apple Pay /
Google Pay / card). `sales-playbook.ts payLinkMessage` replaced `requisitesMessage`; SalesAgent `send_requisites` (historic name)
and `MiniAppService.afterOrder` send only the link — no link → `REQUISITES_BY_MANAGER` text («посилання надішле менеджер») +
admin hint. FOP requisites stay stored (owner-only setting, leak guard) but are never sent. Texts: `shop-rules.ts` terms, `miniapp.ts`,
`shop-commands.ts`, `public/tg/app.js`, site `docs/` (+ `/go/` shows a pay button from `payUrl`). CRM: «💳 Посилання на оплату» →
`POST /api/crm/orders/:id/pay-link` (amountDueNow = REMAINING sum; 422 when nothing is due) for manual channels (Instagram, phone, CRM orders).

**Invoices & reconciliation** (19.12.2026): every link goes through `monoPaymentLink` (main.container.ts), which writes an `OrderEvent pay_link`
with `invoiceId`. Webhook and the 10-minute reconciliation timer (`reconcileMonoInvoices`, invoices ≤ 48 h, not yet claimed) share
`processMonoPaid` → `confirmPaid` → `claimOnce` → `onPaid`. `recordOnlinePayment` ADDS each confirmed payment to `prepaidAmount` (site orders only).
