/**
 * Order notifications port — "tell the team". Implementations: Telegram groups (now),
 * e-mail / Viber / CRM push later. Must never throw: a failed notification must
 * not fail the order.
 */
import type { Channel, Order, OrderItem } from "@prisma/client";

export type OrderWithItems = Order & { items: OrderItem[] };

export interface OrderNotifier {
  /** Нове замовлення — повна картка + кнопка «Створити ТТН». */
  orderCreated(order: OrderWithItems, opts?: { unknownSkus?: string[] }): Promise<void>;
  /**
   * 27.12.2026 (власник): клієнт змінив замовлення — у групі лишається ОДНА картка: нова замість попередньої.
   * changes — що саме змінилось (без екранування). Немає методу — OrderService пише orderUpdate.
   */
  orderRevised?(order: OrderWithItems, changes: readonly string[]): Promise<void>;
  /** Оплату підтверджено — оновити стан оплати на вже надісланій картці (без нового повідомлення). */
  orderPaid?(order: OrderWithItems): Promise<void>;
  /** Коротке повідомлення про подію замовлення (ТТН, отримано, відмова…). */
  orderUpdate(order: Order, text: string): Promise<void>;
  /** Діалог потребує людини: нове повідомлення без ШІ, передача менеджеру тощо. */
  conversationAlert(conv: ConversationRef, text: string): Promise<void>;
}

/** Де лежить картка замовлення в групах (щоб замінити її, а не дописувати знизу). */
export type OrderCards = { cards: Array<{ chatId: number; messageId: number }>; unknownSkus?: string[] };
export interface OrderCardStore {
  load(orderId: bigint): Promise<OrderCards | null>;
  save(orderId: bigint, cards: OrderCards): Promise<void>;
}

export type ConversationRef = { id: bigint; channel: Channel; title: string | null };
