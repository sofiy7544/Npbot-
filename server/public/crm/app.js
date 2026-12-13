/* Stanley CRM — vanilla JS, no build step. Talks to /api/crm/* with a Bearer session token (POST /api/crm/login). */
(function () {
  "use strict";

  var TOKEN_KEY = "stanley_crm_token";
  var STATUS = {
    NEW: "Нові", CONFIRMED: "Підтверджені", SHIPPED: "Відправлені", DELIVERED: "Отримані",
    REFUSED: "Відмова", RETURNED: "Повернення", CANCELLED: "Скасовані",
  };
  var STATUS_ONE = {
    NEW: "Нове", CONFIRMED: "Підтверджене", SHIPPED: "Відправлене", DELIVERED: "Отримане",
    REFUSED: "Відмова", RETURNED: "Повернення", CANCELLED: "Скасоване",
  };
  var SHIP_STATUS = {
    CREATED: "ТТН створено", IN_TRANSIT: "У дорозі", ARRIVED: "У відділенні", RECEIVED: "Отримана",
    RETURNED: "Повернення", REFUSED: "Відмова", CANCELLED: "Скасована", UNKNOWN: "Невідомо",
  };
  var DELIVERY = { NP_BRANCH: "НП · відділення", NP_POSTOMAT: "НП · поштомат", NP_COURIER: "НП · кур'єр" };
  var PAYMENT = { COD: "Накладений платіж", PREPAID: "Передоплата", ONLINE: "Онлайн" };
  var SOURCE = { SITE: "сайт", TELEGRAM: "Telegram", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", THREADS: "Threads", TIKTOK: "TikTok", MANUAL: "вручну" };
  var EVENT = {
    created: "Замовлення створено", status_changed: "Зміна статусу", note: "Нотатка", edited: "Змінено дані",
    paid: "Оплата", ttn_created: "Створено ТТН", ttn_failed: "Помилка ТТН", np_status: "Статус НП", warning: "Увага",
    receipt: "Чек клієнта", receipt_checked: "Чек перевірено",
  };
  var WARN = {
    total_mismatch: "Сума на сайті не збігається з перерахунком",
    phone_invalid: "Телефон не схожий на український мобільний",
    item_without_price: "Є товар без ціни — перевірте суму",
    unknown_product: "Невідомий товар — артикула немає в «Товарах»",
  };

  var ROLE = { OWNER: "власник", MANAGER: "менеджер", VIEWER: "перегляд" };
  // Мови й теми (етап 5): словник у i18n.js, переклад інтерфейсу — там само.
  var I18N = window.CRM_I18N || null;
  function t(key, vars) { return I18N ? I18N.t(key, vars) : key; }
  function loc() { return I18N ? I18N.locale() : "uk-UA"; }
  var state = { status: "", q: "", page: 1, stats: null, current: null, user: null, tab: "overview", lastOrders: [] };
  var $ = function (s, r) { return (r || document).querySelector(s); };

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uah(n) { return (Number(n) || 0).toLocaleString(loc()) + " ₴"; }
  function dt(s) {
    var d = new Date(s);
    return d.toLocaleDateString(loc(), { day: "2-digit", month: "2-digit" }) + " " +
      d.toLocaleTimeString(loc(), { hour: "2-digit", minute: "2-digit" });
  }
  function badge(st) { return '<span class="badge s-' + esc(st) + '">' + esc(STATUS_ONE[st] || st) + "</span>"; }

  var toastTimer;
  function toast(msg, isError) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (isError ? " is-error" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 6000 : 2500);
  }

  // ── API ────────────────────────────────────────────────────
  function token() { return localStorage.getItem(TOKEN_KEY) || ""; }
  function api(path, opts) {
    opts = opts || {};
    var headers = { Authorization: "Bearer " + token() };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch("/api/crm" + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "HTTP " + r.status }; }).then(function (j) {
        if (r.status === 401 && token()) { logout(); throw new Error(j.error || "Потрібен вхід"); }
        if (!r.ok || j.ok === false) throw new Error(j.error || "HTTP " + r.status);
        return j;
      });
    });
  }

  // ── Auth ───────────────────────────────────────────────────
  function showLogin() { $("#app").hidden = true; $("#login").hidden = false; $("#loginToken").focus(); }
  function logout() { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); closeDrawer(); showLogin(); }
  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#loginError");
    err.hidden = true;
    var btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    fetch("/api/crm/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: $("#loginName").value.trim(), password: $("#loginToken").value }),
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "HTTP " + r.status }; });
    }).then(function (j) {
      if (!j.ok) throw new Error(j.error || "Не вдалося увійти");
      localStorage.setItem(TOKEN_KEY, j.token);
      $("#loginToken").value = "";
      return api("/me").then(start);
    }).catch(function (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }).then(function () { btn.disabled = false; });
  });
  // Етап 9: «Вийти» завершує сесію й на сервері (власник може бачити й завершувати сесії менеджерів).
  $("#logout").addEventListener("click", function () {
    var tk = token();
    if (tk) fetch("/api/crm/logout", { method: "POST", headers: { Authorization: "Bearer " + tk } }).catch(function () {});
    logout();
  });

  // ── Tabs ───────────────────────────────────────────────────
  $("#tabs").addEventListener("click", function (e) {
    var b = e.target.closest(".tab");
    if (!b) return;
    showTab(b.dataset.tab);
  });
  var TABS = ["overview", "orders", "dialogs", "customers", "products", "marketing", "analytics", "schema", "settings"];
  function showTab(name) {
    if (TABS.indexOf(name) < 0) name = "overview";
    if ((name === "settings" || name === "analytics") && !isOwner()) name = "overview";
    if (state.tab === "schema" && name !== "schema" && window.CRM_SCHEMA) window.CRM_SCHEMA.unmount();
    state.tab = name;
    document.querySelectorAll(".tab").forEach(function (x) { x.classList.toggle("is-active", x.dataset.tab === name); });
    TABS.forEach(function (t) { $("#tab-" + t).hidden = t !== name; });
    try { localStorage.setItem("stanley_crm_tab", name); } catch (e) { /* private mode */ }
    if (name === "overview") loadOverview();
    if (name === "orders") refreshLists();
    if (name === "customers") loadCustomers();
    if (name === "dialogs") loadDialogs();
    if (name === "products") loadProducts();
    if (name === "marketing") loadMarketing();
    if (name === "settings") loadSettings();
    if (name === "analytics") loadAnalytics();
    if (name === "schema" && window.CRM_SCHEMA) window.CRM_SCHEMA.mount($("#tab-schema"), CRM, isOwner());
    window.scrollTo(0, 0);
  }
  function isOwner() { return !!state.user && state.user.role === "OWNER"; }
  function canWrite() { return !!state.user && state.user.role !== "VIEWER"; }

  // ── Stats + status pills ───────────────────────────────────
  function loadStats() {
    return api("/stats").then(function (s) {
      state.stats = s;
      var c = s.byStatus || {};
      var all = Object.keys(c).reduce(function (a, k) { return a + c[k]; }, 0);
      var n = $("#ordersNew");
      n.textContent = String(c.NEW || 0);
      n.hidden = !c.NEW;
      var pills = [["", "Усі", all]].concat(Object.keys(STATUS).map(function (k) { return [k, STATUS[k], c[k] || 0]; }));
      $("#statusPills").innerHTML = pills.map(function (p) {
        return '<button class="pill' + (state.status === p[0] ? " is-active" : "") + '" data-status="' + p[0] + '">' +
          esc(p[1]) + "<i>" + p[2] + "</i></button>";
      }).join("");
    });
  }
  function stat(v, label) { return '<div class="stat"><b>' + esc(v) + "</b><span>" + esc(label) + "</span></div>"; }
  $("#statusPills").addEventListener("click", function (e) {
    var b = e.target.closest(".pill");
    if (!b) return;
    state.status = b.dataset.status;
    state.page = 1;
    document.querySelectorAll("#statusPills .pill").forEach(function (x) { x.classList.toggle("is-active", x === b); });
    loadOrders();
  });
  $("#sourceFilter").addEventListener("change", function (e) { state.source = e.target.value; state.page = 1; loadOrders(); });
  $("#callbackFilter").addEventListener("click", function (e) {
    state.callback = !state.callback;
    e.currentTarget.setAttribute("aria-pressed", String(state.callback));
    e.currentTarget.classList.toggle("is-active", state.callback);
    state.page = 1;
    loadOrders();
  });
  var searchTimer;
  $("#search").addEventListener("input", function (e) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { state.q = e.target.value.trim(); state.page = 1; loadOrders(); }, 300);
  });

  // ── Orders list ────────────────────────────────────────────
  function loadOrders() {
    var qs = new URLSearchParams({ page: String(state.page), pageSize: "50" });
    if (state.status) qs.set("status", state.status);
    if (state.q) qs.set("q", state.q);
    if (state.source) qs.set("source", state.source);
    if (state.callback) qs.set("callback", "1");
    return api("/orders?" + qs).then(renderOrders).catch(function (e) { toast(e.message, true); });
  }
  function renderOrders(d) {
    state.lastOrders = d.items;
    if (!d.items.length) {
      $("#ordersList").innerHTML = '<div class="empty"><div class="empty__icon">📭</div><p>Замовлень не знайдено.</p></div>';
      $("#pager").innerHTML = "";
      return;
    }
    $("#ordersList").innerHTML =
      '<table class="table"><thead><tr><th>№</th><th>Дата</th><th>Клієнт</th><th>Доставка</th><th>Сума</th><th>Статус</th><th>ТТН</th></tr></thead><tbody>' +
      d.items.map(function (o) {
        var ship = o.shipments && o.shipments[0];
        var qty = o.items.reduce(function (a, it) { return a + it.qty; }, 0);
        return '<tr class="row" data-id="' + esc(o.id) + '">' +
          '<td data-l="№"><b>' + esc(o.number) + '</b><div class="sub">' + esc(SOURCE[o.source] || o.source) +
            (o.utm && o.utm.campaign ? " · " + esc(o.utm.campaign) : "") + "</div>" +
            (o.callback ? '<span class="tag tag--warn" title="Передзвонити, уточнити доставку">📞 передзвонити</span>' : "") + "</td>" +
          '<td data-l="Дата" class="num">' + esc(dt(o.createdAt)) + "</td>" +
          '<td data-l="Клієнт">' + esc(o.lastName + " " + o.firstName) + '<div class="sub num">' + esc(o.phone) + "</div></td>" +
          '<td data-l="Доставка">' + (o.callback && !o.cityName ? '<span class="sub">уточнить менеджер</span>' : esc(o.cityName) + '<div class="sub">' + esc(DELIVERY[o.deliveryType] || "") + "</div>") + "</td>" +
          '<td data-l="Сума" class="num"><b>' + uah(o.total) + '</b><div class="sub">' + qty + " шт · " + esc(PAYMENT[o.paymentType] || "") +
            (o.isPaid ? ' <span class="tag tag--ok">оплачено</span>' : "") + "</div>" + payTag(o) + "</td>" +
          '<td data-l="Статус">' + badge(o.status) + "</td>" +
          '<td data-l="ТТН">' + (ship ? '<span class="mono">' + esc(ship.ttn) + '</span><div class="sub">' + esc(SHIP_STATUS[ship.status] || ship.status) + "</div>" : '<span class="sub">—</span>') + "</td>" +
          "</tr>";
      }).join("") + "</tbody></table>";
    var pages = Math.ceil(d.total / d.pageSize);
    $("#pager").innerHTML = pages > 1
      ? '<button class="btn btn--sm" data-page="' + (d.page - 1) + '"' + (d.page <= 1 ? " disabled" : "") + '>←</button>' +
        '<span class="sub">' + d.page + " / " + pages + "</span>" +
        '<button class="btn btn--sm" data-page="' + (d.page + 1) + '"' + (d.page >= pages ? " disabled" : "") + ">→</button>"
      : "";
  }
  $("#ordersList").addEventListener("click", function (e) {
    var tr = e.target.closest("tr.row");
    if (tr) openOrder(tr.dataset.id);
  });
  $("#pager").addEventListener("click", function (e) {
    var b = e.target.closest("[data-page]");
    if (!b || b.disabled) return;
    state.page = Number(b.dataset.page);
    loadOrders();
  });

  // Етап 10: стан оплати (передоплата 200 грн для наложки, чек на перевірку) — з сервера (shop-rules paymentState).
  function payTag(o) {
    var p = o.payment;
    if (!p || p.code === "PAID" || p.code === "COD_LEGACY") return "";
    var cls = p.code === "RECEIPT" ? "tag--bad" : p.code === "PREPAY_OK" ? "tag--ok" : "tag--warn";
    return '<span class="tag ' + cls + '">' + (p.code === "RECEIPT" ? "🧾 " : p.code === "AWAIT_PREPAY" || p.code === "AWAIT_FULL" ? "⏳ " : "") + esc(p.label) + "</span>";
  }

  // ── Order drawer ───────────────────────────────────────────
  function openOrder(id) {
    if (location.hash !== "#order-" + id) history.replaceState(null, "", "#order-" + id);
    return api("/orders/" + id).then(function (d) { renderDrawer(d.order); }).catch(function (e) { toast(e.message, true); });
  }
  function closeDrawer() {
    $("#drawer").hidden = true;
    $("#drawerBackdrop").hidden = true;
    state.current = null;
    if (location.hash.indexOf("#order-") === 0) history.replaceState(null, "", location.pathname);
  }
  $("#drawerBackdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeDrawer(); });

  function utmLine(o) {
    var u = o.utm || {};
    var parts = [];
    if (u.source) parts.push("utm_source=" + u.source);
    if (u.medium) parts.push("medium=" + u.medium);
    if (u.campaign) parts.push("campaign=" + u.campaign);
    if (u.content) parts.push("content=" + u.content);
    if (o.landing) parts.push("сторінка " + o.landing);
    if (u.fbclid) parts.push("fbclid");
    if (u.ttclid) parts.push("ttclid");
    return parts.length ? '<div class="sub mono" title="Мітки реклами">🔗 ' + esc(parts.join(" · ")) + "</div>" : "";
  }
  function liveShipment(o) {
    return (o.shipments || []).filter(function (s) { return s.status !== "CANCELLED"; })[0] || null;
  }

  function renderDrawer(o) {
    state.current = o;
    var ship = liveShipment(o);
    var closed = ["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"].indexOf(o.status) >= 0;
    var warnings = (o.events || []).filter(function (e) { return e.type === "warning"; });

    var actions = [];
    if (o.status === "NEW") actions.push('<button class="btn btn--primary" data-act="confirm">✅ Підтвердити</button>');
    var needAddress = o.callback && !o.cityName && !o.cityRef;
    if (!ship && !closed && !needAddress) actions.push('<button class="btn' + (o.status === "CONFIRMED" ? " btn--primary" : "") + '" data-act="ttn">📦 Створити ТТН</button>');
    if (ship) actions.push('<button class="btn" data-act="refresh">🔄 Оновити статус</button>');
    actions.push('<button class="btn" data-act="paid">' + (o.isPaid ? "↩︎ Зняти «оплачено»" : "💰 Позначити оплаченим") + "</button>");
    if (!closed && !ship) actions.push('<button class="btn btn--danger" data-act="cancel">Скасувати</button>');
    if (o.status === "CANCELLED") actions.push('<button class="btn" data-act="reopen">Відновити</button>');

    var items = o.items.map(function (it) {
      return "<tr><td>" + esc(it.name) + (it.color ? ' <span class="tag">' + esc(it.color) + "</span>" : "") +
        '</td><td class="num">× ' + it.qty + '</td><td class="num">' + uah(it.unitPrice * it.qty) + "</td></tr>";
    }).join("");

    var place = o.deliveryType === "NP_COURIER"
      ? esc(o.courierAddress || "—")
      : o.warehouseText ? esc(o.warehouseText) : o.warehouseNumber ? "№" + esc(o.warehouseNumber) : "";

    var shipments = (o.shipments || []).map(function (s) {
      return '<div class="row-inline"><span class="mono">' + esc(s.ttn) + "</span>" +
        '<span class="tag">' + esc(SHIP_STATUS[s.status] || s.status) + "</span>" +
        (s.codAmount ? '<span class="tag">наложка ' + uah(s.codAmount) + "</span>" : "") +
        (s.costOnSite ? '<span class="sub">доставка ~' + uah(s.costOnSite) + "</span>" : "") + "</div>";
    }).join("") || '<span class="sub">ТТН ще немає</span>';

    var timeline = (o.events || []).map(function (e) {
      return '<li><b>' + esc(EVENT[e.type] || e.type) + "</b> " + eventText(e) +
        '<div class="sub">' + esc(dt(e.createdAt)) + " · " + esc(e.actorName || e.actor || "") + "</div></li>";
    }).join("");

    $("#drawer").innerHTML =
      '<div class="drawer__head"><h2>' + esc(o.number) + "</h2>" + badge(o.status) +
      '<button class="btn btn--ghost" data-act="close" title="Закрити">✕</button></div>' +
      '<div class="sub">' + esc(dt(o.createdAt)) + " · джерело: " + esc(SOURCE[o.source] || o.source) + "</div>" +
      utmLine(o) +
      (o.callback ? '<div class="box box--warn"><b>📞 Передзвонити, уточнити доставку.</b> <span class="sub">Клієнт залишив лише ім\'я й телефон.' +
        (needAddress ? " Заповніть місто й відділення нижче («Виправити доставку»), тоді з'явиться «Створити ТТН»." : "") + "</span></div>" : "") +
      (warnings.length ? '<div class="box">' + warnings.map(function (w) {
        return '<div><span class="tag tag--warn">⚠</span> ' + esc(WARN[w.payload.kind] || w.payload.kind) +
          (w.payload.kind === "total_mismatch" ? " (сайт: " + uah(w.payload.declared) + ", сервер: " + uah(w.payload.computed) + ")" : "") +
          (w.payload.kind === "unknown_product" && w.payload.skus ? ": " + esc(w.payload.skus.join(", ")) : "") + "</div>";
      }).join("") + "</div>" : "") +
      '<div class="actions">' + actions.join("") + "</div>" +

      '<div class="box"><h3>Товари</h3><table class="table items"><tbody>' + items + "</tbody></table>" +
      '<div class="totals">' +
        (o.discount ? "<span>Знижка −" + uah(o.discount) + "</span>" : "") +
        (o.shippingCost ? "<span>Доставка " + uah(o.shippingCost) + "</span>" : "") +
        (o.codFee ? "<span>Комісія наложки " + uah(o.codFee) + "</span>" : "") +
        "<b>" + (o.prepayRequired > 0 ? "До сплати " : "Разом ") + uah(o.total) + "</b>" +
        '<span class="sub">' + esc(PAYMENT[o.paymentType] || o.paymentType) + (o.paymentMethod ? " (" + esc(o.paymentMethod) + ")" : "") +
        (o.isPaid ? ' <span class="tag tag--ok">оплачено</span>' : "") + "</span>" +
        (o.prepayRequired > 0 ? '<span class="sub">Передоплата ' + uah(o.prepayRequired) + " на рахунок ФОП · на пошті " + uah(Math.max(0, o.total - Math.max(o.prepaidAmount || 0, 0))) + " + комісія НП 20 грн + 2% · доставка за тарифами НП</span>" : "") +
      "</div>" + (payTag(o) ? '<div style="margin-top:6px">' + payTag(o) +
        (o.receiptAt ? ' <button class="btn btn--sm" data-act="receipt" data-write>✓ Чек перевірено</button> <span class="sub">Чек не підтверджує оплату автоматично — перевірте надходження на рахунок ФОП.</span>' : "") + "</div>" : "") +
      '<div class="row-inline" style="margin-top:10px"><label class="sub" for="prepaid">Передоплата, ₴</label>' +
        '<input id="prepaid" class="inp" style="max-width:120px" type="number" min="0" value="' + esc(o.prepaidAmount || 0) + '">' +
        '<button class="btn btn--sm" data-act="prepaid">Зберегти</button></div></div>' +

      '<div class="box"><h3>Клієнт</h3><dl class="kv">' +
        "<dt>Отримувач</dt><dd>" + esc(o.lastName + " " + o.firstName) + "</dd>" +
        '<dt>Телефон</dt><dd><a href="tel:' + esc(o.phone) + '">' + esc(o.phone) + "</a></dd>" +
        (o.email ? '<dt>Email</dt><dd>' + esc(o.email) + "</dd>" : "") +
        (o.customer ? "<dt>Історія</dt><dd>" + esc(o.customer.totalOrders) + " замовл. · отримано на " + uah(o.customer.totalSpent) + "</dd>" : "") +
        (o.comment ? "<dt>Коментар</dt><dd>" + esc(o.comment) + "</dd>" : "") +
      "</dl></div>" +

      '<div class="box"><h3>Доставка</h3><dl class="kv">' +
        "<dt>Спосіб</dt><dd>" + (needAddress ? "уточнити в розмові" : esc(DELIVERY[o.deliveryType] || o.deliveryType)) + "</dd>" +
        "<dt>Місто</dt><dd>" + esc(o.cityName) + (o.cityRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "") + "</dd>" +
        "<dt>Куди</dt><dd>" + (place || "—") + (o.warehouseRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "") + "</dd>" +
        "<dt>Посилка</dt><dd>" + shipments + "</dd>" +
      "</dl>" +
      (ship ? "" : '<details style="margin-top:8px"' + (needAddress ? " open" : "") + '><summary class="sub">Виправити доставку / отримувача</summary>' + editForm(o) + "</details>") +
      "</div>" +

      '<div class="box"><h3>Нотатка менеджера</h3><textarea id="note" class="inp" placeholder="Домовленості з клієнтом, нагадування…">' +
        esc(o.managerNote || "") + '</textarea><div style="margin-top:6px"><button class="btn btn--sm" data-act="note">Зберегти нотатку</button></div></div>' +

      '<div class="box"><h3>Історія</h3><ul class="timeline">' + timeline + "</ul></div>";

    $("#drawer").hidden = false;
    $("#drawerBackdrop").hidden = false;
  }

  function editForm(o) {
    function opt(v, l) { return '<option value="' + v + '"' + (o.deliveryType === v ? " selected" : "") + ">" + l + "</option>"; }
    return '<form id="editForm" class="grid2" style="margin-top:8px">' +
      '<label class="field">Прізвище<input name="lastName" value="' + esc(o.lastName) + '"></label>' +
      '<label class="field">Ім\'я<input name="firstName" value="' + esc(o.firstName) + '"></label>' +
      '<label class="field">Телефон<input name="phone" value="' + esc(o.phone) + '"></label>' +
      '<label class="field">Спосіб<select name="deliveryType">' + opt("NP_BRANCH", "Відділення") + opt("NP_POSTOMAT", "Поштомат") + opt("NP_COURIER", "Кур'єр") + "</select></label>" +
      '<label class="field">Місто<input name="cityName" value="' + esc(o.cityName) + '"></label>' +
      '<label class="field">№ відділення / поштомату<input name="warehouseNumber" value="' + esc(o.warehouseNumber || "") + '"></label>' +
      '<label class="field full">Адреса для кур\'єра<input name="courierAddress" value="' + esc(o.courierAddress || "") + '"></label>' +
      '<div class="full"><button class="btn btn--primary btn--sm" type="submit">Зберегти зміни</button></div>' +
      "</form>";
  }

  function eventText(e) {
    var p = e.payload || {};
    switch (e.type) {
      case "status_changed": return esc((STATUS_ONE[p.from] || p.from) + " → " + (STATUS_ONE[p.to] || p.to));
      case "note": return "— " + esc(p.text);
      case "paid": return p.isPaid ? "позначено оплаченим" : "оплату знято";
      case "receipt": return "🧾 чек отримано — перевірити";
      case "receipt_checked": return "чек перевірено";
      case "ttn_created": return '<span class="mono">' + esc(p.ttn) + "</span>" + (p.codAmount ? " · наложка " + uah(p.codAmount) : "");
      case "ttn_failed": return "— " + esc(p.message);
      case "np_status": return esc(p.npText || SHIP_STATUS[p.status] || p.status);
      case "warning": return esc(WARN[p.kind] || p.kind);
      case "edited": return '<span class="sub">' + esc(Object.keys(p).join(", ")) + "</span>";
      default: return "";
    }
  }

  function patch(body, okMsg) {
    var o = state.current;
    return api("/orders/" + o.id, { method: "PATCH", body: body }).then(function (d) {
      renderDrawer(d.order);
      toast(okMsg);
      refreshLists();
    }).catch(function (e) { toast(e.message, true); });
  }

  $("#drawer").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]");
    if (!b || !state.current) return;
    var o = state.current;
    var act = b.dataset.act;
    if (act === "close") return closeDrawer();
    if (act === "confirm") return patch({ status: "CONFIRMED" }, "Підтверджено");
    if (act === "cancel") { if (confirm("Скасувати замовлення " + o.number + "?")) patch({ status: "CANCELLED" }, "Скасовано"); return; }
    if (act === "reopen") return patch({ status: "NEW" }, "Замовлення відновлено");
    if (act === "paid") return patch({ isPaid: !o.isPaid }, o.isPaid ? "Оплату знято" : "Позначено оплаченим");
    if (act === "receipt") return patch({ receiptChecked: true }, "Чек перевірено");
    if (act === "note") return patch({ managerNote: $("#note").value.trim() || null }, "Нотатку збережено");
    if (act === "prepaid") return patch({ prepaidAmount: Math.max(0, Math.round(Number($("#prepaid").value) || 0)) }, "Передоплату збережено");
    if (act === "ttn" || act === "refresh") {
      b.disabled = true;
      b.textContent = act === "ttn" ? "Створюю…" : "Оновлюю…";
      return api("/orders/" + o.id + (act === "ttn" ? "/ttn" : "/refresh-status"), { method: "POST" }).then(function (d) {
        renderDrawer(d.order);
        toast(act === "ttn" ? "ТТН " + d.ttn + " створено" : d.changed ? "Статус оновлено" : "Без змін");
        refreshLists();
      }).catch(function (ex) {
        toast(ex.message, true);
        openOrder(o.id);
      });
    }
  });

  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "editForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    var body = {};
    ["lastName", "firstName", "phone", "deliveryType", "cityName"].forEach(function (k) { body[k] = String(f.get(k) || "").trim(); });
    body.warehouseNumber = String(f.get("warehouseNumber") || "").trim() || null;
    body.courierAddress = String(f.get("courierAddress") || "").trim() || null;
    var o = state.current;
    // Змінили місто/відділення вручну — старі Ref із довідника більше не дійсні.
    if (body.cityName !== o.cityName) body.cityRef = null;
    if (body.cityName !== o.cityName || body.warehouseNumber !== o.warehouseNumber || body.deliveryType !== o.deliveryType) {
      body.warehouseRef = null;
      body.warehouseText = null;
    }
    patch(body, "Дані збережено");
  });

  // ── Customers (етап 10: база клієнтів, сегменти, імпорт архіву, аудиторія Meta) ──
  var cl = { page: 1, analytics: null };
  var SEG_ICON = { "подарунок": "🎁", "для себе": "☕", "чоловік-дарувальник": "🤵", "повторний": "🔁", "опт": "📦" };
  function clFilter() {
    var q = [];
    var add = function (k, v) { if (v) q.push(k + "=" + encodeURIComponent(v)); };
    add("q", $("#customerSearch").value.trim());
    add("segment", $("#clSegment").value);
    add("loss", $("#clLoss").value);
    add("city", $("#clCity").value.trim());
    add("color", $("#clColor").value.trim().toLowerCase());
    if ($("#clBuyers").checked) q.push("buyers=1");
    q.push("page=" + cl.page);
    return "?" + q.join("&");
  }
  function loadClientsAnalytics() {
    return api("/clients/analytics").then(function (a) {
      cl.analytics = a;
      var segSel = $("#clSegment"), lossSel = $("#clLoss"), sv = segSel.value, lv = lossSel.value;
      segSel.innerHTML = '<option value="">Усі сегменти</option>' + a.segments.map(function (x) { return '<option value="' + esc(x.key) + '">' + esc(x.key) + " (" + num(x.count) + ")</option>"; }).join("");
      lossSel.innerHTML = '<option value="">Будь-яка причина</option>' + a.loss.map(function (x) { return '<option value="' + esc(x.key) + '">' + esc(x.label) + " (" + num(x.count) + ")</option>"; }).join("");
      segSel.value = sv; lossSel.value = lv;
      var chips = function (arr, attr) {
        return arr.length ? arr.map(function (x) { return '<button class="pill" ' + attr + '="' + esc(x.key) + '">' + esc((SEG_ICON[x.key] ? SEG_ICON[x.key] + " " : "") + (x.label || x.key)) + " <b>" + num(x.count) + "</b></button>"; }).join("") : '<span class="sub">—</span>';
      };
      $("#clientsTop").innerHTML = '<section class="box"><h3>Клієнти</h3>' +
        '<p class="sub">Усього <b>' + num(a.total) + "</b> · покупців <b>" + num(a.buyers) + "</b> · з архіву Instagram <b>" + num(a.imported) + "</b>" +
        (a.optOut ? " · написали «стоп» <b>" + num(a.optOut) + "</b>" : "") + "</p>" +
        '<div class="sub">Сегменти</div><div class="pills">' + chips(a.segments, "data-cl-seg") + "</div>" +
        '<div class="sub">Міста</div><div class="pills">' + chips(a.cities, "data-cl-city") + "</div>" +
        '<div class="sub">Кольори</div><div class="pills">' + chips(a.colors, "data-cl-color") + "</div>" +
        '<div class="sub">Чому не купили</div><div class="pills">' + chips(a.loss, "data-cl-loss") + "</div>" +
        "</section>";
    }).catch(function () { $("#clientsTop").innerHTML = ""; });
  }
  function loadCustomers(keepPage) {
    if (!keepPage) cl.page = 1;
    if (!cl.analytics) loadClientsAnalytics();
    api("/clients" + clFilter()).then(function (d) {
      if (!d.items.length) {
        $("#customersList").innerHTML = '<div class="empty"><p>Клієнтів поки немає.</p></div>';
        $("#clPager").innerHTML = "";
        return;
      }
      $("#customersList").innerHTML =
        '<table class="table"><thead><tr><th>Клієнт</th><th>Телефон</th><th>Місто</th><th>Замовлень</th><th>Сегменти</th><th>Останній контакт</th></tr></thead><tbody>' +
        d.items.map(function (c) {
          var ig = c.igLogin ? "@" + c.igLogin : c.igName || c.loginHint || "";
          return '<tr class="row" data-customer="' + esc(c.id) + '"><td data-l="Клієнт">' + esc(c.fullName || c.igName || "—") + (ig ? '<div class="sub">' + esc(ig) + "</div>" : "") +
            (c.optOut ? ' <span class="tag">стоп</span>' : "") + '</td><td data-l="Телефон" class="num">' + esc(c.phone || "—") + (c.phones && c.phones.length ? '<div class="sub">+' + c.phones.length + "</div>" : "") +
            '</td><td data-l="Місто">' + esc(c.cityName || "—") + '</td><td data-l="Замовлень" class="num">' + esc(c.orders) + (c.archiveOrders ? '<div class="sub">архів ' + esc(c.archiveOrders) + "</div>" : "") +
            '</td><td data-l="Сегменти">' + (c.segments || []).map(function (sg) { return '<span class="tag">' + esc((SEG_ICON[sg] || "") + " " + sg) + "</span>"; }).join(" ") +
            (c.lossLabel ? ' <span class="tag tag--warn">' + esc(c.lossLabel) + "</span>" : "") +
            (c.favColors && c.favColors.length ? '<div class="sub">' + esc(c.favColors.join(", ")) + "</div>" : "") +
            '</td><td data-l="Останній контакт" class="num">' + esc(dt(c.lastContactAt || c.lastOrderAt || c.firstSeenAt)) + "</td></tr>";
        }).join("") + "</tbody></table>";
      var pages = Math.ceil(d.total / d.pageSize);
      $("#clPager").innerHTML = pages > 1
        ? '<button class="btn btn--sm" data-clpage="' + (d.page - 1) + '"' + (d.page <= 1 ? " disabled" : "") + '>←</button><span class="sub">' + d.page + " / " + pages + " · " + num(d.total) + "</span>" +
          '<button class="btn btn--sm" data-clpage="' + (d.page + 1) + '"' + (d.page >= pages ? " disabled" : "") + ">→</button>"
        : '<span class="sub">' + num(d.total) + "</span>";
    }).catch(function (e) { toast(e.message, true); });
  }
  var custTimer;
  ["#customerSearch", "#clCity", "#clColor"].forEach(function (sel) {
    $(sel).addEventListener("input", function () { clearTimeout(custTimer); custTimer = setTimeout(function () { loadCustomers(); }, 300); });
  });
  ["#clSegment", "#clLoss", "#clBuyers"].forEach(function (sel) { $(sel).addEventListener("change", function () { loadCustomers(); }); });
  $("#clPager").addEventListener("click", function (e) {
    var b = e.target.closest("[data-clpage]");
    if (!b || b.disabled) return;
    cl.page = Number(b.dataset.clpage);
    loadCustomers(true);
  });
  $("#clientsTop").addEventListener("click", function (e) {
    var b = e.target.closest("[data-cl-seg],[data-cl-city],[data-cl-color],[data-cl-loss]");
    if (!b) return;
    if (b.dataset.clSeg !== undefined) $("#clSegment").value = b.dataset.clSeg;
    if (b.dataset.clCity !== undefined) $("#clCity").value = b.dataset.clCity;
    if (b.dataset.clColor !== undefined) $("#clColor").value = b.dataset.clColor;
    if (b.dataset.clLoss !== undefined) $("#clLoss").value = b.dataset.clLoss;
    loadCustomers();
  });
  $("#clImport").addEventListener("click", function () { $("#clImportFile").click(); });
  $("#clImportFile").addEventListener("change", function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    var rd = new FileReader();
    rd.onload = function () {
      var rows;
      try { rows = JSON.parse(String(rd.result)); } catch (ex) { toast("Файл не є JSON", true); return; }
      var n = Array.isArray(rows) ? rows.length : rows && Array.isArray(rows.items) ? rows.items.length : 0;
      if (!confirm("Імпортувати клієнтів: " + n + "? Повторний імпорт того самого файлу нічого не подвоює (злиття за телефоном).")) return;
      toast("Імпортую…");
      api("/clients/import", { method: "POST", body: rows }).then(function (r) {
        alert("Імпорт завершено.\n\nНових: " + r.created + "\nДоповнено: " + r.updated + "\nБез змін: " + r.unchanged +
          "\nЗлито рядків з однаковим телефоном: " + r.mergedRows + "\nБез телефону й логіна (пропущено): " + r.skippedNoContact +
          "\nПомилкових рядків: " + r.invalid + "\n\nУсього імпортованих клієнтів у CRM: " + r.importedTotal);
        cl.analytics = null;
        loadCustomers();
      }).catch(function (ex) { toast(ex.message, true); });
    };
    rd.readAsText(file);
  });
  $("#clAudience").addEventListener("click", function () {
    var all = confirm("Вивантажити лише ПОКУПЦІВ? (OK — лише покупці, Скасувати — вибір далі)") ? false : null;
    if (all === null) {
      if (!confirm("Вивантажити ВСІХ клієнтів з телефоном (не лише покупців)?")) return;
      all = true;
    }
    if (!confirm("Увага: файл містить телефони, імена й міста клієнтів. Ви завантажите його в Meta (Ads Manager → Аудиторії → Індивідуальна аудиторія → Список клієнтів); Meta хешує дані. Клієнти, що написали «стоп», не потрапляють у файл. Дія записується в журнал. Продовжити?")) return;
    fetch("/api/crm/clients/audience", { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true, all: all }) })
      .then(function (r) {
        if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || "HTTP " + r.status); });
        var rows = r.headers.get("x-rows");
        return r.blob().then(function (b) {
          var a = document.createElement("a");
          a.href = URL.createObjectURL(b);
          a.download = "stansmay-audience-" + new Date().toISOString().slice(0, 10) + ".csv";
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          toast("Вивантажено: " + rows);
        });
      }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Dialogs (Instagram / Facebook / Telegram) ──────────────
  var CHANNEL = {
    INSTAGRAM: ["📸", "Instagram"], FACEBOOK: ["💙", "Facebook"], TELEGRAM: ["✈️", "Telegram"],
    THREADS: ["🧵", "Threads"], SITE: ["🌐", "Сайт"],
  };
  var CONV_STATUS = { OPEN: "Відкриті", WAITING: "Чекаємо клієнта", CLOSED: "Закриті" };
  var dlg = { status: "", q: "", currentId: null, current: null, list: [] };

  function chan(c) { var x = CHANNEL[c] || ["💬", c]; return '<span class="chan" title="' + esc(x[1]) + '">' + x[0] + "</span>"; }
  function who(c) { return c.title || (CHANNEL[c.channel] ? CHANNEL[c.channel][1] : "") + " · " + String(c.externalThreadId).slice(-6); }
  function author(m, c) {
    if (m.direction === "IN") return esc(c.title || "Клієнт");
    if (m.author === "ai") return "🤖 ІІ-асистент";
    if (m.author === "ai:auto") return "🤖 ШІ (авто)";
    if (m.authorName && /^manager:/.test(m.author || "")) return "👤 " + esc(m.authorName);
    if (/^manager:/.test(m.author || "") && m.author !== "manager:owner") return "👤 " + esc(m.author.slice(8));
    return "👤 Менеджер";
  }

  function renderDialogPills() {
    var pills = [["", "Усі"]].concat(Object.keys(CONV_STATUS).map(function (k) { return [k, CONV_STATUS[k]]; }));
    $("#dialogPills").innerHTML = pills.map(function (p) {
      return '<button class="pill' + (dlg.status === p[0] ? " is-active" : "") + '" data-status="' + p[0] + '">' + esc(p[1]) + "</button>";
    }).join("");
  }
  $("#dialogPills").addEventListener("click", function (e) {
    var b = e.target.closest(".pill");
    if (!b) return;
    dlg.status = b.dataset.status;
    renderDialogPills();
    loadDialogs();
  });
  var dlgSearchTimer;
  $("#dialogSearch").addEventListener("input", function (e) {
    clearTimeout(dlgSearchTimer);
    dlgSearchTimer = setTimeout(function () { dlg.q = e.target.value.trim(); loadDialogs(); }, 300);
  });

  function setUnread(n) {
    var el = $("#dialogsUnread");
    el.textContent = n > 99 ? "99+" : String(n);
    el.hidden = !n;
  }

  function loadDialogs() {
    renderDialogPills();
    var qs = new URLSearchParams({ pageSize: "100" });
    if (dlg.status) qs.set("status", dlg.status);
    if (dlg.q) qs.set("q", dlg.q);
    return api("/conversations?" + qs).then(function (d) {
      dlg.list = d.items;
      setUnread(d.unreadTotal || 0);
      var n = $("#aiNotice");
      n.hidden = !!d.aiConfigured;
      n.textContent = d.aiConfigured ? "" : d.aiKey
        ? "ІІ-асистент вимкнений у Налаштуваннях — на всі повідомлення відповідає менеджер."
        : "ІІ-асистент не підключений (CRM → Налаштування → ІІ) — на всі повідомлення відповідає менеджер.";
      renderDialogList();
    }).catch(function (e) { toast(e.message, true); });
  }

  function renderDialogList() {
    if (!dlg.list.length) {
      $("#dialogList").innerHTML = '<div class="empty"><p>Діалогів поки немає. Тут з’являться переписки з Instagram, Facebook і Telegram.</p></div>';
      return;
    }
    $("#dialogList").innerHTML = dlg.list.map(function (c) {
      var last = c.lastMessage;
      var lastText = last ? (last.direction === "OUT" ? (last.author === "ai" ? "🤖 " : last.author === "ai:auto" ? "🤖 ШІ (авто): " : "Ви: ") : "") + last.text : "";
      return '<button class="dlg' + (String(c.id) === String(dlg.currentId) ? " is-active" : "") + (c.unreadCount ? " is-unread" : "") +
        '" data-id="' + esc(c.id) + '">' +
        '<div class="dlg__top">' + chan(c.channel) + '<b class="dlg__name">' + esc(who(c)) + "</b>" +
        '<span class="sub">' + esc(dt(c.lastMessageAt)) + "</span></div>" +
        '<div class="dlg__last">' + esc(lastText.slice(0, 140)) + "</div>" +
        '<div class="dlg__tags">' +
        (c.unreadCount ? '<span class="count">' + c.unreadCount + "</span>" : "") +
        (c.handoffs || c.handoffReason ? '<span class="tag tag--bad" title="' + esc(c.handoffReason || "") + '">потрібен менеджер</span>' : "") +
        (c.receiptAt ? '<span class="tag tag--warn">🧾 чек отримано — перевірити</span>' : "") +
        (c.optOut ? '<span class="tag" title="Клієнт написав «стоп» — без нагадувань">стоп</span>' : "") +
        (c.aiEnabled ? '<span class="tag tag--ok">ІІ</span>' : '<span class="tag">менеджер</span>') +
        (c.status === "CLOSED" ? '<span class="tag">закритий</span>' : "") +
        (c.ordersCount ? '<span class="tag tag--warn">замовлень: ' + c.ordersCount + "</span>" : "") +
        "</div></button>";
    }).join("");
  }
  $("#dialogList").addEventListener("click", function (e) {
    var b = e.target.closest(".dlg");
    if (b) openDialog(b.dataset.id);
  });

  function openDialog(id) {
    dlg.currentId = id;
    if (location.hash !== "#dialog-" + id) history.replaceState(null, "", "#dialog-" + id);
    $("#dialogs").classList.add("has-view");
    return api("/conversations/" + id).then(function (d) {
      dlg.current = d.conversation;
      renderDialog(d.conversation, d.aiConfigured);
      var item = dlg.list.find(function (x) { return String(x.id) === String(id); });
      if (item && item.unreadCount) { item.unreadCount = 0; renderDialogList(); loadDialogs(); }
      else renderDialogList();
    }).catch(function (e) { toast(e.message, true); });
  }

  function renderMessages(c) {
    if (!c.messages.length) return '<p class="muted">Повідомлень немає.</p>';
    return c.messages.map(function (m) {
      var cls = m.direction === "IN" ? "msg msg--in" : m.author === "ai" || m.author === "ai:auto" ? "msg msg--ai" : "msg msg--out";
      var undelivered = m.direction === "OUT" && m.meta && m.meta.live === false;
      return '<div class="' + cls + '"><div class="msg__meta">' + author(m, c) + " · " + esc(dt(m.createdAt)) +
        (undelivered ? ' · <span title="Канал не налаштований — повідомлення збережене лише в CRM">не відправлено</span>' : "") +
        '</div><div class="msg__text">' + esc(m.text) + "</div></div>";
    }).join("");
  }

  function renderDialog(c, aiConfigured) {
    var orders = (c.orders || []).map(function (o) {
      return '<a href="#order-' + esc(o.id) + '" class="ordlink" data-order="' + esc(o.id) + '">' + esc(o.number) + "</a> " + badge(o.status) + ' <span class="sub">' + uah(o.total) + "</span>";
    }).join("<br>");
    var isThreads = c.channel === "THREADS";
    var warn = "";
    if (!c.windowOpen) warn = '<p class="notice">Минуло понад 24 години від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише.</p>';
    else if (!c.live) warn = '<p class="notice">Відправка в ' + esc(CHANNEL[c.channel] ? CHANNEL[c.channel][1] : c.channel) + " не налаштована на сервері — відповідь збережеться лише в CRM.</p>";

    $("#dialogView").innerHTML =
      '<div class="dv__head">' +
      '<button class="btn btn--ghost btn--sm dv__back" data-act="back">← Діалоги</button>' +
      '<h2 class="dv__title">' + chan(c.channel) + " " + esc(who(c)) + "</h2>" +
      (isThreads ? '<span class="tag" title="У Threads відповідь публічна. Під нашими постами ШІ може відповісти сам («Авто-відповіді», з лімітами); скарги, повернення й негатив — лише менеджер">ШІ пропонує · авто — за правилами</span>' :
      '<label class="switch" title="' + (aiConfigured ? "ІІ-асистент відповідає сам" : "ІІ не налаштований на сервері") + '">' +
      '<input type="checkbox" data-act="ai"' + (c.aiEnabled ? " checked" : "") + "> ІІ відповідає</label>") +
      '<button class="btn btn--sm" data-act="order" data-write>🧾 Оформити замовлення</button>' +
      (c.status === "CLOSED"
        ? '<button class="btn btn--sm" data-act="reopen" data-write>Відкрити</button>'
        : '<button class="btn btn--sm" data-act="close" data-write>Закрити</button>') +
      "</div>" +
      (orders ? '<div class="dv__orders"><span class="sub">Замовлення:</span> ' + orders + "</div>" : "") +
      flagsBox(c) +
      '<div class="dv__msgs" id="dvMsgs">' + renderMessages(c) + "</div>" +
      (isThreads ? '<div id="dvDrafts"></div>' : '<div id="dvHandoff"></div>') +
      warn +
      '<form class="dv__compose" id="dvCompose">' +
      '<textarea id="dvText" class="inp" rows="2" maxlength="4000" placeholder="Відповідь клієнту… (Ctrl+Enter — надіслати)"' + (c.windowOpen ? "" : " disabled") + "></textarea>" +
      '<button class="btn btn--primary" type="submit"' + (c.windowOpen ? "" : " disabled") + ">Надіслати</button>" +
      "</form>" +
      (isThreads ? '<p class="sub">Відповідь у Threads — публічна, під коментарем клієнта. Ціни — лише з каталогу; посилання — лише на сайт або @StanSmayBot. Скарги, повернення й проблеми із замовленням ШІ сам не відповідає.</p>'
        : '<p class="sub">Коли Ви відповідаєте, ІІ в цьому діалозі вимикається — увімкніть перемикач «ІІ відповідає», щоб повернути автовідповіді.</p>');
    var box = $("#dvMsgs");
    box.scrollTop = box.scrollHeight;
    if (isThreads) loadDrafts(c.id);
    else if (c.handoffReason) loadHandoff(c.id);
  }
  // Етап 10: «потрібен менеджер» (причина + чернетка ІІ) і «чек отримано — перевірити».
  function flagsBox(c) {
    var out = "";
    if (c.handoffReason) out += '<div class="box box--warn"><span class="tag tag--bad">потрібен менеджер</span> <b>' + esc(c.handoffReason) + "</b>" +
      (c.handoffAt ? ' <span class="sub">' + esc(dt(c.handoffAt)) + "</span>" : "") +
      ' <button class="btn btn--sm" data-flag="handoff" data-write>✓ Вирішено</button></div>';
    if (c.receiptAt) out += '<div class="box box--warn">🧾 <b>Чек отримано — перевірити</b> <span class="sub">' + esc(dt(c.receiptAt)) +
      " · оплату автоматично не підтверджуємо: перевірте надходження й позначте в замовленні</span>" +
      ' <button class="btn btn--sm" data-flag="receipt" data-write>✓ Чек перевірено</button></div>';
    if (c.funnelStage) out += '<p class="sub">Воронка: ' + esc({ asked: "питав", form: "запитали дані", total: "назвали суму", requisites: "надіслали реквізити", ordered: "замовлення" }[c.funnelStage] || c.funnelStage) +
      (c.followUpAt ? " · нагадування надіслано " + esc(dt(c.followUpAt)) : "") + (c.optOut ? " · клієнт написав «стоп»" : "") + "</p>";
    return out;
  }
  function loadHandoff(id) {
    return api("/conversations/" + id + "/handoff").then(function (d) {
      var el = $("#dvHandoff");
      if (!el || !dlg.current || String(dlg.current.id) !== String(id)) return;
      el.innerHTML = (d.drafts || []).map(function (x) {
        return '<div class="th-draft th-draft--handoff" data-hdraft="' + esc(x.id) + '"><span class="sub">💡 Чернетка ІІ для менеджера — сама не надсилається</span>' +
          '<textarea class="inp" rows="3" maxlength="4000" readonly>' + esc(x.text) + "</textarea>" +
          '<div class="row-inline" data-write><button class="btn btn--sm" data-hdraft-use>Вставити у відповідь</button></div></div>';
      }).join("");
    }).catch(function () {});
  }
  function loadDrafts(id) {
    return api("/conversations/" + id + "/drafts").then(function (d) {
      var el = $("#dvDrafts");
      if (!el || !dlg.current || String(dlg.current.id) !== String(id)) return;
      var pending = d.items.filter(function (x) { return x.status === "PENDING" || x.status === "FAILED"; });
      el.innerHTML = pending.map(function (x) {
        var head = x.handoff
          ? '<span class="tag tag--bad">потрібен менеджер</span> <span class="sub">' + esc(x.handoff) + " — ШІ сам не надсилає</span>"
          : x.auto
            ? '<span class="tag tag--ok">ШІ (авто)</span> <span class="sub">надішлеться автоматично за хвилину-дві (ліміти: 100/добу, ≥ 60 с). Можна змінити або відхилити.</span>'
            : '<span class="sub">💡 Чернетка ІІ — надішлеться лише після вашого підтвердження</span>';
        return '<div class="th-draft' + (x.handoff ? " th-draft--handoff" : "") + '" data-draft="' + esc(x.id) + '">' + head +
          (x.error ? ' <span class="cp__err">' + esc(x.error) + "</span>" : "") +
          '<textarea class="inp" rows="2" maxlength="500" data-draft-text>' + esc(x.text) + "</textarea>" +
          '<div class="row-inline" data-write><button class="btn btn--sm btn--primary" data-draft-act="approve">Надіслати</button>' +
          '<button class="btn btn--sm btn--ghost" data-draft-act="reject">Відхилити</button></div></div>';
      }).join("") +
        '<div class="row-inline" data-write><button class="btn btn--sm" data-draft-act="new">💡 Запропонувати відповідь</button></div>';
    }).catch(function () {});
  }

  $("#dialogView").addEventListener("click", function (e) {
    var a = e.target.closest("[data-order]");
    if (a) { e.preventDefault(); openOrder(a.dataset.order); return; }
    var hu = e.target.closest("[data-hdraft-use]");
    if (hu) { $("#dvText").value = hu.closest("[data-hdraft]").querySelector("textarea").value; $("#dvText").focus(); return; }
    var fl = e.target.closest("[data-flag]");
    if (fl && dlg.current) {
      var fid = dlg.current.id, body = {};
      body[fl.dataset.flag] = true;
      fl.disabled = true;
      api("/conversations/" + fid + "/resolve", { method: "POST", body: body })
        .then(function () { toast(fl.dataset.flag === "receipt" ? "Позначку чека знято — не забудьте позначити оплату в замовленні" : "Позначку знято"); return openDialog(fid).then(loadDialogs); })
        .catch(function (ex) { fl.disabled = false; toast(ex.message, true); });
      return;
    }
    var da = e.target.closest("[data-draft-act]");
    if (da && dlg.current) {
      var cid = dlg.current.id, box = da.closest("[data-draft]"), act = da.dataset.draftAct;
      da.disabled = true;
      var req = act === "new" ? api("/conversations/" + cid + "/drafts", { method: "POST" })
        : act === "approve" ? api("/conversations/" + cid + "/drafts/" + box.dataset.draft + "/approve", { method: "POST", body: { text: box.querySelector("[data-draft-text]").value.trim() } })
        : api("/conversations/" + cid + "/drafts/" + box.dataset.draft + "/reject", { method: "POST" });
      req.then(function () {
        toast(act === "approve" ? "Надіслано в Threads" : act === "reject" ? "Відхилено" : "Чернетка готова");
        return act === "approve" ? openDialog(cid).then(loadDialogs) : loadDrafts(cid);
      }).catch(function (ex) { da.disabled = false; toast(ex.message, true); });
      return;
    }
    var b = e.target.closest("[data-act]");
    if (!b || !dlg.current) return;
    var id = dlg.current.id;
    if (b.dataset.act === "back") {
      $("#dialogs").classList.remove("has-view");
      dlg.currentId = null;
      history.replaceState(null, "", location.pathname);
      renderDialogList();
    } else if (b.dataset.act === "order") {
      openNewOrder({ conversation: dlg.current });
    } else if (b.dataset.act === "close" || b.dataset.act === "reopen") {
      patchDialog(id, { status: b.dataset.act === "close" ? "CLOSED" : "OPEN" }, b.dataset.act === "close" ? "Діалог закрито" : "Діалог відкрито");
    }
  });
  $("#dialogView").addEventListener("change", function (e) {
    if (e.target.dataset.act !== "ai" || !dlg.current) return;
    var on = e.target.checked;
    patchDialog(dlg.current.id, { aiEnabled: on }, on ? "ІІ знову відповідає в цьому діалозі" : "ІІ вимкнено — відповідаєте Ви");
  });
  function patchDialog(id, body, msg) {
    api("/conversations/" + id, { method: "PATCH", body: body }).then(function () {
      toast(msg);
      return openDialog(id).then(loadDialogs);
    }).catch(function (e) { toast(e.message, true); });
  }
  $("#dialogView").addEventListener("submit", function (e) {
    if (e.target.id !== "dvCompose" || !dlg.current) return;
    e.preventDefault();
    var t = $("#dvText");
    var text = t.value.trim();
    if (!text) return;
    var btn = e.target.querySelector("button");
    btn.disabled = true;
    api("/conversations/" + dlg.current.id + "/messages", { method: "POST", body: { text: text } }).then(function () {
      t.value = "";
      return openDialog(dlg.current.id).then(loadDialogs);
    }).catch(function (ex) { toast(ex.message, true); }).then(function () { btn.disabled = false; });
  });
  $("#dialogView").addEventListener("keydown", function (e) {
    if (e.target.id === "dvText" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $("#dvCompose").requestSubmit();
    }
  });

  /** Тихе оновлення відкритого діалогу: не чіпаємо те, що менеджер набирає. */
  function pollDialogs() {
    if ($("#tab-dialogs").hidden) {
      return api("/conversations?pageSize=1").then(function (d) { setUnread(d.unreadTotal || 0); }).catch(function () {});
    }
    loadDialogs();
    if (!dlg.currentId) return;
    api("/conversations/" + dlg.currentId).then(function (d) {
      var prev = dlg.current;
      dlg.current = d.conversation;
      if (!prev || prev.messages.length !== d.conversation.messages.length) {
        var box = $("#dvMsgs");
        if (box) { box.innerHTML = renderMessages(d.conversation); box.scrollTop = box.scrollHeight; }
      }
    }).catch(function () {});
  }
  setInterval(function () { if (token() && !$("#app").hidden) pollDialogs(); }, 15000);

  // ── Drawer helpers (non-order drawers) ─────────────────────
  function openPanel(html) {
    state.current = null;
    $("#drawer").innerHTML = html;
    $("#drawer").hidden = false;
    $("#drawerBackdrop").hidden = false;
    $("#drawer").scrollTop = 0;
  }
  function head(title, extra) {
    return '<div class="drawer__head"><h2>' + esc(title) + "</h2>" + (extra || "") +
      '<button class="btn btn--ghost" data-close title="Закрити">✕</button></div>';
  }
  $("#drawer").addEventListener("click", function (e) {
    if (e.target.closest("[data-close]")) closeDrawer();
  });
  function onOff(v) { return v ? '<span class="tag tag--ok">так</span>' : '<span class="tag">ні</span>'; }

  // ── Огляд ──────────────────────────────────────────────────
  var SOURCE_ICON = { SITE: "🌐", TELEGRAM: "✈️", INSTAGRAM: "📸", FACEBOOK: "💙", THREADS: "🧵", TIKTOK: "🎵", MANUAL: "✍️" };
  function loadOverview() {
    return api("/dashboard").then(renderOverview).catch(function (e) { toast(e.message, true); });
  }
  function kpi(value, label, sub) {
    return '<div class="stat"><b>' + esc(value) + "</b><span>" + esc(label) + "</span>" + (sub ? '<div class="sub">' + esc(sub) + "</div>" : "") + "</div>";
  }
  function attn(n, label, go, tone) {
    return '<button class="attn' + (n ? " attn--" + tone : "") + '" data-go="' + esc(go) + '"><b>' + n + "</b><span>" + esc(label) + "</span></button>";
  }
  function renderOverview(d) {
    var a = d.attention;
    var max = Math.max.apply(null, d.series14d.map(function (x) { return x.sum; }).concat([1]));
    var bars = d.series14d.map(function (x) {
      var h = Math.round((x.sum / max) * 100);
      var day = x.day.slice(8, 10) + "." + x.day.slice(5, 7);
      return '<div class="bar" title="' + esc(day + ": " + x.orders + " замовл., " + uah(x.sum)) + '">' +
        '<span class="bar__n">' + (x.orders || "") + '</span><i style="height:' + Math.max(h, x.orders ? 4 : 1) + '%"></i><em>' + esc(day.slice(0, 2)) + "</em></div>";
    }).join("");
    var srcTotal = d.bySource30d.reduce(function (s, x) { return s + x.orders; }, 0) || 1;
    var sources = d.bySource30d.map(function (x) {
      return '<div class="hbar"><span>' + (SOURCE_ICON[x.source] || "") + " " + esc(SOURCE[x.source] || x.source) + "</span>" +
        '<i><u style="width:' + Math.round((x.orders / srcTotal) * 100) + '%"></u></i><b>' + x.orders + '</b><span class="sub num">' + uah(x.sum) + "</span></div>";
    }).join("") || '<p class="sub">Замовлень за 30 днів ще немає.</p>';
    var top = d.topProducts30d.map(function (x, i) {
      return "<tr><td>" + (i + 1) + "</td><td>" + esc(x.name) + '</td><td class="num">' + x.qty + ' шт</td><td class="num">' + uah(x.sum) + "</td></tr>";
    }).join("");
    var recent = d.recentOrders.map(function (o) {
      return '<button class="li" data-order="' + esc(o.id) + '"><b>' + esc(o.number) + "</b> " + badge(o.status) +
        '<span class="li__main">' + esc(o.lastName + " " + o.firstName) + '</span><span class="num">' + uah(o.total) + '</span><span class="sub">' + esc(dt(o.createdAt)) + "</span></button>";
    }).join("") || '<p class="sub">Поки порожньо.</p>';
    var dialogs = d.recentDialogs.map(function (c) {
      return '<button class="li" data-dialog="' + esc(c.id) + '">' + chan(c.channel) + '<span class="li__main">' + esc(who(c)) +
        '</span><span class="count">' + c.unreadCount + '</span><span class="sub">' + esc(dt(c.lastMessageAt)) + "</span></button>";
    }).join("") || '<p class="sub">Усі повідомлення прочитані 👌</p>';
    var o = d.outcomes30d;

    $("#tab-overview").innerHTML =
      '<h2 class="h">Потрібна дія</h2>' +
      '<div class="attns">' +
        attn(a.newOrders, "нових замовлень — підтвердити", "orders:NEW", "blue") +
        attn(a.confirmedNoTtn, "підтверджені без ТТН — відправити", "orders:CONFIRMED", "violet") +
        attn(a.atBranch, "посилок чекають у відділенні — нагадати клієнту", "orders:SHIPPED", "amber") +
        attn(a.unreadDialogs, "діалогів з непрочитаними", "dialogs", "red") +
        (a.callbacks ? attn(a.callbacks, "заявок «Передзвонити» — уточнити доставку", "orders:NEW:callback", "amber") : "") +
      "</div>" +
      marketingRow(d.marketing) +
      siteRow(d.site) +
      '<h2 class="h">Продажі</h2>' +
      '<div class="stats">' +
        kpi(uah(d.today.sum), "сьогодні", d.today.orders + " замовл.") +
        kpi(uah(d.week.sum), "за 7 днів", d.week.orders + " замовл.") +
        kpi(uah(d.month.sum), "за 30 днів", d.month.orders + " замовл.") +
        kpi(uah(d.avgCheck30d), "середній чек (30 дн.)") +
        kpi(o.buyoutRate == null ? "—" : o.buyoutRate + "%", "викуп (30 дн.)", o.delivered + " отримано · " + (o.refused + o.returned) + " відмов/повернень") +
      "</div>" +
      '<div class="grid-2">' +
        '<section class="box"><h3>Замовлення за 14 днів</h3><div class="bars">' + bars + "</div>" +
          '<p class="sub">Висота — сума замовлень за день (без скасованих), число — кількість.</p></section>' +
        '<section class="box"><h3>Звідки замовлення (30 дн.)</h3>' + sources +
          '<button class="btn btn--sm" data-go="marketing:sources" style="margin-top:8px">Джерела й кампанії →</button></section>' +
        '<section class="box"><h3>Останні замовлення</h3><div class="lis">' + recent + "</div></section>" +
        '<section class="box"><h3>Непрочитані діалоги</h3><div class="lis">' + dialogs + "</div></section>" +
        '<section class="box"><h3>Топ товарів (30 дн.)</h3>' + (top ? '<table class="table items"><tbody>' + top + "</tbody></table>" : '<p class="sub">Ще немає продажів.</p>') + "</section>" +
        '<section class="box"><h3>Товари</h3><p>' + d.products.active + " у продажу · " + d.products.outOfStock + " немає в наявності · " + d.products.hidden + ' приховано</p>' +
          '<button class="btn btn--sm" data-go="products">Керувати товарами →</button></section>' +
      "</div>";
  }
  function siteRow(x) {
    if (!x || !x.funnel) return "";
    return '<h2 class="h">' + esc(t("site.h")) + '</h2><section class="box"><p>' + esc(t("ig.site.online")) + " <b>" + esc(x.online || 0) + "</b> · " +
      esc(t("ig.site.ordersToday")) + " <b>" + esc(x.ordersToday) + "</b>" + (x.lastOrderAt ? " · " + esc(t("ig.site.lastOrder")) + " " + esc(dt(x.lastOrderAt)) : "") + "</p>" +
      funnelHtml(x.funnel) + '<p class="sub">' + esc(t("site.funnelHint")) + "</p></section>";
  }
  function marketingRow(m) {
    if (!m) return "";
    var a = m.adsToday, c = m.content || { scheduled: 0, awaiting: 0, publishedToday: 0, failed: 0 };
    return '<h2 class="h">Маркетинг</h2><div class="attns mk-row">' +
      (isOwner() ? '<button class="attn" data-go="marketing:ads"><b>' + (a ? money(a.spend, a.currency) : "—") + "</b><span>реклама сьогодні" + (m.adsDemo ? " (демо)" : "") + "</span></button>" : "") +
      attn(c.awaiting, "чекають підтвердження публікації", "marketing:autopilot", "blue") +
      '<button class="attn" data-go="marketing:autopilot"><b>' + c.scheduled + "</b><span>заплановано публікацій</span></button>" +
      attn(c.failed, "публікацій з помилкою", "marketing:autopilot", "red") +
      "</div>";
  }
  $("#tab-overview").addEventListener("click", function (e) {
    var g = e.target.closest("[data-go]");
    if (g) {
      var parts = g.dataset.go.split(":");
      if (parts[0] === "orders") {
        state.status = parts[1] || "";
        state.callback = parts[2] === "callback";
        state.page = 1;
        var cb = $("#callbackFilter");
        if (cb) { cb.classList.toggle("is-active", state.callback); cb.setAttribute("aria-pressed", String(state.callback)); }
      }
      if (parts[0] === "marketing" && parts[1]) mk.sub = parts[1];
      showTab(parts[0]);
      return;
    }
    var o = e.target.closest("[data-order]");
    if (o) { openOrder(o.dataset.order); return; }
    var dl = e.target.closest("[data-dialog]");
    if (dl) { showTab("dialogs"); openDialog(dl.dataset.dialog); }
  });

  // ── CSV ────────────────────────────────────────────────────
  $("#exportCsv").addEventListener("click", function () {
    var qs = new URLSearchParams({ page: "1", pageSize: "200" });
    if (state.status) qs.set("status", state.status);
    if (state.q) qs.set("q", state.q);
    if (state.source) qs.set("source", state.source);
    if (state.callback) qs.set("callback", "1");
    api("/orders?" + qs).then(function (d) {
      var rows = [["Номер", "Дата", "Джерело", "Кампанія", "Передзвонити", "Статус", "Прізвище", "Ім'я", "Телефон", "Місто", "Доставка", "Відділення/адреса", "Товари", "Сума", "Оплата", "Оплачено", "ТТН"]];
      d.items.forEach(function (o) {
        var ship = o.shipments && o.shipments[0];
        rows.push([o.number, new Date(o.createdAt).toLocaleString("uk-UA"), SOURCE[o.source] || o.source, (o.utm && o.utm.campaign) || "", o.callback ? "так" : "", STATUS_ONE[o.status] || o.status,
          o.lastName, o.firstName, o.phone, o.cityName, DELIVERY[o.deliveryType] || o.deliveryType,
          o.deliveryType === "NP_COURIER" ? o.courierAddress || "" : o.warehouseText || o.warehouseNumber || "",
          o.items.map(function (it) { return it.name + " ×" + it.qty; }).join("; "), o.total, PAYMENT[o.paymentType] || o.paymentType,
          o.isPaid ? "так" : "ні", ship ? ship.ttn : ""]);
      });
      var csv = "﻿" + rows.map(function (r) {
        return r.map(function (v) { v = String(v == null ? "" : v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(";");
      }).join("\r\n");
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.download = "zamovlennya-" + new Date().toISOString().slice(0, 10) + ".csv";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      toast("Завантажено " + d.items.length + " замовл." + (d.total > d.items.length ? " (перші 200 з " + d.total + ")" : ""));
    }).catch(function (e) { toast(e.message, true); });
  });

  // ── Клієнт ─────────────────────────────────────────────────
  $("#customersList").addEventListener("click", function (e) {
    var tr = e.target.closest("[data-customer]");
    if (tr) openCustomer(tr.dataset.customer);
  });
  function openCustomer(id) {
    api("/customers/" + id).then(function (d) {
      var c = d.customer;
      var orders = c.orders.map(function (o) {
        return '<button class="li" data-order="' + esc(o.id) + '"><b>' + esc(o.number) + "</b> " + badge(o.status) +
          '<span class="li__main sub">' + esc(SOURCE[o.source] || o.source) + '</span><span class="num">' + uah(o.total) + '</span><span class="sub">' + esc(dt(o.createdAt)) + "</span></button>";
      }).join("") || '<p class="sub">Замовлень немає.</p>';
      var convs = c.conversations.map(function (x) {
        return '<button class="li" data-dialog="' + esc(x.id) + '">' + chan(x.channel) + '<span class="li__main">' + esc(x.title || "діалог") + '</span><span class="sub">' + esc(dt(x.lastMessageAt)) + "</span></button>";
      }).join("");
      openPanel(head(c.fullName || c.phone || "Клієнт") +
        '<div class="box"><dl class="kv">' +
          '<dt>Телефон</dt><dd>' + (c.phone ? '<a href="tel:' + esc(c.phone) + '">' + esc(c.phone) + "</a>" : "—") + "</dd>" +
          (c.email ? "<dt>Email</dt><dd>" + esc(c.email) + "</dd>" : "") +
          (c.phones && c.phones.length ? "<dt>Інші телефони</dt><dd>" + c.phones.map(function (p) { return '<a href="tel:' + esc(p) + '">' + esc(p) + "</a>"; }).join(", ") + "</dd>" : "") +
          (c.igName || c.igLogin || c.loginHint ? "<dt>Instagram</dt><dd>" + esc(c.igName || "") + (c.igLogin ? ' <a href="https://instagram.com/' + esc(c.igLogin) + '" target="_blank" rel="noopener">@' + esc(c.igLogin) + "</a>" : "") + (c.loginHint ? ' <span class="sub">(' + esc(c.loginHint) + ")</span>" : "") + "</dd>" : "") +
          "<dt>Місто</dt><dd>" + esc(c.cityName || "—") + (c.npBranch ? '<div class="sub">' + esc(c.npBranch) + "</div>" : "") + "</dd>" +
          "<dt>Замовлень</dt><dd>" + esc(c.totalOrders) + (c.archiveOrders ? " + " + esc(c.archiveOrders) + " з архіву" : "") + "</dd>" +
          "<dt>Отримано на</dt><dd>" + uah(c.totalSpent) + "</dd>" +
          "<dt>Перший контакт</dt><dd>" + esc(dt(c.firstContactAt || c.firstSeenAt)) + "</dd>" +
          (c.lastContactAt ? "<dt>Останній контакт</dt><dd>" + esc(dt(c.lastContactAt)) + "</dd>" : "") +
          (c.source ? "<dt>Джерело</dt><dd>" + esc(c.source) + "</dd>" : "") +
          "<dt>Сегменти</dt><dd>" + ((c.segments || []).map(function (sg) { return '<span class="tag">' + esc(sg) + "</span>"; }).join(" ") || "—") + (c.lossReason ? ' <span class="tag tag--warn">не купив: ' + esc(c.lossReason) + "</span>" : "") + "</dd>" +
          (c.favColors && c.favColors.length ? "<dt>Кольори</dt><dd>" + esc(c.favColors.join(", ")) + "</dd>" : "") +
        "</dl>" +
        '<form id="clForm" data-id="' + esc(c.id) + '" data-write><label class="field">Теги (через кому)<input class="inp" name="tags" value="' + esc((c.tags || []).join(", ")) + '" placeholder="подарунок, опт, рожевий"></label>' +
          '<label class="switch"><input type="checkbox" name="optOut"' + (c.optOut ? " checked" : "") + "> Не писати клієнту (без нагадувань, без аудиторії Meta)</label>" +
          '<button class="btn btn--sm" type="submit">Зберегти</button></form></div>' +
        '<div class="box"><h3>Замовлення</h3><div class="lis">' + orders + "</div></div>" +
        (convs ? '<div class="box"><h3>Діалоги</h3><div class="lis">' + convs + "</div></div>" : ""));
    }).catch(function (e) { toast(e.message, true); });
  }
  $("#drawer").addEventListener("click", function (e) {
    if (state.current) return; // картка замовлення має свій обробник
    var o = e.target.closest(".li[data-order]");
    if (o) { openOrder(o.dataset.order); return; }
    var d = e.target.closest(".li[data-dialog]");
    if (d) { closeDrawer(); showTab("dialogs"); openDialog(d.dataset.dialog); }
  });

  // ── Товари ─────────────────────────────────────────────────
  var prod = { filter: "all", q: "", list: [], imageBase: "" };
  var PROD_FILTER = { all: "Усі", active: "У продажу", out: "Немає в наявності", hidden: "Приховані" };
  function loadProducts() {
    renderProdSub();
    if (wh.view === "stock") return loadStock();
    if (wh.view === "inventory") return loadInventory();
    if (wh.view === "waitlist") return loadWaitlist();
    $("#productPills").innerHTML = Object.keys(PROD_FILTER).map(function (k) {
      return '<button class="pill' + (prod.filter === k ? " is-active" : "") + '" data-filter="' + k + '">' + esc(PROD_FILTER[k]) + "</button>";
    }).join("");
    var qs = new URLSearchParams({ filter: prod.filter });
    if (prod.q) qs.set("q", prod.q);
    return api("/products?" + qs).then(function (d) {
      prod.list = d.items;
      prod.imageBase = d.imageBase || "";
      $("#productsNote").textContent = d.catalogSource === "db"
        ? "Ціни й наявність звідси використовує ІІ-асистент і ручні замовлення. Зміни діють одразу."
        : "Товари ще не завантажені в базу — натисніть «⟳ Нові з сайту».";
      renderProducts();
    }).catch(function (e) { toast(e.message, true); });
  }
  function img(p) {
    if (!p.imageUrl) return '<span class="thumb thumb--empty"></span>';
    var src = /^https?:/.test(p.imageUrl) ? p.imageUrl : prod.imageBase + p.imageUrl.replace(/^\//, "");
    return '<img class="thumb" loading="lazy" alt="" src="' + esc(src) + '">';
  }
  function renderProducts() {
    if (!prod.list.length) {
      $("#productsList").innerHTML = '<div class="empty"><div class="empty__icon">📦</div><p>Товарів не знайдено.</p></div>';
      return;
    }
    var ro = !canWrite() ? " disabled" : "";
    var own = isOwner() ? "" : " disabled"; // етап 9: ціни й видимість — лише власник
    $("#productsList").innerHTML =
      '<table class="table"><thead><tr><th></th><th>Товар</th><th>Ціна, ₴</th><th>Стара ціна</th><th>Залишок</th><th>В наявності</th><th>Показувати</th></tr></thead><tbody>' +
      prod.list.map(function (p) {
        return '<tr class="row' + (p.isActive ? "" : " is-off") + '" data-product="' + esc(p.id) + '">' +
          "<td>" + img(p) + "</td>" +
          '<td data-l="Товар"><b>' + esc(p.name) + '</b><div class="sub">' + esc(p.sku) + (p.category ? " · " + esc(p.category) : "") + "</div></td>" +
          '<td data-l="Ціна"><input class="inp inp--num" type="number" min="1" data-f="price" value="' + esc(p.price) + '"' + ro + own + "></td>" +
          '<td data-l="Стара ціна"><input class="inp inp--num" type="number" min="1" data-f="oldPrice" placeholder="—" value="' + esc(p.oldPrice || "") + '"' + ro + own + ">" +
            (p.oldPrice ? '<label class="sub" title="Закреслену ціну видно на сайті, в боті й на картках лише після підтвердження власником"><input type="checkbox" class="chk" data-f="oldPriceVerified"' + (p.oldPriceVerified ? " checked" : "") + ro + own + "> підтверджена</label>" : "") + "</td>" +
          '<td data-l="Залишок"><input class="inp inp--num" type="number" min="0" data-f="stockQty" placeholder="не веду" value="' + esc(p.stockQty == null ? "" : p.stockQty) + '"' + ro + "></td>" +
          '<td data-l="В наявності"><input type="checkbox" class="chk" data-f="inStock"' + (p.inStock ? " checked" : "") + ro + "></td>" +
          '<td data-l="Показувати"><input type="checkbox" class="chk" data-f="isActive"' + (p.isActive ? " checked" : "") + ro + own + "></td>" +
          "</tr>";
      }).join("") + "</tbody></table>";
  }
  $("#productPills").addEventListener("click", function (e) {
    var b = e.target.closest("[data-filter]");
    if (!b) return;
    prod.filter = b.dataset.filter;
    loadProducts();
  });
  var prodTimer;
  $("#productSearch").addEventListener("input", function (e) {
    clearTimeout(prodTimer);
    prodTimer = setTimeout(function () { prod.q = e.target.value.trim(); loadProducts(); }, 300);
  });
  $("#productsList").addEventListener("change", function (e) {
    var f = e.target.dataset.f;
    var tr = e.target.closest("[data-product]");
    if (!f || !tr) return;
    var v;
    if (e.target.type === "checkbox") v = e.target.checked;
    else {
      var raw = e.target.value.trim();
      v = raw === "" ? null : Math.round(Number(raw));
      if (f === "price" && !v) { toast("Ціна обов'язкова", true); loadProducts(); return; }
    }
    var body = {};
    body[f] = v;
    if (f === "stockQty") {
      // Етап 9: кожна зміна залишку — у журнал складу з причиною.
      var why = prompt("Причина зміни залишку (для журналу складу):", "Перерахунок");
      if (why === null) { loadProducts(); return; }
      body.stockReason = why.trim().length >= 3 ? why.trim() : "Зміна залишку в «Товарах»";
    }
    api("/products/" + tr.dataset.product, { method: "PATCH", body: body }).then(function (d) {
      var i = prod.list.findIndex(function (x) { return String(x.id) === String(d.product.id); });
      if (i >= 0) prod.list[i] = d.product;
      tr.classList.toggle("is-off", !d.product.isActive);
      if (f === "oldPrice") renderProducts(); // з'являється / зникає галочка «підтверджена»
      toast("Збережено: " + d.product.name);
    }).catch(function (ex) { toast(ex.message, true); loadProducts(); });
  });
  $("#productsList").addEventListener("click", function (e) {
    if (e.target.closest("input")) return;
    var tr = e.target.closest("[data-product]");
    if (!tr) return;
    var p = prod.list.find(function (x) { return String(x.id) === tr.dataset.product; });
    if (p) openProduct(p);
  });
  $("#newProduct").addEventListener("click", function () { openProduct(null); });
  $("#importSite").addEventListener("click", function (e) {
    var b = e.target;
    b.disabled = true;
    api("/products/import-site", { method: "POST" }).then(function (d) {
      toast(d.added ? "Додано нових товарів: " + d.added : "Нових товарів на сайті немає");
      loadProducts();
    }).catch(function (ex) { toast(ex.message, true); }).then(function () { b.disabled = false; });
  });
  function openProduct(p) {
    var isNew = !p;
    p = p || { sku: "", name: "", model: "", volume: "", color: "", category: "Термокухлі", price: "", oldPrice: "", inStock: true, stockQty: "", isActive: true, imageUrl: "", desc: "" };
    function inp(name, label, type, extra) {
      var v = p[name] == null ? "" : p[name];
      return '<label class="field">' + esc(label) + '<input class="inp" name="' + name + '" type="' + (type || "text") + '" value="' + esc(v) + '"' + (extra || "") + "></label>";
    }
    openPanel(head(isNew ? "Новий товар" : p.name) +
      '<form id="productForm" class="box grid2" data-id="' + esc(p.id || "") + '">' +
        inp("sku", "Артикул (як на сайті)", "text", isNew ? " required" : " disabled") +
        inp("category", "Категорія") +
        '<label class="field full">Назва<input class="inp" name="name" required value="' + esc(p.name) + '"></label>' +
        inp("model", "Модель") + inp("volume", "Об'єм") + inp("color", "Колір") +
        inp("price", "Ціна, ₴", "number", ' min="1" required') +
        inp("oldPrice", "Стара (закреслена) ціна, ₴", "number", ' min="1"') +
        '<label class="switch" title="Без цієї галочки закреслена ціна ніде не показується (сайт, бот, картки автопілота)"><input type="checkbox" name="oldPriceVerified"' + (p.oldPriceVerified ? " checked" : "") + "> Стара ціна підтверджена (показувати закресленою)</label>" +
        inp("stockQty", "Залишок, шт (порожньо — не веду облік)", "number", ' min="0"') +
        '<label class="field full">Фото (URL або шлях на сайті, напр. img/q40-ash-front.webp)<input class="inp" name="imageUrl" value="' + esc(p.imageUrl || "") + '"></label>' +
        '<label class="field full">Опис для ІІ-асистента<textarea class="inp" name="desc" rows="4">' + esc(p.desc || "") + "</textarea></label>" +
        '<label class="switch"><input type="checkbox" name="inStock"' + (p.inStock ? " checked" : "") + "> В наявності</label>" +
        '<label class="switch"><input type="checkbox" name="isActive"' + (p.isActive ? " checked" : "") + "> Показувати (ІІ пропонує, можна додати в замовлення)</label>" +
        '<div class="full" data-write><button class="btn btn--primary" type="submit">' + (isNew ? "Додати товар" : "Зберегти") + "</button></div>" +
        (isOwner() ? "" : '<p class="sub full">Менеджер змінює лише залишок і «В наявності». Ціни, назви й видимість — власник.</p>') +
      "</form>");
    if (!isOwner()) $("#productForm").querySelectorAll("input,textarea").forEach(function (el) {
      if (el.name !== "stockQty" && el.name !== "inStock") el.disabled = true;
    });
  }
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "clForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    api("/clients/" + e.target.dataset.id, { method: "PATCH", body: {
      tags: String(f.get("tags") || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean),
      optOut: f.get("optOut") === "on",
    } }).then(function () { toast("Клієнта збережено"); cl.analytics = null; loadCustomers(true); openCustomer(e.target.dataset.id); }).catch(function (ex) { toast(ex.message, true); });
  });
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "productForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    var id = e.target.dataset.id;
    var num = function (k) { var v = String(f.get(k) || "").trim(); return v === "" ? null : Math.round(Number(v)); };
    var body = {
      name: String(f.get("name") || "").trim(),
      category: String(f.get("category") || "").trim(),
      model: String(f.get("model") || "").trim(),
      volume: String(f.get("volume") || "").trim(),
      color: String(f.get("color") || "").trim() || null,
      price: num("price"),
      oldPrice: num("oldPrice"),
      oldPriceVerified: f.get("oldPriceVerified") === "on",
      stockQty: num("stockQty"),
      imageUrl: String(f.get("imageUrl") || "").trim() || null,
      desc: String(f.get("desc") || "").trim(),
      inStock: f.get("inStock") === "on",
      isActive: f.get("isActive") === "on",
    };
    if (!id) body.sku = String(f.get("sku") || "").trim();
    // Етап 9: менеджер змінює лише склад.
    if (id && !isOwner()) body = { stockQty: body.stockQty, inStock: body.inStock, stockReason: "Зміна в картці товару" };
    else if (id) body.stockReason = "Зміна в картці товару";
    api(id ? "/products/" + id : "/products", { method: id ? "PATCH" : "POST", body: body }).then(function () {
      toast(id ? "Товар збережено" : "Товар додано");
      closeDrawer();
      loadProducts();
    }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Нове замовлення (вручну / з діалогу) ───────────────────
  var FREE_FROM = 5000, SHIP = { NP_BRANCH: 80, NP_POSTOMAT: 80, NP_COURIER: 120 }, COD = 20;
  var no = null; // стан форми нового замовлення
  $("#newOrder").addEventListener("click", function () { openNewOrder({}); });
  function openNewOrder(opts) {
    var conv = opts.conversation || null;
    var name = conv && conv.title ? conv.title.trim().split(/\s+/) : [];
    no = { lines: [], products: [], cityRef: null, conversationId: conv ? String(conv.id) : null };
    api("/products?filter=active").then(function (d) {
      no.products = d.items;
      $("#noProducts").innerHTML = d.items.map(function (p) {
        return '<option value="' + esc(p.name + " — " + p.price + " ₴ [" + p.sku + "]") + '">';
      }).join("");
    }).catch(function (e) { toast(e.message, true); });
    openPanel(head(conv ? "Замовлення з діалогу" : "Нове замовлення") +
      (conv ? '<p class="sub">' + chan(conv.channel) + " " + esc(who(conv)) + " — замовлення прив'яжеться до діалогу.</p>" : "") +
      '<form id="noForm" autocomplete="off">' +
      '<div class="box"><h3>Товари</h3>' +
        '<div class="row-inline"><input id="noPick" class="inp" list="noProducts" placeholder="Почніть вводити назву або колір…" style="flex:1;min-width:200px">' +
        '<button class="btn btn--sm" type="button" id="noAdd">Додати</button></div><datalist id="noProducts"></datalist>' +
        '<table class="table items" id="noLines"><tbody></tbody></table>' +
      "</div>" +
      '<div class="box grid2"><h3 class="full">Отримувач</h3>' +
        '<label class="field">Прізвище<input class="inp" name="lastName" required value="' + esc(name.length > 1 ? name.slice(1).join(" ") : "") + '"></label>' +
        '<label class="field">Ім\'я<input class="inp" name="firstName" required value="' + esc(name[0] || "") + '"></label>' +
        '<label class="field">Телефон<input class="inp" name="phone" type="tel" required placeholder="+380…"></label>' +
        '<label class="field">Email<input class="inp" name="email" type="email"></label>' +
      "</div>" +
      '<div class="box grid2"><h3 class="full">Доставка Новою Поштою</h3>' +
        '<label class="field">Спосіб<select class="inp" name="deliveryType" id="noDelivery"><option value="NP_BRANCH">Відділення</option><option value="NP_POSTOMAT">Поштомат</option><option value="NP_COURIER">Кур\'єр</option></select></label>' +
        '<label class="field">Місто<input class="inp" name="cityName" id="noCity" list="noCities" required placeholder="Почніть вводити…"><datalist id="noCities"></datalist></label>' +
        '<label class="field full" id="noWhWrap">Відділення / поштомат<select class="inp" name="warehouse" id="noWh"><option value="">— спершу оберіть місто зі списку —</option></select>' +
          '<input class="inp" name="warehouseNumber" id="noWhNum" placeholder="або введіть № вручну" style="margin-top:6px"></label>' +
        '<label class="field full" id="noCourierWrap" hidden>Адреса для кур\'єра<input class="inp" name="courierAddress"></label>' +
      "</div>" +
      '<div class="box grid2"><h3 class="full">Оплата</h3>' +
        '<label class="field">Спосіб<select class="inp" name="paymentType" id="noPay"><option value="COD">Накладений платіж (+' + COD + ' ₴)</option><option value="PREPAID">Передоплата</option></select></label>' +
        '<label class="field">Передоплата, ₴<input class="inp" name="prepaidAmount" type="number" min="0" value="0"></label>' +
        '<label class="field">Знижка, ₴<input class="inp" name="discount" id="noDiscount" type="number" min="0" value="0"></label>' +
        '<label class="field">Доставка, ₴ <i class="muted">(порожньо — за правилами)</i><input class="inp" name="shippingCost" id="noShip" type="number" min="0" placeholder="авто"></label>' +
        '<label class="field full">Коментар клієнта<input class="inp" name="comment"></label>' +
        '<label class="field full">Нотатка менеджера<input class="inp" name="managerNote"></label>' +
        '<label class="switch full"><input type="checkbox" name="confirm" checked> Одразу підтвердити (клієнт усе погодив)</label>' +
      "</div>" +
      '<div class="box"><div class="totals" id="noTotals"></div>' +
        '<div style="margin-top:10px"><button class="btn btn--primary btn--block" type="submit">Створити замовлення</button></div></div>' +
      "</form>");
    renderNoLines();
  }
  function noTotals() {
    var f = $("#noForm");
    var goods = no.lines.reduce(function (s, l) { return s + l.price * l.qty; }, 0);
    var discount = Math.max(0, Number($("#noDiscount").value) || 0);
    var shipRaw = $("#noShip").value.trim();
    var dtp = $("#noDelivery").value;
    var ship = shipRaw === "" ? (goods - discount >= FREE_FROM ? 0 : SHIP[dtp]) : Math.max(0, Number(shipRaw) || 0);
    var cod = f.paymentType.value === "COD" ? COD : 0;
    return { goods: goods, discount: discount, ship: ship, cod: cod, total: Math.max(0, goods - discount + ship + cod) };
  }
  function renderNoLines() {
    $("#noLines tbody").innerHTML = no.lines.map(function (l, i) {
      return "<tr><td>" + esc(l.name) + '</td><td><input class="inp inp--num" type="number" min="1" max="100" data-qty="' + i + '" value="' + l.qty + '"></td>' +
        '<td><input class="inp inp--num" type="number" min="0" data-price="' + i + '" value="' + l.price + '" title="Ціна за шт."></td>' +
        '<td><button class="btn btn--ghost btn--sm" type="button" data-rm="' + i + '" title="Прибрати">✕</button></td></tr>';
    }).join("") || '<tr><td class="sub">Додайте хоча б один товар.</td></tr>';
    renderNoTotals();
  }
  function renderNoTotals() {
    var t = noTotals();
    $("#noTotals").innerHTML = "<span>Товари " + uah(t.goods) + "</span>" +
      (t.discount ? "<span>Знижка −" + uah(t.discount) + "</span>" : "") +
      "<span>Доставка " + uah(t.ship) + "</span>" + (t.cod ? "<span>Комісія наложки " + uah(t.cod) + "</span>" : "") +
      "<b>Разом " + uah(t.total) + "</b>";
  }
  function addPicked() {
    var v = $("#noPick").value;
    var m = /\[([^\]]+)\]\s*$/.exec(v);
    var p = m && no.products.find(function (x) { return x.sku === m[1]; });
    if (!p) {
      var q = v.trim().toLowerCase();
      var found = q && no.products.filter(function (x) { return (x.name + " " + x.sku + " " + (x.color || "")).toLowerCase().indexOf(q) >= 0; });
      if (found && found.length === 1) p = found[0];
    }
    if (!p) { toast("Оберіть товар зі списку", true); return; }
    var ex = no.lines.find(function (l) { return l.sku === p.sku; });
    if (ex) ex.qty++;
    else no.lines.push({ sku: p.sku, name: p.name, qty: 1, price: p.price, basePrice: p.price });
    $("#noPick").value = "";
    renderNoLines();
  }
  var cityTimer;
  $("#drawer").addEventListener("input", function (e) {
    if (!no || !$("#noForm")) return;
    if (e.target.id === "noPick" && /\[[^\]]+\]\s*$/.test(e.target.value)) addPicked();
    if (e.target.id === "noCity") {
      no.cityRef = null;
      var q = e.target.value.trim();
      var picked = (no.cities || []).find(function (c) { return c.label === q; });
      if (picked) { no.cityRef = picked.ref; loadWarehouses(); return; }
      clearTimeout(cityTimer);
      if (q.length < 2) return;
      cityTimer = setTimeout(function () {
        fetch("/api/np/cities?q=" + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) {
          no.cities = (d.items || []).map(function (c) { return { ref: c.ref, label: c.name + (c.area ? " (" + c.area + ")" : "") }; });
          $("#noCities").innerHTML = no.cities.map(function (c) { return '<option value="' + esc(c.label) + '">'; }).join("");
        }).catch(function () {});
      }, 250);
    }
    if (e.target.dataset.qty != null) { no.lines[e.target.dataset.qty].qty = Math.max(1, Math.round(Number(e.target.value) || 1)); }
    if (e.target.dataset.price != null) { no.lines[e.target.dataset.price].price = Math.max(0, Math.round(Number(e.target.value) || 0)); }
    if (["noDiscount", "noShip"].indexOf(e.target.id) >= 0 || e.target.dataset.qty != null || e.target.dataset.price != null) renderNoTotals();
  });
  function loadWarehouses() {
    var dtp = $("#noDelivery").value;
    if (!no.cityRef || dtp === "NP_COURIER") return;
    $("#noWh").innerHTML = "<option>Завантажую…</option>";
    fetch("/api/np/warehouses?cityRef=" + encodeURIComponent(no.cityRef) + "&type=" + (dtp === "NP_POSTOMAT" ? "postomat" : "branch"))
      .then(function (r) { return r.json(); }).then(function (d) {
        no.whs = d.items || [];
        $("#noWh").innerHTML = '<option value="">— оберіть —</option>' + no.whs.map(function (w, i) {
          return '<option value="' + i + '">№' + esc(w.number) + " — " + esc(w.address || w.name) + "</option>";
        }).join("");
      }).catch(function () { $("#noWh").innerHTML = '<option value="">Нова Пошта не відповідає — введіть № вручну</option>'; });
  }
  $("#drawer").addEventListener("change", function (e) {
    if (!no || !$("#noForm")) return;
    if (e.target.id === "noDelivery") {
      var courier = e.target.value === "NP_COURIER";
      $("#noWhWrap").hidden = courier;
      $("#noCourierWrap").hidden = !courier;
      loadWarehouses();
      renderNoLines();
    }
    if (e.target.id === "noPay") renderNoLines();
  });
  $("#drawer").addEventListener("click", function (e) {
    if (!no || !$("#noForm")) return;
    if (e.target.id === "noAdd") addPicked();
    var rm = e.target.closest("[data-rm]");
    if (rm) { no.lines.splice(Number(rm.dataset.rm), 1); renderNoLines(); }
  });
  $("#drawer").addEventListener("keydown", function (e) {
    if (e.target.id === "noPick" && e.key === "Enter") { e.preventDefault(); addPicked(); }
  });
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "noForm") return;
    e.preventDefault();
    if (!no.lines.length) { toast("Додайте товари", true); return; }
    var f = new FormData(e.target);
    var s = function (k) { return String(f.get(k) || "").trim(); };
    var dtp = s("deliveryType");
    var wh = no.whs && s("warehouse") !== "" ? no.whs[Number(s("warehouse"))] : null;
    var city = (no.cities || []).find(function (c) { return c.label === s("cityName"); });
    var body = {
      firstName: s("firstName"), lastName: s("lastName"), phone: s("phone"), email: s("email") || null,
      deliveryType: dtp,
      cityName: city ? city.label.replace(/\s*\(.*\)$/, "") : s("cityName"),
      cityRef: no.cityRef,
      warehouseNumber: dtp === "NP_COURIER" ? null : wh ? String(wh.number) : s("warehouseNumber") || null,
      warehouseRef: wh ? wh.ref : null,
      warehouseText: wh ? wh.name : null,
      courierAddress: dtp === "NP_COURIER" ? s("courierAddress") || null : null,
      paymentType: s("paymentType"),
      items: no.lines.map(function (l) {
        var it = { sku: l.sku, qty: l.qty };
        if (l.price !== l.basePrice) it.unitPrice = l.price;
        return it;
      }),
      discount: Math.max(0, Math.round(Number(s("discount")) || 0)),
      prepaidAmount: Math.max(0, Math.round(Number(s("prepaidAmount")) || 0)),
      comment: s("comment") || null,
      managerNote: s("managerNote") || null,
      conversationId: no.conversationId,
      confirm: f.get("confirm") === "on",
    };
    if (s("shippingCost") !== "") body.shippingCost = Math.max(0, Math.round(Number(s("shippingCost")) || 0));
    if (dtp !== "NP_COURIER" && !body.warehouseNumber) { toast("Вкажіть відділення або поштомат", true); return; }
    var btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    api("/orders", { method: "POST", body: body }).then(function (d) {
      toast("Замовлення " + d.order.number + " створено");
      no = null;
      renderDrawer(d.order);
      refreshLists();
      if (state.tab === "dialogs" && dlg.currentId) openDialog(dlg.currentId);
    }).catch(function (ex) { toast(ex.message, true); btn.disabled = false; });
  });

  // ── Налаштування (власник) ─────────────────────────────────
  function chip(ok, text) { return '<span class="tag ' + (ok ? "tag--ok" : "tag--warn") + '">' + (ok ? "✓ " : "! ") + esc(text) + "</span>"; }
  function loadSettings() {
    return Promise.all([api("/settings"), api("/telegram-chats"), api("/staff")]).then(function (r) {
      renderSettings(r[0], r[1], r[2]);
      loadRequisites();
    }).catch(function (e) { toast(e.message, true); });
  }
  function loadRequisites() {
    return api("/settings/requisites").then(function (d) {
      if ($("#reqText")) $("#reqText").value = d.text || "";
      if ($("#reqState")) $("#reqState").textContent = d.unreadable ? "⚠ Не вдалося розшифрувати збережені реквізити (змінився ключ шифрування) — введіть їх знову."
        : d.set ? "✓ Задано (" + d.lines + " рядк.), змінено " + dt(d.updatedAt) : "Не задано — бот не надсилатиме реквізити сам.";
    }).catch(function () {});
  }
  function renderSettings(s, tg, staff) {
    var st = s.settings;

    var chats = tg.items.map(function (c) {
      var mode = c.mode || "OFF";
      var active = mode === "ACTIVE";
      var dis = mode === "OBSERVE" ? " disabled" : ""; // у вимкненому чаті галочка вмикає «Активний»
      return '<tr data-chat="' + esc(c.id) + '" data-mode="' + esc(mode) + '"' + (c.isActive ? "" : ' class="is-off"') + ">" +
        '<td data-l="Група"><b>' + esc(c.title || "без назви") + '</b><div class="sub mono">' + esc(c.chatId) + (c.isActive ? "" : " · бота видалено") + "</div>" +
          (mode === "OBSERVE" || c.observedCount ? '<button class="btn btn--sm btn--ghost obs-btn" data-obs="' + esc(c.chatId) + '" data-obs-title="' + esc(c.title || c.chatId) + '">Переглянути повідомлення' + (c.observedCount ? " (" + num(c.observedCount) + ")" : "") + "</button>" : "") + "</td>" +
        '<td data-l="Режим"><select class="inp inp--sm" data-cmode>' + CHAT_MODES.map(function (m) {
          return '<option value="' + m[0] + '"' + (mode === m[0] ? " selected" : "") + ">" + esc(m[1]) + "</option>";
        }).join("") + "</select></td>" +
        '<td data-l="Замовлення"><input type="checkbox" class="chk" data-cf="notifyOrders"' + (c.notifyOrders && mode !== "OBSERVE" ? " checked" : "") + dis + "></td>" +
        '<td data-l="Діалоги"><input type="checkbox" class="chk" data-cf="notifyDialogs"' + (c.notifyDialogs && mode !== "OBSERVE" ? " checked" : "") + dis + "></td>" +
        '<td data-l="Контент"><input type="checkbox" class="chk" data-cf="notifyContent"' + (c.notifyContent && mode !== "OBSERVE" ? " checked" : "") + dis + "></td>" +
        '<td><button class="btn btn--sm" data-test="' + esc(c.id) + '"' + (tg.canSend && active ? "" : " disabled") + '>Тест</button> ' +
        '<button class="btn btn--sm btn--ghost" data-cf-off="' + (c.isActive ? "0" : "1") + '">' + (c.isActive ? "Відключити" : "Повернути") + "</button></td></tr>";
    }).join("");
    var env = tg.envChats.length ? '<p class="sub">Також із змінних сервера (ORDER_NOTIFY_CHAT_IDS): <span class="mono">' + esc(tg.envChats.join(", ")) + "</span> — отримують усе.</p>" : "";

    var people = staff.items.map(function (u) {
      var locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();
      return '<tr data-staff="' + esc(u.id) + '" data-staff-name="' + esc(u.name) + '"' + (u.isActive ? "" : ' class="is-off"') + ">" +
        '<td data-l="Хто"><b>' + esc(u.name) + '</b> <button class="btn btn--sm btn--ghost" data-sf-rename title="Перейменувати">✎</button><div class="sub mono">' + esc(u.login) + "</div>" +
          (locked ? '<div><span class="tag tag--warn">заблоковано до ' + esc(dt(u.lockedUntil)) + '</span> <button class="btn btn--sm" data-sf-unlock>Розблокувати</button></div>' : "") + "</td>" +
        '<td data-l="Роль"><select class="inp" data-sf="role">' + ["MANAGER", "VIEWER", "OWNER"].map(function (r) {
          return '<option value="' + r + '"' + (u.role === r ? " selected" : "") + ">" + esc(ROLE[r]) + "</option>";
        }).join("") + "</select></td>" +
        '<td data-l="Вхід" class="sub">' + (u.lastLoginAt ? esc(dt(u.lastLoginAt)) : "ще не входив") + "</td>" +
        '<td><button class="btn btn--sm" data-pw>Новий пароль</button> <button class="btn btn--sm" data-sf-sessions>Сесії</button> ' +
          '<button class="btn btn--sm btn--ghost" data-sf-revoke>Завершити всі сесії</button> ' +
          '<button class="btn btn--sm btn--ghost" data-sf-active="' + (u.isActive ? "0" : "1") + '">' + (u.isActive ? "Вимкнути" : "Увімкнути") + "</button></td></tr>";
    }).join("");

    $("#tab-settings").innerHTML =
      '<h2 class="h">' + esc(t("ig.h")) + '</h2><p class="sub">' + esc(t("ig.sub")) + '</p><div id="igWrap"><p class="sub">' + esc(t("common.loading")) + "</p></div>" +

      '<h2 class="h">ІІ-асистент</h2><form class="box" id="aiForm">' +
        '<label class="switch"><input type="checkbox" name="enabled"' + (st["ai.enabled"] ? " checked" : "") + "> ІІ відповідає клієнтам в Instagram / Facebook / Telegram</label>" +
        '<label class="field">Додаткові вказівки для ІІ (акції, тон, що не обіцяти). Діють з наступного повідомлення.' +
        '<textarea class="inp" name="instructions" rows="5" maxlength="4000" placeholder="Напр.: До неділі на всі Quencher 40oz знижка 10%. Звертайся на «Ви». Не обіцяй доставку в день замовлення.">' + esc(st["ai.instructions"]) + "</textarea></label>" +
        '<label class="switch"><input type="checkbox" name="every"' + (st["notify.everyMessage"] ? " checked" : "") + "> Сповіщати групи про кожне повідомлення клієнта (а не лише про перше непрочитане)</label>" +
        '<label class="switch"><input type="checkbox" name="followup"' + (st["followup.enabled"] ? " checked" : "") + "> Одне нагадування через 24 год тим, хто почав оформлення в Telegram і не завершив (10:00–21:00, «стоп» — більше не пишемо)</label>" +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти</button></div></form>' +

      // Етап 10: реквізити ФОП — лише тут (шифруються на сервері), бот надсилає їх після «До сплати».
      '<h2 class="h">Реквізити ФОП</h2><form class="box" id="reqForm">' +
        '<p class="sub">Бот надсилає цей текст клієнту після суми «До сплати» (передоплата 200 грн або повна оплата). Порожньо — бот напише, що реквізити надішле менеджер, і передасть діалог Вам. Текст зберігається зашифровано й не потрапляє в код чи промпт ІІ.</p>' +
        '<textarea class="inp" name="text" id="reqText" rows="6" maxlength="2000" placeholder="ФОП Прізвище Ім\u0027я\nIBAN UA…\nЄДРПОУ …\nПризначення платежу: оплата за товар"></textarea>' +
        '<p class="sub" id="reqState"></p>' +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти реквізити</button></div></form>' +

      '<h2 class="h" id="tgGroups">Telegram-групи</h2><div class="box">' +
        '<p class="sub">Як додати групу: додайте бота в групу → вона з\'явиться тут у режимі «Вимкнено»; оберіть «Активний» і галочки. Або адмін пише в групі <code>/register</code>. Або вкажіть chat id вручну.</p>' +
        '<p class="sub">Режими: «Активний» — сповіщення й відповіді бота; «Спостереження» — бот лише читає й зберігає повідомлення, нічого не пише; «Вимкнено» — бот мовчить. Щоб бот бачив усі повідомлення групи (а не лише команди), зробіть його адміністратором групи.</p>' +
        (chats ? '<table class="table"><thead><tr><th>Група</th><th>Режим</th><th>Замовлення</th><th>Діалоги</th><th title="Сторіс і пости автопілота на підтвердження">Контент</th><th></th></tr></thead><tbody>' + chats + "</tbody></table>" : '<p class="sub">Груп поки немає.</p>') + env +
        '<form id="chatForm" class="row-inline" style="margin-top:10px"><input class="inp" name="chatId" placeholder="chat id, напр. -1001234567890" required style="max-width:240px">' +
        '<input class="inp" name="title" placeholder="Назва (необов\'язково)" style="max-width:220px"><button class="btn btn--sm" type="submit">Додати групу</button></form>' +
      "</div>" +
      '<div id="obsView" class="box obs" hidden></div>' +

      '<h2 class="h" id="team">Команда</h2><div class="box">' +
        '<p class="sub">Власник входить без логіна — паролем ADMIN_API_TOKEN. Менеджер: замовлення, діалоги, клієнти, склад товарів, підтвердження контенту; без налаштувань, інтеграцій, витрат на рекламу й аналітики. Перегляд: лише читання.</p>' +
        '<p class="sub">Кожен менеджер входить своїм логіном і паролем; у журналі замовлень і в «Діалогах» видно його ім\'я. Після кількох невдалих спроб вхід блокується на деякий час. «Вимкнути» або новий пароль одразу завершують усі сесії.</p>' +
        (people ? '<table class="table"><thead><tr><th>Хто</th><th>Роль</th><th>Останній вхід</th><th></th></tr></thead><tbody>' + people + "</tbody></table>" : "") +
        '<form id="staffForm" class="grid2" style="margin-top:10px">' +
          '<label class="field">Ім\'я<input class="inp" name="name" required></label>' +
          '<label class="field">Логін (латиницею)<input class="inp" name="login" required pattern="[a-zA-Z0-9._-]{3,40}" autocapitalize="none"></label>' +
          '<label class="field">Роль<select class="inp" name="role"><option value="MANAGER">менеджер</option><option value="VIEWER">перегляд</option><option value="OWNER">власник</option></select></label>' +
          '<label class="field">Пароль (від 10 символів)<input class="inp" name="password" type="text" required minlength="10" autocomplete="new-password"></label>' +
          '<div class="full"><button class="btn btn--sm" type="submit">Додати співробітника</button></div>' +
        "</form></div>";
    if (IG.cards) renderIntegrations();
    loadIntegrations();
  }
  $("#tab-settings").addEventListener("submit", function (e) {
    if (onIgSubmit(e)) return;
    e.preventDefault();
    var f = new FormData(e.target);
    var req;
    if (e.target.id === "aiForm") {
      req = api("/settings", { method: "PATCH", body: {
        "ai.enabled": f.get("enabled") === "on",
        "ai.instructions": String(f.get("instructions") || "").trim(),
        "notify.everyMessage": f.get("every") === "on",
        "followup.enabled": f.get("followup") === "on",
      } }).then(function () { toast("Налаштування ІІ збережено"); });
    } else if (e.target.id === "reqForm") {
      req = api("/settings/requisites", { method: "PUT", body: { text: String(f.get("text") || "") } })
        .then(function (d) { toast(d.set ? "Реквізити збережено" : "Реквізити видалено — бот передаватиме оплату менеджеру"); loadRequisites(); });
    } else if (e.target.id === "chatForm") {
      req = api("/telegram-chats", { method: "POST", body: { chatId: String(f.get("chatId") || "").trim(), title: String(f.get("title") || "").trim() || undefined } })
        .then(function () { toast("Групу додано"); });
    } else if (e.target.id === "staffForm") {
      req = api("/staff", { method: "POST", body: {
        name: String(f.get("name") || "").trim(), login: String(f.get("login") || "").trim().toLowerCase(),
        role: f.get("role"), password: String(f.get("password") || ""),
      } }).then(function (d) { toast("Додано: " + d.user.name + ". Передайте логін і пароль співробітнику."); });
    }
    if (req) req.then(loadSettings).catch(function (ex) { toast(ex.message, true); });
  });
  // ── Режими чатів і «Спостереження» ──────────────────────
  var CHAT_MODES = [["ACTIVE", "Активний"], ["OBSERVE", "Спостереження"], ["OFF", "Вимкнено"]];
  var OBS = { chatId: null, title: "", items: [], next: null };
  var OBS_KIND = { message: "", edited_message: "редаговано", channel_post: "пост", edited_channel_post: "пост, редаговано" };
  function openObserved(chatId, title, more) {
    if (!more) OBS = { chatId: chatId, title: title, items: [], next: null };
    var q = "/telegram/observed?chatId=" + encodeURIComponent(chatId) + "&limit=50" + (more && OBS.next ? "&before=" + OBS.next : "");
    return api(q).then(function (d) {
      OBS.items = OBS.items.concat(d.items);
      OBS.next = d.next;
      renderObserved(!more);
    }).catch(function (ex) { toast(ex.message, true); });
  }
  function renderObserved(scroll) {
    var box = $("#obsView");
    if (!box) return;
    box.hidden = false;
    var list = OBS.items.map(function (m) {
      var who = m.fromName || m.authorSignature || (m.fromId ? "id " + m.fromId : "");
      var kind = OBS_KIND[m.kind] || "";
      var body = m.text || m.caption || "";
      var meta = [];
      if (who) meta.push('<span translate="no">' + esc(who) + "</span>");
      meta.push("<span>" + esc(dt(m.date)) + "</span>");
      if (kind) meta.push("<span>" + esc(kind) + "</span>");
      if (m.hasPhoto) meta.push("<span>📷 фото</span>");
      return '<div class="obs__item"><div class="obs__meta">' + meta.join(" · ") + ' <span class="mono">#' + esc(m.messageId) + "</span></div>" +
        '<div class="obs__text" translate="no">' + (body ? esc(body) : '<span class="muted">(без тексту)</span>') + "</div></div>";
    }).join("");
    box.innerHTML = '<div class="obs__head"><h3 class="h3">Повідомлення: <span translate="no">' + esc(OBS.title) + "</span></h3>" +
      '<button class="btn btn--sm btn--ghost" data-obs-close>Закрити</button></div>' +
      '<p class="sub">Бот лише читає цей чат і нічого туди не пише. Найновіші — зверху.</p>' +
      (list || '<p class="sub">Повідомлень ще немає. Якщо це група і бот не адміністратор, він бачить лише команди — зробіть його адміністратором.</p>') +
      (OBS.next ? '<div style="margin-top:8px"><button class="btn btn--sm" data-obs-more>Ще</button></div>' : "");
    if (scroll) box.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function onChatMode(e) {
    if (e.target.dataset.cmode === undefined) return false;
    var row = e.target.closest("[data-chat]");
    var prev = row.dataset.mode;
    var next = e.target.value;
    if (next === "ACTIVE" && prev !== "ACTIVE" && !confirm("Бот зможе писати в цей чат (сповіщення, відповіді на команди). Увімкнути?")) {
      e.target.value = prev;
      return true;
    }
    api("/telegram-chats/" + row.dataset.chat, { method: "PATCH", body: { mode: next } })
      .then(function () { toast("Режим змінено"); loadSettings(); })
      .catch(function (ex) { toast(ex.message, true); loadSettings(); });
    return true;
  }

  $("#tab-settings").addEventListener("input", onIgInput);
  $("#tab-settings").addEventListener("change", function (e) {
    if (onIgInput(e)) return;
    if (onChatMode(e)) return;
    var cf = e.target.dataset.cf;
    var row = e.target.closest("[data-chat]");
    if (cf && row) {
      var b = {};
      b[cf] = e.target.checked;
      api("/telegram-chats/" + row.dataset.chat, { method: "PATCH", body: b }).then(function (d) {
        toast("Збережено");
        if (d.chat && d.chat.mode !== row.dataset.mode) loadSettings();
      }).catch(function (ex) { toast(ex.message, true); loadSettings(); });
    }
    var srow = e.target.closest("[data-staff]");
    if (srow && e.target.dataset.sf === "role") {
      api("/staff/" + srow.dataset.staff, { method: "PATCH", body: { role: e.target.value } }).then(function () { toast("Роль змінено"); }).catch(function (ex) { toast(ex.message, true); loadSettings(); });
    }
  });
  $("#tab-settings").addEventListener("click", function (e) {
    if (onIgClick(e)) return;
    if (e.target.closest("[data-go-mk]")) { mk.sub = "pages"; showTab("marketing"); return; }
    var ob = e.target.closest("[data-obs]");
    if (ob) { openObserved(ob.dataset.obs, ob.dataset.obsTitle); return; }
    if (e.target.closest("[data-obs-more]")) { openObserved(OBS.chatId, OBS.title, true); return; }
    if (e.target.closest("[data-obs-close]")) { var ov = $("#obsView"); ov.hidden = true; ov.innerHTML = ""; return; }
    var t = e.target.closest("[data-test]");
    if (t) {
      t.disabled = true;
      api("/telegram-chats/" + t.dataset.test + "/test", { method: "POST" }).then(function () { toast("Тестове повідомлення надіслано — перевірте групу"); })
        .catch(function (ex) { toast(ex.message, true); }).then(function () { t.disabled = false; });
      return;
    }
    var off = e.target.closest("[data-cf-off]");
    if (off) {
      api("/telegram-chats/" + off.closest("[data-chat]").dataset.chat, { method: "PATCH", body: { isActive: off.dataset.cfOff === "1" } })
        .then(loadSettings).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    var act = e.target.closest("[data-sf-active]");
    if (act) {
      api("/staff/" + act.closest("[data-staff]").dataset.staff, { method: "PATCH", body: { isActive: act.dataset.sfActive === "1" } })
        .then(function () { toast(act.dataset.sfActive === "1" ? "Доступ увімкнено" : "Доступ вимкнено — сесії завершено"); loadSettings(); })
        .catch(function (ex) { toast(ex.message, true); });
      return;
    }
    var srow2 = e.target.closest("[data-staff]");
    if (srow2 && e.target.closest("[data-sf-rename]")) {
      var nn = prompt("Нове ім'я співробітника:", srow2.dataset.staffName || "");
      if (!nn || !nn.trim()) return;
      api("/staff/" + srow2.dataset.staff, { method: "PATCH", body: { name: nn.trim() } }).then(function () { toast("Ім'я змінено"); loadSettings(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (srow2 && e.target.closest("[data-sf-unlock]")) {
      api("/staff/" + srow2.dataset.staff + "/unlock", { method: "POST" }).then(function () { toast("Вхід розблоковано"); loadSettings(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (srow2 && e.target.closest("[data-sf-revoke]")) {
      if (!confirm("Завершити всі сесії цього співробітника? Йому доведеться увійти знову.")) return;
      api("/staff/" + srow2.dataset.staff + "/sessions/revoke", { method: "POST" }).then(function (d) { toast("Сесій завершено: " + d.revoked); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (srow2 && e.target.closest("[data-sf-sessions]")) { openSessions(srow2.dataset.staff, srow2.dataset.staffName); return; }
    var pw = e.target.closest("[data-pw]");
    if (pw) {
      var p = prompt("Новий пароль (від 10 символів):");
      if (!p) return;
      api("/staff/" + pw.closest("[data-staff]").dataset.staff, { method: "PATCH", body: { password: p } })
        .then(function () { toast("Пароль змінено, старі сесії завершено"); }).catch(function (ex) { toast(ex.message, true); });
    }
  });

  // Етап 9: сесії співробітника.
  function openSessions(id, name) {
    return api("/staff/" + id + "/sessions").then(function (d) {
      var rows = (d.items || []).map(function (s) {
        return '<tr data-sess="' + esc(s.id) + '"><td data-l="Вхід">' + esc(dt(s.createdAt)) + '</td><td data-l="Активність">' + esc(dt(s.lastSeenAt)) + "</td>" +
          '<td data-l="Пристрій"><span class="mono">' + esc(s.ip || "—") + '</span><div class="sub">' + esc((s.userAgent || "").slice(0, 80)) + "</div></td>" +
          '<td><button class="btn btn--sm btn--ghost" data-sess-revoke="' + esc(s.id) + '">Завершити</button></td></tr>';
      }).join("");
      openPanel(head("Сесії: " + name) + '<div class="box" data-sess-staff="' + esc(id) + '" data-sess-name="' + esc(name) + '">' +
        (rows ? '<table class="table"><thead><tr><th>Вхід</th><th>Остання активність</th><th>Пристрій</th><th></th></tr></thead><tbody>' + rows + "</tbody></table>" : '<p class="sub">Активних сесій немає.</p>') +
        "</div>");
    }).catch(function (ex) { toast(ex.message, true); });
  }
  $("#drawer").addEventListener("click", function (e) {
    var b = e.target.closest("[data-sess-revoke]");
    if (!b) return;
    var box = b.closest("[data-sess-staff]");
    api("/staff/sessions/" + encodeURIComponent(b.dataset.sessRevoke), { method: "DELETE" })
      .then(function () { toast("Сесію завершено"); openSessions(box.dataset.sessStaff, box.dataset.sessName); })
      .catch(function (ex) { toast(ex.message, true); });
  });

  // ── Інтеграції (етап 5): підключення з CRM, без Railway ────
  var IG = { cards: null, secrets: null, open: {}, res: {}, assets: null, senders: null, np: { cities: [], cityRef: "", whs: [] }, key: null };
  var IG_ORDER = ["telegram", "facebook", "instagram", "threads", "ads", "np", "ai", "site", "groups"];
  var IG_ICON = { telegram: "✈️", facebook: "💙", instagram: "📸", threads: "🧵", ads: "📈", np: "📦", ai: "🤖", site: "🌐", groups: "👥" };
  var AI_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
  // Етап 6: GPT (OpenAI) — список моделей приходить із /v1/models (лише gpt-*), поки не завантажено — ці.
  var GPT_DEFAULT = "gpt-5.5", GPT_FAST = "gpt-5.4-mini";
  function gptLabel(m) {
    return m === GPT_FAST ? m + " — " + t("ig.ai.fast") : m === GPT_DEFAULT ? m + " — " + t("ig.ai.recommended") : m;
  }
  function loadGptModels(apiKey) {
    IG.aiModelsErr = null;
    return api("/integrations/ai/models", { method: "POST", body: apiKey ? { apiKey: apiKey } : {} })
      .then(function (r) { IG.aiModels = r.models; })
      .catch(function (e) { IG.aiModelsErr = e.message; })
      .then(renderIntegrations);
  }
  function igTitle(id) { return t("ig." + id + ".title"); }
  function loadIntegrations() {
    return api("/integrations").then(function (d) {
      IG.cards = d.cards; IG.secrets = d.secrets;
      renderIntegrations();
    }).catch(function (e) { var w = $("#igWrap"); if (w) w.innerHTML = '<p class="error">' + esc(e.message) + "</p>"; });
  }
  function igCard(id) { return (IG.cards || []).filter(function (c) { return c.id === id; })[0]; }
  function fieldTag(f) {
    var cls = f.unreadable ? "tag--warn" : f.set ? "tag--ok" : "";
    var src = f.unreadable ? t("ig.src.unreadable") : f.source === "crm" ? t("ig.src.crm") : f.source === "env" ? t("ig.src.env") : t("ig.src.none");
    return '<span class="tag ' + cls + '" title="' + esc(src + (f.updatedAt ? " · " + dt(f.updatedAt) + (f.updatedBy ? " · " + f.updatedBy : "") : "")) + '">' +
      esc(f.key) + (f.display ? ": <span translate=\"no\">" + esc(f.display) + "</span>" : "") + " · " + esc(src) + "</span>";
  }
  function inp(name, label, opts) {
    opts = opts || {};
    return "<label>" + esc(label) + '<input class="inp" name="' + name + '"' + (opts.type ? ' type="' + opts.type + '"' : "") +
      (opts.value != null ? ' value="' + esc(opts.value) + '"' : "") + (opts.ph ? ' placeholder="' + esc(opts.ph) + '"' : "") +
      (opts.list ? ' list="' + opts.list + '"' : "") + ' autocomplete="off" spellcheck="false"></label>';
  }
  function val(id, key) {
    var c = igCard(id);
    var f = c && c.fields.filter(function (x) { return x.key === key; })[0];
    return f && !f.secret ? f.display : "";
  }
  function igForm(c) {
    var id = c.id, x = c.extra || {};
    if (id === "telegram") {
      return '<form class="ig__form" data-ig-form="telegram">' + inp("token", t("ig.telegram.token"), { ph: "123456789:AA…", type: "password" }) +
        '<p class="sub">' + esc(t("ig.telegram.how")) + "</p>" +
        '<div><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>";
    }
    if (id === "facebook" || id === "instagram") {
      return '<div class="ig__form">' +
        '<form class="ig__form" data-ig-form="metaApp" style="border:0;padding:0">' +
          inp("appId", "App ID", { value: val("facebook", "META_APP_ID"), ph: "1234567890123456" }) +
          inp("appSecret", "App Secret", { type: "password", ph: t("ig.keepSecret") }) +
          '<div><button class="btn btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>" +
        '<p class="sub">' + esc(t("ig.meta.redirect")) + ' <code class="mono sel">' + esc(x.redirectUri || "") + "</code></p>" +
        '<div class="ig__acts"><button class="btn btn--primary btn--sm" data-ig-oauth' + (x.oauthReady ? "" : " disabled") + ">" + esc(t("ig.meta.oauth")) + "</button>" +
          (x.userToken ? '<button class="btn btn--sm" data-ig-pick>' + esc(t("ig.meta.pick")) + "</button>" : "") + "</div>" +
        (x.oauthReady ? "" : '<p class="sub">' + esc(t("ig.meta.needApp")) + "</p>") +
        '<details><summary class="sub">' + esc(t("ig.meta.manual")) + '</summary><form class="ig__form" data-ig-form="metaToken" style="border:0">' +
          '<label>' + esc(t("ig.meta.token")) + '<textarea class="inp" name="token" rows="3" spellcheck="false"></textarea></label>' +
          '<div><button class="btn btn--sm" type="submit">' + esc(t("ig.connect")) + "</button></div></form></details>" +
        '<div id="igPick"></div></div>';
    }
    if (id === "threads") {
      return '<div class="ig__form">' +
        '<form class="ig__form" data-ig-form="threadsApp" style="border:0;padding:0">' +
          inp("appId", t("ig.threads.appId"), { value: val("threads", "THREADS_APP_ID"), ph: "1234567890123456" }) +
          inp("appSecret", t("ig.threads.appSecret"), { type: "password", ph: t("ig.keepSecret") }) +
          '<div><button class="btn btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>" +
        '<p class="sub">' + esc(t("ig.threads.redirect")) + ' <code class="mono sel">' + esc(x.redirectUri || "") + "</code></p>" +
        '<div class="ig__acts"><button class="btn btn--primary btn--sm" data-th-oauth' + (x.oauthReady ? "" : " disabled") + ">" + esc(t("ig.threads.oauth")) + "</button>" +
          '<label class="sub"><input type="checkbox" id="thReviewScopes"> ' + esc(t("ig.threads.review")) + ' <span class="mono">' + esc((x.reviewScopes || []).join(", ")) + "</span></label></div>" +
        (x.oauthReady ? "" : '<p class="sub">' + esc(t("ig.threads.needApp")) + "</p>") +
        '<p class="sub">' + esc(t("ig.threads.scopes")) + ' <span class="mono">' + esc((x.scopes || []).join(", ")) + "</span>. " + esc(t("ig.threads.searchScope")) + ' <span class="mono">' + esc(x.searchScope || "") + "</span></p>" +
        '<details><summary class="sub">' + esc(t("ig.threads.manual")) + '</summary><form class="ig__form" data-ig-form="threadsToken" style="border:0">' +
          "<label>" + esc(t("ig.threads.token")) + '<textarea class="inp" name="token" rows="3" spellcheck="false"></textarea></label>' +
          '<div><button class="btn btn--sm" type="submit">' + esc(t("ig.connect")) + "</button></div></form></details></div>";
    }
    if (id === "ads") {
      return '<form class="ig__form" data-ig-form="ads">' + inp("adAccountId", t("ig.ads.account"), { value: val("ads", "META_AD_ACCOUNT_ID"), ph: "act_1234567890" }) +
        '<div class="ig__acts"><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button>" +
        (igCard("facebook") && igCard("facebook").extra.userToken ? '<button class="btn btn--sm" type="button" data-ig-pick>' + esc(t("ig.meta.pick")) + "</button>" : "") + "</div></form>";
    }
    if (id === "np") {
      var s = IG.senders;
      var senderOpts = s ? s.map(function (x, i) { return '<option value="' + i + '"' + (x.ref === val("np", "NP_SENDER_REF") ? " selected" : "") + ">" + esc(x.name + (x.city ? " · " + x.city : "")) + "</option>"; }).join("") : "";
      var si = s && s.length ? Math.max(0, s.map(function (x) { return x.ref; }).indexOf(val("np", "NP_SENDER_REF"))) : 0;
      var contacts = s && s[si] ? s[si].contacts.map(function (x) { return '<option value="' + esc(x.ref) + '"' + (x.ref === val("np", "NP_SENDER_CONTACT_REF") ? " selected" : "") + ">" + esc(x.name + (x.phone ? " · " + x.phone : "")) + "</option>"; }).join("") : "";
      return '<form class="ig__form" data-ig-form="np">' + inp("apiKey", t("ig.np.key"), { type: "password", ph: t("ig.keepSecret") }) +
        '<div><button class="btn btn--sm" type="button" data-ig-senders>' + esc(t("ig.np.loadSenders")) + "</button></div>" +
        (s ? (s.length ? "<label>" + esc(t("ig.np.sender")) + '<select class="inp" name="sender">' + senderOpts + "</select></label>" +
          "<label>" + esc(t("ig.np.contact")) + '<select class="inp" name="contact">' + contacts + "</select></label>" +
          inp("city", t("ig.np.city"), { list: "igCities", ph: t("ig.np.cityPh") }) + '<datalist id="igCities"></datalist>' +
          "<label>" + esc(t("ig.np.wh")) + '<select class="inp" name="wh"><option value="">' + esc(t("ig.np.cityFirst")) + "</option></select></label>" +
          inp("phone", t("ig.np.phone"), { value: val("np", "NP_SENDER_PHONE"), ph: "380XXXXXXXXX" })
          : '<p class="sub">' + esc(t("ig.np.noSenders")) + "</p>") : "") +
        '<div><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>";
    }
    if (id === "ai") {
      var ax = (igCard("ai") || {}).extra || {};
      var prov = IG.aiProvider || ax.provider || "openai";
      var effort = val("ai", "AI_EFFORT") || ax.effort || "medium";
      var effortSel = "<label>" + esc(t("ig.ai.effort")) + '<select class="inp" name="effort">' + ["low", "medium", "high", "xhigh", "max"].map(function (m) { return '<option value="' + m + '"' + (m === effort ? " selected" : "") + ">" + esc(t("ig.ai.effort." + m)) + "</option>"; }).join("") + "</select></label>";
      var provSel = "<label>" + esc(t("ig.ai.provider")) + '<select class="inp" name="provider" data-ai-provider>' +
        '<option value="openai"' + (prov === "openai" ? " selected" : "") + ">GPT (OpenAI)</option>" +
        '<option value="anthropic"' + (prov === "anthropic" ? " selected" : "") + ">Claude (Anthropic)</option></select></label>";
      var body;
      if (prov === "openai") {
        var cur = ax.openaiModel || GPT_DEFAULT;
        var list = (IG.aiModels || [GPT_DEFAULT, GPT_FAST]).slice();
        [GPT_FAST, GPT_DEFAULT, cur].forEach(function (m) { if (list.indexOf(m) < 0) list.unshift(m); });
        list.sort(function (a, b) { return (a === GPT_DEFAULT ? -2 : a === GPT_FAST ? -1 : 0) - (b === GPT_DEFAULT ? -2 : b === GPT_FAST ? -1 : 0); });
        var keySet = (igCard("ai").fields.filter(function (f) { return f.key === "OPENAI_API_KEY"; })[0] || {}).set;
        body = inp("openaiKey", t("ig.ai.openaiKey"), { type: "password", ph: keySet ? t("ig.keepSecret") : "sk-…" }) +
          "<label>" + esc(t("ig.ai.model")) + '<select class="inp" name="openaiModel">' + list.map(function (m) { return '<option value="' + esc(m) + '"' + (m === cur ? " selected" : "") + ">" + esc(gptLabel(m)) + "</option>"; }).join("") + "</select></label>" +
          '<div><button class="btn btn--sm" type="button" data-ai-models>' + esc(t(IG.aiModels ? "ig.ai.modelsReload" : "ig.ai.modelsLoad")) + "</button>" +
          (IG.aiModels ? ' <span class="sub">' + esc(t("ig.ai.modelsCount", { n: IG.aiModels.length })) + "</span>" : "") +
          (IG.aiModelsErr ? ' <span class="sub" style="color:var(--danger)">' + esc(IG.aiModelsErr) + "</span>" : "") + "</div>" +
          effortSel + '<p class="sub">' + esc(t("ig.ai.howOpenai")) + "</p>";
      } else {
        var model = val("ai", "AI_MODEL");
        var models = AI_MODELS.indexOf(model) < 0 && model ? AI_MODELS.concat([model]) : AI_MODELS;
        body = inp("apiKey", t("ig.ai.key"), { type: "password", ph: "sk-ant-…" }) +
          "<label>" + esc(t("ig.ai.model")) + '<select class="inp" name="model">' + models.map(function (m) { return "<option" + (m === model ? " selected" : "") + ">" + esc(m) + "</option>"; }).join("") + "</select></label>" +
          effortSel + '<p class="sub">' + esc(t("ig.ai.how")) + "</p>";
      }
      return '<form class="ig__form" data-ig-form="ai">' + provSel + body +
        '<div><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>";
    }
    if (id === "site") {
      return '<form class="ig__form" data-ig-form="site">' + inp("siteUrl", t("ig.site.url"), { value: val("site", "SITE_URL") }) +
        inp("origins", t("ig.site.origins"), { value: val("site", "SITE_ORIGINS") }) +
        '<p class="sub">' + esc(t("ig.site.originsHint")) + "</p>" +
        '<div><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button></div></form>";
    }
    return "";
  }
  function siteExtra(x) {
    var f = x.funnel;
    return '<p class="sub">' + esc(t("ig.site.apiBase")) + ' <code class="mono sel">window.STANLEY_API_BASE = "' + esc(x.publicUrl) + '"</code></p>' +
      "<p>" + esc(t("ig.site.ordersToday")) + " <b>" + esc(x.ordersToday) + "</b>" + (x.lastOrderAt ? " · " + esc(t("ig.site.lastOrder")) + " " + esc(dt(x.lastOrderAt)) : "") +
      " · " + esc(t("ig.site.online")) + " <b>" + esc(x.online) + "</b></p>" + (f ? funnelHtml(f) : "");
  }
  function funnelHtml(f) {
    return '<div class="funnel">' +
      "<div><b>" + esc(f.views) + "</b><span>" + esc(t("site.views")) + "</span></div>" +
      "<div><b>" + esc(f.carts) + "</b><span>" + esc(t("site.carts")) + "</span></div>" +
      "<div><b>" + esc(f.checkouts) + "</b><span>" + esc(t("site.checkouts")) + "</span></div>" +
      "<div><b>" + esc(f.orders) + "</b><span>" + esc(t("site.orders")) + "</span></div></div>";
  }
  function renderIntegrations() {
    var w = $("#igWrap");
    if (!w || !IG.cards) return;
    var sec = IG.secrets, banners = "";
    if (sec.warn) {
      banners += '<div class="banner"><span>⚠️ ' + esc(t("ig.secrets.warn")) + "</span>" +
        (IG.key ? '<code class="mono sel" translate="no">SECRETS_KEY=' + esc(IG.key) + "</code>" : '<button class="btn btn--sm" data-ig-reveal>' + esc(t("ig.secrets.reveal")) + "</button>") + "</div>";
    }
    if (sec.unreadable.length) {
      banners += '<div class="banner banner--bad">' + esc(t("ig.secrets.unreadable")) + ' <span class="mono">' + esc(sec.unreadable.join(", ")) + "</span></div>";
    }
    var cards = IG_ORDER.map(igCard).filter(Boolean).map(function (c) {
      var x = c.extra || {}, res = IG.res[c.id];
      var crm = c.fields.some(function (f) { return f.source === "crm"; });
      var acts = "";
      if (c.id === "groups") acts = '<button class="btn btn--sm" data-ig-scroll="tgGroups">' + esc(t("ig.groups.manage")) + "</button>";
      else {
        acts = '<button class="btn btn--sm' + (c.state === "off" ? " btn--primary" : "") + '" data-ig-open="' + c.id + '">' + esc(c.state === "off" ? t("ig.connect") : t("ig.reconnect")) + "</button>" +
          '<button class="btn btn--sm" data-ig-test="' + c.id + '">' + esc(t("ig.test")) + "</button>" +
          (c.state !== "off" && c.id !== "site" ? '<button class="btn btn--sm btn--ghost btn--danger" data-ig-off="' + c.id + '">' + esc(t("ig.disconnect")) + "</button>" : "") +
          (crm ? '<button class="btn btn--sm btn--ghost" data-ig-reset="' + c.id + '" title="' + esc(t("ig.resetHint")) + '">' + esc(t("ig.reset")) + "</button>" : "");
      }
      return '<section class="ig" data-ig="' + c.id + '"><div class="ig__head"><i class="dot dot--' + esc(c.state) + '"></i><h3>' + IG_ICON[c.id] + " " + esc(igTitle(c.id)) + "</h3></div>" +
        '<div class="ig__sum">' + esc(c.summary) + "</div>" +
        (c.hint ? '<p class="ig__hint">' + esc(c.hint) + "</p>" : "") +
        (c.id === "facebook" && x.webhookUrl ? '<p class="sub">' + esc(t("ig.meta.webhook")) + ' <code class="mono sel">' + esc(x.webhookUrl) + '</code> <button class="btn btn--sm btn--ghost" data-ig-verify>' + esc(t("ig.meta.showVerify")) + '</button></p><p class="sub" id="igVerify"></p>' : "") +
        (c.id === "telegram" && x.admins != null ? '<p class="sub">' + esc(t("ig.telegram.admins")) + " " + esc(x.admins) + "</p>" : "") +
        (c.id === "site" ? siteExtra(x) : "") +
        (c.id === "threads" ? threadsExtra(x) : "") +
        (c.fields.length ? '<div class="ig__fields">' + c.fields.map(fieldTag).join("") + "</div>" : "") +
        (res ? '<p class="ig__res ' + (res.ok ? "is-ok" : "is-bad") + '">' + (res.ok ? "✓ " : "✗ ") + esc(res.message) + "</p>" : "") +
        '<div class="ig__acts">' + acts + "</div>" +
        (IG.open[c.id] ? igForm(c) : "") +
        "</section>";
    }).join("");
    w.innerHTML = banners + '<div class="ig-grid">' + cards + "</div>";
    if (IG.open.facebook || IG.open.instagram || IG.open.ads) renderPick();
  }
  function threadsExtra(x) {
    var out = "";
    if (x.username) {
      out += '<div class="pg__head">' + (x.picture ? '<img class="pg__ava" src="' + esc(x.picture) + '" alt="">' : "") +
        "<div><b>@" + esc(x.username) + "</b>" + (x.name ? ' <span class="sub">' + esc(x.name) + "</span>" : "") +
        (x.followers != null ? '<div class="sub">' + esc(t("ig.threads.followers")) + " " + esc(x.followers) + "</div>" : "") + "</div></div>";
    }
    if (x.wrongAccount) out += '<p class="ig__res is-bad">⚠ ' + esc(t("ig.threads.wrong")) + " @" + esc(x.expected) + "</p>";
    else if (!x.username && x.expected) out += '<p class="sub">' + esc(t("ig.threads.expected")) + " @" + esc(x.expected) + "</p>";
    if (x.lastPost) {
      out += '<p class="sub">' + esc(t("ig.threads.lastPost")) + " " + (x.lastPost.timestamp ? esc(dt(x.lastPost.timestamp)) + " · " : "") +
        (x.lastPost.permalink ? '<a href="' + esc(x.lastPost.permalink) + '" target="_blank" rel="noopener">' + esc((x.lastPost.text || "↗").slice(0, 80)) + "</a>" : esc((x.lastPost.text || "").slice(0, 80))) + "</p>";
    }
    if (x.expiresAt) out += '<p class="sub">' + esc(t("ig.threads.expires")) + " " + esc(dt(x.expiresAt)) + "</p>";
    if (x.links && x.links.length) {
      out += '<p class="sub" style="margin-bottom:0">' + esc(t("ig.threads.links")) + '</p><ul class="ig__links">' + x.links.map(function (l) {
        return "<li>" + esc(l.label) + ': <code class="mono sel">' + esc(l.url) + "</code></li>";
      }).join("") + "</ul>";
    }
    return out;
  }
  function renderPick() {
    var el = $("#igPick");
    if (!el || !IG.assets) return;
    var a = IG.assets;
    if (!a.pages.length) { el.innerHTML = '<p class="ig__res is-bad">' + esc(t("ig.meta.noPages")) + "</p>"; return; }
    el.innerHTML = '<form class="ig__form" data-ig-form="metaSelect">' +
      (a.user ? '<p class="sub">' + esc(t("ig.meta.as")) + " <b>" + esc(a.user.name) + "</b></p>" : "") +
      '<div class="pick">' + a.pages.map(function (p, i) {
        return '<label><input type="radio" name="page" value="' + esc(p.id) + '"' + (i === 0 ? " checked" : "") + ">" +
          (p.picture ? '<img src="' + esc(p.picture) + '" alt="">' : "") + "<span><b>" + esc(p.name) + "</b>" +
          (p.instagram ? '<br><span class="sub">Instagram @' + esc(p.instagram.username || p.instagram.id) + "</span>" : '<br><span class="sub">' + esc(t("ig.meta.noIg")) + "</span>") + "</span></label>";
      }).join("") + "</div>" +
      '<label class="switch"><input type="checkbox" name="instagram" checked> ' + esc(t("ig.meta.withIg")) + "</label>" +
      "<label>" + esc(t("ig.ads.account")) + '<select class="inp" name="ad"><option value="">' + esc(t("ig.meta.noAds")) + "</option>" +
        a.adAccounts.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name + " · act_" + x.id + (x.currency ? " · " + x.currency : "")) + "</option>"; }).join("") + "</select></label>" +
      '<div><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.meta.connectPage")) + "</button></div></form>";
  }
  function openPick() {
    IG.open.facebook = true;
    renderIntegrations();
    var el = $("#igPick");
    if (el) el.innerHTML = '<p class="sub">' + esc(t("common.loading")) + "</p>";
    return api("/integrations/meta/assets").then(function (a) { IG.assets = a; renderIntegrations(); var p = $("#igPick"); if (p) p.scrollIntoView({ block: "center" }); })
      .catch(function (e) { toast(e.message, true); });
  }
  function igDone(id, msg) {
    return function (r) { if (id) IG.open[id] = false; IG.res[id] = { ok: true, message: msg || t("ig.saved") }; toast(msg || t("ig.saved")); return loadIntegrations().then(function () { return r; }); };
  }
  function igFail(id) { return function (e) { IG.res[id] = { ok: false, message: e.message }; renderIntegrations(); toast(e.message, true); }; }
  function npSave(f) {
    var b = {};
    var key = String(f.get("apiKey") || "").trim();
    if (key) b.apiKey = key;
    if (IG.senders && IG.senders.length) {
      var s = IG.senders[Number(f.get("sender") || 0)];
      if (s) b.senderRef = s.ref;
      if (f.get("contact")) b.contactRef = String(f.get("contact"));
      if (IG.np.cityRef) b.cityRef = IG.np.cityRef;
      var wi = f.get("wh");
      if (wi !== "" && wi != null && IG.np.whs[Number(wi)]) b.warehouseRef = IG.np.whs[Number(wi)].ref;
      var ph = String(f.get("phone") || "").trim();
      if (ph) b.phone = ph;
    }
    return api("/integrations/np", { method: "POST", body: b });
  }
  function onIgSubmit(e) {
    var form = e.target.closest("[data-ig-form]");
    if (!form) return false;
    e.preventDefault();
    var kind = form.dataset.igForm, f = new FormData(form);
    var btn = form.querySelector("[type=submit]");
    if (btn) btn.disabled = true;
    var req;
    if (kind === "telegram") req = api("/integrations/telegram", { method: "POST", body: { token: String(f.get("token") || "").trim() } }).then(function (r) { return igDone("telegram", t("ig.telegram.ok") + " @" + r.username)(r); }, igFail("telegram"));
    else if (kind === "metaApp") {
      var body = { appId: String(f.get("appId") || "").trim() };
      var sec = String(f.get("appSecret") || "").trim();
      if (sec) body.appSecret = sec;
      req = api("/integrations/meta/app", { method: "POST", body: body }).then(function () { IG.res.facebook = { ok: true, message: t("ig.saved") }; return loadIntegrations().then(function () { IG.open.facebook = true; renderIntegrations(); }); }, igFail("facebook"));
    } else if (kind === "metaToken") req = api("/integrations/meta/token", { method: "POST", body: { token: String(f.get("token") || "").trim() } }).then(function (r) {
      if (r.kind === "user") { IG.res.facebook = { ok: true, message: t("ig.meta.userSaved") }; return openPick(); }
      return igDone("facebook", t("ig.meta.pageSaved") + " «" + r.name + "»")(r);
    }, igFail("facebook"));
    else if (kind === "metaSelect") req = api("/integrations/meta/select", { method: "POST", body: { pageId: String(f.get("page")), instagram: f.get("instagram") === "on", adAccountId: f.get("ad") ? String(f.get("ad")) : null } }).then(function (r) {
      IG.assets = null; IG.open.instagram = IG.open.ads = false;
      return igDone("facebook", t("ig.meta.pageSaved") + " «" + r.page + "»" + (r.subscribed ? " · " + t("ig.meta.subscribed") : " · " + t("ig.meta.notSubscribed")))(r);
    }, igFail("facebook"));
    else if (kind === "ads") req = api("/integrations/ads", { method: "POST", body: { adAccountId: String(f.get("adAccountId") || "").trim() } }).then(igDone("ads"), igFail("ads"));
    else if (kind === "np") req = npSave(f).then(igDone("np"), igFail("np"));
    else if (kind === "ai") {
      var prov = String(f.get("provider") || "openai");
      var ab = { provider: prov, effort: String(f.get("effort")) };
      if (prov === "openai") {
        ab.openaiModel = String(f.get("openaiModel") || GPT_DEFAULT);
        var ok2 = String(f.get("openaiKey") || "").trim();
        if (ok2) ab.openaiKey = ok2;
      } else {
        ab.model = String(f.get("model"));
        var k = String(f.get("apiKey") || "").trim();
        if (k) ab.apiKey = k;
      }
      req = api("/integrations/ai", { method: "POST", body: ab }).then(function (r) {
        IG.aiProvider = null;
        return igDone("ai", t("ig.ai.ok") + " " + (r.provider === "openai" ? "GPT " : "Claude ") + r.model)(r);
      }, igFail("ai"));
    } else if (kind === "threadsApp") {
      var tb = {};
      var tai = String(f.get("appId") || "").trim(), tas = String(f.get("appSecret") || "").trim();
      if (tai) tb.appId = tai;
      if (tas) tb.appSecret = tas;
      req = api("/integrations/threads/app", { method: "POST", body: tb }).then(function () { IG.res.threads = { ok: true, message: t("ig.saved") }; return loadIntegrations().then(function () { IG.open.threads = true; renderIntegrations(); }); }, igFail("threads"));
    } else if (kind === "threadsToken") req = api("/integrations/threads/token", { method: "POST", body: { token: String(f.get("token") || "").trim() } })
      .then(function (r) { return igDone("threads", t("ig.threads.ok") + " @" + r.username)(r); }, igFail("threads"));
    else if (kind === "site") req = api("/integrations/site", { method: "POST", body: { siteUrl: String(f.get("siteUrl") || "").trim(), origins: String(f.get("origins") || "").trim() } }).then(igDone("site"), igFail("site"));
    if (req) req.then(function () { if (btn) btn.disabled = false; }, function () { if (btn) btn.disabled = false; });
    return true;
  }
  function onIgClick(e) {
    var b;
    if ((b = e.target.closest("[data-ai-models]"))) {
      var fk = b.closest("form").querySelector("[name=openaiKey]");
      b.disabled = true;
      loadGptModels(fk ? fk.value.trim() : "");
      return true;
    }
    if ((b = e.target.closest("[data-ig-open]"))) {
      var id = b.dataset.igOpen; IG.open[id] = !IG.open[id]; if (id === "instagram") IG.open.facebook = IG.open.instagram;
      renderIntegrations();
      // Картка ІІ: ключ OpenAI вже збережено — підтягнути список моделей одразу.
      var aic = igCard("ai");
      if (id === "ai" && IG.open.ai && !IG.aiModels && aic && (aic.extra || {}).provider === "openai" &&
        aic.fields.some(function (f) { return f.key === "OPENAI_API_KEY" && f.set; })) loadGptModels("");
      return true;
    }
    if ((b = e.target.closest("[data-ig-test]"))) {
      var tid = b.dataset.igTest;
      b.disabled = true;
      IG.res[tid] = { ok: true, message: t("ig.testing") };
      renderIntegrations();
      var p = tid === "site" ? api("/integrations/site/check", { method: "POST" }).then(function (r) {
        var parts = [r.config.message, (r.cors.ok ? "✓ " : "✗ ") + "CORS " + (r.cors.origin || ""), (r.order.ok ? "✓ " : "✗ ") + r.order.message];
        return { ok: r.passed, message: parts.join(" · ") };
      }) : api("/integrations/" + tid + "/test", { method: "POST" }).then(function (r) { return r.test; });
      p.then(function (r) { IG.res[tid] = r; renderIntegrations(); }, igFail(tid));
      return true;
    }
    if ((b = e.target.closest("[data-ig-off]"))) {
      var oid = b.dataset.igOff;
      if (!confirm(t("ig.confirmOff") + " " + igTitle(oid) + "?")) return true;
      api("/integrations/" + oid, { method: "DELETE" }).then(igDone(oid, t("ig.disconnected")), igFail(oid));
      return true;
    }
    if ((b = e.target.closest("[data-ig-reset]"))) {
      var rid = b.dataset.igReset;
      if (!confirm(t("ig.confirmReset"))) return true;
      api("/integrations/" + rid + "/reset", { method: "POST" }).then(igDone(rid, t("ig.resetDone")), igFail(rid));
      return true;
    }
    if (e.target.closest("[data-ig-oauth]")) {
      api("/integrations/meta/start", { method: "POST" }).then(function (r) { location.href = r.url; }, igFail("facebook"));
      return true;
    }
    if (e.target.closest("[data-th-oauth]")) {
      var rv = $("#thReviewScopes");
      api("/integrations/threads/start", { method: "POST", body: { review: !!(rv && rv.checked) } }).then(function (r) { location.href = r.url; }, igFail("threads"));
      return true;
    }
    if (e.target.closest("[data-ig-pick]")) { openPick(); return true; }
    if (e.target.closest("[data-ig-verify]")) {
      api("/integrations/meta/verify-token", { method: "POST" }).then(function (r) {
        var el = $("#igVerify");
        if (el) el.innerHTML = r.verifyToken ? "Verify token: <code class=\"mono sel\" translate=\"no\">" + esc(r.verifyToken) + "</code>" : esc(t("ig.meta.noVerify"));
      }, igFail("facebook"));
      return true;
    }
    if (e.target.closest("[data-ig-reveal]")) {
      if (!confirm(t("ig.secrets.confirm"))) return true;
      api("/integrations/secrets-key/reveal", { method: "POST" }).then(function (r) { IG.key = r.key; renderIntegrations(); }, function (ex) { toast(ex.message, true); });
      return true;
    }
    if (e.target.closest("[data-ig-senders]")) {
      var form = e.target.closest("form"), key = form ? String(new FormData(form).get("apiKey") || "").trim() : "";
      api("/integrations/np/senders", { method: "POST", body: key ? { apiKey: key } : {} }).then(function (r) {
        IG.senders = r.senders; renderIntegrations();
        if (key) { var k2 = document.querySelector('[data-ig-form="np"] [name=apiKey]'); if (k2) k2.value = key; }
      }, igFail("np"));
      return true;
    }
    if ((b = e.target.closest("[data-ig-scroll]"))) { var tg = document.getElementById(b.dataset.igScroll); if (tg) tg.scrollIntoView({ behavior: "smooth" }); return true; }
    return false;
  }
  var igCityTimer;
  function onIgInput(e) {
    if (e.type === "change" && e.target.dataset && e.target.dataset.aiProvider !== undefined) {
      IG.aiProvider = e.target.value;
      renderIntegrations();
      return true;
    }
    var form = e.target.closest('[data-ig-form="np"]');
    if (!form) return false;
    if (e.target.name === "city") {
      var q = e.target.value.trim();
      var hit = IG.np.cities.filter(function (c) { return c.label === q; })[0];
      if (hit) {
        IG.np.cityRef = hit.ref;
        var sel = form.querySelector("[name=wh]");
        sel.innerHTML = "<option>" + esc(t("common.loading")) + "</option>";
        fetch("/api/np/warehouses?cityRef=" + encodeURIComponent(hit.ref) + "&type=branch").then(function (r) { return r.json(); }).then(function (d) {
          IG.np.whs = d.items || [];
          sel.innerHTML = IG.np.whs.map(function (w, i) { return '<option value="' + i + '">№' + esc(w.number) + " — " + esc(w.address || w.name) + "</option>"; }).join("");
        }).catch(function () { sel.innerHTML = '<option value="">—</option>'; });
        return true;
      }
      clearTimeout(igCityTimer);
      if (q.length < 2) return true;
      igCityTimer = setTimeout(function () {
        fetch("/api/np/cities?q=" + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (d) {
          IG.np.cities = (d.items || []).map(function (c) { return { ref: c.ref, label: c.name + (c.area ? " (" + c.area + ")" : "") }; });
          var dl = $("#igCities");
          if (dl) dl.innerHTML = IG.np.cities.map(function (c) { return '<option value="' + esc(c.label) + '">'; }).join("");
        }).catch(function () {});
      }, 250);
      return true;
    }
    if (e.target.name === "sender" && IG.senders) {
      var s = IG.senders[Number(e.target.value)];
      var cs = form.querySelector("[name=contact]");
      if (s && cs) cs.innerHTML = s.contacts.map(function (x) { return '<option value="' + esc(x.ref) + '">' + esc(x.name + (x.phone ? " · " + x.phone : "")) + "</option>"; }).join("");
      return true;
    }
    return false;
  }
  /** Повернення з Facebook: #settings/meta-pick або #settings/meta-error/<текст>. */
  function metaReturn() {
    var h = location.hash;
    if (h.indexOf("#settings/threads-") === 0) {
      history.replaceState(null, "", location.pathname + location.search);
      showTab("settings");
      if (h === "#settings/threads-ok") { IG.res.threads = { ok: true, message: t("ig.threads.ok") }; toast(t("ig.threads.ok")); }
      else { var tm = decodeURIComponent(h.slice("#settings/threads-error/".length)); IG.res.threads = { ok: false, message: tm }; IG.open.threads = true; toast(tm, true); }
      return true;
    }
    if (h.indexOf("#settings/meta-") !== 0) return false;
    history.replaceState(null, "", location.pathname + location.search);
    showTab("settings");
    if (h === "#settings/meta-pick") { toast(t("ig.meta.loggedIn")); setTimeout(openPick, 300); }
    else { var msg = decodeURIComponent(h.slice("#settings/meta-error/".length)); IG.res.facebook = { ok: false, message: msg }; IG.open.facebook = true; toast(msg, true); }
    return true;
  }

  // ── Маркетинг: реклама, сторінки, автопілот ────────────────
  var mk = { sub: "ads", period: "7d", products: null, srcDays: 30, th: "observer" };
  var MK_SUB = { ads: "📈 Реклама", sources: "🧭 Джерела", pages: "🔗 Сторінки", autopilot: "🤖 Автопілот", threads: "🧵 Threads", media: "🖼 Медіа" };
  var PERIOD = { today: "Сьогодні", "7d": "7 днів", "30d": "30 днів" };
  var C_STATUS = { DRAFT: "Чекає підтвердження", SCHEDULED: "Заплановано", PUBLISHING: "Публікується", PUBLISHED: "Опубліковано", FAILED: "Помилка", REJECTED: "Пропущено" };
  var C_TONE = { DRAFT: "s-NEW", SCHEDULED: "s-CONFIRMED", PUBLISHING: "s-SHIPPED", PUBLISHED: "s-DELIVERED", FAILED: "s-REFUSED", REJECTED: "s-CANCELLED" };
  var C_KIND = { STORY: "📱 Сторіс", POST: "🖼 Пост" };
  var CH_NAME = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", THREADS: "Threads" };
  var CAMP = { ACTIVE: ["Активна", "s-DELIVERED"], PAUSED: ["На паузі", "s-CANCELLED"], CAMPAIGN_PAUSED: ["На паузі", "s-CANCELLED"], WITH_ISSUES: ["Є проблеми", "s-REFUSED"], IN_PROCESS: ["Обробка", "s-SHIPPED"] };

  function num(n, d) { return (Number(n) || 0).toLocaleString(loc(), { maximumFractionDigits: d == null ? 0 : d }); }
  function money(n, cur) { return n == null ? "—" : num(n, 2) + " " + (cur === "UAH" || !cur ? "₴" : cur); }
  function when(s) {
    if (!s) return "одразу після підтвердження";
    var d = new Date(s), now = new Date();
    var day = d.toDateString() === now.toDateString() ? "сьогодні" :
      d.toDateString() === new Date(now.getTime() + 86400000).toDateString() ? "завтра" : d.toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" });
    return day + " о " + d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  }

  function loadMarketing() {
    // Етап 9: витрати на рекламу бачить лише власник.
    if (mk.sub === "ads" && !isOwner()) mk.sub = "autopilot";
    if (mk.sub === "media" && !isOwner()) mk.sub = "autopilot";
    $("#mkSub").innerHTML = Object.keys(MK_SUB).filter(function (k) { return (k !== "ads" && k !== "media") || isOwner(); }).map(function (k) {
      return '<button class="pill' + (mk.sub === k ? " is-active" : "") + '" data-mk="' + k + '">' + esc(MK_SUB[k]) + "</button>";
    }).join("");
    if (mk.sub === "ads") return loadAds();
    if (mk.sub === "pages") return loadPages();
    if (mk.sub === "sources") return loadSources();
    if (mk.sub === "threads") return loadThreads();
    if (mk.sub === "media") return loadMedia();
    return loadAutopilot();
  }

  // ── Етап 10: медіатека (лише власник) ───────────────────────
  var md = { tag: "", flag: "" };
  function loadMedia() {
    var q = [];
    if (md.tag) q.push("tag=" + encodeURIComponent(md.tag));
    if (md.flag) q.push(md.flag + "=1");
    return api("/media" + (q.length ? "?" + q.join("&") : "")).then(function (d) {
      var tags = d.tags.map(function (t) { return '<button class="pill' + (md.tag === t.tag ? " is-active" : "") + '" data-md-tag="' + esc(t.tag) + '">' + esc(t.tag) + " " + num(t.count) + "</button>"; }).join("");
      var grid = d.items.map(function (m) {
        return '<div class="box md" data-media="' + esc(m.id) + '"><img src="' + esc(m.thumbUrl) + '" alt="" loading="lazy" width="200" height="' + Math.round(200 * m.height / Math.max(1, m.width)) + '" style="width:100%;height:auto;border-radius:8px">' +
          '<div class="sub">#' + esc(m.id) + " · " + esc(m.width) + "×" + esc(m.height) + (m.usedCount ? " · в публікаціях: " + esc(m.usedCount) : "") + "</div>" +
          '<input class="inp inp--sm" data-md-tags value="' + esc(m.tags.join(", ")) + '" placeholder="теги: q40-rose, рожевий, подарунок">' +
          '<label class="switch"><input type="checkbox" data-md-flag="autopilot"' + (m.autopilot ? " checked" : "") + "> для автопілота</label>" +
          '<label class="switch"><input type="checkbox" data-md-flag="site"' + (m.site ? " checked" : "") + "> показувати на сайті</label>" +
          '<div class="row-inline"><button class="btn btn--sm" data-md-post>Пост з цим фото</button><button class="btn btn--sm btn--ghost" data-md-del>Видалити</button></div></div>';
      }).join("");
      $("#mkBody").innerHTML =
        '<section class="box"><h3>Медіатека — справжні фото StanSmay</h3>' +
        '<p class="sub">Фото до 8 МБ (JPG, PNG, WebP, HEIC); сервер зменшує до 1600 px і робить мініатюру. «Для автопілота» — автопілот бере фото замість намальованої картки (за тегом товару / кольору). «Показувати на сайті» — блок «Реальні фото від StanSmay». Обидва вимкнені, доки Ви не ввімкнете.</p>' +
        '<label class="field">Теги для нових фото<input class="inp" id="mdNewTags" placeholder="напр. q40-rose, рожевий"></label>' +
        '<div class="row-inline"><label class="switch"><input type="checkbox" id="mdNewAuto"> для автопілота</label><label class="switch"><input type="checkbox" id="mdNewSite"> показувати на сайті</label>' +
        '<input type="file" id="mdFiles" accept="image/*" multiple></div><p class="sub" id="mdProgress"></p>' +
        '<p class="sub">Усього: <b>' + num(d.counts.total) + "</b> · на сайті: <b>" + num(d.counts.site) + "</b> · для автопілота: <b>" + num(d.counts.autopilot) + "</b></p>" +
        '<div class="pills"><button class="pill' + (!md.tag && !md.flag ? " is-active" : "") + '" data-md-tag="">Усі</button>' +
          '<button class="pill' + (md.flag === "site" ? " is-active" : "") + '" data-md-only="site">на сайті</button>' +
          '<button class="pill' + (md.flag === "autopilot" ? " is-active" : "") + '" data-md-only="autopilot">для автопілота</button>' + tags + "</div></section>" +
        (grid ? '<div class="md-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px">' + grid + "</div>" : '<p class="sub">Фото ще немає.</p>');
    }).catch(function (e) { toast(e.message, true); });
  }
  function uploadMedia(files) {
    var tags = $("#mdNewTags").value, auto = $("#mdNewAuto").checked, site = $("#mdNewSite").checked;
    var done = 0, dup = 0, failed = 0, list = Array.prototype.slice.call(files);
    var next = function () {
      var f = list.shift();
      $("#mdProgress").textContent = "Завантажено " + done + " / " + (done + failed + list.length + (f ? 1 : 0)) + (dup ? " · вже були: " + dup : "") + (failed ? " · помилок: " + failed : "");
      if (!f) { toast("Готово: " + done + (failed ? ", помилок: " + failed : "")); return loadMedia(); }
      if (f.size > 8 * 1024 * 1024) { failed++; toast(f.name + ": більше 8 МБ", true); return next(); }
      var qs = "?name=" + encodeURIComponent(f.name) + "&tags=" + encodeURIComponent(tags) + (auto ? "&autopilot=1" : "") + (site ? "&site=1" : "");
      fetch("/api/crm/media" + qs, { method: "POST", headers: { Authorization: "Bearer " + token(), "Content-Type": f.type && /^image\//.test(f.type) ? f.type : "image/jpeg" }, body: f })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok || j.ok === false) throw new Error(j.error || "HTTP " + r.status); return j; }); })
        .then(function (j) { done++; if (j.duplicate) dup++; }, function (ex) { failed++; toast(f.name + ": " + ex.message, true); })
        .then(next);
    };
    next();
  }
  $("#mkBody").addEventListener("change", function (e) {
    if (e.target.id === "mdFiles") { if (e.target.files.length) uploadMedia(e.target.files); return; }
    var card = e.target.closest("[data-media]");
    if (!card) return;
    var body = {};
    if (e.target.dataset.mdFlag) body[e.target.dataset.mdFlag] = e.target.checked;
    else if (e.target.hasAttribute("data-md-tags")) body.tags = e.target.value.split(",").map(function (x) { return x.trim(); }).filter(Boolean);
    else return;
    api("/media/" + card.dataset.media, { method: "PATCH", body: body }).then(function () { toast("Збережено"); }).catch(function (ex) { toast(ex.message, true); });
  });
  $("#mkBody").addEventListener("click", function (e) {
    var t;
    if ((t = e.target.closest("[data-md-tag]"))) { md.tag = t.dataset.mdTag; md.flag = ""; return loadMedia(); }
    if ((t = e.target.closest("[data-md-only]"))) { md.flag = t.dataset.mdOnly; md.tag = ""; return loadMedia(); }
    var card = e.target.closest("[data-media]");
    if (!card) return;
    if (e.target.closest("[data-md-del]")) {
      if (!confirm("Видалити фото з медіатеки? Уже опубліковані пости не зміняться.")) return;
      api("/media/" + card.dataset.media, { method: "DELETE" }).then(function () { toast("Видалено"); loadMedia(); }).catch(function (ex) { toast(ex.message, true); });
    }
    if (e.target.closest("[data-md-post]")) {
      mk.genMedia = card.dataset.media;
      mk.sub = "autopilot";
      loadMarketing();
    }
  });
  $("#mkSub").addEventListener("click", function (e) {
    var b = e.target.closest("[data-mk]");
    if (!b) return;
    mk.sub = b.dataset.mk;
    loadMarketing();
  });

  // Реклама
  function loadAds(refresh) {
    var box = $("#mkBody");
    if (!refresh) box.innerHTML = '<p class="sub">Завантажую дані реклами…</p>';
    return api("/marketing/ads?period=" + mk.period + (refresh ? "&refresh=1" : "")).then(renderAds).catch(function (e) { toast(e.message, true); });
  }
  function renderAds(d) {
    var t = d.totals, cur = d.account ? d.account.currency : "UAH";
    var periods = Object.keys(PERIOD).map(function (k) {
      return '<button class="pill' + (mk.period === k ? " is-active" : "") + '" data-period="' + k + '">' + PERIOD[k] + "</button>";
    }).join("");
    var big = function (v, label, sub, tone) {
      return '<div class="stat stat--big' + (tone ? " stat--" + tone : "") + '"><b>' + esc(v) + "</b><span>" + esc(label) + "</span>" + (sub ? '<div class="sub">' + esc(sub) + "</div>" : "") + "</div>";
    };
    var camps = d.campaigns.map(function (c) {
      var st = CAMP[c.effectiveStatus] || CAMP[c.status] || [c.effectiveStatus, "s-CANCELLED"];
      var active = c.status === "ACTIVE";
      return '<tr data-camp="' + esc(c.id) + '">' +
        '<td data-l="Кампанія"><b>' + esc(c.name) + '</b> <span class="badge ' + st[1] + '">' + esc(st[0]) + "</span></td>" +
        '<td data-l="Бюджет/день" class="num">' + (c.dailyBudget != null ? money(c.dailyBudget, cur) : c.lifetimeBudget != null ? money(c.lifetimeBudget, cur) + " всього" : "—") + "</td>" +
        '<td data-l="Витрачено" class="num"><b>' + money(c.spend, cur) + "</b></td>" +
        '<td data-l="Кліки" class="num">' + num(c.clicks) + "</td>" +
        '<td data-l="Результати" class="num">' + num(c.results) + "</td>" +
        '<td><button class="btn btn--sm' + (active ? "" : " btn--primary") + '" data-owner data-camp-status="' + (active ? "PAUSED" : "ACTIVE") + '">' + (active ? "⏸ Пауза" : "▶︎ Увімкнути") + "</button></td></tr>";
    }).join("");
    var acc = d.account;
    $("#mkBody").innerHTML =
      '<div class="toolbar"><div class="pills">' + periods + '</div><button class="btn btn--sm" data-ads-refresh>⟳ Оновити</button></div>' +
      (d.demo ? '<p class="notice">Це <b>демо-дані</b>: рекламний акаунт ще не підключено. Задайте META_AD_ACCOUNT_ID і токен з правом ads_read — і тут будуть ваші справжні цифри.</p>' : "") +
      (d.error ? '<p class="notice notice--bad">Meta не віддала дані: ' + esc(d.error) + "</p>" : "") +
      '<div class="stats stats--big">' +
        big(money(t.spend, cur), "витрачено", PERIOD[mk.period].toLowerCase(), "accent") +
        big(num(d.orders.count), "замовлень з Instagram / Facebook", uah(d.orders.revenue) + " виручки") +
        big(d.costPerOrder == null ? "—" : money(d.costPerOrder, cur), "реклама на 1 замовлення", d.roas == null ? "" : "окупність ×" + num(d.roas, 1)) +
        big(num(t.results), "повідомлень і заявок", t.messages ? num(t.messages) + " переписок у Direct" : "") +
      "</div>" +
      '<div class="stats">' +
        kpi(num(t.impressions), "покази", t.reach ? "охоплення " + num(t.reach) : "") +
        kpi(num(t.clicks), "кліки") +
        kpi(num(t.ctr, 2) + "%", "CTR — клікають з показів") +
        kpi(money(t.cpc, cur), "ціна кліку") +
      "</div>" +
      (acc ? '<p class="sub">Акаунт: <b>' + esc(acc.name) + "</b> · " + esc(acc.statusText) + (acc.balance ? " · до сплати " + money(acc.balance, cur) : "") +
        ' · дані на ' + esc(new Date(d.updatedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })) + " (оновлюються раз на 10 хв)</p>" : "") +
      '<section class="box"><h3>Кампанії</h3>' +
        (camps ? '<table class="table"><thead><tr><th>Кампанія</th><th>Бюджет</th><th>Витрачено</th><th>Кліки</th><th>Результати</th><th></th></tr></thead><tbody>' + camps + "</tbody></table>"
          : '<p class="sub">Кампаній немає.</p>') +
        '<p class="sub">Результати — переписки в Direct/Messenger, заявки й покупки, які рахує Meta. Паузу ставить лише власник.</p></section>';
  }

  // Сторінки
  function loadPages(refresh) {
    $("#mkBody").innerHTML = '<p class="sub">Перевіряю підключення…</p>';
    return api("/marketing/pages" + (refresh ? "?refresh=1" : "")).then(renderPages).catch(function (e) { toast(e.message, true); });
  }
  var PAGE_ICON = { FACEBOOK: "💙", INSTAGRAM: "📸", ADS: "📈" };
  var PAGE_KIND = { FACEBOOK: "Facebook-сторінка", INSTAGRAM: "Instagram", ADS: "Рекламний акаунт" };
  function renderPages(d) {
    var cards = d.items.map(function (p) {
      var checks = p.checks.map(function (c) {
        return '<li><i class="dot ' + (c.ok ? "dot--ok" : "dot--bad") + '"></i>' + esc(c.label) + (c.hint && !c.ok ? '<div class="sub">→ ' + esc(c.hint) + "</div>" : "") + "</li>";
      }).join("");
      var avatar = p.avatar ? '<img class="pg__ava" src="' + esc(p.avatar) + '" alt="">' : '<span class="pg__ava pg__ava--empty">' + PAGE_ICON[p.kind] + "</span>";
      var counters = [p.followers != null ? "<b>" + num(p.followers) + "</b> підписників" : "", p.posts != null ? "<b>" + num(p.posts) + "</b> публікацій" : ""].filter(Boolean).join(" · ");
      return '<section class="box pg">' +
        '<div class="pg__head">' + avatar + '<div><div class="sub">' + esc(PAGE_KIND[p.kind]) + ' <i class="dot ' + (p.ok ? "dot--ok" : "dot--bad") + '"></i></div>' +
        "<b>" + esc(p.name) + "</b>" + (p.handle ? ' <span class="sub">' + esc(p.handle) + "</span>" : "") + "</div></div>" +
        (counters ? '<p class="pg__nums">' + counters + "</p>" : "") +
        '<ul class="checks">' + checks + "</ul>" +
        (p.link ? '<a class="btn btn--sm" href="' + esc(p.link) + '" target="_blank" rel="noopener">Відкрити ↗</a>' : "") +
        "</section>";
    }).join("");
    $("#mkBody").innerHTML =
      '<div class="toolbar"><p class="sub" style="margin:0">Що підключено до CRM і чи все працює. Зелене — гаразд, червоне — підказка, що зробити.</p>' +
      '<button class="btn btn--sm" data-pages-refresh>⟳ Перевірити зараз</button></div>' +
      (d.demo ? '<p class="notice">Токен сторінки Meta ще не задано — показано приклад. Після підключення тут будуть ваші сторінки.</p>' : "") +
      '<div class="grid-3">' + cards + "</div>";
  }

  // Джерела замовлень (етап 7): звідки приходять замовлення й скільки коштує реклама
  var SRC_DAYS = { 7: "7 днів", 30: "30 днів", 90: "90 днів" };
  function loadSources() {
    var box = $("#mkBody");
    box.innerHTML = '<p class="sub">Рахую джерела…</p>';
    var period = mk.srcDays === 7 ? "7d" : "30d";
    return Promise.all([
      api("/marketing/sources?days=" + mk.srcDays),
      isOwner() ? api("/marketing/ads?period=" + period).catch(function () { return null; }) : Promise.resolve(null),
    ]).then(function (r) { renderSources(r[0], r[1]); }).catch(function (e) { toast(e.message, true); });
  }
  function renderSources(d, ads) {
    var pills = Object.keys(SRC_DAYS).map(function (k) {
      return '<button class="pill' + (String(mk.srcDays) === k ? " is-active" : "") + '" data-src-days="' + k + '">' + SRC_DAYS[k] + "</button>";
    }).join("");
    var total = d.rows.reduce(function (a, x) { return a + x.orders; }, 0);
    var meta = d.rows.filter(function (x) { return x.source === "INSTAGRAM" || x.source === "FACEBOOK"; });
    var metaOrders = meta.reduce(function (a, x) { return a + x.orders; }, 0);
    var metaRevenue = meta.reduce(function (a, x) { return a + x.revenue; }, 0);
    var spend = ads && ads.totals && !ads.demo ? ads.totals.spend : null;
    var cur = ads && ads.account ? ads.account.currency : "UAH";
    var rows = d.rows.map(function (x) {
      var isMeta = x.source === "INSTAGRAM" || x.source === "FACEBOOK";
      return "<tr><td>" + (SOURCE_ICON[x.source] || "") + " <b>" + esc(SOURCE[x.source] || x.source) + "</b></td>" +
        '<td class="num">' + x.orders + ' <span class="sub">' + (total ? Math.round((x.orders / total) * 100) : 0) + "%</span></td>" +
        '<td class="num">' + uah(x.sum) + "</td>" +
        '<td class="num">' + x.delivered + " · " + uah(x.revenue) + "</td>" +
        '<td class="num">' + (x.callbacks || "—") + "</td>" +
        '<td class="num">' + (isMeta && spend != null && metaOrders ? money(spend / metaOrders, cur) : "—") + "</td></tr>";
    }).join("");
    var camps = (d.campaigns || []).map(function (c) {
      return "<tr><td>" + (SOURCE_ICON[c.source] || "") + " " + esc(SOURCE[c.source] || c.source) + "</td><td><b>" + esc(c.campaign) + '</b></td><td class="num">' + c.orders + '</td><td class="num">' + uah(c.sum) + "</td></tr>";
    }).join("");
    $("#mkBody").innerHTML =
      '<div class="toolbar"><div class="pills">' + pills + "</div></div>" +
      '<div class="stats stats--big">' +
        '<div class="stat stat--big stat--accent"><b>' + total + "</b><span>замовлень за " + esc(SRC_DAYS[mk.srcDays]) + "</span></div>" +
        '<div class="stat stat--big"><b>' + (spend == null ? "—" : money(spend, cur)) + "</b><span>витрати на рекламу Meta</span>" +
          (mk.srcDays === 90 ? '<div class="sub">за 30 днів — Meta віддає не більше</div>' : "") + "</div>" +
        '<div class="stat stat--big"><b>' + metaOrders + "</b><span>замовлень з Instagram / Facebook</span><div class=\"sub\">викуплено на " + uah(metaRevenue) + "</div></div>" +
        '<div class="stat stat--big"><b>' + (spend != null && metaRevenue ? "×" + num(metaRevenue / spend, 1) : "—") + "</b><span>окупність реклами (викуп / витрати)</span></div>" +
      "</div>" +
      '<section class="box"><h3>Джерела</h3>' +
        (rows ? '<table class="table"><thead><tr><th>Джерело</th><th>Замовлень</th><th>Сума</th><th>Викуплено</th><th>📞 Передзвонити</th><th>Реклама на 1 замовл.</th></tr></thead><tbody>' + rows + "</tbody></table>"
          : '<p class="sub">Замовлень за цей період ще немає.</p>') +
        '<p class="sub">Джерело визначається за міткою посилання (utm_source=instagram / facebook / threads / tiktok / telegram), а без неї — «сайт». ' +
          "Додавайте мітку до посилань у біо й рекламі: <span class=\"mono\">https://stanleybrand.com.ua/go/?utm_source=instagram&amp;utm_campaign=…</span></p></section>" +
      '<section class="box"><h3>Кампанії (utm_campaign)</h3>' +
        (camps ? '<table class="table"><thead><tr><th>Джерело</th><th>Кампанія</th><th>Замовлень</th><th>Сума</th></tr></thead><tbody>' + camps + "</tbody></table>"
          : '<p class="sub">Замовлень із міткою utm_campaign ще не було.</p>') + "</section>";
  }

  // Threads (етап 7): статистика постів, спостерігач, пам'ять
  var TH_VIEW = { observer: "👀 Спостерігач", links: "🔗 Додати пост", memory: "🧠 Пам'ять Threads", posts: "📊 Наші пости" };
  var TC_STATUS = { DRAFT: ["Чекає ✅", "s-NEW"], APPROVED: ["У черзі на публікацію", "s-CONFIRMED"], PUBLISHING: ["Публікується", "s-SHIPPED"], PUBLISHED: ["Опубліковано", "s-DELIVERED"], REJECTED: ["Пропущено", "s-CANCELLED"], FAILED: ["Помилка", "s-REFUSED"] };
  function loadThreads() {
    var box = $("#mkBody");
    var pills = Object.keys(TH_VIEW).map(function (k) {
      return '<button class="pill' + (mk.th === k ? " is-active" : "") + '" data-th-view="' + k + '">' + esc(TH_VIEW[k]) + "</button>";
    }).join("");
    box.innerHTML = '<div class="toolbar"><div class="pills">' + pills + '</div></div><div id="thBody"><p class="sub">Завантажую…</p></div>';
    if (mk.th === "memory") return api("/threads/memory").then(renderMemory).catch(function (e) { toast(e.message, true); });
    if (mk.th === "posts") return loadThreadsPosts();
    if (mk.th === "links") return loadLinks();
    return Promise.all([api("/threads/observer"), api("/threads/auto").catch(function () { return null; })])
      .then(function (r) { renderObserver(r[0], r[1]); })
      .catch(function (e) { toast(e.message, true); });
  }

  // Етап 8: «Авто-відповіді під нашими постами»
  function autoBox(a) {
    if (!a) return "";
    var owner = isOwner();
    var recent = (a.recent || []).slice(0, 5).map(function (m) {
      return '<li><a href="#dialog-' + esc(m.conversationId) + '">' + esc(m.title || "Threads") + "</a> · " + esc(dt(m.createdAt)) + ' <span class="sub">' + esc(m.text.slice(0, 140)) + "</span></li>";
    }).join("");
    return '<section class="box" id="thAutoBox"><h3>🤖 Авто-відповіді під нашими постами</h3>' +
      '<label class="switch full"><input type="checkbox" data-th-auto' + (a.enabled ? " checked" : "") + (owner ? "" : " disabled") +
        "> ШІ сам відповідає на коментарі під нашими постами (у «Діалогах» — «ШІ (авто)»)</label>" +
      '<p class="sub">' + chip(a.enabled, a.enabled ? "увімкнено" : "вимкнено") + " " + chip(a.connected, a.connected ? "Threads підключено" : "Threads не підключено") +
        " Сьогодні: <b>" + num(a.today) + " / " + num(a.cap) + "</b> · чекають менеджера: <b>" + num(a.handoffs) + "</b></p>" +
      '<p class="sub">Лише під нашими постами; ≤ 100 на добу, ≥ 60 с між відповідями (+ випадкова пауза), одна відповідь на коментар, ≤ 500 символів; ' +
        "посилання — лише stanleybrand.com.ua (з міткою utm_source=threads) або @StanSmayBot; ціни — лише з каталогу; без персональних даних і повторів. " +
        "Скарга, негатив, проблема із замовленням чи доставкою, повернення, лайка, спам або сумнів ШІ — не надсилаємо: чернетка «потрібен менеджер» + повідомлення адмінам у Telegram. " +
        "Вимкнути — цей перемикач (власник) або «⛔ Зупинити все» (будь-хто).</p>" +
      (recent ? "<ul class=\"sub\">" + recent + "</ul>" : "") + "</section>";
  }

  // Етап 8: пости за посиланням
  var TL_STATUS = { WAITING_TEXT: ["Чекає текст поста", "s-NEW"], DRAFTED: ["Є варіанти", "s-CONFIRMED"], USED: ["Використано", "s-DELIVERED"], SKIPPED: ["Не коментуємо", "s-CANCELLED"] };
  function loadLinks() {
    return api("/threads/links").then(renderLinks).catch(function (e) { toast(e.message, true); });
  }
  function linkCard(l) {
    var st = TL_STATUS[l.status] || [l.status, "s-CANCELLED"];
    var drafts = (l.drafts || []).map(function (d, i) {
      return '<div class="thl__draft' + (l.usedDraft === i ? " is-used" : "") + '" data-thl-i="' + i + '"><p class="tc__text">' + esc(d.text) + "</p>" +
        (d.why ? '<div class="sub">' + esc(d.why) + "</div>" : "") +
        '<div class="row-inline" data-write><button class="btn btn--sm btn--primary" data-thl="copy">📋 Скопіювати + відкрити пост</button>' +
        (l.capability && l.capability.canSend ? '<button class="btn btn--sm" data-thl="send">🚀 Відправити</button>' : "") +
        (l.usedDraft === i ? ' <span class="tag tag--ok">використано' + (l.usedVia === "send" ? " (API)" : l.usedVia === "telegram" ? " (Telegram)" : "") + "</span>" : "") + "</div></div>";
    }).join("");
    var waiting = l.status === "WAITING_TEXT"
      ? '<label class="field">Текст поста (скопіюйте з Threads)<textarea class="inp" rows="3" maxlength="3000" data-thl-text></textarea></label>' +
        '<div class="row-inline" data-write><button class="btn btn--sm btn--primary" data-thl="text">Зберегти текст і підготувати коментарі</button></div>'
      : "";
    return '<article class="box thl" data-thl-id="' + esc(l.id) + '" data-thl-url="' + esc(l.url) + '">' +
      '<div class="tc__head"><span class="badge ' + st[1] + '">' + esc(st[0]) + "</span> <b>" + esc(l.username ? "@" + l.username : "пост") + "</b> " +
        '<a href="' + esc(l.url) + '" target="_blank" rel="noopener">відкрити ↗</a> <span class="sub">' + esc(dt(l.createdAt)) + (l.learned ? " · 🧠 прийомів: " + l.learned : "") + "</span></div>" +
      (l.text ? '<p class="sub">' + esc(l.text.slice(0, 280)) + "</p>" : "") +
      (l.skipReason ? '<p class="sub">Причина: ' + esc(l.skipReason) + "</p>" : "") +
      (l.error ? '<p class="cp__err">' + esc(l.error) + "</p>" : "") +
      waiting +
      (drafts ? '<div class="thl__drafts">' + drafts + "</div>" : "") +
      (l.capability && !l.capability.canSend && l.capability.reason && drafts ? '<p class="sub">«Відправити» недоступне: ' + esc(l.capability.reason) + "</p>" : "") +
      '<div class="row-inline" data-write><input class="inp" maxlength="600" placeholder="Крутий коментар під цим постом — вивчу прийом" data-thl-strong>' +
        '<button class="btn btn--sm" data-thl="strong">🧠 Додати</button></div>' +
      "</article>";
  }
  function renderLinks(d) {
    var items = (d.items || []).map(linkCard).join("");
    $("#thBody").innerHTML =
      '<form class="box" id="thLinkForm"><h3>🔗 Додати пост</h3>' +
        '<p class="sub">Без дозволу threads_keyword_search спостерігач не бачить чужих постів. Тож надсилайте пости самі: тут або боту в особисті (лише адміни) — посилання threads.com / threads.net. ' +
          "Сервер не читає сайт Threads і не публікує через браузер. Показ поста — через офіційний oEmbed; Meta дозволяє його лише для показу, тому текст для ШІ вставте самі.</p>" +
        '<label class="field">Посилання на пост<input class="inp" name="url" placeholder="https://www.threads.com/@нік/post/…" required></label>' +
        '<div class="row-inline"><button class="btn btn--sm" type="button" data-thl-preview>👁 Показати пост</button></div>' +
        '<div id="thlPreview"></div>' +
        '<label class="field">Текст поста (скопіюйте з Threads)<textarea class="inp" name="text" rows="3" maxlength="3000"></textarea></label>' +
        '<label class="field">Круті коментарі під постом (кожен — окремим абзацом; необов\'язково)<textarea class="inp" name="strong" rows="3" maxlength="4000"></textarea></label>' +
        '<div class="row-inline" data-write><button class="btn btn--primary btn--sm" type="submit">Додати й підготувати коментарі</button></div>' +
        '<p class="sub">ШІ вивчить прийоми (у «Пам\'ять Threads»), напише 1–3 варіанти без посилань і продажу. «Скопіювати + відкрити пост» — скопіює текст і відкриє пост: вставте й опублікуйте в застосунку. ' +
          "«Відправити» з'явиться лише якщо API Threads дозволяє відповісти на цей пост.</p>" +
      "</form>" +
      (d.connected ? "" : '<p class="notice">Threads не підключено — «Відправити» недоступне, але копіювати можна.</p>') +
      '<h2 class="h">Пости</h2>' + (items ? '<div class="tcs">' + items + "</div>" : '<p class="sub">Ще нічого не додано.</p>');
  }
  function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).catch(function () {}); return; }
    } catch (e) { /* далі — запасний спосіб */ }
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e) { /* ігноруємо */ }
    document.body.removeChild(ta);
  }
  function showPreview(url) {
    var box = $("#thlPreview");
    if (!box) return;
    box.innerHTML = '<p class="sub">Завантажую…</p>';
    api("/threads/links/preview?url=" + encodeURIComponent(url)).then(function (r) {
      if (!r.shown) { box.innerHTML = '<p class="notice">' + esc(r.error) + (r.url ? ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">Відкрити пост ↗</a>' : "") + "</p>"; return; }
      var frame = document.createElement("iframe");
      frame.className = "thl__preview";
      frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.srcdoc = '<!doctype html><meta charset="utf-8"><base target="_blank"><body style="margin:0;font:14px system-ui">' + r.html + "</body>";
      box.innerHTML = "";
      box.appendChild(frame);
    }).catch(function (e) { box.innerHTML = '<p class="notice">' + esc(e.message) + "</p>"; });
  }
  $("#tab-marketing").addEventListener("change", function (e) {
    var t = e.target.closest("[data-th-auto]");
    if (!t) return;
    var on = t.checked;
    api("/threads/auto", { method: "PATCH", body: { enabled: on } })
      .then(function () { toast(on ? "Авто-відповіді увімкнено" : "Авто-відповіді вимкнено"); loadThreads(); })
      .catch(function (ex) { t.checked = !on; toast(ex.message, true); });
  });
  $("#tab-marketing").addEventListener("submit", function (e) {
    if (e.target.id !== "thLinkForm") return;
    e.preventDefault();
    var f = e.target, btn = f.querySelector("[type=submit]");
    btn.disabled = true;
    api("/threads/links", { method: "POST", body: { url: f.url.value.trim(), text: f.text.value.trim() || undefined, strong: f.strong.value.trim() || undefined } })
      .then(function (r) {
        var l = r.link;
        toast(l.status === "DRAFTED" ? "Готово: варіантів " + (l.drafts || []).length : l.status === "WAITING_TEXT" ? "Додано — вставте текст поста" : l.status === "SKIPPED" ? "Цей пост не коментуємо: " + (l.skipReason || "") : "Додано");
        loadLinks();
      })
      .catch(function (ex) { btn.disabled = false; toast(ex.message, true); });
  });
  function loadThreadsPosts(refresh) {
    return api("/threads/insights" + (refresh ? "?refresh=1" : "")).then(function (d) {
      var rows = d.posts.map(function (p) {
        return "<tr><td>" + (p.permalink ? '<a href="' + esc(p.permalink) + '" target="_blank" rel="noopener">' + esc(p.text || "(без тексту)") + " ↗</a>" : esc(p.text)) +
          '<div class="sub">' + esc(p.timestamp ? dt(p.timestamp) : "") + "</div></td>" +
          '<td class="num">' + num(p.views) + '</td><td class="num">' + num(p.likes) + '</td><td class="num">' + num(p.replies) + '</td><td class="num">' + num(p.reposts + p.quotes) + "</td></tr>";
      }).join("");
      $("#thBody").innerHTML =
        (!d.connected ? '<p class="notice">Threads не підключено. Налаштування → Threads → «Підключити Threads».</p>' : "") +
        (d.error ? '<p class="notice notice--bad">' + esc(d.error) + "</p>" : "") +
        '<section class="box"><h3>Наші пости в Threads</h3>' +
          (rows ? '<table class="table"><thead><tr><th>Пост</th><th>Перегляди</th><th>Лайки</th><th>Відповіді</th><th>Репости й цитати</th></tr></thead><tbody>' + rows + "</tbody></table>"
            : '<p class="sub">Постів ще немає.</p>') +
          '<button class="btn btn--sm" data-th-refresh>⟳ Оновити</button> <span class="sub">Дані оновлюються раз на 15 хв.</span></section>';
    }).catch(function (e) { toast(e.message, true); });
  }
  function commentCard(c, kind) {
    var st = TC_STATUS[c.status] || [c.status, "s-CANCELLED"];
    var target = '<div class="tc__target"><b>@' + esc(c.targetUsername || "?") + "</b> " +
      (c.targetLink ? '<a href="' + esc(c.targetLink) + '" target="_blank" rel="noopener">відкрити ↗</a>' : "") +
      '<p class="sub">' + esc((c.targetText || "").slice(0, 280)) + "</p></div>";
    var body = kind === "queue"
      ? '<textarea class="inp" rows="3" maxlength="500" data-tc-text>' + esc(c.text) + "</textarea>" +
        '<div class="row-inline" data-write><button class="btn btn--sm btn--primary" data-tc="approve">✅ Опублікувати</button>' +
        '<button class="btn btn--sm" data-tc="edit">✏️ Зберегти правку</button>' +
        '<button class="btn btn--sm btn--ghost" data-tc="reject">❌ Пропустити</button></div>'
      : '<p class="tc__text">' + esc(c.text) + "</p>";
    var foot = kind === "published"
      ? '<div class="sub">' + esc(dt(c.publishedAt)) + " · ❤️ " + num(c.likes) + " · 💬 " + num(c.replies) +
        (c.permalink ? ' · <a href="' + esc(c.permalink) + '" target="_blank" rel="noopener">наш коментар ↗</a>' : "") + "</div>"
      : '<div class="sub">' + esc(c.lang || "") + (c.createdBy === "ai" ? " · текст ІІ" : "") + (c.approvedBy ? " · підтвердив " + esc(c.approvedBy) : "") + "</div>";
    return '<article class="box tc" data-tc-id="' + esc(c.id) + '"><div class="tc__head"><span class="badge ' + st[1] + '">' + esc(st[0]) + "</span></div>" +
      target + (c.error ? '<p class="cp__err">' + esc(c.error) + "</p>" : "") + body + foot + "</article>";
  }
  function renderObserver(d, auto) {
    var s = d.settings, owner = isOwner(), dis = owner ? "" : " disabled";
    var L = d.limits || {};
    var limits = [];
    if (L.searchOwnOnly) limits.push("Пошук Threads повертає лише наші власні пости: у застосунку Meta немає схваленого дозволу threads_keyword_search (потрібен App Review). Поки його немає, спостерігач не бачить чужих постів.");
    if (L.searchBlocked) limits.push("Meta відхилила пошук за ключовими словами (немає дозволу threads_keyword_search).");
    if (L.repliesBlocked) limits.push("Відповіді під чужими постами API не віддає — вчимося лише з самих постів і з метрик наших коментарів.");
    if (L.noLikeCounts) limits.push("API не показує лайки чужих коментарів — «круті» відповіді визначаються за місцем у видачі TOP і тим, що під ними розгорілась розмова.");
    var skipped = (d.skipped || []).map(function (x) { return '<span class="tag">' + esc(x.reason) + " · " + x.count + "</span>"; }).join(" ");
    var queue = d.drafts.map(function (c) { return commentCard(c, "queue"); }).join("");
    var approved = d.approved.map(function (c) { return commentCard(c, "approved"); }).join("");
    var published = d.published.map(function (c) { return commentCard(c, "published"); }).join("");
    $("#thBody").innerHTML =
      '<div class="stats stats--big">' +
        '<div class="stat stat--big' + (s.enabled ? " stat--accent" : "") + '"><b>' + (s.enabled ? "Увімкнено" : "Вимкнено") + "</b><span>спостерігач · " +
          (s.mode === "auto" ? "публікує сам" : "з підтвердженням") + "</span></div>" +
        kpi(d.today.published + " / " + d.today.cap, "коментарів сьогодні (ліміт)") +
        kpi(d.drafts.length, "чекають ✅") +
        kpi(d.today.observed, "постів знайдено за добу") +
        kpi(d.insightsEnabled, "записів у пам'яті") +
      "</div>" +
      '<p class="sub">' + chip(d.connected, d.connected ? "Threads підключено" : "Threads не підключено (Налаштування → Threads)") + " " +
        chip(d.ai, d.ai ? "коментарі пише ІІ" : "ІІ не підключено — чернеток не буде") + "</p>" +
      (limits.length ? '<div class="notice"><b>Обмеження Threads API:</b><ul>' + limits.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" +
        (L.searchOwnOnly || L.searchBlocked ? '<p>Поки немає дозволу — надсилайте пости самі: вкладка «🔗 Додати пост» або посилання боту в особисті.</p>' : "") + "</div>" : "") +
      autoBox(auto) +
      '<div class="grid-2">' +
      '<form class="box" id="thObsForm"><h3>Налаштування' + (owner ? "" : " · змінює власник") + "</h3>" +
        '<label class="switch full"><input type="checkbox" name="enabled"' + (s.enabled ? " checked" : "") + dis + "> Спостерігач увімкнено — шукає пости на наші теми й готує коментарі</label>" +
        '<div class="grid2">' +
          '<label class="field">Режим<select class="inp" name="mode"' + dis + '><option value="approve"' + (s.mode === "approve" ? " selected" : "") + ">З підтвердженням (✅ тут і в Telegram)</option>" +
            '<option value="auto"' + (s.mode === "auto" ? " selected" : "") + ">Авто — публікує сам (обережно)</option></select></label>" +
          '<label class="field">Коментарів на день (макс. 50)<input class="inp inp--num" type="number" min="1" max="50" name="dailyCap" value="' + s.dailyCap + '"' + dis + "></label>" +
          '<label class="field">Шукати кожні, хв<input class="inp inp--num" type="number" min="15" max="240" name="everyMin" value="' + s.everyMin + '"' + dis + "></label>" +
        "</div>" +
        '<label class="field">Теми (через кому)<textarea class="inp" name="topics" rows="3"' + dis + ">" + esc(s.topics.join(", ")) + "</textarea></label>" +
        '<label class="field">Конкуренти — їх пропускаємо (через кому, без @)<input class="inp" name="competitors" value="' + esc(s.competitors.join(", ")) + '"' + dis + "></label>" +
        '<p class="sub">Запобіжники: не частіше ніж раз на 3 хв (з випадковою паузою), лише 9:00–22:00 за Києвом, одному автору — раз на 7 днів, в одній гілці — один раз, ' +
          "пости старші за 48 год, чутливі теми (здоров'я, політика, війна, трагедії), негатив, діти й конкуренти — пропускаємо. Без посилань і нав'язливого продажу.</p>" +
        '<div class="row-inline">' + (owner ? '<button class="btn btn--primary btn--sm" type="submit">Зберегти</button><button class="btn btn--sm" type="button" data-th-run>🔎 Знайти зараз</button>' : "") +
          '<button class="btn btn--sm btn--danger" type="button" data-th-stop data-write>⛔ Зупинити все</button></div>' +
      "</form>" +
      '<section class="box"><h3>Чому пропускаємо (7 днів)</h3>' + (skipped || '<p class="sub">Поки нічого.</p>') + "</section>" +
      "</div>" +
      '<h2 class="h">Чекають підтвердження</h2>' + (queue ? '<div class="tcs">' + queue + "</div>" : '<p class="sub">Немає чернеток.</p>') +
      (approved ? '<h2 class="h">У черзі на публікацію</h2><div class="tcs">' + approved + "</div>" : "") +
      '<h2 class="h">Опубліковані коментарі</h2>' + (published ? '<div class="tcs">' + published + "</div>" : '<p class="sub">Ще нічого не опубліковано.</p>');
  }
  function renderMemory(d) {
    var rows = d.items.map(function (x) {
      return '<article class="box mem' + (x.enabled ? "" : " mem--off") + '" data-mem="' + esc(x.id) + '">' +
        '<div class="row-inline"><label class="switch"><input type="checkbox" data-mem-toggle' + (x.enabled ? " checked" : "") + "> використовувати</label>" +
          '<span class="sub">оцінка ' + num(x.score, 2) + " · використано " + x.uses + " · джерел " + x.sources + "</span></div>" +
        '<label class="field">Прийом<input class="inp" name="pattern" maxlength="120" value="' + esc(x.pattern) + '"></label>' +
        '<label class="field">Чому працює<textarea class="inp" name="why" rows="2" maxlength="600">' + esc(x.why) + "</textarea></label>" +
        '<label class="field">Приклад (переказ)<input class="inp" name="example" maxlength="160" value="' + esc(x.example || "") + '"></label>' +
        '<label class="field">Теги<input class="inp" name="tags" value="' + esc((x.tags || []).join(", ")) + '"></label>' +
        '<div class="row-inline" data-write><button class="btn btn--sm btn--primary" data-mem-save>Зберегти</button><button class="btn btn--sm btn--ghost btn--danger" data-mem-del>Видалити</button></div>' +
        "</article>";
    }).join("");
    $("#thBody").innerHTML =
      '<p class="sub">Щогодини ІІ переглядає найкращі відповіді під знайденими постами й записує, <b>чому</b> вони спрацювали. Коментарі пишуться з опорою на ці записи; ' +
        "оцінка росте, коли наші коментарі отримують лайки й відповіді. Вимкніть запис, якщо прийом вам не подобається.</p>" +
      (rows ? '<div class="mems">' + rows + "</div>" : '<p class="sub">Пам\'ять ще порожня — з\'явиться після першого аналізу.</p>');
  }

  // Автопілот
  function loadAutopilot() {
    return api("/marketing/autopilot").then(renderAutopilot).catch(function (e) { toast(e.message, true); });
  }
  function contentCard(p, history) {
    var img = p.imageUrl ? '<img class="cp__img cp__img--' + p.kind.toLowerCase() + '" src="' + esc(p.imageUrl) + '" alt="" loading="lazy">' : '<div class="cp__img cp__img--empty">' + (p.channels && p.channels.every(function (c) { return c === "THREADS"; }) ? "лише текст (Threads)" : "немає картинки") + "</div>";
    var ids = p.externalIds || {};
    var links = Object.keys(ids).map(function (ch) {
      var r = ids[ch] || {};
      var label = CH_NAME[ch] || ch;
      if (r.mock) return '<span class="tag">' + esc(label) + ": тест</span>";
      return r.permalink ? '<a class="tag tag--ok" href="' + esc(r.permalink) + '" target="_blank" rel="noopener">' + esc(label) + " ↗</a>" : '<span class="tag tag--ok">' + esc(label) + " ✓</span>";
    }).join("");
    var btns = history ? "" :
      '<div class="cp__btns" data-write>' +
        (p.status === "DRAFT" || p.status === "FAILED" ? '<button class="btn btn--sm btn--primary" data-c="approve">✅ Підтвердити</button>' : "") +
        '<button class="btn btn--sm" data-c="publish">🚀 Зараз</button>' +
        '<button class="btn btn--sm" data-c="regenerate">🔄 Інший варіант</button>' +
        '<button class="btn btn--sm" data-c="time">🕒 Час</button>' +
        '<button class="btn btn--sm btn--ghost" data-c="reject">Пропустити</button>' +
        '<button class="btn btn--sm btn--ghost btn--danger" data-c="delete">Видалити</button>' +
      "</div>";
    return '<article class="cp" data-content="' + esc(p.id) + '">' + img +
      '<div class="cp__body">' +
        '<div class="cp__meta"><b>' + C_KIND[p.kind] + '</b> <span class="badge ' + C_TONE[p.status] + '">' + esc(C_STATUS[p.status]) + "</span></div>" +
        '<div class="sub">' + esc(history ? (p.publishedAt ? "вийшло " + when(p.publishedAt) : "") : when(p.scheduledAt)) + " · " + esc((p.channels || []).map(function (c) { return CH_NAME[c] || c; }).join(" + ")) +
          (p.createdBy === "ai" ? " · текст ІІ" : p.createdBy === "template" ? " · шаблон" : "") + "</div>" +
        (links ? '<div class="cp__links">' + links + "</div>" : "") +
        (p.error ? '<p class="cp__err">' + esc(p.error) + "</p>" : "") +
        (history ? '<p class="cp__cap">' + esc(p.caption) + "</p>" : '<textarea class="inp cp__cap" rows="5" maxlength="2200" data-cap>' + esc(p.caption) + "</textarea>") +
        ((p.channels || []).indexOf("THREADS") >= 0 && p.threadsCaption != null
          ? (history ? '<p class="cp__cap sub">🧵 ' + esc(p.threadsCaption) + "</p>"
            : '<label class="sub">🧵 Текст для Threads (до 500 символів)<textarea class="inp cp__cap" rows="3" maxlength="500" data-th-cap>' + esc(p.threadsCaption) + "</textarea></label>")
          : "") +
        btns +
      "</div></article>";
  }
  function renderAutopilot(d) {
    var s = d.settings, o = d.overview;
    var owner = isOwner();
    var dis = owner ? "" : " disabled";
    var hours = function (name, v, from) {
      var opts = "";
      for (var h = from ? 0 : 1; h <= (from ? 23 : 24); h++) opts += '<option value="' + h + '"' + (h === v ? " selected" : "") + ">" + (h < 10 ? "0" : "") + h + ":00</option>";
      return '<select class="inp inp--num" name="' + name + '"' + dis + ">" + opts + "</select>";
    };
    var ch = function (c) { return '<label class="switch"><input type="checkbox" name="ch" value="' + c + '"' + (s["autopilot.channels"].indexOf(c) >= 0 ? " checked" : "") + dis + "> " + CH_NAME[c] + "</label>"; };
    var queue = d.queue.map(function (p) { return contentCard(p, false); }).join("");
    var hist = d.history.map(function (p) { return contentCard(p, true); }).join("");
    $("#mkBody").innerHTML =
      '<div class="stats stats--big">' +
        '<div class="stat stat--big' + (s["autopilot.enabled"] ? " stat--accent" : "") + '"><b>' + (s["autopilot.enabled"] ? "Увімкнено" : "Вимкнено") + "</b><span>автопілот · " +
          (s["autopilot.mode"] === "auto" ? "публікує сам" : "з підтвердженням") + "</span></div>" +
        kpi(o.awaiting, "чекають підтвердження") + kpi(o.scheduled, "заплановано") + kpi(o.publishedToday, "опубліковано сьогодні", o.failed ? o.failed + " з помилкою" : "") +
      "</div>" +
      '<p class="sub">' + chip(d.live.publish, d.live.publish ? "публікує в Instagram / Facebook" : "тестовий режим: публікація лише в CRM (немає токена сторінки)") + " " +
        chip(d.live.ai, d.live.ai ? "тексти пише ІІ" : "тексти за шаблоном (ІІ не підключено)") +
        (s["autopilot.threads"] ? " " + chip(d.live.threads, d.live.threads ? "публікує в Threads" : "Threads не підключено — пост піде лише в CRM") : "") + "</p>" +
      '<div class="grid-2">' +
      '<form class="box" id="apForm"><h3>Налаштування' + (owner ? "" : " · змінює власник") + "</h3>" +
        '<label class="switch full"><input type="checkbox" name="enabled"' + (s["autopilot.enabled"] ? " checked" : "") + dis + "> Автопілот увімкнено — сам готує сторіс і пости на 2 дні вперед</label>" +
        '<div class="grid2">' +
          '<label class="field">Режим<select class="inp" name="mode"' + dis + '><option value="approve"' + (s["autopilot.mode"] === "approve" ? " selected" : "") + ">З підтвердженням (кнопки в Telegram і тут)</option>" +
            '<option value="auto"' + (s["autopilot.mode"] === "auto" ? " selected" : "") + ">Повністю сам</option></select></label>" +
          '<label class="field">Сторіс на день<input class="inp inp--num" type="number" min="0" max="10" name="spd" value="' + s["autopilot.storiesPerDay"] + '"' + dis + "></label>" +
          '<label class="field">Постів на тиждень<input class="inp inp--num" type="number" min="0" max="21" name="ppw" value="' + s["autopilot.postsPerWeek"] + '"' + dis + "></label>" +
          '<label class="field">Публікувати з … до …<span class="hours">' + hours("from", s["autopilot.hourFrom"], true) + "<span>—</span>" + hours("to", s["autopilot.hourTo"], false) + "</span></label>" +
        "</div>" +
        '<div class="row-inline">' + ch("INSTAGRAM") + ch("FACEBOOK") +
          '<label class="switch" title="Лише пости: текст до 500 символів у стилі Threads"><input type="checkbox" name="threads"' + (s["autopilot.threads"] ? " checked" : "") + dis + "> Threads (пости)</label></div>" +
        '<label class="field">Вказівки для ІІ: тон, акції, про що писати' +
          '<textarea class="inp" name="notes" rows="3" maxlength="2000"' + dis + ' placeholder="Напр.: до неділі −10% на Quencher 40oz; більше про IceFlow; без слова «дешево».">' + esc(s["autopilot.notes"]) + "</textarea></label>" +
        (owner ? '<button class="btn btn--primary btn--sm" type="submit">Зберегти</button>' : "") +
      "</form>" +
      '<section class="box"><h3>Згенерувати зараз</h3>' +
        '<p class="sub">ІІ візьме товар (акції й хіти — першими), напише текст і зробить картинку. Публікація чекатиме вашого підтвердження.</p>' +
        '<label class="field">Товар<select class="inp" id="genSku"><option value="">Автоматично</option></select></label>' +
        '<details class="gen-own"' + (mk.genMedia ? " open" : "") + '><summary>Свій текст / фото з медіатеки</summary>' +
          '<label class="field">Свій підпис (ІІ не переписує)<textarea class="inp" id="genText" rows="3" maxlength="2200" placeholder="Ваш текст поста. Порожньо — текст напише ІІ."></textarea></label>' +
          '<label class="field">Фото з медіатеки (№)<input class="inp inp--num" id="genMedia" value="' + esc(mk.genMedia || "") + '" placeholder="напр. 12 — див. «Медіа»"></label>' +
          '<label class="switch"><input type="checkbox" id="genThreads"> Лише Threads (без фото — пост лише з текстом)</label>' +
        "</details>" +
        '<div class="row-inline" data-write><button class="btn btn--primary btn--sm" data-gen="STORY">+ Сторіс</button><button class="btn btn--primary btn--sm" data-gen="POST">+ Пост</button></div>' +
        '<p class="sub">Сторіс 1080×1920, пост 1080×1350. Кнопки ✅ / 🔄 / ❌ приходять у Telegram-групи з галочкою «Контент» (або в групи замовлень).</p>' +
      "</section></div>" +
      '<h2 class="h">Черга</h2>' + (queue ? '<div class="cps">' + queue + "</div>" : '<p class="sub">Черга порожня. Увімкніть автопілот або натисніть «+ Сторіс».</p>') +
      '<h2 class="h">Історія</h2>' + (hist ? '<div class="cps">' + hist + "</div>" : '<p class="sub">Ще нічого не опубліковано.</p>');
    fillProducts();
  }
  function fillProducts() {
    var sel = $("#genSku");
    if (!sel) return;
    var put = function (items) {
      sel.innerHTML = '<option value="">Автоматично (акції й хіти)</option>' + items.filter(function (p) { return p.isActive && p.inStock; }).map(function (p) {
        return '<option value="' + esc(p.sku) + '">' + esc(p.name) + " — " + uah(p.price) + "</option>";
      }).join("");
    };
    if (mk.products) return put(mk.products);
    api("/products?filter=all").then(function (d) { mk.products = d.items; put(d.items); }).catch(function () {});
  }

  $("#tab-marketing").addEventListener("click", function (e) {
    var t;
    if ((t = e.target.closest("[data-period]"))) { mk.period = t.dataset.period; loadAds(); return; }
    if (e.target.closest("[data-ads-refresh]")) { loadAds(true).then(function () { toast("Оновлено"); }); return; }
    if (e.target.closest("[data-pages-refresh]")) { loadPages(true); return; }
    if ((t = e.target.closest("[data-src-days]"))) { mk.srcDays = Number(t.dataset.srcDays); loadSources(); return; }
    if ((t = e.target.closest("[data-th-view]"))) { mk.th = t.dataset.thView; loadThreads(); return; }
    if (e.target.closest("[data-th-refresh]")) { loadThreadsPosts(true); return; }
    if ((t = e.target.closest("[data-th-stop]"))) {
      if (!confirm("Зупинити все в Threads? Спостерігач і авто-відповіді під нашими постами вимкнуться — нічого не публікуватиметься, доки власник не ввімкне знову.")) return;
      api("/threads/observer/stop", { method: "POST" }).then(function () { toast("Зупинено: спостерігач і авто-відповіді"); loadThreads(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (e.target.closest("[data-thl-preview]")) {
      var uf = $("#thLinkForm");
      if (uf && uf.url.value.trim()) showPreview(uf.url.value.trim());
      return;
    }
    if ((t = e.target.closest("[data-thl]"))) {
      var card = t.closest("[data-thl-id]"), lid = card.dataset.thlId, act = t.dataset.thl;
      var di = t.closest("[data-thl-i]");
      var idx = di ? Number(di.dataset.thlI) : 0;
      if (act === "copy") {
        // Копіюємо й відкриваємо в тому самому натисканні (інакше браузер заблокує вікно).
        copyText(di.querySelector(".tc__text").textContent);
        window.open(card.dataset.thlUrl, "_blank", "noopener");
        api("/threads/links/" + lid + "/used", { method: "POST", body: { draft: idx } })
          .then(function () { toast("Скопійовано — вставте в Threads і опублікуйте"); loadLinks(); })
          .catch(function (ex) { toast(ex.message, true); });
        return;
      }
      t.disabled = true;
      var req2 = act === "send" ? api("/threads/links/" + lid + "/send", { method: "POST", body: { draft: idx } })
        : act === "text" ? api("/threads/links/" + lid + "/text", { method: "POST", body: { text: card.querySelector("[data-thl-text]").value.trim() } })
        : api("/threads/links/" + lid + "/strong", { method: "POST", body: { text: card.querySelector("[data-thl-strong]").value.trim() } });
      req2.then(function (r) {
        toast(act === "send" ? (r.comment && r.comment.status === "PUBLISHED" ? "Опубліковано в Threads" : "У черзі — вийде з урахуванням лімітів")
          : act === "strong" ? "Запам'ятав. Прийомів: " + (r.learned || 0) : "Готово");
        loadLinks();
      }).catch(function (ex) { t.disabled = false; toast(ex.message, true); });
      return;
    }
    if ((t = e.target.closest("[data-th-run]"))) {
      t.disabled = true;
      api("/threads/observer/run", { method: "POST" })
        .then(function (r) { toast("Знайдено постів: " + r.found + ", чернеток: " + r.drafted); loadThreads(); })
        .catch(function (ex) { t.disabled = false; toast(ex.message, true); });
      return;
    }
    if ((t = e.target.closest("[data-tc]"))) {
      var tc = t.closest("[data-tc-id]"), tid = tc.dataset.tcId, tact = t.dataset.tc;
      var txt = (tc.querySelector("[data-tc-text]") || {}).value;
      t.disabled = true;
      var req = tact === "edit" ? api("/threads/comments/" + tid, { method: "PATCH", body: { text: txt } })
        : tact === "approve" ? api("/threads/comments/" + tid + "/approve", { method: "POST", body: txt ? { text: txt } : {} })
        : api("/threads/comments/" + tid + "/reject", { method: "POST" });
      req.then(function () { toast({ edit: "Збережено", approve: "Підтверджено — вийде з дотриманням лімітів", reject: "Пропущено" }[tact]); loadThreads(); })
        .catch(function (ex) { t.disabled = false; toast(ex.message, true); });
      return;
    }
    if ((t = e.target.closest("[data-mem-save],[data-mem-del],[data-mem-toggle]"))) {
      var mem = t.closest("[data-mem]"), mid = mem.dataset.mem;
      if (t.hasAttribute("data-mem-del")) {
        if (!confirm("Видалити цей запис пам'яті?")) return;
        api("/threads/memory/" + mid, { method: "DELETE" }).then(function () { toast("Видалено"); loadThreads(); }).catch(function (ex) { toast(ex.message, true); });
        return;
      }
      var body = t.hasAttribute("data-mem-toggle") ? { enabled: t.checked } : {
        pattern: mem.querySelector("[name=pattern]").value,
        why: mem.querySelector("[name=why]").value,
        example: mem.querySelector("[name=example]").value,
        tags: mem.querySelector("[name=tags]").value.split(",").map(function (x) { return x.trim(); }).filter(Boolean),
      };
      api("/threads/memory/" + mid, { method: "PATCH", body: body })
        .then(function () { toast("Збережено"); mem.classList.toggle("mem--off", body.enabled === false); })
        .catch(function (ex) { toast(ex.message, true); if (body.enabled !== undefined) t.checked = !t.checked; });
      return;
    }
    if ((t = e.target.closest("[data-camp-status]"))) {
      var id = t.closest("[data-camp]").dataset.camp, st = t.dataset.campStatus;
      if (st === "PAUSED" && !confirm("Поставити кампанію на паузу? Реклама перестане показуватись.")) return;
      t.disabled = true;
      api("/marketing/ads/campaigns/" + encodeURIComponent(id) + "/status", { method: "POST", body: { status: st } })
        .then(function () { toast(st === "PAUSED" ? "Кампанію поставлено на паузу" : "Кампанію увімкнено"); loadAds(true); })
        .catch(function (ex) { t.disabled = false; toast(ex.message, true); });
      return;
    }
    if ((t = e.target.closest("[data-gen]"))) {
      t.disabled = true;
      var label = t.textContent;
      t.textContent = "Готую…";
      var genBody = { kind: t.dataset.gen, sku: ($("#genSku") || {}).value || null };
      var gt = ($("#genText") || {}).value, gm = ($("#genMedia") || {}).value;
      if (gt && gt.trim()) genBody.text = gt.trim();
      if (gm && /^\d+$/.test(gm.trim())) genBody.mediaId = gm.trim();
      if ($("#genThreads") && $("#genThreads").checked) genBody.channels = ["THREADS"];
      api("/marketing/content", { method: "POST", body: genBody })
        .then(function () { mk.genMedia = null; toast("Готово — дивіться в черзі"); loadAutopilot(); })
        .catch(function (ex) { toast(ex.message, true); t.disabled = false; t.textContent = label; });
      return;
    }
    if ((t = e.target.closest("[data-c]"))) {
      var card = t.closest("[data-content]"), cid = card.dataset.content, act = t.dataset.c;
      var done = function (msg) { return function () { toast(msg); loadAutopilot(); }; };
      var fail = function (ex) { t.disabled = false; toast(ex.message, true); };
      if (act === "delete") {
        if (!confirm("Видалити цю публікацію?")) return;
        return api("/marketing/content/" + cid, { method: "DELETE" }).then(done("Видалено")).catch(fail);
      }
      if (act === "time") {
        var cur = prompt("Коли опублікувати? Формат: РРРР-ММ-ДД ГГ:ХХ (порожньо — одразу після підтвердження)", "");
        if (cur === null) return;
        var iso = null;
        if (cur.trim()) {
          var d = new Date(cur.trim().replace(" ", "T"));
          if (isNaN(d)) { toast("Не зрозумів дату", true); return; }
          iso = d.toISOString();
        }
        return api("/marketing/content/" + cid, { method: "PATCH", body: { scheduledAt: iso } }).then(done("Час змінено")).catch(fail);
      }
      t.disabled = true;
      var cap = card.querySelector("[data-cap]");
      var thCap = card.querySelector("[data-th-cap]");
      var patchBody = cap ? { caption: cap.value } : null;
      if (patchBody && thCap && thCap.value.trim()) patchBody.threadsCaption = thCap.value;
      var save = patchBody && act !== "regenerate" ? api("/marketing/content/" + cid, { method: "PATCH", body: patchBody }) : Promise.resolve();
      var msg = { approve: "Підтверджено", publish: "Публікую…", regenerate: "Новий варіант готовий", reject: "Пропущено" }[act];
      save.then(function () { return api("/marketing/content/" + cid + "/" + act, { method: "POST" }); })
        .then(function (r) {
          if (act === "publish" && r.post && r.post.status !== "PUBLISHED") toast(r.post.error || "Не вдалося — спробуємо ще раз автоматично", true);
          else done(msg)();
          if (act === "publish") loadAutopilot();
        }).catch(fail);
    }
  });
  $("#tab-marketing").addEventListener("submit", function (e) {
    if (e.target.id === "thObsForm") {
      e.preventDefault();
      var g = e.target;
      var list = function (v) { return v.split(",").map(function (x) { return x.trim(); }).filter(Boolean); };
      if (g.mode.value === "auto" && !confirm("Режим «Авто»: коментарі виходитимуть без вашого підтвердження (з усіма лімітами). Увімкнути?")) return;
      api("/threads/observer", { method: "PATCH", body: {
        enabled: g.enabled.checked, mode: g.mode.value, dailyCap: Number(g.dailyCap.value), everyMin: Number(g.everyMin.value),
        topics: list(g.topics.value), competitors: list(g.competitors.value),
      } }).then(function () { toast("Збережено"); loadThreads(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (e.target.id !== "apForm") return;
    e.preventDefault();
    var f = e.target;
    var chs = Array.prototype.slice.call(f.querySelectorAll("[name=ch]:checked")).map(function (x) { return x.value; });
    if (!chs.length) { toast("Оберіть хоча б одну мережу", true); return; }
    api("/marketing/autopilot", { method: "PATCH", body: {
      "autopilot.enabled": f.enabled.checked,
      "autopilot.mode": f.mode.value,
      "autopilot.storiesPerDay": Number(f.spd.value),
      "autopilot.postsPerWeek": Number(f.ppw.value),
      "autopilot.hourFrom": Number(f.from.value),
      "autopilot.hourTo": Number(f.to.value),
      "autopilot.channels": chs,
      "autopilot.threads": f.threads.checked,
      "autopilot.notes": f.notes.value,
    } }).then(function () { toast("Збережено"); setTimeout(loadAutopilot, f.enabled.checked ? 1500 : 0); }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Мова й тема: перемикачі в шапці ────────────────────────
  function savePrefs(p) {
    if (I18N) I18N.applyPrefs(p, true);
    if (token() && !$("#app").hidden) api("/me/prefs", { method: "PATCH", body: p }).catch(function () { /* збережено локально */ });
    if (!$("#app").hidden) showTab(state.tab);
  }
  document.querySelectorAll("[data-pref]").forEach(function (sel) {
    sel.addEventListener("change", function () { var p = {}; p[sel.dataset.pref] = sel.value || null; savePrefs(p); });
  });
  // ── Етап 9: «Товари» → «Склад» / «Інвентаризація» ─────────
  var wh = { view: "catalog", data: null, filter: "all", inv: null, invList: [] };
  var PROD_VIEW = { catalog: "📋 Каталог", stock: "📦 Склад", inventory: "🧮 Інвентаризація", waitlist: "🔔 Лист очікування" };
  var WH_FILTER = { all: "Усі", low: "Мало", reorder: "Дозамовити", untracked: "Без обліку" };
  var INV_STATUS = { OPEN: "Відкрита", CLOSED: "Закрита", CANCELLED: "Скасована" };
  var INV_SOURCE = { monthly: "щомісячна", manual: "вручну" };
  function renderProdSub() {
    $("#prodSub").innerHTML = Object.keys(PROD_VIEW).map(function (k) {
      return '<button class="pill' + (wh.view === k ? " is-active" : "") + '" data-pview="' + k + '">' + esc(PROD_VIEW[k]) + "</button>";
    }).join("");
    $("#prodCatalog").hidden = wh.view !== "catalog";
    $("#prodWarehouse").hidden = wh.view === "catalog";
  }
  $("#prodSub").addEventListener("click", function (e) {
    var b = e.target.closest("[data-pview]");
    if (!b) return;
    wh.view = b.dataset.pview;
    if (location.hash.indexOf("#warehouse") === 0) history.replaceState(null, "", location.pathname);
    loadProducts();
  });
  function hintsHtml(hints) {
    if (!hints || !hints.length) return "";
    return '<div class="box box--warn"><b>⚠️ Бот не може написати адміну в особисті.</b>' +
      hints.map(function (h) { return '<div class="sub">' + esc(h.hint) + "</div>"; }).join("") +
      '<div class="sub">Поки адмін не натисне Start, сповіщення складу й інвентаризації йому не приходять.</div></div>';
  }
  // Етап 10: «Повідомити, коли з'явиться» — по товарах. Telegram — бот напише сам (раз); телефон — зателефонуйте.
  function loadWaitlist() {
    var box = $("#prodWarehouse");
    return api("/waitlist").then(function (d) {
      var rows = d.items.map(function (g) {
        var entries = g.entries.filter(function (x) { return !x.notifiedAt; }).map(function (x) {
          var how = x.tgChatId ? "✈️ Telegram — бот напише сам" : x.phone ? '📞 <a href="tel:' + esc(x.phone) + '">' + esc(x.phone) + "</a>" : "💬 діалог (" + esc(x.source) + ") — напишіть, коли клієнт буде на зв'язку";
          return '<div class="row-inline" data-wl="' + esc(x.id) + '"><span>' + how + (x.name ? " · " + esc(x.name) : "") + ' <span class="sub">' + esc(dt(x.createdAt)) + "</span>" +
            (x.error ? ' <span class="tag tag--warn" title="' + esc(x.error) + '">не доставлено</span>' : "") + "</span>" +
            (x.tgChatId ? "" : ' <button class="btn btn--sm" data-wl-done data-write>✓ Повідомили</button>') + "</div>";
        }).join("");
        return '<div class="box"><b>' + esc(g.name) + "</b>" + (g.color ? " · " + esc(g.color) : "") + ' <span class="sub">' + esc(g.sku) + "</span> " +
          (g.available ? '<span class="tag tag--ok">в наявності</span>' : '<span class="tag tag--warn">немає</span>') +
          ' <span class="sub">чекають: ' + num(g.waiting) + " (Telegram " + num(g.telegram) + ", зателефонувати " + num(g.toCall) + ")</span>" + entries + "</div>";
      }).join("");
      box.innerHTML = '<div class="row-inline" style="margin-bottom:8px"><span class="sub">Коли товар знову в наявності (склад 0 → більше або «в наявності»), бот один раз пише тим, хто записався через Telegram. SMS не надсилаємо — номери телефонів для дзвінка менеджера.</span>' +
        '<button class="btn btn--sm" data-wl-check data-write>Перевірити наявність зараз</button></div>' + (rows || '<p class="sub">Поки ніхто не чекає.</p>');
    }).catch(function (e) { toast(e.message, true); });
  }
  $("#prodWarehouse").addEventListener("click", function (e) {
    if (e.target.closest("[data-wl-check]")) {
      return api("/waitlist/check", { method: "POST" }).then(function (r) { toast("Написали: " + r.notified + (r.failed ? ", не доставлено: " + r.failed : "")); loadWaitlist(); }).catch(function (ex) { toast(ex.message, true); });
    }
    var d = e.target.closest("[data-wl-done]");
    if (d) {
      var id = d.closest("[data-wl]").dataset.wl;
      api("/waitlist/" + id + "/done", { method: "POST" }).then(function () { toast("Позначено"); loadWaitlist(); }).catch(function (ex) { toast(ex.message, true); });
    }
  });
  function loadStock() {
    var box = $("#prodWarehouse");
    if (!wh.data) box.innerHTML = '<p class="sub">Завантажую склад…</p>';
    return api("/warehouse").then(function (d) { wh.data = d; renderStock(); }).catch(function (e) { toast(e.message, true); });
  }
  function whRows() {
    return wh.data.items.filter(function (p) {
      if (!p.isActive && p.stockQty == null) return false;
      if (wh.filter === "low") return p.low;
      if (wh.filter === "reorder") return p.suggest > 0;
      if (wh.filter === "untracked") return p.stockQty == null;
      return true;
    });
  }
  function renderStock() {
    var d = wh.data, T = d.totals;
    var pills = Object.keys(WH_FILTER).map(function (k) {
      return '<button class="pill' + (wh.filter === k ? " is-active" : "") + '" data-whf="' + k + '">' + esc(WH_FILTER[k]) + "</button>";
    }).join("");
    var rows = whRows().map(function (p) {
      var avail = p.available == null ? "—" : num(p.available);
      return '<tr class="row' + (p.low ? " is-low" : "") + (p.isActive ? "" : " is-off") + '" data-wh="' + esc(p.id) + '">' +
        '<td data-l="Товар"><b>' + esc(p.name) + '</b><div class="sub mono">' + esc(p.sku) + "</div></td>" +
        '<td data-l="На складі" class="num">' + (p.stockQty == null ? '<span class="sub">не веду</span>' : num(p.stockQty)) + "</td>" +
        '<td data-l="Резерв" class="num">' + num(p.reservedQty) + "</td>" +
        '<td data-l="Вільно" class="num"><b>' + avail + "</b>" + (p.low ? ' <span class="tag tag--warn">мало</span>' : "") + "</td>" +
        '<td data-l="Поріг «мало»"><input class="inp inp--num" type="number" min="0" data-wh-th placeholder="—" value="' + esc(p.lowStockThreshold == null ? "" : p.lowStockThreshold) + '"' + (canWrite() ? "" : " disabled") + "></td>" +
        '<td data-l="Продано за 30 дн" class="num">' + num(p.sold30) + "</td>" +
        '<td data-l="Вистачить на">' + (p.daysLeft == null ? "—" : esc(p.daysLeft) + " дн") + "</td>" +
        '<td data-l="Дозамовити">' + (p.suggest ? '<span class="tag ' + (p.urgent ? "tag--warn" : "") + '">~' + num(p.suggest) + " шт</span>" : "—") + "</td>" +
        '<td><button class="btn btn--sm" data-wh-adj data-write>± Залишок</button> <button class="btn btn--sm btn--ghost" data-wh-hist>Історія</button></td></tr>';
    }).join("");
    $("#prodWarehouse").innerHTML = hintsHtml(d.startHints) +
      '<div class="stats">' + kpi(num(T.units), "шт на складі") + kpi(num(T.reserved), "у резерві під замовлення") +
        kpi(uah(T.value), "вартість складу") + kpi(num(T.low), "мало на складі") + kpi(num(T.toReorder), "варто дозамовити") + "</div>" +
      (d.openInventory ? '<div class="box">🧮 Відкрита інвентаризація ' + esc(d.openInventory.period) + ": пораховано " + num(d.openInventory.counted) + " з " + num(d.openInventory.total) +
        ' <button class="btn btn--sm" data-pview="inventory">Відкрити</button></div>' : "") +
      '<div class="toolbar"><div class="pills">' + pills + '</div><button class="btn btn--sm btn--ghost" data-wh-log>Журнал руху</button></div>' +
      '<p class="sub">Вільно = на складі − резерв. Нове замовлення резервує товар, скасування знімає резерв, відправка (ТТН) списує, «Повернення» повертає на склад. ' +
      "«Дозамовити» — запас на 30 днів продажів + 7 днів на поставку. Поріг «мало» — сповіщення адмінам в особисті.</p>" +
      (rows ? '<div class="scrollx"><table class="table"><thead><tr><th>Товар</th><th>На складі</th><th>Резерв</th><th>Вільно</th><th>Поріг «мало»</th><th>Продано за 30 дн</th><th>Вистачить на</th><th>Дозамовити</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>"
        : '<div class="empty"><div class="empty__icon">📦</div><p>Нічого не знайдено.</p></div>');
  }
  function whProduct(id) { return wh.data && wh.data.items.find(function (x) { return String(x.id) === String(id); }); }
  function movementsHtml(items, labels) {
    if (!items.length) return '<p class="sub">Рухів ще не було.</p>';
    return '<table class="table"><thead><tr><th>Коли</th><th>Що</th><th>Залишок</th><th>Резерв</th><th>Причина</th><th>Хто</th></tr></thead><tbody>' +
      items.map(function (m) {
        var sign = function (n) { return n > 0 ? "+" + n : String(n); };
        return '<tr><td data-l="Коли">' + esc(dt(m.createdAt)) + '</td><td data-l="Що">' + esc((labels && labels[m.kind]) || m.kind) + ' <span class="sub mono">' + esc(m.sku) + "</span></td>" +
          '<td data-l="Залишок" class="num">' + (m.qty ? sign(m.qty) : "") + (m.stockAfter != null ? ' <span class="sub">→ ' + esc(m.stockAfter) + "</span>" : "") + "</td>" +
          '<td data-l="Резерв" class="num">' + (m.reserved ? sign(m.reserved) : "") + ' <span class="sub">→ ' + esc(m.reservedAfter) + "</span></td>" +
          '<td data-l="Причина">' + esc(m.reason || "") + '</td><td data-l="Хто">' + esc(m.actorName || m.actor) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function openStockPanel(p) {
    openPanel(head("Склад: " + p.name) +
      '<p class="sub mono">' + esc(p.sku) + "</p>" +
      '<p class="sub">На складі: <b>' + (p.stockQty == null ? "облік не ведеться" : esc(p.stockQty)) + "</b> · у резерві: <b>" + esc(p.reservedQty) + "</b> · вільно: <b>" + (p.available == null ? "—" : esc(p.available)) + "</b></p>" +
      '<form id="whAdjForm" class="box grid2" data-id="' + esc(p.id) + '" data-write>' +
        '<label class="field">Дія<select class="inp" name="mode"><option value="delta">Додати / списати (±)</option><option value="set">Встановити точний залишок</option>' +
          (p.stockQty != null ? '<option value="off">Не вести облік</option>' : "") + "</select></label>" +
        '<label class="field">Кількість, шт<input class="inp" name="qty" type="number" step="1" placeholder="напр. 10 або -2"></label>' +
        '<label class="field full">Причина (обов\'язково)<input class="inp" name="reason" required minlength="3" maxlength="300" placeholder="Напр.: прихід від постачальника, брак, знайшли на складі"></label>' +
        '<div class="full"><button class="btn btn--primary btn--sm" type="submit">Зберегти</button></div></form>' +
      '<h3 class="h3">Історія</h3><div id="whHist"><p class="sub">Завантажую…</p></div>');
    api("/warehouse/movements?productId=" + encodeURIComponent(p.id) + "&limit=100").then(function (d) {
      var box = $("#whHist");
      if (box) box.innerHTML = movementsHtml(d.items, d.labels);
    }).catch(function (ex) { toast(ex.message, true); });
  }
  $("#prodWarehouse").addEventListener("click", function (e) {
    var pv = e.target.closest("[data-pview]");
    if (pv) { wh.view = pv.dataset.pview; loadProducts(); return; }
    var f = e.target.closest("[data-whf]");
    if (f) { wh.filter = f.dataset.whf; renderStock(); return; }
    if (e.target.closest("[data-wh-log]")) {
      api("/warehouse/movements?limit=200").then(function (d) { openPanel(head("Журнал руху складу") + movementsHtml(d.items, d.labels)); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    var tr = e.target.closest("[data-wh]");
    if (tr && (e.target.closest("[data-wh-adj]") || e.target.closest("[data-wh-hist]"))) {
      var p = whProduct(tr.dataset.wh);
      if (p) openStockPanel(p);
    }
  });
  $("#prodWarehouse").addEventListener("change", function (e) {
    if (e.target.dataset.whTh !== undefined) {
      var tr = e.target.closest("[data-wh]");
      var raw = e.target.value.trim();
      api("/warehouse/products/" + tr.dataset.wh, { method: "PATCH", body: { lowStockThreshold: raw === "" ? null : Math.max(0, Math.round(Number(raw))) } })
        .then(function () { toast("Поріг збережено"); loadStock(); }).catch(function (ex) { toast(ex.message, true); loadStock(); });
      return;
    }
    if (e.target.dataset.invCount !== undefined) { onInvCount(e.target); return; }
    if (e.target.dataset.whSupplies !== undefined) {
      var on = e.target.checked;
      if (on && !confirm("Щомісячний запит піде в групу ПОСТАВКИ лише якщо ви самі переведете цей чат у режим «Активний» (Налаштування → Telegram-групи). Інакше — як і раніше, адмінам в особисті. Увімкнути?")) { e.target.checked = false; return; }
      api("/warehouse/settings", { method: "PATCH", body: { suppliesGroup: on } }).then(function () { toast("Збережено"); loadInventory(); }).catch(function (ex) { toast(ex.message, true); loadInventory(); });
    }
  });
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "whAdjForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    var mode = f.get("mode"), raw = String(f.get("qty") || "").trim(), reason = String(f.get("reason") || "").trim();
    var body = { reason: reason };
    if (mode === "off") body.set = null;
    else {
      if (raw === "" || !isFinite(Number(raw))) { toast("Вкажіть кількість", true); return; }
      if (mode === "set") body.set = Math.max(0, Math.round(Number(raw)));
      else body.delta = Math.round(Number(raw));
    }
    api("/warehouse/products/" + e.target.dataset.id + "/adjust", { method: "POST", body: body }).then(function (d) {
      toast("Залишок збережено: " + d.product.name);
      closeDrawer();
      loadStock();
    }).catch(function (ex) { toast(ex.message, true); });
  });

  // Інвентаризація
  function loadInventory() {
    var box = $("#prodWarehouse");
    if (!wh.inv) box.innerHTML = '<p class="sub">Завантажую інвентаризацію…</p>';
    return Promise.all([api("/warehouse/inventory"), api("/warehouse")]).then(function (r) {
      wh.invList = r[0].items;
      wh.inv = r[0].current;
      wh.data = r[1];
      renderInventory();
    }).catch(function (e) { toast(e.message, true); });
  }
  function invProgress(inv) {
    var done = inv.lines.filter(function (l) { return l.counted != null; }).length;
    return "Пораховано " + num(done) + " з " + num(inv.lines.length);
  }
  function diffCell(l) {
    if (l.counted == null) return "—";
    var d = l.diff == null ? l.counted - (l.expected || 0) : l.diff;
    return d === 0 ? '<span class="tag tag--ok">збіг</span>' : '<span class="tag tag--warn">' + (d > 0 ? "+" : "") + esc(d) + "</span>";
  }
  function renderInventory() {
    var inv = wh.inv, s = wh.data.supplies || {};
    var MODE = { ACTIVE: "Активний", OBSERVE: "Спостереження", OFF: "Вимкнено" };
    var supplies = '<div class="box" data-owner><label class="switch"><input type="checkbox" data-wh-supplies' + (s.enabled ? " checked" : "") + "> Щомісячний запит також у групу ПОСТАВКИ</label>" +
      '<p class="sub">Типово запит приходить 1-го числа о 10:00 (Київ) адмінам в особисті. Група — лише якщо цю опцію ввімкнено і чат «ПОСТАВКИ» у режимі «Активний» (зараз: ' +
      esc(s.chatMode ? MODE[s.chatMode] || s.chatMode : "чат не знайдено") + "). Інакше — в особисті.</p></div>";
    var current;
    if (inv) {
      var rows = inv.lines.map(function (l) {
        return '<tr data-inv-line="' + esc(l.productId) + '"><td data-l="Товар"><b>' + esc(l.name) + '</b><div class="sub mono">' + esc(l.sku) + "</div></td>" +
          '<td data-l="У системі" class="num">' + (l.expected == null ? '<span class="sub">не вівся</span>' : num(l.expected)) + "</td>" +
          '<td data-l="Пораховано"><input class="inp inp--num" type="number" min="0" data-inv-count placeholder="—" value="' + esc(l.counted == null ? "" : l.counted) + '"' + (canWrite() ? "" : " disabled") + "></td>" +
          '<td data-l="Різниця" data-inv-diff>' + diffCell(l) + '</td><td data-l="Хто" class="sub">' + esc(l.countedBy ? l.countedBy.replace(/^telegram:\d+:/, "").replace(/^crm:/, "") : "") + "</td></tr>";
      }).join("");
      current = '<div class="box"><div class="row-inline"><h3 class="h3">Інвентаризація ' + esc(inv.period) + "</h3>" +
        '<span class="tag">' + esc(INV_SOURCE[inv.source] || inv.source) + '</span><span class="sub" id="invProgress">' + esc(invProgress(inv)) + "</span></div>" +
        '<p class="sub">Порахуйте, скільки ФІЗИЧНО на складі (разом із відкладеним під замовлення). Можна вносити тут або відповіддю боту в особистих: «q40-cream 5», а потім «готово». ' +
        "Після «Закрити» різниця застосується до залишків із записом у журнал. Непораховані товари не змінюються.</p>" +
        '<div class="row-inline" data-write><button class="btn btn--primary btn--sm" data-inv-close>Закрити й застосувати</button> <button class="btn btn--sm btn--ghost" data-inv-cancel>Скасувати</button></div>' +
        '<div class="scrollx"><table class="table"><thead><tr><th>Товар</th><th>У системі</th><th>Пораховано</th><th>Різниця</th><th>Хто</th></tr></thead><tbody>' + rows + "</tbody></table></div></div>";
    } else {
      current = '<div class="box"><p>Відкритої інвентаризації немає.</p><p class="sub">Щомісяця 1-го о 10:00 (Київ) бот сам надсилає адмінам в особисті список залишків і просить порахувати. Можна почати й зараз.</p>' +
        '<div data-write><button class="btn btn--primary btn--sm" data-inv-open>Почати інвентаризацію</button></div></div>';
    }
    var history = wh.invList.filter(function (x) { return !inv || String(x.id) !== String(inv.id); }).map(function (x) {
      var r = x.report || null;
      return '<tr class="row" data-inv-id="' + esc(x.id) + '"><td data-l="Період"><b>' + esc(x.period) + '</b> <span class="sub">' + esc(INV_SOURCE[x.source] || x.source) + "</span></td>" +
        '<td data-l="Статус">' + esc(INV_STATUS[x.status] || x.status) + "</td>" +
        '<td data-l="Підсумок">' + (r ? "пораховано " + num(r.counted) + " · збіг " + num(r.matched) + " · різниця " + (r.diffUnits > 0 ? "+" : "") + num(r.diffUnits) + " шт (" + uah(r.diffValue) + ")" : "—") + "</td>" +
        '<td data-l="Коли" class="sub">' + esc(dt(x.closedAt || x.createdAt)) + "</td></tr>";
    }).join("");
    $("#prodWarehouse").innerHTML = hintsHtml(wh.data.startHints) + current + supplies +
      (history ? '<h3 class="h3">Попередні</h3><table class="table"><thead><tr><th>Період</th><th>Статус</th><th>Підсумок</th><th>Коли</th></tr></thead><tbody>' + history + "</tbody></table>" : "");
  }
  function onInvCount(input) {
    var tr = input.closest("[data-inv-line]");
    var raw = input.value.trim();
    var counted = raw === "" ? null : Math.max(0, Math.round(Number(raw)));
    api("/warehouse/inventory/" + wh.inv.id + "/counts", { method: "POST", body: { entries: [{ productId: String(tr.dataset.invLine), counted: counted }] } }).then(function (d) {
      wh.inv = d.inventory;
      var l = d.inventory.lines.find(function (x) { return String(x.productId) === String(tr.dataset.invLine); });
      if (l) tr.querySelector("[data-inv-diff]").innerHTML = diffCell(l);
      var pr = $("#invProgress");
      if (pr) pr.textContent = invProgress(d.inventory);
    }).catch(function (ex) { toast(ex.message, true); });
  }
  function openInvReport(id) {
    api("/warehouse/inventory/" + id).then(function (d) {
      var inv = d.inventory, r = inv.report;
      var lines = inv.lines.filter(function (l) { return l.counted != null && l.diff; }).map(function (l) {
        return "<tr><td>" + esc(l.name) + ' <span class="sub mono">' + esc(l.sku) + '</span></td><td class="num">' + (l.expected == null ? "—" : esc(l.expected)) + '</td><td class="num">' + esc(l.counted) + "</td><td>" + diffCell(l) + "</td></tr>";
      }).join("");
      openPanel(head("Інвентаризація " + inv.period) +
        '<p class="sub">' + esc(INV_STATUS[inv.status] || inv.status) + " · " + esc(INV_SOURCE[inv.source] || inv.source) + (inv.closedAt ? " · " + esc(dt(inv.closedAt)) : "") + "</p>" +
        (r ? '<div class="stats">' + kpi(num(r.counted), "пораховано") + kpi(num(r.matched), "збіглось") + kpi(num(r.plus), "надлишок") + kpi(num(r.minus), "нестача") +
          kpi((r.diffUnits > 0 ? "+" : "") + num(r.diffUnits) + " шт", "різниця", uah(r.diffValue)) + "</div>" : "") +
        (lines ? '<table class="table"><thead><tr><th>Товар</th><th>У системі</th><th>Пораховано</th><th>Різниця</th></tr></thead><tbody>' + lines + "</tbody></table>" : '<p class="sub">Розбіжностей немає.</p>'));
    }).catch(function (ex) { toast(ex.message, true); });
  }
  $("#prodWarehouse").addEventListener("click", function (e) {
    if (e.target.closest("[data-inv-open]")) {
      api("/warehouse/inventory", { method: "POST" }).then(function () { toast("Інвентаризацію відкрито"); loadInventory(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (e.target.closest("[data-inv-close]")) {
      if (!confirm("Закрити інвентаризацію й застосувати різницю до залишків?")) return;
      api("/warehouse/inventory/" + wh.inv.id + "/close", { method: "POST" }).then(function (d) {
        toast("Закрито. Різниця: " + (d.report.diffUnits > 0 ? "+" : "") + d.report.diffUnits + " шт");
        var id = d.inventory.id;
        wh.inv = null;
        loadInventory().then(function () { openInvReport(id); });
      }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (e.target.closest("[data-inv-cancel]")) {
      if (!confirm("Скасувати інвентаризацію? Залишки не зміняться.")) return;
      api("/warehouse/inventory/" + wh.inv.id + "/cancel", { method: "POST" }).then(function () { toast("Скасовано"); wh.inv = null; loadInventory(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    var h = e.target.closest("[data-inv-id]");
    if (h) openInvReport(h.dataset.invId);
  });

  // ── Етап 9: «Аналітика» (лише власник) ─────────────────────
  var an = { days: 30, data: null, market: [], products: [] };
  var AN_DAYS = { 7: "7 днів", 30: "30 днів", 90: "90 днів", 365: "Рік" };
  var FUNNEL_STEP = { page_view: "Відвідали сайт", product_view: "Дивились товар", add_to_cart: "Додали в кошик", checkout_start: "Почали оформлення", order_sent: "Надіслали замовлення" };
  var WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"];
  function loadAnalytics() {
    var box = $("#tab-analytics");
    if (!an.data) box.innerHTML = '<p class="sub">Рахую аналітику…</p>';
    return Promise.all([api("/analytics?days=" + an.days), api("/analytics/market"), api("/products?filter=all")]).then(function (r) {
      an.data = r[0];
      an.market = r[1].items;
      an.products = r[2].items;
      renderAnalytics();
    }).catch(function (e) { toast(e.message, true); });
  }
  function pct(v) { return v == null ? "—" : num(v, 1) + "%"; }
  function salesTable(rows, label) {
    if (!rows.length) return '<p class="sub">Продажів за період немає.</p>';
    return '<table class="table"><thead><tr><th>' + esc(label) + "</th><th>Замовлень</th><th>Штук</th><th>Виручка</th></tr></thead><tbody>" +
      rows.slice(0, 15).map(function (r) {
        return '<tr><td data-l="' + esc(label) + '">' + esc(r.label) + '</td><td data-l="Замовлень" class="num">' + num(r.orders) + '</td><td data-l="Штук" class="num">' + num(r.units) + '</td><td data-l="Виручка" class="num">' + uah(r.revenue) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function sourceTable(rows, label) {
    if (!rows.length) return '<p class="sub">Замовлень за період немає.</p>';
    return '<table class="table"><thead><tr><th>' + esc(label) + "</th><th>Замовлень</th><th>Сума</th><th>Викуплено</th><th>Викуп наложки</th></tr></thead><tbody>" +
      rows.map(function (r) {
        return '<tr><td data-l="' + esc(label) + '">' + esc(SOURCE[r.source] || r.source) + '</td><td data-l="Замовлень" class="num">' + num(r.orders) + '</td><td data-l="Сума" class="num">' + uah(r.sum) + "</td>" +
          '<td data-l="Викуплено" class="num">' + uah(r.revenue) + '</td><td data-l="Викуп наложки" class="num">' + pct(r.buyout) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function barsHtml(days) {
    if (!days.length) return '<p class="sub">Продажів за період немає.</p>';
    var max = Math.max.apply(null, days.map(function (d) { return d.revenue; })) || 1;
    return '<div class="scrollx"><div class="bars">' + days.map(function (d) {
      var h = Math.max(2, Math.round((d.revenue / max) * 100));
      return '<div class="bars__col" title="' + esc(d.day + ": " + d.orders + " зам., " + uah(d.revenue)) + '"><i style="height:' + h + '%"></i><span>' + esc(d.day.slice(8)) + "</span></div>";
    }).join("") + "</div></div>";
  }
  function heatHtml(grid) {
    var max = 0;
    grid.forEach(function (row) { row.forEach(function (v) { if (v > max) max = v; }); });
    var headRow = "<tr><th></th>" + Array.from({ length: 24 }, function (_, h) { return "<th>" + h + "</th>"; }).join("") + "</tr>";
    var body = grid.map(function (row, i) {
      return "<tr><th>" + esc(WEEKDAYS[i]) + "</th>" + row.map(function (v, h) {
        var a = max ? (0.08 + 0.92 * (v / max)).toFixed(2) : 0;
        return '<td' + (v && a > 0.55 ? ' class="hi"' : "") + ' title="' + esc(WEEKDAYS[i] + " " + h + ":00 — " + v) + '" style="--a:' + (v ? a : 0) + '">' + (v || "") + "</td>";
      }).join("") + "</tr>";
    }).join("");
    return '<div class="scrollx"><table class="heat"><thead>' + headRow + "</thead><tbody>" + body + "</tbody></table></div>";
  }
  function marketHtml() {
    var opts = '<option value="">— наш товар (необов\'язково) —</option>' + an.products.map(function (p) {
      return '<option value="' + esc(p.sku) + '">' + esc(p.name) + " · " + esc(p.sku) + "</option>";
    }).join("");
    var rows = an.market.map(function (o) {
      var gap = o.diff == null ? "—" : '<span class="tag ' + (o.verdict === "pricier" ? "tag--warn" : o.verdict === "cheaper" ? "tag--ok" : "") + '">' + (o.diff > 0 ? "+" : "") + uah(o.diff) + " (" + (o.pct > 0 ? "+" : "") + num(o.pct, 1) + "%)</span>";
      return '<tr data-offer="' + esc(o.id) + '"><td data-l="Конкурент"><b>' + esc(o.competitor) + '</b><div class="sub"><a href="' + esc(o.url) + '" target="_blank" rel="noopener noreferrer nofollow">' + esc(o.title || o.url.replace(/^https?:\/\//, "").slice(0, 50)) + "</a></div></td>" +
        '<td data-l="Їхня ціна" class="num">' + uah(o.price) + '</td><td data-l="Наш товар">' + (o.ourName ? esc(o.ourName) + '<div class="sub">' + uah(o.ourPrice) + "</div>" : '<span class="sub">—</span>') + "</td>" +
        '<td data-l="Ми дорожчі на">' + gap + '</td><td data-l="Дата" class="sub">' + esc(new Date(o.seenAt).toLocaleDateString(loc())) + "</td>" +
        '<td><button class="btn btn--sm btn--ghost" data-offer-del>Видалити</button></td></tr>';
    }).join("");
    return '<section class="box"><h3 class="h3">Ціни конкурентів</h3>' +
      '<p class="sub">Вносите вручну — що бачили в конкурента (назва, посилання, ціна, дата). Сервер ці сторінки не відкриває й нічого не збирає.</p>' +
      '<form id="offerForm" class="grid2">' +
        '<label class="field">Конкурент<input class="inp" name="competitor" required maxlength="120" placeholder="Напр.: Rozetka"></label>' +
        '<label class="field">Посилання<input class="inp" name="url" type="url" required maxlength="1000" placeholder="https://…"></label>' +
        '<label class="field">Їхня ціна, ₴<input class="inp" name="price" type="number" min="1" required></label>' +
        '<label class="field">Дата<input class="inp" name="seenAt" type="date" value="' + esc(new Date().toISOString().slice(0, 10)) + '"></label>' +
        '<label class="field full">Наш товар<select class="inp" name="productSku">' + opts + "</select></label>" +
        '<label class="field full">Нотатка<input class="inp" name="note" maxlength="1000" placeholder="Напр.: акція до неділі, без гравіювання"></label>' +
        '<div class="full"><button class="btn btn--primary btn--sm" type="submit">Додати</button></div></form>' +
      (rows ? '<div class="scrollx"><table class="table"><thead><tr><th>Конкурент</th><th>Їхня ціна</th><th>Наш товар</th><th>Ми дорожчі на</th><th>Дата</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" : '<p class="sub">Записів ще немає.</p>') +
      "</section>";
  }
  function renderAnalytics() {
    var d = an.data, T = d.totals, M = d.marketing;
    var pills = Object.keys(AN_DAYS).map(function (k) {
      return '<button class="pill' + (String(an.days) === k ? " is-active" : "") + '" data-an-days="' + k + '">' + esc(AN_DAYS[k]) + "</button>";
    }).join("");
    var funnel = d.funnel ? d.funnel.steps.map(function (s) {
      return '<div class="fstep"><div class="fstep__bar"><i style="width:' + Math.max(2, s.fromStart || 0) + '%"></i></div><b>' + num(s.value) + "</b> " + esc(FUNNEL_STEP[s.key] || s.key) +
        (s.fromPrev != null && s.key !== "page_view" ? ' <span class="sub">' + pct(s.fromPrev) + " від попереднього</span>" : "") + "</div>";
    }).join("") + '<p class="sub">Сайт: унікальні сесії за ' + esc(d.funnel.from) + " — " + esc(d.funnel.to) + " (дані зберігаються 40 днів).</p>" : '<p class="sub">Немає даних сайту.</p>';
    var slow = d.slow.length ? '<table class="table"><thead><tr><th>Товар</th><th>Вільно</th><th>Продано</th><th>Заморожено</th></tr></thead><tbody>' + d.slow.map(function (p) {
      return '<tr><td data-l="Товар">' + esc(p.name) + ' <span class="sub mono">' + esc(p.sku) + '</span></td><td data-l="Вільно" class="num">' + num(p.available) + '</td><td data-l="Продано" class="num">' + num(p.sold) + '</td><td data-l="Заморожено" class="num">' + uah(p.frozen) + "</td></tr>";
    }).join("") + "</tbody></table>" : '<p class="sub">Застояних товарів немає (або облік залишків не ведеться).</p>';
    var R = d.returns;
    var returns = '<p>Повернень: <b>' + num(R.returned) + "</b> · відмов: <b>" + num(R.refused) + "</b> · штук: <b>" + num(R.units) + "</b> · частка від відправлених: <b>" + pct(R.rate) + "</b></p>" +
      (R.bySku.length ? '<p class="sub">Найчастіше: ' + R.bySku.map(function (x) { return esc(x.sku) + " (" + x.units + ")"; }).join(", ") + "</p>" : "");
    $("#tab-analytics").innerHTML =
      '<div class="toolbar"><div class="pills">' + pills + '</div><span class="sub">' + esc(d.from) + " — " + esc(d.to) + "</span></div>" +
      '<div class="stats">' + kpi(num(T.orders), "замовлень") + kpi(uah(T.sum), "сума замовлень") + kpi(uah(T.avgCheck), "середній чек") + kpi(num(T.units), "штук продано") +
        kpi(uah(M.spend), "витрати на рекламу") + kpi(M.roas == null ? "—" : "×" + num(M.roas, 2), "ROAS", M.roasMeta == null ? "" : "Meta: ×" + num(M.roasMeta, 2)) +
        kpi(pct(M.buyout.rate), "викуп наложки", num(M.buyout.delivered) + " / " + num(M.buyout.delivered + M.buyout.refused)) + "</div>" +
      '<section class="box"><h3 class="h3">Продажі по днях</h3>' + barsHtml(d.sales.byDay) + "</section>" +
      '<div class="grid2 an-grid"><section class="box"><h3 class="h3">За моделлю</h3>' + salesTable(d.sales.byModel, "Модель") + "</section>" +
        '<section class="box"><h3 class="h3">За кольором</h3>' + salesTable(d.sales.byColor, "Колір") + "</section></div>" +
      '<section class="box"><h3 class="h3">Воронка сайту</h3>' + funnel + "</section>" +
      '<section class="box"><h3 class="h3">Джерела й реклама</h3>' +
        '<p class="sub">Витрати на рекламу (Meta Ads): <b>' + uah(M.spend) + "</b> · ROAS (сума замовлень / витрати): <b>" + (M.roas == null ? "—" : "×" + num(M.roas, 2)) + "</b>" +
        " · за викупленими: <b>" + (M.roasDelivered == null ? "—" : "×" + num(M.roasDelivered, 2)) + "</b> · замовлень з Instagram / Facebook: <b>" + num(M.metaOrders) + "</b>" +
        (M.cpo ? " · ціна замовлення: <b>" + uah(M.cpo) + "</b>" : "") + "</p>" +
        '<div class="scrollx">' + sourceTable(M.bySource, "Джерело") + "</div>" +
        (M.byUtm.length ? '<h4 class="h3">utm_source / кампанія</h4><div class="scrollx">' + sourceTable(M.byUtm, "utm") + "</div>" : "") + "</section>" +
      '<div class="grid2 an-grid"><section class="box"><h3 class="h3">Топ товарів</h3>' + salesTable(d.top, "Товар") + "</section>" +
        '<section class="box"><h3 class="h3">Застоялись на складі</h3>' + slow + "</section></div>" +
      '<section class="box"><h3 class="h3">Повернення й відмови</h3>' + returns + "</section>" +
      '<section class="box"><h3 class="h3">Коли замовляють (день тижня × година, Київ)</h3>' + heatHtml(d.heatmap) + "</section>" +
      marketHtml();
  }
  $("#tab-analytics").addEventListener("click", function (e) {
    var p = e.target.closest("[data-an-days]");
    if (p) { an.days = Number(p.dataset.anDays); loadAnalytics(); return; }
    var del = e.target.closest("[data-offer-del]");
    if (del) {
      if (!confirm("Видалити запис?")) return;
      api("/analytics/market/" + del.closest("[data-offer]").dataset.offer, { method: "DELETE" }).then(function () { toast("Видалено"); loadAnalytics(); }).catch(function (ex) { toast(ex.message, true); });
    }
  });
  $("#tab-analytics").addEventListener("submit", function (e) {
    if (e.target.id !== "offerForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    api("/analytics/market", { method: "POST", body: {
      competitor: String(f.get("competitor") || "").trim(),
      url: String(f.get("url") || "").trim(),
      price: Number(f.get("price")),
      seenAt: String(f.get("seenAt") || "") || null,
      productSku: String(f.get("productSku") || "") || null,
      note: String(f.get("note") || "").trim() || null,
    } }).then(function () { toast("Додано"); loadAnalytics(); }).catch(function (ex) { toast(ex.message, true); });
  });

  // Помічники для schema.js
  var CRM = { api: api, esc: esc, dt: dt, toast: toast, t: t, loc: loc, showSettings: function () { showTab("settings"); } };
  window.CRM = CRM;

  // ── Boot ───────────────────────────────────────────────────
  function refreshLists() { loadStats().catch(function () {}); loadOrders(); }
  function start(me) {
    state.user = me.user;
    if (I18N) I18N.applyPrefs(me.user.prefs || {});
    document.body.classList.toggle("ro", !canWrite());
    document.body.classList.toggle("not-owner", !isOwner());
    $("#me").textContent = me.user.kind === "owner" ? "Власник" : me.user.name + " · " + (ROLE[me.user.role] || me.user.role);
    $("#login").hidden = true;
    $("#app").hidden = false;
    loadStats().catch(function () {});
    pollDialogs();
    var m = /^#order-(\d+)$/.exec(location.hash);
    var d = /^#dialog-(\d+)$/.exec(location.hash);
    if (metaReturn()) { /* повернулися з Facebook */ }
    else if (m) { showTab("orders"); openOrder(m[1]); }
    else if (d) { showTab("dialogs"); openDialog(d[1]); }
    else if (location.hash === "#marketing") { mk.sub = "autopilot"; showTab("marketing"); }
    else if (location.hash === "#warehouse-inventory") { wh.view = "inventory"; showTab("products"); }
    else showTab(localStorage.getItem("stanley_crm_tab") || "overview");
  }
  setInterval(function () {
    if (!token() || $("#app").hidden || !$("#drawer").hidden) return;
    if (state.tab === "orders") refreshLists();
    else if (state.tab === "overview") loadOverview();
    else loadStats().catch(function () {});
  }, 60000);

  // Старий вхід (пароль у sessionStorage) → переносимо, щоб не просити пароль ще раз.
  if (!token() && sessionStorage.getItem(TOKEN_KEY)) localStorage.setItem(TOKEN_KEY, sessionStorage.getItem(TOKEN_KEY));
  if (token()) api("/me").then(start).catch(showLogin);
  else showLogin();
})();
