/**
 * 18.12.2026 (рішення власника, тест SB-1031): замовлення З САЙТУ — спершу оплата, потім підтвердження й ТТН.
 * Лише замовлення, оформлені САМИМ клієнтом у кошику сайту (externalId "site:…"; джерело-атрибуція може бути й
 * INSTAGRAM — прийшов із реклами, а купив на сайті), і не «Передзвоніть» (callback). Mini App у Telegram має
 * externalId "tg:…", діалоги бота / Instagram — "conv-…" / CRM — "crm:…": у них свої правила (notes/site-payment-first.md).
 *
 *  - наложка: достатньо передоплати (200 ₴ або вся сума, якщо товар дешевший) або «оплачено»;
 *  - повна оплата: «оплачено» (або внесено всю суму товарів).
 * Чисті функції без бази.
 */
import { prepayRequired } from "./shop-rules.js";

export type SitePayView = {
  externalId: string | null;
  callback?: boolean | null;
  paymentType: string;
  total: number;
  shippingCost: number;
  prepaidAmount: number;
  prepayRequired: number;
  isPaid: boolean;
};

/** Чи діє правило «спершу оплата» для цього замовлення. */
export function sitePaymentApplies(o: Pick<SitePayView, "externalId" | "callback">): boolean {
  return isSiteCheckout(o.externalId) && !o.callback;
}

/** Замовлення з кошика сайту (не Mini App, не діалог, не CRM). */
export function isSiteCheckout(externalId: string | null | undefined): boolean {
  return String(externalId ?? "").startsWith("site:");
}

/** Скільки клієнт має сплатити ДО підтвердження (грн). */
export function sitePaymentDue(o: SitePayView): number {
  const goods = Math.max(0, o.total - o.shippingCost);
  if (o.paymentType === "COD") return Math.max(o.prepayRequired, prepayRequired("COD", goods)) || Math.min(200, goods);
  return goods;
}

/** Оплату (передоплату) отримано — замовлення з сайту можна підтверджувати. Для інших каналів завжди true. */
export function sitePaymentOk(o: SitePayView): boolean {
  if (!sitePaymentApplies(o)) return true;
  if (o.isPaid) return true;
  return o.prepaidAmount >= sitePaymentDue(o);
}

export function sitePaymentWaitLabel(o: SitePayView): string {
  const due = sitePaymentDue(o);
  return o.paymentType === "COD" ? `Чекає передоплату ${due} грн` : `Чекає оплату ${due} грн`;
}

/** Пояснення для менеджера, чому дію не виконано. what — «підтвердити» / «створити ТТН» / «позначити відправленим». */
export function sitePaymentMessage(o: SitePayView, what: string): string {
  const due = sitePaymentDue(o);
  const pay = o.paymentType === "COD" ? `передоплату ${due} ₴` : `оплату ${due} ₴`;
  return (
    `Замовлення з сайту ще не оплачене — ${what} можна лише після оплати. ` +
    `Оплата карткою за посиланням monobank підтвердить замовлення сама; якщо оплату отримано інакше — звірте її й натисніть ` +
    `${o.paymentType === "COD" ? "«Передоплату отримано»" : "«Позначити оплаченим»"} (чекаємо ${pay}).`
  );
}

/**
 * 18.12.2026 (тест SB-1031: сайт прийняв +380 67 000 0000): очевидно вигаданий номер — 7 останніх цифр однакові
 * (000 00 00, 111 11 11 …). Послідовності на кшталт 123 45 67 НЕ відсікаємо: такі номери реально існують.
 */
export function sitePhoneLooksFake(phone: string): boolean {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length < 9) return false;
  return /^(\d)\1{6}$/.test(d.slice(-7));
}

export const SITE_FAKE_PHONE_MESSAGE = "Перевірте номер телефону — схоже, він вигаданий. На нього прийде SMS від Нової Пошти з номером ТТН.";
