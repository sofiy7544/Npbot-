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
    paid: "Оплата", ttn_created: "Створено ТТН", ttn_failed: "Помилка ТТН", ttn_requested: "Запит на ТТН у Posta", ttn_approved: "ТТН підтверджено в Posta", ttn_rejected: "ТТН скасовано в Posta", ttn_request_failed: "Запит на ТТН не надіслано", dialog_linked: "Прив'язано до діалогу", np_status: "Статус НП", warning: "Увага",
    receipt: "Чек клієнта", receipt_checked: "Чек перевірено", pay_link: "Посилання на оплату", ttn_deleted: "ТТН видалена", ttn_delete_failed: "Не вдалося видалити ТТН", assigned: "Відповідальний",
  };
  var WARN = {
    total_mismatch: "Сума на сайті не збігається з перерахунком",
    pay_link_failed: "Покупець не отримав посилання на оплату — надішліть його («💳 Посилання на оплату»)",
    phone_invalid: "Телефон не схожий на український мобільний",
    item_without_price: "Є товар без ціни — перевірте суму",
    unknown_product: "Невідомий товар — артикула немає в «Товарах»",
    insufficient_stock: "Недостатньо на складі — продано більше, ніж є",
    stock_deferred: "Велике замовлення без входу — товар зарезервується після підтвердження",
    mono_amount_short: "Оплата Mono менша, ніж треба сплатити",
  };

  var ROLE = { OWNER: "власник", MANAGER: "менеджер", VIEWER: "перегляд" };
  // Мови й теми (етап 5): словник у i18n.js, переклад інтерфейсу — там само.
  var I18N = window.CRM_I18N || null;
  function t(key, vars) { return I18N ? I18N.t(key, vars) : key; }
  var i18 = t; // там, де t у функції зайнято під елемент
  /** Форма слова після числа (uk/ru): 1, 21 → one; 2–4, 22–24 → few; 0, 5–20, 11–14 → many. */
  function plural(n, one, few, many) {
    var m = Math.abs(Math.floor(Number(n) || 0)) % 100, d = m % 10;
    if (m > 10 && m < 20) return many;
    return d === 1 ? one : d >= 2 && d <= 4 ? few : many;
  }
  function loc() { return I18N ? I18N.locale() : "uk-UA"; }
  var state = { status: "", q: "", page: 1, stats: null, current: null, user: null, tab: "overview", lastOrders: [], notes: {}, opening: null };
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

  // ── Етап 11: iOS-примітиви (іконки, рядки списків, аватари) ─────────
  function icon(id, cls) { return '<svg class="ico' + (cls ? " " + cls : "") + '" aria-hidden="true"><use href="#i-' + id + '"/></svg>'; }
  var CHEV = icon("chevron", "chev");
  var SRC_ICO = { SITE: "globe", TELEGRAM: "telegram", INSTAGRAM: "instagram", FACEBOOK: "facebook", THREADS: "threads", TIKTOK: "tiktok", MANUAL: "pencil" };
  function srcIcon(s) { return '<span class="srow__src" title="' + esc(SOURCE[s] || s) + '">' + icon(SRC_ICO[s] || "globe") + "</span>"; }
  function initials(name) {
    var p = String(name || "").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
    // Array.from, а не charAt: «красиві» літери й символи з ніків займають два знаки — половина показувалась як «�».
    var first = function (w) { return w ? Array.from(w)[0] : ""; };
    return (first(p[0] || "?") + first(p[1])).toUpperCase();
  }
  /** Рядок згрупованого списку. o = { icon, tone, title, sub, value, chev, attrs, tag, cls } */
  function cell(o) {
    var tag = o.tag || "button";
    return "<" + tag + ' class="cell' + (o.icon ? " cell--icon" : "") + (o.cls ? " " + o.cls : "") + '"' + (tag === "button" ? ' type="button"' : "") + (o.attrs || "") + ">" +
      (o.icon ? '<span class="cell__icon' + (o.tone ? " cell__icon--" + o.tone : "") + '">' + icon(o.icon) + "</span>" : "") +
      '<span class="cell__body"><span class="cell__title">' + (o.html ? o.title : esc(o.title)) + "</span>" + (o.sub ? '<span class="cell__sub">' + (o.subHtml ? o.sub : esc(o.sub)) + "</span>" : "") + "</span>" +
      (o.value != null && o.value !== "" ? '<span class="cell__value">' + o.value + "</span>" : "") +
      (o.chev === false ? "" : CHEV) + "</" + tag + ">";
  }
  function group(header, inner, footer) {
    return '<section class="group">' + (header ? '<h2 class="group__h">' + esc(header) + "</h2>" : "") +
      '<div class="list-inset">' + inner + "</div>" + (footer ? '<p class="group__f">' + footer + "</p>" : "") + "</section>";
  }
  function stepper(name, value, attrs) {
    return '<span class="stepper"><button type="button" data-step="-1" aria-label="Менше">−</button>' +
      '<input type="number" inputmode="numeric" name="' + name + '" value="' + esc(value == null ? "" : value) + '"' + (attrs || "") + ">" +
      '<button type="button" data-step="1" aria-label="Більше">+</button></span>';
  }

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
        if (!r.ok || j.ok === false) { var err = new Error(j.error || "HTTP " + r.status); err.code = j.code || null; err.status = r.status; throw err; }
        return j;
      });
    });
  }

  // ── Auth ───────────────────────────────────────────────────
  function showLogin() { $("#app").hidden = true; $("#login").hidden = false; $("#loginToken").focus(); }
  function logout() { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY); state.current = null; state.notes = {}; dlg.drafts = {}; dlg.priv = {}; closeDrawer(); showLogin(); }
  $("#loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("#loginError");
    err.hidden = true;
    if (!$("#loginToken").value) { err.textContent = "Введіть пароль"; err.hidden = false; $("#loginToken").focus(); return; }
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
  // Екран входу: показати пароль; «Забули пароль?» і «Створити акаунт» — чесні підказки (самореєстрації немає).
  $("#loginEye").addEventListener("click", function () {
    var f = $("#loginToken"), show = f.type === "password";
    f.type = show ? "text" : "password";
    this.setAttribute("aria-pressed", String(show));
    this.setAttribute("aria-label", show ? "Сховати пароль" : "Показати пароль");
    f.focus();
  });
  $("#loginForm").addEventListener("click", function (e) {
    var b = e.target.closest("[data-login-help]"); if (!b) return;
    var h = $("#loginHelp");
    h.textContent = b.getAttribute("data-login-help") === "forgot"
      ? "Пароль менеджера скидає власник: Налаштування → Команда → «Новий пароль». Пароль власника задається на сервері (ADMIN_API_TOKEN)."
      : "Акаунти менеджерів створює власник: Налаштування → Команда → додати співробітника. Самостійної реєстрації немає — так ніхто сторонній не потрапить у CRM.";
    h.hidden = false;
  });
  // Етап 9: «Вийти» завершує сесію й на сервері (власник може бачити й завершувати сесії менеджерів).
  function doLogout() {
    var tk = token();
    if (tk) fetch("/api/crm/logout", { method: "POST", headers: { Authorization: "Bearer " + tk } }).catch(function () {});
    logout();
  }
  $("#logout").addEventListener("click", doLogout);

  // ── Навігація (етап 11): нижня панель вкладок на телефоні, бічна панель на комп'ютері ──
  function onNav(e) {
    var b = e.target.closest("[data-tab]");
    if (b) { go(b.dataset.tab, b.dataset.sub); return; }
    if (e.target.closest("[data-account]")) openAccount();
  }
  $("#sidebar").addEventListener("click", onNav);
  $("#tabbar").addEventListener("click", onNav);
  // Редизайн, крок 2: згортання бічної панелі до іконок (запам'ятовується в браузері).
  var SB_KEY = "stanley_crm_sidebar";
  function setSidebarMini(mini) {
    document.documentElement.toggleAttribute("data-sb-mini", mini);
    var b = $("#sbCollapse"), label = mini ? "Розгорнути меню" : "Згорнути меню";
    b.title = label; b.setAttribute("aria-label", label); b.setAttribute("aria-pressed", String(mini));
    // Підказки з назвою розділу, коли видно лише іконки.
    document.querySelectorAll("#sidebar .tab").forEach(function (x) {
      var s = x.querySelector("span");
      if (mini && s) x.title = s.textContent; else if (!x.hasAttribute("data-account") && x.id !== "logout") x.removeAttribute("title");
    });
    try { localStorage.setItem(SB_KEY, mini ? "mini" : ""); } catch (e) { /* private mode */ }
  }
  $("#sbCollapse").addEventListener("click", function () { setSidebarMini(!document.documentElement.hasAttribute("data-sb-mini")); });
  try { if (localStorage.getItem(SB_KEY) === "mini") setSidebarMini(true); } catch (e) { /* private mode */ }
  /** Перехід у розділ; sub — підрозділ («Склад» у Товарах, «Медіа» в Маркетингу). */
  function go(tab, sub) {
    if (tab === "products" && sub) { wh.view = sub === "stock" ? "stock" : sub === "catalog" ? "catalog" : sub; }
    if (tab === "marketing" && sub) mk.sub = sub;
    if (tab === "settings" && sub !== undefined) setv.section = sub || "";
    if (tab === state.tab && tab === "dialogs" && dlg.currentId) closeDialogView();
    showTab(tab);
  }
  var TABS = ["overview", "orders", "dialogs", "social", "customers", "products", "marketing", "analytics", "finance", "purchases", "schema", "settings", "more"];
  var MAIN_TABS = ["overview", "orders", "dialogs", "customers"];
  function navKey() {
    if (state.tab === "products") return "products:" + (wh.view === "stock" ? "stock" : "catalog");
    if (state.tab === "marketing") return mk.sub === "media" ? "marketing:media" : "marketing";
    return state.tab;
  }
  function markNav() {
    var key = navKey();
    document.querySelectorAll("#sidebar .tab[data-tab]").forEach(function (x) {
      var k = x.dataset.tab + (x.dataset.sub && x.dataset.sub !== "catalog" ? ":" + x.dataset.sub : x.dataset.tab === "products" ? ":catalog" : "");
      var on = k === key;
      x.classList.toggle("is-active", on);
      if (on) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current");
    });
    var phoneKey = MAIN_TABS.indexOf(state.tab) >= 0 ? state.tab : "more";
    document.querySelectorAll("#tabbar [data-tab]").forEach(function (x) {
      var on = x.dataset.tab === phoneKey;
      x.classList.toggle("is-active", on);
      if (on) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current");
    });
  }
  function setNavTitle() {
    var el = $("#tab-" + state.tab);
    var h = el && el.querySelector(".lt h1");
    $("#navTitle").textContent = h ? h.textContent : "";
  }
  // Етап 7: зміна відповідального в картці замовлення (список команди підвантажується при відкритті).
  function fillAssignee(e) {
    if (e.target.id !== "assignee" || e.target.dataset.loaded) return;
    loadTeam().then(function () {
      var cur = state.current && state.current.assigneeId;
      e.target.innerHTML = assigneeOptions(cur);
      e.target.dataset.loaded = "1";
    });
  }
  $("#drawer").addEventListener("focusin", fillAssignee);
  $("#drawer").addEventListener("pointerdown", fillAssignee);
  $("#drawer").addEventListener("change", function (e) {
    if (e.target.id !== "assignee" || !state.current) return;
    var o = state.current, v = e.target.value || null;
    api("/orders/" + o.id, { method: "PATCH", body: { assigneeId: v } })
      .then(function (d) { toast(v ? "Призначено: " + (d.order.assignee ? d.order.assignee.name : "") : "Менеджера знято"); renderDrawer(d.order); refreshLists(); })
      .catch(function (ex) { toast(ex.message, true); });
  });
  $("#ordersMine").addEventListener("click", function () {
    state.mine = !state.mine;
    this.setAttribute("aria-pressed", String(state.mine));
    this.classList.toggle("is-active", state.mine);
    state.page = 1;
    loadOrders();
  });
  function showTab(name) {
    if (TABS.indexOf(name) < 0) name = "overview";
    if ((name === "settings" || name === "analytics" || name === "finance" || name === "purchases") && !isOwner()) name = "overview";
    if (name === "social" && !socialEnabled()) name = "overview"; // 18.12.2026: соцмережі вимкнені в «Діалогах»
    if (state.tab === "schema" && name !== "schema" && window.CRM_SCHEMA) window.CRM_SCHEMA.unmount();
    state.tab = name;
    if (typeof renderBulkBar === "function") setTimeout(renderBulkBar, 0);
    document.body.classList.toggle("has-chat", name === "dialogs" && !!dlg.currentId);
    TABS.forEach(function (t) { $("#tab-" + t).hidden = t !== name; });
    markNav();
    try { localStorage.setItem("stanley_crm_tab", name); } catch (e) { /* private mode */ }
    if (name === "overview") loadOverview();
    if (name === "orders") refreshLists();
    if (name === "customers") loadCustomers();
    if (name === "dialogs") loadDialogs();
    if (name === "products") loadProducts();
    if (name === "marketing") loadMarketing();
    if (name === "settings") { applySetSection(); loadSettings(); }
    if (name === "analytics") loadAnalytics();
    if (name === "finance") loadFinance();
    if (name === "purchases") loadPurchases();
    if (name === "social") loadSocial();
    if (name === "more") renderMore();
    if (name === "schema" && window.CRM_SCHEMA) window.CRM_SCHEMA.mount($("#schemaRoot"), CRM, isOwner());
    setNavTitle();
    window.scrollTo(0, 0);
    onScroll();
  }
  // Великий заголовок згортається в компактну шапку під час прокрутки (як в iOS).
  function onScroll() { document.body.classList.toggle("is-scrolled", window.scrollY > 44); }
  window.addEventListener("scroll", onScroll, { passive: true });

  // «Ще» (телефон): решта розділів згрупованим списком + мова, оформлення, вихід.
  function renderMore() {
    var u = state.user || {};
    $("#moreBody").innerHTML =
      group("", cell({ icon: "person", tone: "grey", title: u.kind === "owner" ? "Власник" : (u.name || ""), sub: u.kind === "owner" ? "StanSmay CRM" : ROLE[u.role] || u.role, chev: false, cls: "cell--static", tag: "div" })) +
      group("Магазин",
        cell({ icon: "products", title: "Товари", attrs: ' data-tab="products" data-sub="catalog"' }) +
        cell({ icon: "stock", tone: "orange", title: "Склад", attrs: ' data-tab="products" data-sub="stock"' }) +
        cell({ icon: "calc", tone: "teal", title: "Інвентаризація", attrs: ' data-tab="products" data-sub="inventory"' }) +
        cell({ icon: "bell", tone: "indigo", title: "Лист очікування", attrs: ' data-tab="products" data-sub="waitlist"' })) +
      group("Маркетинг і дані",
        cell({ icon: "marketing", tone: "pink", title: "Маркетинг", attrs: ' data-tab="marketing" data-sub="' + (isOwner() ? "ads" : "autopilot") + '"' }) +
        (isOwner() ? cell({ icon: "analytics", tone: "blue", title: "Аналітика", attrs: ' data-tab="analytics"' }) : "") +
        (socialEnabled() ? cell({ icon: "instagram", tone: "pink", title: "Соцмережі", attrs: ' data-tab="social"' }) : "") +
        (isOwner() ? cell({ icon: "calc", tone: "ok", title: "Фінанси", attrs: ' data-tab="finance"' }) : "") +
        (isOwner() ? cell({ icon: "truck", tone: "info", title: "Закупівлі", attrs: ' data-tab="purchases"' }) : "") +
        (isOwner() ? cell({ icon: "media", tone: "teal", title: "Медіа", attrs: ' data-tab="marketing" data-sub="media"' }) : "") +
        cell({ icon: "schema", tone: "indigo", title: "Схема", attrs: ' data-tab="schema"' })) +
      (isOwner() ? group("", cell({ icon: "settings", tone: "grey", title: "Налаштування", attrs: ' data-tab="settings" data-sub=""' })) : "") +
      prefsGroup() +
      group("", '<button type="button" class="cell cell--center cell--danger" data-logout>Вийти</button>');
    syncPrefSegs();
  }
  $("#moreBody").addEventListener("click", function (e) {
    if (e.target.closest("[data-logout]")) { doLogout(); return; }
    var b = e.target.closest("[data-tab]");
    if (b) go(b.dataset.tab, b.dataset.sub);
  });
  /** Мова й оформлення — сегментовані перемикачі (у «Ще», у «Налаштуваннях», в аркуші облікового запису). */
  function prefsGroup() {
    return group("Мова",
      '<div class="cell cell--static"><span class="cell__icon cell__icon--blue">' + icon("globe") + '</span><span class="cell__body"><span class="cell__title">Мова</span></span>' +
      '<div class="seg" data-pref-seg="lang" role="group" aria-label="Мова"><button type="button" data-pref-val="uk">UA</button><button type="button" data-pref-val="ru">RU</button><button type="button" data-pref-val="en">EN</button></div></div>') +
      group("Оформлення",
      '<div class="cell cell--static"><span class="cell__icon cell__icon--grey">' + icon("appearance") + '</span><span class="cell__body"><span class="cell__title">Тема</span></span>' +
      '<div class="seg" data-pref-seg="theme" role="group" aria-label="Тема"><button type="button" data-pref-val="">Авто</button><button type="button" data-pref-val="light">Світла</button><button type="button" data-pref-val="dark">Темна</button></div></div>' +
      // Сезонний ефект (seasons.js): «Авто» — за порою року в Києві
      '<div class="cell cell--stack cell--static"><span class="cell__head"><span class="cell__icon cell__icon--teal">' + icon("sparkles") + '</span><span class="cell__body"><span class="cell__title">Сезонний ефект</span></span></span>' +
      '<div class="seg seg--fill seg--season" data-pref-seg="season" role="group" aria-label="Сезонний ефект"><button type="button" data-pref-val="">Авто</button><button type="button" data-pref-val="winter">Зима</button><button type="button" data-pref-val="spring">Весна</button><button type="button" data-pref-val="summer">Літо</button><button type="button" data-pref-val="autumn">Осінь</button><button type="button" data-pref-val="off">Вимкнено</button></div></div>' +
      '<div class="cell cell--stack cell--static"><span class="cell__head"><span class="cell__icon cell__icon--teal">' + icon("sparkles") + '</span><span class="cell__body"><span class="cell__title">Інтенсивність</span></span></span>' +
      '<div class="seg seg--fill" data-pref-seg="seasonLevel" role="group" aria-label="Інтенсивність"><button type="button" data-pref-val="subtle">Ледь помітно</button><button type="button" data-pref-val="normal">Звичайно</button></div></div>',
      "«Авто» — як у системі телефону чи комп'ютера.<br><span>Ефект «Авто» — за порою року (за київським часом).</span>");
  }
  function openAccount() {
    var u = state.user || {};
    openPanel(head(u.kind === "owner" ? "Власник" : u.name || "") + prefsGroup() +
      group("", '<button type="button" class="cell cell--center cell--danger" data-logout>Вийти</button>'));
    syncPrefSegs();
  }
  function isOwner() { return !!state.user && state.user.role === "OWNER"; }
  function canWrite() { return !!state.user && state.user.role !== "VIEWER"; }

  // ── Stats + status pills ───────────────────────────────────
  function setBadge(kind, n) {
    document.querySelectorAll('[data-badge="' + kind + '"]').forEach(function (el) {
      el.textContent = n > 99 ? "99+" : String(n || 0);
      el.hidden = !n;
    });
  }
  // Етап 11: сегментований перемикач «Нові · В роботі · Відправлені · Усі»; решта статусів — у «Фільтрах».
  var SEG_STATUS = [["NEW", "Нові"], ["CONFIRMED", "В роботі"], ["SHIPPED", "Відправлені"], ["", "Усі"]];
  function renderStatusSeg() {
    var c = (state.stats && state.stats.byStatus) || {};
    $("#statusPills").innerHTML = SEG_STATUS.map(function (p) {
      var on = state.status === p[0];
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-status="' + p[0] + '">' + esc(p[1]) +
        (p[0] && c[p[0]] ? "<i>" + c[p[0]] + "</i>" : "") + "</button>";
    }).join("");
    renderActiveFilters();
  }
  function loadStats() {
    return api("/stats").then(function (s) {
      state.stats = s;
      var c = s.byStatus || {};
      setBadge("orders", c.NEW || 0);
      renderStatusSeg();
    });
  }
  function stat(v, label) { return '<div class="stat"><b>' + esc(v) + "</b><span>" + esc(label) + "</span></div>"; }
  $("#statusPills").addEventListener("click", function (e) {
    var b = e.target.closest("[data-status]");
    if (!b) return;
    state.status = b.dataset.status;
    state.page = 1;
    renderStatusSeg();
    loadOrders();
  });
  /** Активні фільтри — чипи з ✕ над списком. */
  function renderActiveFilters() {
    var chips = [];
    if (state.status && !SEG_STATUS.some(function (p) { return p[0] === state.status; })) chips.push(["status", STATUS[state.status] || state.status]);
    if (state.source) chips.push(["source", SOURCE[state.source] || state.source]);
    if (state.callback) chips.push(["callback", "📞 Передзвонити"]);
    if (state.receipt) chips.push(["receipt", "🧾 Чек отримано — перевірити"]);
    $("#activeFilters").innerHTML = chips.map(function (c) {
      return '<button type="button" class="chip is-active" data-clear="' + c[0] + '">' + esc(c[1]) + " " + icon("close") + "</button>";
    }).join("");
    $("#filtersMark").hidden = !chips.length;
  }
  $("#activeFilters").addEventListener("click", function (e) {
    var b = e.target.closest("[data-clear]");
    if (!b) return;
    var k = b.dataset.clear;
    if (k === "status") state.status = "";
    else state[k] = k === "source" ? "" : false;
    state.page = 1;
    renderStatusSeg();
    loadOrders();
  });
  // Аркуш «Фільтри»: усі статуси, джерело, «Передзвонити», чеки, вивантаження CSV.
  $("#ordersFilters").addEventListener("click", openOrderFilters);
  function openOrderFilters() {
    var c = (state.stats && state.stats.byStatus) || {};
    var all = Object.keys(c).reduce(function (a, k) { return a + c[k]; }, 0);
    var check = function (on) { return on ? icon("check", "chev") : ""; };
    var stRows = [["", "Усі", all]].concat(Object.keys(STATUS).map(function (k) { return [k, STATUS[k], c[k] || 0]; })).map(function (p) {
      return cell({ title: p[1], value: '<span class="cell__count">' + p[2] + "</span>" + check(state.status === p[0]), chev: false, attrs: ' data-f-status="' + p[0] + '"' });
    }).join("");
    var srcRows = [["", "Усі джерела"]].concat(Object.keys(SOURCE).map(function (k) { return [k, SOURCE[k]]; })).map(function (p) {
      return cell({ icon: p[0] ? SRC_ICO[p[0]] : "globe", tone: "grey", title: p[0] ? p[1].charAt(0).toUpperCase() + p[1].slice(1) : p[1], value: check((state.source || "") === p[0]), chev: false, attrs: ' data-f-source="' + p[0] + '"' });
    }).join("");
    openPanel(head("Фільтри") +
      group("Статус", stRows) +
      group("Звідки", srcRows) +
      group("Показати лише",
        '<label class="cell cell--static switch"><input type="checkbox" data-f-flag="callback"' + (state.callback ? " checked" : "") + '> <span>📞 Заявки «Передзвонити»</span></label>' +
        '<label class="cell cell--static switch"><input type="checkbox" data-f-flag="receipt"' + (state.receipt ? " checked" : "") + '> <span>🧾 Чек отримано — перевірити</span></label>') +
      group("", cell({ icon: "doc", tone: "grey", title: "⬇︎ CSV", sub: "Завантажити поточний список у таблицю", attrs: " data-f-csv" })) +
      '<div class="sheet__foot sheet__foot--any"><button type="button" class="btn btn--primary btn--lg" data-close>Готово</button></div>');
  }
  $("#drawer").addEventListener("click", function (e) {
    var b = e.target.closest("[data-f-status],[data-f-source],[data-f-csv]");
    if (!b) return;
    if (b.hasAttribute("data-f-csv")) { exportCsv(); return; }
    if (b.dataset.fStatus !== undefined) state.status = b.dataset.fStatus;
    if (b.dataset.fSource !== undefined) state.source = b.dataset.fSource;
    state.page = 1;
    renderStatusSeg();
    loadOrders();
    var keep = $("#drawer").scrollTop;
    openOrderFilters();
    $("#drawer").scrollTop = keep;
  });
  $("#drawer").addEventListener("change", function (e) {
    var f = e.target.dataset.fFlag;
    if (!f) return;
    state[f] = e.target.checked;
    state.page = 1;
    renderStatusSeg();
    loadOrders();
  });
  var searchTimer;
  $("#search").addEventListener("input", function (e) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { state.q = e.target.value.trim(); state.page = 1; loadOrders(); }, 300);
  });

  // ── Orders list ────────────────────────────────────────────
  // Редизайн, крок 4: вигляд замовлень на комп'ютері — список (як був), таблиця або канбан за статусами.
  var ORDER_VIEWS = ["list", "table", "board"];
  state.view = "list";
  try { var sv = localStorage.getItem("stanley_crm_orders_view"); if (ORDER_VIEWS.indexOf(sv) >= 0) state.view = sv; } catch (e) { /* private mode */ }
  function isDesk() { return window.matchMedia("(min-width: 768px)").matches; }
  function orderView() { return isDesk() ? state.view : "list"; }
  function markOrderView() {
    var v = orderView();
    document.querySelectorAll("#ordersView [data-view]").forEach(function (b) {
      var on = b.dataset.view === v;
      b.classList.toggle("is-active", on); b.setAttribute("aria-pressed", String(on));
    });
    $("#ordersBoard").hidden = v !== "board";
    $("#ordersList").hidden = v === "board";
    $("#pager").hidden = v === "board";
    $("#statusPills").hidden = v === "board";
    $("#ordersList").classList.toggle("list-inset--table", v === "table");
    $("#ordersViewNote").textContent = v === "board" ? "Статус змінюється кнопкою дії: вона ж резервує й списує склад." : "";
  }
  $("#ordersView").addEventListener("click", function (e) {
    var b = e.target.closest("[data-view]");
    if (!b) return;
    state.view = b.dataset.view;
    try { localStorage.setItem("stanley_crm_orders_view", state.view); } catch (er) { /* private mode */ }
    state.page = 1;
    loadOrders();
  });
  function orderFilterQs(extra) {
    var qs = new URLSearchParams(extra);
    if (state.q) qs.set("q", state.q);
    if (state.source) qs.set("source", state.source);
    if (state.callback) qs.set("callback", "1");
    if (state.receipt) qs.set("receipt", "1");
    if (state.mine) qs.set("assignee", "me");
    return qs;
  }
  var BOARD_COLS = [["NEW", "Нові"], ["CONFIRMED", "В роботі"], ["SHIPPED", "Відправлені"], ["DELIVERED", "Отримані"]];
  function loadBoard() {
    return Promise.all(BOARD_COLS.map(function (c) { return api("/orders?" + orderFilterQs({ page: "1", pageSize: "30", status: c[0] })); }))
      .then(function (cols) {
        state.lastOrders = [].concat.apply([], cols.map(function (d) { return d.items; }));
        $("#ordersBoard").innerHTML = cols.map(function (d, i) {
          var c = BOARD_COLS[i];
          return '<section class="board__col"><header class="board__h"><span class="badge s-' + c[0] + '">' + esc(c[1]) + '</span><span class="sub num">' + d.total + "</span></header>" +
            '<div class="board__list">' + (d.items.map(boardCard).join("") || '<p class="sub board__empty">Порожньо</p>') +
            (d.total > d.items.length ? '<button type="button" class="btn btn--sm btn--ghost" data-board-more="' + c[0] + '">Ще ' + (d.total - d.items.length) + " →</button>" : "") +
            "</div></section>";
        }).join("");
      }).catch(function (e) { toast(e.message, true); });
  }
  function boardCard(o) {
    var qty = o.items.reduce(function (a, it) { return a + it.qty; }, 0);
    var na = nextAction(o);
    return '<article class="ocard" data-id="' + esc(o.id) + '" tabindex="0">' +
      '<div class="ocard__top"><b class="num">' + esc(o.number) + '</b><span class="sub">' + esc(dt(o.createdAt)) + "</span></div>" +
      '<div class="ocard__name">' + esc((o.lastName + " " + o.firstName).trim() || o.phone) + "</div>" +
      '<div class="ocard__meta"><b class="num">' + uah(o.total) + '</b><span class="sub">' + esc(qty + " шт" + (o.cityName ? " · " + o.cityName : "")) + "</span></div>" +
      (payTag(o) ? '<div class="ocard__tags">' + payTag(o) + "</div>" : "") +
      (na ? '<div data-write><button type="button" class="btn btn--sm ocard__act" data-qa="' + na.act + '">' + icon(na.icon, "ico--sm") + esc(na.label) + "</button></div>" : "") +
      "</article>";
  }
  // ── Етап 7: масові дії (лише комп'ютер, таблиці замовлень і клієнтів) ──────────
  // Виділення живе до зміни сторінки / фільтра. Усі перевірки — на сервері: тут лише вибір і підтвердження.
  var bulk = { orders: new Set(), customers: new Set() };
  var bar = document.createElement("div");
  bar.className = "bulkbar";
  bar.id = "bulkBar";
  bar.hidden = true;
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Масові дії");
  document.body.appendChild(bar);
  function bulkKind() {
    if (!isDesk() || !canWrite()) return null;
    if (state.tab === "orders" && orderView() === "table") return "orders";
    if (state.tab === "customers") return "customers";
    return null;
  }
  function cbCell(kind, id) {
    return '<td class="cb" data-write><input type="checkbox" class="cbx" data-sel="' + kind + '" value="' + esc(id) + '"' + (bulk[kind].has(String(id)) ? " checked" : "") + ' aria-label="Вибрати"></td>';
  }
  function cbHead(kind) {
    return '<th class="cb" data-write><input type="checkbox" class="cbx" data-sel-all="' + kind + '" aria-label="Вибрати всі на сторінці"></th>';
  }
  function bulkClear(kind) {
    bulk[kind].clear();
    document.querySelectorAll('[data-sel="' + kind + '"], [data-sel-all="' + kind + '"]').forEach(function (c) { c.checked = false; c.indeterminate = false; });
    renderBulkBar();
  }
  function syncSelAll(kind) {
    var all = document.querySelectorAll('[data-sel="' + kind + '"]');
    var on = [].filter.call(all, function (c) { return c.checked; }).length;
    var head_ = document.querySelector('[data-sel-all="' + kind + '"]');
    if (head_) { head_.checked = all.length > 0 && on === all.length; head_.indeterminate = on > 0 && on < all.length; }
    document.querySelectorAll('[data-sel="' + kind + '"]').forEach(function (c) { var tr = c.closest("tr"); if (tr) tr.classList.toggle("is-sel", c.checked); });
  }
  function renderBulkBar() {
    var kind = bulkKind();
    var n = kind ? bulk[kind].size : 0;
    bar.hidden = !n;
    document.body.classList.toggle("has-bulk", !!n);
    if (!n) { bar.innerHTML = ""; return; }
    var assign = '<select class="inp inp--sm" data-bulk="assign" aria-label="Призначити менеджера"><option value="">Призначити менеджера…</option><option value="none">— зняти менеджера —</option>' +
      ((team && team.items) || []).map(function (u) { return '<option value="' + esc(u.id) + '">' + esc(u.name) + "</option>"; }).join("") + "</select>";
    bar.innerHTML = '<b class="bulkbar__n">Вибрано: ' + n + "</b>" + (kind === "orders"
      ? '<button type="button" class="btn btn--sm" data-bulk="confirm">' + icon("check", "ico--sm") + " Підтвердити</button>" +
        '<button type="button" class="btn btn--sm btn--danger" data-bulk="cancel">' + icon("close", "ico--sm") + " Скасувати</button>" + assign
      : '<span class="bulkbar__tag"><input class="inp inp--sm" id="bulkTag" list="bulkTags" placeholder="тег (напр. опт)" maxlength="60"><datalist id="bulkTags">' +
          Object.keys(SEG_ICON).map(function (t) { return '<option value="' + esc(t) + '">'; }).join("") + "</datalist>" +
        '<button type="button" class="btn btn--sm" data-bulk="tag-add">+ Тег</button><button type="button" class="btn btn--sm" data-bulk="tag-rm">− Тег</button></span>' + assign +
        (isOwner() ? '<button type="button" class="btn btn--sm btn--danger" data-bulk="delete">' + icon("close", "ico--sm") + " Видалити</button>" : "")) +
      '<span class="wz__sp"></span><button type="button" class="btn btn--sm btn--ghost" data-bulk="clear">Зняти виділення</button>';
  }
  function bulkReport(d, what) {
    var skipped = Object.keys(d.skipped || {}).map(function (k) { return k + " — " + d.skipped[k]; }).join("; ");
    toast(what + ": виконано " + d.done + (skipped ? ". Пропущено: " + skipped : ""), d.done === 0 && !!skipped);
  }
  function runBulk(kind, body, what) {
    var ids = Array.from(bulk[kind]);
    bar.querySelectorAll("button, select, input").forEach(function (x) { x.disabled = true; });
    return api(kind === "orders" ? "/orders/bulk" : "/clients/bulk", { method: "POST", body: Object.assign({ ids: ids }, body) })
      .then(function (d) { bulkReport(d, what); bulkClear(kind); if (kind === "orders") refreshLists(); else loadCustomers(); })
      .catch(function (e) { toast(e.message, true); renderBulkBar(); });
  }
  bar.addEventListener("click", function (e) {
    var b = e.target.closest("button[data-bulk]");
    var kind = bulkKind();
    if (!b || !kind) return;
    var n = bulk[kind].size, a = b.dataset.bulk;
    if (a === "clear") return bulkClear(kind);
    if (a === "confirm") return runBulk("orders", { action: "status", status: "CONFIRMED" }, "Підтвердження");
    if (a === "cancel") {
      if (!window.confirm("Скасувати вибрані замовлення (" + n + ")?\nРезерв повернеться на склад. Відправлені й закриті замовлення буде пропущено.")) return;
      return runBulk("orders", { action: "status", status: "CANCELLED" }, "Скасування");
    }
    if (a === "tag-add" || a === "tag-rm") {
      var tag = ($("#bulkTag").value || "").trim();
      if (!tag) { toast("Вкажіть тег", true); $("#bulkTag").focus(); return; }
      return runBulk("customers", a === "tag-add" ? { action: "tags", addTags: [tag] } : { action: "tags", removeTags: [tag] }, a === "tag-add" ? "Тег додано" : "Тег прибрано");
    }
    if (a === "delete") {
      if (!window.confirm("Видалити вибраних клієнтів (" + n + ") назавжди?\nВидаляються лише клієнти без замовлень, листування й відправлень — решту буде пропущено. Скасувати це неможливо.")) return;
      return runBulk("customers", { action: "delete" }, "Видалення");
    }
  });
  bar.addEventListener("change", function (e) {
    var kind = bulkKind();
    if (!kind || e.target.dataset.bulk !== "assign" || !e.target.value) return;
    var v = e.target.value;
    runBulk(kind, { action: "assign", assigneeId: v === "none" ? null : v }, v === "none" ? "Менеджера знято" : "Призначено");
  });
  // Флажки в таблицах (захоплення: щоб клік по флажку не відкривав картку).
  ["#ordersList", "#customersList"].forEach(function (sel) {
    $(sel).addEventListener("click", function (e) {
      var cell = e.target.closest("td.cb, th.cb");
      if (!cell) return;
      e.stopPropagation();
      var c = cell.querySelector("input");
      if (e.target !== c) c.checked = !c.checked;
      if (c.dataset.selAll) {
        var kind = c.dataset.selAll;
        document.querySelectorAll('[data-sel="' + kind + '"]').forEach(function (x) { x.checked = c.checked; if (c.checked) bulk[kind].add(x.value); else bulk[kind].delete(x.value); });
        syncSelAll(kind);
      } else {
        if (c.checked) bulk[c.dataset.sel].add(c.value); else bulk[c.dataset.sel].delete(c.value);
        syncSelAll(c.dataset.sel);
      }
      if (!team) loadTeam().then(renderBulkBar);
      renderBulkBar();
    }, true);
  });
  function orderTable(items) {
    return '<table class="table otable"><thead><tr>' + cbHead("orders") + '<th>№</th><th>Дата</th><th>Клієнт</th><th>Товари</th><th class="r">Сума</th><th>Оплата</th><th>Статус</th><th>ТТН</th><th>Менеджер</th><th></th></tr></thead><tbody>' +
      items.map(function (o) {
        var qty = o.items.reduce(function (a, it) { return a + it.qty; }, 0);
        var ship = o.shipments && o.shipments.filter(function (x) { return x.status !== "CANCELLED"; })[0];
        var na = nextAction(o);
        var names = o.items.map(function (it) { return it.name + (it.qty > 1 ? " ×" + it.qty : ""); }).join(", ");
        return '<tr class="orow' + (bulk.orders.has(String(o.id)) ? " is-sel" : "") + '" data-id="' + esc(o.id) + '" tabindex="0">' + cbCell("orders", o.id) +
          '<td class="num"><b>' + esc(o.number) + "</b></td>" +
          '<td class="sub num">' + esc(dt(o.createdAt)) + "</td>" +
          "<td>" + esc((o.lastName + " " + o.firstName).trim()) + '<div class="sub num">' + esc(o.phone || "") + "</div></td>" +
          '<td><span class="otable__items" title="' + esc(names) + '">' + esc(names) + '</span><div class="sub">' + qty + " шт</div></td>" +
          '<td class="r num"><b>' + uah(o.total) + "</b></td>" +
          "<td>" + (payTag(o) || '<span class="sub">' + esc(o.isPaid ? "оплачено" : PAYMENT[o.paymentType] || "") + "</span>") + "</td>" +
          "<td>" + badge(o.status) + "</td>" +
          '<td class="num sub">' + (ship ? esc(ship.ttn) : o.ttnRequest && o.ttnRequest.state === "pending" ? "⏳ Posta" : "—") + "</td>" +
          '<td class="sub">' + esc(o.assignee ? o.assignee.name : "—") + "</td>" +
          '<td class="r" data-write>' + (na ? '<button type="button" class="btn btn--sm" data-qa="' + na.act + '">' + esc(na.label) + "</button>" : "") + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function onOrderCardClick(e) {
    var row = e.target.closest(".orow, .ocard");
    var more = e.target.closest("[data-board-more]");
    if (more) { state.view = "list"; state.status = more.dataset.boardMore; state.page = 1; renderStatusSeg(); loadOrders(); return; }
    if (!row) return;
    var qa = e.target.closest("[data-qa]");
    if (qa) { e.stopPropagation(); quickAction(row.dataset.id, qa.dataset.qa, qa); return; }
    openOrder(row.dataset.id);
  }
  $("#ordersBoard").addEventListener("click", onOrderCardClick);
  $("#ordersList").addEventListener("click", function (e) { if (e.target.closest(".orow")) onOrderCardClick(e); });
  ["#ordersBoard", "#ordersList"].forEach(function (sel) {
    $(sel).addEventListener("keydown", function (e) {
      var row = e.target.closest(".orow, .ocard");
      if (row && e.target === row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openOrder(row.dataset.id); }
    });
  });
  function loadOrders() {
    markOrderView();
    if (bulk.orders.size) bulkClear("orders");
    if (orderView() === "board") return loadBoard();
    var qs = new URLSearchParams({ page: String(state.page), pageSize: "50" });
    if (state.status) qs.set("status", state.status);
    if (state.q) qs.set("q", state.q);
    if (state.source) qs.set("source", state.source);
    if (state.callback) qs.set("callback", "1");
    if (state.receipt) qs.set("receipt", "1");
    if (state.mine) qs.set("assignee", "me");
    return api("/orders?" + qs).then(renderOrders).catch(function (e) { toast(e.message, true); });
  }
  /** Наступна дія із замовленням: Підтвердити → Створити ТТН → (статус НП) Позначити відправленим. */
  // 18.12.2026: замовлення з кошика сайту (externalId site:…) — спершу оплата (як на сервері, domain/site-payment.ts). null — не чекаємо.
  function sitePayWait(o) {
    if (String(o.externalId || "").indexOf("site:") !== 0 || o.callback || o.isPaid) return null;
    var goods = Math.max(0, (o.total || 0) - (o.shippingCost || 0));
    var cod = o.paymentType === "COD";
    var due = cod ? Math.max(o.prepayRequired || 0, Math.min(200, goods)) : goods;
    if ((o.prepaidAmount || 0) >= due) return null;
    return { due: due, cod: cod };
  }
  function nextAction(o) {
    var ship = liveShipment(o) || (o.shipments && o.shipments.filter(function (s) { return s.status !== "CANCELLED"; })[0]) || null;
    var closed = ["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"].indexOf(o.status) >= 0;
    var needAddress = o.callback && !o.cityName && !o.cityRef;
    if (!closed && !ship && sitePayWait(o)) return null;
    if (o.status === "NEW") return { act: "confirm", label: "Підтвердити", icon: "check", tone: "ok" };
    if (!ship && !closed && !needAddress) {
      // 26.12.2026: запит уже в Posta — кажемо це, а не пропонуємо «створити» ще раз. Повторне натискання другої картки не шле.
      return o.ttnRequest && o.ttnRequest.state === "pending"
        ? { act: "ttn", label: "ТТН чекає в Posta", icon: "truck", tone: "ship" }
        : { act: "ttn", label: "Створити ТТН", icon: "truck", tone: "ship" };
    }
    if (ship && o.status === "CONFIRMED") return { act: "shipped", label: "Позначити відправленим", icon: "orders", tone: "ok" };
    return null;
  }
  function canCancel(o) {
    var ship = liveShipment(o);
    return ["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"].indexOf(o.status) < 0 && !ship;
  }
  function orderRow(o) {
    var qty = o.items.reduce(function (a, it) { return a + it.qty; }, 0);
    var na = nextAction(o);
    var place = o.callback && !o.cityName ? "уточнить менеджер" : o.cityName;
    return '<div class="srow" data-id="' + esc(o.id) + '">' +
      (na ? '<div class="srow__acts srow__acts--lead" data-write><button type="button" class="srow__act srow__act--' + na.tone + '" data-qa="' + na.act + '" tabindex="-1">' + icon(na.icon) + esc(na.label) + "</button></div>" : "") +
      (canCancel(o) ? '<div class="srow__acts srow__acts--trail" data-write><button type="button" class="srow__act srow__act--bad" data-qa="cancel" tabindex="-1">' + icon("close") + "Скасувати</button></div>" : "") +
      '<div class="srow__content"><button type="button" class="srow__open" data-open>' + srcIcon(o.source) +
        '<span class="srow__main"><span class="srow__top"><span class="srow__title">' + esc(o.number) + " · " + esc((o.firstName + " " + o.lastName).trim()) + "</span>" +
          '<span class="srow__time" title="' + esc(dt(o.createdAt)) + '">' + esc(shortTime(o.createdAt)) + "</span></span>" +
        '<span class="srow__line"><span class="srow__sum">' + uah(o.total) + "</span>" + badge(o.status) +
          (o.callback ? '<span class="tag tag--warn" title="Передзвонити, уточнити доставку">📞 передзвонити</span>' : "") + payTag(o) +
          (o.isPaid ? ' <span class="tag tag--ok">оплачено</span>' : "") + "</span>" +
        '<span class="srow__line"><span>' + esc(place || "—") + " · " + qty + " шт" + (o.utm && o.utm.campaign ? " · " + esc(o.utm.campaign) : "") + "</span></span></span>" +
        CHEV + "</button>" +
        (na ? '<button type="button" class="srow__qa btn btn--sm" data-write data-qa="' + na.act + '">' + esc(na.label) + "</button>" : "") +
        "</div></div>";
  }
  function renderOrders(d) {
    state.lastOrders = d.items;
    if (!d.items.length) {
      $("#ordersList").innerHTML = "";
      $("#pager").innerHTML = '<div class="empty"><div class="empty__icon">' + icon("orders", "ico--xl") + "</div><p>Замовлень не знайдено.</p></div>";
      return;
    }
    $("#ordersList").innerHTML = orderView() === "table" ? orderTable(d.items) : d.items.map(orderRow).join("");
    var pages = Math.ceil(d.total / d.pageSize);
    $("#pager").innerHTML = pages > 1
      ? '<button class="btn btn--sm" data-page="' + (d.page - 1) + '"' + (d.page <= 1 ? " disabled" : "") + ' aria-label="Попередня сторінка">←</button>' +
        '<span class="sub">' + d.page + " / " + pages + "</span>" +
        '<button class="btn btn--sm" data-page="' + (d.page + 1) + '"' + (d.page >= pages ? " disabled" : "") + ' aria-label="Наступна сторінка">→</button>'
      : "";
  }
  /** Запит на ТТН у групі Posta: чекає / минула доба / відхилили. */
  function ttnRequestHtml(o) {
    var r = o.ttnRequest;
    if (!r) return "";
    var txt = { pending: "⏳ ТТН чекає підтвердження в Posta", expired: "⌛ Запит на ТТН застарів (минула доба) — натисніть «Створити ТТН» ще раз", rejected: "❌ Запит на ТТН скасували в Posta" }[r.state];
    return '<span class="tag tag--warn" style="white-space:normal">' + esc(t(txt)) + '</span> <span class="sub">' + esc(dt(r.at)) + "</span>";
  }
  /** ТТН: створено одразу або (перший час) надіслано на підтвердження в групу Posta. */
  function ttnToast(d) {
    if (d.pending) return d.already ? t("Запит на ТТН уже чекає підтвердження в Posta") : t("Запит на ТТН надіслано в Posta — підтвердіть там");
    return "ТТН " + d.ttn + " " + t("створено");
  }

  // ── Вікно «Скасувати замовлення» з причиною (18.12.2026: замість системного confirm) ──
  var CANCEL_REASONS = ["Передумав", "Купив в іншому місці", "Не відповідає", "Дубль замовлення", "Немає в наявності"];
  /** Питає причину скасування. Promise → рядок-причина, або null — менеджер передумав скасовувати. */
  function askCancel(o) {
    return new Promise(function (resolve) {
      var prev = document.activeElement;
      var wrap = document.createElement("div");
      wrap.className = "cx";
      var who = [o.lastName, o.firstName].filter(Boolean).join(" ");
      var reserved = o.stockState === "RESERVED";
      wrap.innerHTML =
        '<div class="cx__card" role="dialog" aria-modal="true" aria-labelledby="cxTitle">' +
          '<div class="cx__head"><span class="cx__ico" aria-hidden="true">' + icon("close") + "</span>" +
            '<div><div class="cx__title" id="cxTitle">Скасувати замовлення ' + esc(o.number) + "?</div>" +
            '<div class="cx__sub"><span translate="no">' + esc(who) + "</span>" + (o.total != null ? " · " + uah(o.total) : "") + "</div></div></div>" +
          '<div class="cx__label">Причина</div>' +
          '<div class="cx__chips" role="radiogroup">' +
            CANCEL_REASONS.concat(["Інше"]).map(function (r) {
              return '<button type="button" class="cx__chip" role="radio" aria-checked="false" data-cx-reason="' + esc(r) + '">' + esc(r) + "</button>";
            }).join("") +
          "</div>" +
          '<input class="cx__other" type="text" maxlength="200" placeholder="Своя причина" hidden>' +
          (reserved ? '<div class="cx__note">Резерв повернеться на склад.</div>' : "") +
          '<div class="cx__foot"><button type="button" class="btn btn--ghost" data-cx-no>Не скасовувати</button>' +
            '<button type="button" class="btn btn--primary btn--danger" data-cx-yes disabled>Скасувати замовлення</button></div>' +
        "</div>";
      document.body.appendChild(wrap);
      var other = wrap.querySelector(".cx__other"), yes = wrap.querySelector("[data-cx-yes]"), picked = "";
      function value() { return picked === "Інше" ? other.value.trim() : picked; }
      function sync() { yes.disabled = !value(); }
      function close(v) {
        document.removeEventListener("keydown", onKey, true);
        wrap.classList.add("is-out");
        setTimeout(function () { wrap.remove(); }, 160);
        if (prev && prev.focus) try { prev.focus(); } catch (e) { /* елемент зник */ }
        resolve(v);
      }
      function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(null); }
        else if (e.key === "Enter" && !yes.disabled && (e.target === other || e.target.classList.contains("cx__chip"))) { e.preventDefault(); close(value()); }
      }
      document.addEventListener("keydown", onKey, true);
      wrap.addEventListener("click", function (e) {
        if (e.target === wrap || e.target.closest("[data-cx-no]")) return close(null);
        if (e.target.closest("[data-cx-yes]")) return yes.disabled ? null : close(value());
        var chip = e.target.closest("[data-cx-reason]");
        if (!chip) return;
        picked = chip.getAttribute("data-cx-reason");
        wrap.querySelectorAll(".cx__chip").forEach(function (c) { var on = c === chip; c.classList.toggle("is-on", on); c.setAttribute("aria-checked", on ? "true" : "false"); });
        other.hidden = picked !== "Інше";
        if (!other.hidden) other.focus();
        sync();
      });
      other.addEventListener("input", sync);
      requestAnimationFrame(function () { wrap.classList.add("is-in"); var f = wrap.querySelector(".cx__chip"); if (f) f.focus(); });
    });
  }
  /** Швидка дія з рядка (жест або кнопка на комп'ютері). */
  function quickAction(id, act, btn) {
    var o = (state.lastOrders || []).find(function (x) { return String(x.id) === String(id); });
    if (!o) return;
    if (act === "cancel") {
      askCancel(o).then(function (reason) { if (reason) runQuick(o, id, act, btn, reason); else closeSwipes(); });
      return;
    }
    runQuick(o, id, act, btn, null);
  }
  function runQuick(o, id, act, btn, reason) {
    if (btn) btn.disabled = true;
    var body = { status: act === "confirm" ? "CONFIRMED" : act === "shipped" ? "SHIPPED" : "CANCELLED" };
    if (reason) body.cancelReason = reason;
    var req = act === "ttn" ? api("/orders/" + id + "/ttn", { method: "POST" })
      : api("/orders/" + id, { method: "PATCH", body: body });
    req.then(function (d) {
      toast(act === "ttn" ? ttnToast(d) : act === "confirm" ? t("Підтверджено") : act === "shipped" ? t("Позначено відправленим") : t("Скасовано"));
      refreshLists();
    }).catch(function (ex) { toast(ex.message, true); if (btn) btn.disabled = false; closeSwipes(); });
  }
  $("#ordersList").addEventListener("click", function (e) {
    var row = e.target.closest(".srow");
    if (!row) return;
    if (swipe.moved) { swipe.moved = false; return; }
    var qa = e.target.closest("[data-qa]");
    if (qa) { e.stopPropagation(); quickAction(row.dataset.id, qa.dataset.qa, qa); return; }
    if (row.classList.contains("is-open-lead") || row.classList.contains("is-open-trail")) { closeSwipes(); return; }
    openOrder(row.dataset.id);
  });
  // Жести: зсув праворуч — наступна дія (Підтвердити / ТТН), ліворуч — «Скасувати». Без жесту — ті самі дії в картці.
  var swipe = { row: null, x0: 0, y0: 0, dx: 0, active: false, moved: false };
  function closeSwipes(except) {
    document.querySelectorAll(".srow.is-open-lead, .srow.is-open-trail").forEach(function (r) {
      if (r !== except) r.classList.remove("is-open-lead", "is-open-trail");
    });
  }
  $("#ordersList").addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" || !canWrite()) return;
    var row = e.target.closest(".srow");
    if (!row) return;
    swipe = { row: row, x0: e.clientX, y0: e.clientY, dx: 0, active: false, moved: false };
  });
  $("#ordersList").addEventListener("pointermove", function (e) {
    var s = swipe;
    if (!s.row) return;
    var dx = e.clientX - s.x0, dy = e.clientY - s.y0;
    if (!s.active) {
      if (Math.abs(dy) > 10) { s.row = null; return; }
      if (Math.abs(dx) < 10) return;
      s.active = true;
      closeSwipes(s.row);
      s.row.classList.add("is-dragging");
    }
    var hasLead = !!s.row.querySelector(".srow__acts--lead"), hasTrail = !!s.row.querySelector(".srow__acts--trail");
    var base = s.row.classList.contains("is-open-lead") ? 88 : s.row.classList.contains("is-open-trail") ? -88 : 0;
    var x = Math.max(hasTrail ? -120 : 0, Math.min(hasLead ? 120 : 0, base + dx));
    s.dx = x;
    s.row.querySelector(".srow__content").style.transform = "translateX(" + x + "px)";
  });
  function endSwipe() {
    var s = swipe;
    if (!s.row) return;
    var content = s.row.querySelector(".srow__content");
    s.row.classList.remove("is-dragging");
    content.style.transform = "";
    if (s.active) {
      s.moved = true;
      s.row.classList.toggle("is-open-lead", s.dx > 44);
      s.row.classList.toggle("is-open-trail", s.dx < -44);
      setTimeout(function () { swipe.moved = false; }, 350);
    }
    swipe.row = null;
  }
  $("#ordersList").addEventListener("pointerup", endSwipe);
  $("#ordersList").addEventListener("pointercancel", endSwipe);
  $("#pager").addEventListener("click", function (e) {
    var b = e.target.closest("[data-page]");
    if (!b || b.disabled) return;
    state.page = Number(b.dataset.page);
    loadOrders();
  });

  // Етап 10: стан оплати (передоплата 200 грн для наложки, чек на перевірку) — з сервера (shop-rules paymentState).
  /* Етап 13: суми наложки — із сервера (order.terms, shop-rules.ts); запасний розрахунок — та сама формула. */
  function codTerms(o) {
    if (o.terms) return o.terms;
    var prepay = Math.max(o.prepayRequired || 0, o.prepaidAmount || 0);
    var cod = Math.max(0, (o.total || 0) - (o.shippingCost || 0) - prepay);
    return { prepay: prepay, cod: cod, npFee: cod > 0 ? Math.round(20 + cod * 0.02) : 0 };
  }
  function payTag(o) {
    var p = o.payment;
    if (!p || p.code === "PAID" || p.code === "COD_LEGACY") return "";
    // Скасоване / відмова / повернення: «Очікує оплату» вводило в оману — чекати оплату вже нема чого.
    if (o.status === "CANCELLED" || o.status === "REFUSED" || o.status === "RETURNED") return "";
    var cls = p.code === "RECEIPT" ? "tag--bad" : p.code === "PREPAY_OK" ? "tag--ok" : "tag--warn";
    return '<span class="tag ' + cls + '">' + (p.code === "RECEIPT" ? "🧾 " : p.code === "AWAIT_PREPAY" || p.code === "AWAIT_FULL" ? "⏳ " : "") + esc(p.label) + "</span>";
  }

  // ── Order drawer ───────────────────────────────────────────
  function openOrder(id) {
    if (location.hash !== "#order-" + id) history.replaceState(null, "", "#order-" + id);
    state.opening = String(id);
    return api("/orders/" + id).then(function (d) {
      if (state.opening !== String(id)) return; // поки вантажилось, відкрили інше або закрили
      renderDrawer(d.order);
    }).catch(function (e) { toast(e.message, true); });
  }
  /** Оновити картку після дії — лише якщо відкрите досі те саме замовлення. */
  function refreshDrawer(o) {
    if (state.current && String(state.current.id) === String(o.id)) renderDrawer(o);
  }
  /** Нотатка, яку набрали, але не зберегли. */
  function noteDirty() {
    var n = $("#note"), o = state.current;
    return !!(n && o && n.value.trim() !== (o.managerNote || "").trim());
  }
  var lastFocus = null;
  function showDrawer() {
    var dr = $("#drawer");
    if (dr.hidden) lastFocus = document.activeElement;
    dr.hidden = false;
    $("#drawerBackdrop").hidden = false;
    document.documentElement.style.overflow = "hidden";
    setTimeout(function () { if (!dr.hidden && !dr.contains(document.activeElement)) dr.focus({ preventScroll: true }); }, 30);
  }
  function closeDrawer() {
    // Етап 7: незбережене нове замовлення — питаємо, перш ніж закрити (Esc, тло, хрестик).
    if (no && $("#noForm") && noDirty() && !window.confirm("Закрити? Незбережене замовлення буде втрачено.")) return;
    if (noteDirty()) {
      if (!window.confirm(t("Нотатку не збережено. Закрити без збереження?"))) return;
      delete state.notes[state.current.id];
    }
    if ($("#noForm")) no = null;
    state.opening = null;
    $("#drawer").hidden = true;
    $("#drawerBackdrop").hidden = true;
    document.documentElement.style.overflow = "";
    state.current = null;
    if (location.hash.indexOf("#order-") === 0) history.replaceState(null, "", location.pathname);
    if (lastFocus && lastFocus.focus && document.contains(lastFocus)) { try { lastFocus.focus({ preventScroll: true }); } catch (e) { /* */ } }
    lastFocus = null;
  }
  $("#drawerBackdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("#drawer").hidden) closeDrawer(); });
  // Аркуш на телефоні: потягнути вниз за шапку — закрити.
  (function () {
    var y0 = null, dy = 0, dr = $("#drawer");
    dr.addEventListener("touchstart", function (e) {
      if (window.innerWidth >= 768 || dr.scrollTop > 0 || !e.target.closest(".drawer__head")) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0;
    }, { passive: true });
    dr.addEventListener("touchmove", function (e) {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      dr.style.transform = "translateY(" + dy + "px)";
    }, { passive: true });
    dr.addEventListener("touchend", function () {
      if (y0 == null) return;
      dr.style.transform = "";
      if (dy > 110) closeDrawer();
      y0 = null;
    });
  })();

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
  function kvRow(label, valueHtml) {
    return '<div class="cell cell--static"><span class="cell__body"><span class="cell__sub">' + esc(label) + '</span><span class="cell__title cell__sub--wrap" style="white-space:normal">' + valueHtml + "</span></span></div>";
  }

  /*
   * 18.12.2026 (SB-1028): «Позначити оплаченим» на наложці, коли сплачено лише передоплату, прибирало наложку з ТТН.
   * Для наложки тепер дві кнопки: «Передоплату отримано» (наложка = решта) і «Оплачено повністю» (без наложки).
   * short — те саме правило, що codPaidShortfall у server/src/domain/shop-rules.ts (сервер теж перевіряє).
   */
  function codPay(o) {
    var due = Math.max(0, (o.total || 0) - (o.shippingCost || 0));
    var isCod = o.paymentType === "COD";
    return {
      isCod: isCod,
      due: due,
      needPre: Math.min(due, o.prepayRequired > 0 ? o.prepayRequired : 200),
      short: isCod && o.isPaid ? Math.max(0, due - (o.prepaidAmount || 0)) : 0,
    };
  }

  // Картка замовлення: на телефоні — аркуш знизу, на комп'ютері — панель справа. Головна дія закріплена внизу.
  function renderDrawer(o) {
    state.current = o;
    state.opening = String(o.id);
    var ship = liveShipment(o);
    var closed = ["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"].indexOf(o.status) >= 0;
    var warnings = (o.events || []).filter(function (e) { return e.type === "warning"; });
    var needAddress = o.callback && !o.cityName && !o.cityRef;
    var na = nextAction(o);

    // Кроки: Підтвердити → ТТН → Відправлено
    var stepIdx = o.status === "NEW" ? 0 : !ship && o.status === "CONFIRMED" ? 1 : o.status === "CONFIRMED" ? 2 : 3;
    var steps = closed && o.status !== "DELIVERED" ? "" : '<div class="steps" aria-hidden="true">' + ["Підтвердити", "ТТН", "Відправлено"].map(function (l, i) {
      return '<span class="' + (i < stepIdx ? "is-done" : i === stepIdx ? "is-now" : "") + '">' + esc(l) + "</span>";
    }).join("") + "</div>";

    // Другорядні дії (без головної — вона внизу)
    var actions = [];
    if (ship) actions.push('<button class="btn btn--sm" data-act="refresh">🔄 Оновити статус</button>');
    // 18.12.2026: ТТН ще не передано НП (статус «створено») — можна видалити, якщо щось не так.
    if (ship && ship.status === "CREATED" && !closed) actions.push('<button class="btn btn--sm btn--danger" data-act="ttn-delete">🗑 Видалити ТТН</button>');
    var spw = closed || ship ? null : sitePayWait(o);
    if (o.status === "CONFIRMED" && !ship && !needAddress && !spw) actions.push('<button class="btn btn--sm" data-act="shipped">Позначити відправленим</button>');
    // 24.12.2026 (SB-1028): відправлене без живої ТТН (ТТН видалили або відправляли не через CRM) Нова Пошта сама не закриє —
    // менеджер закриває вручну. З живою ТТН статус «Отримане» приходить від НП, кнопки немає.
    if (o.status === "SHIPPED" && !ship) actions.push('<button class="btn btn--sm" data-act="delivered">Позначити отриманим</button>');
    var cp = codPay(o);
    if (cp.isCod && !o.isPaid) {
      if ((o.prepaidAmount || 0) < cp.needPre) actions.push('<button class="btn btn--sm" data-act="prepay-ok">💰 Передоплату отримано</button>');
      actions.push('<button class="btn btn--sm" data-act="paid-full">✅ Оплачено повністю</button>');
    } else {
      actions.push('<button class="btn btn--sm" data-act="paid">' + (o.isPaid ? "↩︎ Зняти «оплачено»" : "💰 Позначити оплаченим") + "</button>");
    }
    // 18.12.2026: посилання monobank — менеджер надсилає клієнту сам (дзвінок; в Instagram з 19.12.2026 зазвичай переказ на реквізити ФОП).
    if (!closed && !o.isPaid && !(cp.isCod && (o.prepaidAmount || 0) >= cp.needPre)) actions.push('<button class="btn btn--sm" data-act="pay-link">💳 Посилання на оплату</button>');
    if (!closed && !ship) actions.push('<button class="btn btn--sm btn--danger" data-act="cancel">Скасувати</button>');
    if (o.status === "CANCELLED") actions.push('<button class="btn btn--sm" data-act="reopen">Відновити</button>');

    var items = o.items.map(function (it) {
      return '<div class="cell cell--static"><span class="cell__body"><span class="cell__title" style="white-space:normal">' + esc(it.name) + "</span>" +
        '<span class="cell__sub">' + (it.color ? esc(it.color) + " · " : "") + "× " + it.qty + "</span></span>" +
        '<span class="cell__value"><b>' + uah(it.unitPrice * it.qty) + "</b></span></div>";
    }).join("");

    var place = o.deliveryType === "NP_COURIER"
      ? esc(o.courierAddress || "—")
      : o.warehouseText ? esc(o.warehouseText) : o.warehouseNumber ? "№" + esc(o.warehouseNumber) : "";

    var shipments = (o.shipments || []).map(function (s) {
      return '<span class="mono">' + esc(s.ttn) + "</span> " +
        '<span class="tag">' + esc(SHIP_STATUS[s.status] || s.status) + "</span>" +
        (s.codAmount ? ' <span class="tag">наложка ' + uah(s.codAmount) + "</span>" : "") +
        (s.costOnSite ? ' <span class="sub">доставка ~' + uah(s.costOnSite) + "</span>" : "");
    }).join("<br>") || (closed ? "" : ttnRequestHtml(o)) || '<span class="sub">ТТН ще немає</span>';

    var timeline = (o.events || []).map(function (e) {
      return '<li><b>' + esc(EVENT[e.type] || e.type) + "</b> " + eventText(e) +
        '<div class="sub">' + esc(dt(e.createdAt)) + " · " + esc(e.actorName || e.actor || "") + "</div></li>";
    }).join("");

    var pay = payTag(o);
    var totals = '<div class="cell cell--static"><span class="cell__body"><span class="cell__title">' + (o.prepayRequired > 0 ? "До сплати" : "Разом") + "</span>" +
      '<span class="cell__sub">' + esc(PAYMENT[o.paymentType] || o.paymentType) + (o.paymentMethod ? " (" + esc(o.paymentMethod) + ")" : "") + "</span></span>" +
      '<span class="cell__value"><b>' + uah(o.total) + "</b></span></div>" +
      (o.discount ? kvRow("Знижка", "−" + uah(o.discount)) : "") +
      (o.shippingCost ? kvRow("Доставка", uah(o.shippingCost)) : "") +
      (o.codFee ? kvRow("Комісія наложки", uah(o.codFee)) : "");

    $("#drawer").innerHTML =
      '<div class="drawer__head"><h2>' + esc(o.number) + "</h2>" + badge(o.status) +
      '<button class="btn btn--ghost" data-act="close" title="Закрити" aria-label="Закрити">' + icon("close", "ico--sm") + "</button></div>" +
      '<div class="sheet__meta"><div class="sub">' + esc(dt(o.createdAt)) + " · джерело: " + esc(SOURCE[o.source] || o.source) + "</div>" + utmLine(o) + "</div>" +
      steps +
      (o.callback ? '<div class="box box--warn"><b>📞 Передзвонити, уточнити доставку.</b> <span class="sub">Клієнт залишив лише ім\'я й телефон.' +
        (needAddress ? " Заповніть місто й відділення нижче («Виправити доставку»), тоді з'явиться «Створити ТТН»." : "") + "</span></div>" : "") +
      (warnings.length ? '<div class="box box--warn">' + warnings.map(function (w) {
        return '<div><span class="tag tag--warn">⚠</span> ' + esc(WARN[w.payload.kind] || w.payload.kind) +
          (w.payload.kind === "total_mismatch" ? " (сайт: " + uah(w.payload.declared) + ", сервер: " + uah(w.payload.computed) + ")" : "") +
          (w.payload.kind === "unknown_product" && w.payload.skus ? ": " + esc(w.payload.skus.join(", ")) : "") +
          (w.payload.kind === "insufficient_stock" ? ": " + esc(w.payload.sku) + " (фізично " + w.payload.stock + ", у резерві " + w.payload.reserved + ")" : "") + "</div>";
      }).join("") + "</div>" : "") +
      '<div class="actions">' + actions.join("") + "</div>" +

      group("Товари", items + totals) +

      // Етап 10: стан оплати — «Очікує передоплату 200 грн», «🧾 Чек отримано — перевірити».
      group("Оплата",
        (pay ? '<div class="cell cell--static"><span class="cell__body"><span class="cell__title" style="white-space:normal">' + pay + "</span>" +
          (o.receiptAt ? '<span class="cell__sub cell__sub--wrap">Чек не підтверджує оплату автоматично — перевірте надходження в monobank.</span>' : "") + "</span>" +
          (o.receiptAt ? '<button class="btn btn--sm" data-act="receipt" data-write>✓ Чек перевірено</button>' : "") + "</div>" : "") +
        (o.isPaid ? kvRow("Статус", '<span class="tag tag--ok">оплачено</span>') : "") +
        (spw ? '<div class="cell cell--static"><span class="cell__body"><span class="cell__title" style="white-space:normal">⏳ Замовлення з сайту: спершу оплата — ' + (spw.cod ? "чекаємо передоплату " : "чекаємо оплату ") + uah(spw.due) + "</span>" +
          '<span class="cell__sub cell__sub--wrap">' + esc(t("Оплата карткою за посиланням monobank підтвердить замовлення сама. Якщо оплату отримано інакше — звірте її й натисніть кнопку оплати вище. До оплати підтвердити й створити ТТН не можна.")) + "</span></span></div>" : "") +
        (cp.short > 0 ? '<div class="cell cell--static"><span class="cell__body"><span class="cell__title" style="white-space:normal">⚠️ Наложку позначено «оплачено», але сплачено лише ' + uah(o.prepaidAmount || 0) + " із " + uah(cp.due) + "</span>" +
          '<span class="cell__sub cell__sub--wrap">ТТН без наложки не створиться: НП не зібрала б ' + uah(cp.short) + ". Зніміть «оплачено» — тоді на пошті буде " + uah(cp.short) + ".</span></span></div>" : "") +
        (o.prepayRequired > 0 ? kvRow("Передоплата", uah(codTerms(o).prepay) + " карткою онлайн · на пошті " + uah(codTerms(o).cod) + " + комісія НП ≈ " + uah(codTerms(o).npFee) + " (20 грн + 2%) · доставка за тарифами НП") : "") +
        '<label class="cell cell--input"><span class="cell__label">Передоплата, ₴</span><input id="prepaid" type="number" inputmode="numeric" min="0" value="' + esc(o.prepaidAmount || 0) + '">' +
          '<button class="btn btn--sm" data-act="prepaid">Зберегти</button></label>') +

      group("Доставка",
        kvRow("Спосіб", needAddress ? "уточнити в розмові" : esc(DELIVERY[o.deliveryType] || o.deliveryType)) +
        kvRow("Місто", esc(o.cityName || "—") + (o.cityRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "")) +
        kvRow("Куди", (place || "—") + (o.warehouseRef ? ' <span class="tag tag--ok">з довідника НП</span>' : "")) +
        kvRow("Посилка", shipments) +
        (ship ? "" : '<details class="cell cell--stack"' + (needAddress ? " open" : "") + '><summary class="sub">Виправити доставку / отримувача</summary>' + editForm(o) + "</details>")) +

      group("Клієнт",
        kvRow("Отримувач", esc(o.lastName + " " + o.firstName)) +
        '<a class="cell" href="tel:' + esc(o.phone) + '"><span class="cell__icon">' + icon("phone") + '</span><span class="cell__body"><span class="cell__sub">Телефон</span><span class="cell__title">' + esc(o.phone) + "</span></span>" + CHEV + "</a>" +
        (o.email ? kvRow("Email", esc(o.email)) : "") +
        (o.customer ? kvRow("Історія", esc(o.customer.totalOrders) + " замовл. · отримано на " + uah(o.customer.totalSpent)) : "") +
        (o.comment ? kvRow("Коментар", esc(o.comment)) : "")) +

      group("Відповідальний", '<div class="cell"><select class="inp" id="assignee" data-write aria-label="Відповідальний менеджер"' + (team ? ' data-loaded="1">' + assigneeOptions(o.assigneeId) :
        '><option value="' + esc(o.assigneeId || "") + '">' + esc(o.assignee ? o.assignee.name : "— без менеджера —") + "</option>") + "</select></div>") +
      group("Нотатка менеджера", '<div class="cell cell--stack"><textarea id="note" class="inp" placeholder="Домовленості з клієнтом, нагадування…">' +
        esc(state.notes[o.id] != null ? state.notes[o.id] : o.managerNote || "") + '</textarea><div><button class="btn btn--sm" data-act="note">Зберегти нотатку</button></div></div>') +

      group("Історія", '<div class="cell cell--stack"><ul class="timeline">' + timeline + "</ul></div>") +

      (na ? '<div class="sheet__foot" data-write><button class="btn btn--primary btn--lg" data-act="' + na.act + '">' + icon(na.icon) + " " + esc(na.label) + "</button></div>" : "");

    showDrawer();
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
      (o.isPaid ? "" : '<label class="field full">Оплата<select name="paymentType">' +
        '<option value="COD"' + (o.paymentType === "COD" ? " selected" : "") + ">200 ₴ зараз, решта на пошті</option>" +
        '<option value="' + (o.paymentType === "ONLINE" ? "ONLINE" : "PREPAID") + '"' + (o.paymentType !== "COD" ? " selected" : "") + ">Уся сума одразу</option></select></label>") +
      '<div class="full"><button class="btn btn--primary btn--sm" type="submit">Зберегти зміни</button></div>' +
      "</form>";
  }

  /** Етап 7: ім'я працівника для історії (список команди вже завантажений). */
  function staffName(id) {
    if (id == null) return "без менеджера";
    var u = team && team.items.find(function (x) { return String(x.id) === String(id); });
    return u ? u.name : "працівник #" + id;
  }
  function eventText(e) {
    var p = e.payload || {};
    switch (e.type) {
      case "status_changed": return esc((STATUS_ONE[p.from] || p.from) + " → " + (STATUS_ONE[p.to] || p.to)) + (p.reason ? ' · <span translate="no">' + esc(p.reason) + "</span>" : "");
      case "note": return "— " + esc(p.text);
      case "paid": return p.isPaid ? "позначено оплаченим" : "оплату знято";
      case "receipt": return "🧾 чек отримано — перевірити";
      case "receipt_checked": return "чек перевірено";
      case "ttn_created": return '<span class="mono">' + esc(p.ttn) + "</span>" + (p.codAmount ? " · наложка " + uah(p.codAmount) : "");
      case "ttn_failed": return "— " + esc(p.message);
      case "np_status": return esc(p.npText || SHIP_STATUS[p.status] || p.status);
      case "warning": return esc(WARN[p.kind] || p.kind);
      case "edited": return '<span class="sub">' + esc(Object.keys(p).join(", ")) + "</span>";
      case "assigned": return esc(staffName(p.from) + " → " + staffName(p.to));
      default: return "";
    }
  }

  function patch(body, okMsg) {
    var o = state.current;
    return api("/orders/" + o.id, { method: "PATCH", body: body }).then(function (d) {
      if ("managerNote" in body && (state.notes[o.id] || "").trim() === (body.managerNote || "")) delete state.notes[o.id];
      refreshDrawer(d.order);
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
    if (act === "shipped") return patch({ status: "SHIPPED" }, "Позначено відправленим");
    if (act === "delivered") {
      if (!window.confirm("Клієнт уже отримав замовлення " + o.number + "?\nЗамовлення закриється, а клієнт у Telegram отримає повідомлення «отримано» від бота.")) return;
      return patch({ status: "DELIVERED" }, "Позначено отриманим");
    }
    if (act === "cancel") { askCancel(o).then(function (reason) { if (reason) patch({ status: "CANCELLED", cancelReason: reason }, "Скасовано"); }); return; }
    if (act === "reopen") return patch({ status: "NEW" }, "Замовлення відновлено");
    // 26.12.2026: записано лише частину — «оплачено» ставимо тільки за всю суму й лише після підтвердження.
    if (act === "paid" && !o.isPaid) {
      var all = codPay(o).due;
      if (!window.confirm(t("Клієнт сплатив усю суму") + " " + uah(all) + "?" + (o.prepaidAmount > 0 && o.prepaidAmount < all ? "\n" + t("Зараз записано лише") + " " + uah(o.prepaidAmount) + "." : ""))) return;
      return patch(o.prepaidAmount > 0 ? { isPaid: true, prepaidAmount: all } : { isPaid: true }, "Позначено оплаченим");
    }
    if (act === "paid") return patch({ isPaid: !o.isPaid }, o.isPaid ? "Оплату знято" : "Позначено оплаченим");
    if (act === "prepay-ok") return patch({ prepaidAmount: codPay(o).needPre }, "Передоплату збережено");
    if (act === "paid-full") {
      var full = codPay(o).due;
      if (!window.confirm("Клієнт сплатив усю суму " + uah(full) + "?\nТТН буде без накладеного платежу.")) return;
      return patch({ isPaid: true, prepaidAmount: full }, "Позначено оплаченим");
    }
    if (act === "pay-link") {
      b.disabled = true;
      return api("/orders/" + o.id + "/pay-link", { method: "POST" }).then(function (d) {
        b.disabled = false;
        var done = function (copied) { toast(t(copied ? "Посилання скопійовано — надішліть його клієнту" : "Посилання створено")); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(d.url).then(function () { done(true); }, function () { window.prompt(t("Посилання на оплату") + " " + uah(d.amount), d.url); });
        else window.prompt(t("Посилання на оплату") + " " + uah(d.amount), d.url);
      }).catch(function (ex) { b.disabled = false; toast(ex.message, true); });
    }
    if (act === "receipt") return patch({ receiptChecked: true }, "Чек перевірено");
    if (act === "note") return patch({ managerNote: $("#note").value.trim() || null }, "Нотатку збережено");
    if (act === "prepaid") return patch({ prepaidAmount: Math.max(0, Math.round(Number($("#prepaid").value) || 0)) }, "Передоплату збережено");
    if (act === "ttn-delete") {
      var dship = liveShipment(o);
      if (!window.confirm(t("Видалити ТТН") + " " + (dship ? dship.ttn : "") + "?\n" + t("Лише поки посилку не передано Новій Пошті. Замовлення повернеться в «Підтверджене», потім можна створити нову ТТН."))) return;
      b.disabled = true;
      return api("/orders/" + o.id + "/ttn/delete", { method: "POST" }).then(function (d) {
        refreshDrawer(d.order);
        toast(t("ТТН видалено") + (d.unpaidFixed ? " · " + t("позначку «оплачено» знято") : ""));
        refreshLists();
      }).catch(function (ex) { b.disabled = false; toast(ex.message, true); });
    }
    if (act === "ttn" || act === "refresh") {
      b.disabled = true;
      b.textContent = act === "ttn" ? "Створюю…" : "Оновлюю…";
      return api("/orders/" + o.id + (act === "ttn" ? "/ttn" : "/refresh-status"), { method: "POST" }).then(function (d) {
        refreshDrawer(d.order);
        toast(act === "ttn" ? ttnToast(d) : d.changed ? "Статус оновлено" : "Без змін");
        refreshLists();
      }).catch(function (ex) {
        toast(ex.message, true);
        if (state.current && String(state.current.id) === String(o.id)) openOrder(o.id);
      });
    }
  });

  $("#drawer").addEventListener("input", function (e) {
    if (e.target.id !== "note" || !state.current) return;
    if (noteDirty()) state.notes[state.current.id] = e.target.value; else delete state.notes[state.current.id];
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
    var pt = f.get("paymentType");
    if (pt && pt !== o.paymentType) body.paymentType = String(pt);
    // Змінили місто/відділення вручну — старі Ref із довідника більше не дійсні.
    if (body.cityName !== o.cityName) body.cityRef = null;
    if (body.cityName !== o.cityName || body.warehouseNumber !== o.warehouseNumber || body.deliveryType !== o.deliveryType) {
      body.warehouseRef = null;
      body.warehouseText = null;
    }
    patch(body, "Дані збережено");
  });

  // ── Клієнти (етап 10 + 11): пошук, сегменти чипами, фільтри в аркуші, догрузка списку ──
  var cl = { page: 1, analytics: null, total: 0, shown: 0, pageSize: 50, loading: false, more: false, sort: "recent" };
  // Редизайн, крок 5: на комп'ютері клієнти — таблиця з сортуванням за стовпцями (сервер сортує всю базу, не сторінку).
  var CL_COLS = [["name", "Клієнт"], ["", "Телефон"], ["", "Місто"], ["", "Джерело"], ["orders", "Замовлень"], ["spent", "Сума покупок"], ["lastOrder", "Остання покупка"], ["", "Сегменти"], ["", "Менеджер"]];
  function clTableHead() {
    return '<table class="table ctable"><thead><tr>' + cbHead("customers") + CL_COLS.map(function (c, i) {
      var num_ = i >= 4 && i <= 5 ? ' class="r"' : "";
      if (!c[0]) return "<th" + num_ + ">" + esc(c[1]) + "</th>";
      var on = cl.sort === c[0];
      return "<th" + num_ + ' aria-sort="' + (on ? (c[0] === "name" ? "ascending" : "descending") : "none") + '"><button type="button" class="th-sort' + (on ? " is-active" : "") + '" data-cl-sort="' + c[0] + '">' + esc(c[1]) + (on ? (c[0] === "name" ? " ↑" : " ↓") : "") + "</button></th>";
    }).join("") + "</tr></thead><tbody></tbody></table>";
  }
  function clientTr(c) {
    var name = c.fullName || c.igName || c.phone || "—";
    var ig = c.igLogin ? "@" + c.igLogin : c.igName && c.fullName ? c.igName : "";
    var tags = (c.segments || []).slice(0, 2).map(function (sg) { return '<span class="tag">' + esc((SEG_ICON[sg] || "") + " " + sg) + "</span>"; }).join(" ") +
      (c.lossLabel ? ' <span class="tag tag--warn">' + esc(c.lossLabel) + "</span>" : "") + (c.optOut ? ' <span class="tag">стоп</span>' : "");
    return '<tr class="crow' + (bulk.customers.has(String(c.id)) ? " is-sel" : "") + '" data-customer="' + esc(c.id) + '" tabindex="0">' + cbCell("customers", c.id) +
      '<td><span class="crow__who"><span class="ava ava--sm" aria-hidden="true">' + esc(initials(name)) + '</span><span><b>' + esc(name) + "</b>" + (ig ? '<span class="sub">' + esc(ig) + "</span>" : "") + "</span></span></td>" +
      '<td class="num">' + esc(c.phone || "—") + "</td>" +
      "<td>" + esc(c.cityName || "—") + "</td>" +
      '<td class="sub crow__src" title="' + esc(c.source || "") + '">' + esc(c.source || "—") + "</td>" +
      '<td class="r num">' + esc(c.orders || 0) + "</td>" +
      '<td class="r num">' + (c.totalSpent ? uah(c.totalSpent) : "—") + "</td>" +
      '<td class="sub num">' + esc(c.lastOrderAt ? shortTime(c.lastOrderAt) : "—") + "</td>" +
      "<td>" + (tags || '<span class="sub">—</span>') + "</td>" +
      '<td class="sub">' + esc(c.assignee ? c.assignee.name : "—") + "</td></tr>";
  }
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
    if (cl.sort !== "recent") q.push("sort=" + cl.sort);
    q.push("page=" + cl.page);
    return "?" + q.join("&");
  }
  function clActiveCount() {
    return ["#clLoss", "#clCity", "#clColor"].filter(function (s) { return $(s).value.trim(); }).length;
  }
  function renderClChips() {
    var a = cl.analytics;
    var seg = $("#clSegment").value, buyers = $("#clBuyers").checked;
    var chip = function (on, attrs, label) { return '<button type="button" class="chip' + (on ? " is-active" : "") + '" aria-pressed="' + on + '"' + attrs + ">" + label + "</button>"; };
    $("#clChips").innerHTML =
      chip(!seg && !buyers, ' data-cl-seg=""', "Усі") +
      chip(buyers, " data-cl-buyers", "Покупці" + (a ? " <b>" + num(a.buyers) + "</b>" : "")) +
      (a ? a.segments.map(function (x) {
        return chip(seg === x.key, ' data-cl-seg="' + esc(x.key) + '"', esc((SEG_ICON[x.key] ? SEG_ICON[x.key] + " " : "") + (x.label || x.key)) + " <b>" + num(x.count) + "</b>");
      }).join("") : "");
    $("#clFiltersMark").hidden = !clActiveCount();
  }
  function loadClientsAnalytics() {
    return api("/clients/analytics").then(function (a) {
      cl.analytics = a;
      var segSel = $("#clSegment"), lossSel = $("#clLoss"), sv = segSel.value, lv = lossSel.value;
      segSel.innerHTML = '<option value="">Усі сегменти</option>' + a.segments.map(function (x) { return '<option value="' + esc(x.key) + '">' + esc(x.key) + "</option>"; }).join("");
      lossSel.innerHTML = '<option value="">Будь-яка причина</option>' + a.loss.map(function (x) { return '<option value="' + esc(x.key) + '">' + esc(x.label) + "</option>"; }).join("");
      segSel.value = sv; lossSel.value = lv;
      $("#clientsTop").innerHTML = '<p class="group__f">Усього <b>' + num(a.total) + "</b> · покупців <b>" + num(a.buyers) + "</b> · з архіву Instagram <b>" + num(a.imported) + "</b>" +
        (a.optOut ? " · написали «стоп» <b>" + num(a.optOut) + "</b>" : "") + "</p>";
      renderClChips();
    }).catch(function () { $("#clientsTop").innerHTML = ""; });
  }
  function clientRow(c) {
    var name = c.fullName || c.igName || c.phone || "—";
    var ig = c.igLogin ? "@" + c.igLogin : c.igName && c.fullName ? c.igName : c.loginHint || "";
    var sub = [ig, c.cityName, c.orders ? c.orders + " замовл." : c.archiveOrders ? "архів " + c.archiveOrders : ""].filter(Boolean).join(" · ");
    var tags = (c.segments || []).slice(0, 2).map(function (sg) { return '<span class="tag">' + esc((SEG_ICON[sg] || "") + " " + sg) + "</span>"; }).join(" ") +
      (c.lossLabel ? ' <span class="tag tag--warn">' + esc(c.lossLabel) + "</span>" : "") + (c.optOut ? ' <span class="tag">стоп</span>' : "");
    return '<button type="button" class="cell cell--ava" data-customer="' + esc(c.id) + '"><span class="ava" aria-hidden="true">' + esc(initials(name)) + "</span>" +
      '<span class="cell__body"><span class="cell__title">' + esc(name) + "</span>" +
      '<span class="cell__sub">' + esc(sub || c.phone || "") + "</span>" + (tags ? '<span class="cell__tags">' + tags + "</span>" : "") + "</span>" +
      '<span class="cell__value sub">' + esc(shortTime(c.lastContactAt || c.lastOrderAt || c.firstSeenAt)) + "</span>" + CHEV + "</button>";
  }
  /** mode = "more" — догрузити наступну сторінку в кінець списку (≈580 клієнтів не рендеримо разом). */
  function loadCustomers(mode) {
    var more = mode === "more";
    if (cl.loading && more) return;
    if (!more) cl.page = 1;
    if (!cl.analytics) loadClientsAnalytics();
    renderClChips();
    cl.loading = true;
    var reqPage = cl.page;
    api("/clients" + clFilter()).then(function (d) {
      if (reqPage !== cl.page) return;
      cl.total = d.total; cl.pageSize = d.pageSize || 50;
      var table = isDesk();
      $("#customersList").classList.toggle("list-inset--table", table);
      if (table) {
        if (!more && bulk.customers.size) bulkClear("customers");
        if (!more || !$("#customersList tbody")) $("#customersList").innerHTML = d.items.length ? clTableHead() : "";
        var tb = $("#customersList tbody");
        if (tb) tb.insertAdjacentHTML("beforeend", d.items.map(clientTr).join(""));
      } else {
        var html = d.items.map(clientRow).join("");
        if (more) $("#customersList").insertAdjacentHTML("beforeend", html);
        else $("#customersList").innerHTML = html;
      }
      cl.shown = (more ? cl.shown : 0) + d.items.length;
      cl.more = cl.shown < d.total;
      if (!d.total) {
        $("#clPager").innerHTML = '<div class="empty"><div class="empty__icon">' + icon("clients", "ico--xl") + "</div><p>Клієнтів не знайдено.</p></div>";
        return;
      }
      $("#clPager").innerHTML = '<span class="sub">' + num(cl.shown) + " з " + num(d.total) + "</span>" +
        (cl.more ? '<button type="button" class="btn btn--sm" data-clmore>Показати ще</button>' : "");
    }).catch(function (e) { toast(e.message, true); }).then(function () { cl.loading = false; });
  }
  function clMore() { if (cl.more && !cl.loading) { cl.page += 1; loadCustomers("more"); } }
  // Автодогрузка, коли низ списку з'являється на екрані.
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (en) {
      if (en[0].isIntersecting && !$("#tab-customers").hidden && cl.shown) clMore();
    }, { rootMargin: "400px 0px" }).observe($("#clPager"));
  }
  var custTimer;
  ["#customerSearch", "#clCity", "#clColor"].forEach(function (sel) {
    $(sel).addEventListener("input", function () { clearTimeout(custTimer); custTimer = setTimeout(function () { loadCustomers(); }, 300); });
  });
  ["#clSegment", "#clLoss", "#clBuyers"].forEach(function (sel) { $(sel).addEventListener("change", function () { loadCustomers(); }); });
  $("#clPager").addEventListener("click", function (e) { if (e.target.closest("[data-clmore]")) clMore(); });
  $("#customersList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-cl-sort]");
    if (!b) return;
    e.stopPropagation();
    cl.sort = cl.sort === b.dataset.clSort ? "recent" : b.dataset.clSort;
    loadCustomers();
  }, true);
  $("#customersList").addEventListener("keydown", function (e) {
    var r = e.target.closest(".crow");
    if (r && e.target === r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openCustomer(r.dataset.customer); }
  });
  $("#clChips").addEventListener("click", function (e) {
    var b = e.target.closest("[data-cl-seg],[data-cl-buyers]");
    if (!b) return;
    if (b.hasAttribute("data-cl-buyers")) $("#clBuyers").checked = !$("#clBuyers").checked;
    else { $("#clSegment").value = b.dataset.clSeg; if (!b.dataset.clSeg) $("#clBuyers").checked = false; }
    loadCustomers();
  });
  // Аркуш «Фільтри»: причина «не купив», місто, колір + імпорт архіву й аудиторія Meta (власник).
  $("#clFiltersBtn").addEventListener("click", openClientFilters);
  function openClientFilters() {
    var a = cl.analytics || { loss: [], cities: [], colors: [] };
    var check = function (on) { return on ? icon("check", "chev") : ""; };
    var lv = $("#clLoss").value;
    var quick = function (arr, attr, cur) {
      return arr.length ? '<div class="cell cell--stack cell--static"><div class="chips">' + arr.slice(0, 12).map(function (x) {
        var on = cur && cur.toLowerCase() === String(x.key).toLowerCase();
        return '<button type="button" class="chip' + (on ? " is-active" : "") + '" ' + attr + '="' + esc(x.key) + '">' + esc(x.label || x.key) + " <b>" + num(x.count) + "</b></button>";
      }).join("") + "</div></div>" : "";
    };
    openPanel(head("Фільтри") +
      group("Чому не купили",
        cell({ title: "Будь-яка причина", value: check(!lv), chev: false, attrs: ' data-clf-loss=""' }) +
        a.loss.map(function (x) { return cell({ title: x.label, value: '<span class="cell__count">' + num(x.count) + "</span>" + check(lv === x.key), chev: false, attrs: ' data-clf-loss="' + esc(x.key) + '"' }); }).join("")) +
      group("Місто",
        '<label class="cell cell--input"><span class="cell__label">Місто</span><input data-clf-input="clCity" value="' + esc($("#clCity").value) + '" placeholder="Київ"></label>' +
        quick(a.cities || [], "data-clf-city", $("#clCity").value)) +
      group("Колір",
        '<label class="cell cell--input"><span class="cell__label">Колір</span><input data-clf-input="clColor" value="' + esc($("#clColor").value) + '" placeholder="рожевий"></label>' +
        quick(a.colors || [], "data-clf-color", $("#clColor").value)) +
      (isOwner() ? group("Дані",
        cell({ icon: "doc", tone: "blue", title: "⬆︎ Імпорт архіву", sub: "JSON-масив клієнтів (архів Instagram)", attrs: " data-clf-import" }) +
        cell({ icon: "group", tone: "indigo", title: "⬇︎ Аудиторія Meta", sub: "CSV для Meta Custom Audience", attrs: " data-clf-audience" })) : "") +
      '<div class="sheet__foot sheet__foot--any"><button type="button" class="btn btn--ghost" data-clf-reset>Скинути</button><button type="button" class="btn btn--primary btn--lg" data-close>Готово</button></div>');
  }
  $("#drawer").addEventListener("click", function (e) {
    var b = e.target.closest("[data-clf-loss],[data-clf-city],[data-clf-color],[data-clf-reset],[data-clf-import],[data-clf-audience]");
    if (!b) return;
    if (b.hasAttribute("data-clf-import")) { $("#clImportFile").click(); return; }
    if (b.hasAttribute("data-clf-audience")) { clAudience(); return; }
    if (b.hasAttribute("data-clf-reset")) { $("#clLoss").value = ""; $("#clCity").value = ""; $("#clColor").value = ""; }
    if (b.dataset.clfLoss !== undefined) $("#clLoss").value = b.dataset.clfLoss;
    if (b.dataset.clfCity !== undefined) $("#clCity").value = $("#clCity").value === b.dataset.clfCity ? "" : b.dataset.clfCity;
    if (b.dataset.clfColor !== undefined) $("#clColor").value = $("#clColor").value === b.dataset.clfColor ? "" : b.dataset.clfColor;
    loadCustomers();
    var keep = $("#drawer").scrollTop;
    openClientFilters();
    $("#drawer").scrollTop = keep;
  });
  $("#drawer").addEventListener("input", function (e) {
    var k = e.target.dataset && e.target.dataset.clfInput;
    if (!k) return;
    $("#" + k).value = e.target.value;
    clearTimeout(custTimer);
    custTimer = setTimeout(function () { loadCustomers(); }, 350);
  });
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
  function clAudience() {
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
  }

  // ── Dialogs (Instagram / Facebook / Telegram / Threads) — вигляд iMessage ──────────
  var CHANNEL = {
    INSTAGRAM: ["📸", "Instagram"], FACEBOOK: ["💙", "Facebook"], TELEGRAM: ["✈️", "Telegram"],
    THREADS: ["🧵", "Threads"], SITE: ["🌐", "Сайт"],
  };
  var CONV_STATUS = { OPEN: "Відкриті", WAITING: "Чекаємо клієнта", CLOSED: "Закриті" };
  // 18.12.2026: які канали увімкнені в «Діалогах» (CRM → Налаштування → Діалоги: канали). null — ще не відомо.
  var DLG_CHANNELS = ["TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS"];
  var DLG_CH_LABEL = { TELEGRAM: "Telegram-бот (@StanSmayBot)", INSTAGRAM: "Instagram", FACEBOOK: "Facebook (Messenger)", THREADS: "Threads (коментарі під нашими постами)" };
  function dialogChannels() { return (state.user && state.user.dialogChannels) || null; }
  function socialEnabled() { var c = dialogChannels(); return !c || c.some(function (x) { return x !== "TELEGRAM"; }); }
  /** Сховати/показати «Соцмережі» в меню за налаштуванням каналів. */
  function applyDialogChannels() {
    var on = socialEnabled();
    document.querySelectorAll('.tab[data-tab="social"]').forEach(function (b) { b.hidden = !on; });
    if (state.tab === "more") renderMore();
    if (!on && state.tab === "social") showTab("overview");
  }
  var dlg = { status: "", q: "", currentId: null, current: null, list: [], drafts: {}, priv: {} };

  function chan(c) { var x = CHANNEL[c] || ["💬", c]; return '<span class="chan" title="' + esc(x[1]) + '">' + x[0] + "</span>"; }
  function who(c) { return c.title || (CHANNEL[c.channel] ? CHANNEL[c.channel][1] : "") + " · " + String(c.externalThreadId).slice(-6); }
  function ava(c, cls) {
    var x = CHANNEL[c.channel] || ["💬", c.channel];
    return '<span class="ava' + (cls ? " " + cls : "") + '" aria-hidden="true">' + esc(initials(c.title || x[1])) +
      '<span class="ava__ch" title="' + esc(x[1]) + '">' + icon(SRC_ICO[c.channel] || "dialogs") + "</span></span>";
  }
  /** Сьогодні — час, раніше — дата (як у «Повідомленнях»). */
  function shortTime(s) {
    if (!s) return "";
    var d = new Date(s), now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(loc(), { hour: "2-digit", minute: "2-digit" });
    return d.toLocaleDateString(loc(), { day: "2-digit", month: "2-digit" });
  }
  function author(m, c) {
    if (m.direction === "IN") return esc((m.meta && m.meta.fromName) || c.title || "Клієнт");
    if (m.author === "manager:instagram") return "👤 Менеджер · в Instagram";
    if (m.author === "manager:facebook") return "👤 Менеджер · у Facebook";
    if (m.author === "ai") return "🤖 ШІ-асистент";
    if (m.author === "ai:auto") return "🤖 ШІ (авто)";
    if (m.author === "bot") return "🛍 Бот магазину";
    if (m.authorName && /^manager:/.test(m.author || "")) return "👤 " + esc(m.authorName);
    if (/^manager:/.test(m.author || "") && m.author !== "manager:owner") return "👤 " + esc(m.author.slice(8));
    return "👤 Менеджер";
  }

  function renderDialogPills() {
    var pills = [["", "Усі"]].concat(Object.keys(CONV_STATUS).map(function (k) { return [k, CONV_STATUS[k]]; }));
    $("#dialogPills").innerHTML = pills.map(function (p) {
      var on = dlg.status === p[0];
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-status="' + p[0] + '">' + esc(p[1]) + "</button>";
    }).join("");
  }
  $("#dialogPills").addEventListener("click", function (e) {
    var b = e.target.closest("[data-status]");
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

  function setUnread(n) { setBadge("dialogs", n); }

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
        ? "ШІ-асистент вимкнений у Налаштуваннях — на всі повідомлення відповідає менеджер."
        : "ШІ-асистент не підключений (CRM → Налаштування → ШІ) — на всі повідомлення відповідає менеджер.";
      renderDialogList();
    }).catch(function (e) { toast(e.message, true); });
  }

  function renderDialogList() {
    if (!dlg.list.length) {
      var onlyTg = (dialogChannels() || []).join() === "TELEGRAM";
      $("#dialogList").innerHTML = '<div class="empty"><div class="empty__icon">' + icon("dialogs", "ico--xl") + "</div><p>" +
        (onlyTg ? "Діалогів поки немає. Тут з’явиться листування з Telegram-ботом." : "Діалогів поки немає. Тут з’явиться листування з Instagram, Facebook і Telegram.") + "</p></div>";
      return;
    }
    $("#dialogList").innerHTML = dlg.list.map(function (c) {
      var last = c.lastMessage;
      var lastText = last ? (last.direction === "OUT" ? (last.author === "ai" ? "🤖 " : last.author === "ai:auto" ? "🤖 ШІ (авто): " : "Ви: ") : "") + last.text : "";
      var tags = (c.handoffs || c.handoffReason ? '<span class="tag tag--bad" title="' + esc(c.handoffReason || "") + '">потрібен менеджер</span>' : "") +
        (c.receiptAt ? '<span class="tag tag--warn">🧾 чек отримано — перевірити</span>' : "") +
        (c.optOut ? '<span class="tag" title="Клієнт написав «стоп» — без нагадувань">стоп</span>' : "") +
        (c.aiEnabled ? '<span class="tag tag--ok">ШІ</span>' : "") +
        (c.status === "CLOSED" ? '<span class="tag">закритий</span>' : "") +
        (c.ordersCount ? '<span class="tag tag--warn">замовлень: ' + c.ordersCount + "</span>" : "");
      return '<button type="button" class="dlg' + (String(c.id) === String(dlg.currentId) ? " is-active" : "") + (c.unreadCount ? " is-unread" : "") +
        '" data-id="' + esc(c.id) + '"' + (String(c.id) === String(dlg.currentId) ? ' aria-current="true"' : "") + ">" +
        (c.unreadCount ? '<span class="dlg__dot" aria-label="Непрочитані: ' + c.unreadCount + '"></span>' : "") +
        ava(c) +
        '<span class="dlg__body"><span class="dlg__top"><b class="dlg__name">' + esc(who(c)) + "</b>" +
        '<span class="dlg__time">' + esc(shortTime(c.lastMessageAt)) + "</span>" + CHEV + "</span>" +
        '<span class="dlg__last">' + esc(lastText.slice(0, 140)) + "</span>" +
        (tags ? '<span class="dlg__tags">' + tags + "</span>" : "") +
        "</span></button>";
    }).join("");
  }
  $("#dialogList").addEventListener("click", function (e) {
    var b = e.target.closest(".dlg");
    if (b) openDialog(b.dataset.id);
  });

  function setChatOpen(on) {
    $("#dialogs").classList.toggle("has-view", on);
    $("#tab-dialogs").classList.toggle("has-view", on);
    document.body.classList.toggle("has-chat", on && state.tab === "dialogs");
  }
  function closeDialogView() {
    setChatOpen(false);
    dlg.currentId = null;
    dlg.current = null;
    if (location.hash.indexOf("#dialog-") === 0) history.replaceState(null, "", location.pathname);
    $("#dialogView").innerHTML = '<div class="empty"><div class="empty__icon">' + icon("dialogs", "ico--xl") + "</div><p>Оберіть діалог зліва.</p></div>";
    renderDialogList();
  }
  function openDialog(id) {
    dlg.currentId = id;
    if (location.hash !== "#dialog-" + id) history.replaceState(null, "", "#dialog-" + id);
    setChatOpen(true);
    return api("/conversations/" + id).then(function (d) {
      // 26.12.2026: поки відповідь ішла, менеджер відкрив іншого клієнта — не перемикаємо екран назад.
      if (String(dlg.currentId) !== String(id)) return;
      dlg.current = d.conversation;
      if (d.conversation.disabled) { renderDialogDisabled(d.conversation); renderDialogList(); return; }
      renderDialog(d.conversation, d.aiConfigured);
      var item = dlg.list.find(function (x) { return String(x.id) === String(id); });
      if (item && item.unreadCount) { item.unreadCount = 0; renderDialogList(); loadDialogs(); }
      else renderDialogList();
    }).catch(function (e) { if (String(dlg.currentId) === String(id)) toast(e.message, true); });
  }
  /** Оновити діалог після дії в ньому — лише якщо він досі відкритий (інакше екран перескочив би на іншого клієнта). */
  function reopenDialog(id) {
    return String(dlg.currentId) === String(id) ? openDialog(id) : Promise.resolve();
  }
  /** Набрана, але не надіслана відповідь — окремо для кожного діалогу, щоб не зникала й не потрапила до іншого клієнта. */
  function keepDraft() {
    var x = $("#dvText"), pr = $("#dvPrivate");
    if (!dlg.current) return;
    if (x) { if (x.value.trim()) dlg.drafts[dlg.current.id] = x.value; else delete dlg.drafts[dlg.current.id]; }
    if (pr) dlg.priv[dlg.current.id] = pr.checked;
  }

  function renderMessages(c) {
    if (!c.messages.length) return '<p class="muted">Повідомлень немає.</p>';
    var prevKey = "";
    return c.messages.map(function (m) {
      var cls = m.direction === "IN" ? "msg msg--in" : m.author === "ai" || m.author === "ai:auto" || m.author === "bot" ? "msg msg--ai" : "msg msg--out";
      var undelivered = m.direction === "OUT" && m.meta && m.meta.live === false;
      var key = m.direction + "|" + (m.author || "");
      var cont = key === prevKey;
      prevKey = key;
      var img = m.meta && m.meta.image;
      var cap = img ? String(m.text || "").replace(/^\[фото\]\s*\S*\s*/, "").trim() : "";
      var bodyHtml = img
        ? '<a class="msg__imgwrap" href="' + esc(img) + '" target="_blank" rel="noopener"><img class="msg__img" src="' + esc(img) + '" alt="фото" loading="lazy"></a>' + (cap ? '<div class="msg__text">' + esc(cap) + "</div>" : "")
        : '<div class="msg__text">' + esc(m.text) + "</div>";
      return '<div class="' + cls + (cont ? " msg--cont" : "") + '"><div class="msg__meta">' + author(m, c) + " · " + esc(dt(m.createdAt)) +
        (undelivered ? ' · <span title="Канал не налаштований — повідомлення збережене лише в CRM">не відправлено</span>' : "") +
        '</div>' + bodyHtml + "</div>";
    }).join("");
  }

  /** 18.12.2026: діалог каналу, вимкненого в налаштуваннях, — без помилки, лише пояснення (історія в базі ціла). */
  function renderDialogDisabled(c) {
    var ch = CHANNEL[c.channel] ? CHANNEL[c.channel][1] : c.channel;
    $("#dialogView").innerHTML =
      '<div class="dv__head">' +
        '<button type="button" class="btn btn--ghost dv__back" data-act="back" aria-label="Назад до діалогів">' + icon("back") + "<span>Діалоги</span></button>" +
        '<h2 class="dv__title">' + chan(c.channel) + "<span>" + esc(ch) + "</span></h2></div>" +
      '<div class="dv__msgs"><p class="notice">Канал вимкнено в налаштуваннях.</p>' +
      '<p class="sub">Листування збережено, але поки канал вимкнено, його не видно, ШІ тут не відповідає, а нагадування й сповіщення не надсилаються. ' +
        (isOwner() ? "Увімкнути: Налаштування → Діалоги: канали." : "Увімкнути може власник у Налаштуваннях.") + "</p>" +
      (isOwner() ? '<p><button type="button" class="btn btn--sm" data-go-dlg-settings>Відкрити налаштування каналів</button></p>' : "") + "</div>";
  }
  $("#dialogView").addEventListener("click", function (e) {
    if (!e.target.closest("[data-go-dlg-settings]")) return;
    setv.section = "dialogs";
    showTab("settings");
  });

  function renderDialog(c, aiConfigured) {
    var old = $("#dvText"), caret = old && document.activeElement === old && String(dlg.shownId) === String(c.id) ? old.selectionStart : null;
    dlg.shownId = c.id;
    var orders = (c.orders || []).map(function (o) {
      return '<a href="#order-' + esc(o.id) + '" class="ordlink" data-order="' + esc(o.id) + '">' + esc(o.number) + "</a> " + badge(o.status) + ' <span class="sub">' + uah(o.total) + "</span>";
    }).join(" ");
    var isThreads = c.channel === "THREADS" && !c.manual;
    var isComment = !!c.comment;
    var warn = "";
    if (!c.windowOpen) warn = '<p class="notice">Минуло понад 7 днів від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише.</p>';
    else if (c.humanAgent) warn = '<p class="notice">Минуло понад 24 години — ШІ вже не може відповісти. Ваша відповідь піде з позначкою «живий менеджер» (Meta дозволяє до 7 днів).</p>';
    else if (!c.live) warn = '<p class="notice">Відправка в ' + esc(CHANNEL[c.channel] ? CHANNEL[c.channel][1] : c.channel) + " не налаштована на сервері — відповідь збережеться лише в CRM.</p>";

    $("#dialogView").innerHTML =
      '<div class="dv__head">' +
        '<button type="button" class="btn btn--ghost dv__back" data-act="back" aria-label="Назад до діалогів">' + icon("back") + "<span>Діалоги</span></button>" +
        '<h2 class="dv__title">' + ava(c, "ava--sm") + "<span>" + esc(who(c)) + "</span></h2>" +
        '<div class="dv__tools">' +
        (isComment ? '<span class="tag" title="Відповідь на коментар — публічна, під постом. ШІ сюди не пише.">Коментар під постом</span>' :
         isThreads ? '<span class="tag" title="У Threads відповідь публічна. Під нашими постами ШІ може відповісти сам («Авто-відповіді», з лімітами); скарги, повернення й негатив — лише менеджер">ШІ пропонує · авто — за правилами</span>' :
          '<label class="switch" title="' + (aiConfigured ? "ШІ-асистент відповідає сам" : "ШІ не налаштований на сервері") + '">' +
          '<input type="checkbox" data-act="ai"' + (c.aiEnabled ? " checked" : "") + "> ШІ відповідає</label>") +
        '<button type="button" class="btn btn--sm" data-act="order" data-write>' + icon("receipt") + " Оформити замовлення</button>" +
        (c.status === "CLOSED"
          ? '<button type="button" class="btn btn--sm" data-act="reopen" data-write>Відкрити</button>'
          : '<button type="button" class="btn btn--sm" data-act="close" data-write>Закрити</button>') +
        "</div>" +
      "</div>" +
      (orders ? '<div class="dv__orders"><span class="sub">Замовлення:</span> ' + orders + "</div>" : "") +
      relatedBox(c) +
      flagsBox(c) +
      '<div class="dv__msgs" id="dvMsgs">' + renderMessages(c) + "</div>" +
      '<div class="dv__composeWrap">' +
      (isThreads ? '<div id="dvDrafts"></div>' : '<div id="dvHandoff"></div>') +
      warn +
      '<form class="dv__compose" id="dvCompose">' +
      '<textarea id="dvText" rows="1" maxlength="4000" aria-label="Відповідь клієнту" placeholder="' + (c.manual ? "Що Ви відповіли на платформі" : isComment ? "Відповідь під коментарем" : "Повідомлення") + '" title="Ctrl+Enter — надіслати"' + (c.windowOpen ? "" : " disabled") + "></textarea>" +
      (c.windowOpen && !isThreads && !isComment && !c.manual
        ? '<input type="file" id="dvPhoto" accept="image/*" hidden><button class="btn btn--ghost send" type="button" id="dvPhotoBtn" data-write aria-label="Додати фото" title="Надіслати фото з комп\'ютера">' + icon("media") + "</button>"
        : "") +
      '<button class="btn btn--primary send" type="submit" aria-label="Надіслати" title="Надіслати"' + (c.windowOpen ? "" : " disabled") + ">" + icon("send") + "</button>" +
      "</form>" +
      (isComment ? '<label class="switch dv__private"><input type="checkbox" id="dvPrivate"> Відповісти в особисті (Direct / Messenger), а не під постом</label>' : "") +
      (c.manual ? '<p class="sub">Діалог додано вручну: CRM нічого не надсилає сама. Надішліть відповідь на платформі, а тут збережіть її текст — це історія для команди.</p>' : "") +
      (isComment ? '<p class="sub">Відповідь видно всім під постом. Ціни й домовленості краще писати в особисті — позначте галочку вище (Meta дозволяє одне особисте повідомлення на коментар протягом 7 днів).</p>' :
       isThreads ? '<p class="sub">Відповідь у Threads — публічна, під коментарем клієнта. Ціни — лише з каталогу; посилання — лише на сайт або @StanSmayBot. На скарги, повернення й проблеми із замовленням ШІ сам не відповідає.</p>'
        : '<p class="sub">Коли Ви відповідаєте, ШІ в цьому діалозі вимикається — увімкніть перемикач «ШІ відповідає», щоб повернути автовідповіді.</p>') +
      "</div>";
    var box = $("#dvMsgs");
    box.scrollTop = box.scrollHeight;
    var tx = $("#dvText"), pv = $("#dvPrivate");
    if (pv && dlg.priv[c.id]) pv.checked = true;
    if (tx && dlg.drafts[c.id]) { tx.value = dlg.drafts[c.id]; autoGrow(tx); }
    if (tx && caret != null && !tx.disabled) { tx.focus(); tx.setSelectionRange(caret, caret); }
    if (isThreads) loadDrafts(c.id);
    else if (c.handoffReason) loadHandoff(c.id);
  }
  // 18.12.2026: інші діалоги тієї самої людини (прив'язані до одного клієнта: Instagram, Facebook, Telegram).
  function relatedBox(c) {
    var rel = c.related || [];
    if (!rel.length) return "";
    return '<div class="dv__orders"><span class="sub">Ця людина також пише:</span> ' + rel.map(function (r) {
      var ch = CHANNEL[r.channel] ? CHANNEL[r.channel][1] : r.channel;
      var what = /^comment:/.test(r.externalThreadId || "") ? "коментар" : "особисті";
      return '<a href="#dialog-' + esc(r.id) + '" class="ordlink" data-open-dialog="' + esc(r.id) + '">' + esc(ch) + " · " + esc(what) + "</a>";
    }).join(" ") + "</div>";
  }
  // Етап 10: «потрібен менеджер» (причина + чернетка ШІ) і «чек отримано — перевірити».
  function flagsBox(c) {
    var out = "";
    if (c.handoffReason) out += '<div class="box box--warn dv__flag"><span class="tag tag--bad">потрібен менеджер</span> <b>' + esc(c.handoffReason) + "</b>" +
      (c.handoffAt ? ' <span class="sub">' + esc(dt(c.handoffAt)) + "</span>" : "") +
      ' <button class="btn btn--sm" data-flag="handoff" data-write>✓ Вирішено</button></div>';
    if (c.receiptAt) out += '<div class="box box--warn dv__flag">🧾 <b>Чек отримано — перевірити</b> <span class="sub">' + esc(dt(c.receiptAt)) +
      " · оплату автоматично не підтверджуємо: перевірте надходження й позначте в замовленні</span>" +
      ' <button class="btn btn--sm" data-flag="receipt" data-write>✓ Чек перевірено</button></div>';
    if (c.funnelStage) out += '<p class="sub dv__funnel">Воронка: ' + esc({ asked: "питав", form: "запитали дані", total: "назвали суму", requisites: "надіслали реквізити", ordered: "замовлення" }[c.funnelStage] || c.funnelStage) +
      (c.followUpAt ? " · нагадування надіслано " + esc(dt(c.followUpAt)) : "") + (c.optOut ? " · клієнт написав «стоп»" : "") + "</p>";
    return out;
  }
  // Чернетка ШІ — пропозиція над полем вводу: «Надіслати» або «Змінити» (вставити в поле).
  function loadHandoff(id) {
    return api("/conversations/" + id + "/handoff").then(function (d) {
      var el = $("#dvHandoff");
      if (!el || !dlg.current || String(dlg.current.id) !== String(id)) return;
      el.innerHTML = (d.drafts || []).map(function (x) {
        return '<div class="suggest suggest--handoff" data-hdraft="' + esc(x.id) + '"><div class="suggest__h">' + icon("sparkles") + "Чернетка ШІ · потрібен менеджер</div>" +
          '<p class="suggest__text">' + esc(x.text) + "</p>" +
          '<div class="row-inline" data-write><button type="button" class="btn btn--sm btn--ghost" data-hdraft-use>Змінити</button>' +
          '<button type="button" class="btn btn--sm btn--primary" data-hdraft-send>Надіслати</button></div></div>';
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
            : '<span class="sub">💡 Чернетка ШІ — надішлеться лише після вашого підтвердження</span>';
        return '<div class="suggest' + (x.handoff ? " suggest--handoff" : "") + '" data-draft="' + esc(x.id) + '"><div class="suggest__h">' + icon("sparkles") + "Пропозиція ШІ</div>" + head +
          (x.error ? ' <span class="cp__err">' + esc(x.error) + "</span>" : "") +
          '<textarea class="inp" rows="2" maxlength="500" data-draft-text aria-label="Текст чернетки">' + esc(x.text) + "</textarea>" +
          '<div class="row-inline" data-write><button type="button" class="btn btn--sm btn--ghost" data-draft-act="reject">Відхилити</button>' +
          '<button type="button" class="btn btn--sm btn--primary" data-draft-act="approve">Надіслати</button></div></div>';
      }).join("") +
        '<div class="row-inline dv__suggestNew" data-write><button type="button" class="btn btn--sm" data-draft-act="new">' + icon("sparkles") + " Запропонувати відповідь</button></div>";
    }).catch(function () {});
  }
  function sendMessage(text, btn) {
    if (!dlg.current || !text) return Promise.resolve();
    if (btn) btn.disabled = true;
    var id = dlg.current.id;
    var priv = $("#dvPrivate");
    var body = { text: text };
    if (priv && priv.checked) body.privateReply = true;
    return api("/conversations/" + id + "/messages", { method: "POST", body: body }).then(function () {
      // Надіслане прибираємо з чернетки; те, що менеджер уже почав набирати далі, лишаємо.
      if (dlg.drafts[id] && dlg.drafts[id].trim() === text) delete dlg.drafts[id];
      delete dlg.priv[id];
      var x = $("#dvText");
      if (x && dlg.current && String(dlg.current.id) === String(id) && x.value.trim() === text) { x.value = ""; autoGrow(x); }
      return reopenDialog(id).then(loadDialogs).then(function () { return true; });
    }).catch(function (ex) { toast(ex.message, true); return false; }).then(function (ok) { if (btn) btn.disabled = false; return ok; });
  }
  // Фото клієнту: читаємо файл як data-URL і шлемо на сервер (той завантажує в сховище й надсилає в канал).
  function sendPhoto(file) {
    if (!dlg.current || !file) return;
    if (file.size > 8 * 1024 * 1024) { toast("Фото більше 8 МБ — зменшіть і спробуйте ще раз", true); return; }
    var id = dlg.current.id;
    var btn = $("#dvPhotoBtn");
    if (btn) btn.disabled = true;
    var reader = new FileReader();
    reader.onload = function () {
      api("/conversations/" + id + "/image", { method: "POST", body: { data: String(reader.result) } })
        .then(function () { return reopenDialog(id).then(loadDialogs); })
        .then(function () { toast("Фото надіслано"); })
        .catch(function (ex) { toast(ex.message, true); })
        .then(function () { var b = $("#dvPhotoBtn"); if (b) b.disabled = false; });
    };
    reader.onerror = function () { toast("Не вдалося прочитати файл", true); if (btn) btn.disabled = false; };
    reader.readAsDataURL(file);
  }

  $("#dialogView").addEventListener("click", function (e) {
    if (e.target.closest("#dvPhotoBtn")) { var fp = $("#dvPhoto"); if (fp) fp.click(); return; }
    var a = e.target.closest("[data-order]");
    if (a) { e.preventDefault(); openOrder(a.dataset.order); return; }
    var od = e.target.closest("[data-open-dialog]");
    if (od) { e.preventDefault(); openDialog(od.dataset.openDialog); return; }
    var hu = e.target.closest("[data-hdraft-use]");
    if (hu) { var tx = $("#dvText"); tx.value = hu.closest("[data-hdraft]").querySelector(".suggest__text").textContent; autoGrow(tx); keepDraft(); tx.focus(); return; }
    var hs = e.target.closest("[data-hdraft-send]");
    if (hs) { sendMessage(hs.closest("[data-hdraft]").querySelector(".suggest__text").textContent.trim(), hs).then(function (ok) { if (ok) toast("Надіслано"); }); return; }
    var fl = e.target.closest("[data-flag]");
    if (fl && dlg.current) {
      var fid = dlg.current.id, body = {};
      body[fl.dataset.flag] = true;
      fl.disabled = true;
      api("/conversations/" + fid + "/resolve", { method: "POST", body: body })
        .then(function (r) { toast(fl.dataset.flag === "receipt" ? "Позначку чека знято — не забудьте позначити оплату в замовленні" : r && r.aiResumed ? "Позначку знято — далі знову відповідає ШІ" : "Позначку знято"); return reopenDialog(fid).then(loadDialogs); })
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
        return act === "approve" ? reopenDialog(cid).then(loadDialogs) : loadDrafts(cid);
      }).catch(function (ex) { da.disabled = false; toast(ex.message, true); });
      return;
    }
    var b = e.target.closest("[data-act]");
    if (!b || !dlg.current) return;
    var id = dlg.current.id;
    if (b.dataset.act === "back") closeDialogView();
    else if (b.dataset.act === "order") openNewOrder({ conversation: dlg.current });
    else if (b.dataset.act === "close" || b.dataset.act === "reopen") {
      patchDialog(id, { status: b.dataset.act === "close" ? "CLOSED" : "OPEN" }, b.dataset.act === "close" ? "Діалог закрито" : "Діалог відкрито");
    }
  });
  $("#dialogView").addEventListener("change", function (e) {
    if (e.target.id === "dvPhoto") {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) sendPhoto(f);
      return;
    }
    if (e.target.id === "dvPrivate") { keepDraft(); return; }
    if (e.target.dataset.act !== "ai" || !dlg.current) return;
    var on = e.target.checked;
    patchDialog(dlg.current.id, { aiEnabled: on }, on ? "ШІ знову відповідає в цьому діалозі" : "ШІ вимкнено — відповідаєте Ви");
  });
  function patchDialog(id, body, msg) {
    api("/conversations/" + id, { method: "PATCH", body: body }).then(function () {
      toast(msg);
      return reopenDialog(id).then(loadDialogs);
    }).catch(function (e) { toast(e.message, true); });
  }
  function autoGrow(t) { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; }
  $("#dialogView").addEventListener("input", function (e) { if (e.target.id === "dvText") { autoGrow(e.target); keepDraft(); } });
  $("#dialogView").addEventListener("submit", function (e) {
    if (e.target.id !== "dvCompose" || !dlg.current) return;
    e.preventDefault();
    var t = $("#dvText");
    var text = t.value.trim();
    var sb = e.target.querySelector("button[type=submit]");
    if (!text || (sb && sb.disabled)) return; // ще надсилається — друге натискання не дублює
    sendMessage(text, sb);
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
    var pid = dlg.currentId;
    api("/conversations/" + pid).then(function (d) {
      if (String(dlg.currentId) !== String(pid)) return; // уже відкрито іншого клієнта
      var prev = dlg.current;
      // На екрані ще попередній діалог (той не завантажився) — малюємо весь, а не лише повідомлення.
      if (!prev || String(prev.id) !== String(d.conversation.id)) { openDialog(pid); return; }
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
    state.opening = null;
    if (location.hash.indexOf("#order-") === 0) history.replaceState(null, "", location.pathname);
    $("#drawer").innerHTML = html;
    $("#drawer").scrollTop = 0;
    showDrawer();
  }
  function head(title, extra) {
    return '<div class="drawer__head"><h2>' + esc(title) + "</h2>" + (extra || "") +
      '<button class="btn btn--ghost" data-close title="Закрити" aria-label="Закрити">' + icon("close", "ico--sm") + "</button></div>";
  }
  $("#drawer").addEventListener("click", function (e) {
    if (e.target.closest("[data-close]")) { closeDrawer(); return; }
    if (e.target.closest("[data-logout]")) { closeDrawer(); doLogout(); }
  });
  function onOff(v) { return v ? '<span class="tag tag--ok">так</span>' : '<span class="tag">ні</span>'; }

  // ── Огляд (етап 11): «Потрібна дія» рядками з лічильниками, KPI плитками 2×2 ──
  var SOURCE_ICON = { SITE: "🌐", TELEGRAM: "✈️", INSTAGRAM: "📸", FACEBOOK: "💙", THREADS: "🧵", TIKTOK: "🎵", MANUAL: "✍️" };
  // Редизайн, крок 3: період — 1 / 7 / 30 / 90 днів; картки з порівнянням тягнуть /dashboard/period.
  var ov = { period: 7, data: null, per: null };
  var OV_PERIOD = [[1, "Сьогодні"], [7, "7 днів"], [30, "30 днів"], [90, "90 днів"]];
  try { var savedPeriod = Number(localStorage.getItem("stanley_crm_period")); if ([1, 7, 30, 90].indexOf(savedPeriod) >= 0) ov.period = savedPeriod; } catch (e) { /* private mode */ }
  function loadOverview() {
    // Фінанси: прибуток за той самий період — лише власнику (для інших /finance заборонений).
    var t = kyivToday(), finQ = isOwner() ? api("/finance?from=" + dayAdd(t, -(ov.period - 1)) + "&to=" + t).catch(function () { return null; }) : Promise.resolve(null);
    return Promise.all([api("/dashboard"), api("/dashboard/period?days=" + ov.period), finQ])
      .then(function (r) { ov.data = r[0]; ov.per = r[1]; ov.fin = r[2] && r[2].report; renderOverview(r[0]); })
      .catch(function (e) { toast(e.message, true); });
  }
  function kpi(value, label, sub, attrs, cls) {
    var tag = attrs ? "button" : "div";
    return "<" + tag + ' class="stat' + (attrs ? " stat--link" : "") + (cls ? " " + cls : "") + '"' + (attrs ? ' type="button"' + attrs : "") + "><b>" + esc(value) + "</b><span>" + esc(label) + "</span>" +
      (sub ? '<div class="sub">' + esc(sub) + "</div>" : "") + "</" + tag + ">";
  }
  function attnRow(n, label, go, ic, tone, hot) {
    return cell({ icon: ic, tone: tone, title: label, cls: "cell--wrap", value: '<span class="cell__count' + (n ? " " + (hot || "is-hot") : "") + '">' + n + "</span>", attrs: ' data-go="' + esc(go) + '"' });
  }
  /** Плитка реклами: без підключеного акаунта — «Реклама не підключена» (жодних демо-цифр). */
  function adsTile(d, range) {
    var m = d.marketing;
    if (!isOwner()) {
      var o = d.outcomes30d;
      return kpi(o.buyoutRate == null ? "—" : o.buyoutRate + "%", "Викуп (30 дн.)", o.delivered + " отримано");
    }
    if (!m || !m.adsConnected) return kpi("Реклама не підключена", "Реклама / ROAS", "Підключити →", ' data-go="settings:integrations"', "stat--off");
    var a = m.adsToday;
    if (!a) return kpi("—", "Реклама сьогодні", "ROAS —", ' data-go="marketing:ads"');
    var roas = a.spend > 0 ? d.today.sum / a.spend : null;
    return kpi(money(a.spend, a.currency), "Реклама сьогодні", "ROAS " + (roas == null ? "—" : num(roas, 2)) + (range !== "today" ? " · за сьогодні" : ""), ' data-go="marketing:ads"');
  }
  /** Міні-графік для картки: лінія + заливка, без осей (значення — у підказці картки). */
  function spark(vals) {
    if (!vals || !vals.length) return "";
    var w = 120, h = 34, max = Math.max.apply(null, vals.concat([1]));
    var step = vals.length > 1 ? w / (vals.length - 1) : w;
    var pts = vals.map(function (v, i) { return (vals.length > 1 ? i * step : w / 2).toFixed(1) + "," + (h - 3 - (v / max) * (h - 8)).toFixed(1); });
    return '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path class="spark__area" d="M0,' + h + " L" + pts.join(" L") + " L" + w + "," + h + ' Z"/><polyline class="spark__line" points="' + pts.join(" ") + '"/></svg>';
  }
  /** Зміна до попереднього періоду. inverse — коли зростання погане (повернення). */
  function deltaChip(pct, prev, inverse) {
    if (pct == null) return '<span class="delta delta--flat">' + esc(prev ? "—" : "раніше 0") + "</span>";
    var good = pct === 0 ? null : (pct > 0) !== !!inverse;
    var cls = good == null ? "delta--flat" : good ? "delta--up" : "delta--down";
    var ic = pct > 0 ? "trend-up" : pct < 0 ? "trend-down" : "";
    return '<span class="delta ' + cls + '">' + (ic ? icon(ic, "ico--xs") : "") + (pct > 0 ? "+" : "") + pct + " %</span>";
  }
  /** Картка показника: назва, значення, зміна, міні-графік; натиск відкриває розділ. */
  function kcard(o) {
    return '<button type="button" class="kc' + (o.cls ? " " + o.cls : "") + '" data-go="' + esc(o.go) + '" title="' + esc(o.hint || "") + '">' +
      '<span class="kc__label">' + esc(o.label) + "</span>" +
      '<b class="kc__value num">' + esc(o.value) + "</b>" +
      '<span class="kc__foot">' + (o.foot != null ? o.foot : "") + "</span>" +
      (o.spark ? '<span class="kc__spark">' + o.spark + "</span>" : "") + "</button>";
  }
  /** «було …» лише коли попередній період не нульовий (інакше вже сказано «раніше 0»). */
  function wasNote(v, fmt) { return v ? '<span class="kc__prev">було ' + esc(fmt(v)) + "</span>" : ""; }
  function bucketLabel(k, days) { return days === 1 ? k + ":00" : k.slice(8, 10) + "." + k.slice(5, 7); }
  /** Графік продажів за період: площа виручки, точки з підказками, підписи осі X. */
  function salesChart(series, days) {
    if (!series.length) return '<p class="sub">Немає даних.</p>';
    var W = 640, H = 190, T = 12, B = 22, n = series.length;
    var max = Math.max.apply(null, series.map(function (x) { return x.revenue; }).concat([1]));
    var colW = W / n;
    var xy = series.map(function (x, i) { return [(i + .5) * colW, T + (H - T - B) * (1 - x.revenue / max)]; });
    var line = xy.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" ");
    var area = "M" + xy[0][0].toFixed(1) + "," + (H - B) + " L" + line.split(" ").join(" L") + " L" + xy[n - 1][0].toFixed(1) + "," + (H - B) + " Z";
    var every = Math.max(1, Math.ceil(n / 8));
    var cols = series.map(function (x, i) {
      var tip = bucketLabel(x.k, days) + ": " + uah(x.revenue) + " · " + x.orders + " замовл.";
      return '<g class="ch__col"><title>' + esc(tip) + "</title>" +
        '<rect x="' + (i * colW).toFixed(1) + '" y="0" width="' + colW.toFixed(1) + '" height="' + (H - B) + '"/>' +
        '<circle cx="' + xy[i][0].toFixed(1) + '" cy="' + xy[i][1].toFixed(1) + '" r="' + (x.revenue ? 3 : 0) + '"/>' +
        (i % every === 0 || i === n - 1 ? '<text x="' + xy[i][0].toFixed(1) + '" y="' + (H - 6) + '">' + esc(bucketLabel(x.k, days)) + "</text>" : "") + "</g>";
    }).join("");
    return '<div class="ch"><span class="ch__max num">' + esc(uah(max)) + "</span>" +
      '<svg class="ch__svg" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Виручка за період">' +
      '<line class="ch__base" x1="0" x2="' + W + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>' +
      '<line class="ch__grid" x1="0" x2="' + W + '" y1="' + T + '" y2="' + T + '"/>' +
      '<path class="ch__area" d="' + area + '"/><polyline class="ch__line" points="' + line + '"/>' + cols + "</svg></div>";
  }
  /** Картка «Прибуток» на «Огляді»: справжній чистий прибуток із «Фінансів» або що саме бракує. */
  function profitCard(f) {
    if (!isOwner()) return kcard({ label: "Прибуток", value: "—", go: "overview", cls: "kc--off", foot: '<span class="kc__prev">Видно лише власнику</span>', hint: "Фінанси бачить лише власник." });
    if (!f) return kcard({ label: "Прибуток", value: "—", go: "finance", cls: "kc--off", foot: '<span class="kc__prev">Відкрийте «Фінанси»</span>', hint: "Не вдалося порахувати фінанси." });
    if (f.netProfit == null) {
      var why = f.cogs.missing.length ? "Немає собівартості: " + f.cogs.missing.length + " тов." : f.expenses.ads.other.length ? "Реклама в іншій валюті" : "Не вистачає даних";
      return kcard({ label: "Прибуток", value: "—", go: "finance", cls: "kc--off", foot: '<span class="kc__prev">' + esc(why) + "</span>",
        hint: "Чистий прибуток за отриманими замовленнями. Не рахується, поки бракує собівартості — натисніть, щоб заповнити." });
    }
    return kcard({ label: "Прибуток", value: uah(f.netProfit), go: "finance", cls: f.netProfit < 0 ? "kc--warn" : "",
      foot: '<span class="kc__prev">' + esc(f.margin == null ? "чистий" : "рентабельність " + num(f.margin, 1) + " %") + "</span>",
      hint: "Чистий прибуток: виручка отриманих замовлень − собівартість − витрати (разом із Meta Ads). Деталі — у «Фінансах»." });
  }
  function greeting() {
    var h = Number(new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Kyiv" }));
    return h < 5 ? "Доброї ночі" : h < 12 ? "Доброго ранку" : h < 18 ? "Добрий день" : "Добрий вечір";
  }
  /** 28.12.2026: бот мовчить довше 3 хв (domain/bot-health.ts). Сповіщення йдуть у той самий Telegram, тож кажемо тут. */
  function botDownBanner(b) {
    if (!b) return "";
    var h = Math.floor(b.minutes / 60), m = b.minutes % 60;
    return '<div class="banner banner--bad banner--bot" role="status"><div><b>' + esc(t("ov.bot.title", { time: h ? t("ov.bot.hours", { h: h, m: m }) : t("ov.bot.min", { m: m }) })) + "</b>" +
      "<p>" + esc(t("ov.bot.body")) + '</p><p class="sub">' + esc(b.reason) + "</p></div>" +
      (isOwner() ? '<button type="button" class="btn btn--sm" data-go="settings:integrations">' + esc(t("ov.bot.open")) + "</button>" : '<span class="sub">' + esc(t("ov.bot.tellOwner")) + "</span>") + "</div>";
  }
  function renderOverview(d) {
    var a = d.attention, P = ov.per, days = ov.period;
    var cur = P.cur, prev = P.prev, dl = P.delta;
    var rev = P.series.map(function (x) { return x.revenue; });
    var cnt = P.series.map(function (x) { return x.orders; });
    var avgs = P.series.map(function (x) { return x.orders ? x.revenue / x.orders : 0; });
    var attnTotal = a.newOrders + a.confirmedNoTtn + a.atBranch + a.unreadDialogs + (a.receipts || 0) + (a.callbacks || 0);
    var whoName = state.user && state.user.kind !== "owner" ? ", " + state.user.name : "";
    var today = new Date().toLocaleDateString(loc(), { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Kyiv" });
    var prevNote = days === 1 ? "з учора" : "з попер. " + days + " дн.";

    var srcTotal = d.bySource30d.reduce(function (s, x) { return s + x.orders; }, 0) || 1;
    var sources = d.bySource30d.map(function (x) {
      return '<div class="hbar"><span>' + (SOURCE_ICON[x.source] || "") + " " + esc(SOURCE[x.source] || x.source) + "</span>" +
        '<i><u style="width:' + Math.round((x.orders / srcTotal) * 100) + '%"></u></i><b>' + x.orders + '</b><span class="sub num">' + uah(x.sum) + "</span></div>";
    }).join("") || '<p class="sub">Замовлень за 30 днів ще немає.</p>';
    var top = d.topProducts30d.map(function (x, i) {
      return cell({ title: (i + 1) + ". " + x.name, sub: x.qty + " шт", value: uah(x.sum), chev: false, tag: "div", cls: "cell--static" });
    }).join("");
    var recent = d.recentOrders.map(function (o) {
      return cell({ title: o.number + " · " + (o.lastName + " " + o.firstName).trim(), html: false, sub: dt(o.createdAt), value: badge(o.status) + " <b>" + uah(o.total) + "</b>", attrs: ' data-order="' + esc(o.id) + '"' });
    }).join("");
    var dialogs = d.recentDialogs.map(function (c) {
      return cell({ title: who(c), sub: dt(c.lastMessageAt), value: '<span class="cell__count is-hot">' + c.unreadCount + "</span>", attrs: ' data-dialog="' + esc(c.id) + '"' });
    }).join("");
    var low = P.lowStock.map(function (p) {
      var tone = p.free <= 0 ? "tag--bad" : "tag--warn";
      // Колір — першим: довга назва моделі обрізається, і не було видно, який саме колір закінчився.
      var nm = String(p.name || "").split(" · ");
      return cell({ icon: "stock", tone: p.free <= 0 ? "red" : "orange", title: nm[1] ? nm.slice(1).join(" · ") + " · " + nm[0].replace(/^Stanley /, "") : p.name,
        sub: "склад " + p.stock + " · резерв " + p.reserved + (p.threshold != null ? " · поріг " + p.threshold : ""),
        value: '<span class="tag ' + tone + '">' + (p.free <= 0 ? "немає" : "вільно " + p.free) + "</span>", attrs: ' data-go="products:stock"' });
    }).join("");

    $("#ovBody").innerHTML =
      '<div class="dh">' +
        '<div class="dh__hi"><p class="dh__date">' + esc(today) + '</p><p class="dh__greet">' + esc(greeting() + whoName) + "</p></div>" +
        '<form class="dh__search" id="ovSearch" role="search"><svg class="ico"><use href="#i-search"/></svg><input type="search" name="q" placeholder="Знайти замовлення: №, телефон, прізвище, ТТН" aria-label="Знайти замовлення"></form>' +
        '<button type="button" class="dh__bell" data-scroll="ovAttn" title="Потрібна дія" aria-label="Потрібна дія"><svg class="ico"><use href="#i-bell"/></svg>' + (attnTotal ? '<i class="count">' + attnTotal + "</i>" : "") + "</button>" +
      "</div>" +
      botDownBanner(d.botDown) +
      '<div class="toolbar dh__period"><div class="seg" role="group" aria-label="Період" id="ovPeriod">' + OV_PERIOD.map(function (p) {
        var on = days === p[0];
        return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-period="' + p[0] + '">' + esc(p[1]) + "</button>";
      }).join("") + '</div><span class="sub">Порівняння ' + esc(prevNote) + "</span></div>" +
      '<div class="kgrid">' +
        kcard({ label: "Виручка", value: uah(cur.revenue), go: "orders:", foot: deltaChip(dl.revenue, prev.revenue) + wasNote(prev.revenue, uah), spark: spark(rev),
          hint: "Сума замовлень за період без скасованих, відмов і повернень. Це не гроші на рахунку: оплату видно в замовленні." }) +
        kcard({ label: "Замовлення", value: num(cur.orders), go: "orders:", foot: deltaChip(dl.orders, prev.orders) + wasNote(prev.orders, num), spark: spark(cnt),
          hint: "Кількість замовлень за період без скасованих, відмов і повернень." }) +
        kcard({ label: "Середній чек", value: uah(cur.avgCheck), go: "orders:", foot: deltaChip(dl.avgCheck, prev.avgCheck) + wasNote(prev.avgCheck, uah), spark: spark(avgs),
          hint: "Виручка ÷ кількість замовлень за період." }) +
        kcard({ label: "Нові клієнти", value: num(cur.newCustomers), go: "customers", foot: deltaChip(dl.newCustomers, prev.newCustomers) + wasNote(prev.newCustomers, num),
          hint: "Клієнти, чий перший контакт з магазином припав на період." }) +
        kcard({ label: "Повернення й відмови", value: num(cur.returns), go: "orders:RETURNED", cls: cur.returns ? "kc--warn" : "",
          foot: deltaChip(dl.returns, prev.returns, true) + '<span class="kc__prev">' + esc(uah(cur.returnsSum)) + "</span>",
          hint: "Замовлення, закриті за період як «Відмова» або «Повернення»." }) +
        profitCard(ov.fin) +
      "</div>" +
      '<div class="dgrid">' +
        '<section class="box dgrid__wide"><div class="box__h"><h3>Продажі</h3><span class="sub">' + esc(days === 1 ? "сьогодні по годинах" : "за " + days + " дн. по днях") + "</span></div>" +
          salesChart(P.series, days) + "</section>" +
        '<div id="ovAttn">' + group("Потрібна дія",
          attnRow(a.newOrders, "Нові замовлення", "orders:NEW", "orders", "blue") +
          attnRow(a.confirmedNoTtn, "Без ТТН", "orders:CONFIRMED", "truck", "indigo") +
          attnRow(a.atBranch, "Чекають у відділенні", "orders:SHIPPED", "store", "orange", "is-warn") +
          attnRow(a.unreadDialogs, "Непрочитані діалоги", "dialogs", "dialogs", "", "is-hot") +
          attnRow(a.receipts || 0, "Чек отримано — перевірити", "orders::receipt", "receipt", "teal", "is-warn") +
          attnRow(a.callbacks || 0, "Передзвонити", "orders:NEW:callback", "phone", "", "is-warn")) + "</div>" +
      "</div>" +
      '<div class="grid-3">' +
        group("Залишки", low || cell({ icon: "check", tone: "ok", title: "Усе в нормі", sub: "Немає товарів на межі", chev: false, tag: "div", cls: "cell--static" })) +
        group("Останні замовлення", recent || '<div class="cell cell--static"><span class="sub">Поки порожньо.</span></div>') +
        group("Топ товарів (30 дн.)", top || '<div class="cell cell--static"><span class="sub">Ще немає продажів.</span></div>') +
      "</div>" +
      '<div class="grid-2">' +
        '<section class="box"><h3>Звідки замовлення (30 дн.)</h3>' + sources +
          '<button class="btn btn--sm" data-go="marketing:sources" style="margin-top:8px">Джерела й кампанії →</button></section>' +
        group("Непрочитані діалоги", dialogs || '<div class="cell cell--static"><span class="sub">Усі повідомлення прочитані 👌</span></div>') +
      "</div>" +
      '<div class="grid-2">' +
        '<div class="stats">' + adsTile(d, days === 1 ? "today" : days === 7 ? "week" : "month") +
          kpi(d.outcomes30d.buyoutRate == null ? "—" : d.outcomes30d.buyoutRate + "%", "Викуп (30 дн.)", d.outcomes30d.delivered + " отримано") + "</div>" +
        group("Товари", cell({ icon: "products", title: "У продажу", value: '<span class="cell__count">' + d.products.active + "</span>", attrs: ' data-go="products"' }) +
          cell({ icon: "stock", tone: "orange", title: "Немає в наявності", value: '<span class="cell__count">' + d.products.outOfStock + "</span>", attrs: ' data-go="products"' }) +
          cell({ icon: "close", tone: "grey", title: "Приховані", value: '<span class="cell__count">' + d.products.hidden + "</span>", attrs: ' data-go="products"' })) +
      "</div>" +
      marketingRow(d.marketing) +
      siteRow(d.site);
  }
  function siteRow(x) {
    if (!x || !x.funnel) return "";
    return '<h2 class="h">' + esc(t("site.h")) + '</h2><section class="box"><p>' + esc(t("ig.site.online")) + " <b>" + esc(x.online || 0) + "</b> · " +
      esc(t("ig.site.ordersToday")) + " <b>" + esc(x.ordersToday) + "</b>" + (x.lastOrderAt ? " · " + esc(t("ig.site.lastOrder")) + " " + esc(dt(x.lastOrderAt)) : "") + "</p>" +
      funnelHtml(x.funnel) + '<p class="sub">' + esc(t("site.funnelHint")) + "</p></section>";
  }
  function marketingRow(m) {
    if (!m) return "";
    var c = m.content || { scheduled: 0, awaiting: 0, publishedToday: 0, failed: 0 };
    return group("Маркетинг",
      attnRow(c.awaiting, "Чекають підтвердження публікації", "marketing:autopilot", "sparkles", "pink") +
      attnRow(c.scheduled, "Заплановано публікацій", "marketing:autopilot", "marketing", "teal", "is-none") +
      attnRow(c.failed, "Публікацій з помилкою", "marketing:autopilot", "close", "red"));
  }
  /** Перехід «розділ:параметр[:прапорець]» з Огляду й інших екранів. */
  function goTo(spec) {
    var parts = spec.split(":");
    if (parts[0] === "orders") {
      state.status = parts[1] || "";
      state.callback = parts[2] === "callback";
      state.receipt = parts[2] === "receipt";
      state.source = "";
      state.page = 1;
    }
    go(parts[0], parts[1]);
  }
  $("#tab-overview").addEventListener("submit", function (e) {
    if (e.target.id !== "ovSearch") return;
    e.preventDefault();
    var q = e.target.q.value.trim();
    $("#search").value = q;
    state.q = q; state.status = ""; state.source = ""; state.callback = false; state.receipt = false; state.page = 1;
    showTab("orders");
  });
  $("#tab-overview").addEventListener("click", function (e) {
    var p = e.target.closest("[data-period]");
    if (p) {
      ov.period = Number(p.dataset.period);
      try { localStorage.setItem("stanley_crm_period", String(ov.period)); } catch (er) { /* private mode */ }
      api("/dashboard/period?days=" + ov.period).then(function (r) { ov.per = r; if (ov.data) renderOverview(ov.data); }).catch(function (er) { toast(er.message, true); });
      return;
    }
    var sc = e.target.closest("[data-scroll]");
    if (sc) { var el = $("#" + sc.dataset.scroll); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    var g = e.target.closest("[data-go]");
    if (g) { goTo(g.dataset.go); return; }
    var o = e.target.closest("[data-order]");
    if (o) { openOrder(o.dataset.order); return; }
    var dl = e.target.closest("[data-dialog]");
    if (dl) { showTab("dialogs"); openDialog(dl.dataset.dialog); }
  });

  // ── CSV ────────────────────────────────────────────────────
  function exportCsv() {
    var qs = new URLSearchParams({ page: "1", pageSize: "200" });
    if (state.status) qs.set("status", state.status);
    if (state.q) qs.set("q", state.q);
    if (state.source) qs.set("source", state.source);
    if (state.callback) qs.set("callback", "1");
    if (state.receipt) qs.set("receipt", "1");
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
        // Аудит 19.12.2026: значення з сайту (ім'я, кампанія) на = + - @ Tab CR Excel відкрив би як формулу — додаємо «'».
        return r.map(function (v) { v = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[";\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(";");
      }).join("\r\n");
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.download = "zamovlennya-" + new Date().toISOString().slice(0, 10) + ".csv";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      toast("Завантажено " + d.items.length + " замовл." + (d.total > d.items.length ? " (перші 200 з " + d.total + ")" : ""));
    }).catch(function (e) { toast(e.message, true); });
  }

  // ── Клієнт ─────────────────────────────────────────────────
  $("#customersList").addEventListener("click", function (e) {
    var tr = e.target.closest("[data-customer]");
    if (tr) openCustomer(tr.dataset.customer);
  });
  /** Редизайн, крок 5: хронологія клієнта — перший контакт, замовлення (зі статусом), діалоги; новіші зверху. */
  function clientTimeline(c) {
    var ev = [];
    (c.orders || []).forEach(function (o) {
      var bad = ["CANCELLED", "REFUSED", "RETURNED"].indexOf(o.status) >= 0;
      ev.push({ at: o.createdAt, kind: bad ? "bad" : o.status === "DELIVERED" ? "ok" : "order", html: "Замовлення <b>" + esc(o.number) + "</b> · " + uah(o.total) + " " + badge(o.status), attrs: ' data-order="' + esc(o.id) + '"' });
    });
    (c.conversations || []).forEach(function (x) {
      var ch = CHANNEL[x.channel] || ["💬", x.channel];
      ev.push({ at: x.lastMessageAt, kind: "msg", html: "Діалог · " + esc(x.title || ch[1]), attrs: ' data-dialog="' + esc(x.id) + '"' });
    });
    var first = c.firstContactAt || c.firstSeenAt;
    if (first) ev.push({ at: first, kind: "start", html: "Перший контакт" + (c.source ? " · " + esc(c.source) : ""), attrs: "" });
    ev = ev.filter(function (x) { return x.at; }).sort(function (a, b) { return new Date(b.at) - new Date(a.at); }).slice(0, 15);
    if (ev.length < 2) return "";
    return '<section class="group"><h2 class="group__h">Хронологія</h2><ol class="tl">' + ev.map(function (x) {
      var tag = x.attrs ? "button" : "div";
      return '<li class="tl__i tl__i--' + x.kind + '"><' + tag + (x.attrs ? ' type="button" class="tl__b"' + x.attrs : ' class="tl__b"') + '><span class="tl__t">' + x.html + '</span><span class="sub">' + esc(dt(x.at)) + "</span></" + tag + "></li>";
    }).join("") + "</ol></section>";
  }
  function openCustomer(id) {
    api("/customers/" + id).then(function (d) {
      var c = d.customer;
      var name = c.fullName || c.igName || c.phone || "Клієнт";
      var orders = c.orders.map(function (o) {
        return cell({ title: o.number + " · " + uah(o.total), sub: (SOURCE[o.source] || o.source) + " · " + dt(o.createdAt), value: badge(o.status), attrs: ' data-order="' + esc(o.id) + '"' });
      }).join("");
      var convs = c.conversations.map(function (x) {
        var ch = CHANNEL[x.channel] || ["💬", x.channel];
        return cell({ icon: SRC_ICO[x.channel] || "dialogs", tone: "blue", title: x.title || ch[1], sub: dt(x.lastMessageAt), attrs: ' data-dialog="' + esc(x.id) + '"' });
      }).join("");
      var phoneCell = function (p, label) {
        return '<a class="cell cell--icon" href="tel:' + esc(p) + '"><span class="cell__icon cell__icon--ok">' + icon("phone") + '</span><span class="cell__body"><span class="cell__sub">' + esc(label) + '</span><span class="cell__title">' + esc(p) + "</span></span>" + CHEV + "</a>";
      };
      var segs = (c.segments || []).map(function (sg) { return '<span class="tag">' + esc((SEG_ICON[sg] || "") + " " + sg) + "</span>"; }).join(" ");
      openPanel(head(name) +
        '<div class="sheet__hero"><span class="ava ava--lg" aria-hidden="true">' + esc(initials(name)) + "</span>" +
          '<div class="sub">' + esc(c.cityName || "") + (c.npBranch ? " · " + esc(c.npBranch) : "") + "</div></div>" +
        group("Контакти",
          (c.phone ? phoneCell(c.phone, "Телефон") : kvRow("Телефон", "—")) +
          (c.phones || []).map(function (p) { return phoneCell(p, "Інший телефон"); }).join("") +
          (c.email ? kvRow("Email", esc(c.email)) : "") +
          (c.igLogin ? '<a class="cell cell--icon" href="https://instagram.com/' + esc(c.igLogin) + '" target="_blank" rel="noopener"><span class="cell__icon cell__icon--pink">' + icon("instagram") + '</span><span class="cell__body"><span class="cell__sub">Instagram</span><span class="cell__title">@' + esc(c.igLogin) + "</span></span>" + CHEV + "</a>"
            : c.igName || c.loginHint ? kvRow("Instagram", esc(c.igName || "") + (c.loginHint ? ' <span class="sub">(' + esc(c.loginHint) + ")</span>" : "")) : "")) +
        group("Покупки",
          kvRow("Замовлень", esc(c.totalOrders) + (c.archiveOrders ? " + " + esc(c.archiveOrders) + " з архіву" : "")) +
          kvRow("Отримано на", uah(c.totalSpent)) +
          kvRow("Перший контакт", esc(dt(c.firstContactAt || c.firstSeenAt))) +
          (c.lastContactAt ? kvRow("Останній контакт", esc(dt(c.lastContactAt))) : "") +
          (c.source ? kvRow("Джерело", esc(c.source)) : "") +
          kvRow("Сегменти", (segs || "—") + (c.lossReason ? ' <span class="tag tag--warn">не купив: ' + esc(c.lossReason) + "</span>" : "")) +
          (c.favColors && c.favColors.length ? kvRow("Кольори", esc(c.favColors.join(", "))) : "")) +
        '<form id="clForm" data-id="' + esc(c.id) + '" data-write>' +
          group("Теги",
            '<label class="cell cell--input"><span class="cell__label">Теги</span><input name="tags" value="' + esc((c.tags || []).join(", ")) + '" placeholder="подарунок, опт, рожевий"></label>' +
            '<label class="cell cell--static switch"><input type="checkbox" name="optOut"' + (c.optOut ? " checked" : "") + '><span class="cell__body"><span class="cell__title">Не писати клієнту</span><span class="cell__sub cell__sub--wrap">Без нагадувань і без аудиторії Meta</span></span></label>',
            "Теги — через кому.") +
          '<div class="row-inline"><button class="btn btn--primary btn--block" type="submit">Зберегти</button></div></form>' +
        clientTimeline(c) +
        group("Замовлення", orders || '<div class="cell cell--static"><span class="sub">Замовлень немає.</span></div>') +
        (convs ? group("Діалоги", convs) : ""));
    }).catch(function (e) { toast(e.message, true); });
  }
  $("#drawer").addEventListener("click", function (e) {
    if (state.current) return; // картка замовлення має свій обробник
    var o = e.target.closest("[data-order]");
    if (o) { openOrder(o.dataset.order); return; }
    var d = e.target.closest("[data-dialog]");
    if (d) { closeDrawer(); showTab("dialogs"); openDialog(d.dataset.dialog); }
  });

  // ── Товари (етап 11): рядки з мініатюрами, картка-аркуш з крокомірами й перемикачами ──
  var prod = { filter: "all", q: "", list: [], imageBase: "" };
  var PROD_FILTER = { all: "Усі", active: "У продажу", out: "Немає", hidden: "Приховані" };
  function loadProducts() {
    renderProdSub();
    if (wh.view === "stock") return loadStock();
    if (wh.view === "inventory") return loadInventory();
    if (wh.view === "waitlist") return loadWaitlist();
    $("#productPills").innerHTML = Object.keys(PROD_FILTER).map(function (k) {
      var on = prod.filter === k;
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-filter="' + k + '">' + esc(PROD_FILTER[k]) + "</button>";
    }).join("");
    var qs = new URLSearchParams({ filter: prod.filter });
    if (prod.q) qs.set("q", prod.q);
    return api("/products?" + qs).then(function (d) {
      prod.list = d.items;
      prod.imageBase = d.imageBase || "";
      $("#productsNote").textContent = d.catalogSource === "db"
        ? "Ціни й наявність звідси використовують ШІ-асистент і ручні замовлення. Зміни діють одразу."
        : "Товари ще не завантажені в базу — натисніть «⟳ Нові з сайту».";
      renderProducts();
    }).catch(function (e) { toast(e.message, true); });
  }
  function img(p, cls) {
    if (!p.imageUrl) return '<span class="thumb thumb--empty' + (cls ? " " + cls : "") + '">' + icon("products") + "</span>";
    var src = /^https?:/.test(p.imageUrl) ? p.imageUrl : prod.imageBase + p.imageUrl.replace(/^\//, "");
    return '<img class="thumb' + (cls ? " " + cls : "") + '" loading="lazy" alt="" src="' + esc(src) + '">';
  }
  function stockLabel(p) {
    if (!p.inStock) return '<span class="tag tag--warn">немає</span>';
    if (p.stockQty == null) return '<span class="tag tag--ok">є</span>';
    return '<span class="tag ' + (p.stockQty > 0 ? "tag--ok" : "tag--warn") + '">' + num(p.stockQty) + " шт</span>";
  }
  /** Стан складу для картки: вільно / резерв; «мало» — спокійний жовтий, а не аварійний червоний. */
  function stockPill(p) {
    if (!p.inStock) return '<span class="pill-st pill-st--off">Немає в наявності</span>';
    if (p.stockQty == null) return '<span class="pill-st pill-st--ok">Є · без обліку</span>';
    var free = p.stockQty - (p.reservedQty || 0);
    var low = free <= 0 ? "off" : p.lowStockThreshold != null && free <= p.lowStockThreshold ? "low" : "ok";
    return '<span class="pill-st pill-st--' + low + '">' + (free <= 0 ? "Немає вільних" : "Вільно " + num(free)) + "</span>" +
      '<span class="sub num">склад ' + num(p.stockQty) + (p.reservedQty ? " · резерв " + num(p.reservedQty) : "") + "</span>";
  }
  function productCard(p) {
    var meta = [p.volume, p.color].filter(function (v) { return v && v !== "—" && v !== "-"; }).join(" · ");
    return '<button type="button" class="pcard' + (p.isActive ? "" : " is-off") + '" data-product="' + esc(p.id) + '">' +
      '<span class="pcard__img">' + img(p, "pcard__thumb") + (p.isActive ? "" : '<span class="tag pcard__flag">приховано</span>') + "</span>" +
      '<span class="pcard__body"><span class="pcard__name">' + esc(p.name) + "</span>" +
      '<span class="sub">' + esc((meta ? meta + " · " : "") + p.sku) + "</span>" +
      '<span class="pcard__price"><b class="num">' + uah(p.price) + "</b>" + (p.oldPrice ? ' <s class="sub num">' + uah(p.oldPrice) + "</s>" : "") + "</span>" +
      '<span class="pcard__stock">' + stockPill(p) + "</span></span></button>";
  }
  function renderProducts() {
    if (!prod.list.length) {
      $("#productsList").innerHTML = '<div class="empty"><div class="empty__icon">' + icon("products", "ico--xl") + "</div><p>Товарів не знайдено.</p></div>";
      return;
    }
    // Редизайн, крок 6: на комп'ютері — сітка карток із фото; на телефоні — список, як був.
    var grid = isDesk();
    $("#productsList").classList.toggle("pgrid", grid);
    if (grid) { $("#productsList").innerHTML = prod.list.map(productCard).join(""); return; }
    $("#productsList").innerHTML = prod.list.map(function (p) {
      return '<button type="button" class="cell cell--thumb' + (p.isActive ? "" : " is-off") + '" data-product="' + esc(p.id) + '">' + img(p) +
        '<span class="cell__body"><span class="cell__title">' + esc(p.name) + "</span>" +
        '<span class="cell__sub"><b>' + uah(p.price) + "</b>" + (p.oldPrice ? ' <s class="sub">' + uah(p.oldPrice) + "</s>" : "") + " · " + esc(p.sku) + "</span></span>" +
        '<span class="cell__value">' + stockLabel(p) + (p.isActive ? "" : ' <span class="tag">приховано</span>') + "</span>" + CHEV + "</button>";
    }).join("");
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
  $("#productsList").addEventListener("click", function (e) {
    var tr = e.target.closest("[data-product]");
    if (!tr) return;
    var p = prod.list.find(function (x) { return String(x.id) === tr.dataset.product; });
    if (p) openProduct(p);
  });
  $("#newProduct").addEventListener("click", function () { openProduct(null); });
  $("#importSite").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    b.disabled = true;
    api("/products/import-site", { method: "POST" }).then(function (d) {
      toast(d.added ? "Додано нових товарів: " + d.added : "Нових товарів на сайті немає");
      loadProducts();
    }).catch(function (ex) { toast(ex.message, true); }).then(function () { b.disabled = false; });
  });
  // Крокомір «− 3 +»: працює в будь-якому аркуші.
  document.addEventListener("click", function (e) {
    var b = e.target.closest(".stepper [data-step]");
    if (!b) return;
    var inp = b.parentNode.querySelector("input");
    if (!inp || inp.disabled) return;
    var min = inp.min === "" ? -Infinity : Number(inp.min);
    var v = inp.value === "" ? 0 : Number(inp.value) || 0;
    inp.value = String(Math.max(min, v + Number(b.dataset.step)));
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  });
  function swCell(name, title, sub, on, extra) {
    return '<label class="cell cell--static switch"><input type="checkbox" name="' + name + '"' + (on ? " checked" : "") + (extra || "") + '><span class="cell__body"><span class="cell__title">' + esc(title) + "</span>" +
      (sub ? '<span class="cell__sub cell__sub--wrap">' + esc(sub) + "</span>" : "") + "</span></label>";
  }
  function inCell(name, label, value, type, extra) {
    return '<label class="cell cell--input"><span class="cell__label">' + esc(label) + '</span><input name="' + name + '" type="' + (type || "text") + '" value="' + esc(value == null ? "" : value) + '"' + (extra || "") + "></label>";
  }
  function openProduct(p) {
    var isNew = !p;
    p = p || { sku: "", name: "", model: "", volume: "", color: "", category: "Термокухлі", price: "", oldPrice: "", inStock: true, stockQty: "", isActive: true, imageUrl: "", desc: "" };
    openPanel(head(isNew ? "Новий товар" : p.name) +
      '<form id="productForm" data-id="' + esc(p.id || "") + '" data-stock="' + esc(p.stockQty == null ? "" : p.stockQty) + '" data-instock="' + (p.inStock ? "1" : "0") + '">' +
        (isNew ? "" : '<div class="sheet__hero">' + img(p, "thumb--lg") + '<div><div class="cell__title">' + uah(p.price) + '</div><div class="sub mono">' + esc(p.sku) + "</div></div></div>") +
        group("Склад",
          '<div class="cell cell--static"><span class="cell__body"><span class="cell__title">Залишок, шт</span><span class="cell__sub">Порожньо — облік не ведеться</span></span>' +
            stepper("stockQty", p.stockQty, ' min="0" placeholder="—" aria-label="Залишок, шт"') + "</div>" +
          '<label class="cell cell--input" id="pfReason" hidden><span class="cell__label">Причина</span><input name="stockReason" maxlength="300" placeholder="Напр.: прихід, перерахунок, брак"></label>' +
          swCell("inStock", "В наявності", "", p.inStock),
          "Кожна зміна залишку пишеться в журнал складу з причиною.") +
        group("Показ",
          swCell("isActive", "Показувати", "ШІ пропонує, можна додати в замовлення", p.isActive) +
          swCell("oldPriceVerified", "Стара ціна перевірена", "Без цього закреслена ціна ніде не показується (сайт, бот, картки автопілота)", p.oldPriceVerified)) +
        group("Ціна",
          inCell("price", "Ціна, ₴", p.price, "number", ' min="1" required inputmode="numeric"') +
          inCell("oldPrice", "Стара, ₴", p.oldPrice, "number", ' min="1" inputmode="numeric" placeholder="—"')) +
        group("Опис",
          inCell("sku", "Артикул", p.sku, "text", isNew ? " required" : " disabled") +
          inCell("name", "Назва", p.name, "text", " required") +
          inCell("category", "Категорія", p.category) +
          inCell("model", "Модель", p.model) + inCell("volume", "Об'єм", p.volume) + inCell("color", "Колір", p.color) +
          inCell("imageUrl", "Фото", p.imageUrl, "text", ' placeholder="img/q40-ash-front.webp"') +
          '<label class="cell cell--stack cell--static"><span class="cell__sub">Опис для ШІ-асистента</span><textarea class="inp" name="desc" rows="4">' + esc(p.desc || "") + "</textarea></label>",
          isOwner() ? "" : "Менеджер змінює лише залишок і «В наявності». Ціни, назви й видимість — власник.") +
        '<div class="sheet__foot" data-write><button class="btn btn--primary btn--lg" type="submit">' + (isNew ? "Додати товар" : "Зберегти") + "</button></div>" +
      "</form>");
    if (!isOwner()) $("#productForm").querySelectorAll("input,textarea,.stepper button").forEach(function (el) {
      if (el.name !== "stockQty" && el.name !== "inStock" && el.name !== "stockReason" && !el.closest(".stepper")) el.disabled = true;
    });
    if (!canWrite()) $("#productForm").querySelectorAll("input,textarea,button").forEach(function (el) { el.disabled = true; });
  }
  $("#drawer").addEventListener("input", function (e) {
    var f = e.target.form;
    if (!f || f.id !== "productForm" || e.target.name !== "stockQty" || !f.dataset.id) return;
    var r = $("#pfReason");
    if (r) r.hidden = e.target.value === f.dataset.stock;
  });
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "clForm") return;
    e.preventDefault();
    var f = new FormData(e.target);
    api("/clients/" + e.target.dataset.id, { method: "PATCH", body: {
      tags: String(f.get("tags") || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean),
      optOut: f.get("optOut") === "on",
    } }).then(function () { toast("Клієнта збережено"); cl.analytics = null; loadCustomers(); openCustomer(e.target.dataset.id); }).catch(function (ex) { toast(ex.message, true); });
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
    var why = String(f.get("stockReason") || "").trim();
    var reason = why.length >= 3 ? why : "Зміна в картці товару";
    if (id) {
      // Аудит 22.12.2026: залишок і «В наявності» надсилаємо, лише якщо їх змінили в цій картці. Раніше картка,
      // відкрита давно, при «Зберегти» повертала старий залишок поверх нового (після ТТН, приходу, інвентаризації).
      var ds = e.target.dataset;
      var stockChanged = String(f.get("stockQty") || "").trim() !== (ds.stock || "");
      var inStockChanged = body.inStock !== (ds.instock === "1");
      var patch = isOwner() ? body : {};
      if (stockChanged) { patch.stockQty = body.stockQty; patch.stockQtyWas = ds.stock === "" ? null : Number(ds.stock); patch.stockReason = reason; }
      else { delete patch.stockQty; }
      if (inStockChanged) patch.inStock = body.inStock; else delete patch.inStock;
      body = patch;
      if (!Object.keys(body).length) { toast("Змін немає"); closeDrawer(); return; }
    }
    api(id ? "/products/" + id : "/products", { method: id ? "PATCH" : "POST", body: body }).then(function () {
      toast(id ? "Товар збережено" : "Товар додано");
      closeDrawer();
      loadProducts();
    }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Нове замовлення (вручну / з діалогу) ───────────────────
  // Етап 10 (domain/shop-rules.ts): доставку й комісію наложки платить отримувач «Новій пошті» — у суму замовлення
  // вони НЕ входять. Форма рахує так само, як сервер (раніше показувала +80/+20, а сервер записував без них).
  var no = null; // стан форми нового замовлення
  $("#newOrder").addEventListener("click", function () { openNewOrder({}); });
  // ── Етап 7: покрокове створення замовлення ─────────────────────────────
  // Клієнт → Товари → Оплата → Доставка → Підтвердження. Усі поля в одній формі (кроки лише ховаються),
  // тож «Назад» нічого не губить, а старі обробники (міста НП, підсумки, товари) працюють як були.
  var WZ = ["Клієнт", "Товари", "Оплата", "Доставка", "Підтвердження"];
  var team = null;
  function loadTeam() {
    if (team) return Promise.resolve(team);
    return api("/team").then(function (d) { team = d; return d; }).catch(function () { return { items: [], meId: null }; });
  }
  function assigneeOptions(selected, withEmptyLabel) {
    var items = (team && team.items) || [];
    return '<option value="">' + esc(withEmptyLabel || "— без менеджера —") + "</option>" + items.map(function (u) {
      return '<option value="' + esc(u.id) + '"' + (String(selected || "") === String(u.id) ? " selected" : "") + ">" + esc(u.name) + "</option>";
    }).join("");
  }
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  function openNewOrder(opts) {
    var conv = opts.conversation || null;
    var name = conv && conv.title ? conv.title.trim().split(/\s+/) : [];
    no = { lines: [], products: [], cityRef: null, conversationId: conv ? String(conv.id) : null, step: 0, requestId: newRequestId() };
    api("/products?filter=active").then(function (d) {
      no.products = d.items;
      $("#noProducts").innerHTML = d.items.map(function (p) {
        return '<option value="' + esc(p.name + " — " + p.price + " ₴ [" + p.sku + "]") + '">';
      }).join("");
      renderNoLines();
    }).catch(function (e) { toast(e.message, true); });
    loadTeam().then(function (t) {
      var sel = $("#noAssignee");
      if (sel) sel.innerHTML = assigneeOptions(t.meId);
    });
    openPanel(head(conv ? "Замовлення з діалогу" : "Нове замовлення") +
      (conv ? '<p class="sub">' + chan(conv.channel) + " " + esc(who(conv)) + " — замовлення прив'яжеться до діалогу.</p>" : "") +
      '<ol class="wz" id="noSteps">' + WZ.map(function (t, i) {
        return '<li><button type="button" class="wz__s" data-wz="' + i + '"><span class="wz__n">' + (i + 1) + "</span><span>" + esc(t) + "</span></button></li>";
      }).join("") + "</ol>" +
      '<form id="noForm" autocomplete="off" novalidate>' +
      // 1. Клієнт
      '<section class="wz__p" data-step="0"><div class="box grid2"><h3 class="full">Клієнт</h3>' +
        '<label class="field full">Знайти клієнта<input class="inp" id="noClientQ" type="search" placeholder="Телефон, ім\'я або Instagram"></label>' +
        '<div class="full wz__hits" id="noClientHits"></div>' +
        '<label class="field">Прізвище<input class="inp" name="lastName" value="' + esc(name.length > 1 ? name.slice(1).join(" ") : "") + '"></label>' +
        '<label class="field">Ім\'я<input class="inp" name="firstName" value="' + esc(name[0] || "") + '"></label>' +
        '<label class="field">Телефон<input class="inp" name="phone" type="tel" placeholder="+380…"></label>' +
        '<label class="field">Email<input class="inp" name="email" type="email"></label>' +
        '<p class="sub full">Немає в базі — просто заповніть поля: клієнт з\'явиться разом із замовленням.</p>' +
      "</div></section>" +
      // 2. Товари
      '<section class="wz__p" data-step="1" hidden><div class="box"><h3>Товари</h3>' +
        '<div class="row-inline"><input id="noPick" class="inp" list="noProducts" placeholder="Почніть вводити назву або колір…" style="flex:1;min-width:200px">' +
        '<button class="btn btn--sm" type="button" id="noAdd">Додати</button></div><datalist id="noProducts"></datalist>' +
        '<table class="table items" id="noLines"><tbody></tbody></table>' +
        '<p class="sub" id="noStockNote"></p>' +
      "</div></section>" +
      // 3. Оплата
      '<section class="wz__p" data-step="2" hidden><div class="box grid2"><h3 class="full">Оплата</h3>' +
        '<label class="field">Спосіб<select class="inp" name="paymentType" id="noPay"><option value="COD">200 ₴ зараз, решта на пошті</option><option value="PREPAID">Уся сума одразу</option></select></label>' +
        '<label class="field">Вже сплачено (передоплата), ₴<input class="inp" name="prepaidAmount" id="noPrepaid" type="number" min="0" value="0"></label>' +
        '<label class="field">Знижка, ₴<input class="inp" name="discount" id="noDiscount" type="number" min="0" value="0"></label>' +
        '<div class="full"><div class="totals" id="noTotals"></div></div>' +
      "</div></section>" +
      // 4. Доставка
      '<section class="wz__p" data-step="3" hidden><div class="box grid2"><h3 class="full">Доставка Новою Поштою</h3>' +
        '<label class="field">Спосіб<select class="inp" name="deliveryType" id="noDelivery"><option value="NP_BRANCH">Відділення</option><option value="NP_POSTOMAT">Поштомат</option><option value="NP_COURIER">Кур\'єр</option></select></label>' +
        '<label class="field">Місто<input class="inp" name="cityName" id="noCity" list="noCities" placeholder="Почніть вводити…"><datalist id="noCities"></datalist></label>' +
        '<label class="field full" id="noWhWrap">Відділення / поштомат<select class="inp" name="warehouse" id="noWh"><option value="">— спершу оберіть місто зі списку —</option></select>' +
          '<input class="inp" name="warehouseNumber" id="noWhNum" placeholder="або введіть № вручну" style="margin-top:6px"></label>' +
        '<label class="field full" id="noCourierWrap" hidden>Адреса для кур\'єра<input class="inp" name="courierAddress"></label>' +
        '<label class="field">Доставка, ₴ <i class="muted">(порожньо — платить отримувач за тарифом НП)</i><input class="inp" name="shippingCost" id="noShip" type="number" min="0" placeholder="авто"></label>' +
        '<p class="sub full">Отримувач — клієнт із кроку 1. ТТН створюється після замовлення кнопкою «Створити ТТН» (з перевіркою Нової Пошти).</p>' +
      "</div></section>" +
      // 5. Підтвердження
      '<section class="wz__p" data-step="4" hidden><div class="box"><h3>Перевірте замовлення</h3><div id="noSummary"></div></div>' +
        '<div class="box grid2">' +
        '<label class="field">Відповідальний<select class="inp" name="assigneeId" id="noAssignee"><option value="">— без менеджера —</option></select></label>' +
        '<label class="switch"><input type="checkbox" name="confirm" checked> Одразу підтвердити (клієнт усе погодив)</label>' +
        '<label class="field full">Коментар клієнта<input class="inp" name="comment"></label>' +
        '<label class="field full">Нотатка менеджера<input class="inp" name="managerNote"></label>' +
      "</div></section>" +
      '<div class="wz__nav"><button type="button" class="btn btn--ghost" data-wz-cancel>Скасувати</button><span class="wz__sp"></span>' +
        '<button type="button" class="btn" data-wz-back>Назад</button>' +
        '<button type="button" class="btn btn--primary" data-wz-next>Далі</button>' +
        '<button type="submit" class="btn btn--primary" data-wz-create hidden>Створити замовлення</button></div>' +
      "</form>");
    renderNoLines();
    wzShow(0);
  }
  /** Чи є що втрачати (для «Скасувати» і закриття панелі). */
  function noDirty() {
    var f = $("#noForm");
    if (!no || !f) return false;
    return no.lines.length > 0 || ["lastName", "firstName", "phone", "cityName"].some(function (k) { return f[k] && f[k].value.trim(); });
  }
  /** Перевірка кроку; повертає текст помилки або "" і ставить фокус на поле. */
  function wzCheck(step) {
    var f = $("#noForm");
    var bad = function (el, msg) { if (el) el.focus(); return msg; };
    if (step === 0) {
      if (!f.lastName.value.trim()) return bad(f.lastName, "Вкажіть прізвище отримувача");
      if (!f.firstName.value.trim()) return bad(f.firstName, "Вкажіть ім'я отримувача");
      if (f.phone.value.replace(/\D/g, "").length < 10) return bad(f.phone, "Вкажіть телефон: щонайменше 10 цифр");
    }
    if (step === 1 && !no.lines.length) return bad($("#noPick"), "Додайте хоча б один товар");
    if (step === 2) {
      var t = noTotals();
      if (t.prepaid > t.total) return bad($("#noPrepaid"), "Передоплата більша за суму замовлення");
    }
    if (step === 3) {
      if (!f.cityName.value.trim()) return bad(f.cityName, "Вкажіть місто");
      var courier = f.deliveryType.value === "NP_COURIER";
      if (courier && !f.courierAddress.value.trim()) return bad(f.courierAddress, "Вкажіть адресу для кур'єра");
      if (!courier && !f.warehouse.value && !f.warehouseNumber.value.trim()) return bad(f.warehouse, "Оберіть відділення або поштомат");
    }
    return "";
  }
  function wzShow(n) {
    no.step = n;
    document.querySelectorAll("#noForm .wz__p").forEach(function (p) { p.hidden = Number(p.dataset.step) !== n; });
    document.querySelectorAll("#noSteps .wz__s").forEach(function (b) {
      var i = Number(b.dataset.wz);
      b.classList.toggle("is-active", i === n);
      b.classList.toggle("is-done", i < n);
      if (i === n) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    });
    $("[data-wz-back]").hidden = n === 0;
    $("[data-wz-next]").hidden = n === WZ.length - 1;
    $("[data-wz-create]").hidden = n !== WZ.length - 1;
    if (n === WZ.length - 1) renderNoSummary();
    var p = $('#noForm .wz__p[data-step="' + n + '"] .inp');
    if (p && isDesk()) setTimeout(function () { try { p.focus({ preventScroll: true }); } catch (e) { /* */ } }, 0);
  }
  /** Перехід: назад — завжди; уперед — лише якщо всі попередні кроки заповнені. */
  function wzGo(n) {
    if (n <= no.step) { wzShow(n); return; }
    for (var i = no.step; i < n; i++) {
      var msg = wzCheck(i);
      if (msg) { if (i !== no.step) wzShow(i); toast(msg, true); return; }
    }
    wzShow(n);
  }
  function wzCancel() {
    if (noDirty() && !window.confirm("Скасувати створення замовлення? Введені дані буде втрачено.")) return;
    no = null;
    closeDrawer();
  }
  function renderNoSummary() {
    var f = $("#noForm"), t = noTotals();
    var dtp = f.deliveryType.value;
    var whSel = no.whs && f.warehouse.value !== "" ? no.whs[Number(f.warehouse.value)] : null;
    var where = dtp === "NP_COURIER" ? "кур'єр: " + f.courierAddress.value.trim()
      : (dtp === "NP_POSTOMAT" ? "поштомат " : "відділення ") + "№" + (whSel ? whSel.number : f.warehouseNumber.value.trim());
    var row = function (k, v) { return '<div class="kv"><span class="sub">' + esc(k) + "</span><span>" + v + "</span></div>"; };
    $("#noSummary").innerHTML =
      row("Клієнт", esc((f.lastName.value + " " + f.firstName.value).trim()) + ' <span class="sub num">' + esc(f.phone.value.trim()) + "</span>") +
      row("Товари", no.lines.map(function (l) { return esc(l.name) + " × " + l.qty + " · " + uah(l.price * l.qty); }).join("<br>")) +
      row("Доставка", esc(f.cityName.value.trim() + ", " + where)) +
      row("Оплата", esc(f.paymentType.value === "COD" ? "накладений платіж" : "передоплата") + (t.prepaid ? " · сплачено " + uah(t.prepaid) : "")) +
      '<div class="totals">' + totalsHtml(t) + "</div>";
  }
  function noTotals() {
    var f = $("#noForm");
    var goods = no.lines.reduce(function (s, l) { return s + l.price * l.qty; }, 0);
    var discount = Math.max(0, Number($("#noDiscount").value) || 0);
    var shipRaw = $("#noShip").value.trim();
    var ship = shipRaw === "" ? 0 : Math.max(0, Number(shipRaw) || 0);
    var cod = 0;
    var total = Math.max(0, goods - discount + ship + cod);
    var prepaid = Math.max(0, Math.round(Number(f.prepaidAmount.value) || 0));
    return { goods: goods, discount: discount, ship: ship, cod: cod, total: total, prepaid: prepaid, due: Math.max(0, total - prepaid) };
  }
  function totalsHtml(t) {
    return "<span>Товари " + uah(t.goods) + "</span>" +
      (t.discount ? "<span>Знижка −" + uah(t.discount) + "</span>" : "") +
      (t.ship ? "<span>Доставка " + uah(t.ship) + "</span>" : '<span class="sub">Доставка — за тарифом НП, платить отримувач</span>') +
      (t.cod ? "<span>Комісія наложки " + uah(t.cod) + "</span>" : "") +
      "<b>Разом " + uah(t.total) + "</b>" +
      (t.prepaid ? "<span>Сплачено −" + uah(t.prepaid) + "</span><b>До сплати " + uah(t.due) + "</b>" : "");
  }
  /** Вільний залишок товару (фізичний − резерв); null — облік не ведеться. Остаточно перевіряє сервер. */
  function freeOf(sku) {
    var p = no.products.find(function (x) { return x.sku === sku; });
    return !p || p.stockQty == null ? null : p.stockQty - (p.reservedQty || 0);
  }
  function renderNoLines() {
    var short = 0;
    $("#noLines tbody").innerHTML = no.lines.map(function (l, i) {
      var free = freeOf(l.sku);
      var over = free != null && l.qty > free;
      if (over) short++;
      return "<tr" + (over ? ' class="is-short"' : "") + "><td>" + esc(l.name) +
        '<div class="sub">' + (free == null ? "без обліку складу" : over ? "⚠️ вільно лише " + Math.max(0, free) : "вільно " + free) + "</div>" + '</td><td><input class="inp inp--num" type="number" min="1" max="100" data-qty="' + i + '" value="' + l.qty + '"></td>' +
        '<td><input class="inp inp--num" type="number" min="0" data-price="' + i + '" value="' + l.price + '" title="Ціна за шт."></td>' +
        '<td><button class="btn btn--ghost btn--sm" type="button" data-rm="' + i + '" title="Прибрати">✕</button></td></tr>';
    }).join("") || '<tr><td class="sub">Додайте хоча б один товар.</td></tr>';
    var note = $("#noStockNote");
    if (note) note.textContent = short ? "Деяких товарів менше, ніж у замовленні. Під час створення CRM попросить підтвердити продаж понад залишок." : "";
    renderNoTotals();
  }
  function renderNoTotals() {
    $("#noTotals").innerHTML = totalsHtml(noTotals());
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
    if (e.target.id === "noClientQ") findClients(e.target.value.trim());
    if (["noDiscount", "noShip", "noPrepaid"].indexOf(e.target.id) >= 0 || e.target.dataset.price != null) renderNoTotals();
    if (e.target.dataset.qty != null) {
      var qi = e.target.dataset.qty, free = freeOf(no.lines[qi].sku);
      var tr = e.target.closest("tr");
      if (tr) {
        tr.classList.toggle("is-short", free != null && no.lines[qi].qty > free);
        var sub = tr.querySelector(".sub");
        if (sub) sub.textContent = free == null ? "без обліку складу" : no.lines[qi].qty > free ? "⚠️ вільно лише " + Math.max(0, free) : "вільно " + free;
      }
      renderNoTotals();
    }
  });
  var clientTimer;
  function findClients(q) {
    clearTimeout(clientTimer);
    var box = $("#noClientHits");
    if (q.length < 2) { box.innerHTML = ""; no.hits = []; return; }
    clientTimer = setTimeout(function () {
      api("/clients?pageSize=6&q=" + encodeURIComponent(q)).then(function (d) {
        no.hits = d.items;
        box.innerHTML = d.items.length ? d.items.map(function (c, i) {
          var nm = c.fullName || c.igName || c.phone || "—";
          return '<button type="button" class="wz__hit" data-pick-client="' + i + '"><b>' + esc(nm) + '</b> <span class="sub num">' + esc(c.phone || "") + "</span>" +
            (c.cityName ? ' <span class="sub">· ' + esc(c.cityName) + "</span>" : "") + (c.orders ? ' <span class="sub">· замовлень ' + c.orders + "</span>" : "") + "</button>";
        }).join("") : '<p class="sub">Не знайдено — заповніть поля нижче.</p>';
      }).catch(function () { box.innerHTML = ""; });
    }, 250);
  }
  function pickClient(c) {
    var f = $("#noForm");
    var parts = (c.fullName || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length > 1) { f.lastName.value = parts[0]; f.firstName.value = parts.slice(1).join(" "); }
    else if (parts.length) f.firstName.value = parts[0];
    if (c.phone) f.phone.value = c.phone;
    if (c.cityName && !f.cityName.value.trim()) f.cityName.value = c.cityName;
    $("#noClientHits").innerHTML = '<p class="sub">✓ Обрано: ' + esc(c.fullName || c.phone || "") + "</p>";
    $("#noClientQ").value = "";
  }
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
    var st = e.target.closest("[data-wz]");
    if (st) { wzGo(Number(st.dataset.wz)); return; }
    if (e.target.closest("[data-wz-next]")) { wzGo(no.step + 1); return; }
    if (e.target.closest("[data-wz-back]")) { wzShow(Math.max(0, no.step - 1)); return; }
    if (e.target.closest("[data-wz-cancel]")) { wzCancel(); return; }
    var pc = e.target.closest("[data-pick-client]");
    if (pc && no.hits) { pickClient(no.hits[Number(pc.dataset.pickClient)]); return; }
    var rm = e.target.closest("[data-rm]");
    if (rm) { no.lines.splice(Number(rm.dataset.rm), 1); renderNoLines(); }
  });
  $("#drawer").addEventListener("keydown", function (e) {
    if (e.target.id === "noPick" && e.key === "Enter") { e.preventDefault(); addPicked(); }
  });
  $("#drawer").addEventListener("submit", function (e) {
    if (e.target.id !== "noForm") return;
    e.preventDefault();
    // Enter у полі на проміжному кроці — це «Далі», а не створення.
    if (no.step < WZ.length - 1) { wzGo(no.step + 1); return; }
    for (var si = 0; si < WZ.length - 1; si++) {
      var msg = wzCheck(si);
      if (msg) { wzShow(si); toast(msg, true); return; }
    }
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
      // Один ключ на всю форму: подвійний клік і повтор після збою мережі не створять друге замовлення.
      requestId: no.requestId,
    };
    if (s("assigneeId")) body.assigneeId = s("assigneeId");
    if (s("shippingCost") !== "") body.shippingCost = Math.max(0, Math.round(Number(s("shippingCost")) || 0));
    var btn = e.target.querySelector("button[type=submit]");
    if (btn.disabled) return;
    btn.disabled = true;
    var send = function () {
      return api("/orders", { method: "POST", body: body }).then(function (d) {
        toast(d.duplicate ? "Замовлення " + d.order.number + " вже створено — показую його" : "Замовлення " + d.order.number + " створено");
        no = null;
        renderDrawer(d.order);
        refreshLists();
        if (state.tab === "dialogs" && dlg.currentId) openDialog(dlg.currentId);
      });
    };
    send().catch(function (ex) {
      // Склад: товару менше, ніж у замовленні — продаж понад залишок лише за явним підтвердженням менеджера.
      if (ex.code === "insufficient_stock" && !body.allowOversell && window.confirm(ex.message + "\n\nОформити все одно? Склад піде в мінус — потрібна поставка.")) {
        body.allowOversell = true;
        return send();
      }
      throw ex;
    }).catch(function (ex) { toast(ex.message, true); btn.disabled = false; });
  });

  // ── Налаштування (власник) — згруповано, як «Параметри» в iOS ─────────
  var setv = { section: "" };
  var SET_SEC = {
    team: ["Команда", "team", "blue"], integrations: ["Інтеграції", "link", "ok"], ai: ["ШІ-асистент", "ai", "indigo"],
    groups: ["Telegram-групи", "telegram", "blue"], requisites: ["Реквізити ФОП", "doc", "orange"],
    dialogs: ["Діалоги: канали", "dialogs", "pink"],
  };
  function setCell(k) {
    var x = SET_SEC[k];
    return cell({ icon: x[1], tone: x[2], title: x[0], attrs: ' data-set-open="' + k + '"' });
  }
  function settingsRoot() {
    return '<div data-set-root>' +
      group("", setCell("team")) +
      group("Підключення", setCell("integrations") + setCell("ai") + setCell("dialogs") + setCell("groups")) +
      group("Продажі й контент", setCell("requisites") +
        cell({ icon: "sparkles", tone: "pink", title: "Автопілот", attrs: ' data-go="marketing:autopilot"' }) +
        cell({ icon: "threads", tone: "grey", title: "Threads", attrs: ' data-go="marketing:threads"' })) +
      prefsGroup() + "</div>";
  }
  /** Показати корінь або один розділ (без перезавантаження даних). */
  function applySetSection() {
    var sec = SET_SEC[setv.section] ? setv.section : "";
    var root = document.querySelector("#setBody [data-set-root]");
    if (root) root.hidden = !!sec;
    document.querySelectorAll("#setBody [data-set-sec]").forEach(function (el) { el.hidden = el.dataset.setSec !== sec; });
    $("[data-set-back]").hidden = !sec;
    $("#setTitle").textContent = sec ? SET_SEC[sec][0] : "Налаштування";
    if (state.tab === "settings") setNavTitle();
    syncPrefSegs();
  }
  $("#tab-settings").addEventListener("click", function (e) {
    if (e.target.closest("#monoTestBtn")) { e.preventDefault(); monoTest(); return; }
    if (e.target.closest("#monoOffBtn")) {
      if (!window.confirm(t("Видалити токен Mono? Покупці на сайті й у боті більше не отримають посилання на оплату. Повернути можна лише новим токеном із кабінету Mono."))) return;
      api("/settings/mono-acquiring", { method: "PUT", body: { token: "", clear: true } })
        .then(function () { toast("Токен Mono видалено"); loadMono(); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    if (e.target.closest("#mstCheckBtn")) { e.preventDefault(); monoStmtCheck(); return; }
    if (e.target.closest("#mstDelBtn")) {
      e.preventDefault();
      if (!confirm(t("mst.confirmDelete"))) return;
      api("/settings/mono-statement", { method: "DELETE" }).then(function (d) { toast(t("mst.deleted")); renderMonoStmt(d); }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    var o = e.target.closest("[data-set-open]");
    if (o) { setv.section = o.dataset.setOpen; applySetSection(); window.scrollTo(0, 0); onScroll(); return; }
    if (e.target.closest("[data-set-back]")) { setv.section = ""; applySetSection(); window.scrollTo(0, 0); onScroll(); return; }
    var g = e.target.closest("[data-go]");
    if (g) goTo(g.dataset.go);
  });
  function chip(ok, text) { return '<span class="tag ' + (ok ? "tag--ok" : "tag--warn") + '">' + (ok ? "✓ " : "! ") + esc(text) + "</span>"; }
  function loadSettings() {
    return Promise.all([api("/settings"), api("/telegram-chats"), api("/staff")]).then(function (r) {
      renderSettings(r[0], r[1], r[2]);
      loadRequisites();
      loadMono();
      loadMonoStmt();
    }).catch(function (e) { toast(e.message, true); });
  }
  // ── monobank — виписка ФОП (токен лише записується; назад — перші 4 символи) ──
  var MST_ERR = { bad_token: "mst.err.bad_token", no_fop: "mst.err.no_fop", rate_limit: "mst.err.rate_limit", network: "mst.err.network",
    notify_failed: "mst.err.notify_failed", item_failed: "mst.err.item_failed", no_token: "mst.err.no_token", paused: "mst.err.paused", token_changed: "mst.err.token_changed" };
  function mstErr(code) { return code ? (MST_ERR[code] ? t(MST_ERR[code]) : t("mst.err.other", { code: String(code).slice(0, 40) })) : ""; }
  function loadMonoStmt() {
    return api("/settings/mono-statement").then(renderMonoStmt).catch(function () {});
  }
  function renderMonoStmt(d) {
    var el = $("#mstState");
    if (!el) return;
    var del = $("#mstDelBtn"), chk = $("#mstCheckBtn");
    if (del) del.hidden = !d.set;
    if (chk) chk.disabled = !d.set;
    if (d.unreadable) { el.textContent = "⚠ " + t("mst.unreadable"); return; }
    if (!d.set) { el.textContent = t("mst.off"); return; }
    var acc = (d.accounts || []).map(function (a) { return a.iban; }).filter(Boolean).join(", ");
    el.innerHTML = chip(!d.paused && !d.lastError, d.paused ? t("mst.paused") : t("mst.on")) +
      ' <span translate="no" class="mono">' + esc(d.hint || "") + "…</span> · " + esc(t("mst.saved")) + " " + esc(dt(d.updatedAt)) +
      "<br>" + esc(t("mst.accounts")) + " " + (acc ? '<span class="mono" translate="no">' + esc(acc) + "</span>" : esc(t("mst.accountsUnknown"))) +
      "<br>" + esc(t("mst.lastCheck")) + " " + (d.lastCheckAt ? esc(dt(d.lastCheckAt)) : "—") +
      (d.lastError ? '<br><span style="color:var(--danger)">' + esc(t("mst.lastError")) + " " + esc(mstErr(d.lastError)) + "</span>" : "") +
      (d.stats ? "<br>" + esc(t("mst.stats", { r: d.stats.recorded || 0, n: d.stats.notified || 0 })) : "");
  }
  function monoStmtCheck() {
    var el = $("#mstRes"), btn = $("#mstCheckBtn");
    if (el) el.textContent = t("mst.checking");
    if (btn) btn.disabled = true;
    api("/settings/mono-statement/check", { method: "POST" }).then(function (d) {
      var r = d.check || {};
      if (d.state) renderMonoStmt(d.state);
      if (!el) return;
      if (r.waitSec) el.textContent = t("mst.wait", { s: r.waitSec });
      else if (r.skipped === "busy") el.textContent = t("mst.busy");
      else if (!r.ok) el.textContent = "✗ " + mstErr(r.error || r.skipped);
      else el.textContent = "✓ " + t("mst.done", { c: r.checked, r: r.recorded, n: r.notified });
    }).catch(function (e) { if (el) el.textContent = "✗ " + e.message; }).then(function () { if (btn) btn.disabled = false; });
  }
  function loadRequisites() {
    return api("/settings/requisites").then(function (d) {
      if ($("#reqText")) $("#reqText").value = d.text || "";
      if ($("#reqState")) $("#reqState").textContent = d.unreadable ? "⚠ Не вдалося розшифрувати збережені реквізити (змінився ключ шифрування) — введіть їх знову."
        : d.set ? "✓ Задано (" + d.lines + " рядк.), змінено " + dt(d.updatedAt) : "Не задано. Бот, ШІ, магазин у Telegram і сайт реквізити не надсилають у жодному разі — клієнти платять за посиланням Mono.";
    }).catch(function () {});
  }
  function loadMono() {
    return api("/settings/mono-acquiring").then(function (d) {
      if (!$("#monoState")) return;
      if ($("#monoOffBtn")) $("#monoOffBtn").hidden = !(d.set || d.unreadable);
      $("#monoState").textContent = d.unreadable ? "⚠ Не вдалося розшифрувати токен (змінився ключ шифрування) — введіть його знову."
        : d.set ? "✓ Підключено, змінено " + dt(d.updatedAt) + ". Бот надсилає посилання на оплату з сумою." : "Не підключено — клієнти не отримають посилання на оплату: бот напише, що його надішле менеджер.";
    }).catch(function () {});
  }
  function monoTest() {
    var el = $("#monoTest"), btn = $("#monoTestBtn");
    if (el) el.textContent = "Перевіряю…";
    if (btn) btn.disabled = true;
    api("/settings/mono-acquiring/test", { method: "POST" }).then(function (d) {
      if (!el) return;
      if (d.ok && d.pageUrl) el.innerHTML = "✓ Працює. Тестове посилання: <a href=\"" + esc(d.pageUrl) + "\" target=\"_blank\" rel=\"noopener\">" + esc(d.pageUrl) + "</a> (пробний рахунок на 1 грн — оплачувати не обов'язково).";
      else el.textContent = "✗ " + (d.error || "не вдалося створити рахунок");
    }).catch(function (e) { if (el) el.textContent = "✗ " + e.message; }).then(function () { if (btn) btn.disabled = false; });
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
        // 18.12.2026: «Оплати» — кожна отримана оплата. «Чеки» отримують їх завжди; Posta / ПОСТАВКИ — ні.
        '<td data-l="Оплати">' + (c.purpose === "payments" ? '<span class="sub">завжди</span>' : c.purpose && c.purpose !== "payments_log" ? '<span class="sub">—</span>'
          : '<input type="checkbox" class="chk" data-cf="paymentsLog"' + (c.purpose === "payments_log" && mode !== "OBSERVE" ? " checked" : "") + dis + ">") + "</td>" +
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

    $("#setBody").innerHTML = settingsRoot() +
      '<section data-set-sec="integrations" hidden><p class="group__f">' + esc(t("ig.sub")) + '</p><div id="igWrap"><p class="sub">' + esc(t("common.loading")) + "</p></div>" +
        // 19.12.2026: monobank — виписка ФОП (перекази за реквізитами з Instagram записуються самі). Лише власник.
        '<form class="box" id="monoStmtForm" style="margin-top:12px">' +
          '<h3 style="margin:0 0 6px">🏦 ' + esc(t("mst.title")) + "</h3>" +
          '<p class="sub">' + esc(t("mst.sub")) + "</p>" +
          '<p class="sub">' + esc(t("mst.how")) + "</p>" +
          '<input class="inp" name="token" id="mstToken" type="password" autocomplete="off" spellcheck="false" maxlength="200" placeholder="' + esc(t("mst.ph")) + '">' +
          '<div id="mstState" class="sub" style="margin-top:6px"></div>' +
          '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">' + esc(t("ig.save")) + "</button> " +
          '<button class="btn btn--sm" type="button" id="mstCheckBtn">' + esc(t("mst.check")) + "</button> " +
          '<button class="btn btn--sm btn--ghost btn--danger" type="button" id="mstDelBtn">' + esc(t("mst.delete")) + "</button></div>" +
          '<p class="sub" id="mstRes"></p></form></section>' +

      '<section data-set-sec="ai" hidden><form class="box" id="aiForm">' +
        '<label class="switch"><input type="checkbox" name="enabled"' + (st["ai.enabled"] ? " checked" : "") + "> ШІ відповідає клієнтам в увімкнених каналах (зараз — Telegram; Налаштування → «Діалоги: канали»)</label>" +
        '<label class="field">Додаткові вказівки для ШІ (акції, тон, що не обіцяти). Діють з наступного повідомлення.' +
        '<textarea class="inp" name="instructions" rows="5" maxlength="4000" placeholder="Напр.: До неділі на всі Quencher 40oz знижка 10%. Звертайся на «Ви». Не обіцяй доставку в день замовлення.">' + esc(st["ai.instructions"]) + "</textarea></label>" +
        '<label class="switch"><input type="checkbox" name="every"' + (st["notify.everyMessage"] ? " checked" : "") + "> Сповіщати групи про кожне повідомлення клієнта (а не лише про перше непрочитане)</label>" +
        '<label class="switch"><input type="checkbox" name="followup"' + (st["followup.enabled"] ? " checked" : "") + "> Одне нагадування через 24 год тим, хто почав оформлення в Telegram і не завершив (10:00–21:00, «стоп» — більше не пишемо)</label>" +
        '<label class="switch"><input type="checkbox" name="daily"' + (st["report.daily"] ? " checked" : "") + "> Щоденний звіт власнику в Telegram о 21:00 (продажі, що потребує дії, залишки)</label>" +
        '<label class="switch"><input type="checkbox" name="ttnPosta"' + (st["ttn.confirmInPosta"] ? " checked" : "") + "> " + esc(t("ТТН лише після підтвердження в групі Posta (коли група Posta активна)")) + "</label>" +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти</button></div></form></section>' +

      // 18.12.2026: які канали працюють у «Діалогах». Вимкнений — нічого не видаляється.
      '<section data-set-sec="dialogs" hidden><form class="box" id="dlgChForm">' +
        '<p class="sub">Які канали показуються в «Діалогах» і де працює ШІ-продавець. Вимкнений канал нічого не видаляє: нові повідомлення тихо зберігаються, але їх не видно, ШІ не відповідає, нагадування й сповіщення не надсилаються, авто-відповіді Threads стоять. Повернути — поставити галочку.</p>' +
        DLG_CHANNELS.map(function (c) {
          var on = (st["dialogs.channels"] || ["TELEGRAM"]).indexOf(c) >= 0;
          return '<label class="switch"><input type="checkbox" name="ch" value="' + c + '"' + (on ? " checked" : "") + "> " + esc(DLG_CH_LABEL[c]) + "</label>";
        }).join("") +
        '<p class="sub">Публікації автопілота й реклама від цього не залежать.</p>' +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти</button></div></form></section>' +

      // Етап 10: реквізити ФОП — лише тут (шифруються на сервері). 19.12.2026: бот / Mini App / сайт їх НЕ надсилають (лише оплата карткою Mono); в Instagram їх надсилають менеджери вручну.
      '<section data-set-sec="requisites" hidden><form class="box" id="reqForm">' +
        '<p class="sub">Бот, ШІ, Telegram-магазин і сайт реквізити ФОП клієнтам НЕ надсилають — у всіх каналах оплата карткою за посиланням monobank (налаштування нижче). Якщо клієнт усе ж заплатить переказом на рахунок ФОП, сервер побачить це через «monobank — виписка ФОП» (Інтеграції). Текст тут лише зберігається.</p>' +
        '<textarea class="inp" name="text" id="reqText" rows="6" maxlength="2000" placeholder="ФОП Прізвище Ім\u0027я\nIBAN UA…\nЄДРПОУ …\nПризначення платежу: оплата за товар"></textarea>' +
        '<p class="sub" id="reqState"></p>' +
        '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти реквізити</button></div></form>' +
        // Еквайринг Mono: швидка оплата в один дотик (Apple Pay / картка) на ФОП.
        '<form class="box" id="monoForm" style="margin-top:12px">' +
          '<h3 style="margin:0 0 6px">Швидка оплата (еквайринг Mono)</h3>' +
          '<p class="sub">Введіть токен еквайрингу Monobank («plata by mono») — і бот надсилатиме клієнту посилання на оплату з уже проставленою сумою: Apple Pay · Google Pay · картка, гроші на Ваш ФОП. На сайті, в боті й Telegram-магазині це ЄДИНИЙ спосіб оплати — реквізити вище бот і сайт не надсилають (в Instagram їх надсилають менеджери, з 19.12.2026). Токен створюється у кабінеті Mono (Еквайринг → інтеграція на сайт) і вводиться лише тут; зберігається зашифровано й назад не показується.</p>' +
          '<input class="inp" name="token" id="monoToken" type="password" autocomplete="off" maxlength="200" placeholder="Токен еквайрингу Monobank">' +
          '<p class="sub" id="monoState"></p>' +
          '<div style="margin-top:8px"><button class="btn btn--primary btn--sm" type="submit">Зберегти токен Mono</button> ' +
          '<button class="btn btn--sm" type="button" id="monoTestBtn">Перевірити</button> ' +
          '<button class="btn btn--sm btn--ghost btn--danger" type="button" id="monoOffBtn" hidden>Вимкнути оплату Mono</button></div>' +
          '<p class="sub" id="monoTest"></p></form></section>' +

      '<section data-set-sec="groups" hidden id="tgGroups"><div class="box">' +
        '<p class="sub">Як додати групу: додайте бота в групу → вона з\'явиться тут у режимі «Вимкнено»; оберіть «Активний» і галочки. Або адмін пише в групі <code>/register</code>. Або вкажіть chat id вручну.</p>' +
        '<p class="sub">Режими: «Активний» — сповіщення й відповіді бота; «Спостереження» — бот лише читає й зберігає повідомлення, нічого не пише; «Вимкнено» — бот мовчить. Щоб бот бачив усі повідомлення групи (а не лише команди), зробіть його адміністратором групи.</p>' +
        (chats ? '<table class="table"><thead><tr><th>Група</th><th>Режим</th><th>Замовлення</th><th>Діалоги</th><th title="Сторіс і пости автопілота на підтвердження">Контент</th><th title="Кожна отримана оплата: дата, передоплата, наложка">Оплати</th><th></th></tr></thead><tbody>' + chats + "</tbody></table>" : '<p class="sub">Груп поки немає.</p>') + env +
        '<form id="chatForm" class="row-inline" style="margin-top:10px"><input class="inp" name="chatId" placeholder="chat id, напр. -1001234567890" required style="max-width:240px">' +
        '<input class="inp" name="title" placeholder="Назва (необов\'язково)" style="max-width:220px"><button class="btn btn--sm" type="submit">Додати групу</button></form>' +
      "</div>" +
      '<div id="obsView" class="box obs" hidden></div></section>' +

      '<section data-set-sec="team" hidden id="team"><div class="box">' +
        '<p class="sub">Власник входить без логіна — паролем ADMIN_API_TOKEN. Менеджер: замовлення, діалоги, клієнти, склад товарів, підтвердження контенту; без налаштувань, інтеграцій, витрат на рекламу й аналітики. Перегляд: лише читання.</p>' +
        '<p class="sub">Кожен менеджер входить своїм логіном і паролем; у журналі замовлень і в «Діалогах» видно його ім\'я. Після кількох невдалих спроб вхід блокується на деякий час. «Вимкнути» або новий пароль одразу завершують усі сесії.</p>' +
        (people ? '<table class="table"><thead><tr><th>Хто</th><th>Роль</th><th>Останній вхід</th><th></th></tr></thead><tbody>' + people + "</tbody></table>" : "") +
        '<form id="staffForm" class="grid2" style="margin-top:10px">' +
          '<label class="field">Ім\'я<input class="inp" name="name" required></label>' +
          '<label class="field">Логін (латиницею)<input class="inp" name="login" required pattern="[a-zA-Z0-9._-]{3,40}" autocapitalize="none"></label>' +
          '<label class="field">Роль<select class="inp" name="role"><option value="MANAGER">менеджер</option><option value="VIEWER">перегляд</option><option value="OWNER">власник</option></select></label>' +
          '<label class="field">Пароль (від 10 символів)<input class="inp" name="password" type="text" required minlength="10" autocomplete="new-password"></label>' +
          '<div class="full"><button class="btn btn--sm" type="submit">Додати співробітника</button></div>' +
        "</form></div></section>";
    applySetSection();
    if (IG.cards) renderIntegrations();
    loadIntegrations();
  }
  $("#tab-settings").addEventListener("submit", function (e) {
    if (onIgSubmit(e)) return;
    if (e.target.id === "monoStmtForm") {
      e.preventDefault();
      var tok = String(new FormData(e.target).get("token") || "").trim();
      if (!tok) { toast(t("mst.empty"), true); return; }
      api("/settings/mono-statement", { method: "PUT", body: { token: tok } }).then(function (d) {
        if ($("#mstToken")) $("#mstToken").value = "";
        toast(t("mst.savedToast"));
        renderMonoStmt(d);
      }).catch(function (ex) { toast(ex.message, true); });
      return;
    }
    e.preventDefault();
    var f = new FormData(e.target);
    var req;
    if (e.target.id === "aiForm") {
      req = api("/settings", { method: "PATCH", body: {
        "ai.enabled": f.get("enabled") === "on",
        "ai.instructions": String(f.get("instructions") || "").trim(),
        "notify.everyMessage": f.get("every") === "on",
        "followup.enabled": f.get("followup") === "on",
        "report.daily": f.get("daily") === "on",
        "ttn.confirmInPosta": f.get("ttnPosta") === "on",
      } }).then(function () { toast("Налаштування ШІ збережено"); });
    } else if (e.target.id === "dlgChForm") {
      var chs = f.getAll("ch").map(String);
      if (!chs.length) { toast("Оберіть хоча б один канал", true); return; }
      req = api("/settings", { method: "PATCH", body: { "dialogs.channels": chs } }).then(function (d) {
        if (state.user) state.user.dialogChannels = (d.settings && d.settings["dialogs.channels"]) || chs;
        applyDialogChannels();
        dlg.currentId = null;
        toast("Канали «Діалогів» збережено");
      });
    } else if (e.target.id === "reqForm") {
      req = api("/settings/requisites", { method: "PUT", body: { text: String(f.get("text") || "") } })
        .then(function (d) { toast(d.set ? "Реквізити збережено" : "Реквізити видалено — бот передаватиме оплату менеджеру"); loadRequisites(); });
    } else if (e.target.id === "monoForm") {
      // 26.12.2026: порожнє поле мовчки видаляло чинний токен і вимикало оплату на сайті й у боті.
      if (!String(f.get("token") || "").trim()) { toast(t("Поле порожнє — вставте токен. Чинний токен не змінено."), true); return; }
      req = api("/settings/mono-acquiring", { method: "PUT", body: { token: String(f.get("token") || "").trim() } })
        .then(function (d) { toast("Токен Mono збережено — швидка оплата увімкнена"); if ($("#monoToken")) $("#monoToken").value = ""; loadMono(); });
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
          (x.userToken ? '<button class="btn btn--sm" data-ig-pick>' + esc(t("ig.meta.pick")) + "</button>" : "") +
          '<button class="btn btn--sm" data-ig-resub title="' + esc(t("ig.meta.resubHint")) + '">' + esc(t("ig.meta.resub")) + "</button></div>" +
        '<label class="sub"><input type="checkbox" id="igCommentScopes"> ' + esc(t("ig.meta.comments")) + "</label>" +
        '<p class="sub" id="igResub"></p>' +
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
          inp("whq", t("ig.np.whq"), { ph: t("ig.np.whqPh") }) +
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
      // Картка ШІ: ключ OpenAI вже збережено — підтягнути список моделей одразу.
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
      var cs = $("#igCommentScopes");
      api("/integrations/meta/start", { method: "POST", body: { comments: !!(cs && cs.checked) } }).then(function (r) { location.href = r.url; }, igFail("facebook"));
      return true;
    }
    if ((b = e.target.closest("[data-ig-resub]"))) {
      b.disabled = true;
      var rb = b;
      api("/integrations/meta/webhooks", { method: "POST" }).then(function (r) {
        rb.disabled = false;
        var el = $("#igResub");
        var okF = (r.app.page || []).map(function (f) { return "Facebook: " + f; }).concat((r.app.instagram || []).map(function (f) { return "Instagram: " + f; }));
        if (el) el.textContent = t("ig.meta.resubOk") + " " + okF.join(", ") + (r.app.failed && r.app.failed.length ? " · " + t("ig.meta.resubNo") + " " + r.app.failed.join(", ") : "");
        toast(t("ig.meta.resubDone"));
      }, function (ex) { rb.disabled = false; igFail("facebook")(ex); });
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
    if ((b = e.target.closest("[data-ig-scroll]"))) { setv.section = "groups"; applySetSection(); window.scrollTo(0, 0); return true; }
    return false;
  }
  var igCityTimer;
  var igWhTimer = null;
  /** Відділення відправки для обраного міста; поле «whq» звужує список (номер або вулиця). Точний номер — одразу вибрано. */
  function igLoadWhs(form) {
    var sel = form.querySelector("[name=wh]");
    if (!sel) return;
    if (!IG.np.cityRef) { sel.innerHTML = '<option value="">' + esc(t("ig.np.cityFirst")) + "</option>"; return; }
    var qEl = form.querySelector("[name=whq]");
    var q = qEl ? qEl.value.trim().replace(/^№\s*/, "") : "";
    sel.innerHTML = "<option>" + esc(t("common.loading")) + "</option>";
    fetch("/api/np/warehouses?cityRef=" + encodeURIComponent(IG.np.cityRef) + "&type=branch" + (q ? "&q=" + encodeURIComponent(q) : "")).then(function (r) { return r.json(); }).then(function (d) {
      IG.np.whs = d.items || [];
      if (!IG.np.whs.length) { sel.innerHTML = '<option value="">' + esc(t("ig.np.whNone")) + "</option>"; return; }
      var exact = IG.np.whs.map(function (w) { return String(w.number); }).indexOf(q);
      sel.innerHTML = IG.np.whs.map(function (w, i) { return '<option value="' + i + '"' + (i === exact ? " selected" : "") + ">№" + esc(w.number) + " — " + esc(w.address || w.name) + "</option>"; }).join("");
    }).catch(function () { sel.innerHTML = '<option value="">—</option>'; });
  }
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
        igLoadWhs(form);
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
    // Пошук відділення відправки за номером / адресою: у великому місті перших 50 відділень замало (№141 в Одесі).
    if (e.target.name === "whq") {
      clearTimeout(igWhTimer);
      igWhTimer = setTimeout(function () { igLoadWhs(form); }, 300);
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
  var MK_SUB = { ads: "Реклама", sources: "Джерела", pages: "Сторінки", autopilot: "Автопілот", threads: "Threads", media: "Медіа" };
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
      var on = mk.sub === k;
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-mk="' + k + '">' + esc(MK_SUB[k]) + "</button>";
    }).join("");
    $("#mkTitle").textContent = mk.sub === "media" ? "Медіа" : "Маркетинг";
    markNav();
    setNavTitle();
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
        return '<article class="md" data-media="' + esc(m.id) + '"><img class="md__img" src="' + esc(m.thumbUrl) + '" alt="Фото #' + esc(m.id) + '" loading="lazy" width="300" height="300">' +
          '<div class="md__body"><div class="sub">#' + esc(m.id) + " · " + esc(m.width) + "×" + esc(m.height) + (m.usedCount ? " · у публікаціях: " + esc(m.usedCount) : "") + "</div>" +
          '<input class="inp inp--sm" data-md-tags value="' + esc(m.tags.join(", ")) + '" aria-label="Теги фото" placeholder="теги: q40-rose, рожевий">' +
          '<label class="switch"><input type="checkbox" data-md-flag="autopilot"' + (m.autopilot ? " checked" : "") + "> Автопілот</label>" +
          '<label class="switch"><input type="checkbox" data-md-flag="site"' + (m.site ? " checked" : "") + "> На сайті</label>" +
          '<div class="md__acts"><button type="button" class="btn btn--sm" data-md-post>Пост з цим фото</button><button type="button" class="btn btn--sm btn--ghost btn--danger" data-md-del aria-label="Видалити фото">' + icon("trash") + "</button></div></div></article>";
      }).join("");
      var seg = '<button type="button" class="chip' + (!md.tag && !md.flag ? " is-active" : "") + '" data-md-tag="">Усі <b>' + num(d.counts.total) + "</b></button>" +
        '<button type="button" class="chip' + (md.flag === "site" ? " is-active" : "") + '" data-md-only="site">На сайті <b>' + num(d.counts.site) + "</b></button>" +
        '<button type="button" class="chip' + (md.flag === "autopilot" ? " is-active" : "") + '" data-md-only="autopilot">Автопілот <b>' + num(d.counts.autopilot) + "</b></button>" +
        d.tags.map(function (t) { return '<button type="button" class="chip' + (md.tag === t.tag ? " is-active" : "") + '" data-md-tag="' + esc(t.tag) + '">' + esc(t.tag) + " <b>" + num(t.count) + "</b></button>"; }).join("");
      $("#mkBody").innerHTML =
        group("Додати фото",
          '<label class="cell cell--input"><span class="cell__label">Теги</span><input id="mdNewTags" placeholder="напр. q40-rose, рожевий"></label>' +
          '<label class="cell cell--static switch"><input type="checkbox" id="mdNewAuto"><span class="cell__body"><span class="cell__title">Для автопілота</span></span></label>' +
          '<label class="cell cell--static switch"><input type="checkbox" id="mdNewSite"><span class="cell__body"><span class="cell__title">Показувати на сайті</span></span></label>' +
          '<label class="cell cell--center" for="mdFiles">' + icon("plus") + " Вибрати фото…</label>",
          "Фото до 8 МБ (JPG, PNG, WebP, HEIC); сервер зменшує до 1600 px і робить мініатюру. «Для автопілота» — автопілот бере фото замість намальованої картки (за тегом товару / кольору). «Показувати на сайті» — блок «Реальні фото від StanSmay». Обидва вимкнені, доки Ви не ввімкнете.") +
        '<input type="file" id="mdFiles" accept="image/*" multiple class="visually-hidden"><p class="sub" id="mdProgress" aria-live="polite"></p>' +
        '<div class="chips">' + seg + "</div>" +
        (grid ? '<div class="md-grid">' + grid + "</div>" : '<div class="empty"><div class="empty__icon">' + icon("media", "ico--xl") + "</div><p>Фото ще немає.</p></div>");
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
  $("#mkBody").addEventListener("click", function (e) {
    var g = e.target.closest("[data-go]");
    if (g) { e.stopPropagation(); goTo(g.dataset.go); }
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
  /** Етап 11: без підключеного акаунта — жодних демо-цифр, лише «Реклама не підключена» з посиланням у Налаштування. */
  function adsOffHtml(extra) {
    return '<section class="box adsoff">' + icon("marketing") + "<h3>Реклама не підключена</h3>" +
      "<p>Підключіть рекламний акаунт Meta (Налаштування → Інтеграції → Реклама) — тоді тут з'являться справжні витрати, кліки й окупність.</p>" +
      '<button type="button" class="btn btn--primary" data-go="settings:integrations">Підключити в Налаштуваннях</button>' + (extra || "") + "</section>";
  }
  function renderAds(d) {
    if (!d.connected) {
      $("#mkBody").innerHTML = adsOffHtml() +
        '<div class="stats">' + kpi(num(d.orders ? d.orders.count : 0), "замовлень з Instagram / Facebook", d.orders ? uah(d.orders.revenue) + " виручки" : "") + "</div>";
      return;
    }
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
      (d.error ? '<p class="notice notice--bad">Meta не віддала дані: ' + esc(d.error) + "</p>" : "") +
      '<div class="stats stats--big">' +
        big(money(t.spend, cur), "витрачено", PERIOD[mk.period].toLowerCase(), "accent") +
        big(num(d.orders.count), "замовлень з Instagram / Facebook", uah(d.orders.revenue) + " виручки") +
        big(d.costPerOrder == null ? "—" : money(d.costPerOrder, cur), "реклама на 1 замовлення", d.roas == null ? "" : "окупність ×" + num(d.roas, 1)) +
        big(num(t.results), "повідомлень і заявок", t.messages ? num(t.messages) + " " + plural(t.messages, "розмова в Direct", "розмови в Direct", "розмов у Direct") : "") +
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
        '<p class="sub">Результати — листування в Direct/Messenger, заявки й покупки, які рахує Meta. Паузу ставить лише власник.</p></section>';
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
      var counters = [p.followers != null ? "Підписників: <b>" + num(p.followers) + "</b>" : "", p.posts != null ? "Публікацій: <b>" + num(p.posts) + "</b>" : ""].filter(Boolean).join(" · ");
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
    var spend = ads && ads.totals && ads.connected ? ads.totals.spend : null;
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
        (ads && !ads.connected ? '<button type="button" class="stat stat--big stat--off stat--link" data-go="settings:integrations"><b>Реклама не підключена</b><span>витрати на рекламу Meta</span><div class="sub">Підключити →</div>' :
        '<div class="stat stat--big"><b>' + (spend == null ? "—" : money(spend, cur)) + "</b><span>витрати на рекламу Meta</span>") +
          (mk.srcDays === 90 && spend != null ? '<div class="sub">за 30 днів — Meta віддає не більше</div>' : "") + (ads && !ads.connected ? "</button>" : "</div>") +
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
      (a.dialogsOn === false ? '<p class="notice">Threads вимкнено в «Діалогах» (Налаштування → Діалоги: канали) — авто-відповіді не надсилаються, хоч перемикач і увімкнено.</p>' : "") +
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
      : '<div class="sub">' + esc(c.lang || "") + (c.createdBy === "ai" ? " · текст ШІ" : "") + (c.approvedBy ? " · підтвердив " + esc(c.approvedBy) : "") + "</div>";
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
        chip(d.ai, d.ai ? "коментарі пише ШІ" : "ШІ не підключено — чернеток не буде") + "</p>" +
      (limits.length ? '<div class="notice"><b>Обмеження Threads API:</b><ul>' + limits.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" +
        (L.searchOwnOnly || L.searchBlocked ? '<p>Поки немає дозволу — надсилайте пости самі: вкладка «🔗 Додати пост» або посилання боту в особисті.</p>' : "") + "</div>" : "") +
      autoBox(auto) +
      '<div class="grid-2">' +
      '<form class="box" id="thObsForm"><h3>Налаштування' + (owner ? "" : " · змінює власник") + "</h3>" +
        '<label class="switch full"><input type="checkbox" name="enabled"' + (s.enabled ? " checked" : "") + dis + "> Спостерігач увімкнено — шукає пости на наші теми й готує коментарі</label>" +
        '<div class="grid2">' +
          '<label class="field">Режим<select class="inp" name="mode"' + dis + '><option value="approve"' + (s.mode === "approve" ? " selected" : "") + ">З підтвердженням</option>" +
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
      '<p class="sub">Щогодини ШІ переглядає найкращі відповіді під знайденими постами й записує, <b>чому</b> вони спрацювали. Коментарі пишуться з опорою на ці записи; ' +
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
    return '<article class="cp" data-content="' + esc(p.id) + '" data-status="' + esc(p.status) + '" data-chs="' + esc((p.channels || []).map(function (c) { return CH_NAME[c] || c; }).join(" + ")) + '">' + img +
      '<div class="cp__body">' +
        '<div class="cp__meta"><b>' + C_KIND[p.kind] + '</b> <span class="badge ' + C_TONE[p.status] + '">' + esc(C_STATUS[p.status]) + "</span></div>" +
        '<div class="sub">' + esc(history ? (p.publishedAt ? "вийшло " + when(p.publishedAt) : "") : when(p.scheduledAt)) + " · " + esc((p.channels || []).map(function (c) { return CH_NAME[c] || c; }).join(" + ")) +
          (p.createdBy === "ai" ? " · текст ШІ" : p.createdBy === "template" ? " · шаблон" : "") + "</div>" +
        (links ? '<div class="cp__links">' + links + "</div>" : "") +
        (p.error ? '<p class="cp__err">' + esc(p.error) + "</p>" : "") +
        (p.checkNote && p.checkNote !== "ok" ? '<p class="cp__err">🔎 Перевірка після виходу: ' + esc(p.checkNote) + "</p>" : p.checkNote === "ok" ? '<div class="sub">🔎 Перевірено після виходу — усе збігається</div>' : "") +
        (history ? '<p class="cp__cap">' + esc(p.caption) + "</p>" : '<textarea class="inp cp__cap" rows="5" maxlength="2200" data-cap>' + esc(p.caption) + "</textarea>") +
        ((p.channels || []).indexOf("THREADS") >= 0 && p.threadsCaption != null
          ? (history ? '<p class="cp__cap sub">🧵 ' + esc(p.threadsCaption) + "</p>"
            : '<label class="sub">🧵 Текст для Threads (до 500 символів)' + (p.threadsFormat && p.threadsFormat !== "sell" ? " — корисний пост, лише текст" : "") + '<textarea class="inp cp__cap" rows="3" maxlength="500" data-th-cap>' + esc(p.threadsCaption) + "</textarea></label>")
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
        chip(d.live.ai, d.live.ai ? "тексти пише ШІ" : "тексти за шаблоном (ШІ не підключено)") +
        (s["autopilot.threads"] ? " " + chip(d.live.threads, d.live.threads ? "публікує в Threads" : "Threads не підключено — пост піде лише в CRM") : "") + "</p>" +
      '<div class="grid-2">' +
      '<form class="box" id="apForm"><h3>Налаштування' + (owner ? "" : " · змінює власник") + "</h3>" +
        '<label class="switch full"><input type="checkbox" name="enabled"' + (s["autopilot.enabled"] ? " checked" : "") + dis + "> Автопілот увімкнено — сам готує сторіс і пости на 2 дні вперед</label>" +
        '<div class="grid2">' +
          '<label class="field">Режим<select class="inp" name="mode"' + dis + '><option value="approve"' + (s["autopilot.mode"] === "approve" ? " selected" : "") + ">З підтвердженням</option>" +
            '<option value="auto"' + (s["autopilot.mode"] === "auto" ? " selected" : "") + ">Повністю сам</option></select></label>" +
          '<label class="field">Сторіс на день<input class="inp inp--num" type="number" min="0" max="10" name="spd" value="' + s["autopilot.storiesPerDay"] + '"' + dis + "></label>" +
          '<label class="field">Постів на тиждень<input class="inp inp--num" type="number" min="0" max="21" name="ppw" value="' + s["autopilot.postsPerWeek"] + '"' + dis + "></label>" +
          '<label class="field">Публікувати з … до …<span class="hours">' + hours("from", s["autopilot.hourFrom"], true) + "<span>—</span>" + hours("to", s["autopilot.hourTo"], false) + "</span></label>" +
        "</div>" +
        '<div class="row-inline">' + ch("INSTAGRAM") + ch("FACEBOOK") +
          '<label class="switch" title="Лише пости: текст до 500 символів у стилі Threads"><input type="checkbox" name="threads"' + (s["autopilot.threads"] ? " checked" : "") + dis + "> Threads (пости)</label></div>" +
        '<label class="switch full" title="Щодня об 11:00: де поставити лайки, готові коментарі з кнопкою «Скопіювати» і нові коментарі під нашими постами"><input type="checkbox" name="tasks"' + (s["autopilot.tasks"] ? " checked" : "") + dis + "> Завдання дня в Telegram: лайки й коментарі</label>" +
        '<label class="field">Вказівки для ШІ: тон, акції, про що писати' +
          '<textarea class="inp" name="notes" rows="3" maxlength="2000"' + dis + ' placeholder="Напр.: до неділі −10% на Quencher 40oz; більше про IceFlow; без слова «дешево».">' + esc(s["autopilot.notes"]) + "</textarea></label>" +
        (owner ? '<button class="btn btn--primary btn--sm" type="submit">Зберегти</button>' : "") +
      "</form>" +
      '<section class="box"><h3>Згенерувати зараз</h3>' +
        '<p class="sub">ШІ візьме товар (акції й хіти — першими), напише текст і зробить картинку. Публікація з\'явиться в черзі нижче й чекатиме вашого «Підтвердити».</p>' +
        '<label class="field">Товар<select class="inp" id="genSku"><option value="">Автоматично</option></select></label>' +
        '<details class="gen-own"' + (mk.genMedia ? " open" : "") + '><summary>Свій текст / фото з медіатеки</summary>' +
          '<label class="field">Свій підпис (ШІ не переписує)<textarea class="inp" id="genText" rows="3" maxlength="2200" placeholder="Ваш текст поста. Порожньо — текст напише ШІ."></textarea></label>' +
          '<label class="field">Фото з медіатеки (№)<input class="inp inp--num" id="genMedia" value="' + esc(mk.genMedia || "") + '" placeholder="напр. 12 — див. «Медіа»"></label>' +
          '<label class="switch"><input type="checkbox" id="genThreads"> Лише Threads (без фото — пост лише з текстом)</label>' +
        "</details>" +
        '<div class="row-inline" data-write><button class="btn btn--primary btn--sm" data-gen="STORY">+ Сторіс</button><button class="btn btn--primary btn--sm" data-gen="POST">+ Пост</button></div>' +
        '<p class="sub">Сторіс 1080×1920, пост 1080×1350.</p>' +
        '<p class="sub">' + (s["autopilot.mode"] === "auto"
          ? "Режим «Повністю сам»: автопілот публікує без запитань, кнопки підтвердження в Telegram не надсилає."
          : "Кнопки ✅ / 🔄 / ❌ для публікацій автопілота приходять у Telegram-групи з галочкою «Контент» (якщо таких немає — адмінам в особисті; у Posta — ніколи).") + "</p>" +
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
      if (!confirm("Зупинити все в Threads? Спостерігач, авто-відповіді під нашими постами і пости автопілота в Threads вимкнуться — нічого не публікуватиметься в Threads, доки власник не ввімкне знову.")) return;
      api("/threads/observer/stop", { method: "POST" }).then(function (r) { toast("Зупинено: спостерігач, авто-відповіді й пости автопілота в Threads" + (r && r.posts ? " (прибрано з черги: " + r.posts + ")" : "")); loadThreads(); }).catch(function (ex) { toast(ex.message, true); });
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
        if (!cur.trim() && card.dataset.status === "SCHEDULED") {
          // Уже підтверджений пост без часу не вийшов би ніколи — порожньо означає «зараз».
          if (!confirm(i18("Публікацію вже підтверджено. Без часу вона вийде за кілька хвилин:") + " " + card.dataset.chs + ". " + i18("Продовжити?"))) return;
          iso = new Date().toISOString();
        } else if (cur.trim()) {
          var d = new Date(cur.trim().replace(" ", "T"));
          if (isNaN(d)) { toast("Не зрозумів дату", true); return; }
          iso = d.toISOString();
        }
        return api("/marketing/content/" + cid, { method: "PATCH", body: { scheduledAt: iso } }).then(done("Час змінено")).catch(fail);
      }
      if (act === "publish" && !confirm(i18("Опублікувати зараз для всіх?") + "\n" + card.dataset.chs)) return;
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
      "autopilot.tasks": f.tasks.checked,
      "autopilot.notes": f.notes.value,
    } }).then(function () { toast("Збережено"); setTimeout(loadAutopilot, f.enabled.checked ? 1500 : 0); }).catch(function (ex) { toast(ex.message, true); });
  });

  // ── Мова й оформлення: сегментовані перемикачі (вхід, «Ще», Налаштування, аркуш облікового запису) ──
  function savePrefs(p) {
    if (I18N) I18N.applyPrefs(p, true);
    if (token() && !$("#app").hidden) api("/me/prefs", { method: "PATCH", body: p }).catch(function () { /* збережено локально */ });
    // Мова змінює підписи, згенеровані кодом, — перемальовуємо поточний екран; тема — лише CSS.
    if (!$("#app").hidden && p.lang) showTab(state.tab);
    syncPrefSegs();
  }
  function syncPrefSegs() { if (I18N && I18N.sync) I18N.sync(); }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-pref-seg] [data-pref-val]");
    if (!b) return;
    var kind = b.closest("[data-pref-seg]").dataset.prefSeg;
    var cur = I18N ? (I18N.pref ? I18N.pref(kind) : kind === "lang" ? I18N.lang() : I18N.theme() || "") : "";
    if (b.dataset.prefVal === cur) return;
    var p = {};
    p[kind] = b.dataset.prefVal || null;
    savePrefs(p);
  });
  // ── Етап 9: «Товари» → «Склад» / «Інвентаризація» ─────────
  var wh = { view: "catalog", data: null, filter: "all", inv: null, invList: [] };
  var PROD_VIEW = { catalog: "Каталог", stock: "Склад", inventory: "Інвентаризація", waitlist: "Лист очікування" };
  var PROD_TITLE = { catalog: "Товари", stock: "Склад", inventory: "Інвентаризація", waitlist: "Лист очікування" };
  var WH_FILTER = { all: "Усі", low: "Мало", reorder: "Дозамовити", untracked: "Без обліку" };
  var INV_STATUS = { OPEN: "Відкрита", CLOSED: "Закрита", CANCELLED: "Скасована" };
  var INV_SOURCE = { monthly: "щомісячна", manual: "вручну" };
  function renderProdSub() {
    $("#prodSub").innerHTML = Object.keys(PROD_VIEW).map(function (k) {
      var on = wh.view === k;
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-pview="' + k + '">' + esc(PROD_VIEW[k]) + "</button>";
    }).join("");
    $("#prodTitle").textContent = PROD_TITLE[wh.view] || "Товари";
    $("#newProduct").hidden = wh.view !== "catalog";
    $("#prodCatalog").hidden = wh.view !== "catalog";
    $("#prodWarehouse").hidden = wh.view === "catalog";
    markNav();
    setNavTitle();
  }
  $("#prodSub").addEventListener("click", function (e) {
    var b = e.target.closest("[data-pview]");
    if (!b) return;
    wh.view = b.dataset.pview;
    window.scrollTo(0, 0);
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
    var base = prod.imageBase ? null : api("/products?filter=all").then(function (x) { prod.imageBase = x.imageBase || ""; }).catch(function () {});
    return Promise.all([api("/warehouse"), base]).then(function (r) { wh.data = r[0]; renderStock(); }).catch(function (e) { toast(e.message, true); });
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
      var on = wh.filter === k;
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-whf="' + k + '">' + esc(WH_FILTER[k]) + "</button>";
    }).join("");
    var rows = whRows().map(function (p) {
      var avail = p.available == null ? "—" : num(p.available);
      var sub = [p.sku, p.reservedQty ? "резерв " + num(p.reservedQty) : "", p.sold30 ? "продано " + num(p.sold30) + " за 30 дн" : "", p.daysLeft != null ? "вистачить на " + p.daysLeft + " дн" : ""].filter(Boolean).join(" · ");
      return '<button type="button" class="cell cell--thumb' + (p.isActive ? "" : " is-off") + '" data-wh="' + esc(p.id) + '">' + img(p) +
        '<span class="cell__body"><span class="cell__title">' + esc(p.name) + "</span>" +
        '<span class="cell__sub">' + esc(sub) + "</span>" +
        ((p.low || p.suggest) ? '<span class="cell__tags">' + (p.low ? '<span class="tag tag--warn">мало</span> ' : "") + (p.suggest ? '<span class="tag' + (p.urgent ? " tag--warn" : "") + '">дозамовити ~' + num(p.suggest) + " шт</span>" : "") + "</span>" : "") + "</span>" +
        '<span class="cell__value"><span class="stockq' + (p.low ? " is-low" : "") + '">' + (p.stockQty == null ? '<span class="sub">облік не ведеться</span>' : "<b>" + avail + '</b><span class="sub">вільно</span>') + "</span></span>" + CHEV + "</button>";
    }).join("");
    $("#prodWarehouse").innerHTML = hintsHtml(d.startHints) +
      '<div class="stats">' + kpi(num(T.units), "шт на складі") + kpi(num(T.reserved), "у резерві під замовлення") +
        kpi(uah(T.value), "вартість складу") + kpi(num(T.low), "мало на складі") + kpi(num(T.toReorder), "варто дозамовити") + "</div>" +
      (d.openInventory ? group("", cell({ icon: "calc", tone: "teal", title: "Відкрита інвентаризація " + d.openInventory.period, sub: "пораховано " + num(d.openInventory.counted) + " з " + num(d.openInventory.total), attrs: ' data-pview="inventory"' })) : "") +
      '<div class="toolbar"><div class="seg seg--fill" role="group" aria-label="Фільтр складу">' + pills + '</div><button type="button" class="btn btn--sm btn--ghost" data-wh-log>Журнал руху</button></div>' +
      (rows ? '<div class="list-inset">' + rows + "</div>" : '<div class="empty"><div class="empty__icon">' + icon("stock", "ico--xl") + "</div><p>Нічого не знайдено.</p></div>") +
      '<p class="group__f">Вільно = на складі − резерв. Нове замовлення резервує товар, скасування знімає резерв, відправка (ТТН) списує, «Повернення» повертає на склад. ' +
      "«Дозамовити» — запас на 30 днів продажів + 7 днів на поставку. Поріг «мало» — сповіщення адмінам в особисті.</p>";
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
    openPanel(head(p.name) +
      '<div class="sheet__hero">' + img(p, "thumb--lg") + '<div class="sub mono">' + esc(p.sku) + "</div></div>" +
      group("Зараз",
        kvRow("На складі", p.stockQty == null ? "облік не ведеться" : "<b>" + esc(p.stockQty) + "</b> шт") +
        kvRow("У резерві", esc(p.reservedQty) + " шт") +
        kvRow("Вільно", p.available == null ? "—" : "<b>" + esc(p.available) + "</b> шт") +
        (p.daysLeft != null ? kvRow("Вистачить на", esc(p.daysLeft) + " дн") : "") +
        (p.suggest ? kvRow("Дозамовити", "~" + num(p.suggest) + " шт") : "")) +
      '<form id="whAdjForm" data-id="' + esc(p.id) + '" data-write>' +
        group("Змінити залишок",
          '<label class="cell cell--input"><span class="cell__label">Дія</span><select name="mode"><option value="delta">Додати / списати (±)</option><option value="set">Встановити точний залишок</option>' +
            (p.stockQty != null ? '<option value="off">Не вести облік</option>' : "") + "</select></label>" +
          '<div class="cell cell--static"><span class="cell__body"><span class="cell__title">Кількість, шт</span></span>' + stepper("qty", "", ' step="1" placeholder="0" aria-label="Кількість, шт"') + "</div>" +
          '<label class="cell cell--input"><span class="cell__label">Причина</span><input name="reason" required minlength="3" maxlength="300" placeholder="Напр.: прихід від постачальника, брак"></label>',
          "Причина обов'язкова — вона потрапляє в журнал складу.") +
        '<div class="row-inline"><button class="btn btn--primary btn--block" type="submit">Зберегти залишок</button></div>' +
      "</form>" +
      group("Поріг «мало»",
        '<div class="cell cell--static"><span class="cell__body"><span class="cell__title">Сповістити, коли вільно ≤</span><span class="cell__sub">Порожньо — без сповіщень</span></span>' +
          stepper("threshold", p.lowStockThreshold, ' min="0" placeholder="—" data-wh-th="' + esc(p.id) + '" aria-label="Поріг «мало»"' + (canWrite() ? "" : " disabled")) + "</div>") +
      '<h2 class="group__h">Історія</h2><div id="whHist" class="box"><p class="sub">Завантажую…</p></div>');
    api("/warehouse/movements?productId=" + encodeURIComponent(p.id) + "&limit=100").then(function (d) {
      var box = $("#whHist");
      if (box) box.innerHTML = movementsHtml(d.items, d.labels);
    }).catch(function (ex) { toast(ex.message, true); });
  }
  var whThTimer;
  $("#drawer").addEventListener("change", function (e) {
    var id = e.target.dataset && e.target.dataset.whTh;
    if (!id) return;
    clearTimeout(whThTimer);
    var raw = e.target.value.trim();
    whThTimer = setTimeout(function () {
      api("/warehouse/products/" + id, { method: "PATCH", body: { lowStockThreshold: raw === "" ? null : Math.max(0, Math.round(Number(raw))) } })
        .then(function () { toast("Поріг збережено"); loadStock(); }).catch(function (ex) { toast(ex.message, true); });
    }, 500);
  });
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
    if (tr) {
      var p = whProduct(tr.dataset.wh);
      if (p) openStockPanel(p);
    }
  });
  $("#prodWarehouse").addEventListener("change", function (e) {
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
    // Аудит 22.12.2026: подвійне натискання «Зберегти» додавало +N двічі — кнопку блокуємо до відповіді сервера.
    var form = e.target;
    if (form.dataset.busy === "1") return;
    form.dataset.busy = "1";
    var btn = form.querySelector('button[type="submit"], button:not([type])');
    if (btn) btn.disabled = true;
    api("/warehouse/products/" + form.dataset.id + "/adjust", { method: "POST", body: body }).then(function (d) {
      toast("Залишок збережено: " + d.product.name);
      closeDrawer();
      loadStock();
    }).catch(function (ex) {
      form.dataset.busy = "";
      if (btn) btn.disabled = false;
      toast(ex.message, true);
    });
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
  // ── Фінанси (лише власник) ─────────────────────────────────
  // Усі цифри — із сервера (/finance). Якщо даних бракує, показуємо ЩО саме бракує, а не цифру.
  var fin = { preset: "month", from: "", to: "", data: null, cats: [], costs: null, exp: null, costFilter: false, costQ: "" };
  var FIN_PRESETS = [["month", "Цей місяць"], ["prev", "Минулий місяць"], ["7", "7 днів"], ["30", "30 днів"], ["90", "90 днів"], ["custom", "Свій період"]];
  function kyivToday() { return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" }); }
  function dayAdd(d, n) { var t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function finRange() {
    var today = kyivToday();
    if (fin.preset === "custom" && fin.from && fin.to) return { from: fin.from, to: fin.to };
    if (fin.preset === "prev") { var end = dayAdd(today.slice(0, 8) + "01", -1); return { from: end.slice(0, 8) + "01", to: end }; }
    if (/^\d+$/.test(fin.preset)) return { from: dayAdd(today, -(Number(fin.preset) - 1)), to: today };
    return { from: today.slice(0, 8) + "01", to: today };
  }
  function shortDay(d) { return d.slice(8, 10) + "." + d.slice(5, 7); }
  function loadFinance() {
    var r = finRange(); fin.from = r.from; fin.to = r.to;
    var qs = "?from=" + r.from + "&to=" + r.to;
    if (!fin.data) $("#finBody").innerHTML = '<p class="sub">Рахую фінанси…</p>';
    return Promise.all([api("/finance" + qs), api("/finance/expenses" + qs), api("/finance/costs")]).then(function (x) {
      fin.data = x[0].report; fin.cats = x[0].categories; fin.exp = x[1].items; fin.costs = x[2].items;
      renderFinance();
    }).catch(function (e) { $("#finBody").innerHTML = '<p class="sub">' + esc(e.message) + "</p>"; });
  }
  function fcard(label, value, foot, hint, cls) {
    return '<div class="kc kc--static' + (cls ? " " + cls : "") + '" title="' + esc(hint || "") + '"><span class="kc__label">' + esc(label) + "</span>" +
      '<b class="kc__value num">' + esc(value) + '</b><span class="kc__foot">' + (foot || "") + "</span></div>";
  }
  function note(t) { return '<span class="kc__prev">' + esc(t) + "</span>"; }
  function catLabel(k) { var c = fin.cats.find(function (x) { return x.key === k; }); return c ? c.label : k; }
  function finChart(series) {
    if (!series.length) return '<p class="sub">Немає даних.</p>';
    var W = 640, H = 180, B = 22, T = 10, n = series.length, colW = W / n, bw = Math.max(2, Math.min(14, colW / 2 - 2));
    var max = Math.max.apply(null, series.map(function (s) { return Math.max(s.revenue, s.expenses); }).concat([1]));
    var every = Math.max(1, Math.ceil(n / 8));
    var bars = series.map(function (s, i) {
      var x = i * colW + colW / 2, hr = (H - T - B) * s.revenue / max, he = (H - T - B) * s.expenses / max;
      return '<g class="ch__col"><title>' + esc(shortDay(s.day) + ": виручка " + uah(s.revenue) + " · витрати " + uah(s.expenses) + " · надійшло " + uah(s.inflow)) + "</title>" +
        '<rect x="' + (i * colW).toFixed(1) + '" y="0" width="' + colW.toFixed(1) + '" height="' + (H - B) + '" class="fch__hit"/>' +
        '<rect class="fch__rev" x="' + (x - bw - 1).toFixed(1) + '" y="' + (H - B - hr).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hr.toFixed(1) + '"/>' +
        '<rect class="fch__exp" x="' + (x + 1).toFixed(1) + '" y="' + (H - B - he).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + he.toFixed(1) + '"/>' +
        (i % every === 0 || i === n - 1 ? '<text x="' + x.toFixed(1) + '" y="' + (H - 6) + '">' + esc(shortDay(s.day)) + "</text>" : "") + "</g>";
    }).join("");
    return '<div class="ch"><span class="ch__max num">' + esc(uah(max)) + '</span><svg class="ch__svg" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Виручка і витрати по днях">' +
      '<line class="ch__base" x1="0" x2="' + W + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>' + bars + "</svg>" +
      '<div class="fch__legend"><span><i class="fch__rev"></i>Виручка (отримані)</span><span><i class="fch__exp"></i>Витрати</span></div></div>';
  }
  function renderFinance() {
    var d = fin.data, c = d.cogs, ex = d.expenses;
    var seg = '<div class="seg fin-seg" role="group" aria-label="Період">' + FIN_PRESETS.map(function (p) {
      var on = fin.preset === p[0];
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-fin-preset="' + p[0] + '">' + esc(p[1]) + "</button>";
    }).join("") + "</div>" +
      (fin.preset === "custom" ? '<form class="fin-range" id="finRange"><input class="inp inp--sm" type="date" name="from" value="' + esc(d.from) + '" max="' + kyivToday() + '" aria-label="Від">' +
        '<span>—</span><input class="inp inp--sm" type="date" name="to" value="' + esc(d.to) + '" max="' + kyivToday() + '" aria-label="До"><button class="btn btn--sm">Показати</button></form>' : "") +
      '<span class="sub">' + esc(shortDay(d.from) + "." + d.from.slice(0, 4) + " — " + shortDay(d.to) + "." + d.to.slice(0, 4)) + "</span>";

    var warn = [];
    if (c.missing.length) {
      warn.push("<b>Прибуток не рахується:</b> немає собівартості для " + c.missing.length + " " + plural(c.missing.length, "товару", "товарів", "товарів") +
        " (" + c.missing.reduce(function (s, m) { return s + m.units; }, 0) + " шт отримано за період): " +
        esc(c.missing.slice(0, 6).map(function (m) { return m.name; }).join(", ")) + (c.missing.length > 6 ? "…" : "") +
        ' <button type="button" class="btn btn--sm" data-fin-fill>Вказати собівартість</button>');
    }
    if (ex.ads.other.length) warn.push("<b>Реклама в іншій валюті</b> (" + esc(ex.ads.other.map(function (o) { return num(o.amount, 2) + " " + o.currency; }).join(", ")) + ") — без курсу чистий прибуток не рахуємо.");
    if (c.unitsLate) warn.push(c.unitsLate + " шт пораховано за собівартістю, внесеною пізніше за дату замовлення (оцінка).");
    if (!d.costsSet) warn.push("Собівартість ще не вказана в жодного товару — заповніть таблицю «Собівартість» нижче.");

    var profitCls = d.netProfit == null ? "kc--off" : d.netProfit < 0 ? "kc--warn" : "";
    var html = '<div class="toolbar dh__period fin-bar">' + seg + "</div>" +
      (warn.length ? '<div class="fin-warn">' + warn.map(function (w) { return "<p>" + w + "</p>"; }).join("") + "</div>" : "") +
      '<h3 class="fin-h">Прибуток</h3><div class="kgrid">' +
        fcard("Виручка", uah(d.revenue.sum), note(d.revenue.orders + " отриманих замовл."), "Замовлення, які клієнт отримав за період (статус «Отримано»). Від неї рахується прибуток.") +
        fcard("Собівартість", c.missing.length ? "—" : uah(c.known), note(c.missing.length ? "бракує даних" : c.unitsKnown + " шт"), "Кількість × закупівельна ціна, що діяла на дату замовлення.", c.missing.length ? "kc--off" : "") +
        fcard("Валовий прибуток", d.grossProfit == null ? "—" : uah(d.grossProfit), note(d.grossProfit == null ? "потрібна собівартість" : d.grossMargin == null ? "немає виручки" : "маржа " + num(d.grossMargin, 1) + " %"), "Виручка − собівартість.", d.grossProfit == null ? "kc--off" : "") +
        fcard("Витрати", uah(ex.profitTotal), note(ex.ads.uah ? "з них Meta Ads " + uah(ex.ads.uah) : "внесені вручну"), "Витрати, що зменшують прибуток: внесені вручну + Meta Ads. Закупівля товару й повернення коштів сюди не входять.") +
        fcard("Чистий прибуток", d.netProfit == null ? "—" : uah(d.netProfit), note(d.netProfit == null ? "не вистачає даних" : "валовий − витрати"), "Валовий прибуток − витрати. Не рахується, якщо бракує собівартості чи курсу валюти.", profitCls) +
        fcard("Рентабельність", d.margin == null ? "—" : num(d.margin, 1) + " %", note("чистий прибуток ÷ виручка"), "Скільки копійок прибутку з кожної гривні виручки.", d.margin == null ? "kc--off" : "") +
      "</div>" +
      '<h3 class="fin-h">Гроші</h3><div class="kgrid">' +
        fcard("Надійшло", uah(d.cash.inflow), note("передопл. " + uah(d.cash.prepay) + " · наложка " + uah(d.cash.cod) + (d.cash.full ? " · повна оплата " + uah(d.cash.full) : "")), "Гроші за замовленнями: передоплата — на дату замовлення, наложка — коли посилку отримано. Одна оплата рахується один раз.") +
        fcard("Витрачено", uah(d.cash.outflow), note("усі витрати, із закупівлею"), "Усі внесені витрати (включно із закупівлею товару й поверненнями) + Meta Ads.") +
        fcard("Рух коштів", uah(d.cash.net), note("надійшло − витрачено"), "Скільки грошей додалось (або зменшилось) за період.", d.cash.net < 0 ? "kc--warn" : "") +
        fcard("Очікуємо наложку", uah(d.receivables.sum), note(d.receivables.orders + " " + plural(d.receivables.orders, "посилка в дорозі", "посилки в дорозі", "посилок у дорозі")), "Наложка за відправленими, ще не отриманими посилками (зараз, не за період).") +
        fcard("Чекають оплати", uah(d.awaitingPayment.sum), note(d.awaitingPayment.orders + " замовл. з передоплатою"), "Нові й підтверджені замовлення з повною передоплатою, які ще не сплачені.") +
        fcard("Оборот замовлень", uah(d.turnover.sum), note(d.turnover.orders + " замовл. · відмови " + d.returns.orders), "Усі замовлення, створені за період, без скасованих, відмов і повернень (як на «Огляді»). Це ще не гроші.") +
      "</div>" +
      '<div class="dgrid"><section class="box dgrid__wide"><div class="box__h"><h3>По днях</h3><span class="sub">виручка й витрати</span></div>' + finChart(d.series) + "</section>" +
        '<section class="box"><div class="box__h"><h3>Витрати за категоріями</h3></div>' + expCats(d) + "</section></div>" +
      expensesBox() + costsBox() +
      '<details class="box fin-how"><summary>Як рахуються цифри</summary><ul>' +
        "<li><b>Виручка</b> — лише отримані клієнтом замовлення, за датою отримання. Скасовані, відмови й повернення — не виручка.</li>" +
        "<li><b>Собівартість</b> — ціна закупівлі, що діяла на дату замовлення. Зміна ціни не переписує минулі місяці.</li>" +
        "<li><b>Витрати</b> — те, що ви внесли, плюс Meta Ads. «Закупівля товару» і «Повернення коштів» — лише рух грошей: у прибутку товар уже врахований через собівартість.</li>" +
        "<li><b>Надійшло</b> — передоплата на дату замовлення, наложка — у день отримання посилки. Повернення передоплати після відмови внесіть витратою «Повернення коштів».</li>" +
        "<li>Гроші — цілі гривні; реклама округлюється до гривні. Якщо даних бракує, CRM показує «—» і пише, чого саме бракує.</li>" +
      "</ul></details>";
    $("#finBody").innerHTML = html;
  }
  function expCats(d) {
    var rows = d.expenses.byCategory.map(function (c) { return [c.label + (c.profit ? "" : " *"), c.amount]; });
    if (d.expenses.ads.uah) rows.unshift(["Meta Ads (автоматично)", d.expenses.ads.uah]);
    if (!rows.length) return '<p class="sub">Витрат за період немає.</p>';
    var max = Math.max.apply(null, rows.map(function (r) { return r[1]; }));
    return rows.map(function (r) {
      return '<div class="hbar"><span>' + esc(r[0]) + '</span><i><u style="width:' + Math.round((r[1] / max) * 100) + '%"></u></i><b class="num">' + esc(uah(r[1])) + "</b></div>";
    }).join("") + (d.expenses.byCategory.some(function (c) { return !c.profit; }) ? '<p class="sub">* лише гроші, не зменшує прибуток</p>' : "");
  }
  function expensesBox() {
    var opts = fin.cats.map(function (c) { return '<option value="' + c.key + '">' + esc(c.label) + "</option>"; }).join("");
    var rows = fin.exp.map(function (e) {
      return "<tr><td data-l=\"Дата\">" + esc(shortDay(e.day)) + '</td><td data-l="Категорія">' + esc(catLabel(e.category)) + '</td><td data-l="Сума" class="num">' + esc(uah(e.amount)) +
        '</td><td data-l="Коментар">' + esc(e.note || "—") + '</td><td class="tr-act"><button type="button" class="btn btn--sm btn--ghost btn--danger" data-exp-del="' + esc(e.id) + '" title="Видалити витрату">' + icon("trash") + "</button></td></tr>";
    }).join("");
    return '<section class="box" id="finExpenses"><div class="box__h"><h3>Витрати</h3><span class="sub">' + fin.exp.length + " за період</span></div>" +
      '<form id="expForm" class="fin-form">' +
        '<label class="field">Дата<input class="inp" type="date" name="day" required value="' + esc(kyivToday()) + '" max="' + esc(kyivToday()) + '"></label>' +
        '<label class="field">Категорія<select class="inp" name="category" required>' + opts + "</select></label>" +
        '<label class="field">Сума, ₴<input class="inp" type="number" name="amount" min="1" step="1" required inputmode="numeric"></label>' +
        '<label class="field fin-form__note">Коментар<input class="inp" name="note" maxlength="300" placeholder="напр. реклама у блогера"></label>' +
        '<button class="btn btn--primary">Додати витрату</button></form>' +
      (rows ? '<table class="table"><thead><tr><th>Дата</th><th>Категорія</th><th>Сума</th><th>Коментар</th><th></th></tr></thead><tbody>' + rows + "</tbody></table>" : '<p class="sub">Витрат за період ще немає.</p>') +
      "</section>";
  }
  function costRows() {
    var q = fin.costQ.toLowerCase();
    return fin.costs.filter(function (p) {
      if (fin.costFilter && p.cost != null) return false;
      return !q || (p.name + " " + p.sku + " " + (p.color || "")).toLowerCase().indexOf(q) >= 0;
    });
  }
  function costTable() {
    var rows = costRows();
    if (!rows.length) return '<p class="sub">Нічого не знайдено.</p>';
    return '<table class="table"><thead><tr><th>Товар</th><th>Ціна</th><th>Собівартість, ₴</th><th>Націнка</th><th>Маржа</th></tr></thead><tbody>' +
      rows.map(function (p) {
        return "<tr" + (p.cost == null ? ' class="is-short"' : "") + '><td data-l="Товар">' + esc(p.name) + '<div class="sub">' + esc([p.volume, p.color, p.sku].filter(Boolean).join(" · ")) + (p.isActive ? "" : " · прихований") + "</div></td>" +
          '<td data-l="Ціна" class="num">' + esc(uah(p.price)) + "</td>" +
          '<td data-l="Собівартість"><input class="inp inp--sm fin-cost" type="number" min="0" step="1" inputmode="numeric" data-cost-sku="' + esc(p.sku) + '" value="' + (p.cost == null ? "" : p.cost) + '" placeholder="не вказано" aria-label="Собівартість ' + esc(p.name) + '"></td>' +
          '<td data-l="Націнка" class="num">' + (p.markup == null ? "—" : esc(num(p.markup, 1) + " %")) + "</td>" +
          '<td data-l="Маржа" class="num">' + (p.margin == null ? "—" : esc(num(p.margin, 1) + " %")) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function costsBox() {
    var missing = fin.costs.filter(function (p) { return p.cost == null && p.isActive; }).length;
    return '<section class="box" id="finCosts"><div class="box__h"><h3>Собівартість товарів</h3><span class="sub">' +
      (missing ? esc("без собівартості: " + missing) : "усі активні товари заповнено") + "</span></div>" +
      '<p class="sub">Ціна закупівлі за 1 шт. Видно лише власнику. Нова ціна діє з моменту збереження — минулі замовлення рахуються за старою. ' +
      "Збереження — коли виходите з поля (або Enter).</p>" +
      '<div class="fin-form"><input class="inp" id="costQ" placeholder="Пошук товару" value="' + esc(fin.costQ) + '">' +
      '<label class="fin-chk"><input type="checkbox" id="costMissing"' + (fin.costFilter ? " checked" : "") + "> лише без собівартості</label></div>" +
      '<div id="costTable">' + costTable() + "</div></section>";
  }
  function saveCost(inp) {
    var raw = inp.value.trim();
    var p = fin.costs.find(function (x) { return x.sku === inp.dataset.costSku; });
    if (!p || raw === "" || Number(raw) === p.cost) return;
    var v = Number(raw);
    if (!Number.isInteger(v) || v < 0) { toast("Собівартість — ціле число гривень", true); inp.value = p.cost == null ? "" : p.cost; return; }
    if (v >= p.price && !confirm("Собівартість " + uah(v) + " не менша за ціну продажу " + uah(p.price) + ". Зберегти?")) { inp.value = p.cost == null ? "" : p.cost; return; }
    inp.disabled = true;
    api("/finance/costs/" + encodeURIComponent(p.sku), { method: "PUT", body: { cost: v } }).then(function () {
      toast("Собівартість збережено: " + p.name);
      return loadFinance();
    }).catch(function (e) { toast(e.message, true); inp.disabled = false; });
  }
  var finEl = $("#finBody");
  finEl.addEventListener("click", function (e) {
    var b = e.target.closest("[data-fin-preset]");
    if (b) {
      fin.preset = b.dataset.finPreset;
      try { localStorage.setItem("stanley_crm_fin", fin.preset); } catch (x) { /* private mode */ }
      if (fin.preset === "custom") { fin.from = fin.data.from; fin.to = fin.data.to; renderFinance(); return; }
      loadFinance(); return;
    }
    if (e.target.closest("[data-fin-fill]")) {
      fin.costFilter = true;
      $("#costMissing").checked = true; $("#costTable").innerHTML = costTable();
      $("#finCosts").scrollIntoView({ behavior: "smooth", block: "start" });
      var first = $("#costTable .fin-cost"); if (first) setTimeout(function () { first.focus(); }, 400);
      return;
    }
    var del = e.target.closest("[data-exp-del]");
    if (del) {
      var x = fin.exp.find(function (it) { return it.id === del.dataset.expDel; });
      if (!x || !confirm("Видалити витрату " + uah(x.amount) + " («" + catLabel(x.category) + "», " + shortDay(x.day) + ")?")) return;
      del.disabled = true;
      api("/finance/expenses/" + x.id, { method: "DELETE" }).then(function () { toast("Витрату видалено"); loadFinance(); })
        .catch(function (er) { toast(er.message, true); del.disabled = false; });
    }
  });
  finEl.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target;
    if (f.id === "finRange") {
      if (!f.from.value || !f.to.value || f.from.value > f.to.value) { toast("Перевірте дати періоду", true); return; }
      fin.from = f.from.value; fin.to = f.to.value; loadFinance(); return;
    }
    if (f.id === "expForm") {
      var amount = Number(f.amount.value);
      if (!Number.isInteger(amount) || amount < 1) { toast("Сума — ціле число гривень, більше 0", true); return; }
      var btn = f.querySelector("button"); btn.disabled = true;
      api("/finance/expenses", { method: "POST", body: { day: f.day.value, category: f.category.value, amount: amount, note: f.note.value.trim() } })
        .then(function () { toast("Витрату додано"); return loadFinance(); })
        .catch(function (er) { toast(er.message, true); btn.disabled = false; });
    }
  });
  finEl.addEventListener("change", function (e) {
    if (e.target.matches(".fin-cost")) saveCost(e.target);
    if (e.target.id === "costMissing") { fin.costFilter = e.target.checked; $("#costTable").innerHTML = costTable(); }
  });
  finEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target.matches(".fin-cost")) { e.preventDefault(); e.target.blur(); }
  });
  finEl.addEventListener("input", function (e) {
    if (e.target.id === "costQ") { fin.costQ = e.target.value; $("#costTable").innerHTML = costTable(); }
  });
  try { var savedFin = localStorage.getItem("stanley_crm_fin"); if (savedFin && savedFin !== "custom" && FIN_PRESETS.some(function (p) { return p[0] === savedFin; })) fin.preset = savedFin; } catch (e) { /* private mode */ }

  // ── Соцмережі: стан підключень і ручні звернення (власник і менеджери) ──
  // Статус «Працює» — лише за доказом із бази (сервер), не за наявністю ключа.
  var soc = { caps: null, form: { platform: "INSTAGRAM", kind: "dm" }, preview: null, choice: "auto", last: null };
  var SOC_PLATFORM = { INSTAGRAM: ["Instagram", "instagram"], FACEBOOK: ["Facebook", "facebook"], THREADS: ["Threads", "threads"] };
  var SOC_KIND = { dm: "Повідомлення", comment: "Коментар", mention: "Згадка" };
  var SOC_FEATURE = { messages: "Вхідні повідомлення", replies: "Відповіді клієнту", comments: "Коментарі", publishing: "Публікації", history: "Історія", analytics: "Статистика" };
  var SOC_STATUS = {
    AVAILABLE: ["Працює", "ok"], LIMITED: ["Обмежено", "warn"], USER_ASSISTED: ["Вручну", "info"], IMPORT_ONLY: ["Лише імпорт", "info"],
    EXPERIMENTAL: ["Експеримент", "warn"], UNAVAILABLE: ["Недоступно", "bad"], DISABLED: ["Вимкнено", ""],
  };
  function socTag(st) { var m = SOC_STATUS[st] || [st, ""]; return '<span class="tag' + (m[1] ? " tag--" + m[1] : "") + '">' + esc(m[0]) + "</span>"; }
  function socDate(iso) { return iso ? new Date(iso).toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"; }
  function loadSocial() {
    loadSb();
    if (!soc.caps) $("#socBody").innerHTML = '<p class="sub">' + esc(t("common.loading")) + "</p>";
    renderSocial();
    return api("/social/capabilities").then(function (d) { soc.caps = d; $("#socCaps").innerHTML = socCaps(); })
      .catch(function (e) { var el = $("#socCaps"); if (el) el.innerHTML = '<p class="sub">' + esc(e.message) + "</p>"; });
  }
  function socCaps() {
    if (!soc.caps) return '<p class="sub">' + esc(t("common.loading")) + "</p>";
    return soc.caps.platforms.map(function (p) {
      return '<div class="box soc-pl"><h3 class="fin-h">' + icon(SOC_PLATFORM[p.platform][1]) + " " + esc(SOC_PLATFORM[p.platform][0]) + " " + socTag(p.summary) + "</h3>" +
        '<table class="table soc-caps"><thead><tr><th>Можливість</th><th>Стан</th><th>Як</th><th>Пояснення</th><th>Підтверджено</th></tr></thead><tbody>' +
        p.rows.map(function (r) {
          return '<tr><td data-l="Можливість">' + esc(SOC_FEATURE[r.feature] || r.feature) + '</td><td data-l="Стан">' + socTag(r.status) + "</td>" +
            '<td data-l="Як">' + esc(r.method) + '</td><td data-l="Пояснення">' + esc(r.reason) + (r.lastError ? '<div class="sub neg">' + esc(r.lastError) + "</div>" : "") + "</td>" +
            '<td data-l="Підтверджено">' + esc(socDate(r.confirmedAt)) + "</td></tr>";
        }).join("") + "</tbody></table></div>";
    }).join("") + '<p class="sub">Перевірено: ' + esc(socDate(soc.caps.checkedAt)) + ". «Працює» — лише коли за останні 30 днів реально прийшло або пішло повідомлення.</p>";
  }
  function socSeg(name, map, cur) {
    return '<div class="seg" role="group" data-soc-seg="' + name + '">' + Object.keys(map).map(function (k) {
      return '<button type="button" data-soc-val="' + k + '"' + (k === cur ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + ">" + esc(Array.isArray(map[k]) ? map[k][0] : map[k]) + "</button>";
    }).join("") + "</div>";
  }
  function socCandidates() {
    var pv = soc.preview;
    if (!pv) return "";
    var opts = pv.candidates.map(function (c) {
      return '<label class="soc-cand"><input type="radio" name="socCust" value="' + esc(c.id) + '"' + (soc.choice === c.id ? " checked" : "") + "> <b>" + esc(c.fullName || (c.igLogin ? "@" + c.igLogin : "Клієнт #" + c.id)) + "</b> " +
        '<span class="tag' + (c.score >= 0.9 ? " tag--ok" : " tag--warn") + '">' + Math.round(c.score * 100) + "%</span>" +
        '<span class="sub"> ' + esc([c.phone, c.igLogin ? "@" + c.igLogin : "", c.totalOrders ? "замовлень: " + c.totalOrders : ""].filter(Boolean).join(" · ")) + " — " + esc(c.reasons.join(", ")) + "</span></label>";
    }).join("");
    return '<div class="soc-cands"><p class="sub">' + (pv.existingConversationId ? "Цей нік уже є в «Діалогах» — повідомлення додасться в той самий діалог. " : "") +
      (pv.candidates.length ? "Схожі клієнти:" : "Схожих клієнтів не знайдено.") + "</p>" + opts +
      '<label class="soc-cand"><input type="radio" name="socCust" value="new"' + (soc.choice === "new" ? " checked" : "") + "> Створити нового клієнта</label>" +
      '<label class="soc-cand"><input type="radio" name="socCust" value="none"' + (soc.choice === "none" ? " checked" : "") + "> Без клієнта (прив'язати пізніше)</label></div>";
  }
  function renderSocial() {
    var f = soc.form;
    $("#socBody").innerHTML =
      '<form class="box" id="socForm"><h3 class="fin-h">Додати звернення</h3>' +
      '<p class="sub">Повідомлення, коментар або згадка з Instagram, Facebook чи Threads потрапить у «Діалоги» і прив\'яжеться до клієнта. Нікому нічого не надсилається.</p>' +
      socSeg("platform", SOC_PLATFORM, f.platform) + " " + socSeg("kind", SOC_KIND, f.kind) +
      '<div class="fin-form soc-form">' +
        '<label class="field">' + (f.platform === "FACEBOOK" ? "Ім'я або посилання на профіль" : "Нік або посилання на профіль") + '<input class="inp" name="handle" required maxlength="200" autocomplete="off" spellcheck="false" placeholder="' + (f.platform === "FACEBOOK" ? "Олена Коваль" : "@nickname") + '" value="' + esc(f.handle || "") + '"></label>' +
        '<label class="field">Ім\'я (необовʼязково)<input class="inp" name="name" maxlength="120" autocomplete="off" value="' + esc(f.name || "") + '"></label>' +
        '<label class="field">Телефон (необовʼязково)<input class="inp" name="phone" maxlength="30" autocomplete="off" placeholder="0XXXXXXXXX" value="' + esc(f.phone || "") + '"></label>' +
        '<label class="field soc-url">Посилання на пост / коментар (необовʼязково)<input class="inp" name="url" maxlength="500" autocomplete="off" placeholder="https://www.instagram.com/p/…" value="' + esc(f.url || "") + '"></label>' +
      "</div>" +
      '<label class="field">Текст<textarea class="inp" name="text" rows="3" maxlength="4000" required placeholder="Що написав клієнт">' + esc(f.text || "") + "</textarea></label>" +
      '<div id="socCands">' + socCandidates() + "</div>" +
      '<div class="soc-actions"><button class="btn" type="button" data-soc-preview>Знайти клієнта</button> ' +
      '<button class="btn btn--primary" type="submit"' + (soc.preview ? "" : " disabled") + ">Додати в «Діалоги»</button>" +
      (soc.last ? ' <button class="btn btn--ghost" type="button" data-soc-open="' + esc(soc.last) + '">Відкрити діалог</button>' : "") + "</div></form>" +
      '<h2 class="fin-h">Стан підключень</h2><div id="socCaps">' + socCaps() + "</div>";
  }
  function socRead() {
    var el = $("#socForm"); if (!el) return;
    ["handle", "name", "phone", "url", "text"].forEach(function (k) { soc.form[k] = el.elements[k].value; });
  }
  function socBody() {
    var f = soc.form, b = { platform: f.platform, kind: f.kind, handle: (f.handle || "").trim(), text: (f.text || "").trim() };
    ["name", "phone", "url"].forEach(function (k) { if ((f[k] || "").trim()) b[k] = f[k].trim(); });
    return b;
  }
  var socEl = $("#tab-social");
  socEl.addEventListener("click", function (e) {
    var sb = e.target.closest("[data-soc-val]");
    if (sb) {
      socRead();
      soc.form[sb.parentNode.getAttribute("data-soc-seg")] = sb.getAttribute("data-soc-val");
      soc.preview = null; soc.choice = "auto";
      renderSocial(); return;
    }
    if (e.target.closest("[data-soc-preview]")) {
      socRead();
      api("/social/intake/preview", { method: "POST", body: socBody() }).then(function (d) {
        soc.preview = d;
        soc.choice = d.autoLinkId || (d.candidates.length ? "none" : "new");
        $("#socCands").innerHTML = socCandidates();
        $("#socForm").querySelector("[type=submit]").disabled = false;
      }).catch(function (err) { toast(err.message, true); });
      return;
    }
    var op = e.target.closest("[data-soc-open]");
    if (op) { showTab("dialogs"); openDialog(op.getAttribute("data-soc-open")); }
  });
  socEl.addEventListener("change", function (e) {
    if (e.target.name === "socCust") soc.choice = e.target.value;
  });
  socEl.addEventListener("input", function (e) {
    // Змінили дані — попередній пошук клієнта вже не актуальний.
    if (e.target.closest("#socForm") && soc.preview && ["handle", "name", "phone"].indexOf(e.target.name) >= 0) {
      soc.preview = null; soc.choice = "auto";
      $("#socCands").innerHTML = ""; $("#socForm").querySelector("[type=submit]").disabled = true;
    }
  });
  socEl.addEventListener("submit", function (e) {
    if (e.target.id !== "socForm") return;
    e.preventDefault(); socRead();
    var b = socBody(), c = soc.choice;
    b.customer = c === "auto" || c === "new" || c === "none" ? c : { id: c };
    var btn = e.target.querySelector("[type=submit]"); btn.disabled = true;
    api("/social/intake", { method: "POST", body: b }).then(function (d) {
      toast(d.duplicate ? "Це звернення вже є в діалозі" : d.createdCustomer ? "Додано, створено клієнта" : "Додано в «Діалоги»");
      soc.last = d.conversationId;
      soc.form = { platform: soc.form.platform, kind: soc.form.kind };
      soc.preview = null; soc.choice = "auto";
      loadSocial(); loadDialogs();
    }).catch(function (err) { btn.disabled = false; toast(err.message, true); });
  });

  // ── Соцмережі → Підключені акаунти (Social Browser) ─────────
  // Браузер працює на комп'ютері менеджера (помічник). CRM лише ставить команди й показує стан.
  // Паролі вводяться тільки на сайті платформи; CRM їх не бачить.
  var sb = { items: null, helpers: [], open: null, detail: null, pairToken: null, busy: {}, addPlatform: "INSTAGRAM" };
  var SB_ST = {
    NOT_CONNECTED: ["Не підключено", ""], BROWSER_READY: ["Браузер готовий", "info"], LOGIN_REQUIRED: ["Потрібен вхід", "warn"],
    AUTHENTICATED: ["Вхід підтверджено", "ok"], VERIFICATION_REQUIRED: ["Потрібне підтвердження", "warn"], LIMITED: ["Обмежено", "warn"],
    SESSION_EXPIRED: ["Сесія закінчилась", "warn"], DISCONNECTED: ["Відключено", ""], ERROR: ["Помилка", "bad"],
  };
  var SB_SHORT = { home: "Головна", profile: "Профіль", direct: "Direct", reels: "Reels", stories: "Stories", messenger: "Messenger", pages: "Сторінки", activity: "Активність" };
  var SB_SHORTS = { INSTAGRAM: ["home", "profile", "direct", "reels", "stories", "activity"], FACEBOOK: ["home", "profile", "messenger", "pages"], THREADS: ["home", "profile", "activity"] };
  var SB_EV = { created: "Створено", renamed: "Перейменовано", command: "Команда", status: "Стан", link: "Посилання", disconnected: "Відключено", deleted: "Видалено", helper: "Прив'язано до комп'ютера" };
  var SB_CMD = { open: "Відкрити", check: "Перевірити", close: "Закрити", delete_profile: "Стерти профіль" };
  function sbTag(st) { var m = SB_ST[st] || [st, ""]; return '<span class="tag' + (m[1] ? " tag--" + m[1] : "") + '">' + esc(m[0]) + "</span>"; }
  function loadSb() {
    return api("/social/accounts").then(function (d) {
      sb.items = d.items; sb.helpers = d.helpers || [];
      if (sb.open) return api("/social/accounts/" + sb.open).then(function (x) { sb.detail = x; renderSb(); }).catch(function () { sb.open = null; sb.detail = null; renderSb(); });
      renderSb();
    }).catch(function (e) { $("#sbAccounts").innerHTML = '<div class="box"><p class="sub">' + esc(e.message) + "</p></div>"; });
  }
  function sbAvatar(a) {
    return a.avatarUrl ? '<img class="sb-ava" src="' + esc(a.avatarUrl) + '" alt="" referrerpolicy="no-referrer">' : '<span class="sb-ava sb-ava--ph">' + icon(SOC_PLATFORM[a.platform] ? SOC_PLATFORM[a.platform][1] : "instagram") + "</span>";
  }
  function sbHelperLine() {
    var on = sb.helpers.filter(function (h) { return h.online && !h.revoked; });
    if (!sb.helpers.filter(function (h) { return !h.revoked; }).length) return '<p class="sub">Щоб відкривати акаунти, підключіть комп\'ютер, де працює менеджер' + (isOwner() ? " (кнопка «Підключити комп'ютер» нижче)." : " — це робить власник.") + "</p>";
    return '<p class="sub">' + (on.length ? "🟢 Помічник на зв'язку: " + esc(on.map(function (h) { return h.name; }).join(", ")) : "⚪ Помічник не на зв'язку — запустіть його на комп'ютері (npm run helper)") + "</p>";
  }
  function renderSb() {
    var el = $("#sbAccounts"); if (!el) return;
    if (!sb.items) { el.innerHTML = '<div class="box"><p class="sub">' + esc(t("common.loading")) + "</p></div>"; return; }
    if (sb.open && sb.detail) { el.innerHTML = renderSbDetail(); return; }
    var rows = sb.items.map(function (a) {
      var busy = sb.busy[a.id];
      return '<div class="sb-row">' + sbAvatar(a) +
        '<div class="sb-main"><b>' + esc(a.label) + "</b> " + sbTag(a.status) + (a.browserOpen ? ' <span class="tag tag--info">вікно відкрите</span>' : "") +
        '<div class="sub">' + esc(SOC_PLATFORM[a.platform] ? SOC_PLATFORM[a.platform][0] : a.platform) + (a.username ? " · @" + esc(a.username) : "") +
        " · активність: " + esc(socDate(a.lastActivityAt)) + (a.helper ? " · " + esc(a.helper.name) : "") + "</div>" +
        (a.statusNote ? '<div class="sub">' + esc(a.statusNote) + "</div>" : "") + (a.lastError ? '<div class="sub neg">' + esc(a.lastError) + "</div>" : "") + "</div>" +
        '<div class="sb-acts">' + (busy ? '<span class="sub">' + esc(busy) + "</span>" :
          '<button class="btn btn--sm btn--primary" type="button" data-sb-cmd="open" data-id="' + esc(a.id) + '">Відкрити</button>' +
          (a.status !== "DISCONNECTED" ? '<button class="btn btn--sm" type="button" data-sb-cmd="check" data-id="' + esc(a.id) + '">Перевірити</button>' : "") +
          (a.browserOpen ? '<button class="btn btn--sm" type="button" data-sb-cmd="close" data-id="' + esc(a.id) + '">Закрити</button>' : "")) +
          '<button class="btn btn--sm btn--ghost" type="button" data-sb-detail="' + esc(a.id) + '">Деталі</button></div></div>';
    }).join("");
    el.innerHTML = '<div class="box"><h3 class="fin-h">Підключені акаунти</h3>' +
      '<p class="sub">Кожен акаунт відкривається в окремому вікні Chrome з власним профілем на комп\'ютері менеджера. Ви входите самі на сайті платформи — CRM не бачить і не зберігає паролі. Повідомлення надсилаєте ви, вручну.</p>' +
      sbHelperLine() + (rows || '<p class="sub">Акаунтів ще немає.</p>') +
      (isOwner() ? sbAddForm() + sbHelpers() : "") + "</div>";
  }
  function sbAddForm() {
    return '<form id="sbAdd" class="sb-add"><h4>Додати акаунт</h4>' + socSeg("sbplatform", SOC_PLATFORM, sb.addPlatform) +
      '<div class="fin-form"><label class="field">Нік' + (sb.addPlatform === "FACEBOOK" ? " (необовʼязково)" : "") + '<input class="inp" name="username" maxlength="200" autocomplete="off" spellcheck="false" placeholder="@stansmay"' + (sb.addPlatform === "FACEBOOK" ? "" : " required") + "></label>" +
      '<label class="field">Назва в CRM<input class="inp" name="label" maxlength="60" autocomplete="off" placeholder="Магазин"></label></div>' +
      '<button class="btn btn--primary" type="submit">Додати</button></form>';
  }
  function sbHelpers() {
    var list = sb.helpers.map(function (h) {
      return '<div class="sb-helper"><b>' + esc(h.name) + "</b> " + (h.revoked ? '<span class="tag">відкликано</span>' : h.online ? '<span class="tag tag--ok">на зв\'язку</span>' : '<span class="tag">не на зв\'язку</span>') +
        ' <span class="sub">останній зв\'язок: ' + esc(socDate(h.lastSeenAt)) + (h.version ? " · v" + esc(h.version) : "") + "</span>" +
        (h.revoked ? "" : ' <button class="btn btn--sm btn--ghost" type="button" data-sb-revoke="' + esc(h.id) + '">Відкликати</button>') + "</div>";
    }).join("");
    return '<div class="sb-helpers"><h4>Комп\'ютери з помічником</h4>' + (list || '<p class="sub">Ще жодного.</p>') +
      (sb.pairToken ? '<div class="sb-pair"><p><b>Токен помічника (показується лише зараз):</b></p><code class="sb-code">' + esc(sb.pairToken) + "</code>" +
        ' <button class="btn btn--sm" type="button" data-sb-copy="token">Копіювати</button>' +
        '<p class="sub">На комп\'ютері менеджера, у теці server, виконайте:</p><code class="sb-code">npm run helper -- pair ' + esc(location.origin) + "</code>" +
        '<p class="sub">і вставте токен. Потім <code>npm run helper</code> — і тримайте вікно терміналу відкритим.</p></div>' :
        '<form id="sbPair" class="sb-pairform"><input class="inp" name="name" maxlength="60" required placeholder="Напр.: MacBook Софії"> <button class="btn" type="submit">Підключити комп\'ютер</button></form>') + "</div>";
  }
  function renderSbDetail() {
    var d = sb.detail, a = d.account, busy = sb.busy[a.id];
    var shorts = (SB_SHORTS[a.platform] || []).filter(function (k) { return a.username || ["profile", "stories"].indexOf(k) < 0 || a.platform === "FACEBOOK"; });
    var ev = d.events.map(function (e) {
      var x = e.detail || {}, info = [x.kind ? SB_CMD[x.kind] || x.kind : "", x.command ? SB_CMD[x.command] || x.command : "", x.status ? (SB_ST[x.status] || [x.status])[0] : "", x.note || "", x.error || "", x.url || "", x.to ? "→ " + x.to : "", x.profile || ""].filter(Boolean).join(" · ");
      return "<tr><td>" + esc(socDate(e.at)) + "</td><td>" + esc(SB_EV[e.kind] || e.kind) + "</td><td>" + esc(info) + '</td><td class="sub">' + esc(e.actor) + "</td></tr>";
    }).join("");
    var links = d.links.map(function (l) { return '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + esc(l.url) + "</a>" + (l.note ? " — " + esc(l.note) : "") + ' <span class="sub">' + esc(socDate(l.at)) + "</span></li>"; }).join("");
    return '<div class="box sb-detail"><button class="btn btn--sm btn--ghost" type="button" data-sb-back>← Усі акаунти</button>' +
      '<div class="sb-head">' + sbAvatar(a) + '<div><h3 class="fin-h">' + esc(a.label) + " " + sbTag(a.status) + "</h3>" +
      '<div class="sub">' + esc(SOC_PLATFORM[a.platform] ? SOC_PLATFORM[a.platform][0] : a.platform) + (a.username ? " · @" + esc(a.username) : "") + (a.displayName ? " · " + esc(a.displayName) : "") + "</div>" +
      (a.profileUrl ? '<div class="sub"><a href="' + esc(a.profileUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(a.profileUrl) + "</a></div>" : "") + "</div></div>" +
      '<dl class="sb-dl"><dt>Профіль браузера</dt><dd>' + esc(a.profileId) + "…</dd><dt>Комп'ютер</dt><dd>" + esc(a.helper ? a.helper.name + (a.helper.online ? " (на зв'язку)" : " (не на зв'язку)") : "ще не відкривали") + "</dd>" +
      "<dt>Вікно</dt><dd>" + (a.browserOpen ? "відкрите" : "закрите") + "</dd><dt>Остання перевірка</dt><dd>" + esc(socDate(a.lastCheckAt)) + "</dd>" +
      "<dt>Остання активність</dt><dd>" + esc(socDate(a.lastActivityAt)) + "</dd><dt>Пояснення</dt><dd>" + esc(a.statusNote || "—") + "</dd>" +
      (a.lastError ? '<dt>Остання помилка</dt><dd class="neg">' + esc(a.lastError) + "</dd>" : "") + "</dl>" +
      '<div class="sb-acts">' + (busy ? '<span class="sub">' + esc(busy) + "</span>" :
        '<button class="btn btn--primary" type="button" data-sb-cmd="open" data-id="' + esc(a.id) + '">' + (a.status === "DISCONNECTED" ? "Відкрити знову" : "Відкрити браузер") + "</button>" +
        (a.status !== "DISCONNECTED" ? '<button class="btn" type="button" data-sb-cmd="check" data-id="' + esc(a.id) + '">Перевірити акаунт</button>' : "") +
        (a.browserOpen ? '<button class="btn" type="button" data-sb-cmd="close" data-id="' + esc(a.id) + '">Закрити браузер</button>' : "") +
        (a.status !== "DISCONNECTED" ? '<button class="btn btn--ghost" type="button" data-sb-disc="' + esc(a.id) + '">Відключити</button>' : "") +
        (isOwner() ? '<button class="btn btn--ghost" type="button" data-sb-rename="' + esc(a.id) + '">Перейменувати</button><button class="btn btn--danger" type="button" data-sb-del="' + esc(a.id) + '">Видалити робоче місце</button>' : "")) + "</div>" +
      (a.status !== "DISCONNECTED" ? '<h4>Перейти у вікні</h4><div class="sb-shorts">' + shorts.map(function (k) { return '<button class="btn btn--sm" type="button" data-sb-short="' + k + '" data-id="' + esc(a.id) + '">' + esc(SB_SHORT[k]) + "</button>"; }).join("") + "</div>" +
        '<form id="sbGo" class="sb-pairform" data-id="' + esc(a.id) + '"><input class="inp" name="url" maxlength="1000" required placeholder="Посилання на пост, діалог чи профіль цієї платформи"> <button class="btn" type="submit">Відкрити у вікні</button> <button class="btn btn--ghost" type="button" data-sb-save>Зберегти в CRM</button></form>' : "") +
      (links ? "<h4>Збережені посилання</h4><ul class=\"sb-links\">" + links + "</ul>" : "") +
      '<h4>Журнал дій</h4><div class="tbl-wrap"><table class="table"><thead><tr><th>Коли</th><th>Що</th><th>Деталі</th><th>Хто</th></tr></thead><tbody>' + (ev || '<tr><td colspan="4" class="sub">Порожньо</td></tr>') + "</tbody></table></div></div>";
  }
  function sbWait(accId, commandId, label) {
    sb.busy[accId] = label + "… чекаю помічника"; renderSb();
    var started = Date.now();
    (function tick() {
      api("/social/commands/" + commandId).then(function (d) {
        var c = d.command;
        if (c.status === "queued" || c.status === "taken") {
          if (Date.now() - started > 90000) { delete sb.busy[accId]; toast("Помічник не відповідає. Перевірте, що він запущений на комп'ютері.", true); return loadSb(); }
          sb.busy[accId] = label + (c.status === "taken" ? "… виконується" : "… чекаю помічника"); renderSb();
          return setTimeout(tick, 1500);
        }
        delete sb.busy[accId];
        if (c.status === "expired") toast("Помічник не забрав команду вчасно — він не на зв'язку.", true);
        else if (c.status === "failed") toast((c.result && (c.result.error || c.result.note)) || "Не вдалося", true);
        else toast(label + ": готово");
        loadSb();
      }).catch(function (e) { delete sb.busy[accId]; toast(e.message, true); loadSb(); });
    })();
  }
  function sbCommand(id, body, label) {
    return api("/social/accounts/" + id + "/commands", { method: "POST", body: body }).then(function (d) {
      if (!d.helperOnline) toast("Команду поставлено в чергу, але помічник зараз не на зв'язку.", true);
      sbWait(id, d.commandId, label);
    }).catch(function (e) { toast(e.message, true); });
  }
  var sbEl = $("#sbAccounts");
  sbEl.addEventListener("click", function (e) {
    var b;
    if ((b = e.target.closest("[data-soc-val]")) && b.parentNode.getAttribute("data-soc-seg") === "sbplatform") { sb.addPlatform = b.getAttribute("data-soc-val"); renderSb(); return; }
    if ((b = e.target.closest("[data-sb-cmd]"))) { var k = b.getAttribute("data-sb-cmd"); sbCommand(b.getAttribute("data-id"), { kind: k }, SB_CMD[k]); return; }
    if ((b = e.target.closest("[data-sb-short]"))) { sbCommand(b.getAttribute("data-id"), { kind: "open", shortcut: b.getAttribute("data-sb-short") }, SB_SHORT[b.getAttribute("data-sb-short")]); return; }
    if ((b = e.target.closest("[data-sb-detail]"))) { sb.open = b.getAttribute("data-sb-detail"); sb.detail = null; loadSb(); return; }
    if (e.target.closest("[data-sb-back]")) { sb.open = null; sb.detail = null; renderSb(); return; }
    if ((b = e.target.closest("[data-sb-disc]"))) {
      if (!confirm("Відключити акаунт? Вікно закриється, профіль лишиться на комп'ютері — «Відкрити знову» поверне доступ.")) return;
      api("/social/accounts/" + b.getAttribute("data-sb-disc") + "/disconnect", { method: "POST", body: {} }).then(function () { toast("Відключено"); loadSb(); }).catch(function (x) { toast(x.message, true); });
      return;
    }
    if ((b = e.target.closest("[data-sb-rename]"))) {
      var nl = prompt("Нова назва", sb.detail ? sb.detail.account.label : ""); if (!nl || !nl.trim()) return;
      api("/social/accounts/" + b.getAttribute("data-sb-rename"), { method: "PATCH", body: { label: nl.trim() } }).then(function () { toast("Збережено"); loadSb(); }).catch(function (x) { toast(x.message, true); });
      return;
    }
    if ((b = e.target.closest("[data-sb-del]"))) {
      if (!confirm("Видалити робоче місце? Помічник зітре профіль браузера цього акаунта на комп'ютері (вхід доведеться виконати знову). Журнал лишиться в CRM.")) return;
      var did = b.getAttribute("data-sb-del");
      api("/social/accounts/" + did, { method: "DELETE" }).then(function (d) {
        if (d.pending) { toast("Помічник стирає профіль…"); sb.busy[did] = "Видалення… чекаю помічника"; renderSb(); setTimeout(function () { delete sb.busy[did]; sb.open = null; sb.detail = null; loadSb(); }, 6000); }
        else { toast("Видалено"); sb.open = null; sb.detail = null; loadSb(); }
      }).catch(function (x) { toast(x.message, true); });
      return;
    }
    if ((b = e.target.closest("[data-sb-revoke]"))) {
      if (!confirm("Відкликати помічника? Цей комп'ютер більше не зможе отримувати команди.")) return;
      api("/social/helpers/" + b.getAttribute("data-sb-revoke"), { method: "DELETE" }).then(function () { toast("Відкликано"); loadSb(); }).catch(function (x) { toast(x.message, true); });
      return;
    }
    if (e.target.closest("[data-sb-copy]")) { navigator.clipboard.writeText(sb.pairToken || "").then(function () { toast("Скопійовано"); }); return; }
    if (e.target.closest("[data-sb-save]")) {
      var f = $("#sbGo"), u = f.elements.url.value.trim(); if (!u) { toast("Вставте посилання", true); return; }
      var note = prompt("Коментар (необовʼязково)", "") || "";
      api("/social/accounts/" + f.getAttribute("data-id") + "/links", { method: "POST", body: note.trim() ? { url: u, note: note.trim() } : { url: u } }).then(function () { toast("Збережено в CRM"); f.elements.url.value = ""; loadSb(); }).catch(function (x) { toast(x.message, true); });
    }
  });
  sbEl.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target;
    if (f.id === "sbAdd") {
      var body = { platform: sb.addPlatform, username: f.elements.username.value.trim() };
      if (f.elements.label.value.trim()) body.label = f.elements.label.value.trim();
      api("/social/accounts", { method: "POST", body: body }).then(function () { toast("Акаунт додано"); loadSb(); }).catch(function (x) { toast(x.message, true); });
    } else if (f.id === "sbPair") {
      api("/social/helpers", { method: "POST", body: { name: f.elements.name.value.trim() } }).then(function (d) { sb.pairToken = d.token; loadSb(); }).catch(function (x) { toast(x.message, true); });
    } else if (f.id === "sbGo") {
      sbCommand(f.getAttribute("data-id"), { kind: "open", url: f.elements.url.value.trim() }, "Відкрити");
    }
  });

  // ── Закупівлі й постачальники (лише власник) ───────────────────
  // Прийняти на склад — один раз (сервер), оплата — витрата «Закупівля товару» у «Фінансах».
  var pur = { items: null, sup: [], products: [], sugg: [], draft: null, status: "" };
  var PUR_ST = { DRAFT: ["Чернетка", ""], ORDERED: ["Замовлено", "warn"], RECEIVED: ["Прийнято", "ok"], CANCELLED: ["Скасовано", "bad"] };
  function loadPurchases() {
    if (!pur.items) $("#purBody").innerHTML = '<p class="sub">' + esc(t("common.loading")) + "</p>";
    return Promise.all([api("/purchases" + (pur.status ? "?status=" + pur.status : "")), api("/suppliers"), api("/purchases/suggestions"), pur.products.length ? null : api("/products?filter=all")])
      .then(function (x) {
        pur.items = x[0].items; pur.sup = x[1].items; pur.sugg = x[2].items;
        if (x[3]) pur.products = x[3].items.filter(function (p) { return p.isActive !== false; });
        renderPurchases();
      }).catch(function (e) { $("#purBody").innerHTML = '<p class="sub">' + esc(e.message) + "</p>"; });
  }
  function purStatus(s) { var m = PUR_ST[s] || [s, ""]; return '<span class="tag' + (m[1] ? " tag--" + m[1] : "") + '">' + esc(m[0]) + "</span>"; }
  function purDraftLines() {
    if (!pur.draft.lines.length) return '<p class="sub">Додайте товари: вручну або «Заповнити з рекомендацій».</p>';
    return '<table class="table pur-lines"><thead><tr><th>Товар</th><th>Кількість</th><th>Ціна закупівлі, ₴</th><th>Сума</th><th></th></tr></thead><tbody>' +
      pur.draft.lines.map(function (l, i) {
        return '<tr><td data-l="Товар">' + esc(l.name) + '<div class="sub">' + esc(l.sku) + "</div></td>" +
          '<td data-l="Кількість"><input class="inp pur-in" type="number" min="1" step="1" data-pl="' + i + '" data-k="qty" value="' + esc(l.qty) + '"></td>' +
          '<td data-l="Ціна закупівлі"><input class="inp pur-in" type="number" min="0" step="1" data-pl="' + i + '" data-k="unitCost" value="' + esc(l.unitCost === "" ? "" : l.unitCost) + '" placeholder="0"></td>' +
          '<td data-l="Сума" class="num">' + uah((Number(l.qty) || 0) * (Number(l.unitCost) || 0)) + "</td>" +
          '<td><button class="btn btn--ghost btn--sm" type="button" data-pl-del="' + i + '" aria-label="Прибрати">✕</button></td></tr>';
      }).join("") + "</tbody></table>" +
      '<p class="pur-total">Разом: <b class="num">' + uah(pur.draft.lines.reduce(function (s, l) { return s + (Number(l.qty) || 0) * (Number(l.unitCost) || 0); }, 0)) + "</b></p>";
  }
  function purForm() {
    if (!pur.draft) return '<button class="btn btn--primary" type="button" data-pur-new>+ Нова закупівля</button>';
    var used = {}; pur.draft.lines.forEach(function (l) { used[l.productId] = 1; });
    return '<form class="box" id="purForm"><h3 class="fin-h">Нова закупівля</h3>' +
      (pur.sup.length ? "" : '<p class="sub">Спочатку додайте постачальника нижче.</p>') +
      '<div class="fin-form"><label class="field">Постачальник<select class="inp" name="supplier" required>' +
        '<option value="">— оберіть —</option>' + pur.sup.map(function (s) { return '<option value="' + esc(s.id) + '"' + (pur.draft.supplierId === s.id ? " selected" : "") + ">" + esc(s.name) + "</option>"; }).join("") +
      '</select></label><label class="field">Додати товар<select class="inp" id="purAdd"><option value="">— оберіть товар —</option>' +
        pur.products.filter(function (p) { return !used[String(p.id)]; }).map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name + " · " + p.sku) + "</option>"; }).join("") +
      "</select></label>" +
      (pur.sugg.length ? '<button class="btn btn--sm" type="button" data-pur-sugg>Заповнити з рекомендацій (' + pur.sugg.length + ")</button>" : "") +
      '</div><div id="purLines">' + purDraftLines() + "</div>" +
      '<label class="field">Примітка<input class="inp" name="note" maxlength="500" value="' + esc(pur.draft.note || "") + '"></label>' +
      '<div class="fin-bar"><button class="btn btn--primary btn--sm" type="submit">Зберегти чернетку</button>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-pur-cancel-draft>Скасувати</button></div></form>';
  }
  function purCard(p) {
    var acts = [];
    if (p.status === "DRAFT") acts.push('<button class="btn btn--sm" type="button" data-pur-act="ordered" data-id="' + p.id + '">Позначити «Замовлено»</button>');
    if (p.status === "DRAFT" || p.status === "ORDERED") {
      acts.push('<button class="btn btn--primary btn--sm" type="button" data-pur-act="receive" data-id="' + p.id + '">Прийняти на склад</button>');
      if (!p.paid) acts.push('<button class="btn btn--ghost btn--sm" type="button" data-pur-act="cancel" data-id="' + p.id + '">Скасувати</button>');
    }
    var pay = p.debt > 0 ? '<form class="fin-form pur-pay" data-pur-pay="' + p.id + '"><label class="field">Оплатити, ₴<input class="inp" name="amount" type="number" min="1" step="1" max="' + p.debt + '" value="' + p.debt + '"></label>' +
      '<label class="field">Дата<input class="inp" name="day" type="date" value="' + kyivToday() + '" max="' + kyivToday() + '"></label><button class="btn btn--sm" type="submit">Записати оплату</button></form>' : "";
    return '<details class="box pur-card"><summary><b>' + esc(p.no) + "</b> · " + esc(p.supplier.name) + " " + purStatus(p.status) +
      '<span class="pur-sum num">' + uah(p.total) + (p.debt > 0 ? ' · <span class="neg">борг ' + uah(p.debt) + "</span>" : p.total && p.status !== "CANCELLED" ? " · сплачено" : "") + "</span></summary>" +
      '<table class="table"><thead><tr><th>Товар</th><th>Кількість</th><th>Ціна</th><th>Сума</th></tr></thead><tbody>' +
      p.items.map(function (i) { return '<tr><td data-l="Товар">' + esc(i.name) + '</td><td data-l="Кількість" class="num">' + num(i.qty) + '</td><td data-l="Ціна" class="num">' + uah(i.unitCost) + '</td><td data-l="Сума" class="num">' + uah(i.sum) + "</td></tr>"; }).join("") +
      "</tbody></table>" +
      '<p class="sub">Створено ' + esc(new Date(p.createdAt).toLocaleDateString(loc())) + (p.receivedAt ? " · прийнято " + esc(new Date(p.receivedAt).toLocaleDateString(loc())) : "") + " · сплачено " + uah(p.paid) + (p.note ? " · " + esc(p.note) : "") + "</p>" +
      pay + (acts.length ? '<div class="fin-bar">' + acts.join("") + "</div>" : "") + "</details>";
  }
  function renderPurchases() {
    var debt = pur.sup.reduce(function (s, x) { return s + x.debt; }, 0);
    var open = pur.items.filter(function (p) { return p.status === "DRAFT" || p.status === "ORDERED"; }).length;
    var urgent = pur.sugg.filter(function (s) { return s.urgent; }).length;
    var html = '<div class="kgrid">' +
      fcard("Відкриті закупівлі", num(open), note("чернетки й замовлені")) +
      fcard("Борг постачальникам", uah(debt), note("сума − оплати"), "", debt > 0 ? "kc--warn" : "") +
      fcard("Що дозамовити", num(pur.sugg.length), note(urgent ? urgent + " терміново" : "за швидкістю продажів"), "Склад: запас на 14 + 7 днів за продажами останніх 30 днів.", urgent ? "kc--warn" : "") + "</div>";
    html += '<div class="pur-new">' + purForm() + "</div>";
    if (pur.sugg.length && !pur.draft) {
      html += '<div class="box"><h3 class="fin-h">Що дозамовити</h3><table class="table"><thead><tr><th>Товар</th><th>Вільно</th><th>Продано за 30 дн</th><th>Вистачить</th><th>Рекомендовано</th></tr></thead><tbody>' +
        pur.sugg.slice(0, 20).map(function (s) {
          return "<tr" + (s.urgent ? ' class="is-short"' : "") + '><td data-l="Товар">' + esc(s.name) + '</td><td data-l="Вільно" class="num">' + num(s.available || 0) + '</td><td data-l="Продано" class="num">' + num(s.sold30) +
            '</td><td data-l="Вистачить">' + (s.daysLeft == null ? "—" : num(s.daysLeft) + " дн") + '</td><td data-l="Рекомендовано" class="num"><b>' + num(s.suggest) + "</b></td></tr>";
        }).join("") + "</tbody></table></div>";
    }
    html += '<h3 class="fin-h">Закупівлі</h3><div class="seg fin-seg pur-seg" role="group" aria-label="Статус">' +
      [["", "Усі"], ["DRAFT", "Чернетки"], ["ORDERED", "Замовлені"], ["RECEIVED", "Прийняті"]].map(function (s) {
        return '<button type="button" class="' + (pur.status === s[0] ? "is-active" : "") + '" aria-pressed="' + (pur.status === s[0]) + '" data-pur-st="' + s[0] + '">' + esc(s[1]) + "</button>";
      }).join("") + "</div>";
    html += pur.items.length ? pur.items.map(purCard).join("") : '<p class="sub">Закупівель ще немає.</p>';
    html += '<div class="box"><h3 class="fin-h">Постачальники</h3>' +
      (pur.sup.length ? '<table class="table"><thead><tr><th>Назва</th><th>Контакт</th><th>Закупівель</th><th>На суму</th><th>Борг</th><th></th></tr></thead><tbody>' +
        pur.sup.map(function (s) {
          return '<tr><td data-l="Назва"><b>' + esc(s.name) + "</b>" + (s.note ? '<div class="sub">' + esc(s.note) + "</div>" : "") + '</td><td data-l="Контакт">' + esc([s.contact, s.phone].filter(Boolean).join(" · ") || "—") +
            '</td><td data-l="Закупівель" class="num">' + num(s.purchases) + '</td><td data-l="На суму" class="num">' + uah(s.total) + '</td><td data-l="Борг" class="num' + (s.debt ? " neg" : "") + '">' + uah(s.debt) +
            '</td><td><button class="btn btn--ghost btn--sm" type="button" data-sup-arch="' + s.id + '"' + (s.debt ? " disabled title=\"Є борг\"" : "") + ">В архів</button></td></tr>";
        }).join("") + "</tbody></table>" : '<p class="sub">Постачальників ще немає.</p>') +
      '<form class="fin-form" id="supForm"><label class="field">Назва<input class="inp" name="name" required minlength="2" maxlength="120"></label>' +
      '<label class="field">Контактна особа<input class="inp" name="contact" maxlength="120"></label><label class="field">Телефон<input class="inp" name="phone" maxlength="40"></label>' +
      '<label class="field">Примітка<input class="inp" name="note" maxlength="500"></label><button class="btn btn--sm" type="submit">Додати постачальника</button></form></div>';
    $("#purBody").innerHTML = html;
  }
  function purAddLine(productId, qty, cost) {
    var p = pur.products.find(function (x) { return String(x.id) === String(productId); });
    if (!p || pur.draft.lines.some(function (l) { return l.productId === String(p.id); })) return;
    pur.draft.lines.push({ productId: String(p.id), sku: p.sku, name: p.name, qty: qty || 1, unitCost: cost == null ? "" : cost });
  }
  function purKeepForm() {
    var f = $("#purForm"); if (!f) return;
    pur.draft.supplierId = f.supplier.value; pur.draft.note = f.note.value;
  }
  var purEl = $("#purBody");
  purEl.addEventListener("click", function (e) {
    var b;
    if (e.target.closest("[data-pur-new]")) { pur.draft = { supplierId: pur.sup.length === 1 ? pur.sup[0].id : "", lines: [], note: "" }; renderPurchases(); return; }
    if (e.target.closest("[data-pur-cancel-draft]")) { pur.draft = null; renderPurchases(); return; }
    if (e.target.closest("[data-pur-sugg]")) {
      purKeepForm();
      pur.sugg.forEach(function (s) { purAddLine(s.productId, s.suggest, s.lastCost); });
      renderPurchases(); return;
    }
    if ((b = e.target.closest("[data-pl-del]"))) { purKeepForm(); pur.draft.lines.splice(Number(b.dataset.plDel), 1); renderPurchases(); return; }
    if ((b = e.target.closest("[data-pur-st]"))) { pur.status = b.dataset.purSt; loadPurchases(); return; }
    if ((b = e.target.closest("[data-sup-arch]"))) {
      var s = pur.sup.find(function (x) { return x.id === b.dataset.supArch; });
      if (!s || !confirm("Перенести «" + s.name + "» в архів? Історія закупівель збережеться.")) return;
      api("/suppliers/" + s.id, { method: "DELETE" }).then(function () { toast("Постачальника перенесено в архів"); loadPurchases(); }).catch(function (er) { toast(er.message, true); });
      return;
    }
    if ((b = e.target.closest("[data-pur-act]"))) {
      var p = pur.items.find(function (x) { return x.id === b.dataset.id; }), act = b.dataset.purAct, body = {};
      if (!p) return;
      if (act === "receive") {
        if (!confirm("Прийняти " + p.no + " на склад? Залишки збільшаться на " + p.items.reduce(function (s, i) { return s + i.qty; }, 0) + " шт. Це робиться один раз.")) return;
        body.updateCost = confirm("Записати ціни закупівлі як нову собівартість товарів?\n\nOK — так (минулі продажі не зміняться)\nСкасувати — залишити собівартість як є");
      }
      if (act === "cancel" && !confirm("Скасувати закупівлю " + p.no + "?")) return;
      b.disabled = true;
      api("/purchases/" + p.id + "/" + act, { method: "POST", body: body }).then(function (r) {
        toast(act === "receive" ? "Прийнято на склад" + (r.purchase.costsUpdated && r.purchase.costsUpdated.length ? " · собівартість оновлено: " + r.purchase.costsUpdated.length : "") : act === "ordered" ? "Позначено «Замовлено»" : "Закупівлю скасовано");
        loadPurchases();
      }).catch(function (er) { toast(er.message, true); b.disabled = false; });
    }
  });
  purEl.addEventListener("change", function (e) {
    if (e.target.id === "purAdd" && e.target.value) {
      purKeepForm();
      var last = null;
      api("/finance/costs").then(function (r) {
        var c = r.items.find(function (x) { return String(x.id) === e.target.value || x.sku === (pur.products.find(function (p) { return String(p.id) === e.target.value; }) || {}).sku; });
        last = c ? c.cost : null;
      }).catch(function () { /* без підказки ціни */ }).then(function () { purAddLine(e.target.value, 1, last); renderPurchases(); });
    }
  });
  purEl.addEventListener("input", function (e) {
    if (!e.target.matches(".pur-in")) return;
    var l = pur.draft.lines[Number(e.target.dataset.pl)]; if (!l) return;
    l[e.target.dataset.k] = e.target.value === "" ? "" : Number(e.target.value);
    var cell = e.target.closest("tr").children[3]; cell.textContent = uah((Number(l.qty) || 0) * (Number(l.unitCost) || 0));
    var tot = $(".pur-total b"); if (tot) tot.textContent = uah(pur.draft.lines.reduce(function (s, x) { return s + (Number(x.qty) || 0) * (Number(x.unitCost) || 0); }, 0));
  });
  purEl.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector("button[type=submit]");
    if (f.id === "supForm") {
      btn.disabled = true;
      api("/suppliers", { method: "POST", body: { name: f.name.value.trim(), contact: f.contact.value.trim(), phone: f.phone.value.trim(), note: f.note.value.trim() } })
        .then(function () { toast("Постачальника додано"); if (pur.draft) purKeepForm(); return loadPurchases(); })
        .catch(function (er) { toast(er.message, true); btn.disabled = false; });
      return;
    }
    if (f.id === "purForm") {
      purKeepForm();
      if (!pur.draft.supplierId) { toast("Оберіть постачальника", true); return; }
      if (!pur.draft.lines.length) { toast("Додайте хоча б один товар", true); return; }
      var bad = pur.draft.lines.find(function (l) { return !Number.isInteger(l.qty) || l.qty < 1 || !Number.isInteger(l.unitCost) || l.unitCost < 0; });
      if (bad) { toast("Перевірте «" + bad.name + "»: кількість від 1, ціна — ціле число гривень", true); return; }
      btn.disabled = true;
      api("/purchases", { method: "POST", body: { supplierId: pur.draft.supplierId, note: pur.draft.note.trim(), items: pur.draft.lines.map(function (l) { return { productId: l.productId, qty: l.qty, unitCost: l.unitCost }; }) } })
        .then(function (r) { toast("Збережено " + r.purchase.no); pur.draft = null; return loadPurchases(); })
        .catch(function (er) { toast(er.message, true); btn.disabled = false; });
      return;
    }
    var payId = f.dataset.purPay;
    if (payId) {
      var amount = Number(f.amount.value);
      if (!Number.isInteger(amount) || amount < 1) { toast("Сума — ціле число гривень, більше 0", true); return; }
      btn.disabled = true;
      api("/purchases/" + payId + "/payments", { method: "POST", body: { amount: amount, day: f.day.value } })
        .then(function () { toast("Оплату записано (видно у «Фінансах»)"); return loadPurchases(); })
        .catch(function (er) { toast(er.message, true); btn.disabled = false; });
    }
  });

  function loadAnalytics() {
    var box = $("#anBody");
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
      var on = String(an.days) === k;
      return '<button type="button" class="' + (on ? "is-active" : "") + '" aria-pressed="' + on + '" data-an-days="' + k + '">' + esc(AN_DAYS[k]) + "</button>";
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
    // Етап 11: без підключеної реклами — «Реклама не підключена» замість нулів/демо.
    var adsOn = M.adsConnected !== false;
    $("#anBody").innerHTML =
      '<div class="toolbar"><div class="seg seg--fill" role="group" aria-label="Період">' + pills + '</div></div><p class="group__f">' + esc(d.from) + " — " + esc(d.to) + "</p>" +
      '<div class="stats">' + kpi(num(T.orders), "замовлень") + kpi(uah(T.sum), "сума замовлень") + kpi(uah(T.avgCheck), "середній чек") + kpi(num(T.units), "штук продано") +
        (adsOn ? kpi(uah(M.spend), "витрати на рекламу") + kpi(M.roas == null ? "—" : "×" + num(M.roas, 2), "ROAS", M.roasMeta == null ? "" : "Meta: ×" + num(M.roasMeta, 2))
          : kpi("Реклама не підключена", "Реклама / ROAS", "Підключити →", ' data-go="settings:integrations"', "stat--off")) +
        kpi(pct(M.buyout.rate), "викуп наложки", num(M.buyout.delivered) + " / " + num(M.buyout.delivered + M.buyout.refused)) + "</div>" +
      '<section class="box"><h3 class="h3">Продажі по днях</h3>' + barsHtml(d.sales.byDay) + "</section>" +
      '<div class="grid2 an-grid"><section class="box"><h3 class="h3">За моделлю</h3>' + salesTable(d.sales.byModel, "Модель") + "</section>" +
        '<section class="box"><h3 class="h3">За кольором</h3>' + salesTable(d.sales.byColor, "Колір") + "</section></div>" +
      '<section class="box"><h3 class="h3">Воронка сайту</h3>' + funnel + "</section>" +
      '<section class="box"><h3 class="h3">Джерела й реклама</h3>' +
        (adsOn ? '<p class="sub">Витрати на рекламу (Meta Ads): <b>' + uah(M.spend) + "</b> · ROAS (сума замовлень / витрати): <b>" + (M.roas == null ? "—" : "×" + num(M.roas, 2)) + "</b>" +
        " · за викупленими: <b>" + (M.roasDelivered == null ? "—" : "×" + num(M.roasDelivered, 2)) + "</b> · замовлень з Instagram / Facebook: <b>" + num(M.metaOrders) + "</b>" +
        (M.cpo ? " · ціна замовлення: <b>" + uah(M.cpo) + "</b>" : "") + "</p>"
          : '<p class="sub">Реклама не підключена — витрати й ROAS з\'являться після підключення рекламного акаунта Meta. Замовлень з Instagram / Facebook: <b>' + num(M.metaOrders) + "</b></p>") +
        '<div class="scrollx">' + sourceTable(M.bySource, "Джерело") + "</div>" +
        (M.byUtm.length ? '<h4 class="h3">utm_source / кампанія</h4><div class="scrollx">' + sourceTable(M.byUtm, "utm") + "</div>" : "") + "</section>" +
      '<div class="grid2 an-grid"><section class="box"><h3 class="h3">Топ товарів</h3>' + salesTable(d.top, "Товар") + "</section>" +
        '<section class="box"><h3 class="h3">Застоялись на складі</h3>' + slow + "</section></div>" +
      '<section class="box"><h3 class="h3">Повернення й відмови</h3>' + returns + "</section>" +
      '<section class="box"><h3 class="h3">Коли замовляють (день тижня × година, Київ)</h3>' + heatHtml(d.heatmap) + "</section>" +
      marketHtml();
  }
  $("#tab-analytics").addEventListener("click", function (e) {
    var g = e.target.closest("[data-go]");
    if (g) { goTo(g.dataset.go); return; }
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
  var CRM = { api: api, esc: esc, dt: dt, toast: toast, t: t, loc: loc, showSettings: function (sec) { go("settings", sec || "integrations"); } };
  window.CRM = CRM;

  // ── Boot ───────────────────────────────────────────────────
  function refreshLists() { loadStats().catch(function () {}); loadOrders(); }
  function start(me) {
    state.user = me.user;
    state.user.dialogChannels = me.dialogChannels || null;
    if (me.user.role !== "VIEWER") setTimeout(function () { loadTeam(); }, 0); // етап 7: список команди для «Відповідальний»
    var prefs = me.user.prefs || {};
    // Етап 11: тема «Stanley» прибрана — переводимо збережений вибір у «Темна» (і на сервері).
    if (prefs.theme === "stanley") {
      prefs = Object.assign({}, prefs, { theme: "dark" });
      api("/me/prefs", { method: "PATCH", body: { theme: "dark" } }).catch(function () { /* наступного разу */ });
    }
    if (I18N) I18N.applyPrefs(prefs);
    document.body.classList.toggle("ro", !canWrite());
    document.body.classList.toggle("not-owner", !isOwner());
    $("#me").textContent = me.user.kind === "owner" ? "Власник" : me.user.name + " · " + (ROLE[me.user.role] || me.user.role);
    $("#login").hidden = true;
    $("#app").hidden = false;
    applyDialogChannels();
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
