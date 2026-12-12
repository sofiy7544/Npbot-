/* Stanley CRM — vanilla JS, no build step. Talks to /api/crm/* with Bearer token. */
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

  var state = { status: "", q: "", page: 1, stats: null, current: null };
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
  function token() { return sessionStorage.getItem(TOKEN_KEY) || ""; }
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
        if (r.status === 401) { logout(); throw new Error(j.error || "Потрібен вхід"); }
        if (!r.ok || j.ok === false) throw new Error(j.error || "HTTP " + r.status);
        return j;
      });
    });
  }

  // ── Auth ───────────────────────────────────────────────────
  function showLogin() { $("#app").hidden = true; $("#login").hidden = false; $("#loginToken").focus(); }
  function logout() { sessionStorage.removeItem(TOKEN_KEY); closeDrawer(); showLogin(); }
  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#loginError");
    err.hidden = true;
    sessionStorage.setItem(TOKEN_KEY, $("#loginToken").value.trim());
    api("/me").then(start).catch(function (ex) {
      sessionStorage.removeItem(TOKEN_KEY);
      err.textContent = ex.message;
      err.hidden = false;
      $("#login").hidden = false;
    });
  });
  $("#logout").addEventListener("click", logout);

  // ── Tabs ───────────────────────────────────────────────────
  $("#tabs").addEventListener("click", function (e) {
    var b = e.target.closest(".tab");
    if (!b) return;
    document.querySelectorAll(".tab").forEach(function (x) { x.classList.toggle("is-active", x === b); });
    ["orders", "customers", "dialogs"].forEach(function (t) { $("#tab-" + t).hidden = t !== b.dataset.tab; });
    if (b.dataset.tab === "customers") loadCustomers();
  });

  // ── Stats + status pills ───────────────────────────────────
  function loadStats() {
    return api("/stats").then(function (s) {
      state.stats = s;
      var c = s.byStatus || {};
      var all = Object.keys(c).reduce(function (a, k) { return a + c[k]; }, 0);
      $("#stats").innerHTML =
        stat(c.NEW || 0, "нових — потрібна дія") +
        stat(c.CONFIRMED || 0, "підтверджених — до відправки") +
        stat(c.SHIPPED || 0, "у дорозі") +
        stat(s.ordersLast30d, "замовлень за 30 днів") +
        stat(uah(s.deliveredRevenueLast30d), "отримано клієнтами за 30 днів");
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
    document.querySelectorAll(".pill").forEach(function (x) { x.classList.toggle("is-active", x === b); });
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
          return '<tr><td data-l="Клієнт">' + esc(c.fullName || "—") + '</td><td data-l="Телефон" class="num">' + esc(c.phone || "—") +
            '</td><td data-l="Місто">' + esc(c.cityName || "—") + '</td><td data-l="Замовлень" class="num">' + esc(c._count ? c._count.orders : c.totalOrders) +
            '</td><td data-l="Отримано на" class="num">' + uah(c.totalSpent) + '</td><td data-l="Останнє" class="num">' + (c.lastOrderAt ? esc(dt(c.lastOrderAt)) : "—") + "</td></tr>";
        }).join("") + "</tbody></table>";
    }).catch(function (e) { toast(e.message, true); });
  }
  var custTimer;
  $("#customerSearch").addEventListener("input", function () { clearTimeout(custTimer); custTimer = setTimeout(loadCustomers, 300); });

  // ── Boot ───────────────────────────────────────────────────
  function refreshLists() { loadStats().catch(function () {}); loadOrders(); }
  function start() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    refreshLists();
    var m = /^#order-(\d+)$/.exec(location.hash);
    if (m) openOrder(m[1]);
  }
  setInterval(function () { if (token() && !$("#app").hidden && $("#drawer").hidden) refreshLists(); }, 60000);

  if (token()) api("/me").then(start).catch(showLogin);
  else showLogin();
})();
