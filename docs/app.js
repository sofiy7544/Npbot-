/* StanSmay — магазин на одній сторінці (hash-маршрути).
 *
 * Розділи: #home, #shop[?cat=tumbler|acc], #product?id=…&c=…, #cart, #checkout, #confirmation,
 *          #shipping, #returns, #contact, #faq, #privacy, #terms, #wishlist, #orders.
 *
 * Чесність (рішення власника):
 *   - ціни, старі ціни й наявність — ТІЛЬКИ з catalog-data.json / CRM (catalog-sync.js), не з цього файлу;
 *   - характеристики термокухлів (об'єм, години тепла/холоду, підстаканник тощо) — лише те,
 *     що написано в catalog-data.json (p._facts / p._desc від catalog-sync.js);
 *   - жодних вигаданих відгуків, рейтингів, лічильників продажів, «залишилось N шт.», таймерів;
 *   - доставка й комісії — як у server/src/domain/shop-rules.ts (RULES нижче).
 *
 * Глобальні імена, на які спираються інші скрипти: PRODUCTS, COLORS, Cart (order-api.js,
 * catalog-sync.js, track.js), window._co (order-api.js), #f-city / #f-locker (автопідбір НП).
 */
"use strict";

/* ── Магазин ─────────────────────────────────────────────── */
const SB = window.SITE_BRAND || {};
const BRAND = {
  name: SB.name || "StanSmay",
  telegram: SB.telegramBot || "StanSmayBot",
  instagram: SB.instagram || "stansmay.ua",
  // Viber і телефон — лише якщо задані в site-config.js (порожньо = не показуються на сайті).
  viber: SB.viber || "",
  phone: SB.phone || "",
};
const LINKS = {
  tg: "https://t.me/" + BRAND.telegram,
  ig: "https://www.instagram.com/" + BRAND.instagram + "/",
  viber: BRAND.viber ? "viber://chat?number=%2B" + BRAND.viber.replace(/\D/g, "") : "",
  tel: BRAND.phone ? "tel:+" + BRAND.phone.replace(/\D/g, "") : "",
};
/** Посилання на Viber і телефон через роздільник sep — порожній рядок, якщо їх не задано. */
function optContacts(sep) {
  let s = "";
  if (LINKS.viber) s += sep + '<a href="' + LINKS.viber + '">Viber</a>';
  if (LINKS.tel) s += sep + '<a href="' + LINKS.tel + '">' + esc(BRAND.phone) + "</a>";
  return s;
}

/* Правила — ті самі, що магазин пише в Instagram (server/src/domain/shop-rules.ts). Змінили там — змініть тут.
   Доставку покупець оплачує Новій Пошті за її тарифами (у суму замовлення не входить);
   накладений платіж — з передоплатою 200 грн, НП бере за наложку 20 грн + 2%; повна оплата — без комісії.
   18.12.2026 (власник): оплата ЛИШЕ карткою онлайн (monobank: Apple Pay / Google Pay / картка), без переказу на ФОП. Відправка з Одеси за 1–2 дні. */
const RULES = {
  PREPAY_MIN: 200,
  NP_COD_FEE: "20 грн + 2%",
  SHIP_FROM: "Одеси",
  SHIP_DAYS: "1–2 дні",
  SHIP_NOTE: "за тарифами Нової Пошти",
  EXCHANGE: "Обмін протягом 14 днів, якщо товар не був у використанні (з доплатою різниці, якщо обираєте дорожчий). Брак чи пошкодження — обмін.",
};
function shippingCost() { return 0; }
function codFee() { return 0; }
const TERMS_SHORT = "Накладений платіж з передоплатою " + RULES.PREPAY_MIN + " грн або повна оплата — карткою онлайн · відправка з " + RULES.SHIP_FROM + " " + RULES.SHIP_DAYS;

/* ── Кольори ─────────────────────────────────────────────── */
const COLORS = {
  cream: { name_uk: "Ваніль", en: "Cream", hex: "#EFE9DA" },
  black: { name_uk: "Чорний", en: "Black", hex: "#2B2B2B" },
  rose: { name_uk: "Рожевий кварц", en: "Rose", hex: "#D8A5A0" },
  ash: { name_uk: "Попелястий", en: "Ash", hex: "#B7B2A8" },
  frost: { name_uk: "Іній", en: "Frost", hex: "#CFD9D8" },
  lilac: { name_uk: "Бузковий", en: "Lilac", hex: "#C4B6D6" },
  peri: { name_uk: "Перивінкл", en: "Peri", hex: "#9AA6D6" },
  peach: { name_uk: "Персиковий", en: "Peach", hex: "#E8B59A" },
  daffodil: { name_uk: "Нарцис", en: "Daffodil", hex: "#F2D774" },
  springGreen: { name_uk: "Весняна зелень", en: "Spring", hex: "#B9C9A6" },
  purpleDust: { name_uk: "Пурпуровий", en: "Purple", hex: "#7D6B9E" },
  blossom: { name_uk: "Квітковий", en: "Blossom", hex: "#E7C9D2" },
  cashmere: { name_uk: "Кашемір", en: "Cashmere", hex: "#E3D7C3" },
  chili: { name_uk: "Чилі", en: "Chili", hex: "#B6483A" },
  mocha: { name_uk: "Мокко", en: "Mocha", hex: "#7A5B48" },
  orange: { name_uk: "Помаранчевий", en: "Orange", hex: "#D98A3D" },
  orchid: { name_uk: "Орхідея", en: "Orchid", hex: "#CAA6C9" },
  pine: { name_uk: "Сосна", en: "Pine", hex: "#5E7560" },
  seaGlass: { name_uk: "Морське скло", en: "Seaglass", hex: "#A7C4BE" },
  spiral: { name_uk: "Спіраль", en: "Spiral", hex: "#9A8FB0" },
  juniper: { name_uk: "Ялівець", en: "Juniper", hex: "#6F8F7A" },
  pink: { name_uk: "Рожевий", en: "Pink", hex: "#E7B6C6" },
  chantilly: { name_uk: "Шантильї", en: "Chantilly", hex: "#EFE3E6" },
  ice: { name_uk: "Зимовий лід", en: "Ice", hex: "#DFEAF0" },
  blue: { name_uk: "Блакитний", en: "Blue", hex: "#9FB8D6" },
  coral: { name_uk: "Корал", en: "Coral", hex: "#F35A5A" },
  mist: { name_uk: "Серпанок", en: "Mist", hex: "#C3CDD1" },
  stone: { name_uk: "Камінь", en: "Stone", hex: "#CDC4B6" },
  clear: { name_uk: "Прозора", en: "Clear", hex: "#E8EFF2" },
  milky: { name_uk: "Молочна", en: "Milky", hex: "#F0EBE2" },
  white: { name_uk: "Біла", en: "White", hex: "#FFFFFF" },
  neutral: { name_uk: "Нейтральні", en: "Neutral", hex: "#D8CFC0" },
  green: { name_uk: "Зелені", en: "Green", hex: "#A8B59D" },
  gold: { name_uk: "Золото", en: "Gold", hex: "#C9A86A" },
  pomegranate: { name_uk: "Гранат", en: "Pomegranate", hex: "#9B2737" },
  celadon: { name_uk: "Селадон", en: "Celadon", hex: "#A8C4B0" },
};
function colorLabel(c) {
  const x = COLORS[c];
  if (!x) return c || "";
  return x.name_uk === x.en ? x.name_uk : x.name_uk + " (" + x.en + ")";
}

/* ── Фото (лише файли, що є в img/) ─────────────────────── */
function files(prefix, keyMap, views) {
  return function (c) {
    const k = (keyMap && keyMap[c]) || c;
    return (views[c] || views["*"] || ["front"]).map(v => "img/" + prefix + k + "-" + v + ".webp");
  };
}
const FB = ["front", "back"];
const FBL = ["front", "back", "lid"];

/* ── Товари ──────────────────────────────────────────────────
 * Порядок — як у каталозі CRM (catalog-data.json). price / compareAt — з catalog-sync.js.
 * inBox / features аксесуарів — описи сайту (без обіцянок щодо миття в посудомийці тощо). */
const PRODUCTS = [
  {
    id: "stanley-quencher-40", cat: "tumbler",
    name: "Stanley Quencher H2.0 FlowState 40oz", short: "Quencher H2.0 40oz",
    volume: "40oz", ml: 1180,
    colors: ["cream", "black", "rose", "ash", "frost", "lilac", "peri", "peach", "daffodil", "springGreen", "purpleDust"],
    images: files("q40-", { springGreen: "spring", purpleDust: "purple" }, {
      cream: FBL, black: FBL, ash: FBL, frost: FBL, daffodil: FBL,
      lilac: ["front", "lid", "detail"], peri: ["front", "lid", "detail"], "*": FB,
    }),
    lead: "Великий термокухоль з ручкою, трубочкою та кришкою FlowState.",
    inBox: ["Термокухоль", "Кришка FlowState", "Трубочка"],
    // 26.12.2026: лише те, що справді підходить: трубочки — для 30oz, кришка — для 14oz, набір BootStraw — для Quencher 20/30oz.
    accessories: ["acc-ornament-mini"],
  },
  {
    id: "stanley-protour-30", cat: "tumbler",
    name: "Stanley ProTour Flip Straw 30oz", short: "ProTour Flip Straw 30oz",
    volume: "30oz", ml: 880,
    colors: ["cream", "frost", "rose", "mocha", "orchid", "cashmere", "pine", "chili", "blossom", "peach", "orange", "daffodil", "springGreen", "seaGlass", "spiral"],
    images: files("pt30-", { seaGlass: "seaglass", springGreen: "spring" }, { cream: FBL, seaGlass: ["front"], "*": FB }),
    lead: "Термокухоль з відкидною трубочкою та кнопкою-фіксатором.",
    inBox: ["Термокухоль", "Кришка з відкидною трубочкою"],
    accessories: ["acc-carryall-30"],
  },
  {
    id: "stanley-protour-20", cat: "tumbler",
    name: "Stanley ProTour 20oz", short: "ProTour 20oz",
    volume: "20oz", ml: 590,
    colors: ["cream", "frost", "rose", "orchid", "peach", "daffodil", "juniper", "pine"],
    images: files("pt20-", null, { cream: FBL, "*": FB }),
    lead: "Компактний термокухоль, зручно брати з собою.",
    inBox: ["Термокухоль із кришкою"],
  },
  {
    id: "stanley-lsf-holiday", cat: "tumbler",
    name: "Stanley × LoveShackFancy Quencher 40oz", short: "LoveShackFancy Quencher 40oz",
    volume: "40oz", ml: 1180, badge: "Лімітована серія",
    colors: ["pink", "chantilly", "ice", "blue"],
    images: (c) => files("lsf-", null, { pink: FBL, chantilly: FBL, ice: ["front", "back", "detail"], blue: ["front", "back", "detail"] })(c)
      .concat(["img/lsf-editorial-snow.webp", "img/lsf-editorial-2.webp"]),
    lead: "Лімітована колаборація Stanley × LoveShackFancy з принтом і бантиком на трубочці.",
    inBox: ["Термокухоль", "Кришка FlowState", "Трубочка з бантиком"],
    accessories: ["acc-ornament-mini"],
  },
  {
    id: "acc-bootstraw-set", cat: "acc",
    name: "Набір Stanley: чохол на дно + накладка на трубочку", short: "Чохол на дно + накладка",
    colors: ["black", "pink", "stone", "ash"],
    images: c => ["quencher", "installed", "front"].map(v => "img/acc/bootstraw-" + c + "-" + v + ".webp"),
    lead: "Силіконовий чохол захищає дно термокухля від ударів, накладка закриває трубочку від пилу.",
    features: ["Для Quencher 20oz та 30oz", "Харчовий силікон", "Чохол на дно не ковзає"],
    inBox: ["Чохол на дно", "Накладка на трубочку"],
  },
  {
    id: "acc-carryall-30", cat: "acc",
    name: "Сумка Stanley Carry-All для термокухля 30oz", short: "Сумка Carry-All 30oz",
    colors: ["cream", "black", "lilac", "coral", "mist"],
    images: c => ({
      cream: ["front", "open", "detail"], black: ["front", "detail", "strap"], coral: ["front", "detail"], lilac: ["front", "detail"], mist: ["front"],
    }[c] || ["front"]).map(v => "img/acc/carryall-" + c + "-" + v + ".webp"),
    lead: "Сумка-тримач для термокухля з кишенями для телефону й дрібниць і ременем через плече.",
    features: ["Вміщує термокухоль 30oz", "Регульований ремінь через плече", "Відділення на блискавці", "Внутрішні та зовнішні кишені"],
    inBox: ["Сумка"],
  },
  {
    id: "acc-lid-14", cat: "acc",
    name: "Запасна кришка FlowState для Quencher 14oz", short: "Кришка FlowState 14oz",
    colors: ["clear", "milky", "white"],
    images: c => ["img/acc/lid-" + c + ".webp"],
    lead: "Заміна втраченої або зношеної кришки: отвір для трубочки, пиття через край і повне закриття.",
    features: ["Для Quencher H2.0 14oz", "3 позиції: трубочка / пиття / закрито"],
    inBox: ["Кришка"],
  },
  {
    id: "acc-ornament-mini", cat: "acc",
    name: "Ялинкова прикраса Stanley — міні-Quencher", short: "Прикраса міні-Quencher",
    colors: ["rose", "gold", "pomegranate", "celadon"],
    images: c => [1, 2, 3].map(n => "img/acc/ornament-" + c + "-" + n + ".webp"),
    lead: "Мініатюрна копія Quencher для ялинки або як доповнення до подарунка.",
    features: ["Висота близько 8 см", "Петелька для підвішування"],
    inBox: ["Прикраса"],
  },
  {
    id: "acc-straws-pack", cat: "acc",
    name: "Набір запасних трубочок Stanley", short: "Запасні трубочки",
    colors: ["neutral", "blue", "green"],
    images: c => ["front", "pack"].map(v => "img/acc/straws-" + c + "-" + v + ".webp"),
    lead: "Багаторазові трубочки на заміну — кілька штук в упаковці.",
    features: ["Для Quencher 30oz", "Кілька трубочок в упаковці"],
    inBox: ["Набір трубочок"],
  },
];
PRODUCTS.forEach(p => { p.price = null; p.compareAt = null; p._disabled = true; });

