/**
 * Етап 9: інвентаризація — чисті функції (розбір відповідей, підсумок, час щомісячного запиту, куди слати).
 */
import { kyivDate, kyivHour } from "../../../shared/kyiv-time.js";

export const MONTHLY_DAY = 1;
export const MONTHLY_HOUR = 10;

/** "2026-12" — якщо зараз 1-ше число після 10:00 за Києвом (час щомісячного запиту), інакше null. */
export function monthlyPeriodDue(now: Date): string | null {
  const day = kyivDate(now); // YYYY-MM-DD
  if (Number(day.slice(8, 10)) !== MONTHLY_DAY || kyivHour(now) < MONTHLY_HOUR) return null;
  return day.slice(0, 7);
}

export const monthlyKey = (period: string) => `monthly:${period}`;

export type CountEntry = { sku: string; counted: number };
export type ParsedCounts = { entries: CountEntry[]; unknown: string[]; bad: string[] };

const LINE = /^\s*[•\-*]?\s*([a-z0-9][a-z0-9._\-]*?)(?:\s*[:=–—-]\s*|\s+)(\d{1,6})\s*(?:шт\.?|pcs\.?|од\.?)?\s*$/i;

/**
 * Розбирає відповідь на запит інвентаризації: "q40-cream 5", "q40-cream: 5", "q40-cream - 5", "q40-cream=5".
 * Рядки або «;» / «,». Артикул без урахування регістру; невідомий артикул — у unknown, нерозібраний рядок — у bad.
 * Повтор артикулу — діє останнє значення.
 */
export function parseCountLines(text: string, skus: readonly string[]): ParsedCounts {
  const bySku = new Map(skus.map((s) => [s.toLowerCase(), s]));
  const found = new Map<string, number>();
  const unknown: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[\n;,]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(LINE);
    if (!m) {
      bad.push(line);
      continue;
    }
    const sku = bySku.get(m[1]!.toLowerCase());
    if (!sku) {
      unknown.push(m[1]!);
      continue;
    }
    found.set(sku, Number(m[2]));
  }
  return { entries: [...found].map(([sku, counted]) => ({ sku, counted })), unknown, bad };
}

/** «готово», «закрити», «done» — закрити інвентаризацію з бота. */
export function isCloseCommand(text: string): boolean {
  return /^\s*(готово|закрити|закрий|завершити|done|finish|close)\s*[.!]?\s*$/i.test(text);
}

export type LineLite = { sku: string; name: string; price: number; expected: number | null; counted: number | null };

export type InventoryReport = {
  total: number;
  counted: number;
  uncounted: number;
  matched: number;
  plus: number;
  minus: number;
  /** Сума розбіжностей у штуках (+ надлишок, − нестача). */
  diffUnits: number;
  /** Те саме у гривнях за ціною товару. */
  diffValue: number;
  /** Товари, для яких облік ще не вівся (expected = null) — після закриття залишок = пораховано. */
  newlyTracked: number;
  diffs: Array<{ sku: string; name: string; expected: number | null; counted: number; diff: number }>;
};

/** Різниця для рядка: пораховано − очікувано (облік не вівся → як від 0). null — не пораховано. */
export function lineDiff(l: Pick<LineLite, "expected" | "counted">): number | null {
  if (l.counted == null) return null;
  return l.counted - (l.expected ?? 0);
}

export function inventoryReport(lines: readonly LineLite[]): InventoryReport {
  const r: InventoryReport = { total: lines.length, counted: 0, uncounted: 0, matched: 0, plus: 0, minus: 0, diffUnits: 0, diffValue: 0, newlyTracked: 0, diffs: [] };
  for (const l of lines) {
    const d = lineDiff(l);
    if (d == null) {
      r.uncounted++;
      continue;
    }
    r.counted++;
    if (l.expected == null) r.newlyTracked++;
    if (d === 0) r.matched++;
    else {
      if (d > 0) r.plus++;
      else r.minus++;
      r.diffUnits += d;
      r.diffValue += d * l.price;
      r.diffs.push({ sku: l.sku, name: l.name, expected: l.expected, counted: l.counted!, diff: d });
    }
  }
  r.diffs.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  return r;
}

/**
 * Куди слати щомісячний запит. Група ПОСТАВКИ — лише якщо власник увімкнув опцію І сам перевів чат у ACTIVE.
 * У будь-якому іншому разі (OBSERVE / OFF / чат не знайдено) — особисті адмінам.
 */
export function suppliesTarget(optionOn: boolean, chatMode: string | null): "group" | "dm" {
  return optionOn && chatMode === "ACTIVE" ? "group" : "dm";
}

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Текст запиту: список залишків + як відповісти. */
export function requestText(period: string, lines: readonly LineLite[], crmUrl: string | null): string {
  const rows = lines.map((l) => `<code>${esc(l.sku)}</code> — ${esc(l.name)}: ${l.expected == null ? "не вівся" : `${l.expected} шт`}`);
  return [
    `📦 <b>Інвентаризація ${esc(period)}</b>`,
    `Порахуйте, будь ласка, скільки ФІЗИЧНО на складі (разом із відкладеним під замовлення). У системі зараз:`,
    "",
    ...rows,
    "",
    `Відповідайте сюди рядками «артикул кількість», напр.:\n<code>${esc(lines[0]?.sku ?? "q40-cream")} 5</code>`,
    `Можна частинами. Коли все — напишіть «готово». ${crmUrl ? `Або внесіть у CRM: ${esc(crmUrl)}` : "Або внесіть у CRM → Товари → Інвентаризація."}`,
  ].join("\n");
}

export function reportText(period: string, r: InventoryReport, crmUrl: string | null): string {
  const money = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString("uk-UA")} ₴`;
  const top = r.diffs.slice(0, 25).map((d) => `${d.diff > 0 ? "➕" : "➖"} <code>${esc(d.sku)}</code> ${esc(d.name)}: було ${d.expected ?? "—"}, пораховано ${d.counted} (${d.diff > 0 ? "+" : ""}${d.diff})`);
  return [
    `✅ <b>Інвентаризацію ${esc(period)} закрито</b>`,
    `Пораховано ${r.counted} з ${r.total}; збіглось ${r.matched}; надлишок ${r.plus}; нестача ${r.minus}.`,
    `Різниця: ${r.diffUnits > 0 ? "+" : ""}${r.diffUnits} шт (${money(r.diffValue)}).`,
    ...(top.length ? ["", ...top] : []),
    r.diffs.length > top.length ? `…і ще ${r.diffs.length - top.length}` : "",
    r.uncounted ? `\nНе пораховано: ${r.uncounted} (залишок не змінено).` : "",
    crmUrl ? `\nЗвіт: ${esc(crmUrl)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
