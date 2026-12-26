/**
 * Правила оплати й доставки — етап 10: ТІ САМІ, що магазин пише клієнтам в Instagram (рішення власника).
 *
 *   1) накладений платіж із мінімальною передоплатою 200 грн карткою онлайн, або
 *   2) повна оплата карткою онлайн;
 *   19.12.2026 (власник): бот, Telegram-магазин (Mini App) і сайт — лише оплата карткою за посиланням monobank
 *   (Apple Pay / Google Pay / картка; гроші однаково йдуть на ФОП); бот / ШІ реквізити ФОП не надсилає ніколи.
 *   Instagram — клієнти платять переказом на реквізити ФОП, їх надсилають менеджери вручну (не бот).
 *   - при накладеному платежі «Нова пошта» стягує комісію 20 грн + 2% від суми (платить отримувач пошті);
 *   - при повній оплаті комісії немає;
 *   - доставку оплачує покупець за тарифами «Нової пошти» (у суму замовлення НЕ входить);
 *   - відправка з Одеси, 1–2 дні;
 *   - безкоштовна доставка — лише повторним клієнтам і військовим, за рішенням менеджера;
 *   - обмін — якщо товар не був у використанні (з доплатою різниці); брак / пошкодження — обмін.
 *
 * Сайт (docs/app.js, docs/go/config.js) показує ті самі правила — змінили тут, змініть і там.
 * Ціни товарів — ЛИШЕ з каталогу CRM («Товари»), тут їх немає.
 *
 * Сумісність: старі замовлення (до етапу 10) мають prepayRequired = 0 і, можливо, доставку / комісію в сумі —
 * вони показуються й рахуються як раніше (наложка ТТН = сума − доставка − передоплата).
 */
import type { DeliveryType, PaymentType } from "@prisma/client";

/** Мінімальна передоплата для накладеного платежу, грн. */
export const PREPAY_MIN = 200;
/** Комісія «Нової пошти» за накладений платіж: 20 грн + 2% від суми наложки (платить отримувач). */
export const NP_COD_FEE_FIXED = 20;
export const NP_COD_FEE_PERCENT = 2;
export const SHIP_DAYS = "1–2 дні";

/** Доставка не входить у суму замовлення: покупець платить НП за тарифом. (Безкоштовну — вирішує менеджер.) */
export function shippingCost(_delivery: DeliveryType, _goodsTotal: number): number {
  return 0;
}

/** Комісію накладеного платежу стягує «Нова пошта» з отримувача — у суму замовлення не додаємо. */
export function codFee(_payment: PaymentType): number {
  return 0;
}

/** Скільки передоплати потрібно для нового замовлення: наложка — 200 грн (не більше суми), повна оплата — 0. */
export function prepayRequired(payment: PaymentType, total: number): number {
  if (payment !== "COD") return 0;
  return Math.max(0, Math.min(PREPAY_MIN, Math.round(total)));
}

/** Орієнтовна комісія НП за наложку: 20 грн + 2% від суми, яку платять на пошті. */
export function npCodFeeEstimate(codAmount: number): number {
  if (codAmount <= 0) return 0;
  return Math.round(NP_COD_FEE_FIXED + (codAmount * NP_COD_FEE_PERCENT) / 100);
}

export type OrderMoney = {
  paymentType: PaymentType;
  total: number;
  shippingCost: number;
  prepaidAmount: number;
  prepayRequired: number;
  isPaid: boolean;
  receiptAt?: Date | string | null;
};

/** Підсумок для показу (Telegram, CRM, бот): до сплати, передоплата, наложка на пошті й орієнтовна комісія НП. */
export function orderTerms(o: Pick<OrderMoney, "paymentType" | "total" | "shippingCost" | "prepaidAmount" | "prepayRequired">) {
  const toPay = Math.max(0, o.total);
  const isCod = o.paymentType === "COD";
  const prepay = isCod ? Math.max(o.prepayRequired, o.prepaidAmount) : 0;
  const cod = isCod ? Math.max(0, toPay - o.shippingCost - prepay) : 0;
  return { toPay, prepay, cod, npFee: npCodFeeEstimate(cod), legacy: isCod && o.prepayRequired === 0 };
}