/* ── Утиліти ─────────────────────────────────────────────── */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NBSP = " ";
function fmt(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, NBSP) + NBSP + "₴";
}
function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}
const byId = id => PRODUCTS.find(p => p.id === id) || null;
const visible = p => p && !p._disabled && p.price;
const stockReady = () => !!(window.StanleyStock && window.StanleyStock.loaded());
/** Наявність відома лише з живих даних CRM; до того — «уточнюється». */
const stockLive = () => stockReady() && window.StanleyStock.source() === "live";
const isOut = (id, c) => !!(window.StanleyStock && window.StanleyStock.loaded() && window.StanleyStock.isOut(id, c));
function priceFor(id, c) {
  const x = window.StanleyStock && window.StanleyStock.priceOf ? window.StanleyStock.priceOf(id, c) : null;
  if (x) return x;
  const p = byId(id);
  return p && p.price ? { price: p.price, oldPrice: p.compareAt } : null;
}
window.sitePrice = (id, c) => { const x = priceFor(id, c); return x ? x.price : undefined; };
function firstColor(p) {
  return (p.colors || []).find(c => !isOut(p.id, c)) || (p.colors || [])[0] || null;
}
function imgFor(p, c) { return p.images(c || firstColor(p))[0]; }
function priceHtml(id, c, cls) {
  const x = priceFor(id, c);
  if (!x) return '<span class="price skel ' + (cls || "") + '">0000 ₴</span>';
  return '<span class="price ' + (cls || "") + '">' + fmt(x.price) +
    (x.oldPrice ? ' <s><span class="sr-only">Стара ціна </span>' + fmt(x.oldPrice) + "</s>" : "") + "</span>";
}
function productUrl(id, c) { return "#product?id=" + encodeURIComponent(id) + (c ? "&c=" + encodeURIComponent(c) : ""); }

const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.3-4.3"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v4h4"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  bag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14l-1.2 11.1a2 2 0 0 1-2 1.9H8.2a2 2 0 0 1-2-1.9L5 7z"/><path d="M9 7V6a3 3 0 0 1 6 0v1"/></svg>',
  prev: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  next: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};

/* ── Кошик / обране (ключі localStorage — як раніше) ───────── */
function normalizeLine(it) {
  if (!it || !it.id) return null;
  const al = window.STANLEY_CATALOG_MAP && window.STANLEY_CATALOG_MAP.alias(it.id);
  let id = it.id, color = it.color || null;
  if (al) { id = al.id; color = al.color || color; }
  const p = byId(id);
  if (!p) return null;
  if (!color || p.colors.indexOf(color) < 0) {
    if (p.colors.length === 1 || !it.color) color = p.colors[0]; else return null;
  }
  const qty = Math.max(1, Math.min(50, parseInt(it.qty, 10) || 1));
  return { id, color, qty };
}
const Cart = {
  items: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem("dua_cart") || "[]");
      const out = [];
      (Array.isArray(raw) ? raw : []).forEach(x => {
        const n = normalizeLine(x);
        if (!n) return;
        const ex = out.find(o => o.id === n.id && o.color === n.color);
        if (ex) ex.qty += n.qty; else out.push(n);
      });
      return out;
    } catch (e) { return []; }
  })(),
  save() {
    try { localStorage.setItem("dua_cart", JSON.stringify(this.items)); } catch (e) {}
    window.dispatchEvent(new CustomEvent("cartchange"));
  },
  add(id, qty = 1, color = null) {
    const ex = this.items.find(i => i.id === id && i.color === color);
    if (ex) ex.qty = Math.min(50, ex.qty + qty); else this.items.push({ id, qty, color });
    this.save();
    return true;
  },
  remove(id, color = null) { this.items = this.items.filter(i => !(i.id === id && i.color === color)); this.save(); },
  setQty(id, qty, color = null) {
    const it = this.items.find(i => i.id === id && i.color === color);
    if (it) { it.qty = Math.max(1, Math.min(50, qty)); this.save(); }
  },
  clear() { this.items = []; this.save(); },
  count() { return this.items.reduce((s, i) => s + i.qty, 0); },
  linePrice(i) { const x = priceFor(i.id, i.color); return x ? x.price : 0; },
  subtotal() { return this.items.reduce((s, i) => s + this.linePrice(i) * i.qty, 0); },
  unavailable() { return this.items.filter(i => { const p = byId(i.id); return !visible(p) || isOut(i.id, i.color); }); },
};
const Favs = {
  items: (() => { try { const a = JSON.parse(localStorage.getItem("dua_favs") || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } })(),
  save() { try { localStorage.setItem("dua_favs", JSON.stringify(this.items)); } catch (e) {} updateBadges(); },
  has(id) { return this.items.indexOf(id) >= 0; },
  toggle(id) { const i = this.items.indexOf(id); if (i < 0) this.items.push(id); else this.items.splice(i, 1); this.save(); return this.has(id); },
};

/* ── Маршрути ─────────────────────────────────────────────── */
const ALIAS_ROUTES = { "": "home", top: "shop", gallery: "home", sale: "shop", accessories: "shop", warranty: "returns",
  account: "orders", login: "orders", register: "orders", delivery: "shipping", contacts: "contact" };
function parseRoute() {
  const h = (location.hash || "").replace(/^#/, "");
  const [rawName, qs] = h.split("?");
  const params = new URLSearchParams(qs || "");
  let name = rawName || "home";
  if (name === "accessories") params.set("cat", "acc");
  if (ALIAS_ROUTES[name] !== undefined) name = ALIAS_ROUTES[name];
  if (name === "product") {
    const al = window.STANLEY_CATALOG_MAP && window.STANLEY_CATALOG_MAP.alias(params.get("id"));
    if (al) { params.set("id", al.id); if (al.color && !params.get("c")) params.set("c", al.color); }
  }
  return { name, params };
}

/* ── Каркас сторінки ─────────────────────────────────────── */
function setMeta(title, desc) {
  document.title = title;
  const m = $('meta[name="description"]');
  if (m && desc) m.setAttribute("content", desc);
}
function setProductLd(obj) {
  let s = $("#ld-product");
  if (!obj) { if (s) s.remove(); return; }
  if (!s) { s = document.createElement("script"); s.type = "application/ld+json"; s.id = "ld-product"; document.head.appendChild(s); }
  s.textContent = JSON.stringify(obj);
}
function updateBadges() {
  const n = Cart.count();
  const cc = $("#cartCount");
  if (cc) { cc.textContent = n; cc.hidden = !n; }
  const cb = $("#cartBtn");
  if (cb) cb.setAttribute("aria-label", n ? "Кошик, товарів: " + n : "Кошик, порожній");
  const fc = $("#favCount");
  if (fc) { fc.textContent = Favs.items.length; fc.hidden = !Favs.items.length; }
}
let toastT = null;
function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("show"), 2600);
}

/* ── Компоненти ──────────────────────────────────────────── */
function swatches(p, current, opts) {
  opts = opts || {};
  const max = opts.max || 99;
  const cols = p.colors.slice(0, max);
  const more = p.colors.length - cols.length;
  return '<div class="sw" role="group" aria-label="Колір">' + cols.map(c => {
    const oos = isOut(p.id, c);
    const lab = colorLabel(c) + (oos ? " — немає в наявності" : "");
    return '<button type="button" class="sw__b' + (oos ? " is-oos" : "") + '" data-swatch="' + esc(c) + '" data-pid="' + esc(p.id) +
      '" aria-pressed="' + (c === current) + '" aria-label="' + esc(lab) + '" title="' + esc(lab) + '"><span style="background:' + (COLORS[c] ? COLORS[c].hex : "#ccc") + '"></span></button>';
  }).join("") + (more > 0 ? '<a class="sw__more" href="' + productUrl(p.id) + '">+' + more + "</a>" : "") + "</div>";
}

function cardHtml(p, c) {
  c = c || firstColor(p);
  const out = isOut(p.id, c);
  const allOut = isOut(p.id, null);
  const n = p.colors.length;
  const meta = [p.ml ? (p.ml / 1000).toLocaleString("uk-UA") + " л" : "", n > 1 ? n + " " + plural(n, "колір", "кольори", "кольорів") : ""].filter(Boolean).join(" · ");
  const tag = allOut ? '<span class="card__tag card__tag--oos">Немає в наявності</span>' : (p.badge ? '<span class="card__tag">' + esc(p.badge) + "</span>" : "");
  return '<article class="card" data-card="' + esc(p.id) + '">' +
    '<a class="card__media" href="' + productUrl(p.id, c) + '" tabindex="-1" aria-hidden="true">' +
    '<img src="' + esc(imgFor(p, c)) + '" width="640" height="640" loading="lazy" decoding="async" alt="' + esc(p.name + (c ? " — " + colorLabel(c) : "")) + '">' + tag + "</a>" +
    '<div class="card__body">' +
    '<h3 class="card__title"><a href="' + productUrl(p.id, c) + '">' + esc(p.short) + "</a></h3>" +
    (meta ? '<p class="card__meta">' + esc(meta) + "</p>" : "") +
    (n > 1 ? swatches(p, c, { max: 6 }) : "") +
    '<div class="card__foot"><div data-card-price>' + priceHtml(p.id, c) + "</div>" +
    '<button type="button" class="btn btn--accent btn--sm' + (out ? " is-oos" : "") + '" data-add="' + esc(p.id) + '" data-color="' + esc(c) + '"' +
    (out ? ' aria-disabled="true"' : "") + ' aria-label="' + esc((out ? "Немає в наявності: " : "Додати в кошик: ") + p.short + ", " + colorLabel(c)) + '">' +
    (out ? "Немає в наявності" : "У кошик") + "</button></div></div></article>";
}

function sortList(list, sort) {
  const inStockFirst = (a, b) => (isOut(a.id, null) ? 1 : 0) - (isOut(b.id, null) ? 1 : 0);
  const arr = list.slice();
  if (sort === "price-asc") return arr.sort((a, b) => inStockFirst(a, b) || a.price - b.price);
  if (sort === "price-desc") return arr.sort((a, b) => inStockFirst(a, b) || b.price - a.price);
  return arr.sort(inStockFirst); // порядок каталогу CRM, наявні спочатку (стабільне сортування)
}
function gridHtml(list, row) {
  if (!stockReady()) {
    return '<div class="grid" aria-busy="true">' + Array.from({ length: 4 }, () =>
      '<div class="card"><div class="card__media skel" style="border-radius:0"></div><div class="card__body"><span class="skel" style="width:80%">.</span><span class="skel" style="width:40%">.</span></div></div>').join("") + "</div>";
  }
  if (!list.length) return '<p class="muted">Тут поки нічого немає.</p>';
  return '<div class="grid' + (row ? ' grid--row" style="--n:' + Math.min(5, Math.max(3, list.length)) : "") + '">' + list.map(p => cardHtml(p)).join("") + "</div>";
}

