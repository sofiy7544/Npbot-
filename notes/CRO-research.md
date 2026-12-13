# CRO playbook — StanSmay (docs/ storefront)

Research date: 2026-12. Scope: best-selling drinkware DTC sites, evidence-based UX research,
Ukrainian buyer specifics. We take **patterns, not assets**: no copy, images, layout or branding
from any site below. The site must never look like an official Stanley store.

---

## 1. What the best drinkware / DTC sites do

| Area | Stanley (stanley1913.com) | Owala (owalalife.com) | YETI / Hydro Flask | Ukrainian leaders (Rozetka, Kasta, IG-born shops) |
|---|---|---|---|---|
| Above the fold (PDP) | Gallery → title → price → short feature callouts → size + colour → qty → add to cart | Title + review count → gallery → price → size segmented control → colour grid → ATC | Gallery, price, colour, size, ATC, "fits cupholder / dishwasher safe" icons | Price + "є в наявності" + delivery-by-carrier dates next to the buy button |
| Colour | Round swatches grouped (core / more), selected name shown as text, hover name | ~27 swatches with tabs, selected name above the grid | Swatches, colour name, image switches with colour | Colour as separate cards or a swatch row |
| Size | Links to sibling capacity pages, current one highlighted | Segmented control 24/32/40 | Buttons | Buttons / list |
| Delivery info | Postcode field → delivery date estimate table | Short shipping-origin note near price | Free-shipping threshold near ATC | Carrier list with dates and prices on the PDP |
| Specs | Bullet list: material, insulation, lid, handle, **cupholder fit**, **dishwasher**; weight + dimensions | Icon tiles + dimensions per size + care guide | Same pattern, with care/FAQ page | Long spec table |
| Cross-sell | "Goes great with" accessory card with its own ATC | "Frequently bought together" + "add all" | Accessories (lids, straws) | "Разом дешевше", "З цим купують" |
| Trust | Returns only in footer; reviews widget | Reviews, returns/warranty links under ATC | Warranty, reviews | Seller rating, "оригінал" badges, payment logos, **оплата при отриманні** |
| Collection grid | Swatches on cards, price, badges | Swatches + "+N", rating, quick add | Swatches, price | Price, old price, availability, rating, delivery hint |

Sources fetched or searched: stanley1913.com PDP (fetched), owalalife.com PDP (fetched), yeti.com
and hydroflask.com (fetch blocked 403 — patterns taken from YETI's own PDP/FAQ pages in search
results), kasta.ua home (fetched), rozetka.com.ua (fetch blocked 403 — patterns from general
knowledge of the store, marked as such).

## 2. Evidence (what the research says)

- **Extra costs are the #1 abandonment reason** — 40% (shipping, fees); "total cost not visible up
  front" 12%; delivery too slow 20%; didn't trust the site 19%; forced account 18%; checkout too
  long 17%; returns policy 13%. Average cart abandonment ≈ 70%. (Baymard, cart abandonment 2026)
