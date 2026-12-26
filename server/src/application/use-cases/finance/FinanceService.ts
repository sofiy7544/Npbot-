/**
 * Фінанси (лише власник; доступ перевіряє crm-routes OWNER_ONLY /api/crm/finance*).
 * Розрахунки — у чистому domain/finance-rules.ts; тут лише вибірка даних і запис.
 */
import type { PrismaClient } from "@prisma/client";
import { addDays, kyivDate, kyivMidnight } from "../../../shared/kyiv-time.js";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_KEYS,
  financeReport,
  type CostPoint,
  type ExpenseCategory,
  type FinanceReport,
} from "../../../domain/finance-rules.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 366;

export class FinanceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export interface ExpenseInput { day: string; category: ExpenseCategory; amount: number; note?: string }

export class FinanceService {
  constructor(private readonly d: { prisma: PrismaClient; now?: () => Date }) {}
  private now() { return this.d.now ? this.d.now() : new Date(); }

  /** Перевіряє й нормалізує період. Порожньо — поточний місяць до сьогодні. */
  range(fromIn?: string, toIn?: string): { from: string; to: string; days: string[] } {
    const today = kyivDate(this.now());
    const to = toIn && DAY_RE.test(toIn) ? toIn : today;
    const from = fromIn && DAY_RE.test(fromIn) ? fromIn : to.slice(0, 8) + "01";
    if (from > to) throw new FinanceError("Початок періоду пізніше за кінець");
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.push(d);
      if (days.length > MAX_RANGE_DAYS) throw new FinanceError(`Період не довше ${MAX_RANGE_DAYS} днів`);
    }
    return { from, to, days };
  }

  async report(fromIn?: string, toIn?: string): Promise<FinanceReport & { receivables: unknown; awaitingPayment: unknown; costsSet: number; products: number }> {
    const { from, to, days } = this.range(fromIn, toIn);
    const start = kyivMidnight(from), end = kyivMidnight(addDays(to, 1));
    const p = this.d.prisma;
    const [orders, costRows, expenses, ads, transit, unpaid, costsSet, products] = await Promise.all([
      p.order.findMany({
        where: { OR: [{ createdAt: { gte: start, lt: end } }, { closedAt: { gte: start, lt: end } }] },
        select: {
          id: true, number: true, status: true, paymentType: true, total: true, prepaidAmount: true, isPaid: true,
          createdAt: true, closedAt: true, items: { select: { sku: true, name: true, qty: true, unitPrice: true } },
        },
      }),
      p.productCostChange.findMany({ orderBy: [{ sku: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: { sku: true, cost: true, createdAt: true } }),
      p.expense.findMany({ where: { deletedAt: null, day: { gte: from, lte: to } }, select: { day: true, category: true, amount: true } }),
      // Демо-рядки (accountId "demo") ніколи не рахуються — як в «Аналітиці».
      p.adSpendDaily.findMany({ where: { day: { gte: from, lte: to }, accountId: { not: "demo" } }, select: { day: true, spend: true, currency: true } }),
      // Борг «в дорозі»: наложка, яку ще має отримати НП (поточний стан, не за період).
      p.order.findMany({ where: { status: "SHIPPED", paymentType: "COD", isPaid: false }, select: { total: true, prepaidAmount: true } }),
      // Чекають оплати: передоплатні замовлення в роботі, ще не сплачені.
      p.order.findMany({ where: { status: { in: ["NEW", "CONFIRMED"] }, paymentType: { not: "COD" }, isPaid: false }, select: { total: true, prepaidAmount: true } }),
      p.productCostChange.groupBy({ by: ["sku"] }).then((r) => r.length),
      p.product.count({ where: { isActive: true } }),
    ]);
    const costs = new Map<string, CostPoint[]>();
    for (const c of costRows) {
      const list = costs.get(c.sku) ?? [];
      list.push({ at: c.createdAt, cost: c.cost });
      costs.set(c.sku, list);
    }
    const r = financeReport({
      from, to, days, costs,
      orders: orders.map((o) => ({ ...o, id: String(o.id) })),
      expenses,
      ads: ads.map((a) => ({ day: a.day, spend: Number(a.spend), currency: a.currency })),
      dayOf: (d) => kyivDate(d),
    });
    return {
      ...r,
      receivables: { orders: transit.length, sum: transit.reduce((s, o) => s + Math.max(0, o.total - Math.min(o.prepaidAmount, o.total)), 0) },
      awaitingPayment: { orders: unpaid.length, sum: unpaid.reduce((s, o) => s + Math.max(0, o.total - o.prepaidAmount), 0) },
      costsSet,
      products,
    };
  }

  /** Товари з поточною собівартістю (остання зміна). */
  async costs() {
    const [products, rows] = await Promise.all([
      this.d.prisma.product.findMany({
        orderBy: [{ isActive: "desc" }, { name: "asc" }],
        select: { id: true, sku: true, name: true, model: true, volume: true, color: true, price: true, isActive: true, imageUrl: true },
      }),
      this.d.prisma.productCostChange.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    ]);
    const last = new Map<string, { cost: number; at: Date; actor: string | null }>();
    for (const r of rows) last.set(r.sku, { cost: r.cost, at: r.createdAt, actor: r.actor });
    return products.map((p) => {
      const c = last.get(p.sku);
      return {
        ...p,
        id: String(p.id),
        cost: c ? c.cost : null,
        costSetAt: c ? c.at : null,
        markup: c && c.cost > 0 ? Math.round(((p.price - c.cost) / c.cost) * 1000) / 10 : null,
        margin: c && p.price > 0 ? Math.round(((p.price - c.cost) / p.price) * 1000) / 10 : null,
      };
    });
  }

  /** Нова собівартість. Однакова з поточною — не пишемо (історія без шуму). */
  async setCost(sku: string, cost: number, note: string, actor: string) {
    const product = await this.d.prisma.product.findUnique({ where: { sku }, select: { sku: true } });
    if (!product) throw new FinanceError("Товар не знайдено", 404);
    const cur = await this.d.prisma.productCostChange.findFirst({ where: { sku }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (cur && cur.cost === cost) return { changed: false, cost };
    await this.d.prisma.productCostChange.create({ data: { sku, cost, note: note.slice(0, 300), actor } });
    return { changed: true, cost };
  }

  async costHistory(sku: string) {
    const rows = await this.d.prisma.productCostChange.findMany({ where: { sku }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
    return rows.map((r) => ({ id: String(r.id), cost: r.cost, note: r.note, actor: r.actor, at: r.createdAt }));
  }

  async expenses(fromIn?: string, toIn?: string) {
    const { from, to } = this.range(fromIn, toIn);
    const rows = await this.d.prisma.expense.findMany({
      where: { deletedAt: null, day: { gte: from, lte: to } },
      orderBy: [{ day: "desc" }, { id: "desc" }],
      take: 1000,
    });
    return { from, to, items: rows.map((e) => ({ id: String(e.id), day: e.day, category: e.category, amount: e.amount, note: e.note, actor: e.actor, createdAt: e.createdAt })) };
  }

  checkDay(day: string) {
    if (!DAY_RE.test(day) || Number.isNaN(kyivMidnight(day).getTime())) throw new FinanceError("Невірна дата");
    if (day > addDays(kyivDate(this.now()), 1)) throw new FinanceError("Дата витрати — не в майбутньому");
  }

  async addExpense(input: ExpenseInput, actor: string) {
    this.checkDay(input.day);
    const e = await this.d.prisma.expense.create({ data: { day: input.day, category: input.category, amount: input.amount, note: (input.note ?? "").slice(0, 300), actor } });
    return { id: String(e.id), day: e.day, category: e.category, amount: e.amount, note: e.note };
  }

  async updateExpense(id: bigint, patch: Partial<ExpenseInput>) {
    if (patch.day !== undefined) this.checkDay(patch.day);
    const r = await this.d.prisma.expense.updateMany({ where: { id, deletedAt: null }, data: { ...patch, ...(patch.note !== undefined ? { note: patch.note.slice(0, 300) } : {}) } });
    if (!r.count) throw new FinanceError("Витрату не знайдено", 404);
    const e = await this.d.prisma.expense.findUnique({ where: { id } });
    return e && { id: String(e.id), day: e.day, category: e.category, amount: e.amount, note: e.note };
  }

  /** М'яке видалення: рядок лишається в базі з deletedAt (історія), у звітах не рахується. */
  async deleteExpense(id: bigint) {
    const r = await this.d.prisma.expense.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: this.now() } });
    if (!r.count) throw new FinanceError("Витрату не знайдено", 404);
    return true;
  }

  categories() {
    return EXPENSE_CATEGORIES.map((c) => ({ ...c }));
  }
  static readonly categoryKeys = EXPENSE_KEYS;
}
