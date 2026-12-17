/**
 * Поля експрес-накладної Нової Пошти (InternetDocument.save) — чисті функції, без I/O.
 *
 * 18.12.2026: ТТН не створювались — НП відповідала:
 *  - «RecipientName incorrect; Recipient counterparty person creation problem» — ми слали в RecipientName лише
 *    ім'я, а прізвище в окреме поле LastName, якого цей спосіб (NewAddress = 1) не читає. Тепер — ПІБ одним рядком;
 *  - «DateTime cannot be less then now» — дату рахували за UTC (сервер Railway), тож з 00:00 до 02:00/03:00
 *    за Києвом ішла вчорашня дата. Тепер — дата за Києвом;
 *  - «Description is not valid» — у назвах товарів є «·» тощо. Тепер — лише літери, цифри й прості розділові знаки.
 */

/** ПІБ отримувача для НП: «Прізвище Ім'я [По батькові]». Помилка — людською мовою для менеджера. */
export function npRecipientName(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const words = raw
    .replace(/[ʼ’‘`´]/g, "'")
    .replace(/[^\p{L}'\-\s]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^['-]+|['-]+$/g, ""))
    .filter(Boolean);
  if (words.length < 2) {
    return { ok: false, error: "Для ТТН потрібні прізвище та ім'я отримувача (зараз вказано лише одне слово). Виправте ім'я в замовленні." };
  }
  return { ok: true, value: words.slice(0, 3).join(" ").slice(0, 100) };
}

/** Дата відправки «дд.мм.рррр» за київським часом (НП відхиляє дату, меншу за сьогоднішню). */
export function npDate(now: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(now);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("day")}.${get("month")}.${get("year")}`;
}

/** Опис відправлення: без спецсимволів («·», «|», емодзі…), до 100 знаків; порожньо — запасний опис. */
export function npDescription(raw: string, fallback: string): string {
  const clean = raw
    .replace(/[·•|;]+/g, ",")
    .replace(/[^\p{L}\p{N}\s.,()'"\-+/]/gu, " ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/(,\s*)+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .slice(0, 100)
    .trim();
  return clean || fallback;
}
