/**
 * Фінанси — «чорна скринька» через HTTP на ОКРЕМІЙ порожній тестовій базі:
 * права (лише власник), собівартість з історією, витрати, звіт за період проти ручного розрахунку.
 *
 *   QA_BASE_URL=http://localhost:3904 QA_OWNER_TOKEN=... QA_DATABASE_URL=postgresql://…@localhost:…/qa_fin npx tsx scripts/finance-api.ts
 * Замовлення-фікстури вставляються напряму в тестову БД (потрібні точні дати в минулому).
 * Лише localhost. Production — відмова.
 */
import { PrismaClient } from "@prisma/client";

const BASE = (process.env.QA_BASE_URL ?? "").replace(/\/+$/, "");
const OWNER = process.env.QA_OWNER_TOKEN ?? "";
const DB = process.env.QA_DATABASE_URL ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) || !OWNER || !/@(localhost|127\.0\.0\.1)[:/]/.test(DB)) {
  console.error("Відмова: лише локальний тестовий сервер і локальна тестова БД (QA_BASE_URL, QA_OWNER_TOKEN, QA_DATABASE_URL).");
  process.exit(2);
}
const prisma = new PrismaClient({ datasources: { db: { url: DB } } });

type R = { status: number; json: any };
async function call(method: string, path: string, token: string | null, body?: unknown): Promise<R> {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  let json: any = null;
  try { json = t ? JSON.parse(t) : null; } catch { json = t; }
  return { status: res.status, json };
}
let passed = 0, failed = 0;
function check(name: string, ok: boolean, ev: unknown) {
  if (ok) { passed++; console.log(`✅ ${name}`); }
  else { failed++; console.error(`❌ ${name} → ${JSON.stringify(ev).slice(0, 500)}`); }
}
const RUN = Date.now().toString(36).toUpperCase();
const A = `FIN-${RUN}-A`, B = `FIN-${RUN}-B`;
const D = (s: string) => new Date(s + "T12:00:00Z");
const RANGE = "from=2026-01-01&to=2026-01-07";

