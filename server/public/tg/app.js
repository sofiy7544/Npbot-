/* StanSmay — магазин усередині Telegram (Mini App, етап 12).
 *
 * Вітрина → товар → кошик → оформлення → «Дякуємо». Ціни й наявність — з CRM (/api/tg/miniapp/catalog),
 * замовлення — POST /api/tg/miniapp/order з initData (сервер перевіряє підпис Telegram).
 * Тема, головна кнопка, «Назад», вібровідгук — нативні Telegram; поза Telegram — запасна кнопка внизу.
 */
(function () {
  "use strict";

  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var inTelegram = !!(tg && tg.initData);
  var user = tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;
  var lang = (function (c) {
    c = String(c || (navigator.language || "uk")).toLowerCase();
    return c.indexOf("ru") === 0 ? "ru" : c.indexOf("en") === 0 ? "en" : "uk";
  })(user && user.language_code);
  document.documentElement.lang = lang;

  // ── Тексти ─────────────────────────────────────────────────
  var L = {
    uk: {
      hello: "Оригінальні Stanley", helloSub: "Відправка з Одеси Новою Поштою 1–2 дні 🇺🇦📦",
      colors: function (n) { return n + " " + plural(n, "колір", "кольори", "кольорів"); },
      from: "від", out: "Немає в наявності", inStock: "В наявності", color: "Колір", qty: "Кількість",
      specs: "Характеристики", buy: "Купити", addMore: "Додати й обрати ще", added: "Додано в кошик",
      notify: "Повідомити, коли з'явиться", notified: "Готово — бот напише, щойно з'явиться 🤍", notifiedAvail: "Цей колір уже є в наявності 🤍",
      cart: "Кошик", cartEmpty: "Кошик порожній", toCatalog: "До каталогу", remove: "Прибрати", total: "Разом",
      cartBtn: function (n, s) { return "Кошик · " + n + " шт · " + s; }, checkoutBtn: function (s) { return "Оформити · " + s; },
      deliveryNote: "Доставку оплачуєте Новій Пошті за її тарифами.",
      checkout: "Оформлення", contacts: "Отримувач", firstName: "Імʼя", lastName: "Прізвище", phone: "Телефон",
      sharePhone: "📱 Поділитися номером з Telegram", delivery: "Доставка Новою Поштою", city: "Місто", cityPh: "Почніть вводити місто",
      branch: "Відділення", locker: "Поштомат", whPh: "Номер або адреса", whPick: "Спершу оберіть місто зі списку",
      payment: "Оплата", cod: "Накладений платіж", codSub: function (p, f) { return "Передоплата " + p + " на рахунок ФОП, решта — на пошті. НП бере за наложку " + f + "."; },
      full: "Повна оплата на рахунок ФОП", fullSub: "Без комісії. Реквізити бот надішле одразу.",
      comment: "Коментар", commentPh: "Необовʼязково",
      nowPay: "Зараз на рахунок ФОП", atPost: "На пошті", confirmBtn: function (s) { return "Підтвердити замовлення · " + s; },
      sending: "Надсилаємо…",
      errName: "Вкажіть імʼя", errLast: "Вкажіть прізвище", errPhone: "Номер повністю: +380 XX XXX XX XX", errCity: "Вкажіть місто", errWh: "Вкажіть відділення",
      errNet: "Не вдалося надіслати. Перевірте інтернет і спробуйте ще раз.", errSrv: "Замовлення не надіслано. Спробуйте ще раз або напишіть нам у чат.",
      onlyTg: "Оформлення працює в Telegram — відкрийте магазин через бота @StanSmayBot.",
      doneTitle: "Дякуємо! Замовлення прийнято", doneText: "Бот надішле в чат підтвердження й реквізити для оплати.",
      doneText2: "Менеджер зв’яжеться, якщо щось уточнити.", backToChat: "Повернутися в чат", more: "Продовжити покупки",
      loadErr: "Не вдалося завантажити каталог.", retry: "Спробувати ще раз", npDown: "Нова Пошта не відповідає — впишіть вручну",
    },
    ru: {
      hello: "Оригинальные Stanley", helloSub: "Отправка из Одессы Новой Почтой 1–2 дня 🇺🇦📦",
      colors: function (n) { return n + " " + plural(n, "цвет", "цвета", "цветов"); },
      from: "от", out: "Нет в наличии", inStock: "В наличии", color: "Цвет", qty: "Количество",
      specs: "Характеристики", buy: "Купить", addMore: "Добавить и выбрать ещё", added: "Добавлено в корзину",
      notify: "Сообщить, когда появится", notified: "Готово — бот напишет, как только появится 🤍", notifiedAvail: "Этот цвет уже в наличии 🤍",
      cart: "Корзина", cartEmpty: "Корзина пуста", toCatalog: "В каталог", remove: "Убрать", total: "Итого",
      cartBtn: function (n, s) { return "Корзина · " + n + " шт · " + s; }, checkoutBtn: function (s) { return "Оформить · " + s; },
      deliveryNote: "Доставку оплачиваете Новой Почте по её тарифам.",
      checkout: "Оформление", contacts: "Получатель", firstName: "Имя", lastName: "Фамилия", phone: "Телефон",
      sharePhone: "📱 Поделиться номером из Telegram", delivery: "Доставка Новой Почтой", city: "Город", cityPh: "Начните вводить город",
      branch: "Отделение", locker: "Почтомат", whPh: "Номер или адрес", whPick: "Сначала выберите город из списка",
      payment: "Оплата", cod: "Наложенный платёж", codSub: function (p, f) { return "Предоплата " + p + " на счёт ФОП, остаток — на почте. НП берёт за наложку " + f + "."; },
      full: "Полная оплата на счёт ФОП", fullSub: "Без комиссии. Реквизиты бот пришлёт сразу.",
      comment: "Комментарий", commentPh: "Необязательно",
      nowPay: "Сейчас на счёт ФОП", atPost: "На почте", confirmBtn: function (s) { return "Подтвердить заказ · " + s; },
      sending: "Отправляем…",
      errName: "Укажите имя", errLast: "Укажите фамилию", errPhone: "Номер полностью: +380 XX XXX XX XX", errCity: "Укажите город", errWh: "Укажите отделение",
      errNet: "Не удалось отправить. Проверьте интернет и попробуйте ещё раз.", errSrv: "Заказ не отправлен. Попробуйте ещё раз или напишите нам в чат.",
      onlyTg: "Оформление работает в Telegram — откройте магазин через бота @StanSmayBot.",
      doneTitle: "Спасибо! Заказ принят", doneText: "Бот пришлёт в чат подтверждение и реквизиты для оплаты.",
      doneText2: "Менеджер свяжется, если нужно что-то уточнить.", backToChat: "Вернуться в чат", more: "Продолжить покупки",
      loadErr: "Не удалось загрузить каталог.", retry: "Попробовать ещё раз", npDown: "Новая Почта не отвечает — впишите вручную",
    },
    en: {
      hello: "Original Stanley", helloSub: "Shipped from Odesa by Nova Poshta in 1–2 days 🇺🇦📦",
      colors: function (n) { return n + " " + (n === 1 ? "colour" : "colours"); },
      from: "from", out: "Out of stock", inStock: "In stock", color: "Colour", qty: "Quantity",
      specs: "Specifications", buy: "Buy", addMore: "Add and keep shopping", added: "Added to cart",
      notify: "Notify me when available", notified: "Done — the bot will message you once it is back 🤍", notifiedAvail: "This colour is already in stock 🤍",
      cart: "Cart", cartEmpty: "Your cart is empty", toCatalog: "To the catalogue", remove: "Remove", total: "Total",
      cartBtn: function (n, s) { return "Cart · " + n + " pcs · " + s; }, checkoutBtn: function (s) { return "Checkout · " + s; },
      deliveryNote: "Delivery is paid to Nova Poshta at its rates.",
      checkout: "Checkout", contacts: "Recipient", firstName: "First name", lastName: "Last name", phone: "Phone",
      sharePhone: "📱 Share my Telegram number", delivery: "Nova Poshta delivery", city: "City", cityPh: "Start typing a city",
      branch: "Branch", locker: "Parcel locker", whPh: "Number or address", whPick: "Pick a city from the list first",
      payment: "Payment", cod: "Cash on delivery", codSub: function (p, f) { return p + " prepayment to our FOP account, the rest at the post office. Nova Poshta charges " + f + " for COD."; },
      full: "Full payment to our FOP account", fullSub: "No fees. The bot sends the account details right away.",
      comment: "Comment", commentPh: "Optional",
      nowPay: "Now to the FOP account", atPost: "At the post office", confirmBtn: function (s) { return "Confirm order · " + s; },
      sending: "Sending…",
      errName: "Enter your first name", errLast: "Enter your last name", errPhone: "Full number: +380 XX XXX XX XX", errCity: "Enter a city", errWh: "Enter a branch",
      errNet: "Could not send. Check your connection and try again.", errSrv: "The order was not sent. Try again or write to us in the chat.",
      onlyTg: "Checkout works in Telegram — open the shop via @StanSmayBot.",
      doneTitle: "Thank you! Order placed", doneText: "The bot will send a confirmation and payment details to the chat.",
      doneText2: "A manager will contact you if anything needs clarifying.", backToChat: "Back to chat", more: "Keep shopping",
      loadErr: "Could not load the catalogue.", retry: "Try again", npDown: "Nova Poshta is not responding — type it in",
    },
  }[lang];

  function plural(n, one, few, many) {
    var a = n % 10, b = n % 100;
    if (a === 1 && b !== 11) return one;
    if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return few;
    return many;
  }
  var loc = { uk: "uk-UA", ru: "ru-UA", en: "en-GB" }[lang];
  function uah(n) { return Math.round(n).toLocaleString(loc).replace(/ /g, " ") + " ₴"; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function $(sel) { return document.querySelector(sel); }
  var app = $("#app");
  // Фото, якого немає на сайті (напр. «-lid»), просто зникає (CSP не дозволяє inline-обробники).
  document.addEventListener("error", function (e) { if (e.target && e.target.tagName === "IMG") e.target.remove(); }, true);

  // ── Telegram: тема, кнопки, вібровідгук ───────────────────
  function applyTheme() {
    if (!tg || !tg.themeParams) return;
    var p = tg.themeParams, r = document.documentElement.style;
    var map = { bg_color: "bg-color", text_color: "text-color", hint_color: "hint-color", link_color: "link-color", button_color: "button-color", button_text_color: "button-text-color", secondary_bg_color: "secondary-bg-color", section_bg_color: "section-bg-color", section_separator_color: "section-separator-color", destructive_text_color: "destructive-text-color" };
    Object.keys(map).forEach(function (k) { if (p[k]) r.setProperty("--tg-theme-" + map[k], p[k]); });
    document.documentElement.dataset.scheme = tg.colorScheme || "light";
    try {
      if (p.secondary_bg_color && tg.setBackgroundColor) tg.setBackgroundColor(p.secondary_bg_color);
      if (p.secondary_bg_color && tg.setHeaderColor) tg.setHeaderColor(p.secondary_bg_color);
    } catch (e) { /* старі клієнти */ }
  }
  function haptic(kind) {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (kind === "select") tg.HapticFeedback.selectionChanged();
      else if (kind === "success" || kind === "error" || kind === "warning") tg.HapticFeedback.notificationOccurred(kind);
      else tg.HapticFeedback.impactOccurred(kind || "light");
    } catch (e) { /* без вібрації */ }
  }

  var native = !!(tg && tg.MainButton && inTelegram);
  var mainHandler = null;
  function mainButton(text, onClick, opts) {
    opts = opts || {};
    mainHandler = onClick;
    if (native) {
      var mb = tg.MainButton;
      if (!text) { mb.hide(); return; }
      mb.setParams({ text: text, is_visible: true, is_active: opts.disabled ? false : true });
      if (opts.progress) mb.showProgress(false); else mb.hideProgress();
      return;
    }
    var bar = $("#mainbar"), btn = $("#mainbtn");
    if (!text) { bar.hidden = true; return; }
    bar.hidden = false;
    btn.textContent = text;
    btn.disabled = !!(opts.disabled || opts.progress);
  }
  if (native) tg.MainButton.onClick(function () { if (mainHandler) mainHandler(); });
  $("#mainbtn").addEventListener("click", function () { if (!native && mainHandler) mainHandler(); });

  var backHandler = null;
  function backButton(onBack) {
    backHandler = onBack;
    if (tg && tg.BackButton) { if (onBack) tg.BackButton.show(); else tg.BackButton.hide(); }
  }
  if (tg && tg.BackButton) tg.BackButton.onClick(function () { if (backHandler) backHandler(); });

  function toast(text) {
    var t = $("#toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.hidden = true; }, 2200);
  }

  // ── Дані ───────────────────────────────────────────────────
  var models = [];
  var terms = { prepay: 200, npCodFeeFixed: 20, npCodFeePercent: 2 };
  var CART_KEY = "stansmay_cart_v1" + (user ? "_" + user.id : "");
  var cart = load(CART_KEY, []);
  var form = load("stansmay_form_v1", {});
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* приватний режим */ } }

  function findColor(sku) {
    for (var i = 0; i < models.length; i++) for (var j = 0; j < models[i].colors.length; j++) if (models[i].colors[j].sku === sku) return { model: models[i], color: models[i].colors[j] };
    return null;
  }
  /** Кошик — лише товари, які є в каталозі й у наявності; ціна — завжди з каталогу CRM. */
  function cartLines() {
    return cart.map(function (c) { var f = findColor(c.sku); return f && f.color.inStock ? { sku: c.sku, qty: c.qty, model: f.model, color: f.color } : null; }).filter(Boolean);
  }
  function cartTotal() { return cartLines().reduce(function (s, l) { return s + l.color.price * l.qty; }, 0); }
  function cartCount() { return cartLines().reduce(function (s, l) { return s + l.qty; }, 0); }
  function addToCart(sku, qty) {
    var ex = cart.filter(function (c) { return c.sku === sku; })[0];
    if (ex) ex.qty = Math.min(10, ex.qty + qty); else cart.push({ sku: sku, qty: qty });
    save(CART_KEY, cart);
  }

  function api(path, body) {
    return fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.__status = r.status; return j; }); });
  }

  function img(src, alt, cls) {
    return src ? '<img src="' + esc(src) + '" alt="' + esc(alt || "") + '" loading="lazy" decoding="async"' + (cls ? ' class="' + cls + '"' : "") + ">" : "";
  }
  function mainImage(m) {
    var c = m.colors.filter(function (x) { return x.inStock && x.images.length; })[0] || m.colors.filter(function (x) { return x.images.length; })[0];
    return c ? c.images[0] : "";
  }
  function scrollTop() { window.scrollTo(0, 0); }

  // ── Екрани ─────────────────────────────────────────────────
  var stack = [];
  function go(screen, arg, replace) {
    if (replace) stack.pop();
    stack.push({ screen: screen, arg: arg });
    render();
  }
  function back() {
    if (stack.length > 1) { stack.pop(); haptic("light"); render(); }
  }
  function render() {
    var top = stack[stack.length - 1];
    backButton(stack.length > 1 && top.screen !== "done" ? back : null);
    SCREENS[top.screen](top.arg);
    scrollTop();
  }

  var SCREENS = {
    catalog: function () {
      var html = '<header class="hello"><h1>' + esc(L.hello) + "</h1><p>" + esc(L.helloSub) + "</p></header>";
      if (!inTelegram) html += '<div class="banner">' + esc(L.onlyTg) + "</div>";
      html += '<div class="grid">' + models.map(function (m) {
        var inStockColors = m.colors.filter(function (c) { return c.inStock; });
        var dots = m.colors.length > 1
          ? '<div class="dots">' + m.colors.slice(0, 5).map(function (c) { return "<span>" + img(c.images[0], "") + "</span>"; }).join("") + (m.colors.length > 5 ? "<em>+" + (m.colors.length - 5) + "</em>" : "") + "</div>"
          : "";
        return '<button type="button" class="card' + (m.inStock ? "" : " card--out") + '" data-model="' + esc(m.id) + '">' +
          '<div class="card__img">' + img(mainImage(m), m.title) + "</div>" +
          '<div class="card__body"><div class="card__name">' + esc(m.title) + "</div>" +
          '<div class="card__meta">' + esc(m.inStock ? (m.colors.length > 1 ? L.colors(inStockColors.length) + " · " + L.inStock.toLowerCase() : m.subtitle || L.inStock) : L.out) + "</div>" + dots +
          '<div class="card__price">' + (m.colors.length > 1 && hasPriceRange(m) ? esc(L.from) + " " : "") + uah(m.priceFrom) + "</div></div></button>";
      }).join("") + "</div>";
      app.innerHTML = html;
      app.querySelectorAll("[data-model]").forEach(function (b) {
        b.addEventListener("click", function () { haptic("light"); go("product", { id: b.getAttribute("data-model") }); });
      });
      cartMainButton();
    },

    product: function (arg) {
      var m = models.filter(function (x) { return x.id === arg.id; })[0];
      if (!m) return go("catalog", null, true);
      if (!arg.sku) arg.sku = (m.colors.filter(function (c) { return c.inStock; })[0] || m.colors[0]).sku;
      if (!arg.qty) arg.qty = 1;
      var c = m.colors.filter(function (x) { return x.sku === arg.sku; })[0] || m.colors[0];
      var gallery = c.images.length ? '<div class="gallery">' + c.images.map(function (u) { return img(u, m.title + " · " + c.name); }).join("") + "</div>" : "";
      var html = gallery +
        '<h2 class="title">' + esc(m.title) + "</h2>" +
        '<div class="price">' + uah(c.price) + (c.oldPrice ? "<s>" + uah(c.oldPrice) + "</s>" : "") + "</div>" +
        '<div class="stock' + (c.inStock ? "" : " stock--no") + '">' + esc(c.inStock ? L.inStock : L.out) + (m.subtitle ? " · " + esc(m.subtitle) : "") + "</div>";
      if (m.colors.length > 1) {
        html += '<div class="section-title">' + esc(L.color) + " · " + esc(c.name) + '</div><div class="chips">' + m.colors.map(function (x) {
          return '<button type="button" class="chip' + (x.inStock ? "" : " chip--out") + '" aria-pressed="' + (x.sku === c.sku) + '" data-sku="' + esc(x.sku) + '">' +
            (x.images[0] ? img(x.images[0], "") : "<i></i>") + "<span>" + esc(x.name) + (x.inStock ? "" : " <small>· " + esc(L.out.toLowerCase()) + "</small>") + "</span></button>";
        }).join("") + "</div>";
      }
      if (c.inStock) {
        html += '<div class="section-title">' + esc(L.qty) + '</div><div class="group"><div class="row"><div class="row__main">' + esc(c.name) + '</div>' +
          '<div class="stepper"><button type="button" data-q="-1" aria-label="−"' + (arg.qty <= 1 ? " disabled" : "") + '>−</button><output>' + arg.qty + '</output><button type="button" data-q="1" aria-label="+"' + (arg.qty >= 10 ? " disabled" : "") + ">+</button></div></div></div>" +
          '<button type="button" class="btn-secondary" id="addMore">' + esc(L.addMore) + "</button>";
      } else {
        html += '<button type="button" class="btn-secondary" id="notify">🔔 ' + esc(L.notify) + "</button>";
      }
      if (m.specs.length || m.desc) {
        html += '<div class="section-title"></div><details class="group"><summary>' + esc(L.specs) + "</summary>" +
          m.specs.map(function (s) { return '<div class="row"><div class="row__main">' + esc(s.label) + '</div><div class="row__end">' + esc(s.value) + "</div></div>"; }).join("") +
          (m.desc ? '<div class="row"><div class="row__main row__sub">' + esc(m.desc) + "</div></div>" : "") + "</details>";
      }
      app.innerHTML = html;
      app.querySelectorAll("[data-sku]").forEach(function (b) {
        b.addEventListener("click", function () { haptic("select"); arg.sku = b.getAttribute("data-sku"); arg.qty = 1; SCREENS.product(arg); });
      });
      app.querySelectorAll("[data-q]").forEach(function (b) {
        b.addEventListener("click", function () { haptic("select"); arg.qty = Math.max(1, Math.min(10, arg.qty + Number(b.getAttribute("data-q")))); SCREENS.product(arg); });
      });
      var more = $("#addMore");
      if (more) more.addEventListener("click", function () { addToCart(c.sku, arg.qty); haptic("success"); toast(L.added); back(); });
      var nt = $("#notify");
      if (nt) nt.addEventListener("click", function () { notify(c.sku, nt); });
      if (c.inStock) mainButton(L.buy + " · " + uah(c.price * arg.qty), function () { addToCart(c.sku, arg.qty); haptic("success"); go("cart"); });
      else cartMainButton();
    },

    cart: function () {
      var lines = cartLines();
      if (!lines.length) {
        app.innerHTML = '<div class="empty"><p>' + esc(L.cartEmpty) + '</p><button type="button" class="btn-secondary" id="toCat">' + esc(L.toCatalog) + "</button></div>";
        $("#toCat").addEventListener("click", function () { stack = [{ screen: "catalog" }]; render(); });
        mainButton(null);
        return;
      }
      var html = '<h2 class="title">' + esc(L.cart) + '</h2><div class="section-title"></div><div class="group">' + lines.map(function (l) {
        return '<div class="row">' + img(l.color.images[0], "", "thumb") + '<div class="row__main"><div class="row__title">' + esc(l.model.title) + '</div><div class="row__sub">' + esc(l.color.name) + " · " + uah(l.color.price) + "</div>" +
          '<button type="button" class="link link--danger" data-rm="' + esc(l.sku) + '">' + esc(L.remove) + "</button></div>" +
          '<div class="stepper"><button type="button" data-sku="' + esc(l.sku) + '" data-q="-1" aria-label="−"' + (l.qty <= 1 ? " disabled" : "") + '>−</button><output>' + l.qty + '</output><button type="button" data-sku="' + esc(l.sku) + '" data-q="1" aria-label="+"' + (l.qty >= 10 ? " disabled" : "") + ">+</button></div></div>";
      }).join("") + '<div class="row"><div class="row__main total"><span>' + esc(L.total) + "</span><span>" + uah(cartTotal()) + "</span></div></div></div>" +
        '<p class="note">' + esc(L.deliveryNote) + "</p>";
      app.innerHTML = html;
      app.querySelectorAll("[data-q]").forEach(function (b) {
        b.addEventListener("click", function () {
          haptic("select");
          var it = cart.filter(function (c) { return c.sku === b.getAttribute("data-sku"); })[0];
          if (it) it.qty = Math.max(1, Math.min(10, it.qty + Number(b.getAttribute("data-q"))));
          save(CART_KEY, cart);
          SCREENS.cart();
        });
      });
      app.querySelectorAll("[data-rm]").forEach(function (b) {
        b.addEventListener("click", function () {
          haptic("warning");
          cart = cart.filter(function (c) { return c.sku !== b.getAttribute("data-rm"); });
          save(CART_KEY, cart);
          SCREENS.cart();
        });
      });
      mainButton(L.checkoutBtn(uah(cartTotal())), function () { go("checkout"); });
    },

    checkout: function () {
      if (!cartLines().length) return go("cart", null, true);
      if (form.firstName == null && user) form.firstName = user.first_name || "";
      if (form.lastName == null && user) form.lastName = user.last_name || "";
      if (!form.wh) form.wh = "branch";
      if (!form.pay) form.pay = "cod";
      var total = cartTotal();
      var prepay = Math.min(terms.prepay, total);
      var cod = Math.max(0, total - prepay);
      var fee = Math.round(terms.npCodFeeFixed + (cod * terms.npCodFeePercent) / 100);
      var feeText = terms.npCodFeeFixed + " ₴ + " + terms.npCodFeePercent + "%";

      var html = '<h2 class="title">' + esc(L.checkout) + "</h2>" +
        (!inTelegram ? '<div class="section-title"></div><div class="banner">' + esc(L.onlyTg) + "</div>" : "") +
        '<div class="section-title">' + esc(L.contacts) + '</div><div class="group">' +
        field("firstName", L.firstName, "text", "given-name") + field("lastName", L.lastName, "text", "family-name") +
        field("phone", L.phone, "tel", "tel", "+380") + "</div>" +
        (tg && tg.requestContact && inTelegram && !form.contactProof ? '<button type="button" class="btn-secondary share" id="share">' + esc(L.sharePhone) + "</button>" : "") +
        '<div class="section-title">' + esc(L.delivery) + '</div><div class="group">' +
        '<div class="segmented" role="group"><button type="button" data-wh="branch" aria-pressed="' + (form.wh === "branch") + '">' + esc(L.branch) + '</button><button type="button" data-wh="locker" aria-pressed="' + (form.wh === "locker") + '">' + esc(L.locker) + "</button></div>" +
        field("city", L.city, "text", "address-level2", L.cityPh) + '<div class="suggest" id="citySug" hidden></div>' +
        field("whText", form.wh === "locker" ? L.locker : L.branch, "text", "off", L.whPh) + '<div class="suggest" id="whSug" hidden></div>' +
        (form.npDown ? '<p class="note">' + esc(L.npDown) + "</p>" : "") + "</div>" +
        '<div class="section-title">' + esc(L.payment) + '</div><div class="group">' +
        '<label class="pay"><input type="radio" name="pay" value="cod"' + (form.pay === "cod" ? " checked" : "") + '><span><b>' + esc(L.cod) + "</b><small>" + esc(L.codSub(uah(terms.prepay), feeText)) + "</small></span></label>" +
        '<label class="pay"><input type="radio" name="pay" value="prepaid"' + (form.pay === "prepaid" ? " checked" : "") + '><span><b>' + esc(L.full) + "</b><small>" + esc(L.fullSub) + "</small></span></label></div>" +
        '<div class="section-title"></div><div class="group">' +
        cartLines().map(function (l) { return '<div class="row"><div class="row__main">' + esc(l.model.title) + '<div class="row__sub">' + esc(l.color.name) + " × " + l.qty + '</div></div><div class="row__end">' + uah(l.color.price * l.qty) + "</div></div>"; }).join("") +
        (form.pay === "cod"
          ? '<div class="row"><div class="row__main">' + esc(L.nowPay) + '</div><div class="row__end">' + uah(prepay) + '</div></div><div class="row"><div class="row__main">' + esc(L.atPost) + '</div><div class="row__end">' + uah(cod) + " + ~" + uah(fee) + "</div></div>"
          : "") +
        '<div class="row"><div class="row__main total"><span>' + esc(L.total) + "</span><span>" + uah(total) + "</span></div></div></div>" +
        '<p class="note">' + esc(L.deliveryNote) + "</p>" +
        '<div class="section-title"></div><div class="group">' + field("comment", L.comment, "textarea", "off", L.commentPh) + "</div>" +
        '<p class="err" id="formErr" hidden></p>';
      app.innerHTML = html;

      ["firstName", "lastName", "phone", "comment"].forEach(function (k) {
        var el = $("#f_" + k);
        el.addEventListener("input", function () { form[k] = el.value; if (k === "phone") { delete form.contactProof; } save("stansmay_form_v1", strip(form)); clearErr(k); });
      });
      var cityEl = $("#f_city"), whEl = $("#f_whText");
      cityEl.addEventListener("input", function () { form.city = cityEl.value; form.cityRef = ""; form.whRef = ""; clearErr("city"); citySearch(cityEl.value); save("stansmay_form_v1", strip(form)); });
      whEl.addEventListener("input", function () { form.whText = whEl.value; form.whRef = ""; form.whNumber = ""; clearErr("whText"); whSearch(whEl.value); save("stansmay_form_v1", strip(form)); });
      whEl.addEventListener("focus", function () { if (form.cityRef) whSearch(whEl.value); });
      app.querySelectorAll("[data-wh]").forEach(function (b) {
        b.addEventListener("click", function () { haptic("select"); form.wh = b.getAttribute("data-wh"); form.whRef = ""; form.whText = ""; form.whNumber = ""; SCREENS.checkout(); });
      });
      app.querySelectorAll("input[name=pay]").forEach(function (r) {
        r.addEventListener("change", function () { haptic("select"); form.pay = r.value; save("stansmay_form_v1", strip(form)); SCREENS.checkout(); });
      });
      var share = $("#share");
      if (share) share.addEventListener("click", requestPhone);
      mainButton(L.confirmBtn(uah(total)), submit, { disabled: !inTelegram });
    },

    done: function (arg) {
      app.innerHTML = '<div class="done"><div class="done__icon" aria-hidden="true">✓</div><h2>' + esc(L.doneTitle) + '</h2><p class="num">' + esc(arg.number) + "</p><p>" + esc(L.doneText) + "</p><p>" + esc(L.doneText2) + "</p>" +
        '<button type="button" class="btn-secondary" id="more">' + esc(L.more) + "</button></div>";
      $("#more").addEventListener("click", function () { stack = [{ screen: "catalog" }]; render(); });
      mainButton(L.backToChat, function () { if (tg && tg.close) tg.close(); else { stack = [{ screen: "catalog" }]; render(); } });
    },
  };

  function hasPriceRange(m) {
    var ps = m.colors.map(function (c) { return c.price; });
    return Math.min.apply(null, ps) !== Math.max.apply(null, ps);
  }
  function cartMainButton() {
    var n = cartCount();
    if (n) mainButton(L.cartBtn(n, uah(cartTotal())), function () { go("cart"); });
    else mainButton(null);
  }
  function strip(f) { var o = {}; Object.keys(f).forEach(function (k) { if (k !== "contactProof" && k !== "npDown") o[k] = f[k]; }); return o; }

  function field(key, label, type, ac, ph) {
    var v = form[key] == null ? "" : form[key];
    var input = type === "textarea"
      ? '<textarea id="f_' + key + '" rows="2" placeholder="' + esc(ph || "") + '" maxlength="500">' + esc(v) + "</textarea>"
      : '<input id="f_' + key + '" type="' + type + '" autocomplete="' + ac + '" placeholder="' + esc(ph || "") + '" value="' + esc(v) + '"' + (type === "tel" ? ' inputmode="tel" maxlength="19"' : ' maxlength="120"') + ">";
    return '<label class="field" id="w_' + key + '"><span>' + esc(label) + "</span>" + input + "</label>";
  }
  function clearErr(k) { var w = $("#w_" + k); if (w) w.classList.remove("field--err"); var e = $("#formErr"); if (e) e.hidden = true; }
  function showErr(k, text) {
    var w = $("#w_" + k);
    if (w) { w.classList.add("field--err"); w.scrollIntoView({ block: "center", behavior: "smooth" }); }
    var e = $("#formErr"); e.textContent = text; e.hidden = false;
    haptic("error");
  }

  // ── Номер із Telegram (підписаний — сервер перевіряє) ────────
  function requestPhone() {
    try {
      tg.requestContact(function (shared, res) {
        if (!shared) return;
        var c = res && res.responseUnsafe && res.responseUnsafe.contact;
        if (c && c.phone_number) {
          form.phone = normPhone(c.phone_number);
          form.contactProof = res.response || "";
          haptic("success");
          SCREENS.checkout();
        } else {
          var el = $("#f_phone"); if (el) el.focus();
        }
      });
    } catch (e) { var el = $("#f_phone"); if (el) el.focus(); }
  }
  function normPhone(p) {
    var d = String(p || "").replace(/\D/g, "");
    if (d.length === 12 && d.indexOf("380") === 0) return "+" + d;
    if (d.length === 10 && d[0] === "0") return "+38" + d;
    if (d.length === 9) return "+380" + d;
    return p ? (String(p).trim().charAt(0) === "+" ? String(p).trim() : "+" + d) : "";
  }

  // ── Нова Пошта: місто й відділення ─────────────────────────
  var cityTimer = null, whTimer = null;
  function citySearch(q) {
    clearTimeout(cityTimer);
    var box = $("#citySug");
    if (!q || q.trim().length < 2) { box.hidden = true; return; }
    cityTimer = setTimeout(function () {
      api("/api/np/cities?q=" + encodeURIComponent(q.trim())).then(function (j) {
        if (j.__status === 503) { form.npDown = true; box.hidden = true; return; }
        var items = j.items || [];
        box.innerHTML = items.slice(0, 8).map(function (c) { return '<button type="button" data-ref="' + esc(c.ref) + '" data-name="' + esc(c.name) + '">' + esc(c.name) + (c.area ? "<small>" + esc(c.area) + "</small>" : "") + "</button>"; }).join("");
        box.hidden = !items.length;
        box.querySelectorAll("button").forEach(function (b) {
          b.addEventListener("click", function () {
            haptic("select");
            form.city = b.getAttribute("data-name"); form.cityRef = b.getAttribute("data-ref");
            form.whRef = ""; form.whText = ""; form.whNumber = "";
            save("stansmay_form_v1", strip(form));
            SCREENS.checkout();
            var wh = $("#f_whText"); if (wh) wh.focus();
          });
        });
      }).catch(function () { box.hidden = true; });
    }, 250);
  }
  function whSearch(q) {
    clearTimeout(whTimer);
    var box = $("#whSug");
    if (!form.cityRef) { box.hidden = true; return; }
    whTimer = setTimeout(function () {
      var type = form.wh === "locker" ? "postomat" : "branch";
      api("/api/np/warehouses?cityRef=" + encodeURIComponent(form.cityRef) + "&type=" + type + (q ? "&q=" + encodeURIComponent(q.trim()) : "")).then(function (j) {
        if (j.__status === 503) { form.npDown = true; box.hidden = true; return; }
        var items = j.items || [];
        box.innerHTML = items.slice(0, 20).map(function (w) { return '<button type="button" data-ref="' + esc(w.ref) + '" data-num="' + esc(w.number) + '" data-name="' + esc(w.name) + '">' + esc(w.name) + "</button>"; }).join("");
        box.hidden = !items.length;
        box.querySelectorAll("button").forEach(function (b) {
          b.addEventListener("click", function () {
            haptic("select");
            form.whRef = b.getAttribute("data-ref"); form.whNumber = b.getAttribute("data-num"); form.whText = b.getAttribute("data-name");
            save("stansmay_form_v1", strip(form));
            SCREENS.checkout();
          });
        });
      }).catch(function () { box.hidden = true; });
    }, 200);
  }

  // ── «Повідомити, коли з'явиться» ──────────────────────────
  function notify(sku, btn) {
    if (!inTelegram) { toast(L.onlyTg); return; }
    btn.disabled = true;
    api("/api/tg/miniapp/waitlist", { initData: tg.initData, sku: sku }).then(function (j) {
      if (j.ok) { haptic("success"); toast(j.available ? L.notifiedAvail : L.notified); }
      else { haptic("error"); toast(j.error || L.errSrv); btn.disabled = false; }
    }).catch(function () { haptic("error"); toast(L.errNet); btn.disabled = false; });
  }

  // ── Замовлення ─────────────────────────────────────────────
  var sending = false;
  function submit() {
    if (sending) return;
    if (!inTelegram) { toast(L.onlyTg); return; }
    var name = String(form.firstName || "").trim(), last = String(form.lastName || "").trim();
    var phone = normPhone(form.phone);
    if (!/^[\p{L}'’ʼ\- ]{1,60}$/u.test(name)) return showErr("firstName", L.errName);
    if (!/^[\p{L}'’ʼ\- ]{1,60}$/u.test(last)) return showErr("lastName", L.errLast);
    if (!/^\+380\d{9}$/.test(phone)) return showErr("phone", L.errPhone);
    if (!String(form.city || "").trim()) return showErr("city", L.errCity);
    if (!String(form.whText || "").trim()) return showErr("whText", L.errWh);
    var lines = cartLines();
    if (!lines.length) return go("cart", null, true);
    var id = "TG-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    var body = {
      initData: tg.initData,
      contact: form.contactProof || null,
      order: {
        id: id,
        mode: "order",
        items: lines.map(function (l) { return { id: l.sku, color: l.color.name, qty: l.qty, name: l.model.title, price: l.color.price }; }),
        contact: { phone: phone },
        shipping: { method: form.wh === "locker" ? "np-locker" : "np-branch", firstName: name, lastName: last, city: String(form.city).trim(), locker: String(form.whText).trim() },
        payment: form.pay === "prepaid" ? "prepaid" : "cod",
        total: cartTotal(),
        lang: lang,
        comment: String(form.comment || "").trim() || undefined,
      },
      np: { cityRef: form.cityRef || undefined, warehouseRef: form.whRef || undefined, warehouseNumber: form.whNumber || undefined, warehouseText: String(form.whText).trim() },
    };
    sending = true;
    mainButton(L.sending, submit, { progress: true });
    api("/api/tg/miniapp/order", body).then(function (j) {
      sending = false;
      if (j.ok && j.number) {
        haptic("success");
        cart = []; save(CART_KEY, cart);
        form.comment = ""; save("stansmay_form_v1", strip(form));
        stack = [{ screen: "catalog" }, { screen: "done", arg: { number: j.number } }];
        render();
        return;
      }
      haptic("error");
      toast(j.error || L.errSrv);
      SCREENS.checkout();
    }).catch(function () {
      sending = false;
      haptic("error");
      toast(L.errNet);
      SCREENS.checkout();
    });
  }

  // ── Старт ──────────────────────────────────────────────────
  function boot() {
    api("/api/tg/miniapp/catalog").then(function (j) {
      if (!j.ok) throw new Error("catalog");
      models = j.models || [];
      if (j.terms) terms = j.terms;
      stack = [{ screen: "catalog" }];
      var sp = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param;
      if (sp && /^m_/.test(sp)) { var m = models.filter(function (x) { return x.id === sp.slice(2); })[0]; if (m) stack.push({ screen: "product", arg: { id: m.id } }); }
      render();
    }).catch(function () {
      app.innerHTML = '<div class="empty"><p>' + esc(L.loadErr) + '</p><button type="button" class="btn-secondary" id="retry">' + esc(L.retry) + "</button></div>";
      $("#retry").addEventListener("click", function () { app.innerHTML = '<div class="loading"><span class="spinner"></span></div>'; boot(); });
    });
  }

  if (tg) {
    try { tg.ready(); tg.expand(); if (tg.disableVerticalSwipes) tg.disableVerticalSwipes(); } catch (e) { /* старі клієнти */ }
    applyTheme();
    if (tg.onEvent) tg.onEvent("themeChanged", applyTheme);
  }
  window.__stansmay = { go: go, state: function () { return { stack: stack, cart: cart, form: form }; } };
  boot();
})();
