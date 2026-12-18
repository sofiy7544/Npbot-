# HTTP routes (Fastify)

- `server.ts` — app setup, CORS, rate limits, static (`/crm`, `/tg`, media), site orders `POST /api/orders` (+ legacy
  `/api/tg/order`, zod, honeypot, idempotent by site order id, prices from CRM `Product.price`), NP lookups `/api/np/*`.
- `crm-routes.ts` — `/api/crm/login`, the **auth hook** (Bearer token → principal; VIEWER read-only; owner-only lists checked
  on the DECODED path) and core screens (me/prefs, dashboard, dialogs, customers). The hook is the ONLY role check — a new
  owner-only route must be added to an `*_OWNER_ONLY` list.
- Area files registered from `crm-routes.ts` inside the protected scope: `crm-orders-`, `crm-product-`, `crm-admin-`,
  `stage10-`, `finance-`, `purchase-`, `warehouse-`, `marketing-`, `threads-`, `social-`, `social-browser-`, `analytics-`,
  `integration-`, `live-routes.ts`. Public/webhooks: `miniapp-`, `meta-`, `mono-routes.ts`.
- New endpoint → the area's file; use `route-helpers.ts` (`idOf`, `parseId`, `badRequest`, `badInput`, `CrmCtx`), zod `.strict()`,
  a rate limit on anything that calls an external API.
