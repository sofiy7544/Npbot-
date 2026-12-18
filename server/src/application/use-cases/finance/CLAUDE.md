# Finance (owner-only)

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Finance** (owner-only, `/api/crm/finance*` in `OWNER_ONLY`): pure `domain/finance-rules.ts` (definitions in its header:
revenue = DELIVERED by closedAt; COGS by cost effective at order date from `ProductCostChange`; PURCHASE/REFUND expenses are
cash-only; cash-in derived from orders so a payment is never counted twice; profit is `null` when a cost or FX rate is
missing). Cost lives ONLY in `ProductCostChange` — never add it to `Product` (products are read by the site, bot, AI and
managers). `FinanceService` + `presentation/http/finance-routes.ts`; UI tab `finance`. Tests: `src/domain/finance-rules.test.ts`
(in `test:dashboard`), `npm run test:finance-api` (needs `QA_DATABASE_URL` of an empty local test DB).
