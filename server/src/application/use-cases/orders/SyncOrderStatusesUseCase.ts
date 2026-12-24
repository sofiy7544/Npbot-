/**
 * Polls Nova Poshta for every active shipment and moves the order along the funnel:
 * SHIPPED → DELIVERED / REFUSED / RETURNED. Notifies the Telegram groups on changes
 * the team cares about (arrived, received, refused, returned).
 */
import type { PrismaClient, Shipment, ShipmentStatus } from "@prisma/client";
import type { NovaPoshtaClient } from "../../ports/nova-poshta.js";
import type { OrderNotifier } from "../../ports/notifier.js";
import type { OrderStockHooks } from "./OrderService.js";
import {
  ACTIVE_SHIPMENT_STATUSES,
  CLOSED_ORDER_STATUSES,
  SHIPMENT_STATUS_LABEL,
  npCodeToShipmentStatus,
  syncedOrderStatus,
} from "../../../domain/order-status.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("orders.sync");

const NOTIFY_ON: Partial<Record<ShipmentStatus, string>> = {
  ARRIVED: "📍",
  RECEIVED: "✅",
  REFUSED: "⛔",
  RETURNED: "↩️",
};

export type SyncSummary = { checked: number; changed: number; failed: number };

export class SyncOrderStatusesUseCase {
  private running = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly np: NovaPoshtaClient,
    private readonly notifier: OrderNotifier,
    /** Етап 9: «Повернення» від НП повертає товар на склад. */
    private readonly stock?: OrderStockHooks,
  ) {}

  /** Усі активні посилки (по черзі, щоб не впертись у ліміт НП). */
  async execute(limit = 300): Promise<SyncSummary> {
    if (this.running) return { checked: 0, changed: 0, failed: 0 };
    this.running = true;
    try {
      const shipments = await this.prisma.shipment.findMany({
        where: { deletedAt: null, status: { in: [...ACTIVE_SHIPMENT_STATUSES] } },
        orderBy: { statusUpdatedAt: "asc" },
        take: limit,
      });
      const summary: SyncSummary = { checked: 0, changed: 0, failed: 0 };
      for (const s of shipments) {
        const r = await this.syncShipment(s, "np-sync");
        summary.checked++;
        if (r === "changed") summary.changed++;
        if (r === "failed") summary.failed++;
      }
      if (summary.checked) log.info(summary, "sync.done");
      return summary;
    } finally {
      this.running = false;
    }
  }

  /** Оновити посилки одного замовлення (кнопка в CRM). */
  async refreshOrder(orderId: bigint, actor: string): Promise<{ changed: boolean; status: string | null }> {
    // Видалені ТТН (CANCELLED) не перевіряємо в НП і не вважаємо посилкою замовлення.
    const live = { orderId, deletedAt: null, status: { not: "CANCELLED" as const } };
    const shipments = await this.prisma.shipment.findMany({ where: live, orderBy: { createdAt: "desc" } });
    let changed = false;
    for (const s of shipments) {
      if ((await this.syncShipment(s, actor)) === "changed") changed = true;
    }
    const latest = await this.prisma.shipment.findFirst({ where: live, orderBy: { createdAt: "desc" } });
    return { changed, status: latest?.status ?? null };
  }

  private async syncShipment(s: Shipment, actor: string): Promise<"changed" | "same" | "failed"> {
    const r = await this.np.trackTtn(s.ttn, s.recipientPhone.replace(/\D/g, ""));
    if (!r.ok) {
      log.warn({ ttn: s.ttn, err: r.error.message }, "sync.track_failed");
      return "failed";
    }
    const next = npCodeToShipmentStatus(r.value.statusCode);
    if (!next || next === s.status) {
      await this.prisma.shipment.update({ where: { id: s.id }, data: { statusUpdatedAt: new Date() } });
      return "same";
    }

    await this.prisma.shipment.update({
      where: { id: s.id },
      data: {
        status: next,
        statusUpdatedAt: new Date(),
        events: { create: { type: "status_changed", payload: { from: s.status, to: next, np: r.value } } },
      },
    });

    if (s.orderId) {
      const order = await this.prisma.order.findUnique({ where: { id: s.orderId } });
      if (order) {
        const orderStatus = syncedOrderStatus(order.status, next);
        const closes = orderStatus && CLOSED_ORDER_STATUSES.includes(orderStatus);
        const updated = await this.prisma.order.update({
          where: { id: order.id },
          data: {
            ...(orderStatus && orderStatus !== order.status ? { status: orderStatus } : {}),
            ...(closes && !order.closedAt ? { closedAt: new Date() } : {}),
            // Отримав посилку з наложкою — гроші зібрала НП, замовлення оплачене.
            ...(next === "RECEIVED" ? { isPaid: true } : {}),
            events: {
              create: { type: "np_status", actor, payload: { ttn: s.ttn, status: next, npText: r.value.status, npCode: r.value.statusCode } },
            },
          },
        });
        if (this.stock && orderStatus && orderStatus !== order.status) await this.stock.orderStatus(order.id, orderStatus, actor);
        if (next === "RECEIVED" && order.status !== "DELIVERED" && order.customerId) {
          await this.prisma.customer.update({ where: { id: order.customerId }, data: { totalSpent: { increment: order.total } } });
        }
        const icon = NOTIFY_ON[next];
        if (icon) {
          void this.notifier
            .orderUpdate(updated, `${icon} ${SHIPMENT_STATUS_LABEL[next]} · ТТН <code>${s.ttn}</code>`)
            .catch((e) => log.warn({ ttn: s.ttn, err: String(e) }, "sync.notify_failed"));
        }
      }
    }
    return "changed";
  }
}
