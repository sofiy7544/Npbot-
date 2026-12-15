/**
 * Фінанси (лише власник): чисті правила розрахунку. Гроші — цілі гривні (Int), як у всьому проєкті.
 *
 * Визначення (показуються у CRM поруч із цифрами):
 *  - Оборот замовлень — сума замовлень, СТВОРЕНИХ за період, без скасованих, відмов і повернень (як на «Огляді»).
 *  - Виручка — замовлення, які клієнт ОТРИМАВ (DELIVERED) за період (дата закриття). Від неї рахується прибуток.
 *  - Собівартість — к-сть × закупівельна ціна, що діяла на дату замовлення (історія ProductCostChange).
 *    Якщо ціну внесли пізніше за дату замовлення — береться найраніша відома, позиція позначається «оцінка».
 *    Якщо ціни немає взагалі — валовий і чистий прибуток НЕ рахуються (null) і показується, чого бракує.
 *  - Витрати — внесені вручну (категорії з profit=true) + Meta Ads у гривнях. Закупівля товару й повернення
 *    коштів клієнтам — лише гроші (рух коштів), не прибуток: інакше собівартість/виручка врахувались би двічі.
 *  - Надходження — із самих замовлень, тому одна оплата не врахується двічі:
 *      повна передоплата (не наложка, isPaid) → уся сума на дату замовлення;
 *      наложка: внесена передоплата → на дату замовлення; решта — коли посилку отримано (DELIVERED, дата закриття).
 *    Повернення передоплати після відмови фіксується витратою «Повернення коштів».
 */

export type ExpenseCategory =
  | "ADS" | "DELIVERY" | "PACKAGING" | "SALARY" | "RENT" | "SERVICES" | "FEES" | "TAXES" | "PURCHASE" | "REFUND" | "OTHER";

export const EXPENSE_CATEGORIES: ReadonlyArray<{ key: ExpenseCategory; label: string; profit: boolean }> = [
  { key: "ADS", label: "Реклама (інша, не Meta Ads)", profit: true },
  { key: "DELIVERY", label: "Доставка за наш рахунок", profit: true },
  { key: "PACKAGING", label: "Пакування", profit: true },
  { key: "SALARY", label: "Зарплата", profit: true },
  { key: "RENT", label: "Оренда", profit: true },
  { key: "SERVICES", label: "Сервіси й підписки", profit: true },
  { key: "FEES", label: "Комісії банку / еквайрингу", profit: true },
  { key: "TAXES", label: "Податки", profit: true },
  { key: "OTHER", label: "Інше", profit: true },
  { key: "PURCHASE", label: "Закупівля товару (лише гроші)", profit: false },
  { key: "REFUND", label: "Повернення коштів клієнтам (лише гроші)", profit: false },
];
export const EXPENSE_KEYS = EXPENSE_CATEGORIES.map((c) => c.key) as [ExpenseCategory, ...ExpenseCategory[]];
const PROFIT_CAT = new Set(EXPENSE_CATEGORIES.filter((c) => c.profit).map((c) => c.key));

export const MAX_MONEY = 100_000_000;
const NOT_SALE = new Set(["CANCELLED", "REFUSED", "RETURNED"]);

export interface CostPoint { at: Date; cost: number }
export interface FinOrderItem { sku: string; name: string; qty: number; unitPrice: number }
export interface FinOrder {
  id: string | number | bigint;
  number: string;
  status: string;
  paymentType: string;
  total: number;
  prepaidAmount: number;
  isPaid: boolean;
  createdAt: Date;
  closedAt: Date | null;
  items: FinOrderItem[];
}
export interface FinExpense { day: string; category: string; amount: number }
export interface FinAdSpend { day: string; spend: number; currency: string }

/** Ціна, що діяла на дату `at`. history — за зростанням дати. late=true: внесена пізніше за замовлення. */
export function costAt(history: readonly CostPoint[] | undefined, at: Date): { cost: number; late: boolean } | null {
  if (!history || !history.length) return null;
  let found: CostPoint | null = null;
  for (const h of history) {
    if (h.at.getTime() <= at.getTime()) found = h;
    else break;
  }
  return found ? { cost: found.cost, late: false } : { cost: history[0]!.cost, late: true };
}

/** Рух грошей від замовлення: [{день, сума, тип}]. Сума за замовлення ніколи не перевищує total. */
export function cashOf(o: FinOrder, dayOf: (d: Date) => string): Array<{ day: string; amount: number; kind: "prepay" | "full" | "cod" }> {
  const total = Math.max(0, o.total);
  const created = dayOf(o.createdAt);
  if (o.paymentType !== "COD" && o.isPaid) return total ? [{ day: created, amount: total, kind: "full" }] : [];
  const pre = Math.min(Math.max(0, o.prepaidAmount), total);
  const out: Array<{ day: string; amount: number; kind: "prepay" | "full" | "cod" }> = [];
  if (pre > 0) out.push({ day: created, amount: pre, kind: "prepay" });
  if (o.status === "DELIVERED" && total - pre > 0) {
    out.push({ day: dayOf(o.closedAt ?? o.createdAt), amount: total - pre, kind: "cod" });
  }
  return out;
}

