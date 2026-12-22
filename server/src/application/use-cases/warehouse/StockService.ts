/**
 * Етап 9: склад — резерв під замовлення, відвантаження, повернення, ручні корекції, «мало на складі».
 *
 *  - нове замовлення резервує товар (reservedQty), скасування знімає резерв, відправка (ТТН / «Відправлене»)
 *    списує залишок, «Повернення» повертає на склад — правила в stock-rules.ts;
 *  - кожна зміна — рядок StockMovement (хто, коли, чому); ручна корекція — лише з причиною;
 *  - вільно ≤ поріг товару → одне повідомлення адмінам в ОСОБИСТІ (не в групи); повторно — коли залишок
 *    піднявся вище порогу й знову впав;
 *  - переходи ідемпотентні: стан замовлення (Order.stockState) змінюється умовним updateMany в одній
 *    транзакції з рухом товару, тож повторний виклик (дві вкладки CRM, повтор синхронізації НП) нічого не задвоїть.
 */
import type { OrderStatus, Prisma, PrismaClient, Product } from "@prisma/client";
import { makeLogger } from "../../../shared/logger.js";
import { available, deltaFor, initialStockState, isLow, reorderSuggestion, stockTransition, type StockAction } from "./stock-rules.js";
import { esc } from "../../../shared/html.js";

const log = makeLogger("stock");

export type StockAlerts = { send(text: string): Promise<number> };

export class StockError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type Tx = Prisma.TransactionClient;

