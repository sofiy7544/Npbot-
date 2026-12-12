/* Stanley Hub ↔ сайт: відправка замовлень на сервер + вибір міста/відділення НП зі списку.
 *
 * Працює лише коли в site-config.js задано window.STANLEY_API_BASE. Інакше нічого не робить.
 * shop.html не змінюється: скрипт перехоплює запис замовлення в localStorage ("dua_orders"),
 * так само як premium-patch.js, і доповнює поля #f-city / #f-locker автопідбором.
 */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  if (!BASE) return;

  var PENDING_KEY = "stanley_hub_pending";
  var SENT_KEY = "stanley_hub_sent";
  var MAX_AGE_MS = 15 * 60 * 1000; // старі замовлення з localStorage не пересилаємо

  var origSet = Storage.prototype.setItem;
  var origGet = Storage.prototype.getItem;
  function readJson(key, fallback) {
    try { return JSON.parse(origGet.call(localStorage, key) || "") || fallback; } catch (e) { return fallback; }
  }
  function writeJson(key, v) {
    try { origSet.call(localStorage, key, JSON.stringify(v)); } catch (e) {}
  }

  /* ── Вибір НП (заповнюється автопідбором нижче) ─────────── */
  var np = { cityName: "", cityRef: "", warehouseRef: "", warehouseNumber: "", warehouseText: "" };

  /* ── Товари: назва, колір, ціна з каталогу магазину ─────── */
  function catalog() {
    try { if (typeof PRODUCTS !== "undefined") return PRODUCTS; } catch (e) {}
    return window.PRODUCTS || [];
  }
  function colors() {
    try { if (typeof COLORS !== "undefined") return COLORS; } catch (e) {}
    return window.COLORS || {};
  }
  function enrich(order) {
    var list = catalog();
    var cols = colors();
    var items = (order.items || []).map(function (it) {
      var p = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === it.id) { p = list[i]; break; }
      var name = p ? ((p.shortName && p.shortName.uk) || (p.name && p.name.uk) || it.id) : (it.name || it.id);
      var color = it.color ? ((cols[it.color] && cols[it.color].name_uk) || it.color) : null;
      return {
        id: it.id,
        qty: it.qty,
        color: color,
        name: name,
        volume: p && p.volume && p.volume !== "—" ? String(p.volume) : undefined,
        price: p ? Number(p.price) : it.price,
      };
    });
    var out = {};
    for (var k in order) if (Object.prototype.hasOwnProperty.call(order, k)) out[k] = order[k];
    out.items = items;
    return out;
  }

  /* ── Відправка з повтором, якщо мережа впала ───────────── */
  function post(payload) {
    return fetch(BASE + "/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).then(function (r) {
      if (r.status >= 500) throw new Error("HTTP " + r.status);
      return r.json().catch(function () { return {}; });
    });
  }
  function markSent(id) {
    var sent = readJson(SENT_KEY, []);
    if (sent.indexOf(id) < 0) sent.unshift(id);
    writeJson(SENT_KEY, sent.slice(0, 50));
  }
  function queue(payload) {
    var p = readJson(PENDING_KEY, []).filter(function (x) { return x.order.id !== payload.order.id; });
    p.push(payload);
    writeJson(PENDING_KEY, p.slice(-10));
  }
  function unqueue(id) {
    writeJson(PENDING_KEY, readJson(PENDING_KEY, []).filter(function (x) { return x.order.id !== id; }));
  }
  function send(payload) {
    return post(payload).then(function (res) {
      unqueue(payload.order.id);
      markSent(payload.order.id);
      if (res && res.number) {
        try { origSet.call(sessionStorage, "stanley_hub_last_number", res.number); } catch (e) {}
      }
    }).catch(function () { queue(payload); });
  }

  function onOrder(order) {
    if (!order || !order.id) return;
    if (readJson(SENT_KEY, []).indexOf(order.id) >= 0) return;
    var created = Date.parse(order.createdAt || "");
    if (created && Date.now() - created > MAX_AGE_MS) return;
    var sameCity = np.cityName && order.shipping && order.shipping.city === np.cityName;
    var payload = { order: enrich(order) };
    if (sameCity) {
      payload.np = { cityRef: np.cityRef };
      if (np.warehouseRef && order.shipping.locker === np.warehouseText) {
        payload.np.warehouseRef = np.warehouseRef;
        payload.np.warehouseNumber = np.warehouseNumber;
        payload.np.warehouseText = np.warehouseText;
      }
    }
    send(payload);
  }

  Storage.prototype.setItem = function (key, value) {
    var ret = origSet.apply(this, arguments);
    if (this === window.localStorage && key === "dua_orders") {
      try {
        var arr = JSON.parse(value);
        if (Array.isArray(arr) && arr.length) setTimeout(function () { onOrder(arr[0]); }, 0);
      } catch (e) {}
    }
    return ret;
  };

  // Дослати те, що не пішло минулого разу.
  readJson(PENDING_KEY, []).forEach(function (p) { send(p); });

  /* ── Автопідбір міста та відділення НП ──────────────────── */
  var css = document.createElement("style");
  css.textContent =
    ".np-wrap{position:relative}" +
    ".np-list{position:absolute;left:0;right:0;top:100%;z-index:50;margin:4px 0 0;padding:4px;list-style:none;" +
    "background:#fff;border:1px solid rgba(0,0,0,.12);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.12);" +
    "max-height:280px;overflow-y:auto;color:#1d1b18;font-size:14px}" +
    ".np-list li{padding:8px 10px;border-radius:8px;cursor:pointer;line-height:1.3}" +
    ".np-list li:hover,.np-list li.is-active{background:#f2efe9}" +
    ".np-list small{display:block;color:#7a746c;font-size:12px}" +
    ".np-list .np-empty{cursor:default;color:#7a746c}";
  document.head.appendChild(css);

  function shippingMethod() { return (window._co && window._co.shipping) || "np-branch"; }
  function setValue(input, v) {
    input.value = v;
    input.dispatchEvent(new Event("input", { bubbles: true })); // shop.html зберігає значення через input-подію
  }
  function getJson(path) {
    return fetch(BASE + path).then(function (r) { return r.json(); });
  }

  function attachDropdown(input, fetcher, onPick) {
    if (input.dataset.npBound) return;
    input.dataset.npBound = "1";
    input.setAttribute("autocomplete", "off");
    var wrap = input.parentNode;
    wrap.classList.add("np-wrap");
    var list = document.createElement("ul");
    list.className = "np-list";
    list.hidden = true;
    wrap.appendChild(list);
    var items = [];
    var active = -1;
    var timer = null;
    var seq = 0;

    function render() {
      if (!items.length) { list.hidden = true; return; }
      list.innerHTML = "";
      items.forEach(function (it, i) {
        var li = document.createElement("li");
        if (it.empty) li.className = "np-empty";
        else if (i === active) li.className = "is-active";
        li.textContent = it.label;
        if (it.sub) { var s = document.createElement("small"); s.textContent = it.sub; li.appendChild(s); }
        li.addEventListener("mousedown", function (e) {
          e.preventDefault();
          if (!it.empty) pick(it);
        });
        list.appendChild(li);
      });
      list.hidden = false;
    }
    function pick(it) {
      items = [];
      list.hidden = true;
      onPick(it);
    }
    function load() {
      var my = ++seq;
      fetcher(input.value.trim()).then(function (res) {
        if (my !== seq) return;
        items = res;
        active = -1;
        render();
      }).catch(function () { items = []; render(); });
    }
    input.addEventListener("input", function (e) {
      if (!e.isTrusted) return; // наше власне setValue
      clearTimeout(timer);
      timer = setTimeout(load, 250);
    });
    input.addEventListener("focus", function () { load(); });
    input.addEventListener("blur", function () { setTimeout(function () { list.hidden = true; }, 150); });
    input.addEventListener("keydown", function (e) {
      if (list.hidden || !items.length) return;
      if (e.key === "ArrowDown") { active = Math.min(active + 1, items.length - 1); render(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { active = Math.max(active - 1, 0); render(); e.preventDefault(); }
      else if (e.key === "Enter" && active >= 0 && !items[active].empty) { pick(items[active]); e.preventDefault(); }
      else if (e.key === "Escape") { list.hidden = true; }
    });
  }

  function bindCity(input) {
    attachDropdown(input, function (q) {
      if (q.length < 2) return Promise.resolve([]);
      return getJson("/api/np/cities?q=" + encodeURIComponent(q)).then(function (d) {
        var arr = (d.items || []).map(function (c) { return { label: c.name, sub: c.area ? c.area + " обл." : "", data: c }; });
        return arr.length ? arr : [{ label: "Місто не знайдено — перевірте назву", empty: true }];
      });
    }, function (it) {
      np.cityName = it.data.name;
      np.cityRef = it.data.ref;
      np.warehouseRef = np.warehouseNumber = np.warehouseText = "";
      setValue(input, it.data.name);
      var locker = document.getElementById("f-locker");
      if (locker && shippingMethod() !== "np-courier") { setValue(locker, ""); locker.focus(); }
    });
    input.addEventListener("input", function (e) {
      if (e.isTrusted && input.value.trim() !== np.cityName) { np.cityRef = ""; np.cityName = ""; }
    });
  }

  function bindLocker(input) {
    attachDropdown(input, function (q) {
      var method = shippingMethod();
      if (method === "np-courier") return Promise.resolve([]); // адреса кур'єра — вільний текст
      if (!np.cityRef) return Promise.resolve([{ label: "Спершу оберіть місто зі списку", empty: true }]);
      var type = method === "np-locker" ? "postomat" : "branch";
      return getJson("/api/np/warehouses?cityRef=" + encodeURIComponent(np.cityRef) + "&type=" + type + "&q=" + encodeURIComponent(q))
        .then(function (d) {
          var arr = (d.items || []).map(function (w) { return { label: w.name, data: w }; });
          return arr.length ? arr : [{ label: type === "postomat" ? "Поштомат не знайдено" : "Відділення не знайдено", empty: true }];
        });
    }, function (it) {
      np.warehouseRef = it.data.ref;
      np.warehouseNumber = it.data.number;
      np.warehouseText = it.data.name;
      setValue(input, it.data.name);
    });
    input.addEventListener("input", function (e) {
      if (e.isTrusted && input.value !== np.warehouseText) { np.warehouseRef = ""; np.warehouseNumber = ""; np.warehouseText = ""; }
    });
  }

  // Зміна способу доставки — вибране відділення вже не підходить.
  document.addEventListener("click", function (e) {
    var c = e.target.closest && e.target.closest("[data-shipping]");
    if (c) { np.warehouseRef = np.warehouseNumber = np.warehouseText = ""; }
  }, true);

  // Чекаут рендериться заново при кожному переході — підключаємось до нових полів.
  function scan() {
    var city = document.getElementById("f-city");
    var locker = document.getElementById("f-locker");
    if (city && !city.dataset.npBound) {
      bindCity(city);
      if (city.value && city.value !== np.cityName) { np.cityRef = ""; np.cityName = ""; }
    }
    if (locker && !locker.dataset.npBound) bindLocker(locker);
  }
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
