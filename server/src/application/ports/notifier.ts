/**
 * Order notifications port — "tell the team". Implementations: Telegram groups (now),
 * e-mail / Viber / CRM push later. Must never throw: a failed notification must
 * not fail the order.
 */
import type { Order, OrderItem } from "@prisma/client";

export type OrderWithItems = Order & { items: OrderItem[] };

export interface OrderNotifier {
  /** Нове замовлення — повна картка + кнопка «Створити ТТН». */
  orderCreated(order: OrderWithItems): Promise<void>;
  /** Коротке повідомлення про подію замовлення (ТТН, отримано, відмова…). */
  orderUpdate(order: Order, text: string): Promise<void>;
}

export const noopNotifier: OrderNotifier = {
  async orderCreated() {},
  async orderUpdate() {},
};