const inRange = (day: string, from: string, to: string) => day >= from && day <= to;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export interface FinanceReport {
  from: string;
  to: string;
  turnover: { orders: number; sum: number };
  revenue: { orders: number; sum: number };
  cogs: { known: number; units: number; unitsKnown: number; unitsLate: number; missing: Array<{ sku: string; name: string; units: number }> };
  grossProfit: number | null;
  expenses: {
    total: number;
    byCategory: Array<{ key: string; label: string; amount: number; profit: boolean }>;
    ads: { uah: number; other: Array<{ currency: string; amount: number }> };
    profitTotal: number;
  };
  netProfit: number | null;
  margin: number | null;
  grossMargin: number | null;
  cash: { inflow: number; prepay: number; cod: number; full: number; outflow: number; net: number };
  returns: { orders: number; sum: number };
  series: Array<{ day: string; revenue: number; expenses: number; inflow: number }>;
}

/**
 * Звіт за період [from..to] (дні за Києвом, YYYY-MM-DD).
 * orders — усі замовлення, створені АБО закриті в періоді (інші не впливають).
 */
export function financeReport(input: {
  from: string;
  to: string;
  days: string[];
  orders: readonly FinOrder[];
  costs: ReadonlyMap<string, readonly CostPoint[]>;
  expenses: readonly FinExpense[];
  ads: readonly FinAdSpend[];
  dayOf: (d: Date) => string;
}): FinanceReport {
  const { from, to, dayOf } = input;
  const series = new Map(input.days.map((d) => [d, { day: d, revenue: 0, expenses: 0, inflow: 0 }]));

  let tCount = 0, tSum = 0, rCount = 0, rSum = 0, retCount = 0, retSum = 0;
  let cogsKnown = 0, units = 0, unitsKnown = 0, unitsLate = 0;
  const missing = new Map<string, { sku: string; name: string; units: number }>();
  const cash = { inflow: 0, prepay: 0, cod: 0, full: 0, outflow: 0, net: 0 };

  for (const o of input.orders) {
    if (inRange(dayOf(o.createdAt), from, to) && !NOT_SALE.has(o.status)) { tCount++; tSum += o.total; }
    const closed = o.closedAt ? dayOf(o.closedAt) : null;
    if (o.status === "DELIVERED" && closed && inRange(closed, from, to)) {
      rCount++; rSum += o.total;
      const s = series.get(closed); if (s) s.revenue += o.total;
      for (const i of o.items) {
        units += i.qty;
        const c = costAt(input.costs.get(i.sku), o.createdAt);
        if (!c) {
          const m = missing.get(i.sku) ?? { sku: i.sku, name: i.name, units: 0 };
          m.units += i.qty; missing.set(i.sku, m);
          continue;
        }
        unitsKnown += i.qty; if (c.late) unitsLate += i.qty;
        cogsKnown += c.cost * i.qty;
      }
    }
    if ((o.status === "REFUSED" || o.status === "RETURNED") && closed && inRange(closed, from, to)) { retCount++; retSum += o.total; }
    for (const m of cashOf(o, dayOf)) {
      if (!inRange(m.day, from, to)) continue;
      cash.inflow += m.amount; cash[m.kind] += m.amount;
      const s = series.get(m.day); if (s) s.inflow += m.amount;
    }
  }

  const cats = new Map(EXPENSE_CATEGORIES.map((c) => [c.key as string, { key: c.key as string, label: c.label, amount: 0, profit: c.profit }]));
  let expTotal = 0, expProfit = 0;
  for (const e of input.expenses) {
    if (!inRange(e.day, from, to)) continue;
    const c = cats.get(e.category) ?? cats.get("OTHER")!;
    c.amount += e.amount; expTotal += e.amount;
    if (PROFIT_CAT.has(c.key as ExpenseCategory)) {
      expProfit += e.amount;
      const s = series.get(e.day); if (s) s.expenses += e.amount;
    }
  }
  let adsUah = 0;
  const adsOther = new Map<string, number>();
  for (const a of input.ads) {
    if (!inRange(a.day, from, to)) continue;
    if ((a.currency || "UAH").toUpperCase() === "UAH") {
      adsUah += a.spend;
      const s = series.get(a.day); if (s) s.expenses += a.spend;
    } else adsOther.set(a.currency, (adsOther.get(a.currency) ?? 0) + a.spend);
  }
  adsUah = Math.round(adsUah);
  for (const s of series.values()) s.expenses = Math.round(s.expenses);
  expProfit += adsUah; expTotal += adsUah;
  cash.outflow = expTotal;
  cash.net = cash.inflow - cash.outflow;

  const costComplete = missing.size === 0;
  const grossProfit = costComplete ? rSum - cogsKnown : null;
  const netProfit = grossProfit === null || adsOther.size ? null : grossProfit - expProfit;
  return {
    from, to,
    turnover: { orders: tCount, sum: tSum },
    revenue: { orders: rCount, sum: rSum },
    cogs: { known: cogsKnown, units, unitsKnown, unitsLate, missing: [...missing.values()].sort((a, b) => b.units - a.units) },
    grossProfit,
    expenses: {
      total: expTotal,
      byCategory: [...cats.values()].filter((c) => c.amount > 0),
      ads: { uah: adsUah, other: [...adsOther].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 })) },
      profitTotal: expProfit,
    },
    netProfit,
    margin: netProfit === null ? null : pct(netProfit, rSum),
    grossMargin: grossProfit === null ? null : pct(grossProfit, rSum),
    cash,
    returns: { orders: retCount, sum: retSum },
    series: [...series.values()],
  };
}

/** Перевірка суми, що вводить власник: ціле, 0 < x ≤ MAX_MONEY. */
export function validMoney(x: unknown, allowZero = false): x is number {
  return typeof x === "number" && Number.isInteger(x) && x <= MAX_MONEY && (allowZero ? x >= 0 : x > 0);
}
