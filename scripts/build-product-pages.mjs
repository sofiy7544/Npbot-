#!/usr/bin/env node
/* Окремі сторінки товарів для Google: docs/p/<артикул>.html, список docs/p/index.html, docs/p/products.json (тексти й фото
 * для товарного файлу Google, який віддає сервер: GET /api/public/google-feed.xml) і рядки /p/ у docs/sitemap.xml.
 *
 * Навіщо: магазин — одна сторінка з hash-маршрутами (#product?id=…), Google не бачить товари окремо.
 * Назви, кольори, фото й «що в коробці» беремо з docs/app.js, опис і характеристики — з docs/catalog-data.json:
 * тексти міняємо там, а потім запускаємо цей скрипт (файли в docs/p/ руками не правимо).
 *
 *   node scripts/build-product-pages.mjs           ціни й наявність — з CRM (публічний каталог), перезаписує docs/p/
 *   node scripts/build-product-pages.mjs --check   без мережі: чи файли на диску відповідають даним (так само робить тест)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const DOCS = new URL("../docs/", import.meta.url);
const SITE = "https://stanleybrand.com.ua/";
const read = (f) => readFileSync(new URL(f, DOCS), "utf8");

/** Поки власник не звірить фото з товаром — ні сторінки, ні показу в Google. Звірили — приберіть рядок. */
export const HOLD = {
  "q40-peri": "на фото, схоже, ProTour, а не Quencher",
  "q40-rose": "живе фото яскраво-рожеве, студійне бліде",
  "q40-lilac": "відтінок на фото не збігається з кольором у каталозі",
  "q40-spring": "відтінок на фото не збігається з кольором у каталозі",
  "q40-purple": "відтінок на фото не збігається з кольором у каталозі",
  "pt30-blossom": "відтінок на фото не збігається з кольором у каталозі",
  "pt30-cashmere": "відтінок на фото не збігається з кольором у каталозі",
  "pt30-orange": "відтінок на фото не збігається з кольором у каталозі",
  "pt30-spring": "відтінок на фото не збігається з кольором у каталозі",
  "acc-lid": "у каталозі біла, на фото каталогу чорна",
};

/** Штрихкод (GTIN) з коробки: "артикул": "цифри". Лише справжні, переписані з товару; без нього Google може не показувати товар. */
export const GTIN = {};

export function gtinOk(code) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = [...code].map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0") + "\u00a0₴";
const json = (o) => JSON.stringify(o).replace(/</g, "\\u003c");

/** COLORS і PRODUCTS із docs/app.js та відповідність артикулів із docs/catalog-map.js. */
function siteData() {
  const app = read("app.js");
  const from = app.indexOf("const COLORS = {");
  const to = app.indexOf("PRODUCTS.forEach(p =>");
  if (from < 0 || to < from) throw new Error("docs/app.js: не знайдено COLORS / PRODUCTS");
  const ctx = vm.createContext({ window: {} });
  const { COLORS, PRODUCTS } = vm.runInContext(app.slice(from, to) + "\n;({ COLORS, PRODUCTS })", ctx);
  vm.runInContext(read("catalog-map.js"), ctx);
  return { COLORS, PRODUCTS, map: ctx.window.STANLEY_CATALOG_MAP };
}

/** Описи всіх товарів, які мають сторінку. prices: { артикул: { price, inStock } }. */
export function products(prices) {
  const { COLORS, PRODUCTS, map } = siteData();
  const out = [];
  for (const raw of JSON.parse(read("catalog-data.json")).products) {
    if (HOLD[raw.id]) continue;
    const live = prices[raw.id];
    const target = map.siteTarget(raw.id);
    const p = target && PRODUCTS.find((x) => x.id === target.id);
    if (!live || !p) continue;
    const color = target.color ?? String(raw.color ?? "").toLowerCase();
    if (!COLORS[color] || !p.colors.includes(color)) throw new Error(`${raw.id}: колір «${raw.color}» не знайдено в docs/app.js`);
    const images = [...p.images(color)].filter((f) => !/editorial/.test(f));
    for (const f of images) if (!existsSync(new URL(f, DOCS))) throw new Error(`${raw.id}: немає файлу docs/${f}`);
    const tumbler = p.cat === "tumbler";
    const liters = p.ml ? ` (${String(p.ml / 1000).replace(".", ",")} л)` : "";
    const gtin = GTIN[raw.id];
    if (gtin && !gtinOk(gtin)) throw new Error(`${raw.id}: штрихкод ${gtin} записано з помилкою`);
    out.push({
      id: raw.id,
      title: `${tumbler ? "Термокухоль " : ""}${p.name}${liters}, ${COLORS[color].name_uk}`,
      description: tumbler ? raw.desc : p.lead,
      facts: tumbler ? raw.specs : [...p.features],
      inBox: [...p.inBox, ...(p.id === "acc-carryall-30" ? ["Термокухоль на фото не входить"] : [])],
      link: `${SITE}p/${raw.id}.html`,
      images: images.map((f) => SITE + f),
      group: p.id,
      groupName: p.short,
      cat: p.cat,
      type: tumbler ? "Термокухлі" : "Аксесуари до термокухлів",
      color: COLORS[color].name_uk,
      siteColor: color,
      moreColors: p.colors.length > 1,
      ...(gtin ? { gtin } : {}),
      price: live.price,
      inStock: live.inStock,
    });
  }
  return out;
}

