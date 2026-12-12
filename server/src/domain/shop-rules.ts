/**
 * Правила магазину, які сайт уже показує покупцям (docs/shop.html, checkout):
 *   - доставка НП: відділення / поштомат 80 ₴, кур'єр 120 ₴, безкоштовно від 5000 ₴;
 *   - комісія накладеного платежу 20 ₴.
 * ІІ-асистент рахує замовлення з соцмереж за тими самими правилами, щоб сума
 * збігалася з сайтом. Змінили ціни доставки на сайті — змініть і тут.
 */
import type { DeliveryType, PaymentType } from "@prisma/client";

export const FREE_SHIPPING_FROM = 5000;
export const COD_FEE = 20;
const SHIPPING: Record<DeliveryType, number> = {
  NP_BRANCH: 80,
  NP_POSTOMAT: 80,
  NP_COURIER: 120,
};

export function shippingCost(delivery: DeliveryType, goodsTotal: number): number {
  return goodsTotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING[delivery];
}

export function codFee(payment: PaymentType): number {
  return payment === "COD" ? COD_FEE : 0;
}

/** Короткий опис для системного промпту ІІ-асистента. */
export function shopRulesText(): string {
  return [
    `Доставка Новою Поштою по всій Україні, відправка 1–2 дні.`,
    `Вартість доставки: відділення або поштомат — ${SHIPPING.NP_BRANCH} ₴, кур'єр — ${SHIPPING.NP_COURIER} ₴; від ${FREE_SHIPPING_FROM} ₴ доставка безкоштовна.`,
    `Оплата: накладений платіж (+${COD_FEE} ₴ комісія) або передоплата на картку / за рахунком.`,
    `Повернення — 14 днів.`,
    `Усі товари — оригінальні Stanley.`,
  ].join("\n");
}
