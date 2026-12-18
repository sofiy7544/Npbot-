# Threads (Meta) — publishing, observer, auto-replies

Order attribution (`Order.source/utm/landing/callback`) is part of the Stage 7 note below.

## Notes (moved from the root CLAUDE.md, 18.12.2026)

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
