/**
 * 18.12.2026 (рішення власника): клієнт у Telegram-боті сам бачить свої замовлення й сам скасовує НЕОПЛАЧЕНЕ —
 * кнопкою і лише після підтвердження. Усе, де вже є гроші чи посилка, — як і раніше до менеджера.
 *
 * Чисті правила й тексти (без бази): хто що може скасувати і що бачить клієнт / адмін.
 */
import type { OrderStatus } from "@prisma/client";
import { customerOrderNo } from "./miniapp.js";
import { esc } from "../shared/html.js";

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

export const STATUS_UK: Record<string, string> = {
  NEW: "нове",
  CONFIRMED: "підтверджене",
  SHIPPED: "відправлене",
  DELIVERED: "отримане",
  REFUSED: "відмова",
  RETURNED: "повернення",
  CANCELLED: "скасоване",
};

const money = (n: number) => `${Math.round(n).toLocaleString("uk-UA").replace(/\u00a0/g, " ")} грн`;

export const NO_LINKED_ORDERS =
  "Поки не бачу замовлень, прив'язаних до цього чату 🤍 Якщо Ви оформили замовлення на сайті, напишіть, будь ласка, його номер і телефон, вказаний у замовленні, — знайду.";

/** Список для клієнта (звичайний текст, без HTML — іде і в CRM «Діалоги»). */
export function customerOrdersText(orders: CustomerOrderLine[], lastClosed: CustomerOrderLine | null = null, buttons = true): string {
  // 26.12.2026: замовлення з сайту до чату не прив'язане — не кажемо, що його немає, а просимо дані для пошуку.
  if (!orders.length && lastClosed) {
    return `Активних замовлень зараз немає 🤍 Останнє — ${customerOrderNo(lastClosed.number)}: ${STATUS_UK[lastClosed.status] ?? lastClosed.status}.\nЯкщо Ви оформили ще одне на сайті, напишіть, будь ласка, його номер і телефон — знайду.`;
  }
  if (!orders.length) return NO_LINKED_ORDERS;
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
    ...(can ? ["", buttons ? "Неоплачене замовлення можна скасувати кнопкою нижче." : "Неоплачене замовлення можна скасувати — напишіть «скасувати» і номер."] : []),
    ...(cant ? ["", "Оплачені й відправлені замовлення скасовує менеджер — напишіть, якщо потрібно."] : []),
  ].join("\n");
}

/** 26.12.2026: покупець із сайту натиснув «Статус замовлення в Telegram». updates — надсилатимемо сюди зміни статусу. */
export function siteOrderLinkedText(o: CustomerOrderLine, updates: boolean): string {
  const pay = o.paid ? " · оплату отримано" : o.status === "NEW" ? " · чекаємо оплату" : "";
  return [
    `Вітаю💖 Ваше замовлення ${customerOrderNo(o.number)} з сайту:`,
    `${o.items.join(", ") || "товари"} · ${money(o.total)}`,
    `Статус: ${STATUS_UK[o.status] ?? o.status}${pay}`,
    ...(o.ttn ? [`ТТН ${o.ttn}`] : []),
    ...(updates && !o.ttn && (OPEN_FOR_CUSTOMER as readonly string[]).includes(o.status) ? ["", "Напишемо сюди, коли замовлення підтвердиться і коли відправимо — з номером ТТН ✨"] : []),
    "",
    "Маєте питання — пишіть тут 🤍",
  ].join("\n");
}

export function cancelConfirmText(o: { number: string; total: number; items: string[] }): string {
  return `Скасувати замовлення ${customerOrderNo(o.number)} (${o.items.join(", ") || "товари"}, ${money(o.total)})?`;
}

/**
 * 27.12.2026 (власник): Instagram / Facebook без кнопок — питаємо текстом, а скасовує сервер лише після чіткого «так».
 * Уся відповідь має бути згодою чи відмовою; «так, але…» і все неоднозначне («не треба») — null, веде ШІ.
 */
export function cancelAnswer(text: string): "yes" | "no" | null {
  const t = text.toLowerCase().replace(/[^\p{L}\s]+/gu, " ").replace(/\s+/g, " ").trim();
  if (/^(?:(?:так|да|ага|угу|yes|добре|хорошо|ок|скасуйте|скасувати|скасовуйте|отмените|отменить|отменяйте|отмена|відміняйте|відмініть|підтверджую|подтверждаю)(?: |$)|(?:будь ласка|пожалуйста|дякую|спасибо)(?: |$))+$/u.test(t) && !/^(?:(?:будь ласка|пожалуйста|дякую|спасибо)(?: |$))+$/u.test(t)) return "yes";
  if (/^(?:ні|нет|no|залиште|залишити|оставьте|оставить|не скасовуйте|не отменяйте)(?: (?:дякую|спасибо|залиште|оставьте|не скасовуйте|не отменяйте))*$/u.test(t)) return "no";
  return null;
}

export function cancelAskText(o: { number: string; total: number; items: string[] }): string {
  return `${cancelConfirmText(o)}\n\nНапишіть «так» — і скасуємо 🤍`;
}

export function cancelledText(number: string): string {
  return `✅ Замовлення ${customerOrderNo(number)} скасовано. Якщо захочете оформити нове — просто напишіть, що замовляєте 🤍`;
}

export const CANCEL_KEPT_TEXT = "Добре, замовлення залишається 🤍";

/** Адмінам в особисті: клієнт сам скасував (HTML-безпечний текст без телефону клієнта). */
export function adminCancelText(o: { number: string; total: number; items: string[]; who: string | null; where?: string }): string {
  return [
    `🚫 <b>Клієнт сам скасував замовлення ${esc(o.number)}</b> ${esc(o.where ?? "у Telegram-боті")}`,
    `${esc(o.items.join(", ") || "товари")} · ${esc(money(o.total))}`,
    ...(o.who ? [`Клієнт: ${esc(o.who)}`] : []),
    "Резерв повернувся на склад. Оплати за замовленням не було.",
  ].join("\n");
}
