/** Щоденний звіт: коли надсилати і що в тексті. Запуск: npx tsx src/domain/daily-report.test.ts */
import { dailyReportDue, dailyReportKey, dailyReportText } from "./daily-report.js";

let ok = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
}

// Київ узимку UTC+2: 18:59 UTC = 20:59 Київ (ще ні), 19:00 UTC = 21:00 Київ (так).
check("20:59 Київ — ще не час", dailyReportDue(new Date("2026-12-15T18:59:00Z")) === null);
check("21:00 Київ — день звіту", dailyReportDue(new Date("2026-12-15T19:00:00Z")) === "2026-12-15");
check("23:59 Київ — той самий день", dailyReportDue(new Date("2026-12-15T21:59:00Z")) === "2026-12-15");
check("00:10 Київ — новий день, ще не час", dailyReportDue(new Date("2026-12-15T22:10:00Z")) === null);
// Літо UTC+3: 18:00 UTC = 21:00 Київ.
check("літо 21:00 Київ", dailyReportDue(new Date("2026-07-01T18:00:00Z")) === "2026-07-01");
check("літо 20:59 Київ", dailyReportDue(new Date("2026-07-01T17:59:00Z")) === null);
check("ключ", dailyReportKey("2026-12-15") === "report.daily:2026-12-15");

const base = {
  day: "2026-12-15",
  created: { n: 3, sum: 5997 },
  delivered: { n: 1, sum: 1999 },
  failed: 0,
  attention: { newOrders: 2, confirmedNoTtn: 1, receipts: 0, unreadDialogs: 0 },
  lowStock: [{ name: "Quencher <40oz>", free: 1 }],
};
const t = dailyReportText(base, "https://hub.example/");
check("дата", t.includes("Звіт за 15.12.2026"), t);
check("нові замовлення і сума", t.includes("<b>3</b> на 5 997 ₴"), t);
check("отримано", t.includes("<b>1</b> на 1 999 ₴"), t);
check("без відмов — рядка немає", !t.includes("Відмов"));
check("потребує дії", t.includes("нових, не підтверджених: 2") && t.includes("без ТТН: 1"));
check("нулі не показуються", !t.includes("чеків") && !t.includes("діалогів"));
check("HTML екранується", t.includes("Quencher &lt;40oz&gt;"), t);
check("посилання на CRM без подвійного слеша", t.includes("https://hub.example/crm") && !t.includes("//crm"));

const clean = dailyReportText({ ...base, failed: 2, attention: { newOrders: 0, confirmedNoTtn: 0, receipts: 0, unreadDialogs: 0 }, lowStock: [] });
check("усе оброблено", clean.includes("Усе оброблено"));
check("відмови показуються", clean.includes("Відмов / повернень: <b>2</b>"));
check("без залишків — блоку немає", !clean.includes("Закінчується"));
check("без адреси — без посилання", !clean.includes("CRM:"));

const many = dailyReportText({ ...base, lowStock: Array.from({ length: 11 }, (_, i) => ({ name: "P" + i, free: i })) });
check("не більше 8 товарів + «і ще»", many.includes("• P7 —") && !many.includes("• P8 —") && many.includes("і ще 3"));

// Аудит 22.12.2026: замовлення після вчорашнього звіту (21:00–00:00) — окремим рядком.
const late = dailyReportText({ ...base, lateYesterday: { since: "21:00", created: { n: 2, sum: 4400 }, delivered: { n: 1, sum: 2200 }, failed: 1 } });
check("учора після звіту: нові", late.includes("Учора після звіту (з 21:00)") && late.includes("нових <b>2</b> на 4 400 ₴"), late);
check("учора після звіту: отримано й відмови", late.includes("отримано <b>1</b> на 2 200 ₴") && late.includes("відмов <b>1</b>"), late);
check("цифри дня не змінились", late.includes("Нових замовлень: <b>3</b> на 5 997 ₴"), late);
const lateEmpty = dailyReportText({ ...base, lateYesterday: { since: "21:00", created: { n: 0, sum: 0 }, delivered: { n: 0, sum: 0 }, failed: 0 } });
check("учора після звіту нічого не було — рядка немає", !lateEmpty.includes("Учора після звіту"));
check("без поля — рядка немає", !t.includes("Учора після звіту"));

console.log(`daily-report: ${ok} passed, ${fail} failed`);
if (fail) process.exit(1);
