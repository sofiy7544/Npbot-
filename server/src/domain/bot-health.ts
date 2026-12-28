/**
 * 28.12.2026: чи працює Telegram-бот — для попередження на «Огляді» в CRM.
 * Сповіщення самого магазину йдуть у той самий Telegram, тож про такий збій власник інакше не дізнається.
 */

/** Коротші паузи — звичайні: викладка, зміна токена, поодинокий збій мережі. */
export const BOT_SILENT_MS = 3 * 60_000;

export const BOT_NO_LINK = "Немає зв'язку з Telegram — сервер сам пробує ще раз";

export type BotOutage = { since: string; minutes: number };

/**
 * wanted — токен задано й бота не вимкнено; silentSince — відколи немає зв'язку з Telegram
 * (бот не запустився або запит повідомлень не проходить), null — зв'язок є.
 */
export function botOutage(s: { wanted: boolean; silentSince: string | null }, now: number): BotOutage | null {
  if (!s.wanted || !s.silentSince) return null;
  const ms = now - Date.parse(s.silentSince);
  if (!(ms >= BOT_SILENT_MS)) return null;
  return { since: s.silentSince, minutes: Math.floor(ms / 60_000) };
}
