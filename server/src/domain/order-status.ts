/**
 * Order / shipment status rules. Pure — no I/O.
 *
 * NP tracking codes (TrackingDocument.getStatusDocuments → StatusCode):
 *   1  створено відправником          12  НП комплектує
 *   2  видалено                       3   номер не знайдено
 *   4, 41, 5, 6, 101, 104, 111, 112   у дорозі / змінено адресу / перенесено
 *   7, 8                              прибуло у відділення / поштомат
 *   9, 10, 11, 106                    отримано (106 — отримано, створено ЄН зворотної доставки)
 *   102, 103, 108                     відмова отримувача
 *   105                               припинено зберігання → повертається
 */
import type { OrderStatus, ShipmentStatus } from "@prisma/client";

export function npCodeToShipmentStatus(code: string | number): ShipmentStatus | null {
  const c = Number(code);
  if ([1, 12].includes(c)) return "CREATED";
  if (c === 2) return "CANCELLED";
  if ([4, 41, 5, 6, 101, 104, 111, 112].includes(c)) return "IN_TRANSIT";
  if ([7, 8].includes(c)) return "ARRIVED";
  if ([9, 10, 11, 106].includes(c)) return "RECEIVED";
  if ([102, 103, 108].includes(c)) return "REFUSED";
  if (c === 105) return "RETURNED";
  return null; // 3 (не знайдено) та невідомі коди — статус не чіпаємо
}

/** Який статус замовлення випливає зі статусу посилки (null — не змінювати). */
export function shipmentToOrderStatus(s: ShipmentStatus): OrderStatus | null {
  switch (s) {
    case "CREATED":
    case "IN_TRANSIT":
    case "ARRIVED":
      return "SHIPPED";
    case "RECEIVED":
      return "DELIVERED";
    case "REFUSED":
      return "REFUSED";
    case "RETURNED":
      return "RETURNED";
    default:
      return null;
  }
}

/** Фінальні статуси — замовлення закрите. */
export const CLOSED_ORDER_STATUSES: readonly OrderStatus[] = ["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"];

/**
 * Який статус замовлення поставити за посилкою під час синхронізації з НП (null — не змінювати).
 * Закрите замовлення (менеджер уже поставив «Доставлено», «Повернення», «Скасовано», «Відмова») синхронізація
 * НЕ відкриває знову: інакше повернення ставало б «Відправлене» і склад списувався вдруге.
 * Статус посилки все одно записується в історію замовлення — менеджер бачить його й вирішує сам.
 */
export function syncedOrderStatus(current: OrderStatus, shipment: ShipmentStatus): OrderStatus | null {
  const next = shipmentToOrderStatus(shipment);
  if (!next || next === current) return null;
  if (CLOSED_ORDER_STATUSES.includes(current)) return null;
  return next;
}

/** Посилки, які ще варто відстежувати в НП. */
export const ACTIVE_SHIPMENT_STATUSES: readonly ShipmentStatus[] = ["CREATED", "IN_TRANSIT", "ARRIVED", "UNKNOWN"];

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  NEW: "Нове",
  CONFIRMED: "Підтверджене",
  SHIPPED: "Відправлене",
  DELIVERED: "Отримане",
  REFUSED: "Відмова",
  RETURNED: "Повернення",
  CANCELLED: "Скасоване",
};

export const SHIPMENT_STATUS_LABEL: Record<ShipmentStatus, string> = {
  CREATED: "ТТН створено",
  IN_TRANSIT: "У дорозі",
  ARRIVED: "Прибула у відділення",
  RECEIVED: "Отримана",
  RETURNED: "Повертається / повернута",
  REFUSED: "Відмова від отримання",
  CANCELLED: "Скасована",
  UNKNOWN: "Невідомо",
};

/** Людський номер замовлення: SB-1042. */
export function formatOrderNumber(prefix: string, id: bigint): string {
  return `${prefix}-${1000n + id}`;
}
