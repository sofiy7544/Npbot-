# Architecture decisions (short ADR log)

Each entry: decision — why — consequence. Add a line when you make a decision a future agent could undo by accident.

1. **One process, one instance** (HTTP + Telegram polling + timers in `main.ts`) — a small shop, simplest ops; Telegram allows
   one poller. → In-process locks (`TTN_INFLIGHT`) are enough; never scale replicas >1.
2. **Clean/hexagonal layers, pragmatic** — business rules as pure functions in `domain/` are cheap to test; use-cases get
   collaborators via constructors so tests fake Telegram/NP/Mono/LLM. → Some old `application → infrastructure` type imports
   are accepted; new ones go through `application/ports/`.
3. **Tests are `tsx` scripts with `assert`**, grouped by stage, against a local Postgres + Redis — they exercise real
   Prisma queries. → No vitest; `npm run lint` type-checks tests too (`tsconfig.check.json`).
4. **Composition root `main.container.ts`** wires cross-area glue (group posts, payment hooks) — areas don't import each
   other's internals.
5. **Channels keep separate rules** (owner, 18.12.2026) — site = payment first; bot/Mini App/CRM differ. Payment method:
   see #10 (updated 19.12.2026 — no longer card-only in all channels).
6. **Money is credited only after verification** — Mono webhook re-checked with our token, once per invoice; receipts
   (photos) never auto-confirm.
7. **Additive migrations only** — production data is live; Prisma applies folders alphabetically (`9z_` = run last).
8. **Legacy bot kept in `server/src/legacy/`** (18.12.2026) — not used in production; its parser has improvements not yet
   ported. Deleting it needs the owner's yes.
9. **Instructions for AI are layered** (18.12.2026): short root `CLAUDE.md` + `CLAUDE.md` per folder (loaded only when
   that folder is touched) + this log + task state files in `notes/tasks/`. No `.claudeignore` (unsupported) — exclusions
   are `permissions.deny Read(...)` in `.claude/settings.json`.
10. **Payment per channel** (owner, 19.12.2026) — bot, Telegram Mini App and site: card only via the Mono link
   (prepay 200 ₴ + COD rest, or full sum); the bot/AI never sends FOP requisites (`paymentDetailsLeak` blocks ANY
   IBAN/card number in an AI reply, saved requisites included). Instagram: customers pay by transfer to the FOP
   requisites, which managers send by hand. Confirmed money is recorded in ALL channels via
   `OrderService.recordBankPayment`: Mono-link payments (webhook) and FOP-statement transfers (`MonoStatementService`,
   auto only on a unique exact-amount match + order number / last name; otherwise managers get a notice). → Don't
   re-add requisites to bot/site texts; don't drop the statement check for Instagram.
