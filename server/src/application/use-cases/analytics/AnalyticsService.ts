/**
 * Етап 9: CRM → «Аналітика» (лише власник). Тільки наші дані, жодного збору з чужих сайтів:
 *  - продажі за моделлю / кольором / днями; топ товарів; товари, що застоялись; повернення;
 *  - воронка сайту (SiteService, Redis): перегляд → товар → кошик → оформлення → замовлення;
 *  - замовлення й виручка за джерелом / utm поруч із витратами на рекламу (AdSpendDaily), ROAS, викуп наложки;
 *  - теплова карта «день тижня × година» (Київ);
 *  - дошка цін конкурентів, які власник вносить вручну (назва, посилання, ціна, дата).
 */
import type { PrismaClient } from "@prisma/client";
import { addDays, kyivDate } from "../../../shared/kyiv-time.js";
import {
  bySource,
  codBuyout,
  funnelSteps,
  heatmap,
  isMetaOrder,
  priceGap,
  returnsSummary,
  roas,
  salesBy,
  salesByDay,
  slowMovers,
  SOLD,
  utmCampaign,
  utmSource,
  validOfferUrl,
  type OrderLite,
  type ProductLite,
} from "./analytics-rules.js";

const DAY = 86_400_000;

export class AnalyticsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type FunnelRange = { from: string; to: string; total: { views: number; visitors: number; products: number; carts: number; checkouts: number; orders: number }; days: Array<{ day: string; views: number; visitors: number; orders: number }> };

export type OfferInput = { competitor: string; url: string; price: number; seenAt?: string | Date | null; productSku?: string | null; title?: string | null; note?: string | null };