const HEAD = (title, desc, url, image) => `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — StanSmay</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:locale" content="uk_UA">
<meta property="og:site_name" content="StanSmay">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${image}">
<link rel="stylesheet" href="/pages.css">
<link rel="stylesheet" href="/p/p.css">
`;
const TOP = `</head>
<body>
<header class="hdr">
  <div class="wrap hdr__in">
    <a class="logo" href="/">StanSmay</a>
    <nav class="nav" aria-label="Головне меню"><a href="/#shop">Каталог</a><a href="/#shipping">Доставка</a><a class="nav__wide" href="/#returns">Повернення</a><a href="/contacts.html">Контакти</a></nav>
  </div>
</header>
`;
const BOTTOM = `<footer class="ftr">
  <div class="wrap">
    <nav aria-label="Розділи сайту"><a href="/p/">Усі товари</a><a href="/#shipping">Доставка й оплата</a><a href="/#returns">Повернення</a><a href="/#faq">Питання й відповіді</a><a href="/contacts.html">Контакти</a><a href="/privacy.html">Конфіденційність</a></nav>
    <p>© 2026 StanSmay — незалежний магазин-реселер. Не пов'язаний зі Stanley / PMI і не є їхнім офіційним представником.</p>
  </div>
</footer>
<script src="/site-config.js"></script>
<script src="/track.js"></script>
<script src="/p/p.js"></script>
</body>
</html>
`;
const local = (url) => url.replace(SITE, "/");
const stock = (p) => `<span class="stock${p.inStock ? "" : " stock--out"}" data-stock="${p.id}">${p.inStock ? "В наявності" : "Немає в наявності"}</span>`;

function productPage(p, all) {
  const ld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    image: p.images,
    description: p.description,
    brand: { "@type": "Brand", name: "Stanley" },
    sku: p.id,
    ...(p.gtin ? { gtin: p.gtin } : {}),
    color: p.color,
    offers: {
      "@type": "Offer",
      url: p.link,
      price: String(p.price),
      priceCurrency: "UAH",
      itemCondition: "https://schema.org/NewCondition",
      availability: `https://schema.org/${p.inStock ? "InStock" : "OutOfStock"}`,
      seller: { "@type": "Organization", name: "StanSmay" },
      // Доставку оплачує покупець за тарифами НП — фіксованої вартості немає, тому shippingDetails не вказуємо.
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        applicableCountry: "UA",
        returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
        merchantReturnDays: 14,
      },
    },
  };
  const shop = `/#product?id=${p.group}&amp;c=${p.siteColor}`;
  const same = all.filter((o) => o.group === p.group && o.id !== p.id);
  const li = (list) => list.map((f) => `<li>${esc(f)}</li>`).join("");
  return (
    HEAD(p.title, `${p.description} Відправка з Одеси Новою Поштою за 1–2 дні.`, p.link, p.images[0]) +
    `<script type="application/ld+json">${json(ld)}</script>\n` +
    TOP +
    `<main class="wrap page" data-sku="${p.id}" data-site-id="${p.group}" data-color="${p.siteColor}">
  <p class="crumbs"><a href="/p/">Усі товари</a> / ${esc(p.groupName)}</p>
  <div class="pp">
    <div class="pp__gal" tabindex="0" role="region" aria-label="Фото товару, гортайте вбік">
${p.images.map((src, i) => `      <img src="${local(src)}" width="640" height="640" ${i ? 'loading="lazy"' : 'fetchpriority="high"'} decoding="async" alt="${esc(p.title + (i ? `, фото ${i + 1}` : ""))}">`).join("\n")}
    </div>
    <div class="pp__info">
      <h1>${esc(p.title)}</h1>
      <p class="pp__price"><b data-price="${p.id}">${fmt(p.price)}</b> ${stock(p)}</p>
      <a class="btn btn--primary pp__buy" id="buy" href="${shop}">${p.inStock ? "Купити" : "Повідомити, коли з'явиться"}</a>
      <ul class="pp__terms">
        <li><b>Оплата карткою онлайн:</b> уся сума або 200 грн передоплати, решта — накладеним платежем при отриманні. За накладений платіж Нова Пошта бере 20 грн + 2%.</li>
        <li><b>Доставка:</b> відправка з Одеси Новою Поштою за 1–2 дні. Доставку оплачуєте Новій Пошті за її тарифами, у ціну вона не входить.</li>
        <li><b>Обмін:</b> 14 днів, якщо товар не був у використанні. Брак чи пошкодження — обмін.</li>
      </ul>
      <p>Питання про товар: <a href="https://t.me/StanSmayBot" target="_blank" rel="noopener">Telegram</a> або <a href="https://www.instagram.com/stansmay.ua/" target="_blank" rel="noopener">Instagram</a></p>
    </div>
    <div class="pp__more">
      <h2>Про товар</h2>
      <p>${esc(p.description)}</p>
      <ul>${li(p.facts)}</ul>
      <h2>Що в коробці</h2>
      <ul>${li(p.inBox)}</ul>
    </div>
  </div>
${same.length ? `  <h2>Інші кольори</h2>\n  <ul class="pp__list pp__list--row">${same.map(card).join("")}</ul>\n` : p.moreColors ? `  <p><a href="${shop}">Інші кольори в каталозі</a></p>\n` : ""}</main>
` +
    BOTTOM
  );
}