- **Show a total-cost estimate near the buy button** (67% of sites don't) and **link the return
  policy on the PDP** (44% don't; 60% of users look for it there). (Baymard, PDP 2025/26)
- **Free-shipping notice: not only in a banner** (up to 27% miss banners). Put it near the buy area
  and update it with the remaining amount ("ще 1 200 ₴ до безкоштовної доставки"). (Baymard)
- **Guest checkout first**, invite to create an account only on the confirmation step; 6–8 fields
  are enough for a guest flow; explain why the phone is needed (68% are reluctant to share it);
  mark required/optional explicitly; adaptive, specific error messages (93% of mobile sites don't).
  (Baymard checkout + mobile benchmarks)
- **Thumbnails for extra images on mobile** (76% don't); hidden carousel images are overlooked by
  50–80% of users. **Show colour swatches on list items** (73% of mobile sites don't). **Combine
  colour variations into one product** (42% don't). (Baymard mobile)
- **Availability per colour**, shipping terms and full price on the PDP; multiple views of the
  product; give every variant the same information. (Nielsen Norman Group, product pages)
- **Core Web Vitals**: LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75. LCP image must be in the HTML
  (not injected by JS), `fetchpriority="high"`, never lazy; explicit width/height or aspect-ratio
  on images; ship less JS; defer non-critical scripts. (web.dev)
- Social in-app browsers (Instagram/Facebook/Threads) are where most traffic comes from: keep pages
  light, avoid flows that need third-party logins/pop-ups, test in a narrow viewport; Apple Pay and
  saved autofill can be missing there, so the form itself must be short. (Shopify community / vendor
  reports — anecdotal, measure ourselves.)

## 3. Ukrainian buyer specifics

- **Накладений платіж + огляд на відділенні** is the strongest trust lever for a small Instagram
  shop: the buyer sees the product before paying. Show it on the hero, PDP, cart and checkout.
  (NP rules on inspection vary by parcel type — owner should confirm wording with NP; refusal sends
  the parcel back, so we don't promise a free refusal.)
- Total must include the **COD fee** (we charge +20 ₴, matching server shop-rules) — say it before
  the checkout, not after.
- Buyers expect **branch / postomat / courier** choice with prices next to each option, city and
  branch autocomplete (already backed by `/api/np/*`).
- **Phone is the key field** (NP SMS, manager confirmation). Use `type=tel`, `autocomplete=tel`,
  `+380` prefix fixed, mask `+380 XX XXX XX XX`, validate the operator code like the server.
- Messengers beat e-mail: Telegram / Viber / Instagram Direct for questions and for orders when the
  buyer doesn't want to fill a form. A "передзвоніть мені" (name + phone) path is common in UA
  stores — the server accepts `mode: "callback"` orders (site-order.ts), so checkout offers it.
- **14 days to return** is the legal right for distance sales (Закон «Про захист прав споживачів»,
  ст. 12–13) — say it plainly; don't invent store warranties.
- Fake urgency ("12 людей дивляться", "залишилось 2 шт.") and invented reviews are widely recognised
  by UA Instagram buyers and destroy trust; real photos from the shop's Instagram work better.

## 4. Prioritized checklist (applied → ✅, open → ☐)

**P0 — honesty and money**
- ✅ Remove fabricated reviews, ratings, sold counters, viewers, fixed stock counters, fake
  warranty/origin/SSL/payment badges, WELCOME50/cashback, "відправка сьогодні".
- ✅ Prices, old prices and stock only from `catalog-data.json` → live CRM (`catalog-sync.js`).
- ✅ Totals = server shop-rules: NP branch/postomat 80 ₴, courier 120 ₴, free from 5 000 ₴
  (courier too), COD +20 ₴, no site-only discounts.
- ✅ Brand StanSmay + "independent reseller, not affiliated with Stanley / PMI" line.

**P1 — conversion**
- ✅ Hero: value proposition (original, NP 1–2 days, pay on receipt after inspection, 14-day
  returns), one primary CTA with real "від X ₴".
- ✅ One product per model with all CRM colours (Quencher 40oz now 11 colours); swatches on cards;
  out-of-stock colours marked, not hidden.
- ✅ PDP: swipe gallery + thumbnails, colour name, in-stock state, total-cost/delivery box next to
  the button, returns link, facts only from catalog data, what's in the box, FAQ, accessory
  cross-sell, sticky add-to-cart on mobile that hides while the main button is visible.
- ✅ Cart: free-shipping progress to 5 000 ₴, qty +/−, costs explained before checkout.
- ✅ Checkout: guest only, 5–6 fields, tel mask + autocomplete, NP autocomplete, payment and
  delivery prices on the options, totals with COD fee, specific inline errors, button always
  visible, messenger fallback.
- ✅ "Передзвоніть мені" mode in checkout (name + phone → `mode: "callback"` order; manager confirms delivery).
- ✅ UTM / referrer attribution on orders (`order.utm`, `order.source`, `order.landing`) so Instagram/Telegram sales show up by source.
- ☐ Real reviews (slot is in the page, hidden) — collect from Instagram/Telegram with permission.

**P2 — speed, SEO, a11y**
- ✅ Static hero in HTML (LCP not blocked by JS), preload hero image, no web fonts, one deferred
  app script, lazy images with width/height, ~200 KB of dead patch code removed.
- ✅ Unique title/description, Organization/OnlineStore JSON-LD, Product JSON-LD with real offer.
- ✅ Contrast, focus states, 44 px targets, labels.
- ☐ Real per-product URLs (pre-rendered pages) for Google — hash routes are not indexed separately.

## 5. Sources

1. Baymard — Product page UX, current state & 10 best practices: https://baymard.com/research-articles/current-state-ecommerce-product-page-ux
2. Baymard — Checkout UX, current state: https://baymard.com/research-articles/current-state-of-checkout-ux
3. Baymard — Mobile e-commerce UX best practices: https://baymard.com/research-articles/mobile-ux-ecommerce
4. Baymard — Cart abandonment rate & reasons: https://baymard.com/blog/cart-abandonment-rate
5. Baymard — Don't rely on banners alone for free shipping: https://baymard.com/research-articles/avoid-banners-only-free-shipping
6. Baymard — Always use thumbnails for additional images: https://baymard.com/research-articles/always-use-thumbnails-additional-images
7. Baymard — Checkout optimization 16 → 8 fields: https://baymard.com/research-articles/checkout-optimization-from-16-fields-to-8
8. Nielsen Norman Group — E-commerce product pages: https://www.nngroup.com/articles/ecommerce-product-pages/
9. Nielsen Norman Group — Product photos on listing pages: https://www.nngroup.com/articles/product-photos-listing-pages/
10. web.dev — The most effective ways to improve Core Web Vitals: https://web.dev/articles/top-cwv
11. web.dev — How the Core Web Vitals thresholds were defined: https://web.dev/articles/defining-core-web-vitals-thresholds
12. Stanley 1913 — Quencher 40oz product page (patterns only): https://www.stanley1913.com/products/adventure-quencher-travel-tumbler-40-oz
13. Owala — FreeSip product page (patterns only): https://owalalife.com/products/freesip
14. YETI — Are YETI tumblers dishwasher safe / Rambler PDP facts: https://www.yeti.com/are-yeti-tumblers-dishwasher-safe.html
15. YETI — PDP FAQ for tumblers: https://www.yeti.com/pdp-faq-tumblers.html
16. Kasta — home page (UA trust strip, delivery, returns patterns): https://www.kasta.ua/
17. Shopify — Ecommerce checkout optimization: https://www.shopify.com/blog/ecommerce-checkout-optimization
18. Shopify Community — conversion drop in Instagram/Facebook in-app browsers: https://community.shopify.com/t/conversion-rate-issue-in-mobile-safari-ui-wkwebview/380512
19. Samsung UA shop FAQ — накладений платіж via Nova Poshta: https://www.samsung.com/ua/shop-faq/delivery-and-installations/what-is-the-price-of-delivery/pay-for-the-order-by-cash-on-delivery
20. Samsung UA shop FAQ — відмова від отримання: https://www.samsung.com/ua/shop-faq/delivery-and-installations/what-is-the-price-of-delivery/refuse-to-receive
21. Закон «Про захист прав споживачів», ст. 13 (договір на відстані): https://urst.com.ua/pro_zakhyst_prav_spozhyvachiv/st-13
22. Forbes UA — Ukrainian e-commerce 2025 (₴256 bn, 10% of retail): https://forbes.ua/news/ukrainskiy-e-commerce-za-chotiri-roki-zris-u-18-raza-ta-syagnuv-256-mlrd-grn-shcho-naychastishe-kupuyut-25052026-39073
23. eMarketer — Extra costs are the No. 1 reason consumers abandon carts: https://www.emarketer.com/content/extra-costs-are-the-top-reason-consumers-abandon-online-carts
