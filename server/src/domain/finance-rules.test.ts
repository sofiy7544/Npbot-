/** Фінанси: контрольні приклади, пораховані вручну. Запуск: npx tsx src/domain/finance-rules.test.ts */
import { cashOf, costAt, financeReport, validMoney, type FinOrder } from "./finance-rules.js";

let passed = 0, failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passed++; console.log(`✅ ${name}`); }
  else { failed++; console.log(`❌ ${name}\n   отримано: ${g}\n   очікував: ${w}`); }
}
const D = (s: string) => new Date(s + "T12:00:00Z");
const day = (d: Date) => d.toISOString().slice(0, 10);

// ── costAt ──
const hist = [{ at: D("2026-12-01"), cost: 500 }, { at: D("2026-12-10"), cost: 550 }];
eq("собівартість до зміни ціни", costAt(hist, D("2026-12-05")), { cost: 500, late: false });
eq("собівартість після зміни ціни", costAt(hist, D("2026-12-12")), { cost: 550, late: false });
eq("замовлення раніше за першу ціну → найраніша, «оцінка»", costAt(hist, D("2026-11-20")), { cost: 500, late: true });
eq("немає ціни → null", costAt([], D("2026-12-05")), null);

// ── cashOf ──
const base: FinOrder = { id: 1, number: "SB-1", status: "NEW", paymentType: "COD", total: 1000, prepaidAmount: 0, isPaid: false, createdAt: D("2026-12-02"), closedAt: null, items: [] };
eq("наложка без передоплати, не отримано → грошей немає", cashOf(base, day), []);
eq("наложка, передоплата 200, не отримано → лише 200", cashOf({ ...base, prepaidAmount: 200 }, day), [{ day: "2026-12-02", amount: 200, kind: "prepay" }]);
eq("наложка, передоплата 200, отримано 05.12 → 200 + 800",
  cashOf({ ...base, prepaidAmount: 200, status: "DELIVERED", isPaid: true, closedAt: D("2026-12-05") }, day),
  [{ day: "2026-12-02", amount: 200, kind: "prepay" }, { day: "2026-12-05", amount: 800, kind: "cod" }]);
eq("повна передоплата → уся сума один раз", cashOf({ ...base, paymentType: "PREPAID", isPaid: true, status: "DELIVERED", closedAt: D("2026-12-06") }, day),
  [{ day: "2026-12-02", amount: 1000, kind: "full" }]);
eq("передоплата більша за суму → не більше суми", cashOf({ ...base, prepaidAmount: 5000, status: "DELIVERED", closedAt: D("2026-12-05") }, day),
  [{ day: "2026-12-02", amount: 1000, kind: "prepay" }]);
eq("відмова з передоплатою 200 → 200 надійшло (повернення — окремою витратою)", cashOf({ ...base, prepaidAmount: 200, status: "REFUSED", closedAt: D("2026-12-05") }, day),
  [{ day: "2026-12-02", amount: 200, kind: "prepay" }]);
eq("передоплата не внесена (PREPAID, не сплачено) → нічого", cashOf({ ...base, paymentType: "PREPAID" }, day), []);

// ── Звіт: магазин за 01–07.12 ──
const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"];
const A = "S-A", B = "S-B";
const orders: FinOrder[] = [
  // 1) отримано: 2×A по 1000, наложка, передоплата 200 → виручка 2000, собівартість 2×600
  { ...base, id: 1, number: "SB-1", status: "DELIVERED", total: 2000, prepaidAmount: 200, isPaid: true, createdAt: D("2026-12-02"), closedAt: D("2026-12-04"), items: [{ sku: A, name: "A", qty: 2, unitPrice: 1000 }] },
  // 2) отримано: 1×B 1500, повна передоплата → собівартість 900
  { ...base, id: 2, number: "SB-2", status: "DELIVERED", paymentType: "PREPAID", total: 1500, isPaid: true, createdAt: D("2026-12-03"), closedAt: D("2026-12-05"), items: [{ sku: B, name: "B", qty: 1, unitPrice: 1500 }] },
  // 3) в дорозі: 1×A 1000, передоплата 200 → у обороті, не у виручці; надійшло 200
  { ...base, id: 3, number: "SB-3", status: "SHIPPED", total: 1000, prepaidAmount: 200, createdAt: D("2026-12-05"), items: [{ sku: A, name: "A", qty: 1, unitPrice: 1000 }] },
  // 4) скасовано → ніде
  { ...base, id: 4, number: "SB-4", status: "CANCELLED", total: 1000, createdAt: D("2026-12-05"), closedAt: D("2026-12-05"), items: [{ sku: A, name: "A", qty: 1, unitPrice: 1000 }] },
  // 5) відмова з передоплатою 200 → повернення; надійшло 200
  { ...base, id: 5, number: "SB-5", status: "REFUSED", total: 1000, prepaidAmount: 200, createdAt: D("2026-12-03"), closedAt: D("2026-12-06"), items: [{ sku: A, name: "A", qty: 1, unitPrice: 1000 }] },
  // 6) отримано ДО періоду (закрито 30.11) → не у виручці цього періоду
  { ...base, id: 6, number: "SB-6", status: "DELIVERED", total: 1000, createdAt: D("2026-11-28"), closedAt: D("2026-11-30"), items: [{ sku: A, name: "A", qty: 1, unitPrice: 1000 }] },
];
const costs = new Map([[A, [{ at: D("2026-11-01"), cost: 600 }]], [B, [{ at: D("2026-11-01"), cost: 900 }]]]);
const expenses = [
  { day: "2026-12-03", category: "PACKAGING", amount: 150 },
  { day: "2026-12-04", category: "PURCHASE", amount: 6000 }, // лише гроші
  { day: "2026-12-06", category: "REFUND", amount: 200 },    // повернули передоплату SB-5 — лише гроші
  { day: "2026-11-29", category: "RENT", amount: 999 },      // поза періодом
];
const ads = [{ day: "2026-12-04", spend: 300.4, currency: "UAH" }, { day: "2026-12-05", spend: 99.7, currency: "UAH" }];
const r = financeReport({ from: "2026-12-01", to: "2026-12-07", days, orders, costs, expenses, ads, dayOf: day });

