/** Run: npx tsx src/domain/np-document.test.ts */
import { npDate, npDescription, npRecipientName } from "./np-document.js";

let passed = 0;
let failed = 0;
function eq(actual: unknown, expected: unknown, label: string) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.log(`❌ ${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}
const name = (s: string) => {
  const r = npRecipientName(s);
  return r.ok ? r.value : `ERR`;
};

// ПІБ — одним рядком (раніше в RecipientName ішло лише ім'я → «RecipientName incorrect»)
eq(name("Іванова Олена Петрівна"), "Іванова Олена Петрівна", "full name kept as one string");
eq(name("  Коваль   Марія "), "Коваль Марія", "spaces collapsed");
eq(name("Мар’яненко Мар`яна"), "Мар'яненко Мар'яна", "apostrophes normalised");
eq(name("Петренко-Шевчук Анна"), "Петренко-Шевчук Анна", "double surname with hyphen");
eq(name("Бойко Тарас 😊"), "Бойко Тарас", "emoji dropped");
eq(name("Тарас"), "ERR", "one word → clear error");
eq(name(""), "ERR", "empty → error");
eq(name("Коваль Марія Іванівна Друга"), "Коваль Марія Іванівна", "at most 3 words");

// Дата — за Києвом (23:30 UTC 15.12 = 01:30 16.12 у Києві)
eq(npDate(new Date("2026-12-15T23:30:00Z")), "16.12.2026", "after Kyiv midnight → Kyiv date, not UTC");
eq(npDate(new Date("2026-12-15T12:00:00Z")), "15.12.2026", "daytime");
eq(npDate(new Date("2026-07-15T21:30:00Z")), "16.07.2026", "summer time (UTC+3)");

// Опис — без «·» та інших спецсимволів
eq(npDescription("Stanley Quencher H2.0 FlowState 40oz · Lilac", "Термокухоль"), "Stanley Quencher H2.0 FlowState 40oz, Lilac", "middle dot → comma");
eq(npDescription("Кухоль ★ «Rose» | 2 шт", "Термокухоль"), "Кухоль Rose, 2 шт", "symbols removed");
eq(npDescription("· ·", "Термокухоль"), "Термокухоль", "nothing left → fallback");
eq(npDescription("x".repeat(150), "Термокухоль").length, 100, "max 100 chars");

console.log(`${failed === 0 ? "✅" : "❌"} np-document: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
