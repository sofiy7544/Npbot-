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

**29.12.2026**: autopilot posts carry one topic (`topic_tag`) chosen by pure `domain/threads-topic.ts`; a post with its own
#tag gets none. If Threads rejects the topic (400) the container is created again without it. Replies never carry a topic.

**29.12.2026**: every public reply under OUR posts also invites (owner's request): pure `domain/reply-invite.ts` picks where — price/stock/
delivery → site, "which one?" → bot, praise/chat → our profile (no link: a link in every reply looks like spam). The AI gets `inviteHint`;
if it forgot, `withInvite` appends a rotating line. Complaints / hand-offs get no invitation. Near-duplicate check compares replies
without the invitation (`withoutInvite`). «передоплата 200 грн» (`PREPAY_MIN`) is the only non-catalog amount allowed. Under OTHER
people's posts still no ads/links (`draftProblem`).
