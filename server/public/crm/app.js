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
  var SOURCE = { SITE: "сайт", TELEGRAM: "Telegram", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", THREADS: "Threads", MANUAL: "вручну" };
  var EVENT = {
    created: "Замовлення створено", status_changed: "Зміна статусу", note: "Нотатка", edited: "Змінено дані",
    paid: "Оплата", ttn_created: "Створено ТТН", ttn_failed: "Помилка ТТН", np_status: "Статус НП", warning: "Увага",
  };
  var WARN = {
    total_mismatch: "Сума на сайті не збігається з перерахунком",
    phone_invalid: "Телефон не схожий на український мобільний",
    item_without_price: "Є товар без ціни — перевірте суму",
  };

  var ROLE = { OWNER: "власник", MANAGER: "менеджер", VIEWER: "перегляд" };
  var state = { status: "", q: "", page: 1, stats: null, current: null, user: null, tab: "overview", lastOrders: [] };
  var $ = function (s, r) { return (r || document).querySelector(s); };

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uah(n) { return (Number(n) || 0).toLocaleString("uk-UA") + " ₴"; }
  function dt(s) {
    var d = new Date(s);
    return d.toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" }) + " " +
      d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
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
  $("#logout").addEventListener("click", logout);

  // ── Tabs ───────────────────────────────────────────────────
  $("#tabs").addEventListener("click", function (e) {
    var b = e.target.closest(".tab");
    if (!b) return;
    showTab(b.dataset.tab);
  });
  var TABS = ["overview", "orders", "dialogs", "customers", "products", "marketing", "settings"];
  function showTab(name) {
    if (TABS.indexOf(name) < 0) name = "overview";
    if (name === "settings" && !isOwner()) name = "overview";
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
          '<td data-l="№"><b>' + esc(o.number) + '</b><div class="sub">' + esc(SOURCE[o.source] || o.source) + "</div></td>" +
          '<td data-l="Дата" class="num">' + esc(dt(o.createdAt)) + "</td>" +
          '<td data-l="Клієнт">' + esc(o.lastName + " " + o.firstName) + '<div class="sub num">' + esc(o.phone) + "</div></td>" +
          '<td data-l="Доставка">' + esc(o.cityName) + '<div class="sub">' + esc(DELIVERY[o.deliveryType] || "") + "</div></td>" +
          '<td data-l="Сума" class="num"><b>' + uah(o.total) + '</b><div class="sub">' + qty + " шт · " + esc(PAYMENT[o.paymentType] || "") +
            (o.isPaid ? ' <span class="tag tag--ok">оплачено</span>' : "") + "</div></td>" +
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
    if (!ship && !closed) actions.push('<button class="btn' + (o.status === "CONFIRMED" ? " btn--primary" : "") + '" data-act="ttn">📦 Створити ТТН</button>');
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
        '<div class="sub">' + esc(dt(e.createdAt)) + " · " + esc(e.actor || "") + "</div></li>";
    }).join("");

    $("#drawer").innerHTML =
      '<div class="drawer__head"><h2>' + esc(o.number) + "</h2>" + badge(o.status) +
      '<button class="btn btn--ghost" data-act="close" title="Закрити">✕</button></div>' +
      '<div class="sub">' + esc(dt(o.createdAt)) + " · джерело: " + esc(SOURCE[o.source] || o.source) + "</div>" +
      (warnings.length ? '<div class="box">' + warnings.map(function (w) {
        return '<div><span class="tag tag--warn">⚠</span> ' + esc(WARN[w.payload.kind] || w.payload.kind) +
          (w.payload.kind === "total_mismatch" ? " (сайт: " + uah(w.payload.declared) + ", сервер: " + uah(w.payload.computed) + ")" : "") + "</div>";
      }).join("") + "</div>" : "") +
      '<div class="actions">' + actions.join("") + "</div>" +

      '<div class="box"><h3>Товари</h3><table class="table items"><tbody>' + items + "</tbody></table>" +
      '<div class="totals">' +
        (o.discount ? "<span>Знижка −" + uah(o.discount) + "</span>" : "") +
        (o.shippingCost ? "<span>Доставка " + uah(o.shippingCost) + "</span>" : "") +
        (o.codFee ? "<span>Комісія наложки " + uah(o.codFee) + "</span>" : "") +
        "<b>Разом " + uah(o.total) + "</b>" +
        '<span class="sub">' + esc(PAYMENT[o.paymentType] || o.paymentType) + (o.paymentMethod ? " (" + esc(o.paymentMethod) + ")" : "") +
        (o.isPaid ? ' <span class="tag tag--ok">оплачено</span>' : "") + "</span>" +
      "</div>" +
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
        "<dt>Спосіб</dt><dd>" + esc(DELIVERY[o.deliveryType] || o.deliveryType) + "</dd>" +
        "<dt>Місто</dt><dd>" + esc(o.cityName) + (o.cityRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "") + "</dd>" +
        "<dt>Куди</dt><dd>" + (place || "—") + (o.warehouseRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "") + "</dd>" +
        "<dt>Посилка</dt><dd>" + shipments + "</dd>" +
      "</dl>" +
      (ship ? "" : '<details style="margin-top:8px"><summary class="sub">Виправити доставку / отримувача</summary>' + editForm(o) + "</details>") +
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

  // ── Customers ──────────────────────────────────────────────
  function loadCustomers() {
    var q = $("#customerSearch").value.trim();
    api("/customers" + (q ? "?q=" + encodeURIComponent(q) : "")).then(function (d) {
      if (!d.items.length) {
        $("#customersList").innerHTML = '<div class="empty"><p>Клієнтів поки немає.</p></div>';
        return;
      }
      $("#customersList").innerHTML =
        '<table class="table"><thead><tr><th>Клієнт</th><th>Телефон</th><th>Місто</th><th>Замовлень</th><th>Отримано на</th><th>Останнє</th></tr></thead><tbody>' +
        d.items.map(function (c) {
          return '<tr class="row" data-customer="' + esc(c.id) + '"><td data-l="Клієнт">' + esc(c.fullName || "—") + '</td><td data-l="Телефон" class="num">' + esc(c.phone || "—") +
            '</td><td data-l="Місто">' + esc(c.cityName || "—") + '</td><td data-l="Замовлень" class="num">' + esc(c._count ? c._count.orders : c.totalOrders) +
            '</td><td data-l="Отримано на" class="num">' + uah(c.totalSpent) + '</td><td data-l="Останнє" class="num">' + (c.lastOrderAt ? esc(dt(c.lastOrderAt)) : "—") + "</td></tr>";
        }).join("") + "</tbody></table>";
    }).catch(function (e) { toast(e.message, true); });
  }
  var custTimer;
  $("#customerSearch").addEventListener("input", function () { clearTimeout(custTimer); custTimer = setTimeout(loadCustomers, 300); });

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
        : "ІІ-асистент вимкнений (на сервері не задано ANTHROPIC_API_KEY) — на всі повідомлення відповідає менеджер.";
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
      var lastText = last ? (last.direction === "OUT" ? (last.author === "ai" ? "🤖 " : "Ви: ") : "") + last.text : "";
      return '<button class="dlg' + (String(c.id) === String(dlg.currentId) ? " is-active" : "") + (c.unreadCount ? " is-unread" : "") +
        '" data-id="' + esc(c.id) + '">' +
        '<div class="dlg__top">' + chan(c.channel) + '<b class="dlg__name">' + esc(who(c)) + "</b>" +
        '<span class="sub">' + esc(dt(c.lastMessageAt)) + "</span></div>" +
        '<div class="dlg__last">' + esc(lastText.slice(0, 140)) + "</div>" +
        '<div class="dlg__tags">' +
        (c.unreadCount ? '<span class="count">' + c.unreadCount + "</span>" : "") +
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
      var cls = m.direction === "IN" ? "msg msg--in" : m.author === "ai" ? "msg msg--ai" : "msg msg--out";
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
    var warn = "";
    if (!c.windowOpen) warn = '<p class="notice">Минуло понад 24 години від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише.</p>';
    else if (!c.live) warn = '<p class="notice">Відправка в ' + esc(CHANNEL[c.channel] ? CHANNEL[c.channel][1] : c.channel) + " не налаштована на сервері — відповідь збережеться лише в CRM.</p>";

    $("#dialogView").innerHTML =
      '<div class="dv__head">' +
      '<button class="btn btn--ghost btn--sm dv__back" data-act="back">← Діалоги</button>' +
      '<h2 class="dv__title">' + chan(c.channel) + " " + esc(who(c)) + "</h2>" +
      '<label class="switch" title="' + (aiConfigured ? "ІІ-асистент відповідає сам" : "ІІ не налаштований на сервері") + '">' +
      '<input type="checkbox" data-act="ai"' + (c.aiEnabled ? " checked" : "") + "> ІІ відповідає</label>" +
      '<button class="btn btn--sm" data-act="order" data-write>🧾 Оформити замовлення</button>' +
      (c.status === "CLOSED"
        ? '<button class="btn btn--sm" data-act="reopen" data-write>Відкрити</button>'
        : '<button class="btn btn--sm" data-act="close" data-write>Закрити</button>') +
      "</div>" +
      (orders ? '<div class="dv__orders"><span class="sub">Замовлення:</span> ' + orders + "</div>" : "") +
      '<div class="dv__msgs" id="dvMsgs">' + renderMessages(c) + "</div>" +
      warn +
      '<form class="dv__compose" id="dvCompose">' +
      '<textarea id="dvText" class="inp" rows="2" maxlength="4000" placeholder="Відповідь клієнту… (Ctrl+Enter — надіслати)"' + (c.windowOpen ? "" : " disabled") + "></textarea>" +
      '<button class="btn btn--primary" type="submit"' + (c.windowOpen ? "" : " disabled") + ">Надіслати</button>" +
      "</form>" +
      '<p class="sub">Коли Ви відповідаєте, ІІ в цьому діалозі вимикається — увімкніть перемикач «ІІ відповідає», щоб повернути автовідповіді.</p>';
    var box = $("#dvMsgs");
    box.scrollTop = box.scrollHeight;
  }

  $("#dialogView").addEventListener("click", function (e) {
    var a = e.target.closest("[data-order]");
    if (a) { e.preventDefault(); openOrder(a.dataset.order); return; }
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
  var SOURCE_ICON = { SITE: "🌐", TELEGRAM: "✈️", INSTAGRAM: "📸", FACEBOOK: "💙", THREADS: "🧵", MANUAL: "✍️" };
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
      "</div>" +
      marketingRow(d.marketing) +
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
        '<section class="box"><h3>Звідки замовлення (30 дн.)</h3>' + sources + "</section>" +
        '<section class="box"><h3>Останні замовлення</h3><div class="lis">' + recent + "</div></section>" +
        '<section class="box"><h3>Непрочитані діалоги</h3><div class="lis">' + dialogs + "</div></section>" +
        '<section class="box"><h3>Топ товарів (30 дн.)</h3>' + (top ? '<table class="table items"><tbody>' + top + "</tbody></table>" : '<p class="sub">Ще немає продажів.</p>') + "</section>" +
        '<section class="box"><h3>Товари</h3><p>' + d.products.active + " у продажу · " + d.products.outOfStock + " немає в наявності · " + d.products.hidden + ' приховано</p>' +
          '<button class="btn btn--sm" data-go="products">Керувати товарами →</button></section>' +
      "</div>";
  }
  function marketingRow(m) {
    if (!m) return "";
    var a = m.adsToday, c = m.content || { scheduled: 0, awaiting: 0, publishedToday: 0, failed: 0 };
    return '<h2 class="h">Маркетинг</h2><div class="attns mk-row">' +
      '<button class="attn" data-go="marketing:ads"><b>' + (a ? money(a.spend, a.currency) : "—") + "</b><span>реклама сьогодні" + (m.adsDemo ? " (демо)" : "") + "</span></button>" +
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
        state.page = 1;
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
    api("/orders?" + qs).then(function (d) {
      var rows = [["Номер", "Дата", "Джерело", "Статус", "Прізвище", "Ім'я", "Телефон", "Місто", "Доставка", "Відділення/адреса", "Товари", "Сума", "Оплата", "Оплачено", "ТТН"]];
      d.items.forEach(function (o) {
        var ship = o.shipments && o.shipments[0];
        rows.push([o.number, new Date(o.createdAt).toLocaleString("uk-UA"), SOURCE[o.source] || o.source, STATUS_ONE[o.status] || o.status,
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
          "<dt>Місто</dt><dd>" + esc(c.cityName || "—") + "</dd>" +
          "<dt>Замовлень</dt><dd>" + esc(c.totalOrders) + "</dd>" +
          "<dt>Отримано на</dt><dd>" + uah(c.totalSpent) + "</dd>" +
          "<dt>Клієнт з</dt><dd>" + esc(dt(c.firstSeenAt)) + "</dd>" +
        "</dl></div>" +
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
    $("#productsList").innerHTML =
      '<table class="table"><thead><tr><th></th><th>Товар</th><th>Ціна, ₴</th><th>Стара ціна</th><th>Залишок</th><th>В наявності</th><th>Показувати</th></tr></thead><tbody>' +
      prod.list.map(function (p) {
        return '<tr class="row' + (p.isActive ? "" : " is-off") + '" data-product="' + esc(p.id) + '">' +
          "<td>" + img(p) + "</td>" +
          '<td data-l="Товар"><b>' + esc(p.name) + '</b><div class="sub">' + esc(p.sku) + (p.category ? " · " + esc(p.category) : "") + "</div></td>" +
          '<td data-l="Ціна"><input class="inp inp--num" type="number" min="1" data-f="price" value="' + esc(p.price) + '"' + ro + "></td>" +
          '<td data-l="Стара ціна"><input class="inp inp--num" type="number" min="1" data-f="oldPrice" placeholder="—" value="' + esc(p.oldPrice || "") + '"' + ro + "></td>" +
          '<td data-l="Залишок"><input class="inp inp--num" type="number" min="0" data-f="stockQty" placeholder="не веду" value="' + esc(p.stockQty == null ? "" : p.stockQty) + '"' + ro + "></td>" +
          '<td data-l="В наявності"><input type="checkbox" class="chk" data-f="inStock"' + (p.inStock ? " checked" : "") + ro + "></td>" +
          '<td data-l="Показувати"><input type="checkbox" class="chk" data-f="isActive"' + (p.isActive ? " checked" : "") + ro + "></td>" +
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
    api("/products/" + tr.dataset.product, { method: "PATCH", body: body }).then(function (d) {
      var i = prod.list.findIndex(function (x) { return String(x.id) === String(d.product.id); });
      if (i >= 0) prod.list[i] = d.product;
      tr.classList.toggle("is-off", !d.product.isActive);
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
        inp("stockQty", "Залишок, шт (порожньо — не веду облік)", "number", ' min="0"') +
        '<label class="field full">Фото (URL або шлях на сайті, напр. img/q40-ash-front.webp)<input class="inp" name="imageUrl" value="' + esc(p.imageUrl || "") + '"></label>' +
        '<label class="field full">Опис для ІІ-асистента<textarea class="inp" name="desc" rows="4">' + esc(p.desc || "") + "</textarea></label>" +
        '<label class="switch"><input type="checkbox" name="inStock"' + (p.inStock ? " checked" : "") + "> В наявності</label>" +
        '<label class="switch"><input type="checkbox" name="isActive"' + (p.isActive ? " checked" : "") + "> Показувати (ІІ пропонує, можна додати в замовлення)</label>" +
        '<div class="full" data-write><button class="btn btn--primary" type="submit">' + (isNew ? "Додати товар" : "Зберегти") + "</button></div>" +
      "</form>");
  }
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
      stockQty: num("stockQty"),
      imageUrl: String(f.get("imageUrl") || "").trim() || null,
      desc: String(f.get("desc") || "").trim(),
      inStock: f.get("inStock") === "on",
      isActive: f.get("isActive") === "on",
    };
    if (!id) body.sku = String(f.get("sku") || "").trim();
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
    }).catch(function (e) { toast(e.message, true); });
  }
  function renderSettings(s, tg, staff) {
    var i = s.integrations, st = s.settings;
    var card = function (title, ok, body) {
      return '<section class="box integ"><h3>' + (ok ? "🟢 " : "🟡 ") + esc(title) + "</h3>" + body + "</section>";
    };
    var integ =
      card("Telegram", i.telegram.token && i.telegram.orderChats > 0,
        "<p>" + chip(i.telegram.token, i.telegram.token ? "токен бота задано" : "немає TG_BOT_TOKEN") + " " +
        chip(i.telegram.orderChats > 0, "груп для замовлень: " + i.telegram.orderChats) + " " +
        chip(i.telegram.botRunning, i.telegram.botRunning ? "бот запущений" : "бот вимкнений (TG_BOT_DISABLED)") + "</p>" +
        '<p class="sub">Сповіщення про замовлення працюють, якщо задано токен і є хоча б одна група нижче.</p>') +
      card("Нова Пошта", i.novaPoshta.mode === "live" && i.novaPoshta.sender,
        "<p>" + chip(i.novaPoshta.mode === "live", i.novaPoshta.mode === "live" ? "справжній API" : "тестовий режим (ТТН 9999…)") + " " +
        chip(i.novaPoshta.sender, i.novaPoshta.sender ? "відправника задано" : "немає NP_SENDER_*") + "</p>" +
        '<p class="sub">Статуси посилок оновлюються кожні ' + esc(i.novaPoshta.statusSyncMinutes) + " хв.</p>") +
      card("Instagram / Facebook", i.meta.appSecret && i.meta.pageToken,
        "<p>" + chip(i.meta.appSecret, "App Secret") + " " + chip(i.meta.verifyToken, "Verify token") + " " +
        chip(i.meta.pageToken, "Page token") + " " + chip(i.meta.pageId, "Page ID") + "</p>" +
        (i.meta.webhookUrl ? '<p class="sub">Callback URL для Meta: <code class="mono sel">' + esc(i.meta.webhookUrl) + "</code></p>" : '<p class="sub">Задайте PUBLIC_URL, щоб побачити адресу вебхука.</p>')) +
      card("ІІ-асистент", i.ai.key && i.ai.enabled,
        "<p>" + chip(i.ai.key, i.ai.key ? "ключ Claude задано" : "немає ANTHROPIC_API_KEY") + " " +
        chip(i.ai.enabled, i.ai.enabled ? "увімкнений" : "вимкнений тут") + ' <span class="tag">' + esc(i.ai.model) + "</span></p>") +
      card("Маркетинг", i.marketing.adAccount && i.marketing.publish && i.marketing.publicUrl,
        "<p>" + chip(i.marketing.adAccount, i.marketing.adAccount ? "рекламний акаунт задано" : "немає META_AD_ACCOUNT_ID (демо)") + " " +
        chip(i.marketing.adsToken, "токен для реклами") + " " +
        chip(i.marketing.publish, i.marketing.publish ? "публікація сторіс/постів" : "публікація — тест (немає токена сторінки)") + " " +
        chip(i.marketing.publicUrl, i.marketing.publicUrl ? "картинки доступні Meta" : "PUBLIC_URL не https") + " " +
        chip(i.marketing.autopilot, i.marketing.autopilot ? "автопілот увімкнено" : "автопілот вимкнено") + "</p>" +
        '<button class="btn btn--sm" data-go-mk>Відкрити «Маркетинг» →</button>') +
      card("Каталог", i.catalog.source === "db",
        "<p>" + esc(i.catalog.items) + " товарів · джерело: " + esc({ db: "CRM → Товари", site: "сайт", file: "файл", none: "немає" }[i.catalog.source] || i.catalog.source) + "</p>") +
      card("Сайт і CRM", !!i.site.publicUrl,
        "<p class=\"sub\">Домени сайту: " + esc(i.site.origins.join(", ")) + "</p>" +
        (i.site.crmUrl ? '<p class="sub">CRM: <code class="mono sel">' + esc(i.site.crmUrl) + "</code></p>" : '<p class="sub">PUBLIC_URL не задано — кнопки «Відкрити в CRM» у Telegram не з\'являться.</p>'));

    var chats = tg.items.map(function (c) {
      return '<tr data-chat="' + esc(c.id) + '"' + (c.isActive ? "" : ' class="is-off"') + ">" +
        '<td data-l="Група"><b>' + esc(c.title || "без назви") + '</b><div class="sub mono">' + esc(c.chatId) + (c.isActive ? "" : " · бота видалено") + "</div></td>" +
        '<td data-l="Замовлення"><input type="checkbox" class="chk" data-cf="notifyOrders"' + (c.notifyOrders ? " checked" : "") + "></td>" +
        '<td data-l="Діалоги"><input type="checkbox" class="chk" data-cf="notifyDialogs"' + (c.notifyDialogs ? " checked" : "") + "></td>" +
        '<td data-l="Контент"><input type="checkbox" class="chk" data-cf="notifyContent"' + (c.notifyContent ? " checked" : "") + "></td>" +
        '<td><button class="btn btn--sm" data-test="' + esc(c.id) + '"' + (tg.canSend ? "" : " disabled") + '>Тест</button> ' +
        '<button class="btn btn--sm btn--ghost" data-cf-off="' + (c.isActive ? "0" : "1") + '">' + (c.isActive ? "Відключити" : "Повернути") + "</button></td></tr>";
    }).join("");
    var env = tg.envChats.length ? '<p class="sub">Також із змінних сервера (ORDER_NOTIFY_CHAT_IDS): <span class="mono">' + esc(tg.envChats.join(", ")) + "</span> — отримують усе.</p>" : "";

    var people = staff.items.map(function (u) {
      return '<tr data-staff="' + esc(u.id) + '"' + (u.isActive ? "" : ' class="is-off"') + ">" +
        '<td data-l="Хто"><b>' + esc(u.name) + '</b><div class="sub mono">' + esc(u.login) + "</div></td>" +
        '<td data-l="Роль"><select class="inp" data-sf="role">' + ["MANAGER", "VIEWER", "OWNER"].map(function (r) {
          return '<option value="' + r + '"' + (u.role === r ? " selected" : "") + ">" + esc(ROLE[r]) + "</option>";
        }).join("") + "</select></td>" +
        '<td data-l="Вхід" class="sub">' + (u.lastLoginAt ? esc(dt(u.lastLoginAt)) : "ще не входив") + "</td>" +
        '<td><button class="btn btn--sm" data-pw>Новий пароль</button> <button class="btn btn--sm btn--ghost" data-sf-active="' + (u.isActive ? "0" : "1") + '">' + (u.isActive ? "Вимкнути" : "Увімкнути") + "</button></td></tr>";
    }).join("");

    $("#tab-settings").innerHTML =
      '<h2 class="h">Інтеграції</h2><div class="grid-3">' + integ + "</div>" +
      '<p class="sub">Ключі й токени задаються лише в змінних сервера (Railway → Variables), тут видно тільки, чи вони є.</p>' +

      '<h2 class="h">ІІ-асистент</h2><form class="box" id="aiForm">' +
        '<label class="switch"><input type="checkbox" name="enabled"' + (st["ai.enabled"] ? " checked" : "") + "> ІІ відповідає клієнтам в Instagram / Facebook / Telegram</label>" +
        '<label class="field">Додаткові вказівки для ІІ (акції, тон, що не обіцяти). Діють з наступного повідомлення.' +
        '<textarea class="inp" name="instructions" rows="5" maxlength="4000" placeholder="Напр.: До неділі на всі Quencher 40oz знижка 10%. Звертайся на «Ви». Не обіцяй доставку в день замовлення.">' + esc(st["ai.instructions"]) + "</textarea></label>" +
        '<label class="switch"><input type="checkbox" name="every"' + (st["notify.everyMessage"] ? " checked" : "") + "> Сповіщати групи про кожне повідомлення клієнта (а не лише про перше непрочитане)</label>" +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти</button></div></form>' +

      '<h2 class="h">Telegram-групи</h2><div class="box">' +
        '<p class="sub">Як додати групу: додайте бота в групу → вона з\'явиться тут, увімкніть галочки. Або адмін пише в групі <code>/register</code>. Або вкажіть chat id вручну (бот підкаже його командою <code>/whoami</code>).</p>' +
        (chats ? '<table class="table"><thead><tr><th>Група</th><th>Замовлення</th><th>Діалоги</th><th title="Сторіс і пости автопілота на підтвердження">Контент</th><th></th></tr></thead><tbody>' + chats + "</tbody></table>" : '<p class="sub">Груп поки немає.</p>') + env +
        '<form id="chatForm" class="row-inline" style="margin-top:10px"><input class="inp" name="chatId" placeholder="chat id, напр. -1001234567890" required style="max-width:240px">' +
        '<input class="inp" name="title" placeholder="Назва (необов\'язково)" style="max-width:220px"><button class="btn btn--sm" type="submit">Додати групу</button></form>' +
      "</div>" +

      '<h2 class="h">Співробітники</h2><div class="box">' +
        '<p class="sub">Власник входить без логіна — паролем ADMIN_API_TOKEN. Менеджер: замовлення, діалоги, клієнти, товари. Перегляд: лише читання.</p>' +
        (people ? '<table class="table"><thead><tr><th>Хто</th><th>Роль</th><th>Останній вхід</th><th></th></tr></thead><tbody>' + people + "</tbody></table>" : "") +
        '<form id="staffForm" class="grid2" style="margin-top:10px">' +
          '<label class="field">Ім\'я<input class="inp" name="name" required></label>' +
          '<label class="field">Логін (латиницею)<input class="inp" name="login" required pattern="[a-zA-Z0-9._-]{3,40}" autocapitalize="none"></label>' +
          '<label class="field">Роль<select class="inp" name="role"><option value="MANAGER">менеджер</option><option value="VIEWER">перегляд</option><option value="OWNER">власник</option></select></label>' +
          '<label class="field">Пароль (від 10 символів)<input class="inp" name="password" type="text" required minlength="10" autocomplete="new-password"></label>' +
          '<div class="full"><button class="btn btn--sm" type="submit">Додати співробітника</button></div>' +
        "</form></div>";
  }
  $("#tab-settings").addEventListener("submit", function (e) {
    e.preventDefault();
    var f = new FormData(e.target);
    var req;
    if (e.target.id === "aiForm") {
      req = api("/settings", { method: "PATCH", body: {
        "ai.enabled": f.get("enabled") === "on",
        "ai.instructions": String(f.get("instructions") || "").trim(),
        "notify.everyMessage": f.get("every") === "on",
      } }).then(function () { toast("Налаштування ІІ збережено"); });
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
  $("#tab-settings").addEventListener("change", function (e) {
    var cf = e.target.dataset.cf;
    var row = e.target.closest("[data-chat]");
    if (cf && row) {
      var b = {};
      b[cf] = e.target.checked;
      api("/telegram-chats/" + row.dataset.chat, { method: "PATCH", body: b }).then(function () { toast("Збережено"); }).catch(function (ex) { toast(ex.message, true); loadSettings(); });
    }
    var srow = e.target.closest("[data-staff]");
    if (srow && e.target.dataset.sf === "role") {
      api("/staff/" + srow.dataset.staff, { method: "PATCH", body: { role: e.target.value } }).then(function () { toast("Роль змінено"); }).catch(function (ex) { toast(ex.message, true); loadSettings(); });
    }
  });
  $("#tab-settings").addEventListener("click", function (e) {
    if (e.target.closest("[data-go-mk]")) { mk.sub = "pages"; showTab("marketing"); return; }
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
    var pw = e.target.closest("[data-pw]");
    if (pw) {
      var p = prompt("Новий пароль (від 10 символів):");
      if (!p) return;
      api("/staff/" + pw.closest("[data-staff]").dataset.staff, { method: "PATCH", body: { password: p } })
        .then(function () { toast("Пароль змінено, старі сесії завершено"); }).catch(function (ex) { toast(ex.message, true); });
    }
  });

  // ── Маркетинг: реклама, сторінки, автопілот ────────────────
  var mk = { sub: "ads", period: "7d", products: null };
  var MK_SUB = { ads: "📈 Реклама", pages: "🔗 Сторінки", autopilot: "🤖 Автопілот" };
  var PERIOD = { today: "Сьогодні", "7d": "7 днів", "30d": "30 днів" };
  var C_STATUS = { DRAFT: "Чекає підтвердження", SCHEDULED: "Заплановано", PUBLISHING: "Публікується", PUBLISHED: "Опубліковано", FAILED: "Помилка", REJECTED: "Пропущено" };
  var C_TONE = { DRAFT: "s-NEW", SCHEDULED: "s-CONFIRMED", PUBLISHING: "s-SHIPPED", PUBLISHED: "s-DELIVERED", FAILED: "s-REFUSED", REJECTED: "s-CANCELLED" };
  var C_KIND = { STORY: "📱 Сторіс", POST: "🖼 Пост" };
  var CH_NAME = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook" };
  var CAMP = { ACTIVE: ["Активна", "s-DELIVERED"], PAUSED: ["На паузі", "s-CANCELLED"], CAMPAIGN_PAUSED: ["На паузі", "s-CANCELLED"], WITH_ISSUES: ["Є проблеми", "s-REFUSED"], IN_PROCESS: ["Обробка", "s-SHIPPED"] };

  function num(n, d) { return (Number(n) || 0).toLocaleString("uk-UA", { maximumFractionDigits: d == null ? 0 : d }); }
  function money(n, cur) { return n == null ? "—" : num(n, 2) + " " + (cur === "UAH" || !cur ? "₴" : cur); }
  function when(s) {
    if (!s) return "одразу після підтвердження";
    var d = new Date(s), now = new Date();
    var day = d.toDateString() === now.toDateString() ? "сьогодні" :
      d.toDateString() === new Date(now.getTime() + 86400000).toDateString() ? "завтра" : d.toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" });
    return day + " о " + d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  }

  function loadMarketing() {
    $("#mkSub").innerHTML = Object.keys(MK_SUB).map(function (k) {
      return '<button class="pill' + (mk.sub === k ? " is-active" : "") + '" data-mk="' + k + '">' + esc(MK_SUB[k]) + "</button>";
    }).join("");
    if (mk.sub === "ads") return loadAds();
    if (mk.sub === "pages") return loadPages();
    return loadAutopilot();
  }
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

  // Автопілот
  function loadAutopilot() {
    return api("/marketing/autopilot").then(renderAutopilot).catch(function (e) { toast(e.message, true); });
  }
  function contentCard(p, history) {
    var img = p.imageUrl ? '<img class="cp__img cp__img--' + p.kind.toLowerCase() + '" src="' + esc(p.imageUrl) + '" alt="" loading="lazy">' : '<div class="cp__img cp__img--empty">немає картинки</div>';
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
        chip(d.live.ai, d.live.ai ? "тексти пише ІІ" : "тексти за шаблоном (немає ключа Claude)") + "</p>" +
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
        '<div class="row-inline">' + ch("INSTAGRAM") + ch("FACEBOOK") + "</div>" +
        '<label class="field">Вказівки для ІІ: тон, акції, про що писати' +
          '<textarea class="inp" name="notes" rows="3" maxlength="2000"' + dis + ' placeholder="Напр.: до неділі −10% на Quencher 40oz; більше про IceFlow; без слова «дешево».">' + esc(s["autopilot.notes"]) + "</textarea></label>" +
        (owner ? '<button class="btn btn--primary btn--sm" type="submit">Зберегти</button>' : "") +
      "</form>" +
      '<section class="box"><h3>Згенерувати зараз</h3>' +
        '<p class="sub">ІІ візьме товар (акції й хіти — першими), напише текст і зробить картинку. Публікація чекатиме вашого підтвердження.</p>' +
        '<label class="field">Товар<select class="inp" id="genSku"><option value="">Автоматично</option></select></label>' +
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
      api("/marketing/content", { method: "POST", body: { kind: t.dataset.gen, sku: ($("#genSku") || {}).value || null } })
        .then(function () { toast("Готово — дивіться в черзі"); loadAutopilot(); })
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
      var save = cap && act !== "regenerate" ? api("/marketing/content/" + cid, { method: "PATCH", body: { caption: cap.value } }) : Promise.resolve();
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
      "autopilot.notes": f.notes.value,
    } }).then(function () { toast("Збережено"); setTimeout(loadAutopilot, f.enabled.checked ? 1500 : 0); }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Boot ───────────────────────────────────────────────────
  function refreshLists() { loadStats().catch(function () {}); loadOrders(); }
  function start(me) {
    state.user = me.user;
    document.body.classList.toggle("ro", !canWrite());
    document.body.classList.toggle("not-owner", !isOwner());
    $("#me").textContent = me.user.kind === "owner" ? "Власник" : me.user.name + " · " + (ROLE[me.user.role] || me.user.role);
    $("#login").hidden = true;
    $("#app").hidden = false;
    loadStats().catch(function () {});
    pollDialogs();
    var m = /^#order-(\d+)$/.exec(location.hash);
    var d = /^#dialog-(\d+)$/.exec(location.hash);
    if (m) { showTab("orders"); openOrder(m[1]); }
    else if (d) { showTab("dialogs"); openDialog(d[1]); }
    else if (location.hash === "#marketing") { mk.sub = "autopilot"; showTab("marketing"); }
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