export class StockService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      /** Адміни в особистих (TelegramAdminNotifier). null — сповіщення вимкнені. */
      alerts?: () => StockAlerts | null;
      /** Після зміни залишків — перезавантажити каталог ШІ / сайту. */
      onChanged?: () => Promise<void>;
      /** Службовий id («crm:olena») → ім'я для журналу. */
      describe?: (actor: string) => Promise<string | null>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private async nameOf(actor: string): Promise<string | null> {
    return (await this.d.describe?.(actor).catch(() => null)) ?? null;
  }

  // ── Замовлення ─────────────────────────────────────────────

  /** Нове замовлення: резерв (якщо відкрите). Ніколи не кидає — склад не повинен ламати прийом замовлень. */
  async orderCreated(orderId: bigint, actor: string, opts: { defer?: boolean } = {}): Promise<void> {
    try {
      const o = await this.d.prisma.order.findUnique({ where: { id: orderId }, select: { status: true, stockState: true } });
      if (!o || o.stockState) return;
      if (opts.defer && initialStockState(o.status)) {
        // Аудит 18.12.2026: велике публічне замовлення — без резерву. RELEASED: підтвердження → reserve,
        // відправка → ship_free (залишок списується), скасування → нічого (див. TABLE у stock-rules.ts).
        const claimed = await this.d.prisma.order.updateMany({ where: { id: orderId, stockState: null }, data: { stockState: "RELEASED" } });
        if (claimed.count) {
          await this.d.prisma.orderEvent.create({ data: { orderId, type: "warning", actor: "system", payload: { kind: "stock_deferred" } } });
          log.info({ orderId: String(orderId) }, "stock.reserve_deferred");
        }
        return;
      }
      const next = initialStockState(o.status);
      if (next) await this.apply(orderId, null, "reserve", next, actor);
    } catch (e) {
      log.error({ err: String(e), orderId: String(orderId) }, "stock.reserve_failed");
    }
  }

  /** Статус замовлення змінився (CRM, ТТН, синхронізація НП). Ніколи не кидає. */
  async orderStatus(orderId: bigint, status: OrderStatus, actor: string): Promise<void> {
    try {
      const o = await this.d.prisma.order.findUnique({ where: { id: orderId }, select: { stockState: true } });
      if (!o) return;
      const t = stockTransition(o.stockState, status);
      if (t) await this.apply(orderId, o.stockState, t.action, t.next, actor);
    } catch (e) {
      log.error({ err: String(e), orderId: String(orderId), status }, "stock.transition_failed");
    }
  }

  private async apply(orderId: bigint, from: string | null, action: StockAction, next: string, actor: string): Promise<void> {
    const actorName = await this.nameOf(actor);
    const touched = await this.d.prisma.$transaction(async (tx) => {
      // Захоплюємо перехід: якщо хтось уже змінив стан — нічого не робимо (ідемпотентність).
      const claimed = await tx.order.updateMany({ where: { id: orderId, stockState: from }, data: { stockState: next } });
      if (!claimed.count) return [] as bigint[];
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { number: true, items: { select: { sku: true, qty: true } } } });
      if (!order) return [];
      const ordered = new Map<string, number>();
      for (const it of order.items) ordered.set(it.sku, (ordered.get(it.sku) ?? 0) + it.qty);
      const products = await tx.product.findMany({ where: { sku: { in: [...ordered.keys()] } } });
      const ids: bigint[] = [];
      for (const p of products) {
        const net = await tx.stockMovement.groupBy({ by: ["kind"], where: { orderId, productId: p.id }, _sum: { qty: true, reserved: true } });
        const netReserved = net.reduce((s, r) => s + (r._sum.reserved ?? 0), 0);
        const netOut = -net.filter((r) => ["ship", "ship_free", "return", "unship"].includes(r.kind)).reduce((s, r) => s + (r._sum.qty ?? 0), 0);
        const d = deltaFor(action, ordered.get(p.sku) ?? 0, netReserved, netOut);
        const stock = p.stockQty == null ? 0 : d.stock; // облік не ведеться — фізичний залишок не чіпаємо
        if (!stock && !d.reserved) continue;
        const after = await tx.product.update({
          where: { id: p.id },
          data: { reservedQty: { increment: d.reserved }, ...(stock ? { stockQty: { increment: stock } } : {}) },
        });
        await tx.stockMovement.create({
          data: {
            productId: p.id,
            sku: p.sku,
            kind: action,
            qty: stock,
            reserved: d.reserved,
            stockAfter: after.stockQty,
            reservedAfter: after.reservedQty,
            orderId,
            reason: `Замовлення ${order.number}`,
            actor,
            actorName,
          },
        });
        ids.push(p.id);
        // Резерв більший за фізичний залишок — продано більше, ніж є (сайт/бот у гонці або менеджер погодив).
        // Замовлення не відхиляємо (клієнта не втрачаємо), але це видно в картці замовлення й у журналі.
        if (action === "reserve" && after.stockQty != null && after.reservedQty > after.stockQty) {
          const shortBy = after.reservedQty - after.stockQty;
          await tx.orderEvent.create({
            data: { orderId, type: "warning", actor: "system", payload: { kind: "insufficient_stock", sku: p.sku, stock: after.stockQty, reserved: after.reservedQty, shortBy } },
          });
          log.warn({ orderId: String(orderId), sku: p.sku, stock: after.stockQty, reserved: after.reservedQty }, "stock.oversold");
        }
      }
      return ids;
    });
    if (touched.length) await this.afterChange(touched);
  }

  // ── Ручні зміни ────────────────────────────────────────────

  /**
   * Встановити фізичний залишок (корекція): причина обов'язкова, у журналі — хто й навіщо.
   * qty = null — вимкнути облік для товару (як раніше: «не веду»).
   */
  async setQty(productId: bigint, qty: number | null, reason: string, actor: string, opts: { kind?: "adjust" | "inventory"; inventoryId?: bigint; actorName?: string | null } = {}): Promise<Product> {
    const why = reason.trim();
    if (why.length < 3) throw new StockError("Вкажіть причину корекції (щонайменше 3 символи)");
    if (qty != null && (!Number.isInteger(qty) || qty < 0 || qty > 1_000_000)) throw new StockError("Залишок — ціле число від 0");
    const actorName = opts.actorName ?? (await this.nameOf(actor));
    const p = await this.d.prisma.$transaction(async (tx) => {
      const cur = await tx.product.findUnique({ where: { id: productId } });
      if (!cur) throw new StockError("Товар не знайдено", 404);
      if (cur.stockQty === qty) return cur;
      // Етап 13: поповнення (вільний залишок > 0) знову робить товар «в наявності» — інакше прапорець,
      // знятий колись при імпорті/розпродажі, ховав товар з сайту й Telegram-магазину попри залишок.
      // Аудит 22.12.2026: саме поповнення — вільного залишку НЕ було (≤ 0 або облік не вівся), а тепер є.
      // Списання 5 → 4 чи інвентаризація не повертають у продаж товар, який власник зняв вручну.
      const reserved = cur.reservedQty ?? 0;
      const hadFree = cur.stockQty != null && cur.stockQty - reserved > 0;
      const restocked = qty != null && qty - reserved > 0 && !cur.inStock && !hadFree;
      const updated = await tx.product.update({ where: { id: productId }, data: { stockQty: qty, ...(restocked ? { inStock: true } : {}) } });
      await this.log(tx, updated, {
        kind: opts.kind ?? "adjust",
        qty: (qty ?? 0) - (cur.stockQty ?? 0),
        reason: qty == null ? `${why} (облік вимкнено)` : why,
        actor,
        actorName,
        inventoryId: opts.inventoryId ?? null,
      });
      return updated;
    });
    await this.afterChange([p.id]);
    return p;
  }

  /** +N / −N до фізичного залишку (прихід, брак, знайшли…). */
  async adjust(productId: bigint, delta: number, reason: string, actor: string, opts: { kind?: "adjust" | "inventory"; inventoryId?: bigint; actorName?: string | null } = {}): Promise<Product> {
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000) throw new StockError("Зміна — ціле число, не 0");
    const cur = await this.d.prisma.product.findUnique({ where: { id: productId }, select: { stockQty: true } });
    if (!cur) throw new StockError("Товар не знайдено", 404);
    const next = (cur.stockQty ?? 0) + delta;
    if (next < 0) throw new StockError(`Залишок не може бути від'ємним (зараз ${cur.stockQty ?? 0})`);
    return this.setQty(productId, next, reason, actor, opts);
  }

  async setThreshold(productId: bigint, threshold: number | null): Promise<Product> {
    if (threshold != null && (!Number.isInteger(threshold) || threshold < 0 || threshold > 100_000)) throw new StockError("Поріг — ціле число від 0");
    const exists = await this.d.prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
    if (!exists) throw new StockError("Товар не знайдено", 404);
    const p = await this.d.prisma.product.update({ where: { id: productId }, data: { lowStockThreshold: threshold, lowStockAlertedAt: null } });
    await this.checkLow([p.id]);
    return (await this.d.prisma.product.findUnique({ where: { id: productId } }))!;
  }

  private async log(
    tx: Tx,
    p: Product,
    m: { kind: string; qty: number; reason: string; actor: string; actorName: string | null; inventoryId: bigint | null; orderId?: bigint | null; reserved?: number },
  ): Promise<void> {
    await tx.stockMovement.create({
      data: {
        productId: p.id,
        sku: p.sku,
        kind: m.kind,
        qty: m.qty,
        reserved: m.reserved ?? 0,
        stockAfter: p.stockQty,
        reservedAfter: p.reservedQty,
        orderId: m.orderId ?? null,
        inventoryId: m.inventoryId,
        reason: m.reason,
        actor: m.actor,
        actorName: m.actorName,
      },
    });
  }

  /**
   * Прихід від постачальника всередині чужої транзакції (закупка): атомарне +qty (без «прочитав → записав»,
   * тож одночасне відвантаження не загубиться), журнал kind=purchase. Облік вимкнений (NULL) — стає qty.
   */
  async receiveInTx(tx: Tx, productId: bigint, qty: number, reason: string, actor: string, actorName: string | null): Promise<Product> {
    if (!Number.isInteger(qty) || qty < 1) throw new StockError("Кількість — ціле число від 1");
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      UPDATE "Product" SET "stockQty" = COALESCE("stockQty", 0) + ${qty},
        "inStock" = CASE WHEN COALESCE("stockQty", 0) + ${qty} - "reservedQty" > 0 THEN true ELSE "inStock" END,
        "updatedAt" = now()
      WHERE id = ${productId} RETURNING id`;
    if (!rows.length) throw new StockError("Товар не знайдено", 404);
    const p = await tx.product.findUniqueOrThrow({ where: { id: productId } });
    await this.log(tx, p, { kind: "purchase", qty, reason, actor, actorName, inventoryId: null });
    return p;
  }

  /** Після зміни залишків поза StockService (закупка): «мало на складі» + оновлення каталогу. */
  async refresh(productIds: bigint[]): Promise<void> {
    await this.afterChange(productIds);
  }

  private async afterChange(productIds: bigint[]): Promise<void> {
    await this.checkLow(productIds).catch((e) => log.warn({ err: String(e) }, "stock.low_check_failed"));
    await this.d.onChanged?.().catch((e) => log.warn({ err: String(e) }, "stock.reload_failed"));
  }

  /**
   * «Мало на складі»: вільно ≤ поріг → одне повідомлення адмінам (особисті). Позначка lowStockAlertedAt
   * знімається, коли вільний залишок знову вищий за поріг. Повертає товари, про які щойно повідомили.
   */
  async checkLow(productIds: bigint[]): Promise<Product[]> {
    if (!productIds.length) return [];
    const rows = await this.d.prisma.product.findMany({ where: { id: { in: productIds } } });
    const fresh: Product[] = [];
    for (const p of rows) {
      const low = isLow(p.stockQty, p.reservedQty, p.lowStockThreshold);
      if (low && !p.lowStockAlertedAt) {
        const r = await this.d.prisma.product.updateMany({ where: { id: p.id, lowStockAlertedAt: null }, data: { lowStockAlertedAt: this.now() } });
        if (r.count) fresh.push(p);
      } else if (!low && p.lowStockAlertedAt) {
        await this.d.prisma.product.update({ where: { id: p.id }, data: { lowStockAlertedAt: null } });
      }
    }
    const alerts = this.d.alerts?.() ?? null;
    if (fresh.length && alerts) {
      const sold = await this.sold30(fresh.map((p) => p.sku));
      const lines = fresh.map((p) => {
        const a = available(p.stockQty, p.reservedQty)!;
        const r = reorderSuggestion(a, sold.get(p.sku) ?? 0);
        return `• <b>${esc(p.name)}</b> (<code>${esc(p.sku)}</code>) — вільно ${a} шт, поріг ${p.lowStockThreshold}` +
          (p.reservedQty ? `, у резерві ${p.reservedQty}` : "") +
          (r.suggest ? `. Дозамовити ~${r.suggest} шт` : "");
      });
      await alerts.send(`⚠️ <b>Мало на складі</b>\n${lines.join("\n")}`).catch((e) => log.warn({ err: String(e) }, "stock.alert_failed"));
    }
    return fresh;
  }

  // ── Огляд для CRM ──────────────────────────────────────────

  /** Продано штук за 30 днів (усі замовлення, крім скасованих) — для швидкості продажів. */
  async sold30(skus?: string[]): Promise<Map<string, number>> {
    const since = new Date(this.now().getTime() - 30 * 86_400_000);
    const rows = await this.d.prisma.orderItem.groupBy({
      by: ["sku"],
      where: { order: { createdAt: { gte: since }, status: { not: "CANCELLED" } }, ...(skus ? { sku: { in: skus } } : {}) },
      _sum: { qty: true },
    });
    return new Map(rows.map((r) => [r.sku, r._sum.qty ?? 0]));
  }

  async overview() {
    const [products, sold] = await Promise.all([
      this.d.prisma.product.findMany({ orderBy: [{ isActive: "desc" }, { category: "asc" }, { name: "asc" }] }),
      this.sold30(),
    ]);
    const items = products.map((p) => {
      const a = available(p.stockQty, p.reservedQty);
      const s = sold.get(p.sku) ?? 0;
      const r = reorderSuggestion(a, s);
      return {
        id: p.id,
        sku: p.sku,
        name: p.name,
        model: p.model,
        color: p.color,
        price: p.price,
        imageUrl: p.imageUrl,
        isActive: p.isActive,
        inStock: p.inStock,
        stockQty: p.stockQty,
        reservedQty: p.reservedQty,
        available: a,
        lowStockThreshold: p.lowStockThreshold,
        low: isLow(p.stockQty, p.reservedQty, p.lowStockThreshold),
        sold30: s,
        perDay: r.perDay,
        daysLeft: r.daysLeft,
        suggest: r.suggest,
        urgent: r.urgent,
      };
    });
    const tracked = items.filter((x) => x.stockQty != null);
    return {
      items,
      totals: {
        tracked: tracked.length,
        units: tracked.reduce((s, x) => s + (x.stockQty ?? 0), 0),
        reserved: items.reduce((s, x) => s + x.reservedQty, 0),
        value: tracked.reduce((s, x) => s + (x.stockQty ?? 0) * x.price, 0),
        low: items.filter((x) => x.low).length,
        toReorder: items.filter((x) => x.suggest > 0).length,
      },
    };
  }

  movements(opts: { productId?: bigint; limit?: number } = {}) {
    return this.d.prisma.stockMovement.findMany({
      where: opts.productId ? { productId: opts.productId } : {},
      orderBy: { id: "desc" },
      take: Math.min(Math.max(opts.limit ?? 100, 1), 500),
    });
  }
}
