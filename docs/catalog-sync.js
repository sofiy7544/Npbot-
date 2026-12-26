/* Ціни, старі ціни, наявність і видимість товарів — тільки з даних каталогу, не з коду сайту.
 *
 * Два джерела, по черзі:
 *   1) catalog-data.json (той самий сайт)  — базові ціни, з'являються одразу (наявність звідси НЕ беремо);
 *   2) GET {STANLEY_API_BASE}/api/public/catalog → { items: [{ id, slug, price, oldPrice, inStock, visible }] }
 *      — живі дані з CRM, перекривають п. 1. Немає маршруту / мережі — лишаються дані з п. 1.
 * id/slug — артикул CRM (поле "id" у catalog-data.json). Відповідність товарам сайту — catalog-map.js.
 *
 * Що робимо з даними (PRODUCTS — глобальний масив з app.js):
 *   немає жодного артикула CRM / ціни — товар не показується (p._disabled);
 *   visible:false — колір прибираємо; прибрано всі кольори — товар зникає;
 *   inStock:false — «Немає в наявності» для кольору або всього товару (StanleyStock.isOut);
 *   price/oldPrice — ціна кольору; ціна товару = найменша з видимих кольорів у наявності.
 *   p._facts / p._desc — характеристики й опис з catalog-data.json (лише те, що там написано).
 *
 * Після кожного оновлення — подія window «catalog:update» (app.js перемальовує сторінку).
 * Запуск — window.StanleyCatalog.start() з app.js, коли PRODUCTS і Cart уже є.
 */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  var MAP = window.STANLEY_CATALOG_MAP;
  if (!MAP || typeof fetch !== "function") return;

  var out = {};          // "siteId|color" або "siteId|*" → true
  var price = {};        // "siteId|color" або "siteId|*" → { price, oldPrice }
  var applied = false;
  var source = null;     // "static" | "live"

  function prods() {
    try { if (typeof PRODUCTS !== "undefined") return PRODUCTS; } catch (e) {}
    return null;
  }
  function isOut(id, color) {
    return !!(out[id + "|*"] || (color && out[id + "|" + color]));
  }
  function priceOf(id, color) {
    return (color && price[id + "|" + color]) || price[id + "|*"] || null;
  }
  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : null; }

  window.StanleyStock = {
    isOut: isOut,
    priceOf: priceOf,
    loaded: function () { return applied; },
    source: function () { return source; },
  };

  function dropKeys(obj, id) {
    Object.keys(obj).forEach(function (k) { if (k.indexOf(id + "|") === 0) delete obj[k]; });
  }

  function apply(items, kind) {
    var list = prods();
    if (!list || !Array.isArray(items) || !items.length) return false;
    var idx = {};
    items.forEach(function (it) {
      if (!it) return;
      if (it.id) idx[String(it.id)] = it;
      if (it.slug && !idx[it.slug]) idx[String(it.slug)] = it;
    });
    var nextOut = Object.assign({}, out), nextPrice = Object.assign({}, price);
    var changed = false;
    list.forEach(function (p) {
      if (!p._allColors) p._allColors = (p.colors || []).slice();
      var entries = MAP.skusFor(p.id).map(function (e) { return { color: e.color, item: idx[e.sku] }; })
        .filter(function (e) { return e.item; });
      if (!entries.length) {
        // Живий каталог може не знати товару — тоді лишаємо дані з catalog-data.json.
        if (kind === "static") { p._disabled = true; changed = true; }
        return;
      }
      changed = true;
      dropKeys(nextOut, p.id);
      dropKeys(nextPrice, p.id);
      var whole = entries.length === 1 && entries[0].color === null;
      p._disabled = false;

      // Видимість: лише кольори з артикулом CRM, не приховані в CRM
      if (whole) {
        if (entries[0].item.visible === false) p._disabled = true;
        p.colors = p._allColors.slice();
      } else {
        var shownColors = entries.filter(function (e) { return e.item.visible !== false; }).map(function (e) { return e.color; });
        p.colors = p._allColors.filter(function (c) { return shownColors.indexOf(c) >= 0; });
        if (!p.colors.length) p._disabled = true;
      }

      // Опис і характеристики — з першого артикула (їх має лише catalog-data.json)
      var first = entries[0].item;
      if (Array.isArray(first.specs)) p._facts = first.specs.slice();
      if (typeof first.desc === "string") p._desc = first.desc;

      // Наявність і ціни
      var shown = entries.filter(function (e) { return e.item.visible !== false; });
      shown.forEach(function (e) {
        var key = p.id + "|" + (e.color || "*");
        // 26.12.2026: «немає в наявності» — лише за живими даними CRM. catalog-data.json оновлюють рідко, і до
        // відповіді сервера він показував відсутніми товари, які є.
        if (kind === "live" && e.item.inStock === false) nextOut[key] = true;
        var pr = num(e.item.price);
        if (pr) {
          // Сервер віддає oldPrice лише для підтверджених власником цін (oldPriceVerified); compareAt не беремо.
          var old = num(e.item.oldPrice);
          nextPrice[key] = { price: pr, oldPrice: old && old > pr ? old : null };
        }
      });
      var anyIn = whole ? !nextOut[p.id + "|*"] : p.colors.some(function (c) { return !nextOut[p.id + "|" + c]; });
      if (!anyIn) nextOut[p.id + "|*"] = true;

      var priced = shown.filter(function (e) { return nextPrice[p.id + "|" + (e.color || "*")]; });
      var inStockPriced = priced.filter(function (e) { return !nextOut[p.id + "|" + (e.color || "*")]; });
      var pool = inStockPriced.length ? inStockPriced : priced;
      if (pool.length) {
        var best = null;
        pool.forEach(function (e) {
          var v = nextPrice[p.id + "|" + (e.color || "*")];
          if (!best || v.price < best.price) best = v;
        });
        p.price = best.price;
        p.compareAt = best.oldPrice;
      } else {
        p.price = null;
        p._disabled = true; // без ціни з каталогу не продаємо
      }
    });
    if (!changed) return false;
    out = nextOut;
    price = nextPrice;
    return true;
  }

  function fromStatic(data) {
    var arr = data && Array.isArray(data.products) ? data.products : [];
    return arr.map(function (x) {
      return {
        // Стару ціну показуємо лише підтверджену власником (етап 10: oldPriceVerified у CRM).
        id: x.id, price: x.price, oldPrice: x.compareAtVerified === true ? x.compareAt : null, inStock: x.inStock,
        visible: x.status !== "hidden" && x.status !== "archived",
        specs: x.specs, desc: x.desc,
      };
    });
  }

  function done(kind) {
    applied = true;
    source = kind;
    try { window.dispatchEvent(new CustomEvent("catalog:update", { detail: { source: kind } })); } catch (e) {}
  }

  // Не даємо покласти в кошик відсутній товар (і з карток, і зі сторінки товару).
  function hookCart() {
    try {
      if (typeof Cart === "undefined" || Cart.__stockGuard) return;
      var orig = Cart.add;
      Cart.add = function (id, qty, color) {
        if (applied && isOut(id, color)) return false;
        return orig.apply(this, arguments);
      };
      Cart.__stockGuard = true;
    } catch (e) {}
  }

  function loadLive() {
    if (!BASE) return;
    fetch(BASE + "/api/public/catalog", { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) { if (data && apply(data.items, "live")) done("live"); })
      .catch(function () { /* маршруту ще немає / сервер недоступний — лишаємо catalog-data.json, наявність «уточнюється» */ });
  }

  var started = false;
  function start() {
    if (started) return;
    started = true;
    hookCart();
    fetch("catalog-data.json", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) { if (apply(fromStatic(data), "static")) done("static"); })
      .catch(function () {})
      .then(loadLive);
  }
  window.StanleyCatalog = { start: start };
})();