function faqItems(extra) {
  const items = [
    ["Це оригінальний Stanley?", "<p>Так, ми продаємо оригінальну продукцію Stanley. " + esc(BRAND.name) + " — незалежний магазин, не офіційний представник бренду. Найпростіше переконатися самому: оберіть накладений платіж і огляньте термокухоль у відділенні до оплати решти суми.</p>"],
    ["Як відрізнити оригінал від підробки?", "<p>Подивіться на якість нанесення логотипа й написів, маркування на дні, рівність покриття без патьоків і те, як щільно сідає кришка. Сумніваєтесь — надішліть нам фото в <a href=\"" + LINKS.tg + "\" target=\"_blank\" rel=\"noopener\">Telegram</a>, підкажемо. А у відділенні можна оглянути посилку перед оплатою.</p>"],
    ["Як оплатити?", "<p>Два варіанти: <b>накладений платіж із передоплатою " + RULES.PREPAY_MIN + " грн</b> (решту сплачуєте на пошті при отриманні; Нова Пошта бере за накладений платіж " + RULES.NP_COD_FEE + ") або <b>повна оплата</b> — без комісії. Платите карткою онлайн одразу після оформлення: Apple Pay, Google Pay або картка (monobank).</p>"],
    ["Скільки коштує доставка і коли я отримаю замовлення?", "<p>Доставку оплачує покупець " + RULES.SHIP_NOTE + " — у суму замовлення вона не входить. Відправляємо з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + " після оплати, зазвичай посилка в дорозі ще 1–2 дні.</p>"],
    ["Чому потрібна передоплата?", "<p>Передоплата " + RULES.PREPAY_MIN + " грн підтверджує замовлення й покриває доставку, якщо посилку не заберуть. Решту суми ви сплачуєте на пошті при отриманні.</p>"],
    ["Як обміняти товар?", "<p>" + RULES.EXCHANGE + " Напишіть нам — підкажемо, що робити. Деталі — на сторінці <a href=\"#returns\">Обмін і повернення</a>.</p>"],
    ["Як доглядати за термокухлем?", "<p>Перед першим використанням промийте теплою водою з м'яким засобом. Кришку й трубочку мийте окремо, не використовуйте абразиви. Правила миття для конкретної моделі дивіться в інструкції виробника на упаковці.</p>"],
  ];
  return '<div class="faq">' + (extra || []).concat(items).map(([q, a]) => "<details><summary>" + esc(q) + '</summary><div class="faq__a">' + a + "</div></details>").join("") + "</div>";
}

/* Питання й відповіді + зв'язок одним блоком */
function helpSection() {
  return '<section class="sec sec--sand" aria-labelledby="faqTitle"><div class="wrap help"><div class="help__side"><h2 id="faqTitle">Питання й відповіді</h2>' +
    "<p>Не знайшли свого? Напишіть нам — допоможемо обрати колір чи модель, перевіримо наявність і оформимо замовлення за вас.</p>" +
    '<div class="help__btns"><a class="btn btn--primary" href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a>' +
    '<a class="btn btn--ghost" href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a>' +
    (LINKS.viber ? '<a class="btn btn--ghost" href="' + LINKS.viber + '">Viber</a>' : "") + (LINKS.tel ? '<a class="btn btn--ghost" href="' + LINKS.tel + '">Подзвонити</a>' : "") + "</div></div>" + faqItems() + "</div></section>";
}
/* «Який термокухоль обрати»: лише моделі, що є в каталозі, ціни — з CRM */
const PICK_NOTES = {
  "stanley-quencher-40": "1,18 л · трубочка й ручка · на цілий день",
  "stanley-protour-30": "0,88 л · відкидна трубочка з фіксатором · у дорогу",
  "stanley-protour-20": "0,59 л · найлегший · щодня із собою",
};
function pickSection() {
  const list = Object.keys(PICK_NOTES).map(byId).filter(visible);
  if (!stockReady() || list.length < 2) return "";
  return '<section class="sec sec--sand" aria-labelledby="pickTitle"><div class="wrap pickm">' +
    '<img class="pickm__img" src="img/hero/pastel.webp" width="900" height="1350" loading="lazy" decoding="async" alt="Термокухлі Stanley Quencher пастельних кольорів">' +
    '<div><h2 id="pickTitle">Який термокухоль обрати</h2><p class="muted">Різниця — в об\'ємі та кришці.</p><ul class="pickm__list">' +
    list.map(p => '<li><a href="' + productUrl(p.id) + '"><b>' + esc(p.short) + "</b><i>" + (isOut(p.id, null) ? "Немає в наявності" : fmt(p.price)) + "</i><span>" + esc(PICK_NOTES[p.id]) + "</span></a></li>").join("") +
    "</ul></div></div></section>";
}

/* ── Головна ──────────────────────────────────────────────── */
// Лише знімки без старого водяного знака (28.12.2026).
const IG_PHOTOS = [
  ["g11", "Каву наливають у ванільний Stanley Quencher"],
  ["g10", "Чотири термокухлі Stanley Quencher поруч із коробками"],
  ["g13", "Зелений Stanley Quencher на білому столі"],
  ["g18", "Рожевий Stanley Quencher на білому столі"],
];
function viewHome() {
  const q = byId("stanley-quencher-40");
  let rail = "";
  if (stockReady() && visible(q)) {
    const cols = q.colors.slice().sort((a, b) => (isOut(q.id, a) ? 1 : 0) - (isOut(q.id, b) ? 1 : 0));
    rail = '<section class="sec" aria-labelledby="railTitle"><div class="wrap"><div class="sec__head"><div><h2 id="railTitle">Quencher 40oz — ' + cols.length + " " + plural(cols.length, "колір", "кольори", "кольорів") + "</h2>" +
      '<p class="muted">1,18 л · ручка, трубочка, кришка FlowState</p></div><a href="' + productUrl(q.id) + '">Усі деталі</a></div>' +
      '<div class="rail">' + cols.map(c => {
        const x = priceFor(q.id, c);
        return '<a href="' + productUrl(q.id, c) + '"><img src="' + esc(imgFor(q, c)) + '" width="640" height="640" loading="lazy" decoding="async" alt="Stanley Quencher 40oz, колір ' + esc(colorLabel(c)) + '">' +
          "<span>" + esc(colorLabel(c)) + "<i>" + (isOut(q.id, c) ? "Немає в наявності" : (x ? fmt(x.price) : "")) + "</i></span></a>";
      }).join("") + "</div></div></section>";
  }
  const list = sortList(PRODUCTS.filter(visible), "default");
  const cups = list.filter(p => p.cat === "tumbler"), accs = list.filter(p => p.cat === "acc");
  return rail +
    '<section class="sec" aria-labelledby="allTitle"><div class="wrap"><div class="sec__head"><h2 id="allTitle">Термокухлі</h2><a href="#shop">Увесь каталог</a></div>' + gridHtml(cups) + "</div></section>" +
    pickSection() +
    (accs.length ? '<section class="sec" aria-labelledby="accsTitle"><div class="wrap"><div class="sec__head"><h2 id="accsTitle">Аксесуари</h2><a href="#shop?cat=acc">Усі аксесуари</a></div>' + gridHtml(accs, true) + "</div></section>" : "") +
    '<section class="sec sec--sand" aria-labelledby="howTitle"><div class="wrap"><h2 id="howTitle">Як замовити</h2>' +
    '<ol class="steps"><li><h3>Оформлюєте за хвилину</h3><p>Без реєстрації: телефон, ім\'я, прізвище та відділення Нової Пошти.</p></li>' +
    "<li><h3>Платите карткою онлайн</h3><p>Передоплата " + RULES.PREPAY_MIN + " грн, решта на пошті (НП бере " + RULES.NP_COD_FEE + "), або вся сума без комісії. Apple Pay, Google Pay, картка.</p></li>" +
    "<li><h3>Отримуєте Новою Поштою</h3><p>Відправляємо з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + ", доставка за тарифами НП. Номер ТТН прийде в SMS.</p></li></ol></div></section>" +
    '<section class="sec" aria-labelledby="igTitle"><div class="wrap"><div class="sec__head"><div><h2 id="igTitle">З нашого Instagram</h2><p class="muted">Справжні фото товару з нашої сторінки @' + esc(BRAND.instagram) + "</p></div>" +
    '<a href="' + LINKS.ig + '" target="_blank" rel="noopener">Відкрити Instagram</a></div><div class="ig">' +
    IG_PHOTOS.map(([f, alt]) => '<img src="img/gallery/' + f + '.webp" width="724" height="1086" loading="lazy" decoding="async" alt="' + esc(alt) + ' — фото з нашого Instagram">').join("") + "</div></div></section>" +
    realPhotosSection() +
    /* Місце для СПРАВЖНІХ відгуків (з дозволу покупців). Приховано, доки власник їх не додасть:
       заповніть .reviews__list і приберіть атрибут hidden. Не вигадувати відгуки й оцінки. */
    '<section class="sec" id="reviews" data-reviews-slot hidden aria-labelledby="revTitle"><div class="wrap"><h2 id="revTitle">Відгуки покупців</h2><div class="reviews__list"></div></div></section>' +
    helpSection();
}

/* ── «Реальні фото від StanSmay»: медіатека CRM (позначка «сайт») ──
   GET {STANLEY_API_BASE}/api/public/media?tag=site → { items: [{ url, thumb, width, height, thumbWidth, thumbHeight, alt }] }.
   Блок прихований, доки фото немає (порожньо / сервер недоступний). Розміри задані атрибутами — без зсуву макета. */
const API_BASE = String(window.STANLEY_API_BASE || "").replace(/\/+$/, "");
let realPhotos = null; // null — ще не завантажували; [] — порожньо
let realPhotosLoading = false;
function realPhotosHtml(items) {
  return items.slice(0, 12).map(m => {
    const w = m.thumbWidth || 400, h = m.thumbHeight || 400;
    return '<a href="' + esc(API_BASE + m.url) + '" target="_blank" rel="noopener"><img src="' + esc(API_BASE + (m.thumb || m.url)) + '" width="' + w + '" height="' + h +
      '" loading="lazy" decoding="async" alt="' + esc(m.alt || "Фото товару від StanSmay") + '"></a>';
  }).join("");
}
function realPhotosSection() {
  const has = Array.isArray(realPhotos) && realPhotos.length > 0;
  return '<section class="sec" id="realPhotos" aria-labelledby="rpTitle"' + (has ? "" : " hidden") + '><div class="wrap"><div class="sec__head"><div><h2 id="rpTitle">Реальні фото від StanSmay</h2>' +
    '<p class="muted">Знімаємо самі — так товар виглядає насправді</p></div></div><div class="rp" data-rp>' + (has ? realPhotosHtml(realPhotos) : "") + "</div></div></section>";
}
function loadRealPhotos() {
  const sec = $("#realPhotos");
  if (!sec) return;
  if (realPhotos !== null) {
    if (realPhotos.length && sec.hidden) { $("[data-rp]", sec).innerHTML = realPhotosHtml(realPhotos); sec.hidden = false; }
    return;
  }
  if (!API_BASE || realPhotosLoading || typeof fetch !== "function") return;
  realPhotosLoading = true;
  fetch(API_BASE + "/api/public/media?tag=site", { headers: { Accept: "application/json" } })
    .then(r => r.ok ? r.json() : { items: [] })
    .then(d => { realPhotos = d && Array.isArray(d.items) ? d.items.filter(m => m && m.url) : []; })
    .catch(() => { realPhotos = []; })
    .then(() => {
      realPhotosLoading = false;
      const s2 = $("#realPhotos");
      if (s2 && realPhotos.length) { $("[data-rp]", s2).innerHTML = realPhotosHtml(realPhotos); s2.hidden = false; }
    });
}

/* ── «Повідомити, коли з'явиться» (лист очікування) ──
   POST {STANLEY_API_BASE}/api/public/waitlist { sku, phone, name?, website } — менеджер побачить у CRM;
   або Telegram-бот: t.me/<бот>?start=wl_<артикул> — бот сам напише один раз, коли товар з'явиться. */
function crmSku(id, color) {
  const m = window.STANLEY_CATALOG_MAP;
  return (m && typeof m.sku === "function" && m.sku(id, color)) || id;
}
function waitlistHtml(p, c) {
  const sku = crmSku(p.id, c);
  const bot = "https://t.me/" + BRAND.telegram + "?start=" + encodeURIComponent("wl_" + sku).slice(0, 64);
  return '<form class="wl" id="wlForm" data-sku="' + esc(sku) + '" novalidate><p class="wl__t">Повідомимо, коли з\'явиться</p>' +
    '<a class="btn btn--primary btn--block" href="' + esc(bot) + '" target="_blank" rel="noopener">Повідомити в Telegram</a>' +
    '<p class="wl__or">або залиште телефон — менеджер напише:</p>' +
    '<div class="wl__row"><label class="sr-only" for="wl-phone">Телефон</label><input class="input" id="wl-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="+380 67 123 45 67" required>' +
    '<button type="submit" class="btn btn--ghost">Повідомити</button></div>' +
    '<div class="sr-only" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>' +
    '<p class="wl__msg" role="status" aria-live="polite"></p></form>';
}
document.addEventListener("submit", e => {
  const f = e.target;
  if (!f || f.id !== "wlForm") return;
  e.preventDefault();
  const msg = $(".wl__msg", f), btn = $("button[type=submit]", f);
  const digits = String(f.phone.value || "").replace(/\D/g, "");
  if (digits.length < 9) { msg.textContent = "Вкажіть номер телефону повністю"; return; }
  if (!API_BASE) { msg.innerHTML = 'Напишіть нам у <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a> — повідомимо.'; return; }
  btn.disabled = true;
  msg.textContent = "Надсилаємо…";
  fetch(API_BASE + "/api/public/waitlist", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sku: f.dataset.sku, phone: f.phone.value.trim(), website: f.website.value || "" }),
  }).then(r => r.json().catch(() => ({})).then(d => ({ ok: r.ok && d.ok !== false, d })))
    .then(({ ok, d }) => {
      msg.textContent = ok ? "Дякуємо! Повідомимо, щойно товар з'явиться." : (d && d.error) || "Не вдалося надіслати. Спробуйте ще раз або напишіть нам.";
      if (!ok) btn.disabled = false;
    })
    .catch(() => { msg.textContent = "Не вдалося надіслати. Перевірте інтернет або напишіть нам у Telegram."; btn.disabled = false; });
});

