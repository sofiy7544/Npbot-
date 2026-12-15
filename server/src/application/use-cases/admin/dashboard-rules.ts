/**
 * Головна панель (редизайн, крок 3): чисті правила періодів і порівняння. Без БД — тестується окремо.
 */

export const DASH_PERIODS = [1, 7, 30, 90] as const;
export type DashPeriod = (typeof DASH_PERIODS)[number];

const DAY = 86_400_000;
const HOUR = 3_600_000;

/**
 * Поточне вікно й попереднє, порівнянні «день у день» за київським календарем (як і графік).
 *   1  → сьогодні з 00:00 до зараз; порівняння — вчора з 00:00 до цього ж часу.
 *   N  → сьогодні + N−1 попередніх днів з 00:00; порівняння — те саме вікно на N днів раніше
 *        (теж до «цього ж часу», тож неповний сьогоднішній день не занижує поточний період).
 */
export function periodWindows(days: DashPeriod, now: Date, todayStart: Date) {
  const from = new Date(todayStart.getTime() - (days - 1) * DAY);
  const shift = days * DAY;
  return {
    cur: { from, to: now },
    prev: { from: new Date(from.getTime() - shift), to: new Date(now.getTime() - shift) },
  };
}

/**
 * Зміна у відсотках, округлена до цілого. null — порівнювати нема з чим (попереднє значення 0):
 * «+∞ %» вводить в оману, тож UI показує «раніше 0».
 */
export function deltaPct(cur: number, prev: number): number | null {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

/** Мітки кошиків для міні-графіків: години сьогодні (0…поточна) або дні (YYYY-MM-DD за Києвом). */
export function bucketKeys(days: DashPeriod, now: Date, todayStart: Date, tz = "Europe/Kyiv"): string[] {
  if (days === 1) {
    const hours = Math.floor((now.getTime() - todayStart.getTime()) / HOUR);
    return Array.from({ length: hours + 1 }, (_, h) => String(h).padStart(2, "0"));
  }
  const out: string[] = [];
  const first = todayStart.getTime() - (days - 1) * DAY;
  for (let i = 0; i < days; i++) out.push(new Date(first + i * DAY + 12 * HOUR).toLocaleDateString("sv-SE", { timeZone: tz }));
  return out;
}

/** Заповнює дірки нулями в порядку `keys`. */
export function fillSeries<T extends { k: string }>(keys: string[], rows: T[], zero: Omit<T, "k">): T[] {
  const by = new Map(rows.map((r) => [r.k, r]));
  return keys.map((k) => by.get(k) ?? ({ k, ...zero } as T));
}

export function avgCheck(sum: number, orders: number): number {
  return orders ? Math.round(sum / orders) : 0;
}
