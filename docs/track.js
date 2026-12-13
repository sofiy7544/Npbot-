/* Анонімна аналітика сайту → POST {STANLEY_API_BASE}/api/public/track
 *
 * Тіло: { e, sid, p?, sku? } — strict-схема сервера (SiteService.TrackSchema)
 *   event     — page_view | product_view | add_to_cart | checkout_start | order_sent
 *   sessionId — випадковий id вкладки (sessionStorage), без жодних персональних даних
 *   path      — «віртуальний» шлях розділу без параметрів: "/", "/shop", "/product", "/checkout"…;
 *               на інших сторінках — з їхнім шляхом ("/go/", "/go/shop") або window.TRACK_PATH
 *   productId — артикул CRM (catalog-data.json id) або id товару сайту, якщо пари немає
 *   ts        — час події, мс (Date.now())
 * Надсилається через navigator.sendBeacon (text/plain — без CORS preflight), запасний варіант —
 * fetch keepalive. Будь-які помилки ігноруються.
 */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  if (!BASE) { window.StanleyTrack = { send: function () {} }; return; }
  var URL_ = BASE + "/api/public/track";

  /* Назви полів в одному місці — якщо сервер чекає інші, міняти тут. */
  var F = { event: "e", sessionId: "sid", path: "p", productId: "sku", ts: null }; // назви полів, як чекає сервер (SiteService.TrackSchema, strict)

  function sessionId() {
    var key = "stanley_sid";
    try {
      var v = sessionStorage.getItem(key);
      if (v && /^[A-Za-z0-9_-]{8,40}$/.test(v)) return v;
      var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
      var bytes = new Uint8Array(22);
      (window.crypto || window.msCrypto).getRandomValues(bytes);
      v = "";
      for (var i = 0; i < bytes.length; i++) v += abc[bytes[i] % abc.length];
      sessionStorage.setItem(key, v);
      return v;
    } catch (e) {
      return "nostorage" + Math.random().toString(36).slice(2, 12);
    }
  }
  var SID = sessionId();

  function route() {
    var h = (location.hash || "").replace(/^#/, "");
    var parts = h.split("?");
    return { name: parts[0] || "home", params: new URLSearchParams(parts[1] || "") };
  }
  /* Базовий шлях сторінки: window.TRACK_PATH (напр. лендинг задає свій), інакше location.pathname,
     якщо це не головна ("/go/" тощо). Далі — розділ з хеша, як раніше. Сервер приймає
     ^/[\w\-./%]*$ до 200 символів, без query. */
  function cleanPath(v) {
    var s = String(v || "").split(/[?#]/)[0].replace(/[^\w\-./%]/g, "");
    if (s.charAt(0) !== "/") s = "/" + s;
    return s.replace(/\/{2,}/g, "/").slice(0, 200);
  }
  function basePath() {
    if (window.TRACK_PATH) return cleanPath(window.TRACK_PATH);
    var p = location.pathname || "/";
    if (p === "/" || /^\/index\.html?$/i.test(p)) return "";
    return cleanPath(p.replace(/\/index\.html?$/i, "/"));
  }
  function vpath(name) {
    var base = basePath();
    var route = name === "home" ? "/" : "/" + String(name).replace(/[^\w-]/g, "").slice(0, 60);
    if (!base) return route;
    if (route === "/") return base;
    return cleanPath(base.replace(/\/+$/, "") + route);
  }
  function productIdFor(siteId, color) {
    if (!siteId) return undefined;
    var map = window.STANLEY_CATALOG_MAP;
    var c = color;
    if (!c) {
      try {
        if (typeof PRODUCTS !== "undefined") {
          for (var i = 0; i < PRODUCTS.length; i++) if (PRODUCTS[i].id === siteId) { c = PRODUCTS[i].colors && PRODUCTS[i].colors[0]; break; }
        }
      } catch (e) {}
    }
    var sku = map && map.sku(siteId, c);
    return String(sku || siteId).slice(0, 80);
  }

  function send(event, productId) {
    try {
      var body = {};
      body[F.event] = event;
      body[F.sessionId] = SID;
      body[F.path] = vpath(route().name);
      if (productId) body[F.productId] = productId;
      if (F.ts) body[F.ts] = Date.now();
      var data = JSON.stringify(body);
      var ok = false;
      if (navigator.sendBeacon) {
        try { ok = navigator.sendBeacon(URL_, data); } catch (e) { ok = false; }
      }
      if (!ok && typeof fetch === "function") {
        fetch(URL_, { method: "POST", body: data, keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } })
          .catch(function () {});
      }
    } catch (e) { /* аналітика ніколи не ламає сайт */ }
  }

  /* ── Події ─────────────────────────────────────────────── */
  var lastKey = "";
  function onRoute() {
    var r = route();
    var key = r.name + "?" + (r.name === "product" ? r.params.get("id") : "");
    if (key === lastKey) return;
    lastKey = key;
    send("page_view");
    if (r.name === "product") send("product_view", productIdFor(r.params.get("id"), r.params.get("c")));
    if (r.name === "checkout") send("checkout_start");
  }

  function hookCart() {
    try {
      if (typeof Cart === "undefined" || Cart.__tracked) return;
      var orig = Cart.add;
      Cart.add = function (id, qty, color) {
        var stock = window.StanleyStock;
        var blocked = stock && stock.loaded() && stock.isOut(id, color);
        var ret = orig.apply(this, arguments);
        if (!blocked) send("add_to_cart", productIdFor(id, color));
        return ret;
      };
      Cart.__tracked = true;
    } catch (e) {}
  }

  window.StanleyTrack = { send: send, sessionId: SID };
  window.addEventListener("hashchange", onRoute);
  function start() { hookCart(); onRoute(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