/* ── Каталог ─────────────────────────────────────────────── */
function viewShop(params) {
  const cat = params.get("cat");
  const sort = params.get("sort") || "default";
  const all = PRODUCTS.filter(visible);
  const list = sortList(all.filter(p => !cat || p.cat === cat), sort);
  const chip = (c, label) => {
    const q = new URLSearchParams(); if (c) q.set("cat", c); if (sort !== "default") q.set("sort", sort);
    const href = "#shop" + (q.toString() ? "?" + q : "");
    return '<a class="chip" href="' + href + '"' + ((cat || "") === c ? ' aria-current="page"' : "") + ">" + label + "</a>";
  };
  const title = cat === "acc" ? "Аксесуари" : cat === "tumbler" ? "Термокухлі" : "Каталог";
  return '<div class="wrap"><section class="sec" aria-labelledby="shopTitle" style="padding-top:20px"><h1 id="shopTitle">' + title + "</h1>" +
    '<div class="toolbar"><nav class="chips" aria-label="Категорії">' + chip("", "Усі") + chip("tumbler", "Термокухлі") + chip("acc", "Аксесуари") + "</nav>" +
    '<label class="small"><span class="sr-only">Сортування</span><select class="select" data-sort>' +
    [["default", "Спочатку наявні"], ["price-asc", "Дешевші спочатку"], ["price-desc", "Дорожчі спочатку"]]
      .map(([v, l]) => '<option value="' + v + '"' + (v === sort ? " selected" : "") + ">" + l + "</option>").join("") +
    "</select></label></div>" +
    (cat || !stockReady() ? gridHtml(list)
      : '<h2 class="shop__h">Термокухлі</h2>' + gridHtml(list.filter(p => p.cat === "tumbler")) + '<h2 class="shop__h">Аксесуари</h2>' + gridHtml(list.filter(p => p.cat === "acc"), true)) + "</section></div>";
}

/* ── Сторінка товару ─────────────────────────────────────── */
let pdpState = { id: null, color: null };
function viewProduct(params) {
  const p = byId(params.get("id"));
  if (!p) return viewNotFound();
  if (!stockReady()) {
    return '<div class="wrap"><div class="pdp" aria-busy="true" style="padding-top:16px"><div class="gal"><div class="gal__track"><img src="' + esc(imgFor(p, params.get("c"))) + '" width="640" height="640" alt="' + esc(p.name) + '"></div></div>' +
      '<div class="pdp__info"><p class="pdp__brand">Stanley</p><h1>' + esc(p.name) + '</h1><p><span class="skel" style="display:inline-block;width:140px">.</span></p></div></div></div>';
  }
  if (!visible(p)) {
    return '<div class="wrap"><div class="empty"><h1>Цього товару зараз немає в каталозі</h1><p class="muted">Напишіть нам — підкажемо, коли з\'явиться, або порадимо схожий.</p>' +
      '<p><a class="btn btn--primary" href="#shop">До каталогу</a> <a class="btn btn--ghost" href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a></p></div></div>';
  }
  let c = params.get("c");
  if (!c || p.colors.indexOf(c) < 0) c = firstColor(p);
  pdpState = { id: p.id, color: c };
  const imgs = p.images(c);
  const out = isOut(p.id, c);
  const x = priceFor(p.id, c);
  const facts = p.cat === "tumbler" ? (p._facts || []) : (p.features || []);
  const desc = p.cat === "tumbler" ? (p._desc || p.lead) : p.lead;
  const accs = (p.accessories || []).map(byId).filter(a => visible(a));
  const others = sortList(PRODUCTS.filter(o => visible(o) && o.cat === p.cat && o.id !== p.id), "default").slice(0, 4);
  const catLabel = p.cat === "acc" ? "Аксесуари" : "Термокухлі";
  const productFaq = [
    ["Що буде, якщо колір на фото відрізняється?", "<p>Фото — товару, який ми продаємо, але відтінок на екрані може трохи відрізнятися. Якщо колір не той, що ви чекали, і товар не був у використанні — обміняємо протягом 14 днів. Перед відправкою можемо надіслати фото саме вашого кухля.</p>"],
  ];
  return '<div class="wrap">' +
    '<nav aria-label="Навігація"><p class="crumbs"><a href="#shop">Каталог</a> / <a href="#shop?cat=' + p.cat + '">' + catLabel + "</a> / " + esc(p.short) + "</p></nav>" +
    '<div class="pdp">' +
    '<div class="gal" data-gal>' +
    '<div class="gal__track" tabindex="0" role="region" aria-label="Фото товару, гортайте вбік">' +
    imgs.map((src, i) => '<img src="' + esc(src) + '" width="640" height="640" ' + (i ? 'loading="lazy" ' : 'fetchpriority="high" ') + 'decoding="async" alt="' + esc(p.name + ", колір " + colorLabel(c) + (i ? ", фото " + (i + 1) : "")) + '">').join("") +
    "</div>" +
    (imgs.length > 1 ? '<span class="gal__count" aria-hidden="true"><span data-gal-i>1</span>/' + imgs.length + "</span>" +
      '<button type="button" class="gal__nav gal__nav--prev" data-gal-step="-1" aria-label="Попереднє фото">' + ICON.prev + "</button>" +
      '<button type="button" class="gal__nav gal__nav--next" data-gal-step="1" aria-label="Наступне фото">' + ICON.next + "</button>" : "") +
    (imgs.length > 1 ? '<div class="thumbs" role="group" aria-label="Мініатюри фото">' + imgs.map((src, i) =>
      '<button type="button" data-thumb="' + i + '" aria-label="Фото ' + (i + 1) + " з " + imgs.length + '"' + (i ? "" : ' aria-current="true"') + '><img src="' + esc(src) + '" width="120" height="120" loading="lazy" decoding="async" alt=""></button>').join("") + "</div>" : "") +
    "</div>" +
    '<div class="pdp__info">' +
    '<p class="pdp__brand">Stanley' + (p.badge ? " · " + esc(p.badge) : "") + "</p>" +
    "<h1>" + esc(p.name) + "</h1>" +
    (p.ml ? '<p class="pdp__sub">' + (p.ml / 1000).toLocaleString("uk-UA") + " л · " + esc(p.volume) + "</p>" : "") +
    '<div class="pdp__price">' + priceHtml(p.id, c, "price--lg") + (out ? '<span class="stock stock--out">Немає в наявності</span>' : stockLive() ? '<span class="stock stock--in">У наявності</span>' : '<span class="stock stock--wait">Наявність уточнюється</span>') + "</div>" +
    (p.colors.length > 1 ? '<p class="opt-label" id="colorLbl">Колір: <span>' + esc(colorLabel(c)) + "</span></p>" + swatches(p, c) : '<p class="opt-label">Колір: <span>' + esc(colorLabel(c)) + "</span></p>") +
    '<div class="buy">' +
    (out
      ? waitlistHtml(p, c)
      : '<button type="button" class="btn btn--primary btn--block" id="addBtn" data-add="' + esc(p.id) + '" data-color="' + esc(c) + '">' + ICON.bag + "Додати в кошик" + (x ? " · " + fmt(x.price) : "") + "</button>") +
    '<button type="button" class="fav" data-fav="' + esc(p.id) + '" aria-pressed="' + Favs.has(p.id) + '" aria-label="' + (Favs.has(p.id) ? "Прибрати з обраного" : "Додати в обране") + '">' + ICON.heart + "</button></div>" +
    accs.filter(a => !isOut(a.id, null)).map(a => {
      const ac = a.colors.find(k => !isOut(a.id, k)) || firstColor(a), ax = priceFor(a.id, ac);
      return '<div class="fits"><img src="' + esc(imgFor(a, ac)) + '" width="64" height="64" loading="lazy" decoding="async" alt=""><a href="' + productUrl(a.id, ac) + '">' + esc(a.short) +
        "<small>Додайте до замовлення" + (ax ? " · " + fmt(ax.price) : "") + '</small></a><button type="button" class="btn btn--ghost btn--sm" data-add="' + esc(a.id) + '" data-color="' + esc(ac) + '" aria-label="Додати в кошик: ' + esc(a.short + ", " + colorLabel(ac)) + '">Додати</button></div>';
    }).join("") +
    '<p class="help-line">Є питання? <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a> · <a href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a>' + optContacts(" · ") + "</p>" +
    '<ul class="assure">' +
    "<li>" + ICON.truck + "<span><b>Відправка з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + " Новою Поштою.</b> Доставку оплачуєте " + RULES.SHIP_NOTE + ".</span></li>" +
    "<li>" + ICON.eye + "<span><b>Накладений платіж із передоплатою " + RULES.PREPAY_MIN + " грн або повна оплата — карткою онлайн.</b> За накладений платіж НП бере " + RULES.NP_COD_FEE + "; при повній оплаті комісії немає.</span></li>" +
    "<li>" + ICON.back + '<span><b>Обмін, якщо не у використанні; брак — обмін.</b> <a href="#returns">Умови обміну</a></span></li>' +
    "<li>" + ICON.shield + "<span>Оригінальна продукція Stanley.</span></li>" +
    "</ul>" +
    '</div><div class="pdp__more">' +
    '<section class="pdp-sec" aria-labelledby="aboutTitle"><h2 id="aboutTitle">Про товар</h2><p>' + esc(desc) + "</p>" +
    (facts.length ? '<ul class="facts">' + facts.map(f => "<li>" + esc(f) + "</li>").join("") + "</ul>" : "") + "</section>" +
    (p.inBox && p.inBox.length ? '<section class="pdp-sec" aria-labelledby="boxTitle"><h2 id="boxTitle">Що в коробці</h2><ul class="facts">' + p.inBox.map(f => "<li>" + esc(f) + "</li>").join("") + "</ul></section>" : "") +
    '<section class="pdp-sec" aria-labelledby="pfaqTitle"><h2 id="pfaqTitle">Питання й відповіді</h2>' + faqItems(productFaq) + "</section>" +
    "</div></div>" +
    (others.length ? '<section class="sec" aria-labelledby="accTitle" style="padding-top:8px"><div class="sec__head"><h2 id="accTitle">' + (p.cat === "acc" ? "Інші аксесуари" : "Інші термокухлі") + '</h2><a href="#shop">Увесь каталог</a></div>' + gridHtml(others, true) + "</section>" : "") +
    "</div>";
}
function productLd(p, c) {
  const x = priceFor(p.id, c);
  if (!x) return null;
  const map = window.STANLEY_CATALOG_MAP;
  const url = "https://stanleybrand.com.ua/" + productUrl(p.id, c);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name + (p.colors.length > 1 ? " · " + COLORS[c].en : ""),
    image: p.images(c).map(s => "https://stanleybrand.com.ua/" + s),
    description: p.cat === "tumbler" ? (p._desc || p.lead) : p.lead,
    brand: { "@type": "Brand", name: "Stanley" },
    sku: (map && map.sku(p.id, c)) || p.id,
    color: COLORS[c] ? COLORS[c].en : undefined,
    offers: {
      "@type": "Offer",
      url,
      price: String(x.price),
      priceCurrency: "UAH",
      itemCondition: "https://schema.org/NewCondition",
      availability: !stockLive() ? undefined : isOut(p.id, c) ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
      seller: { "@type": "Organization", name: BRAND.name },
      // Доставку оплачує покупець за тарифами НП — фіксованої вартості немає, тому shippingDetails не вказуємо.
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy", applicableCountry: "UA",
        returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow", merchantReturnDays: 14,
      },
    },
  };
}

