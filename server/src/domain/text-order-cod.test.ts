/**
 * Накладений платіж із тексту замовлення (ТТН «з тексту»). Аудит 22.12.2026.
 * Запуск: npx tsx src/domain/text-order-cod.test.ts
 */
import { codFromOrderText, stripPhones } from "./text-order-cod.js";

let ok = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
}
const cod = (text: string, cost: number | null = null) => codFromOrderText(text, cost);

// Слово про наложку + число поруч — саме це число.
for (const [text, want] of [
  ["наложка 2800", 2800],
  ["НАЛОЖКА 2800", 2800],
  ["2800 наложка", 2800],
  ["наложений платіж 2400", 2400],
  ["накладений платіж 1999 грн", 1999],
  ["оплата при отриманні 2500", 2500],
  ["cod 2100", 2100],
  ["Опл 2200", 2200],
  ["нал 1800", 1800],
] as const) {
  const r = cod(text);
  check(`«${text}» → ${want}`, r.amount === want && !r.missing, r);
}

// Наложки немає.
for (const text of ["Сума: 1500", "оплачено", "2800 грн", "сума 2800", "без наложки, оплачено карткою", "оплата карткою", "не наложка, оплачено 2800", ""]) {
  const r = cod(text, 2800);
  check(`«${text}» → без наложки`, r.amount === null && !r.missing, r);
}

// «опл N» поруч зі словами про вже зроблену оплату — не наложка.
check("«оплачено онлайн, опл 2800» → без наложки", cod("оплачено онлайн, опл 2800").amount === null);

// Передоплата не стає наложкою.
const both = cod("передоплата 200, наложка 1600");
check("«передоплата 200, наложка 1600» → 1600", both.amount === 1600, both);
const calc = cod("ціна 2800, передоплата 200, наложка", 2800);
check("«ціна 2800, передоплата 200, наложка» → 2600 + примітка", calc.amount === 2600 && !!calc.note && calc.note.includes("2800") && calc.note.includes("200"), calc);
const whole = cod("наложка", 1500);
check("«наложка» без числа, є сума → уся сума", whole.amount === 1500 && !whole.missing, whole);

// Номер відділення поруч зі словом «наложка» — не сума.
for (const text of ["Київ 70\nналожка", "Київ 70 наложка", "НП 112\nнакладений платіж", "поштомат 5123 наложка"]) {
  const r = cod(text);
  check(`«${text.replace(/\n/g, " / ")}» → номер відділення не стає сумою`, r.amount === null && r.missing, r);
}
for (const [text, want] of [["2800 грн наложка", 2800], ["Київ 70, 2800 наложкою", 2800], ["Київ 70 2800грн наложкою", 2800], ["наложка\n2800", 2800]] as const) {
  const r = cod(text, text.includes("\n") ? 2800 : null);
  check(`«${text.replace(/\n/g, " / ")}» → ${want}`, r.amount === want && !r.missing, r);
}

// Слово є, суми немає ніде — ТТН створювати не можна.
const miss = cod("наложка");
check("«наложка» без суми → missing", miss.amount === null && miss.missing, miss);

// Телефон не дає ні суми, ні наложки.
check("stripPhones прибирає номер", !/\d{5,}/.test(stripPhones("тел 0670000001, сума 1500")) && stripPhones("сума 1500").includes("1500"));
check("stripPhones: +38 050 123 45 67", !/\d{3}/.test(stripPhones("+38 050 123 45 67").replace(/\s/g, "")), stripPhones("+38 050 123 45 67"));
const phone = cod("наложка\n0670000001");
check("наложка + лише телефон → суми немає", phone.amount === null && phone.missing, phone);

console.log(`text-order-cod: ${ok} passed, ${fail} failed`);
if (fail) process.exit(1);
