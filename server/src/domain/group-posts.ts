/**
 * Тексти для робочих Telegram-груп магазину (бот пише туди лише в режимі ACTIVE):
 *   Posta (purpose "shipping")  — запит «Створюю ТТН — підтвердити?» і результат;
 *   Чеки (purpose "payments")   — чек клієнта до замовлення на перевірку + «Оплату отримано» (18.12.2026);
 *   Платежі ФОП (purpose "payments_log", галочка «Оплати» в CRM) — кожна отримана оплата;
 *   ПОСТАВКИ (purpose "supplies") — що прийшло на склад.
 * Чисті функції: HTML для parse_mode "HTML", усе, що від людей, екранується.
 */

import { warehouseNumberFromText } from "./np-warehouses.js";
import { esc } from "../shared/html.js";
import { prepaidUnpaid } from "./shop-rules.js";
import { pluralUk } from "../shared/plural.js";

export { esc }; // старий публічний шлях; спільна реалізація — shared/html.ts

export type GroupPurpose = "shipping" | "payments" | "supplies" | "payments_log";

function money(n: number): string {
  return `${Math.round(n).toLocaleString("uk-UA").replace(/[  ]/g, " ")} ₴`;
}

export type TtnOrderView = {
  number: string;
  firstName: string;
  lastName: string;
  phone: string;
  cityName: string;
  deliveryType: string;
  warehouseNumber: string | null;
  warehouseText: string | null;
  courierAddress: string | null;
  paymentType: string;
  isPaid: boolean;
  total: number;
  shippingCost: number;
  prepaidAmount: number;
  items: Array<{ name: string; color?: string | null; qty: number }>;
};

/** Скільки НП візьме з отримувача (як у CreateTtnForOrderUseCase). */
export function codOf(o: Pick<TtnOrderView, "paymentType" | "isPaid" | "total" | "shippingCost" | "prepaidAmount">): number {
  return o.paymentType === "COD" && !o.isPaid ? Math.max(0, o.total - o.shippingCost - o.prepaidAmount) : 0;
}

function whereOf(o: TtnOrderView): string {
  if (o.deliveryType === "NP_COURIER") return `кур'єр: ${o.courierAddress || o.warehouseText || "—"}`;
  const kind = o.deliveryType === "NP_POSTOMAT" ? "поштомат" : "відділення";
  const n = o.warehouseNumber || warehouseNumberFromText(o.warehouseText) || "";
  return n ? `${kind} №${n}` : o.warehouseText || kind;
}

/**
 * Рядок про гроші на картці Posta. 19.12.2026 (аудит): «Оплачено» — лише коли справді оплачено; повна оплата без грошей —
 * попередження (ТТН для такого замовлення сервер і так не створить — shop-rules prepaidUnpaid).
 */
export function moneyLine(o: Pick<TtnOrderView, "paymentType" | "isPaid" | "total" | "shippingCost" | "prepaidAmount">): string {
  const cod = codOf(o);
  if (cod > 0) return `💳 Накладений платіж: ${money(cod)}`;
  const unpaid = prepaidUnpaid(o);
  if (unpaid > 0) return `⚠️ <b>НЕ ОПЛАЧЕНО</b> — до сплати ${money(unpaid)}, ТТН без наложки`;
  return `💳 Оплачено — без накладеного платежу`;
}

function orderBlock(o: TtnOrderView): string[] {
  return [
    `👤 ${esc(`${o.lastName} ${o.firstName}`.trim())} · ${esc(o.phone)}`,
    `🚚 ${esc(o.cityName)}, ${esc(whereOf(o))}`,
    ...o.items.map((it) => `• ${esc(it.name)}${it.color ? ` · ${esc(it.color)}` : ""} × ${it.qty}`),
    moneyLine(o),
  ];
}

export function ttnRequestText(o: TtnOrderView, requestedBy: string | null): string {
  return [
    `📦 <b>Створюю ТТН</b> · замовлення ${esc(o.number)}`,
    "",
    ...orderBlock(o),
    "",
    requestedBy ? `Запит: ${esc(requestedBy)}` : null,
    "Підтвердити створення ТТН?",
  ].filter((x): x is string => x !== null).join("\n");
}

export function ttnDoneText(o: TtnOrderView, ttn: string, by: string): string {
  return [
    `✅ <b>ТТН створено</b> · замовлення ${esc(o.number)}`,
    `ТТН: <code>${esc(ttn)}</code>`,
    "",
    ...orderBlock(o),
    "",
    `Підтвердив(ла): ${esc(by)}`,
  ].join("\n");
}

export function ttnRejectedText(o: TtnOrderView, by: string): string {
  return [`❌ <b>ТТН не створено</b> · замовлення ${esc(o.number)}`, "", ...orderBlock(o), "", `Скасував(ла): ${esc(by)}`].join("\n");
}

/** Картка, що вже не діє (минула доба або є новіший запит): прямо кажемо, що накладної немає. */
export function ttnStaleText(o: TtnOrderView): string {
  return [`⌛ <b>Запит застарів — ТТН НЕ створено</b> · замовлення ${esc(o.number)}`, "", ...orderBlock(o), "", "Потрібна накладна — натисніть у CRM «Створити ТТН» ще раз (або підтвердьте новішу картку)."].join("\n");
}

/**
 * maybeCreated — НП не відповіла вчасно (тайм-аут / мережа / 5xx): ТТН могла створитися в кабінеті НП, хоч номера ми
 * не отримали. «Спробувати ще раз» без перевірки кабінету може дати другу ТТН.
 */
