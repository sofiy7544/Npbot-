/* Живий каталог з CRM: ціни, старі ціни, наявність і видимість товарів.
 *
 * GET {STANLEY_API_BASE}/api/public/catalog → { items: [{ id, slug, price, oldPrice, inStock, visible }] }
 * (id/slug — як "id" у catalog-data.json, тобто артикул CRM). Відповідність товарам сайту —
 * catalog-map.js. Поки сервер не віддає цей маршрут (404, CORS, мережа) — нічого не змінюється:
 * сайт показує ціни з index.html.
 *
 * Що робимо з даними:
 *   visible:false — колір прибираємо з вибору; якщо прибрано всі кольори (або товар = один артикул) —
 *                   товар зникає з каталогу (p._disabled).
 *   inStock:false — «Немає в наявності», кнопки «В кошик» неактивні (для кольору або всього товару).
 *   price/oldPrice — ціна товару = найменша ціна з видимих кольорів; стара ціна — того ж кольору.
 */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  var MAP = window.STANLEY_CATALOG_MAP;
  if (!BASE || !MAP || typeof fetch !== "function") return;

  var OUT_TEXT = "Немає в наявності";
  var out = {};          // "siteId|color" або "siteId|*" → true
  var applied = false;

  function prods() {
    try { if (typeof PRODUCTS !== "undefined") return PRODUCTS; } catch (e) {}
    return null;
  }
  function isOut(id, color) {
    return !!(out[id + "|*"] || (color && out[id + "|" + color]));
  }
  window.StanleyStock = { isOut: isOut, loaded: function () { return applied; } };

  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : null; }

  function apply(data) {
    var list = prods();
    if (!list || !data || !Array.isArray(data.items) || !data.items.length) return false;
    var idx = {};
    data.items.forEach(function (it) {
      if (!it) return;
      if (it.id) idx[String(it.id)] = it;
      if (it.slug && !idx[it.slug]) idx[String(it.slug)] = it;
    });
    var changed = false;
    list.forEach(function (p) {
      var entries = MAP.skusFor(p.id).map(function (e) { return { color: e.color, item: idx[e.sku] }; })
        .filter(function (e) { return e.item; });
      if (!entries.length) return;
      changed = true;
      var whole = entries.length === 1 && entries[0].color === null;

      // Видимість
      if (whole) {
        if (entries[0].item.visible === false) p._disabled = true;
      } else {
        var hidden = entries.filter(function (e) { return e.item.visible === false; }).map(function (e) { return e.color; });
        if (hidden.length && Array.isArray(p.colors)) {
          p.colors = p.colors.filter(function (c) { return hidden.indexOf(c) < 0; });
          if (!p.colors.length) p._disabled = true;
        }
      }

      // Наявність
      var shown = entries.filter(function (e) { return e.item.visible !== false; });
      shown.forEach(function (e) {
        if (e.item.inStock === false) out[p.id + "|" + (e.color || "*")] = true;
      });
      var anyInStock = (p.colors || []).some(function (c) { return !isOut(p.id, c); });
      if (whole ? out[p.id + "|*"] : !anyInStock) {
        out[p.id + "|*"] = true;
        p.stock = 0;
      }

      // Ціна: найменша з видимих кольорів, у наявності — в пріоритеті
      var priced = shown.filter(function (e) { return num(e.item.price); });
      var inStockPriced = priced.filter(function (e) { return e.item.inStock !== false; });
      var pool = inStockPriced.length ? inStockPriced : priced;
      if (pool.length) {
        var best = pool[0];
        pool.forEach(function (e) { if (num(e.item.price) < num(best.item.price)) best = e; });
        p.price = num(best.item.price);
        var old = num(best.item.oldPrice);
        p.compareAt = old && old > p.price ? old : null;
      }
    });
    return changed;
  }

  /* ── Позначки «Немає в наявності» на картках і сторінці товару ── */
  function currentRoute() {
    var h = (location.hash || "#home").replace(/^#/, "");
    var parts = h.split("?");
    return { name: parts[0] || "home", params: new URLSearchParams(parts[1] || "") };
  }
  function pdpColor() {
    var sel = document.querySelector('#colorRow [data-color][aria-checked="true"]');
    if (sel) return sel.getAttribute("data-color");
    return currentRoute().params.get("c");
  }
  function pdpId() {
    var r = currentRoute();
    return r.name === "product" ? r.params.get("id") : null;
  }
  function markButton(btn, oos) {
    if (!btn) return;
    if (oos) {
      if (btn.classList.contains("is-oos")) return; // вже позначено (інакше MutationObserver зациклиться)
      if (!btn.dataset.inStockHtml) btn.dataset.inStockHtml = btn.innerHTML;
      btn.textContent = OUT_TEXT;
      btn.classList.add("is-oos");
      btn.setAttribute("aria-disabled", "true");
    } else if (btn.dataset.inStockHtml) {
      btn.innerHTML = btn.dataset.inStockHtml;
      delete btn.dataset.inStockHtml;
      btn.classList.remove("is-oos");
      btn.removeAttribute("aria-disabled");
    }
  }
  function decorate() {
    if (!applied) return;
    document.querySelectorAll("[data-quick-add]").forEach(function (b) {
      var oos = isOut(b.getAttribute("data-quick-add"), b.getAttribute("data-quick-color"));
      markButton(b, oos);
      var card = b.closest(".pcard");
      if (card) {
        card.classList.toggle("is-oos", oos);
        var media = card.querySelector(".pcard__media");
        var tag = media && media.querySelector(".pcard__oos");
        if (oos && media && !tag) {
          tag = document.createElement("span");
          tag.className = "pcard__oos";
          tag.textContent = OUT_TEXT;
          media.appendChild(tag);
        } else if (!oos && tag) tag.remove();
      }
    });
    var id = pdpId();
    if (id) {
      var oos = isOut(id, pdpColor());
      markButton(document.getElementById("addBtn"), oos);
      markButton(document.getElementById("stickyAdd"), oos);
      var row = document.getElementById("colorRow");
      if (row) row.querySelectorAll("[data-color]").forEach(function (s) {
        s.classList.toggle("is-oos", isOut(id, s.getAttribute("data-color")));
      });
    }
  }

  // Не даємо покласти в кошик відсутній товар — і з карток, і зі сторінки товару.
  document.addEventListener("click", function (e) {
    if (!applied || !e.target.closest) return;
    var q = e.target.closest("[data-quick-add]");
    var oos = false;
    if (q) oos = isOut(q.getAttribute("data-quick-add"), q.getAttribute("data-quick-color"));
    else if (e.target.closest("#addBtn, #stickyAdd")) { var id = pdpId(); oos = !!id && isOut(id, pdpColor()); }
    if (!oos) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    try { if (typeof toast === "function") toast(OUT_TEXT, "error"); } catch (err) {}
  }, true);
  // Зміна кольору на сторінці товару — перерахувати кнопку.
  document.addEventListener("click", function (e) {
    if (applied && e.target.closest && e.target.closest("#colorRow [data-color], [data-card-color]")) setTimeout(decorate, 0);
  });

  function hookCart() {
    try {
      if (typeof Cart === "undefined" || Cart.__stockGuard) return;
      var orig = Cart.add;
      Cart.add = function (id, qty, color) {
        if (applied && isOut(id, color)) return;
        return orig.apply(this, arguments);
      };
      Cart.__stockGuard = true;
    } catch (e) {}
  }

  function rerender() {
    var r = currentRoute().name;
    var a = document.activeElement;
    var typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
    if (r === "confirmation" || (r === "checkout" && typing)) return;
    try { if (typeof render === "function") render(); } catch (e) {}
  }

  var mainObs = null;
  function start() {
    hookCart();
    fetch(BASE + "/api/public/catalog", { credentials: "omit" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!apply(data)) return;
        applied = true;
        rerender();
        decorate();
        var main = document.getElementById("main");
        if (main && !mainObs) {
          var t = null;
          mainObs = new MutationObserver(function () { clearTimeout(t); t = setTimeout(decorate, 30); });
          mainObs.observe(main, { childList: true, subtree: true });
        }
      })
      .catch(function () { /* маршруту ще немає / сервер недоступний — лишаємо ціни сайту */ });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