// Оборот: SB-1 2000 + SB-2 1500 + SB-3 1000 = 4500 (SB-4 скасовано, SB-5 відмова, SB-6 поза періодом)
eq("оборот замовлень", r.turnover, { orders: 3, sum: 4500 });
// Виручка: лише отримані в періоді: 2000 + 1500
eq("виручка (отримані)", r.revenue, { orders: 2, sum: 3500 });
// Собівартість: 2×600 + 900 = 2100
eq("собівартість", r.cogs.known, 2100);
eq("валовий прибуток 3500 − 2100", r.grossProfit, 1400);
// Реклама Meta: 300.4 + 99.7 = 400.1 → 400 грн
eq("Meta Ads, округлено до гривні", r.expenses.ads.uah, 400);
// Витрати в прибуток: пакування 150 + реклама 400 = 550 (закупівля й повернення — ні)
eq("витрати, що зменшують прибуток", r.expenses.profitTotal, 550);
eq("чистий прибуток 1400 − 550", r.netProfit, 850);
eq("рентабельність 850 / 3500", r.margin, 24.3);
eq("валова маржа 1400 / 3500", r.grossMargin, 40);
// Гроші: SB-1 200 (02.12) + 1800 (04.12); SB-2 1500; SB-3 200; SB-5 200 → 3900
eq("надходження", { inflow: r.cash.inflow, prepay: r.cash.prepay, cod: r.cash.cod, full: r.cash.full }, { inflow: 3900, prepay: 600, cod: 1800, full: 1500 });
// Вийшло: 150 + 6000 + 200 + 400 = 6750; рух коштів 3900 − 6750
eq("витрачено грошей (усе, включно із закупівлею)", r.cash.outflow, 6750);
eq("чистий рух коштів", r.cash.net, -2850);
eq("відмови й повернення", r.returns, { orders: 1, sum: 1000 });
eq("графік 04.12: виручка 2000, витрати 300, надійшло 1800", r.series.find((s) => s.day === "2026-12-04"), { day: "2026-12-04", revenue: 2000, expenses: 300, inflow: 1800 });
eq("сума графіка = виручка", r.series.reduce((s, x) => s + x.revenue, 0), 3500);

// Без собівартості — прибуток НЕ рахується
const r2 = financeReport({ from: "2026-12-01", to: "2026-12-07", days, orders, costs: new Map([[A, costs.get(A)!]]), expenses: [], ads: [], dayOf: day });
eq("немає ціни для B → валовий прибуток null", r2.grossProfit, null);
eq("немає ціни для B → чистий прибуток null", r2.netProfit, null);
eq("показує, чого бракує", r2.cogs.missing, [{ sku: B, name: "B", units: 1 }]);
// Реклама в доларах без курсу — чистий прибуток не вигадуємо
const r3 = financeReport({ from: "2026-12-01", to: "2026-12-07", days, orders, costs, expenses: [], ads: [{ day: "2026-12-03", spend: 10, currency: "USD" }], dayOf: day });
eq("реклама в USD без курсу → чистий прибуток null", r3.netProfit, null);
eq("валовий прибуток при цьому є", r3.grossProfit, 1400);
// Ціна внесена пізніше за замовлення → «оцінка»
const r4 = financeReport({ from: "2026-12-01", to: "2026-12-07", days, orders, costs: new Map([[A, [{ at: D("2026-12-20"), cost: 600 }]], [B, costs.get(B)!]]), expenses: [], ads: [], dayOf: day });
eq("пізня ціна: пораховано, але позначено", { gross: r4.grossProfit, late: r4.cogs.unitsLate }, { gross: 1400, late: 2 });

eq("сума: 0 не можна", validMoney(0), false);
eq("сума: дробова не можна", validMoney(10.5), false);
eq("сума: 1500 можна", validMoney(1500), true);
eq("собівартість 0 можна (подарунок)", validMoney(0, true), true);

console.log(`\nfinance-rules: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
