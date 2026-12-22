/**
 * Щоденний звіт власнику в Telegram (особисті адмінів, не групи і не клієнти).
 * Чисті правила: коли надсилати і що в тексті. Дедуплікація — у DailyReportService (ключ у базі).
 */
import { kyivDate, kyivHour } from "../shared/kyiv-time.js";
import { esc } from "../shared/html.js";

/** Звіт іде з 21:00 до 23:59 за Києвом (вікно — щоб повторити спробу, якщо Telegram був недоступний). */
export const DAILY_REPORT_HOUR = 21;

/** День звіту («YYYY-MM-DD» за Києвом), якщо зараз вікно надсилання; інакше null. */
export function dailyReportDue(now: Date, hour = DAILY_REPORT_HOUR): string | null {
  return kyivHour(now) >= hour ? kyivDate(now) : null;
}

export const dailyReportKey = (day: string) => `report.daily:${day}`;

export type DailyReportData = {
  day: string;
  created: { n: number; sum: number };
  delivered: { n: number; sum: number };
  failed: number;
  attention: { newOrders: number; confirmedNoTtn: number; receipts: number; unreadDialogs: number };
  lowStock: Array<{ name: string; free: number }>;
  /**
   * Аудит 22.12.2026: що сталося вчора ПІСЛЯ вчорашнього звіту (він іде о 21:00 і рахує з півночі до відправки) —
   * ці замовлення раніше не потрапляли в жоден звіт. since — «ГГ:ХХ» за Києвом, з якого рахуємо.
   */
  lateYesterday?: { since: string; created: { n: number; sum: number }; delivered: { n: number; sum: number }; failed: number };
  /** Публікації автопілота за день (немає — рядка в звіті немає). */
  content?: { published: number; failed: number; awaiting: number; checkIssues: number };
};

const money = (n: number) => `${Math.round(n).toLocaleString("uk-UA").replace(/[\u00a0\u202f]/g, " ")} ₴`;

export function dailyReportText(d: DailyReportData, crmUrl?: string | null): string {
  const [y, m, dd] = d.day.split("-");
  const lines = [
    `📊 <b>Звіт за ${dd}.${m}.${y}</b>`,
    "",
    `🛒 Нових замовлень: <b>${d.created.n}</b> на ${money(d.created.sum)}`,
    `✅ Отримано клієнтами: <b>${d.delivered.n}</b> на ${money(d.delivered.sum)}`,
  ];
  if (d.failed) lines.push(`↩️ Відмов / повернень: <b>${d.failed}</b>`);
  const late = d.lateYesterday;
  if (late && (late.created.n || late.delivered.n || late.failed)) {
    const parts = [`нових <b>${late.created.n}</b> на ${money(late.created.sum)}`];
    if (late.delivered.n) parts.push(`отримано <b>${late.delivered.n}</b> на ${money(late.delivered.sum)}`);
    if (late.failed) parts.push(`відмов <b>${late.failed}</b>`);
    lines.push(`🌙 Учора після звіту (з ${esc(late.since)}): ${parts.join(" · ")}`);
  }
  const a = d.attention;
  const todo = [
    a.newOrders ? `• нових, не підтверджених: ${a.newOrders}` : "",
    a.confirmedNoTtn ? `• підтверджених без ТТН: ${a.confirmedNoTtn}` : "",
    a.receipts ? `• чеків на перевірку: ${a.receipts}` : "",
    a.unreadDialogs ? `• непрочитаних діалогів: ${a.unreadDialogs}` : "",
  ].filter(Boolean);
  lines.push("");
  if (todo.length) lines.push("⚠️ <b>Потребує дії</b>", ...todo);
  else lines.push("👌 Усе оброблено");
  const c = d.content;
  if (c && (c.published || c.failed || c.awaiting || c.checkIssues)) {
    const parts = [`вийшло <b>${c.published}</b>`];
    if (c.failed) parts.push(`не вийшло <b>${c.failed}</b>`);
    if (c.awaiting) parts.push(`чекають ✅ <b>${c.awaiting}</b>`);
    if (c.checkIssues) parts.push(`з розбіжністю після виходу <b>${c.checkIssues}</b>`);
    lines.push("", `📣 Публікації: ${parts.join(" · ")}`);
  }
  if (d.lowStock.length) {
    lines.push("", "📦 <b>Закінчується</b>");
    for (const p of d.lowStock.slice(0, 8)) lines.push(`• ${esc(p.name)} — вільно ${p.free} шт`);
    if (d.lowStock.length > 8) lines.push(`• …і ще ${d.lowStock.length - 8}`);
  }
  if (crmUrl) lines.push("", `CRM: ${esc(crmUrl.replace(/\/+$/, ""))}/crm`);
  return lines.join("\n");
}
