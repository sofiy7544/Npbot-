/**
 * 26.12.2026: підписана мітка замовлення з сайту. Її отримує лише браузер, що оформив замовлення, — і лише з нею можна
 * (1) прив'язати замовлення до свого Telegram (t.me/<бот>?start=<мітка>), (2) ще раз попросити посилання на оплату.
 * Сам номер замовлення цього не дає: номери йдуть підряд, їх легко вгадати.
 * Payload /start: A–Z a–z 0–9 _ - і до 64 символів.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const sign = (id: string, key: string) => createHmac("sha256", key).update(`site-order:${id}`).digest("base64url").slice(0, 24);

/** null — ключа на сервері немає: мітки не видаємо. */
export function siteOrderToken(orderId: bigint, key: string): string | null {
  return key ? `ord_${orderId}_${sign(String(orderId), key)}` : null;
}

export function parseSiteOrderToken(token: string | null | undefined, key: string): bigint | null {
  const m = /^ord_(\d{1,18})_([A-Za-z0-9_-]{24})$/.exec(String(token ?? "").trim());
  if (!m || !key) return null;
  return timingSafeEqual(Buffer.from(m[2]!), Buffer.from(sign(m[1]!, key))) ? BigInt(m[1]!) : null;
}