/**
 * 18.12.2026 (SB-1028): «оплачено» на замовленні з наложкою, коли сплачено лише передоплату, прибирало наложку з ТТН
 * повністю — НП не зібрала б із покупця решту. Повертає цю недоплату (грн): замовлення з наложкою позначене «оплачено»,
 * а сплачено менше, ніж сума товарів. 0 — усе гаразд (не наложка, не «оплачено» або сплачено все).
 */
export function codPaidShortfall(o: Pick<OrderMoney, "isPaid" | "total" | "shippingCost" | "prepaidAmount"> & { paymentType: PaymentType | string }): number {
  if (!o.isPaid) return 0;
  // 26.12.2026: «повна оплата» теж — якщо записано лише частину (0 < передоплата < сума). Без запису суми
  // (prepaidAmount = 0) «оплачено» на повній оплаті означає всю суму, як і раніше.
  if (o.paymentType !== "COD" && o.prepaidAmount <= 0) return 0;
  return Math.max(0, o.total - o.shippingCost - o.prepaidAmount);
}

/** 26.12.2026: внесено більше, ніж коштують товари, — друкарська помилка. Повертає зайве (грн) або 0. */
export function prepaidExcess(o: Pick<OrderMoney, "total" | "shippingCost" | "prepaidAmount">): number {
  return Math.max(0, o.prepaidAmount - Math.max(0, o.total - o.shippingCost));
}

export function prepaidExcessMessage(o: Pick<OrderMoney, "total" | "shippingCost" | "prepaidAmount">): string {
  return `Передоплата ${o.prepaidAmount} ₴ більша за суму замовлення ${Math.max(0, o.total - o.shippingCost)} ₴ — перевірте число.`;
}

/** Текст помилки для CRM / Telegram, коли codPaidShortfall > 0. */
export function codPaidShortfallMessage(o: Pick<OrderMoney, "total" | "shippingCost" | "prepaidAmount">, short: number): string {
  return `Замовлення позначене «оплачено», але сплачено лише ${o.prepaidAmount} ₴ із ${o.total - o.shippingCost} ₴ — ` +
    `ТТН вийшла б без наложки, і ${short} ₴ ніхто б не зібрав. Зніміть «оплачено» (тоді на пошті буде ${short} ₴) ` +
    `або, якщо клієнт сплатив усю суму, натисніть «Оплачено повністю».`;
}

/**
 * 19.12.2026 (аудит): повна оплата карткою (PREPAID / ONLINE), а замовлення ще НЕ оплачене — ТТН вийшла б без наложки,
 * і гроші за товар ніхто б не зібрав. Повертає, скільки ще не сплачено за товар (грн): сума − доставка − уже сплачене.
 * 0 — усе гаразд (наложка, «оплачено» або вже сплачено всю суму товарів). Наложку не чіпає (для неї — codPaidShortfall).
 */
export function prepaidUnpaid(o: Pick<OrderMoney, "isPaid" | "total" | "shippingCost" | "prepaidAmount"> & { paymentType: PaymentType | string }): number {
  if (o.paymentType === "COD" || o.isPaid) return 0;
  return Math.max(0, o.total - o.shippingCost - o.prepaidAmount);
}

/** Текст помилки для CRM / Telegram, коли prepaidUnpaid > 0. */
export function prepaidUnpaidMessage(unpaid: number): string {
  // ≤ 180 символів: бот показує у спливному вікні лише перші 190.
  return `Повна оплата, а замовлення ще не оплачене (до сплати ${unpaid} ₴) — ТТН вийшла б без наложки. ` +
    `Натисніть у CRM «Позначити оплаченим» або змініть оплату на «Накладений платіж».`;
}

