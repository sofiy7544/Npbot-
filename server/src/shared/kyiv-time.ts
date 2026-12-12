/** Дати й години за Києвом (Europe/Kyiv) без сторонніх бібліотек — з урахуванням переходу на літній час. */
export const KYIV_TZ = "Europe/Kyiv";
const DAY = 86_400_000;

/** Зсув Києва від UTC у мілісекундах для конкретного моменту (+2 год взимку, +3 влітку). */
export function kyivOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: KYIV_TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** «YYYY-MM-DD» за Києвом. */
export function kyivDate(at: Date = new Date()): string {
  return at.toLocaleDateString("sv-SE", { timeZone: KYIV_TZ });
}

/** Година (0–23) за Києвом. */
export function kyivHour(at: Date = new Date()): number {
  return Number(at.toLocaleString("en-US", { timeZone: KYIV_TZ, hour: "2-digit", hourCycle: "h23" }));
}

/** Момент (UTC) для «YYYY-MM-DD hh:mm» за Києвом. */
export function kyivTime(date: string, hour: number, minute = 0): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, hour, minute);
  let t = naive - kyivOffsetMs(new Date(naive));
  t = naive - kyivOffsetMs(new Date(t)); // уточнення біля переходу на літній/зимовий час
  return new Date(t);
}

/** Початок доби за Києвом. */
export function kyivMidnight(date: string): Date {
  return kyivTime(date, 0, 0);
}

/** Додати дні до «YYYY-MM-DD». */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY).toISOString().slice(0, 10);
}

/** Порядковий номер дня (для рівномірного розподілу постів по тижню). */
export function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / DAY);
}
