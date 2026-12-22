/**
 * Етап 13 — виправлення після пробної покупки (13.12).
 *
 *  1. Наявність: одне правило (isSellable) для сайту, /go/, Telegram-магазину, ШІ, бота й автопостингу;
 *     поповнення складу знімає «немає в наявності»; одноразова міграція 10_stock_flag.
 *  2. Нова Пошта: «1» → спершу №1, далі 1x/1xx, потім збіги в адресі; «тільки для мешканців» — у кінці.
 *  3. CRM: «на пошті» = сума − передоплата 200 ₴ (order.terms із shop-rules), комісія НП окремо.
 *  4. /go/: вибір оплати (наложка / повна на ФОП), коментар, доставка розгорнута.
 *  5. Сайт: коментар видно одразу, у «Замовлення прийнято» — склад замовлення й правдиве «що далі».
 *  6. Telegram-магазин і бот: лише українська; імʼя з Telegram — лише схоже на справжнє;
 *     головна кнопка ховається під час введення.
 *   npm run test:stage13
 */
import "./stage13.env.js"; // має бути першим
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildContainer } from "../src/main.container.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { freeStock, isSellable } from "../src/domain/stock.js";
import { isRestrictedWarehouse, rankWarehouses } from "../src/domain/np-warehouses.js";
import { withPayment } from "../src/application/use-cases/orders/OrderService.js";
import { productToCatalogItem } from "../src/application/use-cases/admin/ProductService.js";
import { langOf, botLang } from "../src/presentation/bot/shop-commands.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 900));
  }
}
const ROOT = resolve(import.meta.dirname, "..");
const REPO = resolve(ROOT, "..");
const read = (p: string) => readFileSync(resolve(REPO, p), "utf8");

