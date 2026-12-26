/**
 * 19.12.2026 (власник): підтверджена банком оплата — як її записати в замовлення. Однаково для ВСІХ каналів
 * (сайт, Mini App, бот, Instagram / CRM) і для обох джерел: посилання Mono (еквайринг, після confirmPaid) і
 * переказ на рахунок ФОП, знайдений у виписці monobank.
 *
 *  - оплату ДОДАЄМО до вже внесеного (prepaidAmount);
 *  - наложка: «оплачено» (isPaid) — лише коли сплачено всю суму товарів (total − shippingCost; правило SB-1028),
 *    інакше записуємо передоплату;
 *  - повна оплата: «оплачено», коли сплачено ≥ суми товарів;
 *  - сума мусить «закрити крок»: наложка — передоплату (prepayRequired або стандартні 200 ₴ / вся сума, якщо дешевше),
 *    а якщо передоплату вже внесено — усю решту; повна оплата — усю суму товарів. Менше — нічого не записуємо
 *    (менеджер звіряє: можливо, клієнт доплатить);
 *  - нічого вже не винні / скасоване / оплачене — не записуємо.
 * Статус тут не змінюється: автопідтвердження лише для замовлень із сайту (OrderService.update, site-payment.ts).
 * Чиста функція без бази.
 */
import { PREPAY_MIN } from "./shop-rules.js";

export type IncomingPaymentView = {
  paymentType: string;
  total: number;
  shippingCost: number;
  prepaidAmount: number;
  prepayRequired: number;
  isPaid: boolean;
  status: string;
};

export type IncomingPaymentPlan =
  | { ok: true; patch: { isPaid: true; prepaidAmount?: number } | { prepaidAmount: number }; paidTotal: number; overpaid: number }
  | { ok: false; reason: "cancelled" | "already_paid" | "nothing_due" | "amount" | "short"; need: number };

/** Сума товарів (без доставки), грн. */
export function goodsSum(o: Pick<IncomingPaymentView, "total" | "shippingCost">): number {
  return Math.max(0, Math.round(o.total - o.shippingCost));
}

/** Передоплата, яку чекаємо для наложки (старі замовлення без prepayRequired — 200 ₴, але не більше суми товарів). */
/**
 * Аудит 22.12.2026: оплата прийшла, коли ТТН уже створена. Якщо накладений платіж у ТТН більший, ніж клієнт ще
 * винен після цієї оплати, на пошті з нього візьмуть зайве. Повертає цю зайву суму (грн) або 0.
 * paidTotal — скільки сплачено за товари разом із цією оплатою; ttnCod — накладений платіж у живій ТТН.
 */
export function codOverchargeAfterPayment(o: Pick<IncomingPaymentView, "total" | "shippingCost">, paidTotal: number, ttnCod: number | null | undefined): number {
  if (!ttnCod || ttnCod <= 0) return 0;
  const stillOwed = Math.max(0, goodsSum(o) - Math.max(0, paidTotal));
  return Math.max(0, ttnCod - stillOwed);
}

export function codPrepayNeed(o: Pick<IncomingPaymentView, "total" | "shippingCost" | "prepayRequired">): number {
  const goods = goodsSum(o);
  return Math.min(goods, o.prepayRequired > 0 ? o.prepayRequired : Math.min(PREPAY_MIN, goods));
}

/**
 * Які суми клієнт може переказати «рівно за рахунком» зараз (грн, без повторів, > 0):
 *   наложка без передоплати — [передоплата, уся сума товарів]; передоплату внесено — [решта товарів];
 *   повна оплата — [товари − внесене] (і [сума − внесене], якщо в сумі є доставка — старі замовлення).
 */
export function exactDueAmounts(o: IncomingPaymentView): number[] {
  if (o.isPaid || o.status === "CANCELLED") return [];
  const goods = goodsSum(o);
  const paid = Math.max(0, Math.round(o.prepaidAmount));
  const out: number[] = [];
  if (o.paymentType === "COD") {
    const need = codPrepayNeed(o);
    if (paid < need) out.push(need - paid);
    out.push(goods - paid);
  } else {
    out.push(goods - paid, Math.max(0, Math.round(o.total)) - paid);
  }
  return [...new Set(out.filter((x) => x > 0))];
}

/** Як записати підтверджену оплату amountUah (гривні) у замовлення. */
export function incomingPaymentPlan(o: IncomingPaymentView, amountUah: number): IncomingPaymentPlan {
  if (o.status === "CANCELLED") return { ok: false, reason: "cancelled", need: 0 };
  if (o.isPaid) return { ok: false, reason: "already_paid", need: 0 };
  const goods = goodsSum(o);
  const paid0 = Math.max(0, Math.round(o.prepaidAmount));
  if (goods <= 0 || paid0 >= goods) return { ok: false, reason: "nothing_due", need: 0 };
  const amount = Math.round(amountUah);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: "amount", need: 0 };
  const cod = o.paymentType === "COD";
  // Крок, який ця оплата мусить закрити.
  const prepay = cod ? codPrepayNeed(o) : goods;
  const stepTarget = cod && paid0 < prepay ? prepay : goods;
  const paid = paid0 + amount;
  if (paid < stepTarget) return { ok: false, reason: "short", need: stepTarget - paid0 };
  if (paid >= goods) {
    return { ok: true, patch: cod || paid0 > 0 ? { isPaid: true, prepaidAmount: goods } : { isPaid: true }, paidTotal: paid, overpaid: paid - goods };
  }
  return { ok: true, patch: { prepaidAmount: paid }, paidTotal: paid, overpaid: 0 };
}
