# Payments — Mono acquiring + FOP statement (monobank personal API)

Files: `MonoAcquiringService.ts` (token in encrypted Setting, invoices, `confirmPaid`, signature check),
`presentation/http/mono-routes.ts` (webhook), wiring `onPaid` + `claimOnce` in `main.container.ts`, amounts `domain/miniapp.ts amountDueNow`.
`MonoStatementService.ts` (FOP statement polling) + pure `domain/bank-statement.ts` (classify / match / texts) and
`domain/incoming-payment.ts` (how a confirmed payment is recorded). Tests: `npm run test:payments`.

Invariants:
- A signed webhook is not proof the invoice is ours: money is credited only after `confirmPaid` (status re-read with OUR token,
  same reference, UAH, amount from Mono) and once per invoice (`Setting mono.paid:<invoiceId>`). Unconfirmed → only «чек на перевірку».
- Confirmed payment (link or statement) → `OrderService.recordBankPayment` in ALL channels (19.12.2026, owner): ADDS to
  `prepaidAmount`; COD `isPaid` only for the whole goods sum; must close the step (prepay / the rest / full) else nothing.
  Only site orders change status (auto-confirm); other channels — payment fields only, manager confirms shipping.
  Short / already covered / cancelled → not recorded, admin warning, «чек на перевірку» as before.
- Paid after cancellation → admin warning to refund. Tests: `npm run test:payments` (no DB).

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Card only in bot / Mini App / site** (18.12.2026, owner; since 19.12.2026 Instagram customers pay by transfer to the FOP
requisites — managers send them by hand, the bot never does): customers pay only via the Mono acquiring link (Apple Pay /
Google Pay / card). `sales-playbook.ts payLinkMessage` replaced `requisitesMessage`; SalesAgent `send_requisites` (historic name)
and `MiniAppService.afterOrder` send only the link — no link → `REQUISITES_BY_MANAGER` text («посилання надішле менеджер») +
admin hint. FOP requisites stay stored (owner-only setting, leak guard) but are never sent. Texts: `shop-rules.ts` terms, `miniapp.ts`,
`shop-commands.ts`, `public/tg/app.js`, site `docs/` (+ `/go/` shows a pay button from `payUrl`). CRM: «💳 Посилання на оплату» →
`POST /api/crm/orders/:id/pay-link` (amountDueNow = REMAINING sum; 422 when nothing is due) for manual channels (Instagram, phone, CRM orders).

**Invoices & reconciliation** (19.12.2026): every link goes through `monoPaymentLink` (main.container.ts), which writes an `OrderEvent pay_link`
with `invoiceId`. Webhook and the 10-minute reconciliation timer (`reconcileMonoInvoices`, invoices ≤ 48 h, not yet claimed) share
`processMonoPaid` → `confirmPaid` → `claimOnce` → `onPaid`. `recordBankPayment` ADDS each confirmed payment to `prepaidAmount` (all channels since 19.12.2026; event `payment_recorded`).

**FOP statement** (19.12.2026, owner: Instagram customers pay by transfer to the FOP IBAN). Owner pastes a monobank PERSONAL
token (api.monobank.ua) in CRM → Налаштування → Інтеграції («monobank — виписка ФОП», `GET|PUT|DELETE /api/crm/settings/mono-statement`,
`POST …/check`; owner-only) → encrypted `Setting secret.mono_personal_token`, CRM sees only the first 4 chars. Timer in `main.ts`
every 5 min (first 3 min after boot); kill switch = no token. POLLING only — the personal webhook is unsigned (spoofable).
API: `client-info` (UAH `type:"fop"` accounts, cached 6 h) + `statement/{acc}/{from}/{to}`; ≥ 61 s between ANY two calls
(Redis `mono:personal:next_call_at`; 429 → +60 s), shared lock `lock:mono-statement` with «Перевірити зараз» (manual never sleeps → `waitSec`).
Cursor `Setting mono.statement.cursor:<acc>` (first run 48 h back, 30-min overlap, 500-row page → resumes older part); each
operation once (`Setting bank.tx:<id>`, no names/IBAN). Status `Setting mono.statement.state`. 401/403 → paused + ONE admin notice
until a new token (only a real 2xx clears the pause; a 401 after the token was replaced mid-run does not pause the new one);
no FOP account → one notice. Ignored silently: acquiring settlements (they duplicate link payments), own accounts
(client-info IBANs / owner's FULL name / «між рахунками»), cashback, outgoing, non-UAH. Refunds, no counterpart, legal entity,
hold older than 3 days → manual notice only (never silent). Hold (< 3 days) → not claimed, cursor kept, final op processed later.
Auto-record ONLY if exactly one NEW/CONFIRMED unpaid order (≤ 14 days before, ≤ 30 min after the transfer) has an exact due
(`exactDueAmounts`: COD prepay | whole goods | rest after prepay; non-COD goods − paid) = amount (whole hryvnias) AND a strong
signal: PREFIXED order number (SB/СБ/№/#/замовлення/заказ/order) or a comment that is only 3–7 digits (≠ amount) — never digits
from card masks / dates / phones / «відділення»; or customer's last name (`nameKey`: uk/ru/latin) in payer/comment, unless the payer's
other word is a different first name (`name_mismatch`). Never auto: another order number mentioned / legal entity (8-digit ЄДРПОУ) /
hold / kopecks / `prepaidAmount > 0` not fully written by auto events with txId/invoiceId (`prepaid_manual`, `autoPrepaid`).
Else ONE admin message with ≤ 3 suggestions (reason text per `ManualReason`; refused by `recordBankPayment` → `record_refused`).
Failures after the claim never lose a transfer: claim deleted → overlap retries (cursor held via `retryFrom`); if `record` may have
run → `recordedTx` (OrderEvent `payment_recorded` payload.txId, same transaction as the payment) first; 3 failures or unknown → status
`error` + ONE «⚠️ помилка обробки». A `pending` claim older than 15 min (crash) is re-checked the same way. Telegram failure →
`notify_failed`, re-sent next tick. > 31 days unread → one admin notice with the skipped dates. First-run «quiet» flag survives paging.
`recordBankPayment` is optimistic (`where prepaidAmount & isPaid unchanged`, one retry). Payer stored as «Прізвище І.» (`shortPayer`).
Recorded → `recordBankPayment(actor "mono:statement", {txId, payer, iban "…1234", signal})` → «Чеки» via `onPaymentConfirmed`.
Logs mask payer (`maskName`).

**22.12.2026 (audit) — paid after the TTN exists:** Mono `onPaid` (`main.container.ts`) still records the payment, then looks
for a live shipment of the order; `domain/incoming-payment.ts codOverchargeAfterPayment(order, paidTotal, ttnCod)` > 0 → the admin
message gets «ТТН … уже створена з накладеним платежем N грн … на M грн більше» and an `OrderEvent` `warning`
(`kind: "paid_after_ttn"`). Nothing is changed in NP automatically. Test: `src/domain/incoming-payment.test.ts` (`test:payments`).
