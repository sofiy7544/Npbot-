/**
 * Закупки й постачальники (лише власник). Правила — domain/purchase-rules.ts.
 *
 * - Прийняти на склад: одна транзакція — умовне «захоплення» статусу (DRAFT|ORDERED → RECEIVED, рівно один раз,
 *   навіть при подвійному кліку чи двох вкладках) + атомарний прихід кожного рядка (StockService.receiveInTx).
 *   Після — за бажанням оновлюється собівартість (історія ProductCostChange, минуле не переписується).
 * - Оплата: витрата PURCHASE з purchaseId (видно у «Фінансах»; на прибуток не впливає — товар уже в собівартості).
 *   Рядок закупки блокується (FOR UPDATE), тож дві одночасні оплати не дадуть переплати.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { kyivDate } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";
import {
  canCancel,
  canReceive,
  debtOf,
  EDITABLE,
  lineError,
  payable,
  purchaseNo,
  purchaseTotal,
  type LineInput,
  type PurchaseStatus,
} from "../../../domain/purchase-rules.js";
import type { FinanceService } from "../finance/FinanceService.js";
import type { StockService } from "../warehouse/StockService.js";

const log = makeLogger("purchases");

export class PurchaseError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type SupplierInput = { name: string; contact?: string; phone?: string; note?: string };
type PurchaseInput = { supplierId: string; items: LineInput[]; note?: string };

const withItems = { items: { orderBy: { id: "asc" } }, supplier: { select: { id: true, name: true } } } as const;
type Row = Prisma.PurchaseGetPayload<{ include: typeof withItems }>;

export class PurchaseService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      stock: StockService;
      finance: FinanceService;
      describe?: (actor: string) => Promise<string | null>;
      /** Після приймання — повідомлення в групу ПОСТАВКИ (якщо вона ACTIVE). Помилка не ламає приймання. */
      announceArrival?: (p: { no: string; supplier: string | null; lines: Array<{ productId: bigint; sku: string; qty: number }>; by: string | null }) => Promise<void>;
      now?: () => Date;
    },
  ) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }

  // ── Постачальники ─────────────────────────────────────────

  async suppliers() {
    const [rows, paid] = await Promise.all([
      this.d.prisma.supplier.findMany({
        where: { archivedAt: null },
        orderBy: { name: "asc" },
        include: { purchases: { select: { id: true, status: true, total: true } } },
      }),
      this.paidMap(),
    ]);
    return rows.map((s) => {
      const live = s.purchases.filter((p) => p.status !== "CANCELLED");
      return {
        id: String(s.id),
        name: s.name,
        contact: s.contact,
        phone: s.phone,
        note: s.note,
        purchases: live.length,
        total: live.reduce((a, p) => a + p.total, 0),
        debt: live.reduce((a, p) => a + debtOf(p.status, p.total, paid.get(String(p.id)) ?? 0), 0),
      };
    });
  }

  async addSupplier(input: SupplierInput) {
    const name = input.name.trim();
    if (name.length < 2) throw new PurchaseError("Назва постачальника — щонайменше 2 символи");
    // Порівнюємо в коді: регістр кирилиці в базі залежить від її локалі.
    const key = (v: string) => v.toLocaleLowerCase("uk").replace(/\s+/g, " ").trim();
    const all = await this.d.prisma.supplier.findMany({ where: { archivedAt: null }, select: { name: true } });
    if (all.some((x) => key(x.name) === key(name))) throw new PurchaseError("Такий постачальник уже є", 409);
    const s = await this.d.prisma.supplier.create({
      data: { name, contact: (input.contact ?? "").trim(), phone: (input.phone ?? "").trim(), note: (input.note ?? "").trim() },
    });
    return { id: String(s.id), name: s.name };
  }

  async updateSupplier(id: bigint, patch: Partial<SupplierInput>) {
    if (patch.name !== undefined && patch.name.trim().length < 2) throw new PurchaseError("Назва постачальника — щонайменше 2 символи");
    const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const r = await this.d.prisma.supplier.updateMany({ where: { id, archivedAt: null }, data });
    if (!r.count) throw new PurchaseError("Постачальника не знайдено", 404);
    return true;
  }

  /** Архів, не видалення: історія закупок лишається. Не можна, поки є борг. */
  async archiveSupplier(id: bigint) {
    const list = await this.suppliers();
    const s = list.find((x) => x.id === String(id));
    if (!s) throw new PurchaseError("Постачальника не знайдено", 404);
    if (s.debt > 0) throw new PurchaseError(`Є борг ${s.debt} грн — спочатку розрахуйтесь`);
    await this.d.prisma.supplier.update({ where: { id }, data: { archivedAt: this.now() } });
    return true;
  }

  // ── Закупки ───────────────────────────────────────────────

  private async paidMap(ids?: bigint[]): Promise<Map<string, number>> {
    const rows = await this.d.prisma.expense.groupBy({
      by: ["purchaseId"],
      where: { deletedAt: null, purchaseId: ids ? { in: ids } : { not: null } },
      _sum: { amount: true },
    });
    return new Map(rows.map((r) => [String(r.purchaseId), r._sum.amount ?? 0]));
  }

  private view(p: Row, paid: number) {
    return {
      id: String(p.id),
      no: purchaseNo(p.id),
      status: p.status as PurchaseStatus,
      supplier: { id: String(p.supplier.id), name: p.supplier.name },
      total: p.total,
      paid,
      debt: debtOf(p.status, p.total, paid),
      note: p.note,
      orderedAt: p.orderedAt,
      receivedAt: p.receivedAt,
      createdAt: p.createdAt,
      items: p.items.map((i) => ({ id: String(i.id), productId: String(i.productId), sku: i.sku, name: i.name, qty: i.qty, unitCost: i.unitCost, sum: i.qty * i.unitCost })),
    };
  }

  async list(status?: string) {
    const rows = await this.d.prisma.purchase.findMany({
      where: status ? { status } : {},
      orderBy: { id: "desc" },
      take: 300,
      include: withItems,
    });
    const paid = await this.paidMap(rows.map((r) => r.id));
    return rows.map((r) => this.view(r, paid.get(String(r.id)) ?? 0));
  }

  async get(id: bigint) {
    const p = await this.d.prisma.purchase.findUnique({ where: { id }, include: withItems });
    if (!p) throw new PurchaseError("Закупку не знайдено", 404);
    const paid = (await this.paidMap([id])).get(String(id)) ?? 0;
    const payments = await this.d.prisma.expense.findMany({ where: { purchaseId: id, deletedAt: null }, orderBy: [{ day: "asc" }, { id: "asc" }] });
    return { ...this.view(p, paid), payments: payments.map((e) => ({ id: String(e.id), day: e.day, amount: e.amount, note: e.note })) };
  }

  private async lines(items: LineInput[]) {
    const err = lineError(items);
    if (err) throw new PurchaseError(err);
    const ids = items.map((l) => BigInt(l.productId));
    const products = await this.d.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, sku: true, name: true } });
    const byId = new Map(products.map((p) => [String(p.id), p]));
    return items.map((l) => {
      const p = byId.get(l.productId);
      if (!p) throw new PurchaseError("Товар не знайдено", 404);
      return { productId: p.id, sku: p.sku, name: p.name, qty: l.qty, unitCost: l.unitCost };
    });
  }

  private async supplierOk(id: string) {
    if (!/^\d{1,18}$/.test(id)) throw new PurchaseError("Невірний постачальник");
    const s = await this.d.prisma.supplier.findFirst({ where: { id: BigInt(id), archivedAt: null }, select: { id: true } });
    if (!s) throw new PurchaseError("Постачальника не знайдено", 404);
    return s.id;
  }

  async create(input: PurchaseInput, actor: string) {
    const supplierId = await this.supplierOk(input.supplierId);
    const items = await this.lines(input.items);
    const p = await this.d.prisma.purchase.create({
      data: { supplierId, total: purchaseTotal(items), note: (input.note ?? "").trim(), actor, items: { create: items } },
    });
    log.info({ id: String(p.id), lines: items.length }, "purchase.created");
    return this.get(p.id);
  }

  /** Змінити рядки / постачальника / примітку — лише до приймання. */
  async update(id: bigint, patch: Partial<PurchaseInput>) {
    const supplierId = patch.supplierId !== undefined ? await this.supplierOk(patch.supplierId) : undefined;
    const items = patch.items !== undefined ? await this.lines(patch.items) : undefined;
    await this.d.prisma.$transaction(async (tx) => {
      const cur = await this.lock(tx, id);
      if (!EDITABLE.includes(cur.status as PurchaseStatus)) throw new PurchaseError("Прийняту чи скасовану закупку змінювати не можна", 409);
      if (items) {
        const paid = (await tx.expense.aggregate({ where: { purchaseId: id, deletedAt: null }, _sum: { amount: true } }))._sum.amount ?? 0;
        if (purchaseTotal(items) < paid) throw new PurchaseError(`Уже сплачено ${paid} грн — сума закупки не може бути меншою`);
        await tx.purchaseItem.deleteMany({ where: { purchaseId: id } });
        await tx.purchaseItem.createMany({ data: items.map((i) => ({ ...i, purchaseId: id })) });
      }
      await tx.purchase.update({
        where: { id },
        data: {
          ...(supplierId ? { supplierId } : {}),
          ...(items ? { total: purchaseTotal(items) } : {}),
          ...(patch.note !== undefined ? { note: patch.note.trim() } : {}),
        },
      });
    });
    return this.get(id);
  }

  private async lock(tx: Prisma.TransactionClient, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ status: string; total: number }>>`SELECT status, total FROM "Purchase" WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) throw new PurchaseError("Закупку не знайдено", 404);
    return rows[0]!;
  }

  async markOrdered(id: bigint) {
    const r = await this.d.prisma.purchase.updateMany({ where: { id, status: "DRAFT" }, data: { status: "ORDERED", orderedAt: this.now() } });
    if (!r.count) {
      await this.get(id); // 404, якщо немає
      throw new PurchaseError("Позначити «Замовлено» можна лише чернетку", 409);
    }
    return this.get(id);
  }

  /** Прийняти на склад — рівно один раз. updateCost: записати ціну закупівлі як нову собівартість. */
  async receive(id: bigint, actor: string, opts: { updateCost?: boolean } = {}) {
    const actorName = (await this.d.describe?.(actor).catch(() => null)) ?? null;
    const no = purchaseNo(id);
    const items = await this.d.prisma.$transaction(async (tx) => {
      const claimed = await tx.purchase.updateMany({ where: { id, status: { in: ["DRAFT", "ORDERED"] } }, data: { status: "RECEIVED", receivedAt: this.now() } });
      if (!claimed.count) {
        const cur = await tx.purchase.findUnique({ where: { id }, select: { status: true } });
        if (!cur) throw new PurchaseError("Закупку не знайдено", 404);
        throw new PurchaseError(cur.status === "RECEIVED" ? "Цю закупку вже прийнято на склад" : "Скасовану закупку прийняти не можна", 409);
      }
      const lines = await tx.purchaseItem.findMany({ where: { purchaseId: id } });
      for (const l of lines) await this.d.stock.receiveInTx(tx, l.productId, l.qty, `Закупка ${no}`, actor, actorName);
      return lines;
    });
    await this.d.stock.refresh(items.map((l) => l.productId));
    const costs: string[] = [];
    if (opts.updateCost !== false) {
      for (const l of items) {
        try {
          const r = await this.d.finance.setCost(l.sku, l.unitCost, `Закупка ${no}`, actor);
          if (r.changed) costs.push(l.sku);
        } catch (e) {
          log.warn({ err: String(e), sku: l.sku }, "purchase.cost_update_failed");
        }
      }
    }
    log.info({ id: String(id), lines: items.length, costs: costs.length }, "purchase.received");
    const full = await this.get(id);
    if (this.d.announceArrival) {
      const supplier = full.supplier?.name ?? null;
      await this.d.announceArrival({ no, supplier, lines: items.map((l) => ({ productId: l.productId, sku: l.sku, qty: l.qty })), by: actorName })
        .catch((e) => log.warn({ err: String(e), id: String(id) }, "purchase.announce_failed"));
    }
    return { ...full, costsUpdated: costs };
  }

  async cancel(id: bigint) {
    await this.d.prisma.$transaction(async (tx) => {
      const cur = await this.lock(tx, id);
      const paid = (await tx.expense.aggregate({ where: { purchaseId: id, deletedAt: null }, _sum: { amount: true } }))._sum.amount ?? 0;
      if (!canReceive(cur.status)) throw new PurchaseError("Прийняту чи вже скасовану закупку скасувати не можна", 409);
      if (!canCancel(cur.status, paid)) throw new PurchaseError(`Є оплата ${paid} грн — спочатку видаліть її у «Фінансах» або прийміть товар`, 409);
      await tx.purchase.update({ where: { id }, data: { status: "CANCELLED" } });
    });
    return this.get(id);
  }

  /** Оплата постачальнику: витрата PURCHASE (у «Фінансах»), не більше залишку боргу. */
  async pay(id: bigint, input: { amount: number; day?: string; note?: string }, actor: string) {
    const day = input.day ?? kyivDate(this.now());
    this.d.finance.checkDay(day);
    if (!Number.isInteger(input.amount) || input.amount < 1) throw new PurchaseError("Сума — ціле число гривень від 1");
    await this.d.prisma.$transaction(async (tx) => {
      const cur = await this.lock(tx, id);
      const paid = (await tx.expense.aggregate({ where: { purchaseId: id, deletedAt: null }, _sum: { amount: true } }))._sum.amount ?? 0;
      const left = payable(cur.status, cur.total, paid);
      if (cur.status === "CANCELLED") throw new PurchaseError("Закупку скасовано", 409);
      if (input.amount > left) throw new PurchaseError(left ? `Залишок до сплати — ${left} грн` : "Закупку вже сплачено повністю", 409);
      await tx.expense.create({
        data: { day, category: "PURCHASE", amount: input.amount, note: (`${purchaseNo(id)} ` + (input.note ?? "")).trim().slice(0, 300), actor, purchaseId: id },
      });
    });
    return this.get(id);
  }

  /** Що дозамовити: рекомендації складу + остання відома собівартість (для швидкого заповнення закупки). */
  async suggestions() {
    const ov = await this.d.stock.overview();
    const want = ov.items.filter((x) => x.isActive && x.suggest > 0);
    const costs = await this.d.prisma.productCostChange.findMany({
      where: { sku: { in: want.map((x) => x.sku) } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["sku"],
    });
    const cost = new Map(costs.map((c) => [c.sku, c.cost]));
    return want
      .map((x) => ({ productId: String(x.id), sku: x.sku, name: x.name, available: x.available, sold30: x.sold30, daysLeft: x.daysLeft, suggest: x.suggest, urgent: x.urgent, lastCost: cost.get(x.sku) ?? null }))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.suggest - a.suggest);
  }
}
