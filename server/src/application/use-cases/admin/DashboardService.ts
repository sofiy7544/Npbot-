/**
 * CRM → «Огляд»: усе важливе на одному екрані.
 *   - що потребує дії зараз (нові замовлення, без ТТН, у відділенні, непрочитані діалоги);
 *   - продажі за сьогодні / 7 / 30 днів, середній чек, відсоток викупу;
 *   - графік за 14 днів, джерела замовлень, топ товарів.
 * Дні рахуються за київським часом.
 */
import type { PrismaClient } from "@prisma/client";
import { channelWhere, NO_CHANNEL_FILTER, type DialogChannelsSource } from "../../../domain/dialog-channels.js";
import { avgCheck, bucketKeys, deltaPct, fillSeries, periodWindows, type DashPeriod } from "./dashboard-rules.js";
import { available, isLow } from "../warehouse/stock-rules.js";

const TZ = "Europe/Kyiv";
/**
 * Не продаж: скасовані, відмова у відділенні, повернення. «Виручка» на головній, графік 14 днів, джерела й топ товарів
 * рахують замовлення БЕЗ них — інакше повернення виглядало б як виручка. Неоплачені нові замовлення входять
 * (це сума замовлень, не гроші на рахунку; оплату показує окремо «Оплата» в замовленні).
 */
const NOT_SALE = ["CANCELLED", "REFUSED", "RETURNED"] as const;
const DAY = 86_400_000;

type Range = { orders: number; sum: number };

export class DashboardService {
  constructor(
    private readonly prisma: PrismaClient,
    /** 18.12.2026: «Потрібна дія» і «Нові повідомлення» — лише увімкнені канали «Діалогів». */
    private readonly dialogChannels: DialogChannelsSource = NO_CHANNEL_FILTER,
  ) {}

  /** Початок сьогоднішньої доби за Києвом, у UTC. */
  private async kyivDayStart(): Promise<Date> {
    const r = await this.prisma.$queryRaw<{ start: Date }[]>`
      SELECT (date_trunc('day', now() AT TIME ZONE ${TZ}) AT TIME ZONE ${TZ}) AS start`;
    return r[0]!.start;
  }

  private async range(since: Date): Promise<Range> {
    const r = await this.prisma.order.aggregate({
      where: { createdAt: { gte: since }, status: { notIn: [...NOT_SALE] } },
      _count: { _all: true },
      _sum: { total: true },
    });
    return { orders: r._count._all, sum: r._sum.total ?? 0 };
  }