/* ── Кошик ───────────────────────────────────────────────── */
function shipProgress() {
  return '<div class="ship-prog is-free">' + esc(TERMS_SHORT) + "</div>";
}
function linesHtml() {
  return Cart.items.map(i => {
    const p = byId(i.id);
    if (!p) return "";
    const lp = Cart.linePrice(i);
    const bad = !visible(p) || isOut(i.id, i.color);
    return '<div class="line"><img src="' + esc(imgFor(p, i.color)) + '" width="72" height="72" loading="lazy" alt="">' +
      '<div><a class="line__name" href="' + productUrl(p.id, i.color) + '">' + esc(p.short) + "</a>" +
      '<p class="line__meta">' + esc(colorLabel(i.color)) + (lp ? " · " + fmt(lp) : "") + "</p>" +
      '<div class="line__row"><div class="qty" role="group" aria-label="Кількість">' +
      '<button type="button" data-dec="' + esc(i.id) + '" data-color="' + esc(i.color) + '" aria-label="Менше"' + (i.qty <= 1 ? " disabled" : "") + ">−</button>" +
      "<output aria-live=\"polite\">" + i.qty + "</output>" +
      '<button type="button" data-inc="' + esc(i.id) + '" data-color="' + esc(i.color) + '" aria-label="Більше">+</button></div>' +
      "<b>" + (lp ? fmt(lp * i.qty) : "") + "</b></div>" +
      '<button type="button" class="line__rm" data-rm="' + esc(i.id) + '" data-color="' + esc(i.color) + '">Видалити</button>' +
      (bad ? '<p class="line__warn">Немає в наявності — приберіть, щоб оформити замовлення</p>' : "") +
      "</div></div>";
  }).join("");
}
function cartSummary() {
  const goods = Cart.subtotal();
  return '<dl class="sum"><div><dt>Товари</dt><dd>' + fmt(goods) + "</dd></div>" +
    "<div><dt>Доставка</dt><dd>" + RULES.SHIP_NOTE + "</dd></div>" +
    '<div class="sum__total"><dt>Разом за товари</dt><dd>' + fmt(goods) + "</dd></div></dl>" +
    '<p class="note">Доставку оплачуєте Новій Пошті при отриманні. Накладений платіж — з передоплатою ' + RULES.PREPAY_MIN + " грн карткою онлайн (комісія НП " + RULES.NP_COD_FEE + "), повна оплата карткою онлайн — без комісії.</p>";
}
function emptyCart() {
  return '<div class="empty"><h2>Кошик порожній</h2><p class="muted">Оберіть колір Quencher або подивіться весь каталог.</p><a class="btn btn--primary" href="#shop">До каталогу</a></div>';
}
function renderDrawer() {
  const body = $("#drawerBody"), foot = $("#drawerFoot");
  if (!body) return;
  const n = Cart.count();
  $("#drawerTitle").textContent = n ? "Кошик · " + n + " " + plural(n, "товар", "товари", "товарів") : "Кошик";
  if (!n) { body.innerHTML = emptyCart(); foot.innerHTML = ""; return; }
  body.innerHTML = shipProgress(Cart.subtotal()) + linesHtml();
  foot.innerHTML = cartSummary() + '<a class="btn btn--primary btn--block" href="#checkout" data-go-checkout' + (Cart.unavailable().length ? ' aria-disabled="true"' : "") + ">Оформити замовлення</a>" +
    '<p class="note" style="text-align:center">Без реєстрації · оплата карткою онлайн: передоплата ' + RULES.PREPAY_MIN + " ₴ або вся сума</p>";
}
let lastFocus = null;
function openCart() {
  const d = $("#drawer");
  lastFocus = document.activeElement;
  renderDrawer();
  d.classList.add("open");
  d.setAttribute("aria-hidden", "false");
  $("#cartBtn").setAttribute("aria-expanded", "true");
  document.body.style.overflow = "hidden";
  const f = $("#drawer [data-close-cart].iconbtn");
  if (f) f.focus();
}
function closeCart() {
  const d = $("#drawer");
  if (!d.classList.contains("open")) return;
  d.classList.remove("open");
  d.setAttribute("aria-hidden", "true");
  $("#cartBtn").setAttribute("aria-expanded", "false");
  document.body.style.overflow = "";
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}
function viewCart() {
  const n = Cart.count();
  return '<div class="wrap" style="max-width:760px"><section class="sec" style="padding-top:20px"><h1>Кошик</h1>' +
    (n ? shipProgress(Cart.subtotal()) + linesHtml() + '<div class="box" style="margin-top:16px">' + cartSummary() +
      '<a class="btn btn--primary btn--block" href="#checkout">Оформити замовлення</a></div>' : emptyCart()) + "</section></div>";
}

/* ── Оформлення ──────────────────────────────────────────── */
const CO_KEY = "stansmay_checkout";
const CO = (() => {
  // mode: "order" — повне оформлення; "callback" — лише ім'я й телефон, решту уточнить менеджер
  // (server/src/presentation/http/site-order.ts → isCallbackOrder).
  // Вибір «Передзвоніть мені» прибрано (18.12.2026): телефону в магазині немає, дзвонити нікому.
  // Режим завжди "order"; код режиму "callback" лишається на випадок, якщо вибір повернуть.
  const d = { mode: "order", phone: "", firstName: "", lastName: "", city: "", locker: "", shipping: "np-branch", payment: "cod", comment: "" };
  try { Object.assign(d, JSON.parse(sessionStorage.getItem(CO_KEY) || "{}")); } catch (e) {}
  if (!["np-branch", "np-locker", "np-courier"].includes(d.shipping)) d.shipping = "np-branch";
  if (d.payment !== "card") d.payment = "cod";
  d.mode = "order";
  return d;
})();
window._co = CO; // order-api.js читає _co.shipping
function saveCo() { try { const c = Object.assign({}, CO); delete c._orderId; sessionStorage.setItem(CO_KEY, JSON.stringify(c)); } catch (e) {} }
function isCallback() { return CO.mode === "callback"; }
function coTotals() {
  const goods = Cart.subtotal();
  // «Передзвоніть мені»: доставку й комісію менеджер порахує після дзвінка.
  if (isCallback()) return { goods, ship: 0, cod: 0, total: goods, prepay: 0, callback: true };
  // Доставка й комісія НП у суму не входять (сплачуються Новій Пошті при отриманні).
  const prepay = CO.payment === "cod" ? Math.min(RULES.PREPAY_MIN, goods) : 0;
  return { goods, ship: 0, cod: 0, total: goods, prepay };
}
function phoneDigits(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (d.startsWith("380")) d = d.slice(3);
  else if (d.startsWith("80") && d.length === 11) d = d.slice(2);
  else if (d.startsWith("0") && d.length >= 10) d = d.slice(1);
  return d.slice(0, 9);
}
function phoneFormat(d) {
  const p = [d.slice(0, 2), d.slice(2, 5), d.slice(5, 7), d.slice(7, 9)].filter(Boolean);
  return p.join(" ");
}
const UA_OPERATORS = ["39", "50", "63", "66", "67", "68", "73", "75", "77", "91", "92", "93", "94", "95", "96", "97", "98", "99"];
function validate(field) {
  const v = String(CO[field] || "").trim();
  switch (field) {
    case "phone": {
      const d = phoneDigits(v);
      if (!d) return "Вкажіть номер телефону — на нього прийде SMS від Нової Пошти";
      if (d.length < 9) return "Не вистачає цифр: потрібно 9 цифр після +380, напр. 67 123 45 67";
      if (UA_OPERATORS.indexOf(d.slice(0, 2)) < 0) return "Код оператора «0" + d.slice(0, 2) + "» не схожий на мобільний — перевірте номер";
      // 18.12.2026: явно вигаданий номер (000 00 00, 111 11 11 …) — як і на сервері.
      if (/^(\d)\1{6}$/.test(d.slice(2))) return "Перевірте номер — схоже, він вигаданий. На нього прийде SMS від Нової Пошти з номером ТТН";
      return "";
    }
    case "firstName": return v.length < 2 ? "Вкажіть ім'я отримувача — як у документі, для видачі посилки" : (/\d/.test(v) ? "Ім'я не має містити цифр" : "");
    case "lastName": return v.length < 2 ? "Вкажіть прізвище — Нова Пошта видає посилку за прізвищем" : (/\d/.test(v) ? "Прізвище не має містити цифр" : "");
    case "city": return v.length < 2 ? "Вкажіть місто або село — почніть вводити й оберіть зі списку" : "";
    case "locker":
      if (CO.shipping === "np-courier") return v.length < 5 ? "Вкажіть адресу: вулиця, будинок, квартира" : "";
      if (!v) return CO.shipping === "np-locker" ? "Оберіть поштомат зі списку або вкажіть його номер" : "Оберіть відділення зі списку або вкажіть його номер";
      // 26.12.2026: «вул. Садова 5» — не номер відділення: без номера ТТН не створити.
      if (!(window.StanleyOrders && window.StanleyOrders.lockerPicked && window.StanleyOrders.lockerPicked(CO.locker)) && window.npNumberFromText && !window.npNumberFromText(v)) {
        return CO.shipping === "np-locker" ? "Не бачимо номера поштомата — оберіть його зі списку або напишіть, напр. «Поштомат №12345»" : "Не бачимо номера відділення — оберіть його зі списку або напишіть, напр. «Відділення №5»";
      }
      return "";
  }
  return "";
}
function setErr(field, msg) {
  const box = document.querySelector('[data-field="' + field + '"]');
  if (!box) return;
  box.classList.toggle("has-err", !!msg);
  const e = box.querySelector(".err");
  if (e) e.textContent = msg || "";
  const input = box.querySelector("input,textarea");
  if (input) input.setAttribute("aria-invalid", msg ? "true" : "false");
}
function lockerLabel() {
  return CO.shipping === "np-courier" ? ["Адреса доставки", "вул. Хрещатик, 1, кв. 5", "street-address"]
    : CO.shipping === "np-locker" ? ["Поштомат", "Почніть вводити номер або адресу", "off"]
    : ["Відділення", "Почніть вводити номер або адресу", "off"];
}
function optHtml(name, value, title, sub, price) {
  const on = CO[name === "ship" ? "shipping" : name === "mode" ? "mode" : "payment"] === value;
  return '<label class="opt' + (on ? " is-on" : "") + '"><input type="radio" name="' + name + '" value="' + value + '"' + (on ? " checked" : "") + ">" +
    '<span class="opt__t">' + title + (sub ? "<small>" + sub + "</small>" : "") + "</span>" + (price != null ? '<span class="opt__p" data-opt-price="' + value + '">' + price + "</span>" : "") + "</label>";
}
function coSummaryHtml() {
  const t = coTotals();
  return '<ul class="minis">' + Cart.items.map(i => {
    const p = byId(i.id); if (!p) return "";
    return '<li><img src="' + esc(imgFor(p, i.color)) + '" width="52" height="52" alt=""><span><b>' + esc(p.short) + "</b><br>" + esc(colorLabel(i.color)) + " × " + i.qty + "</span><b>" + fmt(Cart.linePrice(i) * i.qty) + "</b></li>";
  }).join("") + "</ul>" +
    '<dl class="sum"><div><dt>Товари</dt><dd>' + fmt(t.goods) + "</dd></div>" +
    "<div><dt>Доставка</dt><dd>" + RULES.SHIP_NOTE + "</dd></div>" +
    '<div class="sum__total"><dt>' + (t.callback ? "Товари разом" : "Сума замовлення") + "</dt><dd>" + fmt(t.total) + "</dd></div>" +
    (t.prepay ? "<div><dt>Передоплата карткою онлайн</dt><dd>" + fmt(t.prepay) + "</dd></div><div><dt>Решта — на пошті</dt><dd>" + fmt(t.total - t.prepay) + "</dd></div>" : "") +
    "</dl>" +
    '<p class="note">' + (t.prepay ? "За накладений платіж Нова Пошта бере " + RULES.NP_COD_FEE + ". " : "") + "Доставку оплачуєте Новій Пошті " + RULES.SHIP_NOTE + ".</p>";
}
/** Напис кнопки із сумою, яку платять карткою зараз: накладений платіж — лише передоплата, повна оплата — уся сума. */
function dueNowText(t) { return t.prepay ? "Підтвердити · зараз " + fmt(t.prepay) : "Підтвердити замовлення · " + fmt(t.total); }
function submitLabel(t) {
  return isCallback() ? "Передзвоніть мені" : '<span data-co-total>' + dueNowText(t) + "</span>";
}
function viewCheckout() {
  if (!Cart.count()) return '<div class="wrap">' + emptyCart() + "</div>";
  const t = coTotals();
  const [lLab, lPh, lAc] = lockerLabel();
  const shipP = () => "тариф НП";
  return '<div class="wrap"><div class="co">' +
    '<aside class="co__aside"><details class="box co-sum"' + (window.innerWidth >= 960 ? " open" : "") + '><summary><span>Ваше замовлення · ' + Cart.count() + " шт.</span><span data-co-total-top>" + fmt(t.total) + "</span></summary>" +
    '<div data-co-summary>' + coSummaryHtml() + "</div></details></aside>" +
    '<form class="co__form" id="coForm" novalidate>' +
    '<h1>Оформлення замовлення</h1><p class="muted small" style="margin:4px 0 16px">Без реєстрації. Замовлення підтвердиться одразу після оплати карткою.</p>' +
    '<fieldset class="fs"><legend>Отримувач</legend>' +
    '<div class="field" data-field="phone"><label for="f-phone">Телефон</label><div class="tel"><span class="tel__pre" aria-hidden="true">+380</span>' +
    '<input class="input" id="f-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="67 123 45 67" value="' + esc(phoneFormat(phoneDigits(CO.phone))) + '" aria-describedby="f-phone-h f-phone-e" required></div>' +
    '<span class="hint" id="f-phone-h">Для SMS з номером ТТН і підтвердження замовлення</span><div class="err" id="f-phone-e" role="alert"></div></div>' +
    '<div class="row2"><div class="field" data-field="firstName"><label for="f-first">Ім\'я</label><input class="input" id="f-first" name="firstName" autocomplete="given-name" autocapitalize="words" value="' + esc(CO.firstName) + '" aria-describedby="f-first-e" required><div class="err" id="f-first-e" role="alert"></div></div>' +
    '<div class="field" data-field="lastName" data-full-only' + (isCallback() ? " hidden" : "") + '><label for="f-last">Прізвище</label><input class="input" id="f-last" name="lastName" autocomplete="family-name" autocapitalize="words" value="' + esc(CO.lastName) + '" aria-describedby="f-last-e" required><div class="err" id="f-last-e" role="alert"></div></div></div>' +
    "</fieldset>" +
    '<div data-full-only' + (isCallback() ? " hidden" : "") + '><fieldset class="fs"><legend>Доставка Новою Поштою</legend><div class="opts" data-opts="ship">' +
    optHtml("ship", "np-branch", "У відділення", "Відправка з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS, shipP("np-branch")) +
    optHtml("ship", "np-locker", "У поштомат", "24/7, без черг", shipP("np-locker")) +
    optHtml("ship", "np-courier", "Кур'єром додому", "до дверей", shipP("np-courier")) +
    '</div><div style="height:12px"></div>' +
    '<div class="field" data-field="city"><label for="f-city">Місто або село</label><div><input class="input" id="f-city" name="city" autocomplete="address-level2" placeholder="Почніть вводити, напр. Київ" value="' + esc(CO.city) + '" aria-describedby="f-city-e" required></div><div class="err" id="f-city-e" role="alert"></div></div>' +
    '<div class="field" data-field="locker"><label for="f-locker" data-locker-label>' + lLab + '</label><div><input class="input" id="f-locker" name="locker" autocomplete="' + lAc + '" placeholder="' + esc(lPh) + '" value="' + esc(CO.locker) + '" aria-describedby="f-locker-e" required></div><div class="err" id="f-locker-e" role="alert"></div></div>' +
    "</fieldset>" +
    '<fieldset class="fs"><legend>Оплата</legend><div class="opts" data-opts="pay">' +
    optHtml("pay", "cod", "Накладений платіж з передоплатою " + RULES.PREPAY_MIN + " грн", RULES.PREPAY_MIN + " грн — карткою онлайн одразу, решту — на пошті (комісія НП " + RULES.NP_COD_FEE + ")", null) +
    optHtml("pay", "card", "Повна оплата карткою онлайн", "Без комісії. Apple Pay · Google Pay · картка — одразу після оформлення", null) +
    "</div></fieldset></div>" +
    '<div class="field" data-field="comment">' +
    '<div id="f-comment-wrap"><label for="f-comment">Коментар <small>(необов\'язково)</small></label><textarea class="input" id="f-comment" name="comment" rows="2" maxlength="1000" placeholder="Напр. подарунок — без чека в коробці">' + esc(CO.comment) + "</textarea></div></div>" +
    '<div class="sr-only" aria-hidden="true"><label for="f-website">Не заповнюйте це поле</label><input id="f-website" name="website" tabindex="-1" autocomplete="off"></div>' +
    '<div class="co__submit"><div id="coError" role="alert"></div>' +
    '<button type="submit" class="btn btn--primary btn--block" id="placeOrder">' + submitLabel(t) + "</button>" +
    '<p class="co__legal">Натискаючи кнопку, ви погоджуєтесь з <a href="#terms">умовами продажу</a> та <a href="#privacy">обробкою даних</a>.</p></div>' +
    '<div class="alert alert--info" style="margin-top:14px">Незручно заповнювати? Напишіть нам у <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a> або <a href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a> — оформимо замовлення за вас.</div>' +
    "</form></div></div>";
}
function refreshCoTotals() {
  const t = coTotals();
  $$("[data-co-total]").forEach(e => { e.textContent = dueNowText(t); });
  $$("[data-co-total-top]").forEach(e => { e.textContent = fmt(t.total); });
  const s = $("[data-co-summary]"); if (s) s.innerHTML = coSummaryHtml();
}
function bindCheckout() {
  const form = $("#coForm");
  if (!form) return;
  form.addEventListener("input", e => {
    const el = e.target;
    if (!el.name || el.name === "website" || el.type === "radio") return;
    if (el.name === "phone") {
      const d = phoneDigits(el.value);
      CO.phone = d ? "+380" + d : "";
      if (e.isTrusted && e.inputType !== "deleteContentBackward") {
        const f = phoneFormat(d);
        if (el.value !== f) el.value = f;
      }
    } else CO[el.name] = el.value;
    saveCo();
    const box = el.closest("[data-field]");
    if (box && box.classList.contains("has-err")) setErr(el.name, validate(el.name));
  });
  form.addEventListener("focusout", e => {
    const el = e.target;
    if (!el.name || el.type === "radio" || el.name === "comment" || el.name === "website") return;
    // Підказка НП ще може вставити значення — перевіряємо трохи пізніше.
    setTimeout(() => { if (String(CO[el.name] || "").trim()) setErr(el.name, validate(el.name)); }, 200);
  });
  form.addEventListener("change", e => {
    const el = e.target;
    if (el.type !== "radio") return;
    if (el.name === "ship") {
      CO.shipping = el.value;
      const [lab, ph, ac] = lockerLabel();
      const lk = $("#f-locker");
      $("[data-locker-label]").textContent = lab;
      lk.placeholder = ph; lk.setAttribute("autocomplete", ac);
      CO.locker = ""; lk.value = ""; setErr("locker", "");
    } else if (el.name === "pay") CO.payment = el.value;
    else if (el.name === "mode") {
      CO.mode = el.value === "callback" ? "callback" : "order";
      $$("[data-full-only]", form).forEach(x => { x.hidden = isCallback(); });
      $("#placeOrder").innerHTML = submitLabel(coTotals());
    }
    $$('.opt input[name="' + el.name + '"]', form).forEach(i => i.closest(".opt").classList.toggle("is-on", i.checked));
    saveCo();
    refreshCoTotals();
  });
  form.addEventListener("submit", e => { e.preventDefault(); placeOrder(); });
  // Липка кнопка внизу не повинна закривати поле, в якому зараз курсор.
  form.addEventListener("focusin", e => {
    const el = e.target, bar = $(".co__submit", form);
    if (!bar || !el.matches("input:not([type=radio]),textarea") || bar.contains(el)) return;
    const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
    if (r.bottom > b.top - 8 && r.top < b.bottom) window.scrollBy(0, r.bottom - b.top + 24);
  });
}
let submitting = false;
function showOrderError(msg) {
  const box = $("#coError");
  if (!box) return;
  box.innerHTML = '<div class="alert alert--err"><b>Не вдалося надіслати замовлення.</b> ' + esc(msg || "") +
    ' Спробуйте ще раз або напишіть нам — оформимо вручну: <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a>, <a href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a>' + optContacts(", ") + ".</div>";
}
function placeOrder() {
  if (submitting) return;
  $("#coError").innerHTML = "";
  const cb = isCallback();
  const order_ = cb ? ["phone", "firstName"] : ["phone", "firstName", "lastName", "city", "locker"];
  // Значення, вставлені автопідбором НП, читаємо прямо з полів.
  const cityEl = $("#f-city"), lockEl = $("#f-locker");
  if (cityEl) CO.city = cityEl.value; if (lockEl) CO.locker = lockEl.value;
  let first = null;
  order_.forEach(f => { const m = validate(f); setErr(f, m); if (m && !first) first = f; });
  if (Cart.unavailable().length) { showOrderError("Деяких товарів немає в наявності — приберіть їх із кошика."); return; }
  if (first) {
    const el = document.querySelector('[data-field="' + first + '"] input');
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "center", behavior: "smooth" }); }
    return;
  }
  const t = coTotals();
  if (!CO._orderId) CO._orderId = "SSM-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  const order = {
    id: CO._orderId,
    createdAt: new Date().toISOString(),
    items: Cart.items.map(i => ({ id: i.id, qty: i.qty, color: i.color })),
    contact: { email: null, phone: "+380" + phoneDigits(CO.phone) },
    shipping: cb ? { method: "callback", firstName: CO.firstName.trim(), lastName: "", city: "", locker: "" }
      : { method: CO.shipping, firstName: CO.firstName.trim(), lastName: CO.lastName.trim(), city: CO.city.trim(), locker: CO.locker.trim() },
    payment: cb ? "cod" : CO.payment === "card" ? "card" : "cod",
    subtotal: t.goods, discount: 0, shippingCost: t.ship, codFee: t.cod, total: t.total,
    lang: "uk",
  };
  if (cb) order.mode = "callback";
  if (CO.comment && CO.comment.trim()) order.comment = CO.comment.trim().slice(0, 1000);
  const btn = $("#placeOrder");
  submitting = true;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  btn.textContent = "Надсилаємо замовлення…";
  const api = window.StanleyOrders;
  const hp = $("#f-website");
  const send = api && api.enabled ? api.submit(order, { website: hp ? hp.value : "" }) : Promise.reject(new Error("Приймання замовлень на сайті тимчасово не працює."));
  send.then(res => {
    order.number = res && res.number ? res.number : null;
    // Етап 13: склад замовлення для сторінки «Замовлення прийнято» (на сервер не надсилається).
    const shown = Object.assign({}, order, {
      payUrl: res && res.payUrl ? res.payUrl : null,
      payRetry: !!(res && res.payRetry),
      orderToken: res && res.orderToken ? res.orderToken : null,
      lines: Cart.items.map(i => { const p = byId(i.id); return { name: p ? p.short : i.id, color: colorLabel(i.color), qty: i.qty, sum: Cart.linePrice(i) * i.qty }; }),
    });
    try { localStorage.setItem("dua_last_order", JSON.stringify(shown)); } catch (e) {}
    try {
      const all = JSON.parse(localStorage.getItem("dua_orders") || "[]");
      all.unshift(order);
      localStorage.setItem("dua_orders", JSON.stringify(all.slice(0, 30)));
    } catch (e) {}
    if (window.StanleyTrack) window.StanleyTrack.send("order_sent", undefined, {
      value: Number(order.total) || 0,
      num: Cart.items.reduce((n, i) => n + i.qty, 0),
      ids: Cart.items.map(i => (window.STANLEY_CATALOG_MAP && window.STANLEY_CATALOG_MAP.sku(i.id, i.color)) || i.id),
      eventId: order.number || undefined,
    });
    CO._orderId = null; CO.comment = ""; saveCo();
    submitting = false;
    Cart.clear();
    location.hash = "confirmation";
  }, err => {
    submitting = false;
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.innerHTML = submitLabel(coTotals());
    showOrderError(err && err.message);
  });
}

