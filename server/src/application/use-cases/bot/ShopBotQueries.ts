/**
 * Етап 5: дані для клієнтських команд бота (@StanSmayBot): /catalog, /order, /stats.
 * Жодних персональних даних інших клієнтів: замовлення шукаються лише за Telegram-id користувача
 * або за номером, який Telegram підтвердив як його власний (request_contact).
 */
import { isSellable } from "../../../domain/stock.js";
import type { OrderStatus, PrismaClient } from "@prisma/client";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { kyivDate, kyivMidnight } from "../../../shared/kyiv-time.js";
import { shownOldPrice } from "../../../domain/product-specs.js";

export type ShopItem = { sku: string; name: string; price: number; oldPrice: number | null };
export type ShopOrder = {
  number: string;
  createdAt: Date;
  status: OrderStatus;
  total: number;
  ttn: string | null;
  items: number;
};

export class ShopBotQueries {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Хіти в наявності: найбільше продажів за 30 днів, далі — зі знижкою. */
  async bestsellers(limit = 6): Promise<ShopItem[]> {
    const since = new Date(this.now().getTime() - 30 * 86_400_000);
    const sold = await this.prisma.orderItem.groupBy({
      by: ["sku"],
      where: { order: { createdAt: { gte: since }, status: { not: "CANCELLED" } } },
      _sum: { qty: true },
    });
    const score = new Map(sold.map((s) => [s.sku, s._sum.qty ?? 0]));
    const products = await this.prisma.product.findMany({
      where: { isActive: true, inStock: true },
      select: { sku: true, name: true, price: true, oldPrice: true, oldPriceVerified: true, inStock: true, stockQty: true, reservedQty: true },
    });
    return products
      .filter((p) => isSellable(p))
      .map(({ inStock: _i, stockQty: _s, reservedQty: _r, ...p }) => p)
      .map(({ oldPriceVerified, ...p }) => ({ ...p, oldPrice: shownOldPrice({ ...p, oldPriceVerified }) }))
      .map((p) => ({ ...p, s: (score.get(p.sku) ?? 0) * 10 + (p.oldPrice ? 1 : 0) }))
      .sort((a, b) => b.s - a.s || a.price - b.price)
      .slice(0, limit)
      .map(({ s: _s, ...p }) => p);
  }

  /** 21.12.2026: товар для кнопки «Замовити в Telegram» на /go/ (лише активний і в продажу; інакше null). */
  async productForStart(sku: string): Promise<{ sku: string; name: string; color: string | null; price: number } | null> {
    const p = await this.prisma.product.findUnique({
      where: { sku },
      select: { sku: true, name: true, color: true, price: true, isActive: true, inStock: true, stockQty: true, reservedQty: true },
    });
    if (!p || !p.isActive || !isSellable(p)) return null;
    return { sku: p.sku, name: p.name, color: p.color, price: p.price };
  }

  /** Замовлення користувача Telegram (null — ми його ще не знаємо: треба поділитися номером). */
  async ordersByTgUser(tgUserId: number): Promise<ShopOrder[] | null> {
    const customer = await this.prisma.customer.findUnique({ where: { tgUserId: BigInt(tgUserId) }, select: { id: true } });
    const conv = await this.prisma.conversation.findUnique({
      where: { channel_externalThreadId: { channel: "TELEGRAM", externalThreadId: String(tgUserId) } },
      select: { id: true },
    });
    if (!customer && !conv) return null;
    const or = [...(customer ? [{ customerId: customer.id }] : []), ...(conv ? [{ conversationId: conv.id }] : [])];
    const orders = await this.prisma.order.findMany({ where: { OR: or }, orderBy: { createdAt: "desc" }, take: 5 });
    if (!orders.length && !customer) return null;
    return this.view(orders);
  }

  /**
   * Telegram підтвердив, що номер належить цьому користувачу → привʼязуємо клієнта до його Telegram.
   * null — замовлень на цей номер немає.
   */
  async linkPhone(tgUserId: number, rawPhone: string): Promise<ShopOrder[] | null> {
    let phone: string;
    try {
      phone = Phone.parse(rawPhone).value;
    } catch {
      return null;
    }
    const customer = await this.prisma.customer.findUnique({ where: { phone }, select: { id: true, tgUserId: true } });
    const orders = await this.prisma.order.findMany({
      where: customer ? { OR: [{ customerId: customer.id }, { phone }] } : { phone },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
    if (customer && customer.tgUserId !== BigInt(tgUserId)) {
      await this.prisma.$transaction([
        this.prisma.customer.updateMany({ where: { tgUserId: BigInt(tgUserId) }, data: { tgUserId: null } }),
        this.prisma.customer.update({ where: { id: customer.id }, data: { tgUserId: BigInt(tgUserId) } }),
      ]);
    }
    if (!orders.length) return null;
    return this.view(orders);
  }

  /** Для адмінів: /stats — замовлення за сьогодні (Київ). */
  async todayStats(): Promise<{ count: number; revenue: number; fresh: number }> {
    const rows = await this.prisma.order.findMany({
      where: { createdAt: { gte: kyivMidnight(kyivDate(this.now())) }, status: { not: "CANCELLED" } },
      select: { total: true, status: true },
    });
    return { count: rows.length, revenue: rows.reduce((s, r) => s + r.total, 0), fresh: rows.filter((r) => r.status === "NEW").length };
  }

  private async view(orders: { id: bigint; number: string; createdAt: Date; status: OrderStatus; total: number }[]): Promise<ShopOrder[]> {
    const ids = orders.map((o) => o.id);
    const [ships, items] = await Promise.all([
      this.prisma.shipment.findMany({ where: { orderId: { in: ids } }, select: { orderId: true, ttn: true }, orderBy: { createdAt: "desc" } }),
      this.prisma.orderItem.groupBy({ by: ["orderId"], where: { orderId: { in: ids } }, _sum: { qty: true } }),
    ]);
    return orders.map((o) => ({
      number: o.number,
      createdAt: o.createdAt,
      status: o.status,
      total: o.total,
      ttn: ships.find((s) => s.orderId === o.id)?.ttn ?? null,
      items: items.find((i) => i.orderId === o.id)?._sum.qty ?? 0,
    }));
  }
}