  async overview() {
    const now = Date.now();
    const todayStart = await this.kyivDayStart();
    const d7 = new Date(now - 7 * DAY);
    const d30 = new Date(now - 30 * DAY);
    const d14 = new Date(todayStart.getTime() - 13 * DAY);
    const onlyOn = channelWhere(await this.dialogChannels().catch(() => ["TELEGRAM"]));
    const chan = onlyOn ? { channel: onlyOn } : {};

    const [
      today, week, month,
      newOrders, confirmedNoTtn, atBranch, unreadDialogs, openDialogs, callbacks, receipts,
      outcomes, bySource, daily, top, recentOrders, recentDialogs, products,
    ] = await Promise.all([
      this.range(todayStart),
      this.range(d7),
      this.range(d30),
      this.prisma.order.count({ where: { status: "NEW" } }),
      this.prisma.order.count({
        where: { status: "CONFIRMED", shipments: { none: { deletedAt: null, status: { not: "CANCELLED" } } } },
      }),
      this.prisma.shipment.count({ where: { deletedAt: null, status: "ARRIVED", orderId: { not: null } } }),
      this.prisma.conversation.count({ where: { unreadCount: { gt: 0 }, status: { not: "CLOSED" }, ...chan } }),
      this.prisma.conversation.count({ where: { status: "OPEN", ...chan } }),
      this.prisma.order.count({ where: { callback: true, status: "NEW" } }),
      // Етап 11: «🧾 Чек отримано — перевірити» (оплату підтверджує лише менеджер).
      this.prisma.order.count({ where: { receiptAt: { not: null } } }),
      this.prisma.order.groupBy({
        by: ["status"],
        where: { closedAt: { gte: d30 }, status: { in: ["DELIVERED", "REFUSED", "RETURNED"] } },
        _count: { _all: true },
        _sum: { total: true },
      }),
      this.prisma.order.groupBy({
        by: ["source"],
        where: { createdAt: { gte: d30 }, status: { notIn: [...NOT_SALE] } },
        _count: { _all: true },
        _sum: { total: true },
      }),
      this.prisma.$queryRaw<{ day: string; orders: number; sum: number }[]>`
        SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day,
               count(*)::int AS orders,
               coalesce(sum(total), 0)::int AS sum
        FROM "Order"
        WHERE "createdAt" >= ${d14} AND status NOT IN ('CANCELLED', 'REFUSED', 'RETURNED')
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ sku: string; name: string; qty: number; sum: number }[]>`
        SELECT i.sku, max(i.name) AS name, sum(i.qty)::int AS qty, sum(i.qty * i."unitPrice")::int AS sum
        FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
        WHERE o."createdAt" >= ${d30} AND o.status NOT IN ('CANCELLED', 'REFUSED', 'RETURNED')
        GROUP BY i.sku ORDER BY qty DESC, sum DESC LIMIT 8`,
      this.prisma.order.findMany({
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, number: true, status: true, total: true, firstName: true, lastName: true, source: true, createdAt: true },
      }),
      this.prisma.conversation.findMany({
        where: { unreadCount: { gt: 0 }, status: { not: "CLOSED" }, ...chan },
        orderBy: { lastMessageAt: "desc" },
        take: 6,
        select: { id: true, channel: true, title: true, unreadCount: true, aiEnabled: true, lastMessageAt: true, externalThreadId: true },
      }),
      this.prisma.product.groupBy({ by: ["isActive", "inStock"], _count: { _all: true } }),
    ]);

    // Ряд по днях без дірок (дні без замовлень = 0).
    const byDay = new Map(daily.map((r) => [r.day, r]));
    const series: { day: string; orders: number; sum: number }[] = [];
    for (let i = 0; i < 14; i++) {
      const day = new Date(d14.getTime() + i * DAY + 12 * 3_600_000).toLocaleDateString("sv-SE", { timeZone: TZ });
      const r = byDay.get(day);
      series.push({ day, orders: r?.orders ?? 0, sum: r?.sum ?? 0 });
    }

    const o = Object.fromEntries(outcomes.map((r) => [r.status, { n: r._count._all, sum: r._sum.total ?? 0 }]));
    const delivered = o.DELIVERED?.n ?? 0;
    const failed = (o.REFUSED?.n ?? 0) + (o.RETURNED?.n ?? 0);

    const productCounts = { active: 0, hidden: 0, outOfStock: 0 };
    for (const g of products) {
      if (!g.isActive) productCounts.hidden += g._count._all;
      else {
        productCounts.active += g._count._all;
        if (!g.inStock) productCounts.outOfStock += g._count._all;
      }
    }

    return {
      today,
      week,
      month,
      avgCheck30d: month.orders ? Math.round(month.sum / month.orders) : 0,
      attention: { newOrders, confirmedNoTtn, atBranch, unreadDialogs, openDialogs, callbacks, receipts },
      outcomes30d: {
        delivered,
        refused: o.REFUSED?.n ?? 0,
        returned: o.RETURNED?.n ?? 0,
        deliveredSum: o.DELIVERED?.sum ?? 0,
        buyoutRate: delivered + failed ? Math.round((delivered / (delivered + failed)) * 100) : null,
      },
      bySource30d: bySource
        .map((r) => ({ source: r.source, orders: r._count._all, sum: r._sum.total ?? 0 }))
        .sort((a, b) => b.orders - a.orders),
      series14d: series,
      topProducts30d: top,
      recentOrders,
      recentDialogs,
      products: productCounts,
    };
  }

  /**
   * Етап 7: замовлення й виручка за джерелами за `days` днів (для «Маркетингу», поруч із витратами
   * на рекламу). revenue — сума доставлених (викуплених), sum — усіх, крім скасованих.
   */
  async sources(days = 30) {
    const since = new Date(Date.now() - days * DAY);
    const [all, delivered, callbacks, campaigns] = await Promise.all([
      this.prisma.order.groupBy({ by: ["source"], where: { createdAt: { gte: since }, status: { not: "CANCELLED" } }, _count: { _all: true }, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ["source"], where: { createdAt: { gte: since }, status: "DELIVERED" }, _count: { _all: true }, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ["source"], where: { createdAt: { gte: since }, callback: true }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ source: string; campaign: string; orders: number; sum: number }[]>`
        SELECT source::text AS source, utm->>'campaign' AS campaign, count(*)::int AS orders, coalesce(sum(total), 0)::int AS sum
        FROM "Order"
        WHERE "createdAt" >= ${since} AND status <> 'CANCELLED' AND utm ? 'campaign'
        GROUP BY 1, 2 ORDER BY orders DESC LIMIT 20`,
    ]);
    const dMap = new Map(delivered.map((r) => [r.source, r]));
    const cMap = new Map(callbacks.map((r) => [r.source, r._count._all]));
    const rows = all
      .map((r) => ({
        source: r.source,
        orders: r._count._all,
        sum: r._sum.total ?? 0,
        delivered: dMap.get(r.source)?._count._all ?? 0,
        revenue: dMap.get(r.source)?._sum.total ?? 0,
        callbacks: cMap.get(r.source) ?? 0,
      }))
      .sort((a, b) => b.orders - a.orders);
    return { days, rows, campaigns };
  }

  /**
   * Редизайн, крок 3: показники за період із порівнянням (головна панель).
   * Виручка = сума замовлень без скасованих / відмов / повернень (як і в overview); нові клієнти — перший контакт
   * у вікні; повернення — відмови й повернення, закриті у вікні. Прибуток не рахуємо: у товарів немає собівартості.
   */
  async period(days: DashPeriod) {
    const now = new Date();
    const todayStart = await this.kyivDayStart();
    const w = periodWindows(days, now, todayStart);
    const win = async (from: Date, to: Date) => {
      const [sale, customers, returns] = await Promise.all([
        this.prisma.order.aggregate({
          where: { createdAt: { gte: from, lt: to }, status: { notIn: [...NOT_SALE] } },
          _count: { _all: true }, _sum: { total: true },
        }),
        this.prisma.customer.count({ where: { firstSeenAt: { gte: from, lt: to } } }),
        this.prisma.order.aggregate({
          where: { closedAt: { gte: from, lt: to }, status: { in: ["REFUSED", "RETURNED"] } },
          _count: { _all: true }, _sum: { total: true },
        }),
      ]);
      const orders = sale._count._all;
      const revenue = sale._sum.total ?? 0;
      return { orders, revenue, avgCheck: avgCheck(revenue, orders), newCustomers: customers, returns: returns._count._all, returnsSum: returns._sum.total ?? 0 };
    };
    const bucket = days === 1 ? "HH24" : "YYYY-MM-DD";
    const [cur, prev, rows, products] = await Promise.all([
      win(w.cur.from, w.cur.to),
      win(w.prev.from, w.prev.to),
      // createdAt — timestamp без поясу (UTC). Явне приведення: результат не залежить від TimeZone сесії Postgres.
      this.prisma.$queryRawUnsafe<{ k: string; orders: number; revenue: number }[]>(
        `SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE $1, '${bucket}') AS k,
                count(*)::int AS orders, coalesce(sum(total), 0)::int AS revenue
         FROM "Order"
         WHERE "createdAt" >= ($2::timestamptz AT TIME ZONE 'UTC') AND status NOT IN ('CANCELLED', 'REFUSED', 'RETURNED')
         GROUP BY 1 ORDER BY 1`,
        TZ, days === 1 ? todayStart : new Date(todayStart.getTime() - (days - 1) * DAY),
      ),
      this.prisma.product.findMany({
        where: { isActive: true, stockQty: { not: null } },
        select: { id: true, sku: true, name: true, stockQty: true, reservedQty: true, lowStockThreshold: true },
      }),
    ]);
    const series = fillSeries(bucketKeys(days, now, todayStart), rows, { orders: 0, revenue: 0 });
    const lowStock = products
      .map((p) => ({ id: p.id, sku: p.sku, name: p.name, stock: p.stockQty, reserved: p.reservedQty, free: available(p.stockQty, p.reservedQty) ?? 0, threshold: p.lowStockThreshold }))
      .filter((p) => p.free <= 0 || isLow(p.stock, p.reserved, p.threshold))
      .sort((a, b) => a.free - b.free)
      .slice(0, 8);
    const keys = ["orders", "revenue", "avgCheck", "newCustomers", "returns"] as const;
    const delta = Object.fromEntries(keys.map((k) => [k, deltaPct(cur[k], prev[k])])) as Record<(typeof keys)[number], number | null>;
    return {
      days,
      from: w.cur.from,
      to: w.cur.to,
      cur,
      prev,
      delta,
      series,
      lowStock,
      profit: { available: false as const, reason: "no_cost_price" as const },
    };
  }
}
