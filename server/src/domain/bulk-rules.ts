/**
 * Етап 7: масові дії в CRM. Чисті правила (без бази) — що можна змінити пачкою, а що ні.
 *
 * Замовлення пачкою лише ПІДТВЕРДЖУЮТЬСЯ або СКАСОВУЮТЬСЯ — і тільки до відправки:
 *  - «Відправлено» потребує ТТН (окрема дія з перевірками Нової Пошти);
 *  - «Отримано / Відмова / Повернення» виставляє синхронізація НП, а не людина пачкою;
 *  - видалення замовлень немає зовсім: це історія грошей і складу. Замість нього — «Скасувати»
 *    (резерв повертається на склад, історія лишається).
 * Кожне замовлення все одно проходить звичайний OrderService.update — ті самі резерви й списання, що й поодинці.
 *
 * Клієнта можна видалити лише «порожнього»: без замовлень (і архівних), без діалогів і відправлень —
 * тобто сміття з імпорту. Решту видаляти не можна: зламаються історія покупок і переписки.
 */
import type { OrderStatus } from "@prisma/client";

export const BULK_MAX = 200;
export const BULK_ORDER_STATUSES = ["CONFIRMED", "CANCELLED"] as const;
export type BulkOrderStatus = (typeof BULK_ORDER_STATUSES)[number];

const FROM: Record<BulkOrderStatus, readonly OrderStatus[]> = {
  CONFIRMED: ["NEW"],
  CANCELLED: ["NEW", "CONFIRMED"],
};

/** null — можна; інакше причина, чому замовлення пропущено. */
export function bulkOrderSkip(from: OrderStatus, to: BulkOrderStatus): string | null {
  if (from === to) return "вже в цьому статусі";
  if (FROM[to].includes(from)) return null;
  if (to === "CONFIRMED") return "підтвердити можна лише нове замовлення";
  return ["SHIPPED", "DELIVERED"].includes(from)
    ? "вже відправлено — оформіть повернення через ТТН"
    : "замовлення вже закрите";
}

export type ClientLinks = { orders: number; archiveOrders: number; conversations: number; shipments: number };

/** null — клієнта можна видалити; інакше причина. */
export function clientDeleteBlock(c: ClientLinks): string | null {
  if (c.orders > 0 || c.archiveOrders > 0) return "є замовлення";
  if (c.conversations > 0) return "є переписка";
  if (c.shipments > 0) return "є відправлення";
  return null;
}

/** Підсумок масової дії: скільки виконано, що пропущено й чому (згруповано за причиною). */
export function bulkSummary(results: Array<{ id: string; ok: boolean; reason?: string }>) {
  const done = results.filter((r) => r.ok).length;
  const skipped: Record<string, number> = {};
  for (const r of results) if (!r.ok) skipped[r.reason ?? "помилка"] = (skipped[r.reason ?? "помилка"] ?? 0) + 1;
  return { done, skipped, results };
}