async function main() {
  const existing = await prisma.order.count({ where: { createdAt: { gte: D("2025-12-01"), lt: D("2026-02-01") } } });
  if (existing) throw new Error("У тестовій БД уже є замовлення за січень 2026 — потрібна порожня база");

  // Товари
  for (const [sku, price] of [[A, 1000], [B, 1500]] as const) {
    const r = await call("POST", "/api/crm/products", OWNER, { sku, name: `Fin ${sku.slice(-1)}`, price });
    if (r.status !== 201) throw new Error(`product ${sku}: ${r.status} ${JSON.stringify(r.json)}`);
  }

  // ── Права ──
  const pw = `Fin-${RUN}-pass-123`;
  const mk = (login: string, role: string) => call("POST", "/api/crm/staff", OWNER, { login, name: `Fin ${role} ${RUN}`, role, password: pw });
  await mk(`fin.m.${RUN.toLowerCase()}`, "MANAGER");
  await mk(`fin.v.${RUN.toLowerCase()}`, "VIEWER");
  const MT = (await call("POST", "/api/crm/login", null, { login: `fin.m.${RUN.toLowerCase()}`, password: pw })).json?.token;
  const VT = (await call("POST", "/api/crm/login", null, { login: `fin.v.${RUN.toLowerCase()}`, password: pw })).json?.token;
  for (const [who, t] of [["менеджер", MT], ["глядач", VT]] as const) {
    const r1 = await call("GET", "/api/crm/finance", t);
    const r2 = await call("GET", "/api/crm/finance/costs", t);
    const r3 = await call("PUT", `/api/crm/finance/costs/${A}`, t, { cost: 1 });
    const r4 = await call("POST", "/api/crm/finance/expenses", t, { day: "2026-01-02", category: "OTHER", amount: 1 });
    check(`${who}: фінанси, собівартість і витрати — 403`, [r1, r2, r3, r4].every((r) => r.status === 403), [r1.status, r2.status, r3.status, r4.status]);
  }
  const prodM = await call("GET", "/api/crm/products", MT);
  check("менеджер у «Товарах» не бачить собівартості", prodM.status === 200 && !JSON.stringify(prodM.json).includes('"cost"'), Object.keys(prodM.json.items?.[0] ?? {}));
  check("без входу — 401", (await call("GET", "/api/crm/finance", null)).status === 401, null);

  // ── Без собівартості прибуток не рахується ──
  const orders = [
    // отримано: 2×A, наложка, передоплата 200
    { number: `F${RUN}1`, status: "DELIVERED", paymentType: "COD", total: 2000, prepaidAmount: 200, isPaid: true, createdAt: D("2026-01-02"), closedAt: D("2026-01-04"), items: [{ sku: A, name: "Fin A", qty: 2, unitPrice: 1000 }] },
    // отримано: 1×B, повна передоплата
    { number: `F${RUN}2`, status: "DELIVERED", paymentType: "PREPAID", total: 1500, prepaidAmount: 0, isPaid: true, createdAt: D("2026-01-03"), closedAt: D("2026-01-05"), items: [{ sku: B, name: "Fin B", qty: 1, unitPrice: 1500 }] },
    // в дорозі (на дату звіту): передоплата 200
    { number: `F${RUN}3`, status: "SHIPPED", paymentType: "COD", total: 1000, prepaidAmount: 200, isPaid: false, createdAt: D("2026-01-05"), closedAt: null, items: [{ sku: A, name: "Fin A", qty: 1, unitPrice: 1000 }] },
    // скасовано
    { number: `F${RUN}4`, status: "CANCELLED", paymentType: "COD", total: 1000, prepaidAmount: 0, isPaid: false, createdAt: D("2026-01-05"), closedAt: D("2026-01-05"), items: [{ sku: A, name: "Fin A", qty: 1, unitPrice: 1000 }] },
    // відмова з передоплатою 200
    { number: `F${RUN}5`, status: "REFUSED", paymentType: "COD", total: 1000, prepaidAmount: 200, isPaid: false, createdAt: D("2026-01-03"), closedAt: D("2026-01-06"), items: [{ sku: A, name: "Fin A", qty: 1, unitPrice: 1000 }] },
    // отримано до періоду
    { number: `F${RUN}6`, status: "DELIVERED", paymentType: "COD", total: 1000, prepaidAmount: 0, isPaid: true, createdAt: D("2025-12-28"), closedAt: D("2025-12-30"), items: [{ sku: A, name: "Fin A", qty: 1, unitPrice: 1000 }] },
  ];
  for (const o of orders) {
    const { items, ...rest } = o;
    await prisma.order.create({
      data: { ...rest, source: "MANUAL", firstName: "Фін", lastName: "Тест", phone: "+380670000000", cityName: "Київ", subtotal: o.total, items: { create: items } } as any,
    });
  }
  await prisma.adSpendDaily.createMany({ data: [
    { accountId: `qa-fin-${RUN}`, day: "2026-01-04", spend: 300.4, currency: "UAH" },
    { accountId: `qa-fin-${RUN}`, day: "2026-01-05", spend: 99.7, currency: "UAH" },
    { accountId: "demo", day: "2026-01-05", spend: 5000, currency: "UAH" }, // демо — не рахується
  ] });

  let r = await call("GET", `/api/crm/finance?${RANGE}`, OWNER);
  check("без собівартості: валовий і чистий прибуток = null", r.status === 200 && r.json.report.grossProfit === null && r.json.report.netProfit === null, r.json?.report);
  check("без собівартості: видно, чого бракує (A — 2 шт, B — 1 шт)",
    JSON.stringify(r.json.report.cogs.missing.map((m: any) => [m.sku, m.units])) === JSON.stringify([[A, 2], [B, 1]]), r.json.report.cogs.missing);

  // ── Собівартість ──
  const bad = await call("PUT", `/api/crm/finance/costs/${A}`, OWNER, { cost: 10.5 });
  check("дробова собівартість — 400", bad.status === 400, bad);
  const neg = await call("PUT", `/api/crm/finance/costs/${A}`, OWNER, { cost: -1 });
  check("від'ємна собівартість — 400", neg.status === 400, neg.status);
  const none = await call("PUT", `/api/crm/finance/costs/NOPE-${RUN}`, OWNER, { cost: 10 });
  check("неіснуючий товар — 404", none.status === 404, none.status);
  const s1 = await call("PUT", `/api/crm/finance/costs/${A}`, OWNER, { cost: 600 });
  const s1b = await call("PUT", `/api/crm/finance/costs/${A}`, OWNER, { cost: 600 });
  const s2 = await call("PUT", `/api/crm/finance/costs/${B}`, OWNER, { cost: 900 });
  check("собівартість збережено; повтор тієї ж ціни не пише історію", s1.json.changed === true && s1b.json.changed === false && s2.json.changed === true, [s1.json, s1b.json, s2.json]);
  const hist = await call("GET", `/api/crm/finance/costs/${A}/history`, OWNER);
  check("історія A — один запис", hist.json.items.length === 1 && hist.json.items[0].cost === 600, hist.json);
  const costs = await call("GET", "/api/crm/finance/costs", OWNER);
  const ca = costs.json.items.find((x: any) => x.sku === A);
  check("список: A ціна 1000, собівартість 600, націнка 66.7 %, маржа 40 %", ca.cost === 600 && ca.markup === 66.7 && ca.margin === 40, ca);

  // ── Витрати ──
  const e1 = await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-03", category: "PACKAGING", amount: 150, note: "коробки" });
  const e2 = await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-04", category: "PURCHASE", amount: 6000 });
  const e3 = await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-06", category: "REFUND", amount: 200 });
  const e4 = await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-06", category: "RENT", amount: 777 });
  check("витрати додано (201)", [e1, e2, e3, e4].every((x) => x.status === 201), [e1.status, e2.status, e3.status, e4.status]);
  const badExp = [
    await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-03", category: "PACKAGING", amount: 0 }),
    await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-03", category: "PACKAGING", amount: 12.5 }),
    await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-01-03", category: "CASINO", amount: 10 }),
    await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2099-01-01", category: "OTHER", amount: 10 }),
    await call("POST", "/api/crm/finance/expenses", OWNER, { day: "2026-13-45", category: "OTHER", amount: 10 }),
  ];
  check("невірні витрати (0, дробова, чужа категорія, майбутнє, неіснуюча дата) — 400", badExp.every((x) => x.status === 400), badExp.map((x) => x.status));
  const del = await call("DELETE", `/api/crm/finance/expenses/${e4.json.expense.id}`, OWNER);
  const del2 = await call("DELETE", `/api/crm/finance/expenses/${e4.json.expense.id}`, OWNER);
  check("видалення витрати; повторне — 404", del.status === 200 && del2.status === 404, [del.status, del2.status]);
  const kept = await prisma.expense.findUnique({ where: { id: BigInt(e4.json.expense.id) } });
  check("видалена витрата лишилась у базі з позначкою (історія)", !!kept?.deletedAt, kept);
  const upd = await call("PATCH", `/api/crm/finance/expenses/${e1.json.expense.id}`, OWNER, { note: "коробки й скотч" });
  check("редагування коментаря", upd.status === 200 && upd.json.expense.note === "коробки й скотч" && upd.json.expense.amount === 150, upd.json);
  const list = await call("GET", `/api/crm/finance/expenses?${RANGE}`, OWNER);
  check("список витрат за період — 3 (видалена не показується)", list.json.items.length === 3, list.json.items.map((x: any) => x.category));

  // ── Звіт проти ручного розрахунку ──
  r = await call("GET", `/api/crm/finance?${RANGE}`, OWNER);
  const f = r.json.report;
  check("оборот: 2000 + 1500 + 1000 = 4500 (3 замовл.)", f.turnover.sum === 4500 && f.turnover.orders === 3, f.turnover);
  check("виручка (отримані в періоді): 3500", f.revenue.sum === 3500 && f.revenue.orders === 2, f.revenue);
  check("собівартість: 2×600 + 900 = 2100", f.cogs.known === 2100 && f.cogs.missing.length === 0, f.cogs);
  check("ціни внесені пізніше за замовлення — позначено як оцінку (3 шт)", f.cogs.unitsLate === 3, f.cogs);
  check("валовий прибуток 1400, маржа 40 %", f.grossProfit === 1400 && f.grossMargin === 40, [f.grossProfit, f.grossMargin]);
  check("Meta Ads: 300.4 + 99.7 → 400 (демо не рахується)", f.expenses.ads.uah === 400, f.expenses.ads);
  check("витрати в прибуток: пакування 150 + реклама 400 = 550", f.expenses.profitTotal === 550, f.expenses);
  check("чистий прибуток 850, рентабельність 24.3 %", f.netProfit === 850 && f.margin === 24.3, [f.netProfit, f.margin]);
  check("надійшло 3900 (передопл. 600, наложка 1800, повна 1500)", f.cash.inflow === 3900 && f.cash.prepay === 600 && f.cash.cod === 1800 && f.cash.full === 1500, f.cash);
  check("витрачено 150 + 6000 + 200 + 400 = 6750; рух −2850", f.cash.outflow === 6750 && f.cash.net === -2850, f.cash);
  check("відмови/повернення: 1 на 1000", f.returns.orders === 1 && f.returns.sum === 1000, f.returns);
  check("очікуємо наложку: 1000 − 200 = 800 (1 посилка)", f.receivables.sum === 800 && f.receivables.orders === 1, f.receivables);
  check("графік: 7 днів, сума виручки 3500", f.series.length === 7 && f.series.reduce((s: number, x: any) => s + x.revenue, 0) === 3500, f.series);

  // Зміна собівартості НЕ переписує минуле
  await call("PUT", `/api/crm/finance/costs/${A}`, OWNER, { cost: 700 });
  const after = (await call("GET", `/api/crm/finance?${RANGE}`, OWNER)).json.report;
  check("нова ціна A=700 не змінює минулий період (найраніша відома — 600)", after.cogs.known === 2100 && after.grossProfit === 1400, after.cogs);
  const hist2 = await call("GET", `/api/crm/finance/costs/${A}/history`, OWNER);
  check("історія A — 2 записи, нові зверху", hist2.json.items.map((x: any) => x.cost).join(",") === "700,600", hist2.json.items);

  // Період
  const inv = await call("GET", "/api/crm/finance?from=2026-01-07&to=2026-01-01", OWNER);
  const long = await call("GET", "/api/crm/finance?from=2020-01-01&to=2026-01-01", OWNER);
  const junk = await call("GET", "/api/crm/finance?from=yesterday", OWNER);
  check("невірний період (кінець раніше, > 366 днів, не дата) — 400", inv.status === 400 && long.status === 400 && junk.status === 400, [inv.status, long.status, junk.status]);
  const def = await call("GET", "/api/crm/finance", OWNER);
  check("без періоду — поточний місяць", def.status === 200 && def.json.report.from.endsWith("-01"), def.json.report?.from);

  // Прибирання фікстур (лише тестова БД)
  await prisma.adSpendDaily.deleteMany({ where: { accountId: `qa-fin-${RUN}` } });
  await prisma.adSpendDaily.deleteMany({ where: { accountId: "demo", day: "2026-01-05", spend: 5000 } });

  console.log(`\nfinance-api: ${passed} passed, ${failed} failed`);
  await prisma.$disconnect();
  if (failed) process.exit(1);
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
