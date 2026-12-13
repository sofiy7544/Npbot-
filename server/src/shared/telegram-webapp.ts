/**
 * Етап 12: перевірка даних Telegram Mini App (WebApp) за документацією Telegram:
 *   https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 *
 *   data_check_string = усі поля, крім hash, «key=value», відсортовані за ключем, через \n
 *   secret_key        = HMAC_SHA256(key = "WebAppData", message = <токен бота>)
 *   hash              = hex(HMAC_SHA256(key = secret_key, message = data_check_string))
 *
 * Тим самим способом підписано й номер, яким користувач поділився кнопкою WebApp.requestContact
 * (рядок «contact=…&auth_date=…&hash=…»), тож його теж можна перевірити.
 *
 * Чиста функція: без мережі й бази; час — параметром (для тестів).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type WebAppUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
};

export type WebAppData = {
  user: WebAppUser | null;
  authDate: Date;
  /** Усі поля рядка (без hash), напр. query_id, start_param, contact. */
  fields: Record<string, string>;
};

export type WebAppCheck = { ok: true; value: WebAppData } | { ok: false; reason: "empty" | "no_hash" | "bad_hash" | "no_auth_date" | "expired" | "future" | "no_token" };

/** Скільки живуть дані Mini App: добу (після цього клієнт просто перевідкриває магазин). */
export const WEBAPP_MAX_AGE_SEC = 24 * 60 * 60;

export function signWebAppData(fields: Record<string, string>, botToken: string): string {
  const dcs = Object.keys(fields)
    .filter((k) => k !== "hash")
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  return createHmac("sha256", secret).update(dcs).digest("hex");
}

export function verifyWebAppData(
  raw: string | null | undefined,
  botToken: string,
  opts: { maxAgeSec?: number; now?: Date } = {},
): WebAppCheck {
  if (!botToken) return { ok: false, reason: "no_token" };
  const s = String(raw ?? "").trim();
  if (!s) return { ok: false, reason: "empty" };
  const params = new URLSearchParams(s);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, reason: "no_hash" };
  const fields: Record<string, string> = {};
  for (const [k, v] of params) if (k !== "hash") fields[k] = v;

  const expected = Buffer.from(signWebAppData(fields, botToken), "hex");
  const given = Buffer.from(hash.toLowerCase(), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "bad_hash" };

  const authSec = Number(fields.auth_date);
  if (!Number.isFinite(authSec) || authSec <= 0) return { ok: false, reason: "no_auth_date" };
  const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (authSec - nowSec > 300) return { ok: false, reason: "future" };
  if (nowSec - authSec > (opts.maxAgeSec ?? WEBAPP_MAX_AGE_SEC)) return { ok: false, reason: "expired" };

  let user: WebAppUser | null = null;
  if (fields.user) {
    try {
      const u = JSON.parse(fields.user) as WebAppUser;
      if (u && Number.isSafeInteger(u.id) && u.id > 0) user = u;
    } catch {
      user = null;
    }
  }
  return { ok: true, value: { user, authDate: new Date(authSec * 1000), fields } };
}

/** Номер із підписаної відповіді requestContact. null — немає / не того користувача. */
export function verifiedContactPhone(
  raw: string | null | undefined,
  botToken: string,
  userId: number,
  opts: { maxAgeSec?: number; now?: Date } = {},
): string | null {
  const r = verifyWebAppData(raw, botToken, opts);
  if (!r.ok || !r.value.fields.contact) return null;
  try {
    const c = JSON.parse(r.value.fields.contact) as { user_id?: number; phone_number?: string };
    if (c.user_id !== userId || !c.phone_number) return null;
    return String(c.phone_number);
  } catch {
    return null;
  }
}