function units() {
  console.log("\n— Правило наявності");
  assert(isSellable({ inStock: true, stockQty: null }), "без обліку залишків — за прапорцем");
  assert(!isSellable({ inStock: false, stockQty: null }), "прапорець знятий, без обліку — немає");
  assert(isSellable({ inStock: true, stockQty: 10, reservedQty: 3 }) && freeStock({ stockQty: 10, reservedQty: 3 }) === 7, "вільно 7 — є");
  assert(!isSellable({ inStock: true, stockQty: 2, reservedQty: 2 }), "усе зарезервовано — немає");
  assert(!isSellable({ inStock: false, stockQty: 10, reservedQty: 0 }), "ручне «немає в наявності» поважаємо (до поповнення)");

  console.log("\n— Відділення Нової Пошти");
  const all = [
    { number: "7", description: "Відділення №7: вул. Хмельницького, 1" },
    { number: "9", description: "Відділення №9: просп. Миру, 15" },
    { number: "10", description: "Відділення №10: вул. Садова, 3" },
    { number: "1", description: "Відділення №1: вул. Пушкінська, 4" },
    { number: "100", description: "Відділення №100: вул. Лесі, 8" },
    { number: "1347", description: "Поштомат \"Нова Пошта\" №1347: вул. Сонячна, 2 (ТІЛЬКИ ДЛЯ МЕШКАНЦІВ)" },
    { number: "12", description: "Відділення №12: вул. Шкільна, 9" },
  ];
  const r1 = rankWarehouses(all, "1", 50).map((w) => w.number);
  assert(r1[0] === "1" && r1.slice(1, 4).join() === "10,12,100", "«1» → №1, потім 10, 12, 100", r1);
  assert(r1.indexOf("7") > r1.indexOf("100") && r1.at(-1) === "1347", "збіг лише в адресі — після номерів; обмежений — останній", r1);
  assert(rankWarehouses(all, "№1", 50)[0]!.number === "1", "«№1» — так само");
  const r0 = rankWarehouses(all, "", 50).map((w) => w.number);
  assert(r0.at(-1) === "1347" && r0[0] === "1", "без запиту — за номером, обмежені в кінці", r0);
  assert(isRestrictedWarehouse("Поштомат №5: (ТІЛЬКИ ДЛЯ МЕШКАНЦІВ)") && isRestrictedWarehouse("лише для співробітників") && isRestrictedWarehouse("только для жителей ЖК"), "«тільки для мешканців» / «для співробітників» розпізнаються");
  assert(!isRestrictedWarehouse("Відділення №1: вул. Пушкінська, 4") && !isRestrictedWarehouse("Пункт для посилок до 30 кг"), "звичайні відділення — не обмежені");

  console.log("\n— Суми в CRM");
  const base = { id: 1n, paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false, receiptAt: null };
  const o = withPayment(base as never) as unknown as { terms: { prepay: number; cod: number; npFee: number } };
  assert(o.terms.prepay === 200 && o.terms.cod === 2000 && o.terms.npFee === 60, "наложка 2200 з передоплатою 200 → на пошті 2000 + ~60 комісія НП", o.terms);
  const full = withPayment({ ...base, paymentType: "PREPAID", prepayRequired: 0 } as never) as unknown as { terms: { cod: number } };
  assert(full.terms.cod === 0, "повна оплата — на пошті 0", full.terms);
  const crm = read("server/public/crm/app.js");
  assert(/codTerms\(o\)\.cod/.test(crm) && !/o\.total - Math\.max\(o\.prepaidAmount/.test(crm), "картка замовлення бере суму з order.terms (не total − отримана передоплата)");

  console.log("\n— /go/");
  const goHtml = read("docs/go/index.html");
  const goJs = read("docs/go/assets/landing.js");
  const goCfg = read("docs/go/config.js");
  assert(/name="pay" value="cod" checked/.test(goHtml) && /name="pay" value="card"/.test(goHtml), "вибір оплати: наложка (типово) або повна на ФОП");
  assert(/id="comment"/.test(goHtml) && /userNote/.test(goJs), "поле коментаря, коментар іде в замовлення");
  assert(/<details class="np" id="np" open>/.test(goHtml) && /deliveryOptional: "",/.test(goCfg), "доставка розгорнута, без «необовʼязково»");
  assert(/payment: payment\(\)/.test(goJs) && !/payment: "cod",/.test(goJs), "спосіб оплати надсилається в замовлення");
  assert(!/наш бот напише/.test(goCfg), "«Дякуємо» не обіцяє повідомлення від бота (для сайту його немає)");

  console.log("\n— Основний сайт");
  const app = read("docs/app.js");
  assert(!/data-show-comment/.test(app) && /id="f-comment-wrap">/.test(app), "коментар видно одразу");
  assert(/o\.lines\.map/.test(app) && /Ваше замовлення/.test(app), "«Замовлення прийнято» — склад замовлення");
  assert(/Менеджер напише в Telegram або зателефонує/.test(app) && !/напише у Viber/.test(app) && !/Менеджер або наш бот напише/.test(app), "«що далі» — правдиво: менеджер пише в Telegram або дзвонить (без Viber, 20.12.2026)");

  console.log("\n— Telegram-магазин і бот");
  const tg = read("server/public/tg/app.js");
  assert(/var lang = "uk";/.test(tg) && !/\bru: \{/.test(tg) && !/\ben: \{/.test(tg), "Mini App — лише українська");
  assert(/function realName/.test(tg) && /realName\(user\.first_name\)/.test(tg), "імʼя з Telegram — через перевірку realName");
  // realName з Mini App — та сама регулярка
  const re = /\/\^\[A-Za-z(.+?)\$\/\.test\(v\)/.exec(tg);
  const realName = re ? new Function("v", `v = String(v || "").trim(); return /^[A-Za-z${re[1]}$/.test(v) ? v : "";`) as (v: unknown) => string : null;
  assert(!!realName && realName("Олена") === "Олена" && realName("Ivan") === "Ivan" && realName("Анна-Марія") === "Анна-Марія", "справжні імена підставляються");
  assert(!!realName && realName("@kris_99") === "" && realName("🌸") === "" && realName("kris_99") === "" && realName("") === "", "нік / емодзі / підкреслення — порожньо");
  assert(/function setTyping/.test(tg) && /function syncSuggest/.test(tg) && /MutationObserver/.test(tg) && /showSuggest\(box\)/.test(tg), "поки відкриті підказки міста/відділення — головна кнопка схована, підказки прокручуються у видиму зону");
  assert(/w\.restricted/.test(tg), "обмежені відділення позначені");
  assert(langOf({ from: { language_code: "ru" } } as never) === "uk" && langOf({ from: { language_code: "en" } } as never) === "uk", "бот відповідає клієнтам українською за будь-якої мови Telegram");
  assert(botLang("ru") === "ru", "описи команд у меню — як і раніше за мовою Telegram");

  console.log("\n— Міграція");
  const mig = resolve(ROOT, "prisma/migrations/10_stock_flag/migration.sql");
  const sql = existsSync(mig) ? readFileSync(mig, "utf8") : "";
  assert(/UPDATE "Product"/.test(sql) && /"stockQty" - "reservedQty" > 0/.test(sql) && !/ALTER TABLE|DROP|DELETE/i.test(sql), "10_stock_flag: лише вмикає наявність там, де вільний залишок > 0");
}

async function db() {
  console.log("\n— Склад → сайт / бот / ШІ (база)");
  const c = await buildContainer();
  const prisma = c.prisma;
  await prisma.product.deleteMany({ where: { sku: { startsWith: "s13-" } } });
  const p = await prisma.product.create({ data: { sku: "s13-pt30-cream", name: "Stanley ProTour 30oz · Cream", model: "ProTour", volume: "30oz", color: "Cream", price: 2999, inStock: false, isActive: true } });
  const q = await prisma.product.create({ data: { sku: "s13-q40-ash", name: "Stanley Quencher 40oz · Ash", model: "Quencher", volume: "40oz", color: "Ash", price: 2200, inStock: true, isActive: true, stockQty: 0 } });

  const pub = async (sku: string) => {
    c.site.invalidateCatalog();
    return (await c.site.publicCatalog()).find((i) => i.id === sku);
  };
  assert((await pub("s13-pt30-cream"))?.inStock === false, "прапорець знятий — на сайті немає");
  assert((await pub("s13-q40-ash"))?.inStock === false, "прапорець є, але залишок 0 — на сайті теж немає (раніше показувало «є»)");

  await c.stock.setQty(p.id, 10, "Поповнення (тест етапу 13)", "stage13");
  const p2 = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
  assert(p2.inStock && p2.stockQty === 10, "поповнення на 10 → «в наявності» вмикається саме", p2);
  assert((await pub("s13-pt30-cream"))?.inStock === true, "сайт / /go/: ProTour тепер можна купити");
  assert(productToCatalogItem(p2).inStock, "ШІ-продавець і Telegram-магазин (каталог CRM) — у наявності");
  const best = await c.shopQueries.bestsellers(100);
  assert(best.some((b) => b.sku === "s13-pt30-cream") && !best.some((b) => b.sku === "s13-q40-ash"), "бот /catalog: з залишком — є, з нулем — немає");

  // Аудит 22.12.2026: товар зняли з продажу вручну, залишок є — списання / +N / інвентаризація його не повертають.
  await prisma.product.update({ where: { id: p.id }, data: { inStock: false } });
  await c.stock.setQty(p.id, 9, "Списання браку (тест етапу 13)", "stage13");
  const stopped = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
  assert(!stopped.inStock && stopped.stockQty === 9, "знятий вручну: 10 → 9 не повертає «в наявності»", stopped);
  await c.stock.adjust(p.id, 3, "Знайшли на складі (тест етапу 13)", "stage13");
  const stopped2 = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
  assert(!stopped2.inStock && stopped2.stockQty === 12, "знятий вручну: +3 до наявного залишку теж не повертає", stopped2);
  assert((await pub("s13-pt30-cream"))?.inStock === false, "сайт: знятий вручну товар лишається «немає»");
  await c.stock.setQty(p.id, 0, "Розпродано (тест етапу 13)", "stage13");
  await c.stock.setQty(p.id, 5, "Поповнення з нуля (тест етапу 13)", "stage13");
  const back = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
  assert(back.inStock && back.stockQty === 5, "справжнє поповнення (було 0 → стало 5) вмикає «в наявності»", back);

  await c.stock.setQty(p.id, 0, "Розпродано (тест етапу 13)", "stage13");
  assert((await pub("s13-pt30-cream"))?.inStock === false, "залишок 0 → знову немає");
  await prisma.product.update({ where: { id: p.id }, data: { isActive: false } });
  assert((await pub("s13-pt30-cream"))?.visible === false, "«приховати» в CRM і далі ховає товар");

  await prisma.product.deleteMany({ where: { sku: { startsWith: "s13-" } } });
  await prisma.stockMovement?.deleteMany?.({ where: { sku: { startsWith: "s13-" } } }).catch(() => {});
}

async function main() {
  units();
  try {
    await db();
  } finally {
    await closePrisma().catch(() => {});
    await closeRedis().catch(() => {});
  }
  console.log(`\n${failed ? "❌" : "✅"} stage13: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
