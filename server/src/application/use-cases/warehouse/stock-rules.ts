/**
 * Етап 9: правила складу — чисті функції, без I/O (тестуються в test:stage9).
 *
 * Залишок товару:
 *   stockQty    — фізично на складі (NULL — облік не ведеться, як і раніше);
 *   reservedQty — під відкриті замовлення (Нові / Підтверджені);
 *   вільно      — stockQty − reservedQty (що можна продати).
 *
 * Стан замовлення щодо складу (Order.stockState) і переходи за статусом замовлення:
 *
 *   стан \ статус   NEW/CONFIRMED        CANCELLED          SHIPPED/DELIVERED/REFUSED   RETURNED
 *   null (старе)    —                    —                  —                           —
 *   RESERVED        —                    release→RELEASED   ship→SHIPPED                release→RELEASED
 *   RELEASED        reserve→RESERVED     —                  ship_free→SHIPPED           —
 *   SHIPPED         unship→RESERVED      return→RETURNED    —                           return→RETURNED
 *   RETURNED        reserve→RESERVED     —                  ship_free→SHIPPED           —
 *
 * reserve — +резерв; release — −резерв; ship — −резерв і −залишок (посилка поїхала);
 * ship_free — −залишок (резерву вже не було); return — +залишок (посилка повернулась);
 * unship — +залишок і +резерв (ТТН скасували, замовлення знову відкрите).
 * «Відмова» (REFUSED) — посилка вже поїхала; на склад вона повертається статусом «Повернення».
 * Замовлення до етапу 9 (stockState = null) склад не чіпають.
 */
import type { OrderStatus } from "@prisma/client";

export type StockState = "RESERVED" | "RELEASED" | "SHIPPED" | "RETURNED";
export type StockAction = "reserve" | "release" | "ship" | "ship_free" | "return" | "unship";

type Group = "open" | "cancel" | "out" | "back";
const GROUP: Record<OrderStatus, Group> = {
  NEW: "open",
  CONFIRMED: "open",
  CANCELLED: "cancel",
  SHIPPED: "out",
  DELIVERED: "out",
  REFUSED: "out",
  RETURNED: "back",
};

const TABLE: Record<StockState, Partial<Record<Group, [StockAction, StockState]>>> = {
  RESERVED: { cancel: ["release", "RELEASED"], out: ["ship", "SHIPPED"], back: ["release", "RELEASED"] },
  RELEASED: { open: ["reserve", "RESERVED"], out: ["ship_free", "SHIPPED"] },
  SHIPPED: { open: ["unship", "RESERVED"], cancel: ["return", "RETURNED"], back: ["return", "RETURNED"] },
  RETURNED: { open: ["reserve", "RESERVED"], out: ["ship_free", "SHIPPED"] },
};

/** Що зробити зі складом, коли замовлення переходить у статус `status`. null — нічого. */
export function stockTransition(state: string | null, status: OrderStatus): { action: StockAction; next: StockState } | null {
  if (!state || !(state in TABLE)) return null;
  const hit = TABLE[state as StockState][GROUP[status]];
  return hit ? { action: hit[0], next: hit[1] } : null;
}

/**
 * Аудит 18.12.2026: замовлення з сайту / Mini App приходять без входу, тож одне підроблене замовлення
 * «на 50 штук кожного» резервувало весь склад — і сайт, бот, Mini App показували «немає в наявності».
 * Велике публічне замовлення (будь-яка позиція > PUBLIC_RESERVE_LINE або разом > PUBLIC_RESERVE_TOTAL шт.)
 * приймаємо як звичайно, але резерв робимо лише після підтвердження менеджером.
 */
export const PUBLIC_RESERVE_LINE = 5;
export const PUBLIC_RESERVE_TOTAL = 10;
export function deferPublicReserve(items: ReadonlyArray<{ qty: number }>): boolean {
  const total = items.reduce((s, it) => s + it.qty, 0);
  return total > PUBLIC_RESERVE_TOTAL || items.some((it) => it.qty > PUBLIC_RESERVE_LINE);
}

/** Нове замовлення: резерв, якщо воно ще відкрите. */
export function initialStockState(status: OrderStatus): StockState | null {
  return GROUP[status] === "open" ? "RESERVED" : null;
}

export type ProductDelta = { stock: number; reserved: number };

/**
 * Зміни залишку й резерву для одного товару.
 * ordered — скільки штук у замовленні; netReserved — скільки зараз зарезервовано під це замовлення (з журналу руху);
 * netOut — скільки штук цього замовлення зараз «поза складом» (відвантажено й не повернуто).
 */
export function deltaFor(action: StockAction, ordered: number, netReserved: number, netOut: number): ProductDelta {
  switch (action) {
    case "reserve":
      return { stock: 0, reserved: ordered };
    case "release":
      return { stock: 0, reserved: -netReserved };
    case "ship":
      return { stock: -ordered, reserved: -netReserved };
    case "ship_free":
      return { stock: -ordered, reserved: 0 };
    case "return":
      return { stock: netOut, reserved: 0 };
    case "unship":
      return { stock: netOut, reserved: ordered };
  }
}

export const MOVEMENT_LABEL: Record<string, string> = {
  reserve: "Резерв під замовлення",
  release: "Знято резерв",
  ship: "Відвантажено",
  ship_free: "Відвантажено",
  return: "Повернення на склад",
  unship: "Скасовано відправку",
  adjust: "Ручна корекція",
  inventory: "Інвентаризація",
};

/** Вільно до продажу; null — облік не ведеться. */
export function available(stockQty: number | null, reservedQty: number): number | null {
  return stockQty == null ? null : stockQty - reservedQty;
}

/** Чи «мало на складі»: вільно ≤ поріг (поріг задано, облік ведеться). */
export function isLow(stockQty: number | null, reservedQty: number, threshold: number | null): boolean {
  const a = available(stockQty, reservedQty);
  return a != null && threshold != null && a <= threshold;
}

export const REORDER_COVER_DAYS = 30;
export const REORDER_LEAD_DAYS = 7;

/**
 * Рекомендація дозамовити за швидкістю продажів за останні 30 днів:
 * треба мати запас на (cover + lead) днів; daysLeft — на скільки днів вистачить вільного залишку.
 */
export function reorderSuggestion(
  avail: number | null,
  sold30: number,
  opts: { coverDays?: number; leadDays?: number } = {},
): { perDay: number; daysLeft: number | null; suggest: number; urgent: boolean } {
  const cover = opts.coverDays ?? REORDER_COVER_DAYS;
  const lead = opts.leadDays ?? REORDER_LEAD_DAYS;
  const perDay = Math.max(0, sold30) / 30;
  if (avail == null) return { perDay, daysLeft: null, suggest: 0, urgent: false };
  const daysLeft = perDay > 0 ? Math.floor(Math.max(0, avail) / perDay) : null;
  const need = perDay > 0 ? Math.ceil(perDay * (cover + lead)) - Math.max(0, avail) : 0;
  const suggest = Math.max(0, need);
  return { perDay: Math.round(perDay * 100) / 100, daysLeft, suggest, urgent: perDay > 0 && (daysLeft ?? 0) <= lead };
}