function card(p) {
  return `<li><a href="/p/${p.id}.html"><img src="${local(p.images[0])}" width="320" height="320" loading="lazy" decoding="async" alt=""><span>${esc(p.groupName)}, ${esc(p.color)}</span><b data-price="${p.id}">${fmt(p.price)}</b></a></li>`;
}

function listPage(all) {
  const groups = [...new Set(all.map((p) => p.group))];
  return (
    HEAD("Усі термокухлі й аксесуари Stanley", "Термокухлі Stanley Quencher і ProTour та аксесуари: усі кольори з цінами. Відправка з Одеси Новою Поштою за 1–2 дні.", `${SITE}p/`, `${SITE}og-image.png`) +
    TOP +
    `<main class="wrap page">
  <h1>Усі товари</h1>
${groups.map((g) => {
  const list = all.filter((p) => p.group === g);
  return `  <h2>${esc(list[0].groupName)}</h2>\n  <ul class="pp__list">${list.map(card).join("")}</ul>`;
}).join("\n")}
</main>
` +
    BOTTOM
  );
}

function sitemap(all) {
  const old = read("sitemap.xml").replace(/\s*<!-- p:start -->[\s\S]*<!-- p:end -->/, "");
  const urls = [`${SITE}p/`, ...all.map((p) => p.link)].map((u) => `  <url><loc>${u}</loc></url>`).join("\n");
  return old.replace("</urlset>", `  <!-- p:start -->\n${urls}\n  <!-- p:end -->\n</urlset>`).replace(/\n{2,}/g, "\n");
}

/** Усі файли: { шлях від docs/: вміст }. */
export function build(prices) {
  const all = products(prices);
  const files = { "p/index.html": listPage(all), "sitemap.xml": sitemap(all) };
  for (const p of all) files[`p/${p.id}.html`] = productPage(p, all);
  files["p/products.json"] = JSON.stringify({ products: all.map(({ siteColor, moreColors, groupName, cat, inBox, ...p }) => p) }, null, 1) + "\n";
  return files;
}

/** Ціни й наявність, з якими зібрано файли на диску. */
export function savedPrices() {
  return Object.fromEntries(JSON.parse(read("p/products.json")).products.map((p) => [p.id, { price: p.price, inStock: p.inStock }]));
}

/** Файли, що не збігаються з даними (порожньо — усе гаразд). */
export function stale() {
  return Object.entries(build(savedPrices())).filter(([f, text]) => !existsSync(new URL(f, DOCS)) || read(f) !== text).map(([f]) => f);
}

async function main() {
  if (process.argv.includes("--check")) {
    const bad = stale();
    if (bad.length) throw new Error(`застаріли: ${bad.join(", ")} — запустіть node scripts/build-product-pages.mjs`);
    return console.log("docs/p/ відповідає даним");
  }
  const api = /STANLEY_API_BASE = "([^"]+)"/.exec(read("site-config.js"))[1];
  const res = await fetch(`${api}/api/public/catalog`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`каталог CRM: HTTP ${res.status}`);
  const { items } = await res.json();
  const files = build(Object.fromEntries(items.filter((i) => i.visible).map((i) => [i.id, { price: i.price, inStock: i.inStock }])));
  for (const [f, text] of Object.entries(files)) writeFileSync(new URL(f, DOCS), text);
  console.log(`${Object.keys(files).length - 3} сторінок товарів; чекають звірки фото: ${Object.keys(HOLD).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
