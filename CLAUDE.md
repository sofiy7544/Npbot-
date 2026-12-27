# CLAUDE.md — StanSmay (Stanley tumblers shop, Ukraine)

Start here; read more only for the area you touch. Folder rules load automatically when you open files there
(`server/CLAUDE.md`, `server/src/application/use-cases/<area>/CLAUDE.md`, …).

## What & stack

| Part | Folder | Runs |
|---|---|---|
| Hub server: site orders, CRM (API + UI `/crm`), Telegram bot + Mini App `/tg/`, Nova Poshta TTN, Mono payments, AI sales agent, content autopilot, stock, finance | `server/` | Railway, ONE instance, auto-deploy from the live branch |
| Storefront (static SPA) | `docs/` | GitHub Pages |
| Business notes, decisions, task state | `notes/` | — |

TypeScript ESM · Node 22 (Docker image since 19.12.2026; Node 20 is EOL) · Fastify 5 · grammY · Prisma/Postgres · Redis · zod · vanilla-JS front-ends (no build).
Owner is not a programmer; customer/manager texts are Ukrainian (CRM also ru/en). Match nearby strings.

## Map — where to look

| Task about… | Start in |
|---|---|
| orders, statuses, TTN, COD, Posta | `server/src/application/use-cases/orders/` |
| payments (Mono link, webhook) | `…/use-cases/payments/` |
| AI agent, dialogs, sales texts | `…/use-cases/conversations/`, `server/src/domain/sales-playbook.ts` |
| bot commands/buttons | `server/src/presentation/bot/` |
| CRM API / roles | `server/src/presentation/http/` · CRM UI `server/public/crm/` |
| stock, purchases, finance | `…/use-cases/{warehouse,purchases,finance}/` |
| Telegram groups, staff, settings, daily report | `…/use-cases/admin/` |
| Threads / content / ads | `…/use-cases/{threads,marketing}/` |
| Mini App | `…/use-cases/miniapp/`, `server/public/tg/` |
| pure business rules | `server/src/domain/` (no I/O — test here first) |
| DB schema / migrations | `server/prisma/` |
| site | `docs/` — read `notes/site-docs.md` first (nothing internal may live in `docs/`: it is all public) |

Wiring of everything: `server/src/main.container.ts`. Layers & conventions: `server/CLAUDE.md`. Why it is built this way:
`notes/DECISIONS.md`. Don't open `server/src/legacy/` (old bot, not in production).

## Rules

- Change the smallest area that solves the task; follow the neighbouring files' pattern. New rule → pure function in
  `domain/` + test. Don't move/rename files for looks. Keep behaviour, APIs, UI and data unless the task changes them.
- **Channels have different rules.** Identify by `Order.externalId`: `site:` (site cart), `tg:` (Mini App), `conv-…`
  (bot dialog), `crm:` (manual). `Order.source` is attribution only.
- Repo is **public**: no real phones/names/tokens anywhere (tests use `+380670000000`-style fakes).
- Big task or a session may end? Keep a short state file in `notes/tasks/` (template there).

## Critical constraints

- Bot / Mini App / site: customers pay **only via the Mono card link**; FOP requisites are never sent by the bot. Instagram
  and Facebook: the AI sends the Mono link too (owner, 27.12.2026); FOP transfers are still seen via the FOP statement. Webhook money only after
  `confirmPaid`, once per invoice. Confirmed payments (link, FOP statement) are recorded in ALL channels via
  `OrderService.recordBankPayment`; FOP statement auto-records only on a unique exact-amount match + number/last name.
- Site orders: no CONFIRMED/SHIPPED/TTN until paid. COD `isPaid` only when the whole goods sum is paid;
  TTN COD = `total − shippingCost − prepaidAmount`. **Every TTN goes to the Posta group.**
- Stock moves only through `StockService`. Exactly one server instance.
- **Production (owner's rules):** deploy = push to the live branch, only after the owner's explicit «да» and a fresh DB
  backup; never change keys/tokens/payment settings, repo visibility, Pages/DNS/Railway settings or git history yourself;
  never print secrets or customer data (first 4 chars + where it lives); production DB — read-only queries.

## Commands & mandatory checks (in `server/`)

```bash
npm run lint      # 0 errors required
npm test          # = test:all, local Postgres + Redis
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run smoke:e2e
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run test:bot-roles
npm run build
```
UI changed → look at it in a browser. Report exactly what ran; never claim an unrun check. Details: `server/CLAUDE.md`.

## Git

Work branch `dev/stansmay-crm`; live branch (Railway + site) `claude/pensive-wozniak-n1yc27` — push only with «да».
Commits end with the attribution line from the session instructions. No PRs unless asked.

## More docs (read only when needed)

Owner guides: `README.md`, `server/INTEGRATIONS.md`, `server/MARKETING.md`. Business: `notes/sales-playbook.md`,
`notes/site-payment-first.md`, `notes/crm/*`. Marked «Застарілий» = old `tg-ttn-bot/` era — trust code + CLAUDE.md files.
