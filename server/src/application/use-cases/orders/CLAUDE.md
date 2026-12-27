# Orders, TTN, COD, site payment-first

Read with: `domain/site-payment.ts`, `domain/shop-rules.ts`, `domain/parcel.ts`, `domain/order-status.ts`.
Payments (Mono) → `../payments/CLAUDE.md`. Stock moves → `../warehouse/CLAUDE.md`.

Invariants (break none):
- Status changes go through `OrderService.update` (site payment-first guard, COD «paid» guard, stock hooks, events, notifier).
- TTN: one operation per order at a time (`TTN_INFLIGHT`, shared by create/delete); COD = `total − shippingCost − prepaidAmount`;
  every created TTN is posted to Posta (`onCreated`), except the Posta approval path (`fromPosta`).
- Customer «shipped» DM is deduplicated per TTN (`customer_dm:shipped:<ttn>`), other statuses once per order.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**COD + «paid»** (18.12.2026, SB-1028): `shop-rules.ts codPaidShortfall` — a COD order may be marked `isPaid` only when the whole
goods sum is paid; `OrderService.update` refuses otherwise (`validation.cod_paid_partial`), `CreateTtnForOrderUseCase` and
`TtnApprovalService.request` refuse a TTN for such a record (it would go out without COD). CRM: COD orders show «Передоплату
отримано» (prepaidAmount = prepayRequired) and «Оплачено повністю» (isPaid + prepaidAmount = total, with confirm) instead of the toggle.

**Site orders: payment first** (18.12.2026, `notes/site-payment-first.md`): pure `domain/site-payment.ts`. Applies ONLY to orders
from the site cart (`externalId` "site:…", any attribution `source`, not `callback`); Mini App ("tg:…"), bot dialogs ("conv-…"),
CRM ("crm:…") keep their own rules — channels have different rules, don't widen it. Until paid (COD: prepayment ≥ 200 / whole
sum if cheaper; PREPAID: isPaid) `OrderService.update` refuses CONFIRMED/SHIPPED (`validation.site_unpaid`), `CreateTtnForOrderUseCase`
and `TtnApprovalService.request` refuse a TTN. Recording the payment on a NEW site order auto-confirms it. Mono webhook →
`OrderService.recordBankPayment` records prepayment/isPaid itself (since 19.12.2026 in ALL channels, but only site orders
change status; FOP transfers from the monobank statement use it too — `../payments/CLAUDE.md`). Site + server reject phones whose
last 7 digits are all the same (`sitePhoneLooksFake`). CRM: `sitePayWait` hides the main action and shows a notice. Test: `test:stage10` (7.1d, 9.2).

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

**Customer orders / self-cancel** (18.12.2026): `application/use-cases/bot/CustomerOrders.ts` + pure `domain/customer-cancel.ts`. AI tool `my_orders`
sends the client their open orders; in Telegram unpaid ones get «❌ Скасувати» buttons (`oca:<id>` → confirm `ocx|ocn:<id>`,
handler in `handlers.ts`, private chats only; `/order` shows the same buttons). Owner = `Customer.tgUserId` or the TELEGRAM
conversation of that user. Cancellable only NEW/CONFIRMED, not paid, prepaidAmount 0, no receipt, no live shipment — else manager.
Cancel goes through `OrderService.update` (stock released, event actor `customer:telegram:<id>`), confirmation is recorded in the
dialog (author `system`), admins get a DM. `ChannelTarget.buttons` / `sendToCustomer(..., { buttons })` add inline buttons
(Telegram only). Tests: `test:stage10` (7.1c), `scripts/bot-roles.test.ts`.

**22.12.2026 (audit) — text-draft TTN** (`IngestMessageUseCase` → `parser.ts` → `ShipmentDraft` → «✅ Створити ТТН» →
`CreateTtnUseCase`; no `Order`, no Posta approval): COD comes from the text via `domain/text-order-cod.ts`
(`codFromOrderText(sourceText, cost)`) — sent to NP (`codAmount`) and stored in `Shipment.codAmount`; a COD word without any
sum → `codMissing`, draft not ready, TTN refused. A number BEFORE the COD word counts only with «грн/₴» or at the start of a
line/after a comma («Київ 70 наложка» → 70 is the branch). Preview (`views.ts renderPreview`) prints declared cost, COD and
who pays delivery separately. Parser: city = whole word only; a region name never beats the settlement; sums ignore phone
digits and «передоплата N». Tests: `src/domain/text-order-cod.test.ts`, `src/infrastructure/parser/parser.test.ts` (both in
`test:parser`), `scripts/text-ttn-cod.test.ts` (in `test:stage13`; fresh draft + fake NP — `smoke:e2e` only replays an old
shipment because its message id is fixed). Phones: operator codes 075 / 077 added (`Phone.ts`, site `docs/app.js`).

**24.12.2026 (prod check, SB-1028):** «🗑 Видалити ТТН» only sets `Shipment.status = CANCELLED` (`deletedAt` stays null), so a
"live TTN" filter is always `{ deletedAt: null, status: { not: "CANCELLED" } }`. Fixed three places that used `deletedAt: null`
alone: the customer «відправлено» DM (`CustomerOrderUpdates` — it sent the number of a deleted TTN when SHIPPED was set by hand),
the CRM order list / CSV (`OrderService.list`), and «Оновити статус» (`SyncOrderStatusesUseCase.refreshOrder`). The order card
(`OrderService.get`) still returns cancelled TTNs as history. Test: `npm run test:stage12`.

**24.12.2026 (owner):** CRM order card shows «Позначити отриманим» (`data-act="delivered"`, with a confirm) only for SHIPPED
orders without a live TTN — NP sync can never close those. It is a plain `PATCH { status: "DELIVERED" }`, so the customer gets
the bot's «отримано» DM. With a live TTN the button is hidden: DELIVERED comes from Nova Poshta.

**27.12.2026 (owner): one group card per order + TTN request after payment.** `OrderService.revise` → `OrderNotifier.orderRevised`:
`TelegramOrderNotifier` sends the new card first, then deletes the old one (older than 48 h → edited to one line). Card ids live in Setting
`order.card:<orderId>`; orders are queued separately. `onPaymentConfirmed` (bank or manager) → `orderPaid` edits the card in place and
`TtnApprovalService.requestAfterPayment` posts the TTN request to Posta. The TTN itself still needs ✅; mode «direct» → nothing automatic.
`refresh` updates a pending request when the order is revised. Tests: `src/infrastructure/telegram/order-cards.test.ts`, `npm run test:group-posts`.
