/**
 * Order notifications port — "tell the team". Implementations: Telegram groups (now),
 * e-mail / Viber / CRM push later. Must never throw: a failed notification must
 * not fail the order.
 */
import type { Channel, Order, OrderItem } from "@prisma/client";

export type OrderWithItems = Order & { items: OrderItem[] };

export interface OrderNotifier {
  /** Нове замовлення — повна картка + кнопка «Створити ТТН». */
  orderCreated(order: OrderWithItems): Promise<void>;
  /** Коротке повідомлення про подію замовлення (ТТН, отримано, відмова…). */
  orderUpdate(order: Order, text: string): Promise<void>;
  /** Діалог потребує людини: нове повідомлення без ІІ, передача менеджеру тощо. */
  conversationAlert(conv: ConversationRef, text: string): Promise<void>;
}

export type ConversationRef = { id: bigint; channel: Channel; title: string | null };

export const noopNotifier: OrderNotifier = {
  async orderCreated() {},
  async orderUpdate() {},
  async conversationAlert() {},
};