const TTN_WHERE = "номер ТТН прийде в SMS від Нової Пошти";
/** 26.12.2026: кнопка відкриває бота з міткою замовлення — далі статус і ТТН приходять у Telegram. */
function tgStatusHtml(o) {
  if (!o.orderToken || !/^[A-Za-z0-9_-]{1,64}$/.test(o.orderToken)) return "";
  return '<div class="box" style="text-align:center"><a class="btn btn--ghost" href="https://t.me/' + encodeURIComponent(BRAND.telegramBot || BRAND.telegram) + "?start=" + o.orderToken + '" target="_blank" rel="noopener" style="display:block">Статус замовлення в Telegram</a>' +
    '<p class="note" style="margin:10px 0 0">Натисніть «Start» у боті — надішлемо туди підтвердження й номер ТТН.</p></div>';
}
function payBoxHtml(o) {
  const part = o.payment === "cod" ? " — передоплата " + fmt(Math.min(RULES.PREPAY_MIN, o.total)) : "";
  if (o.paid) return '<div class="box"><p style="margin:0">Оплату вже отримано. Дякуємо!</p></div>';
  if (o.payUrl) return '<div class="box" style="text-align:center">' +
    '<a class="btn btn--primary" href="' + esc(o.payUrl) + '" target="_blank" rel="noopener" style="display:block;font-size:1.05rem">Оплатити карткою онлайн' + part + "</a>" +
    '<p class="note" style="margin:10px 0 0">Apple Pay · Google Pay · картка. Оплата надходить одразу — чек надсилати не потрібно.</p></div>';
  if (o.payRetry && o.orderToken) return '<div class="box" style="text-align:center"><p style="margin:0 0 10px">Банк не встиг створити посилання на оплату. Замовлення прийнято — спробуйте ще раз:</p>' +
    '<button type="button" class="btn btn--primary btn--block" data-pay-retry>Отримати посилання на оплату</button>' +
    '<p class="note" style="margin:10px 0 0" data-pay-retry-msg role="alert">Не вийде — посилання надішле менеджер.</p></div>';
  return '<div class="box"><p style="margin:0">Посилання на оплату карткою надішле менеджер найближчим часом.</p></div>';
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-pay-retry]");
  if (!b || b.disabled) return;
  let o = null;
  try { o = JSON.parse(localStorage.getItem("dua_last_order") || "null"); } catch (err) {}
  if (!o || !o.orderToken) return;
  b.disabled = true; b.textContent = "Звертаємось до банку…";
  window.StanleyOrders.payLink(o.orderToken).then(r => {
    o.payUrl = r.payUrl; o.paid = r.paid; o.payRetry = false;
    try { localStorage.setItem("dua_last_order", JSON.stringify(o)); } catch (err) {}
    const box = b.closest(".box"); if (box) box.outerHTML = payBoxHtml(o);
  }, err => {
    b.disabled = false; b.textContent = "Отримати посилання на оплату";
    const m = $("[data-pay-retry-msg]"); if (m) m.textContent = err.message;
  });
});
function viewConfirmation() {
  let o = null;
  try { o = JSON.parse(localStorage.getItem("dua_last_order") || "null"); } catch (e) {}
  if (!o) return '<div class="wrap"><div class="empty"><h1>Замовлення не знайдено</h1><a class="btn btn--primary" href="#shop">До каталогу</a></div></div>';
  const sh = o.shipping || {};
  const method = { "np-branch": "відділення", "np-locker": "поштомат", "np-courier": "кур'єр" }[sh.method] || "";
  if (o.mode === "callback") {
    return '<div class="wrap"><section class="conf"><div class="conf__ok">' + ICON.check + "</div>" +
      "<h1>Дякуємо, " + esc(sh.firstName || "") + "!</h1>" +
      "<p>Заявку прийнято" + (o.number ? ": <b>№ " + esc(o.number) + "</b>" : "") + ". Товари на суму <b>" + fmt(o.subtotal) + "</b>.</p>" +
      '<div class="box"><h2 style="font-size:1.1rem">Що далі</h2><ol style="margin:0;padding-left:20px">' +
      "<li>Менеджер зателефонує або напише на " + esc(o.contact && o.contact.phone) + " у робочий час.</li>" +
      "<li>Уточнить місто, відділення Нової Пошти й спосіб оплати та надішле посилання на оплату карткою: передоплата " + RULES.PREPAY_MIN + " грн або повна оплата.</li>" +
      "<li>Після оплати відправимо з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + " — " + TTN_WHERE + ".</li></ol></div>" +
      '<p style="margin-top:16px">Не хочете чекати? <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a> · <a href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a>' + optContacts(" · ") + "</p>" +
      '<a class="btn btn--ghost" href="#shop">Продовжити покупки</a></section></div>';
  }
  return '<div class="wrap"><section class="conf"><div class="conf__ok">' + ICON.check + "</div>" +
    "<h1>Дякуємо, " + esc(sh.firstName || "") + "!</h1>" +
    "<p>Замовлення прийнято" + (o.number ? ": <b>№ " + esc(o.number) + "</b>" : "") + ". Сума — <b>" + fmt(o.total) + "</b>" + (o.payment === "cod" ? " (передоплата " + fmt(Math.min(RULES.PREPAY_MIN, o.total)) + " карткою онлайн, решта — на пошті)" : "") + ". Доставка — " + RULES.SHIP_NOTE + ".</p>" +
    payBoxHtml(o) + tgStatusHtml(o) +
    (o.lines && o.lines.length ? '<div class="box"><h2 style="font-size:1.1rem">Ваше замовлення</h2><ul class="minis" style="margin:0">' +
      o.lines.map(l => "<li><span><b>" + esc(l.name) + "</b><br>" + esc(l.color || "") + " × " + l.qty + "</span><b>" + fmt(l.sum) + "</b></li>").join("") + "</ul></div>" : "") +
    '<div class="box"><h2 style="font-size:1.1rem">Що далі</h2><ol style="margin:0;padding-left:20px">' +
    (o.paid ? "" : o.payUrl || o.payRetry ? "<li>Оплатіть " + (o.payment === "cod" ? "передоплату " + fmt(Math.min(RULES.PREPAY_MIN, o.total)) : "замовлення") + " карткою за кнопкою вище — Apple Pay, Google Pay або картка.</li>"
      : "<li>Менеджер напише в Telegram або зателефонує на номер " + esc(o.contact && o.contact.phone) + " (у робочий час) і надішле посилання на оплату карткою " + (o.payment === "cod" ? "(передоплата " + RULES.PREPAY_MIN + " грн)" : "(повна оплата)") + ".</li>") +
    (o.paid ? "" : "<li>Щойно оплата надійде, замовлення підтвердиться — чек надсилати не потрібно.</li>") +
    "<li>Відправимо з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + " — " + TTN_WHERE + (o.orderToken ? " і в Telegram, якщо натиснете кнопку вище" : "") + ".</li>" +
    "<li>" + (o.payment === "cod" ? "Решту суми сплачуєте на пошті при отриманні (комісія НП " + RULES.NP_COD_FEE + ")." : "Отримуєте посилку й оплачуєте лише доставку за тарифом НП.") + "</li></ol>" +
    '<p class="note">Доставка: ' + esc(sh.city || "") + (method ? ", " + method : "") + (sh.locker ? " — " + esc(sh.locker) : "") + ".</p></div>" +
    '<p style="margin-top:16px">Питання щодо замовлення: <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a> · <a href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a>' + optContacts(" · ") + "</p>" +
    '<a class="btn btn--ghost" href="#shop">Продовжити покупки</a></section></div>';
}

