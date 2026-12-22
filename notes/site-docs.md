# Storefront `docs/` — notes for AI (kept OUT of docs/: everything in docs/ is public on the site) (GitHub Pages, stanleybrand.com.ua)

Static, no build: `cd docs && python3 -m http.server 8000`. Published from the live branch (see root CLAUDE.md).
- SPA = `index.html` + `app.js` (catalog, cart, checkout, hash routes). `shop.html`, `catalog.html`, `product.html` are
  redirect stubs for old links — keep them.
- `site-config.js` — hub URL (`STANLEY_API_BASE`), brand, pixels. `order-api.js` — posts orders to the hub (one POST,
  20 s timeout, no retry queue; a buyer's repeat submit is idempotent by order id), NP autocomplete. `catalog-sync.js` — prices/stock from `/api/public/catalog`. `track.js` — funnel analytics. `go/` — landing (own `config.js`).
- Payment texts: card only via Mono (no FOP transfer); keep in sync with `server/src/domain/shop-rules.ts`.
- Images in `img/` (AVIF via `scripts/make-avif.mjs`); `img/` is ~10 MB — don't list it whole.
- Probably unused (needs the owner's yes before deleting): `account-v3-patch.{js,css}`, part of `img/IMG_*.webp`, `img/cases/*`.

**22.12.2026 (audit) — `/go/`:** `landing.js` hides a model when none of its colours has a CRM `sku` (Quencher 30 oz is hidden;
its entry stays in `go/config.js` — add the SKUs and it is back; `?model=q30` opens the default model). Fallback prices in
`go/config.js` must equal CRM prices (ProTour 30 oz 2999, 20 oz 1999). The server rule for unknown SKUs is unchanged.
