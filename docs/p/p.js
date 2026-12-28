/* Сторінки товарів /p/: свіжа ціна й наявність із CRM, «Купити» → кошик магазину (той самий dua_cart, що в app.js) → оформлення.
 * Ціна й наявність уже є в HTML (їх читає Google); скрипт міняє їх, лише якщо в CRM стало інакше. */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  var main = document.querySelector("[data-sku]");
  var sku = main && main.getAttribute("data-sku");
  var buy = document.getElementById("buy");
  var canBuy = !!buy && !document.querySelector("[data-stock].stock--out");

  function fmt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0") + "\u00a0₴"; }
  function put(el, text) { if (el.textContent !== text) el.textContent = text; }

  function apply(items) {
    var idx = {};
    items.forEach(function (it) { idx[it.id] = it; });
    document.querySelectorAll("[data-price]").forEach(function (el) {
      var it = idx[el.getAttribute("data-price")];
      if (it && it.price > 0) put(el, fmt(it.price));
    });
    var me = sku && idx[sku];
    if (!me) return;
    canBuy = me.visible !== false && me.inStock !== false;
    document.querySelectorAll("[data-stock]").forEach(function (el) {
      put(el, canBuy ? "В наявності" : "Немає в наявності");
      el.classList.toggle("stock--out", !canBuy);
    });
    put(buy, canBuy ? "Купити" : "Повідомити, коли з'явиться");
  }

  if (BASE && typeof fetch === "function") {
    fetch(BASE + "/api/public/catalog").then(function (r) { return r.json(); }).then(function (d) {
      if (d && Array.isArray(d.items)) apply(d.items);
    }).catch(function () { /* лишаються дані з HTML; кошик перевіряє наявність ще раз */ });
  }

  if (!main) return;
  document.addEventListener("DOMContentLoaded", function () {
    if (window.StanleyTrack) window.StanleyTrack.send("product_view", sku);
  });
  buy.addEventListener("click", function (e) {
    if (!canBuy || e.ctrlKey || e.metaKey || e.shiftKey) return; // посилання веде на товар у магазині
    try {
      var id = main.getAttribute("data-site-id"), color = main.getAttribute("data-color");
      var cart = JSON.parse(localStorage.getItem("dua_cart") || "[]");
      if (!Array.isArray(cart)) cart = [];
      if (!cart.some(function (x) { return x && x.id === id && x.color === color; })) cart.push({ id: id, qty: 1, color: color });
      localStorage.setItem("dua_cart", JSON.stringify(cart));
    } catch (err) { return; }
    e.preventDefault();
    if (window.StanleyTrack) window.StanleyTrack.send("add_to_cart", sku);
    location.href = "/#checkout";
  });
})();