/* ── Інші сторінки ───────────────────────────────────────── */
function viewWishlist() {
  const list = Favs.items.map(byId).filter(visible);
  return '<div class="wrap"><section class="sec" style="padding-top:20px"><h1>Обране</h1>' +
    (list.length ? gridHtml(list) : '<p class="muted">Натисніть ♡ на сторінці товару — і він збережеться тут на цьому пристрої.</p><a class="btn btn--primary" href="#shop">До каталогу</a>') + "</section></div>";
}
function viewOrders() {
  let all = [];
  try { all = JSON.parse(localStorage.getItem("dua_orders") || "[]"); } catch (e) {}
  if (!Array.isArray(all)) all = [];
  return '<div class="wrap" style="max-width:760px"><section class="sec" style="padding-top:20px"><h1>Мої замовлення</h1>' +
    '<p class="muted">Замовлення, оформлені на цьому пристрої. Статус доставки — за номером ТТН у SMS або в нас у <a href="' + LINKS.tg + '" target="_blank" rel="noopener">Telegram</a>.</p>' +
    (all.length ? all.map(o => '<div class="box" style="margin-bottom:10px"><b>' + (o.number ? "№ " + esc(o.number) : esc(o.id)) + "</b> · " +
      esc(new Date(o.createdAt).toLocaleDateString("uk-UA")) + " · " + fmt(o.total) +
      '<p class="note">' + (o.items || []).map(i => { const p = byId(i.id); return esc((p ? p.short : i.id) + (i.color ? " (" + colorLabel(i.color) + ")" : "") + " × " + i.qty); }).join(", ") + "</p></div>").join("")
      : '<p>Тут поки порожньо.</p><a class="btn btn--primary" href="#shop">До каталогу</a>') + "</section></div>";
}
function viewNotFound() {
  return '<div class="wrap"><div class="empty"><h1>Сторінку не знайдено</h1><p class="muted">Можливо, посилання застаріло.</p><a class="btn btn--primary" href="#shop">До каталогу</a></div></div>';
}
const DOCS = {
  shipping: ["Доставка й оплата", "Накладений платіж з передоплатою 200 грн або повна оплата — карткою онлайн. Відправка з Одеси Новою Поштою за 1–2 дні.", () =>
    "<p>Відправляємо з " + RULES.SHIP_FROM + " Новою Поштою по всій Україні (і за кордон через НП) за " + RULES.SHIP_DAYS + " після оплати; зазвичай посилка в дорозі ще 1–2 дні.</p>" +
    "<h2>Оплата</h2><ol><li><b>Накладений платіж із мінімальною передоплатою " + RULES.PREPAY_MIN + " грн</b> карткою онлайн. Решту суми сплачуєте на пошті при отриманні; Нова Пошта бере за накладений платіж комісію " + RULES.NP_COD_FEE + " від суми.</li>" +
    "<li><b>Повна оплата</b> карткою онлайн — без комісії.</li></ol>" +
    "<p>Оплата — карткою онлайн через monobank (Apple Pay, Google Pay або картка): на сайті кнопка з’являється одразу після оформлення, у боті, Instagram і Facebook посилання надсилаємо в чат. Переказів за реквізитами для роздрібних замовлень на сайті не приймаємо. Банк одразу повідомляє нам про оплату — чек надсилати не потрібно.</p>" +
    "<h2>Вартість доставки</h2><p>Доставку оплачує покупець " + RULES.SHIP_NOTE + " — вона не входить у суму замовлення: відділення, поштомат або кур'єр НП.</p>" +
    "<h2>Відстеження</h2><p>Номер ТТН прийде в SMS від Нової Пошти; після оформлення можна ввімкнути сповіщення в нашому Telegram-боті. Статус — у застосунку або на сайті Нової Пошти.</p>"],
  returns: ["Обмін і повернення", "Обмін, якщо товар не був у використанні; брак — обмін.", () =>
    "<p>" + RULES.EXCHANGE + "</p>" +
    "<h2>Умови обміну</h2><ul><li>Товар не був у використанні, збережено товарний вигляд, комплектність і упаковку.</li><li>Якщо обираєте дорожчу модель — доплачуєте різницю.</li><li>Доставку обміну оплачує покупець, крім випадків браку або нашої помилки.</li></ul>" +
    "<h2>Як обміняти</h2><ol><li>Напишіть нам у <a href=\"" + LINKS.tg + "\" target=\"_blank\" rel=\"noopener\">Telegram</a> або <a href=\"" + LINKS.ig + "\" target=\"_blank\" rel=\"noopener\">Instagram</a>: номер замовлення й причина.</li><li>Ми надішлемо дані для відправки Новою Поштою.</li><li>Після отримання й перевірки відправимо інший товар.</li></ol>" +
    "<h2>Брак або пошкодження</h2><p>Перед відправкою кожен товар перевіряємо. Якщо все ж є брак чи пошкодження — зробіть фото або відео й надішліть нам: обміняємо товар за наш рахунок.</p>" +
    "<p class=\"note\">Ваші права за Законом України «Про захист прав споживачів» зберігаються.</p>"],
  contact: ["Контакти", "Зв'язатися з магазином StanSmay: Telegram та Instagram.", () =>
    "<ul><li>Telegram: <a href=\"" + LINKS.tg + "\" target=\"_blank\" rel=\"noopener\">@" + esc(BRAND.telegram) + "</a></li>" +
    "<li>Instagram: <a href=\"" + LINKS.ig + "\" target=\"_blank\" rel=\"noopener\">@" + esc(BRAND.instagram) + "</a></li>" +
    (LINKS.tel ? "<li>" + (LINKS.viber ? "Viber / телефон" : "Телефон") + ": <a href=\"" + LINKS.tel + "\">" + esc(BRAND.phone) + "</a></li>" : "") + "</ul>" +
    "<h2>Опт / співпраця</h2><p>Оптові ціни, корпоративні подарунки — напишіть нам у <a href=\"" + LINKS.tg + "\" target=\"_blank\" rel=\"noopener\">Telegram</a>: модель, кольори й кількість. <a href=\"b2b.html\">Детальніше про опт</a>.</p>" +
    '<div class="help__btns"><a class="btn btn--primary" href="' + LINKS.tg + '" target="_blank" rel="noopener">Написати в Telegram</a><a class="btn btn--ghost" href="' + LINKS.ig + '" target="_blank" rel="noopener">Instagram</a></div>'],
  faq: ["Питання й відповіді", "Оригінальність, доставка, оплата й обмін.", () => faqItems()],
  privacy: ["Конфіденційність", "Які дані збирає магазин StanSmay і як їх використовує.", () =>
    "<h2>Які дані ми отримуємо</h2><ul><li>Ім'я, прізвище, телефон, місто та відділення / адресу — щоб оформити й доставити замовлення.</li><li>Коментар до замовлення, якщо ви його залишили.</li></ul>" +
    "<h2>Як використовуємо</h2><ul><li>Для підтвердження та доставки замовлення. Дані отримувача передаємо Новій Пошті для створення накладної.</li><li>Не продаємо й не передаємо дані для реклами.</li></ul>" +
    "<h2>Аналітика</h2><p>Сайт рахує анонімні перегляди сторінок (випадковий ідентифікатор вкладки, без імені й телефону). Також працює піксель Meta (Facebook / Instagram): він бачить перегляди товарів і оформлення замовлення (артикул, сума) та може використовувати cookie. Ім'я, телефон і адресу в Meta не передаємо. Кошик і обране зберігаються лише у вашому браузері.</p>" +
    "<h2>Ваші права</h2><p>Можете попросити показати, виправити або видалити ваші дані — напишіть нам у <a href=\"" + LINKS.tg + "\" target=\"_blank\" rel=\"noopener\">Telegram</a>.</p>" +
    "<p>Повна версія (Threads, Instagram, ШІ, видалення даних; English): <a href=\"privacy.html\">privacy.html</a>.</p>"],
  terms: ["Умови продажу", "Умови продажу в інтернет-магазині StanSmay.", () =>
    "<p>" + esc(BRAND.name) + " — незалежний магазин (продавець — ФОП Сміян Павло Олександрович, Україна), що продає оригінальну продукцію Stanley. Магазин не пов'язаний зі Stanley / PMI (Pacific Market International) і не є їхнім офіційним представником.</p>" +
    "<h2>Замовлення</h2><p>Замовлення з сайту підтверджується після оплати карткою (передоплати або повної суми); замовлення через менеджера — після його підтвердження. Ціни на сайті вказані в гривнях; ціна фіксується в момент підтвердження.</p>" +
    "<h2>Оплата й доставка</h2><p>Накладений платіж із передоплатою " + RULES.PREPAY_MIN + " грн (комісія НП " + RULES.NP_COD_FEE + ") або повна оплата без комісії — карткою онлайн. Доставку оплачує покупець " + RULES.SHIP_NOTE + "; відправка з " + RULES.SHIP_FROM + " за " + RULES.SHIP_DAYS + ". Детальніше — <a href=\"#shipping\">Доставка й оплата</a>.</p>" +
    "<h2>Обмін</h2><p>" + RULES.EXCHANGE + " Див. <a href=\"#returns\">Обмін і повернення</a>.</p>"],
};
function viewDoc(name) {
  const d = DOCS[name];
  return '<div class="wrap"><article class="doc"><h1>' + esc(d[0]) + "</h1>" + d[2]() + "</article></div>";
}

