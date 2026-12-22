# Stock, inventory, availability (+ Stage 9 staff/analytics overview)

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Stage 9** (README «Етап 9», `server/INTEGRATIONS.md#етап-9-команда-склад-аналітика`): manager logins — `StaffService`
(scrypt, lockout `failedLogins/lockedUntil`, DB sessions `CrmSession`, token `s2.*`; owner `s1` / `ADMIN_API_TOKEN`
unchanged). Owner-only routes are enforced in the crm `onRequest` hook (`/settings*`, `/analytics*`, GET
`/marketing/ads`, POST `/products`, `/products/import-site`, PATCH `/warehouse/settings`); a manager's PATCH
`/products/:id` accepts only stock fields. Warehouse — `application/use-cases/warehouse/`: `StockService` + pure
`stock-rules.ts` (`Order.stockState` RESERVED→RELEASED/SHIPPED→RETURNED, claimed with a conditional `updateMany`,
journal `StockMovement`; NULL `stockQty` = untracked), `InventoryService` + `inventory-rules.ts` (monthly count on the
1st 10:00 Kyiv, admin DMs only; posting to ПОСТАВКИ only if the option is on AND the owner set that chat ACTIVE).
`infrastructure/telegram/AdminReach.ts` remembers admins who never pressed Start (CRM hint). Analytics —
`application/use-cases/analytics/` (`AnalyticsService`, pure `analytics-rules.ts`, manual `CompetitorOffer`, no fetching).
Migration `8_staff_stock_analytics`. Test: `npm run test:stage9`.

**Stage 13** (README «Етап 13»): availability is one rule everywhere — `domain/stock.ts isSellable` (inStock flag AND
free stock = stockQty − reservedQty > 0 when tracked); used by `productToCatalogItem`, `SiteService.publicCatalog`,
`ShopBotQueries`, `ContentService`, the integration dry-run. `StockService.setQty` turns `inStock` back on when free
stock becomes > 0 (migration `10_stock_flag` did it once for existing rows). NP lookups: `domain/np-warehouses.ts`
(`rankWarehouses`: exact number, then prefix, then address; restricted «тільки для мешканців» last; `/api/np/warehouses`
returns `restricted`). `withPayment` adds `terms` (orderTerms) for the CRM card. Customer-facing bot texts are Ukrainian
(`langOf` → "uk"; menu descriptions still per language_code); Mini App is Ukrainian-only.

**22.12.2026 (audit):** `StockService.setQty` (and `adjust`, inventory) turns `inStock` on only for a real restock — free
stock was ≤ 0 (or untracked) and became > 0; a manually stopped product with stock left stays stopped on 10 → 9 or +N.
`receiveInTx` (purchase arrival) is unchanged and still turns it on. CRM product card (`public/crm/app.js`) sends `stockQty` /
`inStock` only when changed in the form, plus `stockQtyWas` (value the card showed); `PATCH /products/:id` answers 409 when the
DB value differs (`crm-product-routes.ts`). `whAdjForm` ignores a second submit while the request runs. Tests: `test:stage9`, `test:stage13`.
