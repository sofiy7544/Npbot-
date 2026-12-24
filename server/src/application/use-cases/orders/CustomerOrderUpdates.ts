/**
 * Етап 12: клієнт, який замовив через Telegram (Mini App, бот або ШІ-продавець у Telegram), отримує
 * в особисті повідомлення про хід замовлення: підтверджено → відправлено (з ТТН) → отримано.
 *
 *  - лише замовлення, прив'язані до Telegram: діалог TELEGRAM або клієнт із підтвердженим tgUserId;
 *  - кожне повідомлення — один раз на замовлення (подія customer_dm:<kind>), повтори статусу не спамлять;
 *  - «стоп» від клієнта (optOut) — не пишемо;
 *  - ТТН — лише справжня: у тестовому режимі Нової Пошти номер не показуємо;
 *  - робочі групи — ніколи (лише особистий чат клієнта через ConversationService).
 *
 * Ніколи не кидає: збій повідомлення не впливає на статус замовлення.
 */
import type { OrderStatus, PrismaClient } from "@prisma/client";
import type { ConversationService } from "../conversations/ConversationService.js";
import { miniLang, statusKind, statusMessage, type StatusKind } from "../../../domain/miniapp.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("orders.customer_dm");

export type CustomerOrderUpdatesDeps = {
  prisma: PrismaClient;
  conversations: Pick<ConversationService, "ensure" | "sendToCustomer">;
  /** false — ТТН тестові (Нова Пошта в режимі MOCK): номер клієнту не надсилаємо. */
  realTtn: () => boolean;
};

export class CustomerOrderUpdates {
  constructor(private readonly d: CustomerOrderUpdatesDeps) {}

  async onStatus(orderId: bigint, status: OrderStatus): Promise<"sent" | "skipped" | "duplicate" | "failed"> {
    const kind = statusKind(status);
    if (!kind) return "skipped";
    try {
      const order = await this.d.prisma.order.findUnique({
        where: { id: orderId },
        include: {
          conversation: true,
          customer: { select: { tgUserId: true, optOut: true } },
          // 24.12.2026 (SB-1028): видалення ТТН ставить лише status = CANCELLED (deletedAt лишається null) —
          // без цієї умови клієнт отримував номер уже видаленої ТТН, коли статус «Відправлено» ставили вручну.
          shipments: { where: { deletedAt: null, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 1, select: { ttn: true } },
        },
      });
      if (!order) return "skipped";
      let conv = order.conversation?.channel === "TELEGRAM" ? order.conversation : null;
      if (!conv && order.customer?.tgUserId && !order.customer.optOut) {
        conv = await this.d.conversations.ensure("TELEGRAM", String(order.customer.tgUserId), `${order.firstName} ${order.lastName}`.trim() || null);
      }
      if (!conv || conv.optOut || !/^\d+$/.test(conv.externalThreadId)) return "skipped";

      // Ідемпотентність: подія створюється ДО відправки — дві одночасні зміни статусу не надішлють двічі.
      // Рев'ю 18.12.2026: «відправлено» — окремо для кожної ТТН (видалили й створили нову → клієнт отримає новий номер).
      const shippedTtn = kind === "shipped" ? order.shipments[0]?.ttn ?? null : null;
      const type = shippedTtn ? `customer_dm:shipped:${shippedTtn}` : `customer_dm:${kind}`;
      if (await this.d.prisma.orderEvent.findFirst({ where: { orderId, type }, select: { id: true } })) return "duplicate";
      await this.d.prisma.orderEvent.create({ data: { orderId, type, actor: "system", payload: { conversationId: String(conv.id) } } });

      const ttn = kind === "shipped" && this.d.realTtn() ? order.shipments[0]?.ttn ?? null : null;
      const r = await this.d.conversations.sendToCustomer(conv, "bot", statusMessage(kind as StatusKind, order.number, ttn, miniLang(order.lang)), { orderId: String(order.id), status: kind });
      if (!r.ok) {
        log.warn({ orderId: String(orderId), kind, err: r.error.message }, "customer_dm.failed");
        return "failed";
      }
      return "sent";
    } catch (e) {
      log.warn({ orderId: String(orderId), err: String(e) }, "customer_dm.error");
      return "failed";
    }
  }
}
