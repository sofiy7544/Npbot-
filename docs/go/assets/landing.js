/* Лендинг /go/ — логіка сторінки.
 *
 * Дані:      config.js (window.LANDING_CONFIG) — моделі, кольори, запасні ціни, тексти.
 * Сервер:    ../site-config.js → window.STANLEY_API_BASE, window.SITE_BRAND.
 *   GET  {BASE}/api/public/catalog         живі ціни й наявність за артикулом кольору (sku)
 *   GET  {BASE}/api/np/cities?q=           автопідбір міста НП
 *   GET  {BASE}/api/np/warehouses?cityRef=&type=branch&q=
 *   POST {BASE}/api/orders                 замовлення — тіло { order, np?, website? }
 *        (формат: server/src/presentation/http/site-order.ts → OrderBodySchema)
 * Аналітика: ../track.js (window.StanleyTrack.send) — page_view шле сам track.js,
 *   тут — product_view, checkout_start, order_sent.
 */
(function () {
  "use strict";

  var cfg = window.LANDING_CONFIG;
  var PRODUCTS = cfg && Array.isArray(cfg.products)
    ? cfg.products.filter(function (p) {
        if (!(p && p.id && p.price > 0 && p.colors && p.colors.length)) return false;
        // Аудит 22.12.2026: модель без жодного артикула CRM не показуємо — її ціну й наявність сервер не перевіряє
        // (продавався Quencher 30 oz, якого немає в CRM). Впишіть sku у config.js — модель повернеться сама.
        return p.colors.some(function (c) { return c && c.sku; });
      })
    : [];
  if (!PRODUCTS.length) {
    document.body.insertAdjacentHTML("afterbegin",
      '<p style="background:#8B2C28;color:#fff;padding:12px;text-align:center">config.js не завантажився або містить помилку</p>');
    return;
  }

  var T = cfg.texts || {};
  var ORDER = cfg.order || {};
  var SHIP = cfg.shipping || { prepay: 200, npCodFee: "20 грн + 2%" };
  var CUR = cfg.currency || "₴";
  var API = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
  var LS_LAST = "stl_go_last_order";
  var maxQty = Math.max(1, cfg.maxQty || 10);

  /* ---------- Бренд: SITE_BRAND з ../site-config.js, інакше config.js / «StanSmay» ---------- */
  var BRAND = (function () {
    var sb = window.SITE_BRAND || {}, b = cfg.brand || {};
    var ig = sb.instagram ? "https://www.instagram.com/" + String(sb.instagram).replace(/^@/, "") + "/" : b.instagram;
    var igName = (ig || "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/\/.*$/, "");
    var tgBot = String(sb.telegramBot || "").replace(/^@/, "");
    var tg = tgBot ? "https://t.me/" + tgBot : (b.telegram || "https://t.me/StanSmayBot");
    return {
      name: sb.name || b.name || "StanSmay",
      instagram: ig || "", instagramName: igName,
      telegram: tg, telegramName: tg.replace(/^https?:\/\/t\.me\//, ""),
      phone: b.phone || "", email: b.email || "",
    };
  })();

  var $ = function (id) { return document.getElementById(id); };
  var money = function (n) { return new Intl.NumberFormat("uk-UA").format(Math.round(n)) + " " + CUR; };
  var setText = function (id, v) { var el = $(id); if (el) el.textContent = v == null ? "" : v; };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var storage = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };

  var state = { p: 0, color: 0, qty: 1, sending: false, orderId: null, orderFp: null, checkoutSent: false };
  var P = function () { return PRODUCTS[state.p]; };
  var C = function () { return P().colors[state.color]; };

  /* ---------- Ціни: живі з CRM (на колір) або запасні з config.js (на модель) ---------- */
  function priceOf(p, c) { return c && c.live ? c.live.price : p.price; }
  function oldOf(p, c) {
    var o = c && c.live ? c.live.oldPrice : p.oldPrice;
    return o && o > priceOf(p, c) ? o : null;
  }
  function isOut(c) { return !!(c && c.live && c.live.inStock === false); }
  function allOut(p) { return p.colors.every(isOut); }
  /** Ціна моделі для кнопок вибору — найменша серед кольорів у наявності. */
  function modelPrice(p) {
    var list = p.colors.filter(function (c) { return !isOut(c); });
    if (!list.length) list = p.colors;
    return Math.min.apply(null, list.map(function (c) { return priceOf(p, c); }));
  }
  function skuOf(p, c) { return (c && c.sku) || p.id; }

  /* ================= Статичні блоки ================= */

  function contactLinks(sep) {
    var l = [];
    if (BRAND.telegram) l.push('<a href="' + esc(BRAND.telegram) + '" target="_blank" rel="noopener">Telegram @' + esc(BRAND.telegramName) + "</a>");
    if (BRAND.instagram) l.push('<a href="' + esc(BRAND.instagram) + '" target="_blank" rel="noopener">Instagram' + (BRAND.instagramName ? " @" + esc(BRAND.instagramName) : "") + "</a>");
    if (BRAND.phone) l.push('<a href="tel:' + esc(BRAND.phone.replace(/[^\d+]/g, "")) + '">' + esc(BRAND.phone) + "</a>");
    if (BRAND.email) l.push('<a href="mailto:' + esc(BRAND.email) + '">' + esc(BRAND.email) + "</a>");
    return l.join(sep || "");
  }

  function renderStatic() {
    document.querySelectorAll("[data-brand-name]").forEach(function (el) { el.textContent = BRAND.name; });
    setText("disclaimer", String(cfg.disclaimer || "{brand} — незалежний продавець, не повʼязаний зі Stanley / PMI.").replace("{brand}", BRAND.name));
    setText("stickyBuy", T.buy || "КУПИТИ");
    /* 21.12.2026: сезонна плашка над сторінкою (config.promo; "" — немає). */
    if (cfg.promo) { setText("promo", cfg.promo); $("promo").hidden = false; }
    /* Кнопка «Замовити в Telegram»: бот одразу знає модель і колір (/start go_<артикул>). */
    if (BRAND.telegram) {
      setText("heroTgLabel", T.telegramBuy || "Замовити в Telegram");
      $("heroTg").hidden = false;
      $("heroTg").addEventListener("click", function () { pixel("Contact", { value: priceOf(P(), C()) }); });
    }

    $("trust").innerHTML = (cfg.trust || []).filter(Boolean).map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("");
    setText("highlightsTitle", T.highlightsTitle);
    setText("galleryTitle", T.galleryTitle);
    setText("specsTitle", T.specsTitle);
    setText("inBoxTitle", T.inBoxTitle);
    if (cfg.lifestyleImage) {
      $("lifestyleImg").src = cfg.lifestyleImage;
      $("lifestyleImg").alt = "Stanley";
      $("lifestyle").hidden = false;
    }

    setText("orderTitle", T.orderTitle);
    setText("orderLead", T.orderLead);
    setText("modelLabel", T.model);
    setText("heroModelsTitle", T.modelsTitle || T.model);
    setText("colorLabel", T.color);
    setText("qtyLabel", T.qty);
    document.querySelectorAll("[data-t]").forEach(function (el) { el.textContent = T[el.getAttribute("data-t")] || ""; });
    $("fullName").placeholder = T.namePh || "";
    $("npCity").placeholder = T.cityPh || "";
    $("npWh").placeholder = T.warehousePh || "";
    setText("npTitle", T.deliveryTitle);
    setText("npOptional", T.deliveryOptional);
    setText("payLabel", T.payTitle || "Оплата");
    setText("payCod", T.payCod || "Накладений платіж");
    setText("payCodSub", String(T.payCodSub || "").replace("{prepay}", money(SHIP.prepay || 200)).replace("{codFee}", SHIP.npCodFee || "20 грн + 2%"));
    setText("payFull", T.payFull || "Повна оплата карткою онлайн");
    setText("payFullSub", T.payFullSub || "");
    setText("commentLabel", T.comment || "Коментар");
    setText("commentOpt", T.commentOpt || "");
    $("comment").placeholder = T.commentPh || "";
    setText("summaryTitle", T.summaryTitle);
    setText("totalLbl", T.total);
    setText("sumSaveLbl", T.discount);
    setText("sumShipLbl", T.shippingLbl);
    setText("sumCodLbl", T.codLbl);
    setText("sumHint", String(T.freeHint || "").replace("{codFee}", SHIP.npCodFee || "20 грн + 2%"));
    setText("submitLabel", T.submit);
    setText("note", String(T.note || "").replace("{prepay}", money(SHIP.prepay || 200)));
    setText("successTitle", T.successTitle);
    setText("successText", T.successText);
    setText("orderNoLbl", T.orderNo);
    setText("newOrderBtn", T.newOrder);
    $("contacts").innerHTML = contactLinks();

    ["heroModels", "formModels"].forEach(function (id) {
      var wrap = $(id);
      wrap.setAttribute("aria-label", T.model || "Модель");
      wrap.addEventListener("click", function (e) {
        var btn = e.target.closest(".model");
        if (btn) selectProduct(+btn.getAttribute("data-i"), true);
      });
      wrap.addEventListener("keydown", function (e) { arrowNav(e, PRODUCTS.length, state.p, function (i) { selectProduct(i, true); }, ".model"); });
    });
    renderModels();
    if (PRODUCTS.length < 2) { $("heroModels").parentNode.hidden = true; $("formModelsField").hidden = true; }

    ["heroSwatches", "formSwatches"].forEach(function (id) {
      var wrap = $(id);
      wrap.setAttribute("aria-label", T.color || "Колір");
      wrap.addEventListener("click", function (e) {
        var btn = e.target.closest(".swatch");
        if (btn && !btn.disabled) selectColor(+btn.getAttribute("data-i"), true, true);
      });
      wrap.addEventListener("keydown", function (e) {
        arrowNav(e, P().colors.length, state.color, function (i) { selectColor(i, true, true); }, ".swatch", true);
      });
    });

    // Після завантаження — підвантажити фото інших кольорів цієї моделі (не всього каталогу: мобільний інтернет)
    window.addEventListener("load", function () {
      setTimeout(function () {
        P().colors.forEach(function (c) { if (c.images && c.images[0]) { var im = new Image(); im.src = c.images[0]; } });
      }, 1200);
    });
  }

  function renderModels() {
    ["heroModels", "formModels"].forEach(function (id) {
      $(id).innerHTML = PRODUCTS.map(function (p, i) {
        var label = String(p.short || p.name), m = label.match(/^(.*?)\s*(\d+\s*oz)$/i);
        var out = allOut(p);
        return '<button type="button" class="model' + (out ? " is-out" : "") + '" role="radio" data-i="' + i + '" aria-checked="' +
          (i === state.p) + '" tabindex="' + (i === state.p ? 0 : -1) + '" aria-label="' +
          esc(label + ", " + (out ? (T.outOfStock || "Немає в наявності") : money(modelPrice(p)))) + '">' +
          "<small>" + esc(m ? m[1] : "") + "</small><b>" + esc(m ? m[2] : label) + "</b></button>";
      }).join("");
    });
  }

  function arrowNav(e, n, cur, fn, sel, skipDisabled) {
    var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    var i = cur;
    for (var k = 0; k < n; k++) {
      i = (i + keys[e.key] + n) % n;
      var b = e.currentTarget.querySelector(sel + '[data-i="' + i + '"]');
      if (!skipDisabled || (b && !b.disabled)) break;
    }
    fn(i);
    var btn = e.currentTarget.querySelector(sel + '[data-i="' + i + '"]');
    if (btn) btn.focus();
  }

  /* ================= Модель ================= */

  function firstAvailable(p) {
    for (var k = 0; k < p.colors.length; k++) if (!isOut(p.colors[k])) return k;
    return 0;
  }

  function selectProduct(i, userAction, keepColor) {
    if (i < 0 || i >= PRODUCTS.length) return;
    var changed = i !== state.p;
    state.p = i;
    var p = P();
    var colorIdx = keepColor && !isOut(p.colors[state.color]) ? state.color : firstAvailable(p);

    document.querySelectorAll(".model").forEach(function (b) {
      var on = +b.getAttribute("data-i") === i;
      b.setAttribute("aria-checked", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
    });

    setText("productName", String(p.name).replace(/(\d+)\s+oz/gi, "$1 oz"));
    setText("tagline", p.tagline);

    var hl = (p.highlights || []).filter(function (h) { return h && h.value; });
    $("highlights").innerHTML = hl.map(function (h) {
      return '<li class="hl">' + icon(h.icon) + '<div class="hl__v">' + esc(h.value) +
        '</div><div class="hl__l">' + esc(h.label || "") + "</div></li>";
    }).join("");
    $("highlightsSec").hidden = !hl.length;

    setText("description", p.description);
    $("description").hidden = !p.description;

    var specs = (p.specs || []).filter(function (s) { return s && s.label && s.value; });
    $("specs").innerHTML = specs.map(function (s) {
      return '<div class="specs__row"><dt>' + esc(s.label) + "</dt><dd>" + esc(s.value) + "</dd></div>";
    }).join("");
    $("specs").hidden = !specs.length; $("specsTitle").hidden = !specs.length;
    var box = (p.inBox || []).filter(Boolean);
    $("inBox").innerHTML = box.map(function (b) { return "<li>" + esc(b) + "</li>"; }).join("");
    $("inBoxWrap").hidden = !box.length;
    $("specsSec").hidden = !specs.length && !box.length;

    setText("formName", p.name);
    renderSwatches();

    selectColor(colorIdx, changed, false);
    document.title = p.name + " — замовити | " + BRAND.name;

    if (userAction && changed) {
      try {
        var u = new URL(location.href);
        u.searchParams.set("model", p.slug || p.id);
        history.replaceState(null, "", u.pathname + u.search + u.hash);
      } catch (e) {}
      trackView();
    }
  }

  function renderSwatches() {
    var p = P();
    ["heroSwatches", "formSwatches"].forEach(function (id) {
      $(id).innerHTML = p.colors.map(function (c, k) {
        var out = isOut(c);
        var name = c.name + (out ? " — " + (T.outOfStock || "Немає в наявності") : "");
        return '<button type="button" class="swatch' + (out ? " is-out" : "") + '" role="radio" data-i="' + k + '" style="--c:' + esc(c.hex) +
          '" aria-label="' + esc(name) + '" title="' + esc(name) + '"' + (out ? ' disabled aria-disabled="true"' : "") + "></button>";
      }).join("");
    });
    var single = p.colors.length < 2;
    $("heroSwatches").hidden = single;
    $("formSwatches").hidden = single;
  }

  /* ================= Колір / ціна / галерея ================= */

  function selectColor(i, animate, userAction) {
    var p = P();
    if (i < 0 || i >= p.colors.length) return;
    var changed = i !== state.color;
    state.color = i;
    var c = C();
    var imgs = (c.images || []).filter(Boolean);

    document.querySelectorAll(".swatch").forEach(function (s) {
      var on = +s.getAttribute("data-i") === i;
      s.setAttribute("aria-checked", on ? "true" : "false");
      s.tabIndex = on && !s.disabled ? 0 : -1;
    });
    var out = isOut(c);
    var nameHtml = esc(T.color || "Колір") + ": <b>" + esc(c.name) + "</b>" +
      (out ? ' · <span class="out">' + esc(T.outOfStock || "Немає в наявності") + "</span>" : "");
    $("heroColorName").innerHTML = nameHtml;
    $("formColorName").innerHTML = nameHtml;
    document.documentElement.style.setProperty("--tint", softTint(c.hex));

    /* 28.12.2026: на першому екрані — живе фото кольору, якщо воно є; студійні лишаються в галереї. */
    var hero = $("heroImg"), shot = c.livePhoto || imgs[0], badge = c.livePhoto ? T.livePhoto : p.badge;
    var look = function () { $("heroMedia").classList.toggle("is-live", !!c.livePhoto); };
    $("badge").hidden = !badge; setText("badge", badge || "");
    if (!shot || hero.getAttribute("src") === shot) { look(); hero.classList.remove("is-fading"); }
    else {
      if (animate) {
        hero.classList.add("is-fading");
        var next = new Image();
        next.onload = next.onerror = function () { if (C() !== c) return; hero.src = shot; look(); hero.classList.remove("is-fading"); };
        next.src = shot;
      } else { hero.src = shot; look(); }
    }
    hero.alt = p.name + " — " + c.name;
    $("formImg").src = imgs[0] || "";
    $("formImg").alt = c.name;
    $("stickyImg").src = imgs[0] || "";
    setText("stickyColor", c.name);
    /* Telegram дозволяє в start лише A–Z a–z 0–9 _ -, до 64 символів. */
    var startSku = String(skuOf(p, c)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 48);
    if (BRAND.telegram) $("heroTg").href = BRAND.telegram + (startSku ? "?start=go_" + startSku : "");

    renderPrice();
    renderGallery(imgs, c.name);
    updateSummary();
    if (userAction && changed) trackView();
  }

  function renderPrice() {
    var p = P(), c = C(), now = priceOf(p, c), old = oldOf(p, c), out = isOut(c);
    setText("priceNow", money(now));
    setText("stickyPrice", money(now));
    $("priceOld").hidden = !old; $("stickyOld").hidden = !old; $("sumSaveRow").hidden = !old;
    $("heroOff").hidden = true;
    if (old) {
      setText("priceOld", money(old));
      setText("stickyOld", money(old));
      var pct = Math.round((1 - now / old) * 100);
      if (pct > 0) { setText("heroOff", "−" + pct + "%"); $("heroOff").hidden = false; }
    }
    $("stockPill").hidden = !(c && c.live && c.live.inStock === true);
    $("formPrice").innerHTML = esc(money(now)) + (old ? "  ·  <s>" + esc(money(old)) + "</s>" : "");

    var buyText = out ? (T.outOfStock || "Немає в наявності") : (T.buy || "КУПИТИ");
    setText("heroBuy", !out && T.buyFor ? T.buyFor.replace("{price}", money(now)) : buyText);
    setText("buyNote", String(T.buyNote || "").replace("{prepay}", money((cfg.shipping || {}).prepay || 0)));
    $("buyNote").hidden = out || !T.buyNote;
    setText("stickyBuy", buyText);
    $("heroBuy").classList.toggle("is-out", out);
    $("stickyBuy").classList.toggle("is-out", out);
    $("submitBtn").disabled = out || state.sending;
    if (out) showAlert(esc(T.outOfStockNote || "") + (contactLinks() ? "<br>" + contactLinks(" · ") : ""), "info", true);
    else if ($("formAlert").getAttribute("data-kind") === "stock") hideAlert();
  }

  // Світлий відтінок кольору для фону фото (темні кольори не роблять фон брудним)
  function softTint(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return "#EDE6DA";
    var n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    var k = lum < 0.5 ? 0.12 : 0.55, base = [251, 248, 243];
    var mix = function (v, i) { return Math.round(v * k + base[i] * (1 - k)); };
    return "rgb(" + mix(r, 0) + "," + mix(g, 1) + "," + mix(b, 2) + ")";
  }

  function renderGallery(imgs, colorName) {
    var p = P(), g = $("gallery");
    g.innerHTML = imgs.map(function (src, k) {
      return '<figure><img src="' + esc(src) + '" alt="' + esc(p.name + " — " + colorName + ", фото " + (k + 1)) +
        '" loading="lazy" decoding="async" width="640" height="640"></figure>';
    }).join("");
    g.scrollLeft = 0;
    g.classList.toggle("gallery--few", imgs.length < 3);
    $("galleryDots").innerHTML = imgs.length > 1 ? imgs.map(function (_, k) { return "<i" + (k ? "" : ' class="on"') + "></i>"; }).join("") : "";
  }

  (function bindGalleryDots() {
    var g = $("gallery"), raf = 0;
    g.addEventListener("scroll", function () {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        var first = g.firstElementChild; if (!first) return;
        var w = first.getBoundingClientRect().width + 12;
        var idx = Math.round(g.scrollLeft / w);
        var dots = $("galleryDots").children;
        for (var k = 0; k < dots.length; k++) dots[k].classList.toggle("on", k === idx);
      });
    }, { passive: true });
  })();

  /* ================= Кількість / підсумок (правила доставки — як shop-rules.ts) ================= */

  function setQty(n) {
    state.qty = Math.min(maxQty, Math.max(1, n));
    $("qtyVal").textContent = state.qty;
    $("qtyMinus").disabled = state.qty <= 1;
    $("qtyPlus").disabled = state.qty >= maxQty;
    updateSummary();
  }
  $("qtyMinus").addEventListener("click", function () { setQty(state.qty - 1); });
  $("qtyPlus").addEventListener("click", function () { setQty(state.qty + 1); });

  /** Етап 13: обраний спосіб оплати — "cod" (наложка з передоплатою) або "card" (повна оплата карткою онлайн). */
  function payment() {
    var el = document.querySelector('input[name="pay"]:checked');
    return el && el.value === "card" ? "card" : "cod";
  }
  document.querySelectorAll('input[name="pay"]').forEach(function (r) { r.addEventListener("change", function () { updateSummary(); }); });

  function totals() {
    var p = P(), c = C(), unit = priceOf(p, c);
    var subtotal = unit * state.qty;
    // Доставка (тариф НП) і комісія НП за наложку в суму не входять — їх сплачують пошті при отриманні.
    var prepay = payment() === "cod" ? Math.min(SHIP.prepay || 200, subtotal) : 0;
    return { unit: unit, subtotal: subtotal, shipping: 0, cod: 0, prepay: prepay, total: subtotal };
  }

  function updateSummary() {
    var p = P(), c = C(), old = oldOf(p, c), t = totals();
    setText("sumLine", p.name + " · " + c.name + " × " + state.qty);
    setText("sumLinePrice", money((old || t.unit) * state.qty));
    if (old) setText("sumSave", "−" + money((old - t.unit) * state.qty));
    setText("sumShip", T.shippingFree || "за тарифами НП");
    var full = payment() === "card";
    setText("sumCodLbl", full ? (T.fullLbl || "Оплата карткою онлайн") : T.codLbl);
    setText("sumCod", money(full ? t.total : t.prepay));
    setText("sumHint", full ? (T.fullHint || "Доставку оплачуєте Новій Пошті за її тарифами. Комісії за накладений платіж немає.")
      : String(T.freeHint || "").replace("{codFee}", SHIP.npCodFee || "20 грн + 2%"));
    setText("sumTotal", money(t.total));
  }

  /* ================= Телефон (+380 XX XXX XX XX) ================= */

  function phoneRest(value) {
    var d = String(value || "").replace(/\D/g, "");
    if ("380".indexOf(d) === 0) return "";
    if (d.indexOf("380") === 0) d = d.slice(3);
    else if (d.indexOf("80") === 0 && d.length >= 11) d = d.slice(2);
    d = d.replace(/^0+/, "");
    return d.slice(0, 9);
  }
  function phoneFormat(rest) {
    var out = "+380";
    if (rest.length) out += " " + rest.slice(0, 2);
    if (rest.length > 2) out += " " + rest.slice(2, 5);
    if (rest.length > 5) out += " " + rest.slice(5, 7);
    if (rest.length > 7) out += " " + rest.slice(7, 9);
    return out;
  }
  var phoneValid = function (v) { var r = phoneRest(v); return r.length === 9 && /^[1-9]/.test(r); };

  (function bindPhone() {
    var el = $("phone");
    var prevRest = "";
    el.addEventListener("focus", function () {
      if (!el.value) { el.value = "+380 "; prevRest = ""; }
      requestAnimationFrame(function () { try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {} });
    });
    el.addEventListener("input", function (e) {
      var atEnd = el.selectionStart === el.value.length;
      var rest = phoneRest(el.value);
      if (e.inputType === "deleteContentBackward" && rest === prevRest && rest.length) rest = rest.slice(0, -1);
      if (atEnd || e.inputType === "insertFromPaste" || e.inputType === "insertReplacementText" || !e.inputType) {
        el.value = rest.length ? phoneFormat(rest) : "+380 ";
      }
      prevRest = rest;
      if (el.classList.contains("is-invalid") && phoneValid(el.value)) clearErr("phone");
    });
    el.addEventListener("blur", function () {
      var rest = phoneRest(el.value);
      el.value = rest.length ? phoneFormat(rest) : "";
      prevRest = rest;
      if (el.value) validateField("phone");
    });
  })();

  /* ================= Валідація ================= */

  var NAME_RE = /^[A-Za-zА-ЯЁа-яёІіЇїЄєҐґ][A-Za-zА-ЯЁа-яёІіЇїЄєҐґ'’ʼ`\- ]*[A-Za-zА-ЯЁа-яёІіЇїЄєҐґ]$/;
  var cleanName = function (v) { return String(v || "").replace(/\s+/g, " ").trim(); };

  var rules = {
    fullName: function (v) { v = cleanName(v); return v.length >= 2 && v.length <= 80 && NAME_RE.test(v) ? "" : T.errName; },
    phone: function (v) { return phoneValid(v) ? "" : T.errPhone; },
    // 26.12.2026: порожньо — менеджер уточнить; «вул. Садова 5» — не номер відділення, просимо номер.
    npWh: function (v) {
      v = cleanName(v);
      if (!v || (np.warehouseRef && v === cleanName(np.warehouseText)) || !window.npNumberFromText) return "";
      return window.npNumberFromText(v) ? "" : T.errWarehouse;
    },
  };
  function setErr(id, msg) {
    var el = $(id);
    el.classList.toggle("is-invalid", !!msg);
    el.setAttribute("aria-invalid", msg ? "true" : "false");
    if (msg) el.setAttribute("aria-describedby", id + "Err"); else el.removeAttribute("aria-describedby");
    setText(id + "Err", msg);
  }
  var clearErr = function (id) { setErr(id, ""); };
  function validateField(id) { var msg = rules[id]($(id).value); setErr(id, msg); return !msg; }

  (function bindName() {
    var el = $("fullName");
    el.addEventListener("blur", function () { el.value = cleanName(el.value); if (el.value) validateField("fullName"); });
    el.addEventListener("input", function () { if (el.classList.contains("is-invalid") && !rules.fullName(el.value)) clearErr("fullName"); });
    el.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("phone").focus(); } });
  })();

  /** «Олена Коваль» → { first: "Олена", last: "Коваль" }. */
  function splitName(v) {
    var parts = cleanName(v).split(" ");
    return { first: parts[0] || "", last: parts.slice(1).join(" ") };
  }

  /* ================= Нова Пошта (необовʼязково) ================= */

  var np = { cityName: "", cityRef: "", warehouseRef: "", warehouseNumber: "", warehouseText: "" };

  // Нова Пошта не відповіла — далі місто й відділення лише текстом (замовлення приймається, адресу звірить менеджер).
  // 26.12.2026: пауза 30 с, а не «до перезавантаження», і покупець бачить, що підказок зараз немає.
  var npDownUntil = 0;
  function npDown() { return Date.now() < npDownUntil; }
  function npFail() { npDownUntil = Date.now() + 30000; }
  function npOffline(text) { return [{ label: "Підказки Нової Пошти зараз недоступні", sub: text, empty: true }]; }
  function getJson(path) {
    return fetch(API + path, { credentials: "omit" }).then(function (r) {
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

  function dropdown(input, list, fetcher, onPick, offline) {
    var items = [], active = -1, timer = null, seq = 0;
    function close() { list.hidden = true; input.setAttribute("aria-expanded", "false"); }
    function render() {
      if (!items.length) { close(); return; }
      list.innerHTML = "";
      items.forEach(function (it, i) {
        var li = document.createElement("li");
        li.setAttribute("role", "option");
        if (it.empty) li.className = "np-empty";
        else if (i === active) li.className = "is-active";
        li.textContent = it.label;
        if (it.sub) { var s = document.createElement("small"); s.textContent = it.sub; li.appendChild(s); }
        li.addEventListener("mousedown", function (e) { e.preventDefault(); if (!it.empty) pick(it); });
        list.appendChild(li);
      });
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }
    function pick(it) { clearTimeout(timer); seq++; items = []; close(); onPick(it); }
    function load() {
      var my = ++seq;
      fetcher(input.value.trim()).then(function (res) {
        if (my !== seq) return;
        items = res; active = -1; render();
      }).catch(function () {
        if (my !== seq) return;
        items = npOffline(offline); render(); // поле лишається звичайним текстом
      });
    }
    input.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(load, 250); });
    input.addEventListener("focus", load);
    input.addEventListener("blur", function () { setTimeout(close, 150); });
    input.addEventListener("keydown", function (e) {
      if (list.hidden || !items.length) return;
      if (e.key === "ArrowDown") { active = Math.min(active + 1, items.length - 1); render(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { active = Math.max(active - 1, 0); render(); e.preventDefault(); }
      else if (e.key === "Enter" && active >= 0 && !items[active].empty) { pick(items[active]); e.preventDefault(); }
      else if (e.key === "Escape") close();
    });
  }

  (function bindNp() {
    var city = $("npCity"), wh = $("npWh");
    var OFF_CITY = "Напишіть назву міста повністю — менеджер перевірить";
    var OFF_WH = "Напишіть номер, напр. «Відділення №5»";
    if (!API) return; // без сервера — звичайні текстові поля
    dropdown(city, $("npCityList"), function (q) {
      if (q.length < 2) return Promise.resolve([]);
      if (npDown()) return Promise.resolve(npOffline(OFF_CITY));
      return getJson("/api/np/cities?q=" + encodeURIComponent(q)).then(function (d) {
        var arr = (d.items || []).map(function (c) { return { label: c.name, sub: c.area ? c.area + " обл." : "", data: c }; });
        return arr.length ? arr : [{ label: T.npNoCity || "Місто не знайдено", empty: true }];
      });
    }, function (it) {
      np.cityName = it.data.name; np.cityRef = it.data.ref;
      np.warehouseRef = np.warehouseNumber = np.warehouseText = "";
      city.value = it.data.name; wh.value = "";
      wh.focus();
    }, OFF_CITY);
    city.addEventListener("input", function () {
      if (city.value.trim() !== np.cityName) { np.cityRef = ""; np.cityName = ""; }
    });

    dropdown(wh, $("npWhList"), function (q) {
      if (npDown()) return Promise.resolve(npOffline(OFF_WH));
      if (!np.cityRef) return Promise.resolve(city.value.trim() ? [{ label: T.npPickCity || "Спершу оберіть місто зі списку", empty: true }] : []);
      return getJson("/api/np/warehouses?cityRef=" + encodeURIComponent(np.cityRef) + "&type=branch&q=" + encodeURIComponent(q))
        .then(function (d) {
          var arr = (d.items || []).map(function (w) { return { label: w.name, data: w }; });
          return arr.length ? arr : [{ label: T.npNoWarehouse || "Відділення не знайдено", empty: true }];
        });
    }, function (it) {
      np.warehouseRef = it.data.ref; np.warehouseNumber = String(it.data.number || ""); np.warehouseText = it.data.name;
      wh.value = it.data.name;
      clearErr("npWh");
    }, OFF_WH);
    wh.addEventListener("input", function () {
      if (wh.value !== np.warehouseText) { np.warehouseRef = ""; np.warehouseNumber = ""; np.warehouseText = ""; }
      if (wh.classList.contains("is-invalid") && !rules.npWh(wh.value)) clearErr("npWh");
    });
  })();

  /* ================= Джерело трафіку (utm_source → коментар замовлення) ================= */

  var SOURCES = {
    instagram: "Instagram", ig: "Instagram",
    facebook: "Facebook", fb: "Facebook",
    threads: "Threads",
    telegram: "Telegram", tg: "Telegram",
    tiktok: "TikTok", tt: "TikTok",
  };
  function utmInfo() {
    var q = new URLSearchParams(location.search), out = {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "ttclid"].forEach(function (k) {
      var v = q.get(k); if (v) out[k] = v.slice(0, 120);
    });
    return out;
  }
  /** Назва джерела: utm_source → реферер → вбудований браузер застосунку. */
  function sourceLabel(utm) {
    var s = String(utm.utm_source || "").toLowerCase();
    if (s) return SOURCES[s] || s.slice(0, 40);
    var ref = "";
    try { ref = new URL(document.referrer).hostname; } catch (e) {}
    if (/instagram\./.test(ref)) return "Instagram";
    if (/threads\./.test(ref)) return "Threads";
    if (/facebook\.|fb\.me/.test(ref)) return "Facebook";
    if (/t\.me|telegram\./.test(ref)) return "Telegram";
    if (/tiktok\./.test(ref)) return "TikTok";
    var ua = navigator.userAgent || "";
    if (/Instagram/i.test(ua)) return "Instagram";
    if (/Barcelona/i.test(ua)) return "Threads"; // вбудований браузер Threads
    if (/FBAN|FBAV|FB_IAB/i.test(ua)) return "Facebook";
    if (/TikTok|musical_ly|BytedanceWebview/i.test(ua)) return "TikTok";
    if (utm.fbclid) return "Facebook/Instagram";
    return ref ? ref.slice(0, 60) : "";
  }

  /* ================= Відправлення ================= */

  function fingerprint() {
    return [phoneRest($("phone").value), skuOf(P(), C()), state.qty, cleanName($("fullName").value).toLowerCase()].join("|");
  }
  function newOrderId() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    var rnd = (window.crypto && crypto.getRandomValues)
      ? crypto.getRandomValues(new Uint32Array(1))[0] % 1e6
      : Math.floor(Math.random() * 1e6);
    return "GO" + String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate()) + "-" + String(rnd).padStart(6, "0");
  }

  function showAlert(html, kind, isStock) {
    var a = $("formAlert");
    a.className = "alert" + (kind ? " alert--" + kind : "");
    a.innerHTML = html;
    a.setAttribute("data-kind", isStock ? "stock" : "msg");
    a.hidden = false;
    if (!isStock) a.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  function hideAlert() { var a = $("formAlert"); a.hidden = true; a.innerHTML = ""; a.removeAttribute("data-kind"); }
  function errorWithContacts(msg) {
    var l = contactLinks(" · ");
    return esc(msg) + (l ? "<br>" + esc(T.writeUs || "Напишіть нам") + ": " + l : "");
  }

  function setSending(on) {
    state.sending = on;
    var btn = $("submitBtn");
    btn.disabled = on || isOut(C());
    btn.classList.toggle("is-loading", on);
    btn.setAttribute("aria-busy", on ? "true" : "false");
    setText("submitLabel", on ? T.sending : T.submit);
    document.querySelectorAll("#orderForm .model, #orderForm .stepper__btn").forEach(function (b) {
      b.disabled = on || (b.id === "qtyMinus" && state.qty <= 1) || (b.id === "qtyPlus" && state.qty >= maxQty);
    });
  }

  $("orderForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (state.sending) return;
    if (isOut(C())) return renderPrice();
    hideAlert();
    trackCheckout();

    $("fullName").value = cleanName($("fullName").value);
    var firstBad = null;
    ["fullName", "phone", "npWh"].forEach(function (id) { if (!validateField(id) && !firstBad) firstBad = id; });
    if (firstBad) { $(firstBad).focus(); return; }

    var fp = fingerprint();
    var last = storage.get(LS_LAST);
    var windowMs = (ORDER.repeatWindowMin || 15) * 60000;
    if (last && last.fp === fp && Date.now() - last.at < windowMs) {
      var min = Math.max(1, Math.round((Date.now() - last.at) / 60000));
      showAlert(esc((T.repeatWarn || "").replace("{min}", min).replace("{id}", last.id)) +
        '<div class="alert__actions"><button type="button" class="btn btn--primary" id="repeatYes">Так, надіслати</button>' +
        '<button type="button" class="btn btn--ghost" id="repeatNo">Ні</button></div>', "info");
      $("repeatYes").onclick = function () { hideAlert(); state.orderId = null; send(fp); };
      $("repeatNo").onclick = hideAlert;
      return;
    }
    send(fp);
  });

  /** Тіло POST /api/orders — OrderBodySchema з server/src/presentation/http/site-order.ts. */
  function buildBody() {
    var p = P(), c = C(), t = totals(), nm = splitName($("fullName").value);
    var cityText = cleanName($("npCity").value), whText = cleanName($("npWh").value);
    var hasDelivery = !!cityText;
    var utm = utmInfo(), src = sourceLabel(utm);

    var userNote = String($("comment").value || "").trim().slice(0, 500);
    var note = userNote ? [userNote, "Лендинг /go/ (?model=" + (p.slug || p.id) + ")"] : ["Лендинг /go/ (?model=" + (p.slug || p.id) + ")"];
    if (src) note.push("Джерело: " + src);
    var utmPairs = Object.keys(utm).filter(function (k) { return k !== "fbclid" && k !== "ttclid"; })
      .map(function (k) { return k + "=" + utm[k]; });
    if (utmPairs.length) note.push(utmPairs.join(", "));
    note.push(hasDelivery ? "Доставку вказано покупцем" : "Зворотний дзвінок: доставку уточнити");

    var body = {
      order: {
        id: state.orderId,                       // клієнтський id → externalId "site:<id>" (ідемпотентність)
        createdAt: new Date().toISOString(),
        mode: hasDelivery ? "order" : "callback", // для серверного режиму «callback»
        items: [{
          id: skuOf(p, c),                        // артикул CRM (sku кольору) або id моделі, якщо пари немає
          siteId: p.id,
          colorKey: c.id,
          color: c.name,
          name: p.name,
          qty: state.qty,
          price: t.unit,
        }],
        contact: { phone: "+380" + phoneRest($("phone").value) },
        shipping: {
          method: hasDelivery ? "np-branch" : "callback",
          firstName: nm.first,
          // Поточна схема сервера вимагає непорожні прізвище й місто — до появи режиму «callback»
          // ставимо явні позначки «уточнити», щоб менеджер бачив, що це треба спитати.
          lastName: nm.last || "—",
          city: cityText || ORDER.cityPlaceholder || "Уточнити під час дзвінка",
          locker: hasDelivery ? whText : "",
        },
        payment: payment(),                      // етап 13: "cod" | "card" — як на основному сайті
        subtotal: t.subtotal,
        shippingCost: t.shipping,
        codFee: t.cod,
        total: t.total,
        lang: "uk",
        comment: note.join(" · ").slice(0, 1000),
        source: src || null,                     // для майбутнього поля джерела (зараз — лише в raw)
        utm: utm,
        landing: "go",
      },
      website: $("website").value,
    };
    if (np.cityRef && cityText === np.cityName) {
      body.np = { cityRef: np.cityRef };
      if (np.warehouseRef && whText === cleanName(np.warehouseText)) {
        body.np.warehouseRef = np.warehouseRef;
        body.np.warehouseNumber = np.warehouseNumber;
        body.np.warehouseText = np.warehouseText;
      }
    }
    return body;
  }

  function send(fp) {
    if (state.sending) return;
    if (!API) {
      console.warn("[go] STANLEY_API_BASE порожній у ../site-config.js — замовлення нікуди не надсилається.");
      showAlert(errorWithContacts(T.errNotConfigured));
      return;
    }
    if (!state.orderId || state.orderFp !== fp) { state.orderId = newOrderId(); state.orderFp = fp; }
    var body = buildBody();

    setSending(true);
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ORDER.timeoutMs || 20000);

    fetch(API + (ORDER.path || "/api/orders"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { res: res, data: data }; });
    }).then(function (r) {
      clearTimeout(timer);
      if (r.res.ok && r.data && r.data.ok !== false) return onSuccess(r.data, body, fp);
      setSending(false);
      if (r.res.status === 429) return showAlert(errorWithContacts(T.errRateLimit));
      if (r.res.status === 400) {
        console.warn("[go] сервер відхилив замовлення:", r.data && r.data.error);
        return showAlert(errorWithContacts(T.errRejected || T.errServer));
      }
      if (r.res.status === 404 || r.res.status === 405) return showAlert(errorWithContacts(T.errNotConfigured));
      showAlert(errorWithContacts(T.errServer));
    }).catch(function (err) {
      clearTimeout(timer);
      setSending(false);
      console.warn("[go] order send failed:", err && err.message);
      showAlert(errorWithContacts(T.errNetwork));
    });
  }

  /** Банк не дав посилання під час оформлення — кнопка «Отримати посилання на оплату». */
  function bindPayRetry(token) {
    var b = $("payRetryBtn");
    b.hidden = !token;
    setText("payRetryErr", "");
    if (!token) return;
    b.disabled = false;
    b.textContent = T.payRetryBtn;
    b.onclick = function () {
      b.disabled = true; b.textContent = T.payRetryWait; setText("payRetryErr", "");
      var fail = function (msg) { b.disabled = false; b.textContent = T.payRetryBtn; setText("payRetryErr", msg || T.payRetryErr); };
      fetch(API + "/api/orders/pay-link", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit", body: JSON.stringify({ token: token }),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok && d.paid) { b.hidden = true; return setText("successText", T.successTextPaid); }
          if (!r.ok || !/^https:\/\//.test(d.payUrl || "")) return fail(r.status === 429 ? T.errRateLimit : d.error);
          var pay = $("payBtn");
          pay.href = d.payUrl; pay.textContent = T.payBtn || "Оплатити карткою онлайн"; pay.hidden = false;
          b.hidden = true;
          setText("successText", T.successTextPay);
        });
      }).catch(function () { fail(); });
    };
  }

  function onSuccess(data, body, fp) {
    var o = body.order, it = o.items[0];
    var id = data.number || o.id;
    storage.set(LS_LAST, { fp: fp, id: id, at: Date.now() });
    setSending(false);
    state.orderId = null; state.orderFp = null;

    $("orderForm").hidden = true;
    $("orderTitle").hidden = true; $("orderLead").hidden = true;
    setText("orderNo", id);
    setText("successSum", it.name + " · " + it.color + " × " + it.qty + " — " + money(o.total));
    // 18.12.2026: оплата лише карткою онлайн (monobank) — кнопка, якщо сервер повернув посилання.
    var pay = $("payBtn"), url = data && typeof data.payUrl === "string" && /^https:\/\//.test(data.payUrl) ? data.payUrl : "";
    if (pay) { pay.hidden = !url; if (url) { pay.href = url; pay.textContent = T.payBtn || "Оплатити карткою онлайн"; } }
    var token = data && /^[A-Za-z0-9_-]{1,64}$/.test(String(data.orderToken || "")) ? data.orderToken : "";
    setText("successText", url && T.successTextPay ? T.successTextPay : data.payRetry && token ? T.successTextRetry : T.successText);
    bindPayRetry(!url && data.payRetry ? token : "");
    // 26.12.2026: бот відкривається з міткою замовлення — статус і ТТН приходять у Telegram.
    var bot = (window.SITE_BRAND || {}).telegramBot, tg = $("tgStatusBtn");
    tg.hidden = !(token && bot);
    if (token && bot) { tg.href = "https://t.me/" + encodeURIComponent(bot) + "?start=" + token; tg.textContent = T.tgStatusBtn; }
    $("success").hidden = false;
    $("order").scrollIntoView({ block: "start", behavior: "smooth" });
    $("success").focus({ preventScroll: true });
    beacon("order_sent", it.id);
    pixel("PlaceAnOrder", { value: o.total, quantity: it.qty });
    updateSticky();
  }

  $("newOrderBtn").addEventListener("click", function () {
    $("success").hidden = true;
    $("orderForm").hidden = false;
    $("orderTitle").hidden = false;
    $("orderLead").hidden = false;
    hideAlert();
    setQty(1);
    renderPrice();
    $("fullName").focus();
  });

  /* ================= Кнопки «Купити» / липка панель ================= */

  document.querySelectorAll("[data-buy]").forEach(function (a) {
    a.addEventListener("click", function (e) {
      e.preventDefault();
      pixel("AddToCart", { value: priceOf(P(), C()), quantity: 1 });
      trackCheckout();
      var target = $("order");
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      target.focus({ preventScroll: true });
    });
  });
  $("orderForm").addEventListener("focusin", function (e) { if (e.target.matches("input")) trackCheckout(); });

  // Липка кнопка: лише коли не видно головної кнопки й форми, і поки не вводять текст
  var heroVisible = true, orderVisible = false, typing = false;
  var stickyOn = null;
  function updateSticky() {
    var on = !heroVisible && !orderVisible && !typing;
    if (on === stickyOn) return;
    stickyOn = on;
    $("sticky").classList.toggle("is-on", on);
    $("sticky").setAttribute("aria-hidden", on ? "false" : "true");
    $("stickyBuy").tabIndex = on ? 0 : -1;
    document.body.classList.toggle("has-sticky", on);
  }
  if ("IntersectionObserver" in window) {
    // Панель зʼявляється лише коли головну кнопку вже прогорнули вгору (без «мигання» біля порогу,
    // коли на iPhone ховається/зʼявляється адресний рядок і висота екрана змінюється).
    new IntersectionObserver(function (es) {
      var e = es[0];
      var next = e.isIntersecting || e.boundingClientRect.top > 0;
      if (next !== heroVisible) { heroVisible = next; updateSticky(); }
    }, { threshold: 0 })
      .observe($("heroBuy"));
    // Форма з'являється знизу екрана → панель ховається одразу, щоб не перекривати поля
    new IntersectionObserver(function (es) { orderVisible = es[0].isIntersecting; updateSticky(); }, { rootMargin: "0px 0px 80px 0px" })
      .observe($("order"));
  }
  document.addEventListener("focusin", function (e) {
    if (e.target.matches && e.target.matches("input, textarea, select")) { typing = true; updateSticky(); }
  });
  document.addEventListener("focusout", function () {
    setTimeout(function () {
      var a = document.activeElement;
      typing = !!(a && a.matches && a.matches("input, textarea, select"));
      updateSticky();
    }, 50);
  });
  var topbar = document.querySelector(".topbar"), scrolled = false;
  window.addEventListener("scroll", function () {
    var next = window.scrollY > 4;
    if (next !== scrolled) { scrolled = next; topbar.classList.toggle("is-scrolled", next); }
  }, { passive: true });

  /* ================= Живі ціни й наявність (тихо: помилка = запасні ціни з config.js) ================= */

  function loadCatalog() {
    if (!API || typeof fetch !== "function") return;
    fetch(API + "/api/public/catalog", { credentials: "omit" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (data) {
      if (!data || !Array.isArray(data.items) || !data.items.length) return;
      var idx = {};
      data.items.forEach(function (it) {
        if (!it) return;
        if (it.id) idx[String(it.id)] = it;
        if (it.slug && !idx[it.slug]) idx[String(it.slug)] = it;
      });
      var num = function (v) { var n = Number(v); return isFinite(n) && n > 0 ? n : null; };
      PRODUCTS.forEach(function (p) {
        p.colors.forEach(function (c) {
          var it = c.sku && idx[c.sku];
          if (!it) return;
          var price = num(it.price) || p.price;
          c.live = {
            price: price,
            oldPrice: num(it.oldPrice),
            // visible:false — колір прибрали з продажу в CRM: показуємо як «немає в наявності»
            inStock: it.inStock !== false && it.visible !== false,
          };
        });
      });
      renderModels();
      selectProduct(state.p, false, true);
    }).catch(function () { /* тихо: лишаються ціни з config.js */ })
      .then(function () { trackView(); }); // перша модель — вже з урахуванням наявності
  }

  /* ================= Аналітика (../track.js) та пікселі ================= */

  function beacon(ev, sku) {
    try { if (window.StanleyTrack && window.StanleyTrack.send) window.StanleyTrack.send(ev, sku ? String(sku).slice(0, 80) : undefined); } catch (e) {}
  }
  var lastViewed = "";
  function trackView() {
    var sku = skuOf(P(), C());
    if (sku === lastViewed) return;
    lastViewed = sku;
    beacon("product_view", sku);
    pixel("ViewContent", { value: priceOf(P(), C()) });
  }
  function trackCheckout() {
    if (state.checkoutSent) return;
    state.checkoutSent = true;
    beacon("checkout_start", skuOf(P(), C()));
  }

  var PIX = cfg.pixels || {};
  function loadTikTok(id) {
    !function (w, d, t) {
      w.TiktokAnalyticsObject = t; var ttq = w[t] = w[t] || [];
      ttq.methods = ["page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie"];
      ttq.setAndDefer = function (o, e) { o[e] = function () { o.push([e].concat(Array.prototype.slice.call(arguments, 0))); }; };
      for (var i = 0; i < ttq.methods.length; i++) ttq.setAndDefer(ttq, ttq.methods[i]);
      ttq.load = function (e) {
        var s = d.createElement("script"); s.async = true;
        s.src = "https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=" + encodeURIComponent(e) + "&lib=" + t;
        d.head.appendChild(s);
      };
      ttq.load(id); ttq.page();
    }(window, document, "ttq");
  }
  function loadMeta(id) {
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    window.fbq("init", id);
    window.fbq("track", "PageView");
  }
  var META_EVENT = { ViewContent: "ViewContent", AddToCart: "InitiateCheckout", PlaceAnOrder: "Purchase" };
  function pixel(ev, data) {
    var p = P(), c = C(), base = { content_id: skuOf(p, c), content_type: "product", content_name: p.name, currency: "UAH" };
    try { if (PIX.tiktok && window.ttq) window.ttq.track(ev, Object.assign({}, base, data || {})); } catch (e) {}
    try {
      if (PIX.meta && window.fbq) {
        window.fbq("track", META_EVENT[ev] || ev, Object.assign({ content_ids: [base.content_id], content_type: "product", currency: "UAH" }, data || {}));
      }
    } catch (e) {}
  }

  /* ================= Іконки ================= */

  function icon(name) {
    var p = {
      cold: '<path d="M12 2v20M4.9 6.5l14.2 11M4.9 17.5l14.2-11"/><path d="M9 3.5l3 2.5 3-2.5M9 20.5l3-2.5 3 2.5"/>',
      hot: '<path d="M8 3c0 2 2 2 2 4s-2 2-2 4M14 3c0 2 2 2 2 4s-2 2-2 4"/><path d="M4 14h16v1a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z"/>',
      volume: '<path d="M7 3h10l-1 18H8z"/><path d="M7.5 9h9"/>',
      steel: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
      lid: '<rect x="4" y="8" width="16" height="5" rx="2"/><path d="M14 8V3"/><path d="M6 13l1 8h10l1-8"/>',
      car: '<path d="M5 16l1.5-5h11L19 16"/><rect x="3" y="16" width="18" height="4" rx="1.5"/>',
      wash: '<path d="M4 7h16M7 7V4h10v3M6 7l1 13h10l1-13"/>',
      leaf: '<path d="M5 19c0-8 6-14 15-14 0 9-6 15-14 15"/><path d="M5 19l8-8"/>',
    };
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (p[name] || p.leaf) + "</svg>";
  }

  /* ================= Старт ================= */

  function initialProduct() {
    var want = "";
    try { want = (new URLSearchParams(location.search).get("model") || "").toLowerCase(); } catch (e) {}
    var find = function (k) {
      for (var i = 0; i < PRODUCTS.length; i++) {
        var p = PRODUCTS[i];
        if (k && (String(p.slug || "").toLowerCase() === k || String(p.id).toLowerCase() === k)) return i;
      }
      return -1;
    };
    var i = find(want);
    if (i < 0) i = find(String(cfg.defaultModel || "").toLowerCase());
    return i < 0 ? 0 : i;
  }

  state.p = initialProduct();
  renderStatic();
  selectProduct(state.p, false);
  setQty(1);
  // page_view шле сам track.js; product_view першої моделі — після відповіді каталогу
  if (API && typeof fetch === "function") loadCatalog(); else trackView();
  if (PIX.tiktok) { loadTikTok(PIX.tiktok); pixel("ViewContent", { value: priceOf(P(), C()) }); }
  if (PIX.meta) { loadMeta(PIX.meta); pixel("ViewContent", { value: priceOf(P(), C()) }); }
  if (location.hash === "#order") setTimeout(function () { $("order").scrollIntoView(); }, 50);
})();
