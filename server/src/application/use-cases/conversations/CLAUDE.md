# Dialogs and the AI sales agent

Flow: channel message → `HandleIncomingMessageUseCase` (per-conversation lock) → `SalesAgent` (tool loop) → `ConversationService.sendToCustomer`.
Texts/rules: `domain/sales-playbook.ts` (verbatim templates, hand-off rules BEFORE the LLM, leak guards), `domain/shop-rules.ts`.
Customer pays only by the Mono link (`../payments/CLAUDE.md`); the LLM never writes requisites or links itself.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Stage 2** (README «Етап 2»): Meta webhook (`/webhooks/meta`) + Telegram customer DMs →
`Conversation`/`Message` → `HandleIncomingMessageUseCase` → `SalesAgent` (Claude, manual tool loop:
search_catalog, np_find_city, np_find_warehouses, create_order → `OrderService.create()`,
handoff_to_manager) → reply via `ChannelSender`. CRM tab «Діалоги». Stage 3 — market analytics.

**Stage 10** (README «Етап 10», `server/INTEGRATIONS.md#етап-10-…`): shop voice + funnel — pure
`domain/sales-playbook.ts` (verbatim templates, `detectHandoff` rules run BEFORE the LLM, `paymentDetailsLeak`,
`stockClaimIssue`, follow-up rules) and `domain/shop-rules.ts` (Instagram terms: COD with 200 prepay or full payment —
in the bot by card via the Mono link only, NP 20 грн + 2% paid by recipient, delivery at NP tariffs NOT in the total; `paymentState`).
Owner, 27.12.2026: in Instagram and Facebook the AI sends the Mono link too, as in Telegram (replaces the 19.12 rule «Instagram = FOP requisites by hand»).
The server tool `send_requisites` (historic name) sends ONLY the Mono pay link (no link → hand-off to a manager).
FOP requisites stay stored in the encrypted setting `secret.requisites` (`RequisitesService`, owner-only); the bot/AI never
sends them (CRM shows them to the owner; `paymentDetailsLeak` blocks ANY IBAN/card number in an AI reply, saved requisites included). A receipt photo/PDF only sets `receiptAt`
(«чек отримано — перевірити») — payment is never auto-confirmed. Temperature hours + old-price gating
(`oldPriceVerified`) + card footer per channel: `domain/product-specs.ts` (single source). Site orders are repriced
from CRM `Product.price` in `server.ts acceptOrder`. Clients: `clients/ClientService` (import ≤5000, idempotent by
phone, segments via `domain/client-segments.ts`, Meta audience CSV). `waitlist/WaitlistService` (bot notifies once,
private chats only), `conversations/FollowUpService` (one follow-up, 10–21 Kyiv). `media/MediaLibrary` (bytea, sharp
1600/400, `/media/lib/:id(.jpg|_thumb.jpg)`, autopilot pick by tags); `ContentService.create` takes `text`/`mediaId`
(text-only = THREADS only). NP: public lookups never use mock in production (keyless real NP, 503 on failure).
Routes: `presentation/http/stage10-routes.ts`. Migration `9_stage10`. Test: `npm run test:stage10`.

**Dialog channels** (`domain/dialog-channels.ts`, setting `dialogs.channels`, default `["TELEGRAM"]`, CRM → Налаштування →
«Діалоги: канали», change → `AuditLog settings.dialogs_channels`): a disabled channel deletes nothing — incoming messages/comments are
saved silently (no AI, no hold-ack, no profile lookup, no alerts), hidden from `ConversationService.list/unreadTotal/get` (get → `{disabled:true}`),
dashboard «Потрібна дія» and the daily report; `sendToCustomer` refuses any author (`channel.disabled`); follow-ups, Threads drafts and
`ThreadsAutoReply` stop (`threadsReplies.auto` itself untouched); `SocialService.intake` refuses; «Соцмережі» menu hidden when only Telegram
is on. Services without the source (old tests) see all channels. Test: `npm run test:dialogs`.

**22.12.2026 (audit) — message during an AI run:** everything a run sends (pay link, photos via `sendImage(..., meta)`,
orders list `showInDialog(conv, replyTo)`) carries `meta.replyTo` = the IN message the run answers (`ToolCtx.anchor`), not only
the final text. `inTalkOrder(history)` (used by `toApiMessages` and `freshCustomerText`) puts those right after that message,
so a message that arrived mid-run stays last → the rerun answers it, and `detectHandoff` rules see it. `runOnce` does not
`markRead` when a rerun is pending. Test: `lockWithPayLink` + the «гравіювання» case in `agent.test.ts` (`npm run test:agent`).

**26.12.2026 — waiting customers and site orders:** `handoffReason` + no `manager*` message after `handoffAt` = the customer waits;
`ManagerReminderService` (timer in `main.ts`, every 5 min; state in Setting `dialogs.wait_reminders`) DMs the admins after 15 min, 1, 3, 6,
12, 24, 48 h, 9:00–22:00 Kyiv. Group alerts reach nobody when no chat has `notifyDialogs`, so new messages in a manager-led dialog and AI
failures also go to admin DMs + `markWaiting`. If the AI promises a manager without calling `handoff_to_manager`, the server calls one itself
(`promisesManager`, keepAi). Site orders are not linked to the chat: tool `find_site_order` → `CustomerOrders.attachByNumber` links one ONLY
when both the order number and its phone match (5 misses per dialog per day). Rules: `domain/manager-wait.ts`. Test: `npm run test:manager-wait`.

**26.12.2026 (audit, packages A + B):** `create_order` has `intent` new | change: another person (name AND phone differ) is a separate order only
with `new`; without intent the bot asks; an order with money in is never rewritten to another person. The fingerprint also covers city, name,
delivery, payment and comment, so such edits reach `OrderService.revise`; a changed «pay now» sum allows one new link (`ToolCtx.payOrderId`).
`detectHandoff` works per sentence and tells pre-purchase questions from real problems (`real()`); `keepAi` rules (discount, voice) leave the AI on.
A photo is a receipt only via `looksLikeReceipt` + `awaitsPayment`. CRM «Вирішено» → `resumeAi` (not when a manager leads the dialog).
`resumePending` (75 s after start) answers dialogs whose last message is the customer's. Phrases: `src/domain/handoff-rules.test.ts`.

**27.12.2026 (first live Facebook dialog):** Instagram / Facebook only: (1) no buttons there, so tool `cancel_order` makes the SERVER ask
«Скасувати №…?» (`meta.cancelAsk`); a clear «так» sent after the question (`cancelAnswer`) cancels via `CustomerOrders.cancelInDialog`
without the model; anything unclear goes to the model. Same limits as in Telegram (`customerCancelCheck`). (2) `quietMs` (5 s, max 4×): several
short messages → one reply. (3) `disclose`: the first AI message in 7 days starts with `AI_DISCLOSURE` (`SalesAgent.say`, `meta.disclosed`),
stripped from the model history. `docs/privacy.html` says the same. Test: `npm run test:agent`.
