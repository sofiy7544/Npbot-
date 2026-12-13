/**
 * Етап 13: одне правило наявності для всіх каналів (сайт, /go/, Telegram-магазин, ІІ-продавець, бот, автопостинг).
 *
 * Товар можна продати, якщо:
 *   • прапорець «в наявності» (inStock) не знятий вручну, і
 *   • коли ведеться облік залишків (stockQty ≠ null) — вільний залишок (stockQty − reservedQty) > 0.
 * Видимість (isActive / «приховати») перевіряється окремо — це не про наявність.
 *
 * Поповнення складу (setQty з вільним залишком > 0) саме ставить inStock = true — див. StockService.
 */
export type StockFields = { inStock: boolean; stockQty: number | null; reservedQty?: number | null };

export function freeStock(p: Pick<StockFields, "stockQty" | "reservedQty">): number | null {
  return p.stockQty == null ? null : p.stockQty - (p.reservedQty ?? 0);
}

export function isSellable(p: StockFields): boolean {
  const free = freeStock(p);
  return p.inStock && (free == null || free > 0);
}