export class AnalyticsService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      /** Воронка сайту за N днів (SiteService.funnelRange). */
      funnel?: (days: number) => Promise<FunnelRange>;
      /** Етап 11: чи підключено рекламний акаунт Meta (інакше CRM пише «Реклама не підключена»). */
      adsConnected?: () => boolean;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  async overview(daysIn = 30) {
    const days = Math.min(Math.max(Math.round(daysIn) || 30, 1), 365);
    const now = this.now();
    const since = new Date(now.getTime() - days * DAY);
    const fromDay = addDays(kyivDate(now), -(days - 1));
    const [ordersRaw, productsRaw, spendRows, funnel] = await Promise.all([
      this.d.prisma.order.findMany({
        where: { createdAt: { gte: since } },
        select: { id: true, createdAt: true, status: true, source: true, paymentType: true, total: true, utm: true, items: { select: { sku: true, name: true, color: true, qty: true, unitPrice: true } } },
      }),
      this.d.prisma.product.findMany({ select: { sku: true, name: true, model: true, color: true, price: true, stockQty: true, reservedQty: true, isActive: true } }),
      // Етап 11: демо-рядки (accountId "demo") ніколи не рахуються у витрати / ROAS.
      this.d.prisma.adSpendDaily.findMany({ where: { day: { gte: fromDay }, accountId: { not: "demo" } } }),
      this.d.funnel ? this.d.funnel(Math.min(days, 40)).catch(() => null) : Promise.resolve(null),
    ]);
    const orders: OrderLite[] = ordersRaw.map((o) => ({ ...o, utm: (o.utm ?? null) as Record<string, unknown> | null }));
    const products: ProductLite[] = productsRaw;
    const pMap = new Map(products.map((p) => [p.sku, p]));
    const sold = orders.filter((o) => SOLD(o.status));

    const spend = Math.round(spendRows.reduce((s, r) => s + Number(r.spend), 0));
    const sum = sold.reduce((s, o) => s + o.total, 0);
    const deliveredRevenue = orders.filter((o) => o.status === "DELIVERED").reduce((s, o) => s + o.total, 0);
    const metaOrders = sold.filter(isMetaOrder);
    const metaSum = metaOrders.reduce((s, o) => s + o.total, 0);

    const unitsBySku = new Map<string, number>();
    for (const o of sold) for (const i of o.items) unitsBySku.set(i.sku, (unitsBySku.get(i.sku) ?? 0) + i.qty);

    const bySku = salesBy(orders, pMap, "sku");
    return {
      days,
      from: fromDay,
      to: kyivDate(now),
      totals: {
        orders: sold.length,
        sum,
        avgCheck: sold.length ? Math.round(sum / sold.length) : 0,
        units: sold.reduce((s, o) => s + o.items.reduce((a, i) => a + i.qty, 0), 0),
        deliveredRevenue,
        cancelled: orders.length - sold.length,
      },
      sales: {
        byModel: salesBy(orders, pMap, "model"),
        byColor: salesBy(orders, pMap, "color"),
        byDay: salesByDay(orders, (d) => kyivDate(d)),
      },
      funnel: funnel ? { from: funnel.from, to: funnel.to, views: funnel.total.views, steps: funnelSteps(funnel.total), days: funnel.days.map((d) => ({ day: d.day, visitors: d.visitors, orders: d.orders })) } : null,
      marketing: {
        adsConnected: this.d.adsConnected ? this.d.adsConnected() : spendRows.length > 0,
        spend,
        roas: roas(sum, spend),
        roasDelivered: roas(deliveredRevenue, spend),
        metaOrders: metaOrders.length,
        metaSum,
        roasMeta: roas(metaSum, spend),
        cpo: metaOrders.length && spend ? Math.round(spend / metaOrders.length) : null,
        buyout: codBuyout(orders),
        bySource: bySource(orders, (o) => o.source),
        byUtm: bySource(orders, (o) => [utmSource(o.utm) ?? "—", utmCampaign(o.utm)].filter(Boolean).join(" / ")).slice(0, 20),
      },
      top: bySku.slice(0, 10),
      slow: slowMovers(products, unitsBySku).map((p) => ({ sku: p.sku, name: p.name, available: p.available, sold: p.sold, price: p.price, frozen: p.frozen })),
      returns: returnsSummary(orders),
      heatmap: heatmap(sold.map((o) => o.createdAt)),
    };
  }

  // ── Ціни конкурентів (вручну) ─────────────────────────────

  async offers() {
    const [rows, products] = await Promise.all([
      this.d.prisma.competitorOffer.findMany({ orderBy: [{ seenAt: "desc" }, { id: "desc" }], take: 500 }),
      this.d.prisma.product.findMany({ select: { sku: true, name: true, price: true } }),
    ]);
    const pMap = new Map(products.map((p) => [p.sku, p]));
    return rows.map((r) => {
      const ours = r.productSku ? pMap.get(r.productSku) ?? null : null;
      return { ...r, ourName: ours?.name ?? null, ourPrice: ours?.price ?? null, ...priceGap(ours?.price ?? null, r.price) };
    });
  }

  private clean(input: Partial<OfferInput>, partial: boolean) {
    const out: Record<string, unknown> = {};
    const str = (v: unknown, max: number) => (v == null ? null : String(v).trim().slice(0, max) || null);
    if (!partial || input.competitor !== undefined) {
      const c = str(input.competitor, 120);
      if (!c) throw new AnalyticsError("Вкажіть назву конкурента");
      out.competitor = c;
    }
    if (!partial || input.url !== undefined) {
      const u = String(input.url ?? "").trim();
      if (!validOfferUrl(u) || u.length > 1000) throw new AnalyticsError("Посилання має починатися з https:// або http://");
      out.url = u;
    }
    if (!partial || input.price !== undefined) {
      const p = Number(input.price);
      if (!Number.isFinite(p) || p <= 0 || p > 10_000_000) throw new AnalyticsError("Ціна — число більше 0");
      out.price = Math.round(p);
    }
    if (!partial || input.seenAt !== undefined) {
      const d = input.seenAt ? new Date(input.seenAt) : this.now();
      if (Number.isNaN(d.getTime())) throw new AnalyticsError("Невірна дата");
      out.seenAt = d;
    }
    if (input.productSku !== undefined) out.productSku = str(input.productSku, 80);
    if (input.title !== undefined) out.title = str(input.title, 200);
    if (input.note !== undefined) out.note = str(input.note, 1000);
    return out;
  }

  async addOffer(input: OfferInput, actor: string) {
    const data = this.clean(input, false) as { competitor: string; url: string; price: number; seenAt: Date; productSku?: string | null; title?: string | null; note?: string | null };
    return this.d.prisma.competitorOffer.create({ data: { ...data, createdBy: actor } });
  }

  async updateOffer(id: bigint, patch: Partial<OfferInput>) {
    const exists = await this.d.prisma.competitorOffer.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new AnalyticsError("Запис не знайдено", 404);
    return this.d.prisma.competitorOffer.update({ where: { id }, data: this.clean(patch, true) });
  }

  async deleteOffer(id: bigint): Promise<boolean> {
    const r = await this.d.prisma.competitorOffer.deleteMany({ where: { id } });
    return r.count > 0;
  }
}
