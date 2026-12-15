/**
 * Закупки в постачальників — чисті правила.
 *
 * Статуси: DRAFT (чернетка) → ORDERED (замовлено) → RECEIVED (прийнято на склад) | CANCELLED.
 * Прийняти на склад можна з DRAFT або ORDERED і лише один раз (сервіс «захоплює» статус умовним updateMany).
 * Сплачено = сума витрат PURCHASE з purchaseId (Фінанси); борг = сума − сплачено (не менше 0).
 * Скасувати можна лише до приймання і без оплат (інакше гроші «зависнуть» без товару).
 */
export const PURCHASE_STATUSES = ["DRAFT", "ORDERED", "RECEIVED", "CANCELLED"] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export const PURCHASE_STATUS_LABEL: Record<PurchaseStatus, string> = {
  DRAFT: "Чернетка",
  ORDERED: "Замовлено",
  RECEIVED: "Прийнято",
  CANCELLED: "Скасовано",
};

export const EDITABLE: readonly PurchaseStatus[] = ["DRAFT", "ORDERED"];
export const MAX_LINES = 200;
export const MAX_QTY = 100_000;
export const MAX_UNIT_COST = 1_000_000;

export type LineInput = { productId: string; qty: number; unitCost: number };

/** Перевірка рядків: ціле qty ≥ 1, ціле unitCost ≥ 0, без повторів товару. Повертає помилку або null. */
export function lineError(lines: LineInput[]): string | null {
  if (!lines.length) return "Додайте хоча б один товар";
  if (lines.length > MAX_LINES) return `Не більше ${MAX_LINES} рядків`;
  const seen = new Set<string>();
  for (const l of lines) {
    if (!/^\d{1,18}$/.test(l.productId)) return "Невірний товар";
    if (seen.has(l.productId)) return "Товар повторюється — об'єднайте рядки";
    seen.add(l.productId);
    if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > MAX_QTY) return "Кількість — ціле число від 1";
    if (!Number.isInteger(l.unitCost) || l.unitCost < 0 || l.unitCost > MAX_UNIT_COST) return "Ціна закупівлі — ціле число гривень від 0";
  }
  return null;
}

export const purchaseTotal = (lines: Array<{ qty: number; unitCost: number }>) => lines.reduce((s, l) => s + l.qty * l.unitCost, 0);

export function debtOf(status: string, total: number, paid: number): number {
  if (status === "CANCELLED") return 0;
  return Math.max(0, total - paid);
}

/** Скільки ще можна сплатити (захист від переплати). */
export const payable = (status: string, total: number, paid: number) => (status === "CANCELLED" ? 0 : Math.max(0, total - paid));

export const canReceive = (status: string) => status === "DRAFT" || status === "ORDERED";
export const canCancel = (status: string, paid: number) => canReceive(status) && paid === 0;

/** Людський номер: З-0007. */
export const purchaseNo = (id: bigint | number | string) => "З-" + String(id).padStart(4, "0");
