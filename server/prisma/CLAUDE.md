# Database (Prisma / Postgres)

`schema.prisma` is the source of truth for tables; `migrations/*` are applied by `npm run start:migrate` on deploy.

- Migrations are **additive only** (production data is live). New change → `npx prisma migrate dev --name <desc>`.
- **Prisma applies folders alphabetically**: `10_stock_flag` runs right after `0_init`; `9z_*` sort last so they run after
  the tables exist. A migration touching a table created by a later-sorting folder must be guarded with
  `to_regclass('"Table"') IS NOT NULL` (see `10_stock_flag`). `npm run test:migrations` checks this.
- Current list: `0_init`, `1_orders_crm`, `2_control_center`, `3_marketing`, `4_integrations`, `5_tg_observe`,
  `6_attribution_threads`, `7_threads_auto_links`, `8_staff_stock_analytics`, `9_stage10`, `10_stock_flag`,
  `9z_assignee`, `9z_content_quality`, `9z_finance`, `9z_purchases`, `9z_social_browser`.
- Product cost lives ONLY in `ProductCostChange` (never on `Product`, which the site/bot/AI/managers read).
- `Setting` (key PK, Json) doubles as a "claim once" table: `ttn.decision:<id>`, `mono.paid:<invoiceId>`, `report.daily:<day>`.
- Production DB: read-only queries only (`SET default_transaction_read_only = on`); backups before every deploy.
