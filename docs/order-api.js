/* Stanley Hub ↔ сайт: відправка замовлення на сервер + вибір міста/відділення НП зі списку.
 *
 *   window.StanleyOrders.submit(order, extra) → Promise<{ number, duplicate, payUrl, payRetry, orderToken }>
 *     payRetry — банк не дав посилання: payLink(orderToken) просить ще раз; orderToken — також мітка для Telegram-бота.
 *     Надсилає POST {STANLEY_API_BASE}/api/orders з тілом { order, np?, website? };
 *     order.utm / order.source / order.landing — джерело візиту (див. captureAttr).
 *     (формат — server/src/presentation/http/site-order.ts). Помилка → reject(Error)
 *     з повідомленням українською, яке можна показати покупцю.
 *
 * Автопідбір: поля #f-city / #f-locker у чекауті (app.js → viewCheckout)
 * отримують випадаючі списки GET /api/np/cities?q= і /api/np/warehouses?cityRef=&type=&q=.
 */
(function () {
  "use strict";
  var BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");

  /* ── Звідки прийшов покупець: utm_* з першої сторінки візиту ───
   * Посилання в Instagram / Telegram: https://stanleybrand.com.ua/?utm_source=instagram
   * Сервер (site-order.ts → attribution) ставить джерело замовлення за utm_source,
   * а без нього — за назвою реферера (order.source). Зберігаємо в sessionStorage,
   * бо далі покупець ходить хеш-маршрутами й параметри зникають. */
  var UTM_KEY = "ssm_attr";
  function readAttr() {
    try { return JSON.parse(sessionStorage.getItem(UTM_KEY) || "null"); } catch (e) { return null; }
  }
  (function captureAttr() {
    if (readAttr()) return;
    var q = location.search || "";
    var h = location.hash || "", hi = h.indexOf("?");
    if (hi > -1) q += (q ? "&" : "?") + h.slice(hi + 1);
    var params; try { params = new URLSearchParams(q); } catch (e) { return; }
    var utm = {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "ttclid"].forEach(function (k) {
      var v = params.get(k); if (v) utm[k] = String(v).slice(0, k.indexOf("clid") > -1 ? 120 : 300);
    });
    var ref = "", host = "";
    try { host = document.referrer ? new URL(document.referrer).hostname : ""; } catch (e) {}
    if (host && host !== location.hostname) ref = host.slice(0, 80);
    var ua = navigator.userAgent || "";
    if (!ref && /Instagram/i.test(ua)) ref = "Instagram";
    else if (!ref && /FBAN|FBAV/i.test(ua)) ref = "Facebook";
    var attr = { utm: utm, source: ref || null, landing: (location.pathname || "/").slice(0, 120) || "/" };
    try { sessionStorage.setItem(UTM_KEY, JSON.stringify(attr)); } catch (e) {}
  })();

  /* ── Вибір НП (заповнюється автопідбором нижче) ─────────── */
  var np = { cityName: "", cityRef: "", warehouseRef: "", warehouseNumber: "", warehouseText: "" };

  /* ── Товари: артикул CRM, назва, колір, ціна ─────────────── */
  function products() {
    try { if (typeof PRODUCTS !== "undefined") return PRODUCTS; } catch (e) {}
    return [];
  }
  function colors() {
    try { if (typeof COLORS !== "undefined") return COLORS; } catch (e) {}
    return {};
  }
  function toServerItems(items) {
    var list = products();
    var cols = colors();
    var map = window.STANLEY_CATALOG_MAP;
    return (items || []).map(function (it) {
      var p = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === it.id) { p = list[i]; break; }
      var name = p ? (typeof p.name === "string" ? p.name : ((p.shortName && p.shortName.uk) || (p.name && p.name.uk) || it.id)) : it.id;
      var colorName = it.color ? ((cols[it.color] && cols[it.color].name_uk) || it.color) : null;
      var sku = (map && map.sku(it.id, it.color)) || it.id;
      var out = {
        id: sku,                 // артикул CRM (catalog-data.json), якщо є пара; інакше id товару сайту
        siteId: it.id,
        colorKey: it.color || null,
        qty: it.qty,
        color: colorName,
        name: name,
        // Ціна кольору з каталогу (app.js → window.sitePrice), інакше ціна товару.
        price: typeof window.sitePrice === "function" && window.sitePrice(it.id, it.color) != null
          ? Number(window.sitePrice(it.id, it.color)) : (p ? Number(p.price) : undefined),
      };
      if (p && p.volume && p.volume !== "—") out.volume = String(p.volume);
      return out;
    });
  }

  function buildBody(order, extra) {
    var o = {};
    for (var k in order) if (Object.prototype.hasOwnProperty.call(order, k)) o[k] = order[k];
    o.items = toServerItems(order.items);
    var attr = readAttr();
    if (attr) {
      if (attr.utm && Object.keys(attr.utm).length && !o.utm) o.utm = attr.utm;
      if (attr.source && !o.source) o.source = attr.source;
      if (attr.landing && !o.landing) o.landing = attr.landing;
    }
    var body = { order: o };
    var sh = order.shipping || {};
    if (np.cityRef && sh.city === np.cityName) {
      body.np = { cityRef: np.cityRef };
      if (sh.method !== "np-courier" && np.warehouseRef && sh.locker === np.warehouseText) {
        body.np.warehouseRef = np.warehouseRef;
        body.np.warehouseNumber = String(np.warehouseNumber || "");
        body.np.warehouseText = np.warehouseText;
      }
    }
    if (extra && extra.website) body.website = String(extra.website).slice(0, 200);
    return body;
  }

  function submit(order, extra) {
    if (!BASE) return Promise.reject(new Error("Приймання замовлень на сайті тимчасово не працює."));
    var body = buildBody(order, extra);
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 20000) : null;
    var done = function () { if (timer) clearTimeout(timer); };
    return fetch(BASE + "/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (r) {
      done();
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (r.ok && data && data.ok !== false) return { number: data.number || null, duplicate: !!data.duplicate, payUrl: data.payUrl || null, payRetry: !!data.payRetry, orderToken: data.orderToken || null };
        var msg;
        if (r.status === 429) msg = "Забагато спроб за хвилину. Зачекайте трохи й спробуйте ще раз.";
        else if (r.status >= 500) msg = "Сервер магазину тимчасово не відповідає.";
        else msg = (data && data.error) || "Сервер не прийняв замовлення (код " + r.status + ").";
        throw new Error(msg);
      });
    }, function () {
      done();
      throw new Error("Немає зв'язку із сервером магазину. Перевірте інтернет.");
    });
  }

  /** Ще раз попросити посилання на оплату → Promise<{ payUrl, paid }>. */
  function payLink(token) {
    return fetch(BASE + "/api/orders/pay-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: token }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok && d && (d.payUrl || d.paid)) return { payUrl: d.payUrl || null, paid: !!d.paid };
        throw new Error(r.status === 429 ? "Забагато спроб. Зачекайте хвилину." : (d && d.error) || "Не вдалося отримати посилання. Спробуйте за хвилину.");
      });
    }, function () { throw new Error("Немає зв'язку із сервером магазину. Перевірте інтернет."); });
  }

  window.StanleyOrders = {
    enabled: !!BASE, submit: submit, buildBody: buildBody, payLink: payLink,
    /** Чи вибрано саме це відділення зі списку НП (деякі пункти не мають номера в назві). */
    lockerPicked: function (text) { return !!np.warehouseRef && text === np.warehouseText; },
  };
  if (!BASE) return;

  /* ── Автопідбір міста та відділення НП ──────────────────── */
  var css = document.createElement("style");
  css.textContent =
    ".np-wrap{position:relative}" +
    ".np-list{position:absolute;left:0;right:0;top:100%;z-index:50;margin:4px 0 0;padding:4px;list-style:none;" +
    "background:#fff;border:1px solid rgba(0,0,0,.12);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.12);" +
    "max-height:280px;overflow-y:auto;color:#1d1b18;font-size:14px}" +
    ".np-list li{padding:10px 12px;border-radius:8px;cursor:pointer;line-height:1.3}" +
    ".np-list li:hover,.np-list li.is-active{background:#f2efe9}" +
    ".np-list small{display:block;color:#7a746c;font-size:12px}" +
    ".np-list .np-empty{cursor:default;color:#7a746c}";
  document.head.appendChild(css);

  function shippingMethod() { return (window._co && window._co.shipping) || "np-branch"; }
  function setValue(input, v) {
    input.value = v;
    input.dispatchEvent(new Event("input", { bubbles: true })); // index.html зберігає значення через input-подію
  }
  // Нова Пошта не відповіла (503 / мережа) — далі місто й відділення лише текстом, без підказок;
  // замовлення приймається як є, адресу звіряє менеджер.
  // 26.12.2026: пауза 30 с, а не «до перезавантаження», і покупець бачить, що підказок зараз немає.
  var npDownUntil = 0;
  function npDown() { return Date.now() < npDownUntil; }
  function npFail() { npDownUntil = Date.now() + 30000; }
  function npOffline(text) { return [{ label: "Підказки Нової Пошти зараз недоступні", sub: text, empty: true }]; }
  function getJson(path) {
    return fetch(BASE + path).then(function (r) {
      if (!r.ok) {
        if (path.indexOf("/api/np/") === 0) npFail();
        throw new Error("HTTP " + r.status);
      }
      return r.json();
    }, function (e) {
      if (path.indexOf("/api/np/") === 0) npFail();
      throw e;
    });
  }

  function attachDropdown(input, fetcher, onPick, offline) {
    if (input.dataset.npBound) return;
    input.dataset.npBound = "1";
    input.setAttribute("autocomplete", "off");
    var wrap = input.parentNode;
    wrap.classList.add("np-wrap");
    var list = document.createElement("ul");
    list.className = "np-list";
    list.setAttribute("role", "listbox");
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
        li.setAttribute("role", "option");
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
      }).catch(function () {
        if (my !== seq) return;
        items = npOffline(offline); // поле лишається звичайним текстом
        render();
      });
    }
    input.addEventListener("input", function (e) {
      if (!e.isTrusted) return; // наше власне setValue
      clearTimeout(timer);
      timer = setTimeout(load, 150);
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

  var OFF_CITY = "Напишіть назву міста повністю — менеджер перевірить";
  var OFF_WH = "Напишіть номер, напр. «Відділення №5»";
  function bindCity(input) {
    attachDropdown(input, function (q) {
      if (q.length < 2) return Promise.resolve([]);
      if (npDown()) return Promise.resolve(npOffline(OFF_CITY));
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
    }, OFF_CITY);
    input.addEventListener("input", function (e) {
      if (e.isTrusted && input.value.trim() !== np.cityName) { np.cityRef = ""; np.cityName = ""; }
    });
  }

  function bindLocker(input) {
    attachDropdown(input, function (q) {
      var method = shippingMethod();
      if (method === "np-courier") return Promise.resolve([]); // адреса кур'єра — вільний текст
      if (npDown()) return Promise.resolve(npOffline(OFF_WH)); // вільний текст — менеджер перевірить
      if (!np.cityRef) return Promise.resolve([{ label: "Спершу оберіть місто зі списку", empty: true }]);
      var type = method === "np-locker" ? "postomat" : "branch";
      return getJson("/api/np/warehouses?cityRef=" + encodeURIComponent(np.cityRef) + "&type=" + type + "&q=" + encodeURIComponent(q))
        .then(function (d) {
          var arr = (d.items || []).map(function (w) { return { label: w.name, data: w }; });
          return arr.length ? arr : [{ label: type === "postomat" ? "Поштомат не знайдено — потрібен номер, напр. «Поштомат №1234»" : "Відділення не знайдено — потрібен номер, напр. «Відділення №5»", empty: true }];
        });
    }, function (it) {
      np.warehouseRef = it.data.ref;
      np.warehouseNumber = it.data.number;
      np.warehouseText = it.data.name;
      setValue(input, it.data.name);
    }, OFF_WH);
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
