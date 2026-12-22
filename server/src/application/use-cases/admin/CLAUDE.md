# Admin: staff logins, settings, Telegram work groups, daily report

Staff/roles basics are in `../warehouse/CLAUDE.md` (Stage 9 note). Owner-only enforcement lives in `presentation/http/crm-routes.ts`.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Work groups** (`TelegramChat.purpose`, bot writes only when the owner set the chat ACTIVE — `TelegramChatService.purposeChat`):
Posta = "shipping" — `orders/TtnApprovalService` (setting `ttn.confirmInPosta`): CRM/group «Створити ТТН» only posts a card with
`ttnc_ok|no:<orderId>` buttons (admins only); decision claimed once via Setting key `ttn.decision:<eventId>`; failure releases it.
Чеки = "payments" — `receiptGroup` in `HandleIncomingMessageUseCase` (copies the Telegram file); admin DM only as fallback.
«Оплату отримано» (18.12.2026, owner): `OrderService.onPaymentConfirmed(order, actor)` → `paymentPost` in `main.container.ts` →
`group-posts.ts paymentReceivedText` (Kyiv date, prepayment, COD left, total) to Чеки AND every ACTIVE chat with purpose
"payments_log" (CRM groups table, checkbox «Оплати», e.g. «Платежі ФОП»; never overwrites shipping/payments/supplies).
ПОСТАВКИ = "supplies" — `PurchaseService.announceArrival`. Group texts: `domain/group-posts.ts`. Tests: `test:group-posts`, `test:bot-roles`.

**Daily report**: `domain/daily-report.ts` + `admin/DailyReportService.ts` — admin DMs only, from 21:00 Kyiv, once per day
(PK row `report.daily:<day>` in `Setting`; removed again if nobody got it so the next tick retries). Setting `report.daily`.

**22.12.2026 (audit):** the report counts midnight → send time, so orders after ~21:00 were in no report. `collect` now adds
`lateYesterday` (from yesterday's stored `report.daily:<day>.at`, or 21:00 if there was no report, to midnight) → line
«🌙 Учора після звіту (з ГГ:ХХ)»; the day's own numbers are unchanged. Tests: `daily-report.test.ts`, `scripts/daily-report-db.ts`.
