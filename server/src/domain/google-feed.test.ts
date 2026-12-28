/** Сторінки товарів /p/ і товарний файл Google. Запуск: npx tsx src/domain/google-feed.test.ts */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { SiteService } from "../application/use-cases/site/SiteService.js";
import { googleFeedXml, type FeedProduct } from "./google-feed.js";

const docs = new URL("../../../docs/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, docs), "utf8");
const script = new URL("../../../scripts/build-product-pages.mjs", import.meta.url);

// Файли в docs/p/ зібрано з поточних app.js / catalog-data.json.
execFileSync(process.execPath, [fileURLToPath(script), "--check"], { stdio: "pipe" });

const { products } = JSON.parse(read("p/products.json")) as { products: Array<FeedProduct & { price: number; inStock: boolean }> };
const { HOLD, gtinOk } = (await import(script.href)) as { HOLD: Record<string, string>; gtinOk: (c: string) => boolean };
const { products: catalog } = JSON.parse(read("catalog-data.json")) as { products: Array<{ id: string; price: number }> };

// Кожен товар каталогу або має сторінку, або чекає звірки фото; ціна — як у каталозі сайту.
for (const c of catalog) {
  const p = products.find((x) => x.id === c.id);
  assert.equal(!p, c.id in HOLD, c.id);
  if (p) assert.equal(p.price, c.price, `${c.id}: ціна на сторінці й у catalog-data.json`);
}
const pages = readdirSync(new URL("p/", docs)).filter((f) => f.endsWith(".html") && f !== "index.html");
assert.deepEqual(pages.sort(), products.map((p) => `${p.id}.html`).sort(), "зайвих сторінок немає");

const sitemap = read("sitemap.xml");
for (const p of products) {
  const html = read(`p/${p.id}.html`);
  assert.ok(!/noindex/.test(html) && html.includes(`<link rel="canonical" href="${p.link}">`), p.id);
  assert.ok(sitemap.includes(`<loc>${p.link}</loc>`), p.id);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.+)<\/script>/.exec(html)![1]!);
  assert.equal(ld.name, p.title);
  assert.equal(ld.offers.price, String(p.price));
  assert.equal(ld.offers.priceCurrency, "UAH");
  assert.equal(ld.offers.availability, `https://schema.org/${p.inStock ? "InStock" : "OutOfStock"}`);
  assert.ok(p.title.length <= 150);
  for (const u of p.images) assert.ok(existsSync(new URL(u.replace("https://stanleybrand.com.ua/", ""), docs)), u);
}

// Штрихкод: контрольна цифра.
assert.ok(gtinOk("4006381333931") && gtinOk("036000291452"));
assert.ok(!gtinOk("4006381333932") && !gtinOk("12345") && !gtinOk(""));

// XML: ціна й наявність — з CRM, приховане й невідоме не потрапляє, спецсимволи екрановано.
const a: FeedProduct = { id: "a", title: "A & <B>", description: "d", link: "https://x.test/p/a.html", images: ["https://x.test/1.webp", "https://x.test/2.webp"], group: "g", type: "t", color: "Чорний" };
const xml = googleFeedXml(
  [a, { ...a, id: "b", gtin: "4006381333931" }, { ...a, id: "hidden" }, { ...a, id: "unknown" }],
  [{ id: "a", price: 2200, inStock: true, visible: true }, { id: "b", price: 2999, inStock: false, visible: true }, { id: "hidden", price: 1, inStock: true, visible: false }],
  "https://x.test/",
);
assert.equal(xml.match(/<item>/g)!.length, 2);
assert.ok(xml.includes("<g:title>A &amp; &lt;B&gt;</g:title>") && xml.includes("<g:price>2200.00 UAH</g:price><g:availability>in_stock</g:availability>"));
assert.ok(xml.includes("<g:availability>out_of_stock</g:availability>") && xml.includes("<g:additional_image_link>https://x.test/2.webp</g:additional_image_link>"));
assert.equal(xml.match(/<g:gtin>/g)!.length, 1);

// Сервіс: справжній файл сайту проходить перевірку; сайт упав — попередня копія; копії немає — помилка (маршрут віддає 503).
let up = true;
let now = Date.now();
const make = () =>
  new SiteService({
    prisma: { product: { findMany: async () => catalog.map((c) => ({ sku: c.id, price: c.price + 1, oldPrice: null, oldPriceVerified: false, inStock: true, isActive: true, stockQty: 5, reservedQty: 0 })) } } as unknown as PrismaClient,
    redis: {} as Redis,
    siteUrl: () => "https://x.test/",
    publicUrl: () => "",
    now: () => new Date(now),
    fetchImpl: (async (u: string) => {
      assert.equal(u, "https://x.test/p/products.json");
      return up ? new Response(read("p/products.json")) : new Response("", { status: 502 });
    }) as unknown as typeof fetch,
  });
const site = make();
const feed = await site.googleFeed();
assert.equal(feed.match(/<item>/g)!.length, products.length);
assert.ok(feed.includes(`<g:price>${products[0]!.price + 1}.00 UAH</g:price>`), "ціна з CRM, а не з файлу");
for (const id of Object.keys(HOLD)) assert.ok(!feed.includes(`<g:id>${id}</g:id>`), id);
up = false;
now += 2 * 3_600_000;
assert.equal(await site.googleFeed(), feed);
await assert.rejects(make().googleFeed());

console.log(`google-feed: ${products.length} сторінок, ок`);
