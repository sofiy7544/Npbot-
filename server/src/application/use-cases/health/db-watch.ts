/**
 * Нагляд за базою: якщо Postgres недоступна, замовлення з сайту не приймаються — адміни мають дізнатися одразу.
 * Правила (чисті, тестуються без бази):
 *  - тривога лише після FAIL_AFTER невдалих перевірок поспіль (короткий збій мережі — не привід будити людей);
 *  - одне повідомлення на один збій, без повторів, поки база лежить;
 *  - коли база повернулася — одне повідомлення «відновлено» з тривалістю збою.
 * Telegram не залежить від бази (адміни — з ADMIN_TG_IDS), тож повідомлення доходить, навіть коли база лежить.
 */
export const FAIL_AFTER = 2;

export type DbWatchState = { fails: number; downSince: number | null; alerted: boolean };
export type DbWatchEvent = { kind: "down"; since: number; error: string } | { kind: "up"; downMs: number } | null;

export const initialDbWatch = (): DbWatchState => ({ fails: 0, downSince: null, alerted: false });

export function dbWatchStep(s: DbWatchState, ok: boolean, now: number, error = ""): { state: DbWatchState; event: DbWatchEvent } {
  if (ok) {
    const event: DbWatchEvent = s.alerted && s.downSince != null ? { kind: "up", downMs: now - s.downSince } : null;
    return { state: initialDbWatch(), event };
  }
  const fails = s.fails + 1;
  const downSince = s.downSince ?? now;
  if (!s.alerted && fails >= FAIL_AFTER) return { state: { fails, downSince, alerted: true }, event: { kind: "down", since: downSince, error } };
  return { state: { fails, downSince, alerted: s.alerted }, event: null };
}

export function dbWatchText(e: Exclude<DbWatchEvent, null>): string {
  if (e.kind === "down")
    return "🔴 База даних CRM недоступна.\nЗамовлення з сайту й бота зараз НЕ приймаються. Перевірте Postgres у Railway.\n" +
      (e.error ? `Помилка: ${e.error.slice(0, 200)}` : "");
  const min = Math.max(1, Math.round(e.downMs / 60_000));
  return `🟢 База даних CRM знову працює (збій тривав ~${min} хв). Замовлення приймаються.`;
}