export type PaymentState = "PAID" | "RECEIPT" | "AWAIT_PREPAY" | "PREPAY_OK" | "AWAIT_FULL" | "COD_LEGACY";

/**
 * Стан оплати замовлення (для підписів у CRM і Telegram). Оплату підтверджує лише менеджер
 * (isPaid / prepaidAmount) — чек від клієнта лише ставить «чек отримано — перевірити».
 */
export function paymentState(o: OrderMoney): { code: PaymentState; label: string } {
  if (o.isPaid) return { code: "PAID", label: "Оплачено" };
  const isCod = o.paymentType === "COD";
  if (isCod && o.prepayRequired > 0 && o.prepaidAmount >= o.prepayRequired) {
    const t = orderTerms(o);
    return { code: "PREPAY_OK", label: `Передоплату отримано · наложка ${t.cod} грн` };
  }
  if (o.receiptAt) return { code: "RECEIPT", label: "Чек отримано — перевірити" };
  if (isCod && o.prepayRequired > 0) return { code: "AWAIT_PREPAY", label: `Очікує передоплату ${o.prepayRequired} грн` };
  if (isCod) return { code: "COD_LEGACY", label: "Накладений платіж" };
  return { code: "AWAIT_FULL", label: `Очікує оплату ${Math.max(0, o.total - o.prepaidAmount)} грн` };
}

/** Блок умов — ДОСЛІВНО, як магазин пише в Instagram (sales-playbook). */
export const TERMS_BLOCK = [
  "✨ Умови оплати та доставки ✨",
  "",
  `1️⃣ Накладений платіж із мінімальною передоплатою ${PREPAY_MIN} грн (карткою онлайн)`,
  "2️⃣ Повна оплата карткою онлайн",
  "",
  "💡 Зверніть увагу:",
  `• При накладеному платежі «Нова пошта» стягує комісію: ${NP_COD_FEE_FIXED} грн + ${NP_COD_FEE_PERCENT}% від суми`,
  "• При повній оплаті комісії немає",
  "• Доставку оплачує покупець згідно з тарифами «Нової пошти»",
  "",
  "Ми цінуємо ваш вибір 💖",
  "",
  "Який спосіб буде зручніший саме для вас?",
].join("\n");

/** Обмін і брак — як відповідає магазин. */
export const EXCHANGE_TEXT =
  "Обмін протягом 14 днів, якщо товар не був у використанні (з доплатою різниці, якщо обираєте дорожчий). Брак чи пошкодження — обмін. Перед відправкою кожен товар перевіряємо.";

/** Опис для системного промпту ШІ-асистента. */
export function shopRulesText(): string {
  return [
    `Відправка з Одеси Новою Поштою по всій Україні (і за кордон через НП), ${SHIP_DAYS}.`,
    `Оплата: 1) накладений платіж із мінімальною передоплатою ${PREPAY_MIN} грн; 2) повна оплата. Платять ЛИШЕ карткою онлайн за посиланням monobank (Apple Pay / Google Pay / картка), яке надсилає сервер. Переказ на рахунок ФОП за реквізитами НЕ пропонуй.`,
    `При накладеному платежі «Нова пошта» стягує комісію ${NP_COD_FEE_FIXED} грн + ${NP_COD_FEE_PERCENT}% від суми; при повній оплаті комісії немає.`,
    `Доставку оплачує покупець за тарифами «Нової пошти» — вона НЕ входить у суму «До сплати».`,
    `Безкоштовна доставка — лише на повторне замовлення та для військових, і лише за рішенням менеджера (сам не обіцяй).`,
    `Знижок немає (опт від 10 шт, товар із дефектом — вирішує менеджер).`,
    `Бронювання кольору — передоплата ${PREPAY_MIN} грн карткою онлайн.`,
    `Обмін: ${EXCHANGE_TEXT}`,
    `Усі товари — оригінальні Stanley.`,
  ].join("\n");
}
