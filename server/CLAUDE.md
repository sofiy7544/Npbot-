# server/ — the hub (TypeScript, Fastify, grammY, Prisma)

Loaded when you work in `server/`. Module rules live next to the code (`src/**/CLAUDE.md`) and load only when you touch
those folders. Architecture decisions and their reasons → `notes/DECISIONS.md`.

## Layers (`src/`)

```
shared/          config (zod env), logger, Result/AppError, kyiv-time, html (esc), client-ip, serial, site-url, telegram-webapp
domain/          PURE rules (no I/O, no imports except shared/) — the fastest place to change and test business logic
application/
  ports/         interfaces for adapters (nova-poshta, notifier, channel-sender, llm, repositories)
  use-cases/<area>/   orders · payments · conversations · miniapp · bot · admin · warehouse · purchases · finance ·
                 clients · marketing · threads · social · integrations · analytics · media · waitlist · site · health
infrastructure/  adapters: nova-poshta, telegram, persistence (Prisma repos), redis, ai, meta, threads, media, catalog,
                 security (SecretBox), config (RuntimeConfig), parser (text orders)
presentation/    http/ (Fastify routes) · bot/ (grammY handlers, menus)
jobs/            optional BullMQ worker + NP warehouse sync CLI
helper/          Social Browser helper — runs on the manager's Mac, never on the server
legacy/          first bot, NOT used in production — don't touch, don't import
main.ts          entry (HTTP + bot + timers, ONE process) · main.container.ts — composition root, the only place with concrete wiring
```

Allowed imports: `presentation → application → domain → shared`; `infrastructure → application/ports, domain, shared`.
Verified 18.12.2026: no import cycles; `domain/` imports only `shared/`. ~20 legacy `application → infrastructure`
imports exist (mostly types) — don't add new ones; add a type/port in `application/ports/` instead.

Public interface of an area = its service/use-case classes (constructor-injected deps) + pure functions in `domain/`.
Other areas call those, never another area's Prisma queries. Cross-area glue (notifications, hooks) is wired in
`main.container.ts`.

## Conventions

- ESM imports end in `.js`; strict TS; HTTP input via zod — new bodies use `.strict()`. Known `.passthrough()` exceptions:
  the public site order schema (`presentation/http/site-order.ts`; unknown fields unused, raw body only stored) and the
  Mini App auth body (`miniapp-routes.ts`). Webhooks (Mono, Meta): raw body + signature check, no zod.
- Errors: `Result<T>` / `AppError` (`shared/result.ts`) where the caller decides; HTTP-facing services throw `XError { status }`
  mapped by the route file's `fail()`. Never swallow errors in money/TTN/stock flows — at least `log.warn`.
- Shared helpers: `esc` (`shared/html.ts`), `kyivDate/kyivHour/kyivTime` (`shared/kyiv-time.ts`), `Phone` (`domain/value-objects`),
  route helpers (`presentation/http/route-helpers.ts`). Money text formats differ per channel on purpose.
- Idempotency patterns: conditional `updateMany` claims, unique `Setting` keys, `OrderEvent` markers, `TTN_INFLIGHT`.
- Telegram groups get messages only when the owner set the chat ACTIVE (`TelegramChatService.purposeChat`).
- Tests use fake phones (`+380670000000`); the repo is public.

## Commands

```bash
npm run dev        # tsx watch src/main.ts (Postgres + Redis; TG_BOT_DISABLED=true to skip the bot)
npm run build      # tsc -p tsconfig.json → dist/ (tests excluded)
npm run lint       # tsc -p tsconfig.check.json (src + tests + scripts) && eslint .  → 0 errors (~144 style warnings)
npm test           # = test:all — LOCAL Postgres + Redis from server/.env, never production
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run smoke:e2e
TG_BOT_TOKEN=123456789:AAFakeTokenForTests npm run test:bot-roles
```
Groups: `test:orders` (pure domain + parser, no DB), `test:payments` (no DB), `test:migrations` (no DB), `test:stage2…13`,
`test:content`, `test:dialogs`, `test:seasons`. Outside `test:all` (need a running server / separate DB): `test:qa`,
`test:stage7api`, `test:group-posts`, `test:social`, `test:social-browser`, `test:purchase-api`, `test:finance-api`.
Tests are `tsx` scripts with `assert` (not vitest): run one file with `npx tsx <file>`.
Local env on the owner's Mac: `source ~/StanSmay-CRM/tools/env.sh` (node, gh, Postgres, Redis — see `notes/tasks/README.md`).
Production runs Node 22 (Dockerfile); env.sh gives Node 20. To check on 22: `export PATH=~/StanSmay-CRM/tools/node22/bin:$PATH`
(19.12.2026: lint, build, test:all, smoke, bot-roles, agent, group-posts, social all passed on 22.24.0).

## Gotchas

- `server/railway.json` is NOT read by Railway (checked 18.12.2026: deployment `configFile` = none, `railway config migrate status`
  = no service reads Config as Code). Real settings live in the Railway service (root `/server`, Dockerfile, 1 replica,
  restart ON_FAILURE×10, no Railway healthcheck). Start = Dockerfile `CMD` (prisma migrate deploy && node dist/main.js).
- **Exactly one instance** (Telegram polling 409; in-process locks). Webhook mode is not implemented (`TG_WEBHOOK_URL` aborts start).
- **Bot start never blocks the server** (28.12.2026): `main.ts` does not await `supervisor.sync()` — it used to, and 9 h without a
  route to Telegram also stopped autopilot, Mono reconcile, NP sync and reminders. `TelegramBot.start()` calls `getMe` itself once
  (grammY retries silently, up to 20 min apart); failures go to `BotSupervisor` (error + retry 5 s → 5 min). No link for ≥ 3 min →
  red banner on CRM «Огляд» (`domain/bot-health.ts`, `botDown` in `/dashboard`). `patientConnect()` gives every TCP connect 4 s
  instead of Node's 250 ms. Test: `scripts/bot-link.test.ts` (in `test:stage5`).
- DB schema & migrations → `prisma/CLAUDE.md`.
- NP mock mode (empty `NP_API_KEY` / `NP_MOCK_MODE=true`): fake TTNs `9999…`, never in production.
- Courier address goes as text (`RecipientAddressName`) — not verified against live NP.
- `infrastructure/parser/parser.ts` (production) and `legacy/parser.ts` have diverged; porting is a behaviour change.
- Big generated/data files — search, don't read whole: `public/crm/app.js` (~450 KB), `public/crm/i18n.js`,
  `infrastructure/parser/cities-ua.ts`, `package-lock.json`.
