# Purchases and suppliers (owner-only)

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Purchases** (owner-only, `/api/crm/purchases*` and `/suppliers*` in `OWNER_ONLY`): pure `domain/purchase-rules.ts`,
`purchases/PurchaseService.ts`. Receive = one transaction: conditional claim DRAFT|ORDERED → RECEIVED (exactly once) +
`StockService.receiveInTx` (atomic `stockQty + qty`, journal kind `purchase`); optional new cost via `FinanceService.setCost`.
Payments are `Expense` rows (category PURCHASE, `purchaseId`), cash-only; the purchase row is locked `FOR UPDATE` so
payments never exceed the total. Suppliers are archived, never deleted. Test: `npm run test:purchase-api` (local server + DB).
