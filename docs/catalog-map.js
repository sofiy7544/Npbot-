/* Відповідність товарів сайту (PRODUCTS в index.html: модель + колір)
 * артикулам CRM / catalog-data.json (поле "id", воно ж Product.sku на сервері).
 *
 * Навіщо: сайт показує модель з кількома кольорами, а CRM веде кожен колір окремо.
 * Цю таблицю використовують:
 *   - order-api.js   — у замовлення йде артикул CRM (id), щоб менеджер бачив товар у CRM;
 *   - catalog-sync.js — ціни / наявність / видимість з CRM;
 *   - track.js       — productId в аналітиці;
 *   - product.html   — старі посилання product.html?id=q40-ash → сторінка товару.
 *
 * colors: { колір_на_сайті: "артикул" } — кожен колір окремий товар у CRM.
 * sku: "артикул" — уся модель (усі кольори) = один товар у CRM (аксесуари, лімітовані кольори).
 * Товари, яких тут немає, не мають пари в CRM (див. UNMATCHED) — їх ціни беруться з index.html.
 */
(function () {
  "use strict";

  var MAP = {
    "stanley-quencher-40": {
      colors: { cream: "q40-cream", rose: "q40-rose", black: "q40-black", purpleDust: "q40-purple" },
    },
    "stanley-quencher-40-lilac": { sku: "q40-lilac" },
    "stanley-quencher-40-peri": { sku: "q40-peri" },
    "stanley-protour-30": {
      colors: { cream: "pt30-cream", rose: "pt30-rose", frost: "pt30-frost", mocha: "pt30-mocha", orchid: "pt30-orchid" },
    },
    "stanley-lsf-holiday": {
      colors: { pink: "lsf-pink", chantilly: "lsf-chantilly", ice: "lsf-ice", blue: "lsf-blue" },
    },
    "acc-carryall-30": { sku: "acc-carryall" },
    "acc-bootstraw-set": { sku: "acc-bootstraw" },
    "acc-ornament-mini": { sku: "acc-ornament" },
    "acc-straws-pack": { sku: "acc-straws" },
    "acc-lid-14": { sku: "acc-lid" },
  };

  /* Без пари в catalog-data.json (для звіту / CRM): */
  var UNMATCHED = {
    "stanley-quencher-30": ["cream", "rose", "white", "charcoal", "lavender"], // у CRM немає Quencher 30oz
    "stanley-quencher-40": ["white"],
    "acc-carrier-case": ["rose", "white", "birch", "black"],
  };

  /* Артикули CRM без кольору на сайті → яка сторінка товару відкривається
     (для старих посилань product.html?id=…). */
  var FALLBACK_BY_PREFIX = [
    ["q40-", "stanley-quencher-40"],
    ["pt30-", "stanley-protour-30"],
    ["lsf-", "stanley-lsf-holiday"],
  ];

  function sku(siteId, color) {
    var m = MAP[siteId];
    if (!m) return null;
    if (m.sku) return m.sku;
    return (m.colors && color && m.colors[color]) || null;
  }

  /** [{ color: "cream" | null, sku: "q40-cream" }] — усі артикули CRM для товару сайту. */
  function skusFor(siteId) {
    var m = MAP[siteId];
    if (!m) return [];
    if (m.sku) return [{ color: null, sku: m.sku }];
    return Object.keys(m.colors || {}).map(function (c) { return { color: c, sku: m.colors[c] }; });
  }

  /** Артикул CRM → { id: товар сайту, color } або null. */
  function siteTarget(catalogId) {
    catalogId = String(catalogId || "");
    for (var id in MAP) {
      var m = MAP[id];
      if (m.sku === catalogId) return { id: id, color: null };
      for (var c in m.colors || {}) if (m.colors[c] === catalogId) return { id: id, color: c };
    }
    for (var i = 0; i < FALLBACK_BY_PREFIX.length; i++) {
      if (catalogId.indexOf(FALLBACK_BY_PREFIX[i][0]) === 0) return { id: FALLBACK_BY_PREFIX[i][1], color: null };
    }
    return null;
  }

  window.STANLEY_CATALOG_MAP = { MAP: MAP, UNMATCHED: UNMATCHED, sku: sku, skusFor: skusFor, siteTarget: siteTarget };
})();
