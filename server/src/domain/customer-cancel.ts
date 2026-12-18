/**
 * 18.12.2026 (рішення власника): клієнт у Telegram-боті сам бачить свої замовлення й сам скасовує НЕОПЛАЧЕНЕ —
 * кнопкою і лише після підтвердження. Усе, де вже є гроші чи посилка, — як і раніше до менеджера.
 *
 * Чисті правила й тексти (без бази): хто що може скасувати і що бачить клієнт / адмін.
 */
import type { OrderStatus } from "@prisma/client";
import { customerOrderNo } from "./miniapp.js";

export type CancelView = {
  status: OrderStatus | string;
  isPaid: boolean;
  prepaidAmount: number;
  receiptAt: Date | string | null;
  stockState?: string | null;
  /** Є жива (не скасована) ТТН. */
  hasShipment: boolean;
};

/** Статуси, які клієнт бачить як «у роботі» (у списку «Мої замовлення»). */
export const OPEN_FOR_CUSTOMER: readonly OrderStatus[] = ["NEW", "CONFIRMED", "SHIPPED"];

/**
 * Чи може клієнт сам скасувати замовлення. Ні — коли є гроші (оплачено / внесено передоплату / надіслано чек)
 * або посилка (ТТН, відправлено, закрито). Тоді причина — для клієнта, і далі менеджер.
 */
export function customerCancelCheck(o: CancelView): { ok: true } | { ok: false; reason: string } {
  if (o.status === "CANCELLED") return { ok: false, reason: "Це замовлення вже скасоване." };
  if (o.status !== "NEW" && o.status !== "CONFIRMED") {
    return { ok: false, reason: "Замовлення вже відправлене або закрите — скасувати його може лише менеджер." };
  }
  if (o.hasShipment || o.stockState === "SHIPPED") {
    return { ok: false, reason: "На замовлення вже створено ТТН — скасувати його може лише менеджер." };
  }
  if (o.isPaid || o.prepaidAmount > 0) {
    return { ok: false, reason: "За замовлення вже є оплата — скасування й повернення коштів оформлює менеджер." };
  }
  if (o.receiptAt) {
    return { ok: false, reason: "Ви вже надіслали чек — менеджер перевірить оплату й допоможе зі скасуванням." };
  }
  return { ok: true };
}

/** Дані кнопок (callback_data ≤ 64 байти): oca — спитати, ocx — скасувати, ocn — передумав. */
export const CANCEL_CB = { ask: "oca", yes: "ocx", no: "ocn" } as const;
export const CANCEL_CB_RE = /^oc([axn]):(\d{1,18})$/;

export function cancelButton(orderId: bigint | string, number: string): { text: string; data: string } {
  return { text: `❌ Скасувати ${customerOrderNo(number)}`, data: `${CANCEL_CB.ask}:${orderId}` };
}

export type CustomerOrderLine = {
  id: bigint;
  number: string;
  status: OrderStatus | string;
  total: number;
  items: string[];
  ttn: string | null;
  cancellable: boolean;
  paid: boolean;
};

const STATUS_UK: Record<string, string> = {
  NEW: "нове",
  CONFIRMED: "підтверджене",
  SHIPPED: "відправлене",
  DELIVERED: "отримане",
  REFUSED: "відмова",
  RETURNED: "повернення",
  CANCELLED: "скасоване",
};

const money = (n: number) => `${Math.round(n).toLocaleString("uk-UA").replace(/\u00a0/g, " ")} грн`;

/** Список для клієнта (звичайний текст, без HTML — іде і в CRM «Діалоги»). */
export function customerOrdersText(orders: CustomerOrderLine[]): string {
  if (!orders.length) return "Зараз у Вас немає активних замовлень 🤍";
  const lines = orders.map((o) => {
    const what = o.items.length ? o.items.join(", ") : "товари";
    const pay = o.paid ? " · оплачено" : "";
    const ttn = o.ttn ? `\n   ТТН ${o.ttn}` : "";
    return `• ${customerOrderNo(o.number)} · ${what} · ${money(o.total)} · ${STATUS_UK[o.status] ?? o.status}${pay}${ttn}`;
  });
  const can = orders.some((o) => o.cancellable);
  const cant = orders.some((o) => !o.cancellable);
  return [
    "🧾 Ваші активні замовлення:",
    "",
    ...lines,
    ...(can ? ["", "Неоплачене замовлення можна скасувати кнопкою нижче."] : []),
    ...(cant ? ["", "Оплачені й відправлені замовлення скасовує менеджер — напишіть, якщо потрібно."] : []),
  ].join("\n");
}

export function cancelConfirmText(o: { number: string; total: number; items: string[] }): string {
  return `Скасувати замовлення ${customerOrderNo(o.number)} (${o.items.join(", ") || "товари"}, ${money(o.total)})?`;
}

export function cancelledText(number: string): string {
  return `✅ Замовлення ${customerOrderNo(number)} скасовано. Якщо захочете оформити нове — просто напишіть, що замовляєте 🤍`;
}

export const CANCEL_KEPT_TEXT = "Добре, замовлення залишається 🤍";

/** Адмінам в особисті: клієнт сам скасував (HTML-безпечний текст без телефону клієнта). */
export function adminCancelText(o: { number: string; total: number; items: string[]; who: string | null }): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return [
    `🚫 <b>Клієнт сам скасував замовлення ${esc(o.number)}</b> у Telegram-боті`,
    `${esc(o.items.join(", ") || "товари")} · ${esc(money(o.total))}`,
    ...(o.who ? [`Клієнт: ${esc(o.who)}`] : []),
    "Резерв повернувся на склад. Оплати за замовленням не було.",
  ].join("\n");
}
