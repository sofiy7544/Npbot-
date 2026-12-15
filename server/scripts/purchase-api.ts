/**
 * Закупки й постачальники — «чорна скринька» через HTTP на ОКРЕМІЙ тестовій базі:
 * права (лише власник), постачальник, закупка, прийняття на склад РІВНО один раз (і при двох одночасних
 * запитах), собівартість, оплати без переплати, борг, скасування, «Фінанси» бачать оплату як закупівлю.
 *
 *   QA_BASE_URL=http://localhost:3902 QA_OWNER_TOKEN=... QA_DATABASE_URL=postgresql://…@localhost:…/qa_fresh npx tsx scripts/purchase-api.ts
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
const A = `PUR-${RUN}-A`, B = `PUR-${RUN}-B`;
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });

async function main() {
  for (const [sku, price] of [[A, 1000], [B, 1500]] as const) {
    const r = await call("POST", "/api/crm/products", OWNER, { sku, name: `Pur ${sku.slice(-1)}`, price });
    if (r.status !== 201) throw new Error(`product ${sku}: ${r.status} ${JSON.stringify(r.json)}`);
  }
  const pa = await prisma.product.findUniqueOrThrow({ where: { sku: A } });
  const pb = await prisma.product.findUniqueOrThrow({ where: { sku: B } });
  await prisma.product.update({ where: { id: pa.id }, data: { stockQty: 2 } }); // A уже на обліку: 2 шт; B — без обліку

  // ── Права ──
  const pw = `Pur-${RUN}-pass-123`;
  await call("POST", "/api/crm/staff", OWNER, { login: `pur.m.${RUN.toLowerCase()}`, name: `Pur M ${RUN}`, role: "MANAGER", password: pw });
  const MT = (await call("POST", "/api/crm/login", null, { login: `pur.m.${RUN.toLowerCase()}`, password: pw })).json?.token;
  for (const [m, p] of [["GET", "/api/crm/purchases"], ["GET", "/api/crm/suppliers"], ["POST", "/api/crm/suppliers"], ["GET", "/api/crm/purchases/suggestions"]] as const) {
    const r = await call(m, p, MT, m === "POST" ? { name: "X" } : undefined);
    check(`менеджер: ${m} ${p} → 403`, r.status === 403, r);
  }
  check("без входу → 401", (await call("GET", "/api/crm/purchases", null)).status === 401, null);

  // ── Постачальник ──
  check("назва з 1 символу → 400", (await call("POST", "/api/crm/suppliers", OWNER, { name: "Z" })).status === 400, null);
  const s1 = await call("POST", "/api/crm/suppliers", OWNER, { name: `Опт ${RUN}`, contact: "Іван", phone: "+380500000000" });
  check("постачальник створений", s1.status === 201 && s1.json.supplier?.id, s1);
  const SID = s1.json.supplier.id as string;
  check("дубль назви → 409", (await call("POST", "/api/crm/suppliers", OWNER, { name: `опт ${RUN}` })).status === 409, null);

  // ── Закупка: валідація ──
  const bad = [
    { supplierId: SID, items: [] },
    { supplierId: SID, items: [{ productId: String(pa.id), qty: 0, unitCost: 500 }] },
    { supplierId: SID, items: [{ productId: String(pa.id), qty: 1.5, unitCost: 500 }] },
    { supplierId: SID, items: [{ productId: String(pa.id), qty: 1, unitCost: -1 }] },
    { supplierId: SID, items: [{ productId: String(pa.id), qty: 1, unitCost: 500 }, { productId: String(pa.id), qty: 2, unitCost: 500 }] },
    { supplierId: "999999999", items: [{ productId: String(pa.id), qty: 1, unitCost: 500 }] },
    { supplierId: SID, items: [{ productId: "999999999", qty: 1, unitCost: 500 }] },
  ];
  for (const [i, b] of bad.entries()) {
    const r = await call("POST", "/api/crm/purchases", OWNER, b);
    check(`невірна закупка #${i + 1} → 4xx`, r.status === 400 || r.status === 404, r);
  }

  // ── Закупка 1: 10×A по 600 + 5×B по 900 = 10 500 ──
  const c1 = await call("POST", "/api/crm/purchases", OWNER, { supplierId: SID, note: "перша", items: [{ productId: String(pa.id), qty: 10, unitCost: 600 }, { productId: String(pb.id), qty: 5, unitCost: 900 }] });
  check("закупка створена, сума 10 500", c1.status === 201 && c1.json.purchase.total === 10500 && c1.json.purchase.status === "DRAFT", c1);
  const P1 = c1.json.purchase.id as string;
  const st0 = await prisma.product.findUniqueOrThrow({ where: { id: pa.id } });
  check("чернетка не змінює склад", st0.stockQty === 2, st0.stockQty);

  const ed = await call("PATCH", `/api/crm/purchases/${P1}`, OWNER, { items: [{ productId: String(pa.id), qty: 10, unitCost: 600 }, { productId: String(pb.id), qty: 4, unitCost: 900 }] });
  check("редагування чернетки: сума 9 600", ed.status === 200 && ed.json.purchase.total === 9600, ed);
  const ord = await call("POST", `/api/crm/purchases/${P1}/ordered`, OWNER);
  check("позначено «Замовлено»", ord.status === 200 && ord.json.purchase.status === "ORDERED", ord);
  check("повторно «Замовлено» → 409", (await call("POST", `/api/crm/purchases/${P1}/ordered`, OWNER)).status === 409, null);

  // Оплати: 4 000, потім спроба переплатити, потім дві одночасні на залишок 5 600
  const pay1 = await call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 4000, day: today });
  check("оплата 4 000 → борг 5 600", pay1.status === 201 && pay1.json.purchase.paid === 4000 && pay1.json.purchase.debt === 5600, pay1);
  const over = await call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 6000 });
  check("переплата → 409", over.status === 409, over);
  check("оплата в майбутньому → 400", (await call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 10, day: "2099-01-01" })).status === 400, null);
  check("дробова сума → 400", (await call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 10.5 })).status === 400, null);
  const [x1, x2] = await Promise.all([
    call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 5600 }),
    call("POST", `/api/crm/purchases/${P1}/payments`, OWNER, { amount: 5600 }),
  ]);
  check("дві одночасні оплати залишку: пройшла одна", [x1.status, x2.status].sort().join(",") === "201,409", [x1.status, x2.status]);
  const paidSum = (await prisma.expense.aggregate({ where: { purchaseId: BigInt(P1), deletedAt: null }, _sum: { amount: true } }))._sum.amount;
  check("сплачено рівно 9 600, без переплати", paidSum === 9600, paidSum);
  const cats = await prisma.expense.findMany({ where: { purchaseId: BigInt(P1) }, select: { category: true } });
  check("оплати — витрати «Закупівля» (PURCHASE)", cats.every((c) => c.category === "PURCHASE"), cats);
  check("скасувати оплачену → 409", (await call("POST", `/api/crm/purchases/${P1}/cancel`, OWNER)).status === 409, null);

  // Прийняття: два одночасні запити — склад збільшується ОДИН раз
  const [r1, r2] = await Promise.all([
    call("POST", `/api/crm/purchases/${P1}/receive`, OWNER, { updateCost: true }),
    call("POST", `/api/crm/purchases/${P1}/receive`, OWNER, { updateCost: true }),
  ]);
  check("два одночасні «Прийняти»: один 200, другий 409", [r1.status, r2.status].sort().join(",") === "200,409", [r1.status, r2.status, r1.json?.error ?? r2.json?.error]);
  const a1 = await prisma.product.findUniqueOrThrow({ where: { id: pa.id } });
  const b1 = await prisma.product.findUniqueOrThrow({ where: { id: pb.id } });
  check("A: 2 + 10 = 12 шт", a1.stockQty === 12, a1.stockQty);
  check("B (без обліку): стало 4 шт", b1.stockQty === 4, b1.stockQty);
  const mv = await prisma.stockMovement.findMany({ where: { productId: { in: [pa.id, pb.id] }, kind: "purchase" } });
  check("журнал складу: 2 записи «purchase» з номером закупки", mv.length === 2 && mv.every((m) => (m.reason ?? "").includes("З-")), mv.map((m) => [m.sku, m.qty, m.reason]));
  check("повторне прийняття → 409", (await call("POST", `/api/crm/purchases/${P1}/receive`, OWNER)).status === 409, null);
  check("редагувати прийняту → 409", (await call("PATCH", `/api/crm/purchases/${P1}`, OWNER, { note: "x" })).status === 409, null);

  const cost = await call("GET", "/api/crm/finance/costs", OWNER);
  const ca = cost.json.items.find((x: any) => x.sku === A), cb = cost.json.items.find((x: any) => x.sku === B);
  check("собівартість оновлена з закупки (A 600, B 900)", ca?.cost === 600 && cb?.cost === 900, [ca, cb]);

  // ── Закупка 2 без оновлення собівартості, скасування ──
  const c2 = await call("POST", "/api/crm/purchases", OWNER, { supplierId: SID, items: [{ productId: String(pa.id), qty: 3, unitCost: 700 }] });
  const P2 = c2.json.purchase.id as string;
  const rc2 = await call("POST", `/api/crm/purchases/${P2}/receive`, OWNER, { updateCost: false });
  check("прийнято без зміни собівартості", rc2.status === 200 && rc2.json.purchase.costsUpdated.length === 0, rc2);
  const ca2 = (await call("GET", "/api/crm/finance/costs", OWNER)).json.items.find((x: any) => x.sku === A);
  check("собівартість A лишилась 600", ca2?.cost === 600, ca2);
  check("A: 12 + 3 = 15 шт", (await prisma.product.findUniqueOrThrow({ where: { id: pa.id } })).stockQty === 15, null);

  const c3 = await call("POST", "/api/crm/purchases", OWNER, { supplierId: SID, items: [{ productId: String(pb.id), qty: 1, unitCost: 100 }] });
  const P3 = c3.json.purchase.id as string;
  const cn = await call("POST", `/api/crm/purchases/${P3}/cancel`, OWNER);
  check("скасування чернетки без оплат", cn.status === 200 && cn.json.purchase.status === "CANCELLED" && cn.json.purchase.debt === 0, cn);
  check("прийняти скасовану → 409", (await call("POST", `/api/crm/purchases/${P3}/receive`, OWNER)).status === 409, null);
  check("оплатити скасовану → 409", (await call("POST", `/api/crm/purchases/${P3}/payments`, OWNER, { amount: 10 })).status === 409, null);

  // ── Борг постачальника, архів ──
  const sup = (await call("GET", "/api/crm/suppliers", OWNER)).json.items.find((s: any) => s.id === SID);
  check("борг постачальника = 2 100 (закупка 2 не сплачена), скасована не рахується", sup?.debt === 2100 && sup?.purchases === 2 && sup?.total === 11700, sup);
  check("в архів з боргом → 400", (await call("DELETE", `/api/crm/suppliers/${SID}`, OWNER)).status === 400, null);
  await call("POST", `/api/crm/purchases/${P2}/payments`, OWNER, { amount: 2100 });
  check("після оплати — в архів", (await call("DELETE", `/api/crm/suppliers/${SID}`, OWNER)).status === 200, null);
  const arch = await prisma.supplier.findUniqueOrThrow({ where: { id: BigInt(SID) } });
  check("постачальник не видалений, лише в архіві; закупки на місці", arch.archivedAt != null && (await prisma.purchase.count({ where: { supplierId: arch.id } })) === 3, arch);

  // ── «Фінанси»: оплати — у грошах, не в прибутку ──
  const f = await call("GET", `/api/crm/finance?from=${today}&to=${today}`, OWNER);
  const purCat = f.json?.report?.expenses?.byCategory?.find?.((c: any) => c.key === "PURCHASE");
  check("Фінанси: закупівля 11 700 у витратах за сьогодні", f.status === 200 && (purCat?.amount ?? 0) >= 11700, f.json?.report?.expenses);
  check("Фінанси: закупівля позначена «не впливає на прибуток»", purCat?.profit === false, purCat);
  check("Фінанси: «на прибуток» менше за «усі витрати» щонайменше на закупівлю", (f.json.report.expenses.total - f.json.report.expenses.profitTotal) >= 11700, f.json?.report?.expenses);

  // ── Що дозамовити ──
  const sg = await call("GET", "/api/crm/purchases/suggestions", OWNER);
  check("рекомендації відповідають", sg.status === 200 && Array.isArray(sg.json.items), sg);
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await prisma.$disconnect();
    console.log(`purchase-api: ${passed} passed, ${failed} failed`);
    if (failed) process.exit(1);
  });