/* ── Рендер ──────────────────────────────────────────────── */
const TITLE_SUFFIX = " — " + BRAND.name;
let currentKey = "";
function render(opts) {
  opts = opts || {};
  const r = parseRoute();
  const view = $("#view");
  document.documentElement.classList.toggle("route-other", r.name !== "home");
  $$(".nav a[data-nav]").forEach(a => { if (a.dataset.nav === r.name) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  let html = "", title = "", desc = "", ld = null;
  switch (r.name) {
    case "home":
      html = viewHome();
      title = "StanSmay — оригінальні термокухлі Stanley в Україні · відправка з Одеси 1–2 дні";
      desc = "Оригінальні термокухлі Stanley Quencher 40oz, ProTour та аксесуари. Накладений платіж з передоплатою 200 грн або повна оплата карткою онлайн. Відправка з Одеси Новою Поштою за 1–2 дні.";
      break;
    case "shop": {
      const cat = r.params.get("cat");
      html = viewShop(r.params);
      title = (cat === "acc" ? "Аксесуари Stanley" : cat === "tumbler" ? "Термокухлі Stanley" : "Каталог: термокухлі Stanley та аксесуари") + TITLE_SUFFIX;
      desc = "Оригінальні Stanley Quencher 40oz, ProTour 30oz і 20oz, аксесуари. Ціни й наявність — актуальні. Відправка з Одеси Новою Поштою за 1–2 дні.";
      break;
    }
    case "product": {
      html = viewProduct(r.params);
      const p = byId(r.params.get("id"));
      if (p) {
        const c = pdpState.id === p.id ? pdpState.color : firstColor(p);
        const x = priceFor(p.id, c);
        title = p.name + (p.colors.length > 1 ? " · " + colorLabel(c) : "") + " — купити" + TITLE_SUFFIX;
        desc = p.name + (x ? " за " + fmt(x.price) : "") + ". Оригінал Stanley. Відправка з Одеси Новою Поштою за 1–2 дні, накладений платіж із передоплатою 200 грн або повна оплата карткою онлайн.";
        if (stockReady() && visible(p)) ld = productLd(p, c);
      } else title = "Товар не знайдено" + TITLE_SUFFIX;
      break;
    }
    case "cart": html = viewCart(); title = "Кошик" + TITLE_SUFFIX; break;
    case "checkout": html = viewCheckout(); title = "Оформлення замовлення" + TITLE_SUFFIX; break;
    case "confirmation": html = viewConfirmation(); title = "Замовлення прийнято" + TITLE_SUFFIX; break;
    case "wishlist": html = viewWishlist(); title = "Обране" + TITLE_SUFFIX; break;
    case "orders": html = viewOrders(); title = "Мої замовлення" + TITLE_SUFFIX; break;
    default:
      if (DOCS[r.name]) { html = viewDoc(r.name); title = DOCS[r.name][0] + TITLE_SUFFIX; desc = DOCS[r.name][1]; }
      else { html = viewNotFound(); title = "Сторінку не знайдено" + TITLE_SUFFIX; }
  }
  view.innerHTML = html;
  setMeta(title, desc);
  setProductLd(ld);
  afterRender(r);
  const key = r.name + "?" + (r.name === "product" ? r.params.get("id") : r.params.toString());
  if (key !== currentKey && !opts.keepScroll) {
    const first = currentKey === "";
    currentKey = key;
    if (!first) {
      window.scrollTo(0, 0);
      const h = view.querySelector("h1") || $("#heroTitle");
      if (h) { h.setAttribute("tabindex", "-1"); h.focus({ preventScroll: true }); }
    }
  }
  currentKey = key;
}
function afterRender(r) {
  setupSatc(r);
  if (r.name === "product") bindGallery();
  if (r.name === "checkout") bindCheckout();
  if (r.name === "home") loadRealPhotos();
  updateHero();
}
function updateHero() {
  const q = byId("stanley-quencher-40");
  const el = $("#heroPrice");
  if (!el || !q) return;
  if (stockReady() && visible(q) && !isOut(q.id, null)) {
    el.textContent = "від " + fmt(q.price) + " · " + q.colors.length + " " + plural(q.colors.length, "колір", "кольори", "кольорів");
  } else el.textContent = "";
}

/* Галерея: свайп (scroll-snap), мініатюри, стрілки */
function bindGallery() {
  const g = $("[data-gal]");
  if (!g) return;
  const track = $(".gal__track", g);
  const n = track.children.length;
  const idx = () => Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
  const go = i => { i = (i + n) % n; track.scrollTo({ left: i * track.clientWidth, behavior: "smooth" }); };
  let raf = 0;
  track.addEventListener("scroll", () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const i = idx();
      const c = $("[data-gal-i]", g); if (c) c.textContent = String(i + 1);
      $$("[data-thumb]", g).forEach(b => b.setAttribute("aria-current", String(+b.dataset.thumb === i)));
    });
  }, { passive: true });
  g.addEventListener("click", e => {
    const t = e.target.closest("[data-thumb]");
    if (t) return go(+t.dataset.thumb);
    const s = e.target.closest("[data-gal-step]");
    if (s) go(idx() + +s.dataset.galStep);
  });
  track.addEventListener("keydown", e => {
    if (e.key === "ArrowRight") { e.preventDefault(); go(idx() + 1); }
    if (e.key === "ArrowLeft") { e.preventDefault(); go(idx() - 1); }
  });
}

/* Липка кнопка «Додати в кошик» на телефоні: видно, лише коли основна кнопка поза екраном. */
let satcIO = null;
function setupSatc(r) {
  const bar = $("#satc");
  if (satcIO) { satcIO.disconnect(); satcIO = null; }
  bar.classList.remove("show");
  document.body.classList.remove("has-satc");
  bar.innerHTML = "";
  if (r.name !== "product") return;
  const btn = $("#addBtn");
  const p = byId(pdpState.id);
  if (!btn || !p || !visible(p)) return;
  const c = pdpState.color, out = isOut(p.id, c), x = priceFor(p.id, c);
  bar.innerHTML = '<div class="satc__info"><div class="satc__name">' + esc(p.short) + " · " + esc(colorLabel(c)) + '</div><div class="satc__price">' + (x ? fmt(x.price) : "") + "</div></div>" +
    (out ? '<a class="btn btn--primary" href="' + LINKS.tg + '" target="_blank" rel="noopener" tabindex="-1">Запитати</a>'
      : '<button type="button" class="btn btn--primary" data-add="' + esc(p.id) + '" data-color="' + esc(c) + '" tabindex="-1">У кошик</button>');
  bar.setAttribute("aria-hidden", "true"); // дублює основну кнопку — для читачів екрана вистачить її
  document.body.classList.add("has-satc");
  if (!("IntersectionObserver" in window)) return;
  // Показуємо, коли основну кнопку вже прогорнули (вона вище екрана) — на першому екрані панель не закриває вміст.
  satcIO = new IntersectionObserver(([en]) => {
    bar.classList.toggle("show", !en.isIntersecting && en.boundingClientRect.top < 0);
  }, { threshold: 0 });
  satcIO.observe(btn);
}

/* ── Події ───────────────────────────────────────────────── */
function addToCart(id, color, fromEl) {
  const p = byId(id);
  if (!p || !visible(p)) return;
  if (isOut(id, color)) { toast("Цього кольору зараз немає в наявності"); return; }
  const ok = Cart.add(id, 1, color);
  if (ok === false) { toast("Цього кольору зараз немає в наявності"); return; }
  openCart();
}
document.addEventListener("click", e => {
  const t = e.target;
  const add = t.closest("[data-add]");
  if (add) {
    e.preventDefault();
    if (add.getAttribute("aria-disabled") === "true") { toast("Цього кольору зараз немає в наявності"); return; }
    addToCart(add.dataset.add, add.dataset.color || null, add);
    return;
  }
  const sw = t.closest("[data-swatch]");
  if (sw) {
    const p = byId(sw.dataset.pid), c = sw.dataset.swatch;
    const card = sw.closest("[data-card]");
    if (card && p) {
      // Картка: міняємо фото, посилання й кнопку на місці
      $$("[data-swatch]", card).forEach(b => b.setAttribute("aria-pressed", String(b === sw)));
      const img = $(".card__media img", card); if (img) img.src = imgFor(p, c);
      $$("a[href^='#product']", card).forEach(a => { a.href = productUrl(p.id, c); });
      const pr = $("[data-card-price]", card); if (pr) pr.innerHTML = priceHtml(p.id, c);
      const b = $("[data-add]", card);
      if (b) {
        const out = isOut(p.id, c);
        b.dataset.color = c;
        b.classList.toggle("is-oos", out);
        if (out) b.setAttribute("aria-disabled", "true"); else b.removeAttribute("aria-disabled");
        b.textContent = out ? "Немає в наявності" : "У кошик";
        b.setAttribute("aria-label", (out ? "Немає в наявності: " : "Додати в кошик: ") + p.short + ", " + colorLabel(c));
      }
      return;
    }
    if (p) {
      // Сторінка товару: колір у адресі без нового запису в історії
      history.replaceState(null, "", productUrl(p.id, c));
      render({ keepScroll: true });
      const again = document.querySelector('.pdp [data-swatch="' + CSS.escape(c) + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    return;
  }
  const fav = t.closest("[data-fav]");
  if (fav) {
    const on = Favs.toggle(fav.dataset.fav);
    fav.setAttribute("aria-pressed", String(on));
    fav.setAttribute("aria-label", on ? "Прибрати з обраного" : "Додати в обране");
    toast(on ? "Додано в обране" : "Прибрано з обраного");
    return;
  }
  const inc = t.closest("[data-inc]"), dec = t.closest("[data-dec]"), rm = t.closest("[data-rm]");
  if (inc || dec || rm) {
    const el = inc || dec || rm;
    const id = el.dataset.inc || el.dataset.dec || el.dataset.rm, color = el.dataset.color || null;
    const it = Cart.items.find(i => i.id === id && i.color === color);
    if (!it) return;
    if (rm) Cart.remove(id, color);
    else Cart.setQty(id, it.qty + (inc ? 1 : -1), color);
    return;
  }
  if (t.closest("[data-close-cart]")) { closeCart(); return; }
  if (t.closest("[data-go-checkout]")) {
    if (t.closest("[data-go-checkout]").getAttribute("aria-disabled") === "true") { e.preventDefault(); toast("Приберіть товари, яких немає в наявності"); return; }
    closeCart();
    return;
  }
  if (t.closest("#cartBtn")) { openCart(); return; }
  if (t.closest("#menuBtn")) { openMenu(); return; }
  if (t.closest("[data-close-mm]") || t.closest("#mm nav a")) { closeMenu(); return; }
  const skip = t.closest("[data-skip]");
  if (skip) { e.preventDefault(); const m = $("#main"); m.focus(); m.scrollIntoView(); }
});
document.addEventListener("change", e => {
  const s = e.target.closest("[data-sort]");
  if (!s) return;
  const r = parseRoute();
  const q = new URLSearchParams(r.params);
  if (s.value === "default") q.delete("sort"); else q.set("sort", s.value);
  location.hash = "shop" + (q.toString() ? "?" + q : "");
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if ($("#drawer").classList.contains("open")) closeCart();
  if ($("#mm").classList.contains("open")) closeMenu();
});
function openMenu() {
  const m = $("#mm"); m.classList.add("open"); m.setAttribute("aria-hidden", "false");
  $("#menuBtn").setAttribute("aria-expanded", "true");
  document.body.style.overflow = "hidden";
  const f = $("#mm nav a"); if (f) f.focus();
}
function closeMenu() {
  const m = $("#mm"); if (!m.classList.contains("open")) return;
  m.classList.remove("open"); m.setAttribute("aria-hidden", "true");
  $("#menuBtn").setAttribute("aria-expanded", "false");
  document.body.style.overflow = "";
}

window.addEventListener("hashchange", () => { closeCart(); closeMenu(); render(); });
window.addEventListener("cartchange", () => {
  updateBadges();
  if ($("#drawer").classList.contains("open")) renderDrawer();
  const r = parseRoute();
  if (r.name === "cart") render({ keepScroll: true });
  if (r.name === "checkout") { if (!Cart.count()) render(); else refreshCoTotals(); }
});
window.addEventListener("catalog:update", () => {
  const r = parseRoute();
  if (r.name === "checkout" && $("#coForm")) { refreshCoTotals(); return; }
  if (r.name === "confirmation") return;
  render({ keepScroll: true });
  if ($("#drawer").classList.contains("open")) renderDrawer();
});

/* ── Старт ───────────────────────────────────────────────── */
(function init() {
  $$("[data-brand-name]").forEach(el => { el.textContent = BRAND.name; });
  $$("[data-tg-link]").forEach(el => { el.href = LINKS.tg; });
  $$("[data-ig-link]").forEach(el => { el.href = LINKS.ig; });
  $$("[data-viber-link]").forEach(el => { if (LINKS.viber) el.href = LINKS.viber; else (el.closest("li") || el).hidden = true; });
  if (location.hash === "#main") history.replaceState(null, "", location.pathname + location.search);
  Cart.save = Cart.save.bind(Cart);
  try { localStorage.setItem("dua_cart", JSON.stringify(Cart.items)); } catch (e) {}
  updateBadges();
  render();
  if (window.StanleyCatalog) window.StanleyCatalog.start();
})();