export function ttnFailedText(o: TtnOrderView, error: string, opts?: { maybeCreated?: boolean }): string {
  return [
    `⚠️ <b>Не вдалося створити ТТН</b> · замовлення ${esc(o.number)}`,
    esc(error).slice(0, 400),
    "",
    ...orderBlock(o),
    "",
    opts?.maybeCreated
      ? "❗️ <b>Спершу перевірте кабінет НП — ТТН могла створитися.</b> Якщо вона там є — не повторюйте, натисніть «Скасувати»; якщо немає — «Спробувати ще раз»."
      : "Виправте замовлення в CRM і натисніть «Спробувати ще раз» або «Скасувати».",
  ].join("\n");
}

export const TTN_BUTTONS = {
  ok: "✅ Створити ТТН",
  retry: "🔁 Спробувати ще раз",
  no: "❌ Скасувати",
} as const;

export type ReceiptView = {
  number: string | null;
  customer: string | null;
  channel: string;
  total: number | null;
  dueNow: number | null;
  paymentType: string | null;
  crmUrl: string | null;
};

const CHANNEL: Record<string, string> = { TELEGRAM: "Telegram", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", SITE: "сайт", THREADS: "Threads" };

export function receiptText(r: ReceiptView, hasFile: boolean): string {
  return [
    `🧾 <b>Чек на перевірку</b>${r.number ? ` · замовлення ${esc(r.number)}` : ""}`,
    `👤 ${esc(r.customer || "клієнт")} · ${CHANNEL[r.channel] ?? esc(r.channel)}`,
    r.dueNow != null ? `💰 Мав сплатити: ${money(r.dueNow)}${r.total != null && r.total !== r.dueNow ? ` (замовлення ${money(r.total)})` : ""}` : null,
    r.paymentType ? `Оплата: ${r.paymentType === "COD" ? "накладений платіж (передоплата)" : "повна оплата"}` : null,
    hasFile ? "Чек — наступним повідомленням 👇" : "Файл чека — у CRM «Діалоги».",
    "Оплату підтверджує менеджер у CRM (кнопка «Чек перевірено»).",
    r.crmUrl ? `<a href="${esc(r.crmUrl)}">Відкрити CRM</a>` : null,
  ].filter((x): x is string => x !== null).join("\n");
}

/** 18.12.2026 (власник): після отримання оплати — дата, передоплата, наложка. «У красивому вигляді». */
export type PaymentPostView = {
  at: Date;
  number: string;
  customer: string | null;
  channel: string | null;
  paymentType: string;
  total: number;
  shippingCost: number;
  prepaidAmount: number;
  isPaid: boolean;
  /** Хто записав оплату: "mono:…" — банк, "crm:…" — менеджер, інше — без підпису. */
  actor?: string | null;
  crmUrl?: string | null;
};

export function kyivDateTime(d: Date): string {
  const f = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month} ${p.hour}:${p.minute}`;
}

/** Компактно (власник: «4 повідомлення на один екран айфона»): 3 рядки, номер замовлення — посилання на CRM. */
export function paymentReceivedText(v: PaymentPostView): string {
  const goods = Math.max(0, v.total - v.shippingCost);
  const cod = v.paymentType === "COD";
  const fullPaid = v.isPaid || (!cod && v.prepaidAmount >= goods);
  const paid = fullPaid ? goods : Math.min(goods, v.prepaidAmount);
  const onPost = cod && !fullPaid ? Math.max(0, goods - v.prepaidAmount) : 0;
  const via = v.actor?.startsWith("mono:") ? " · mono ✓" : v.actor?.startsWith("crm:") ? " · менеджер" : "";
  const no = v.crmUrl ? `<a href="${esc(v.crmUrl)}">${esc(v.number)}</a>` : esc(v.number);
  const who = [v.customer ? esc(v.customer) : null, v.channel ? CHANNEL[v.channel] ?? esc(v.channel) : null].filter(Boolean).join(" · ");
  return [
    `💰 <b>${no}</b> · ${kyivDateTime(v.at)}${via}`,
    fullPaid ? `✅ Оплачено повністю <b>${money(paid)}</b>` : `💳 Передоплата <b>${money(paid)}</b> · наложка <b>${money(onPost)}</b>`,
    who ? `👤 ${who}` : null,
  ].filter((x): x is string => x !== null).join("\n");
}

export type ArrivalLine = { name: string; sku: string; qty: number; stockAfter: number | null };

export function suppliesArrivalText(a: { no: string; supplier: string | null; lines: ArrivalLine[]; by: string | null }): string {
  const total = a.lines.reduce((s, l) => s + l.qty, 0);
  const shown = a.lines.slice(0, 30);
  return [
    `📦 <b>Прийшов товар</b> · закупівля ${esc(a.no)}${a.supplier ? ` · ${esc(a.supplier)}` : ""}`,
    "",
    ...shown.map((l) => `• ${esc(l.name)} — +${l.qty} шт${l.stockAfter != null ? ` (тепер на складі ${l.stockAfter})` : ""}`),
    a.lines.length > shown.length ? `… і ще ${a.lines.length - shown.length} ${pluralUk(a.lines.length - shown.length, "позиція", "позиції", "позицій")}` : null,
    "",
    `Разом: ${total} шт`,
    a.by ? `Прийняв(ла): ${esc(a.by)}` : null,
  ].filter((x): x is string => x !== null).join("\n");
}
