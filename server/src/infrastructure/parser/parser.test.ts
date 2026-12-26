/**
 * Розбір тексту замовлення для ТТН «з тексту» (місто, сума, наложка). Аудит 22.12.2026.
 * Дані вигадані. Запуск: npx tsx src/infrastructure/parser/parser.test.ts
 */
import { isDraftReady, parseOrder } from "./parser.js";

let ok = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
}

type Want = { city?: string; wh?: string; cost?: number | null; cod?: number | null; ready?: boolean; name?: string };
const CASES: Array<[string, Want]> = [
  ["Петренко Іван\n0670000001\nКиїв 70\nналожка 2800", { city: "Київ", wh: "70", cost: 2800, cod: 2800, ready: true, name: "Петренко Іван" }],
  ["Новконко О. 0501112233 Київ № 5 наложка 2000", { city: "Київ", wh: "5", cost: 2000, cod: 2000, ready: true }],
  ["Петренко Іван Іванович\n+38 050 123 45 67\nДніпро нп 112\nОпл 2200", { city: "Дніпро", wh: "112", cod: 2200, ready: true }],
  ["ПІБ: Петренко Іван\nТел: 0670000001\nМісто: Львів\nВідділення: 32\nСума: 1500", { city: "Львів", wh: "32", cost: 1500, cod: null, ready: true }],
  ["Петренко Іван\n0670000001\nм. Одеса\nпоштомат 5123\nоплачено", { city: "Одеса", wh: "5123", cod: null, ready: true }],
  ["Петренко Іван, 0670000001, Харків, відділення 12, наложка 1999", { city: "Харків", wh: "12", cod: 1999, ready: true }],
  ["Петренко Іван\n0670000001\nБіла Церква НП 3\nоплата при отриманні 2500", { city: "Біла Церква", wh: "3", cod: 2500, ready: true }],
  ["Петренко Іван\n0670000001\nІвано-Франківськ, відд. 7\nбез наложки, оплачено карткою", { city: "Івано-Франківськ", wh: "7", cod: null }],
  ["Петренко Іван\n0670000001\nкривий ріг 15 від\n2800 грн", { city: "Кривий Ріг", wh: "15", cost: 2800, cod: null, ready: true }],
  ["Петренко Іван\n0670000001\nKyiv 25\ncod 2100", { city: "Київ", wh: "25", cod: 2100, ready: true }],
  ["Петренко Іван\n0670000001\nКам'янець-Подільський НП 2\nнал 1800", { city: "Кам'янець-Подільський", wh: "2", cod: 1800, ready: true }],
  ["Петренко Іван\n0670000001\nРівне 9\nсума 1500, передоплата 200", { city: "Рівне", wh: "9", cost: 1500, cod: 1300, ready: true }], // 26.12.2026: решта — на пошті
  // Місто — ціле слово, а не шматок іншого; область не перемагає населений пункт.
  ["Петренко Іван\n0670000001\nсмт Макарів, Київська обл., відділення 1\nналожка 2800", { city: "Макарів", wh: "1", cod: 2800, ready: true }],
  ["Петренко Іван\n0670000001\nВишгород Київська область\nНП 2\nналожка 1500", { city: "Вишгород", wh: "2", cod: 1500, ready: true }],
  ["Петренко Іван\n0670000001\nм. Миколаїв Львівська обл\nвідділення 2\nналожка 1500", { city: "Миколаїв", wh: "2", cod: 1500, ready: true }],
  ["Петренко Іван\n0670000001\nМісто: Золочів Львівська обл\nвідділення 1\nналожка 900", { city: "Золочів", wh: "1", cod: 900, ready: true }],
  ["Петренко Іван\n0670000001\nІрпінь Київська обл НП 4\n1999", { city: "Ірпінь", wh: "4", cost: 1999, cod: null, ready: true }],
  ["Петренко Іван\n0670000001\nс. Петрівка Одеська область\nвідділення 1\nналожка 1450", { city: "Петрівка", wh: "1", cod: 1450, ready: true }],
  // «Бар» усередині «Барвінкове» / «Баранова» — не місто Бар: краще перепитати, ніж відправити не туди.
  ["Баранова Олена\n0670000001\nБарвінкове НП 1\nналожка 1200", { name: "Баранова Олена", cod: 1200, ready: false }],
  // Сума не береться з цифр телефону.
  ["Петренко Іван\nоплата карткою\n0670000001\nКиїв 5", { city: "Київ", wh: "5", cost: null, cod: null }],
  // Передоплата — не сума й не наложка.
  ["Петренко Іван\n0670000001\nКиїв 5\nпередоплата 200, наложка 1600", { city: "Київ", wh: "5", cost: 1600, cod: 1600, ready: true }],
  ["Петренко Іван\n0670000001\nКиїв 70\nціна 2800, передоплата 200, наложка", { city: "Київ", wh: "70", cost: 2800, cod: 2600, ready: true }],
  ["Петренко Іван\n0670000001\nКиїв 70\nсума 2800", { city: "Київ", wh: "70", cost: 2800, cod: null, ready: true }],
  // 26.12.2026: суми з пробілом / крапкою, решта після передоплати, без суми.
  ...([
    ["Накладений платіж: 2 200 ₴", 2200, 2200, true],
    ["наложка 2 000 грн", 2000, 2000, true],
    ["наложка 2\u00a0200", 2200, 2200, true],
    ["наложка 2,200 грн", 2200, 2200, true],
    ["сума 2.200", 2200, null, true],
    ["2 200", 2200, null, true],
    ["2 000 ₴ при отриманні", 2000, 2000, true],
    ["до сплати на пошті 1 799 ₴", 1799, 1799, true],
    ["до сплати 1799", 1799, 1799, true],
    ["внесла 200, залишок 1799", 1799, 1799, true],
    ["сума 2 200, передоплата 200, решта при отриманні", 2200, 2000, true],
    ["сума 2200 передоплата 200 грн решта на пошті", 2200, 2000, true],
    ["передоплата 200 грн, решта на пошті", null, null, false],
    ["оплачено, до сплати 0 грн", null, null, true],
    ["вага 1.200 кг, сума 1500", 1500, null, true],
    ["", null, null, false],
  ] as const).map(([t, cost, cod, ready]): [string, Want] => [`Петренко Іван\n0670000001\nКиїв 70\n${t}`, { city: "Київ", wh: "70", cost, cod, ready }]),
  // Номер відділення перед сумою не вгадуємо: «5 200» — це 5200 чи відділення 5 і 200?
  ["Петренко Іван\n0670000001\nКиїв 5 200 грн", { city: "Київ", ready: false }],
  ["Петренко Іван 0670000001 Київ, відділення 5, наложка 2 200", { wh: "5", cost: 2200, cod: 2200, ready: true }],
];

for (const [text, want] of CASES) {
  const d = parseOrder(text);
  const label = text.replace(/\n/g, " / ");
  const got = { city: d.cityName, wh: d.warehouseNumber, cost: d.cost, cod: d.codAmount, ready: isDraftReady(d), name: d.recipientName, warnings: d.warnings };
  if (want.city !== undefined) check(`місто «${want.city}» ← ${label}`, d.cityName === want.city, got);
  if (want.wh !== undefined) check(`відділення ${want.wh} ← ${label}`, String(d.warehouseNumber ?? "") === want.wh, got);
  if (want.cost !== undefined) check(`сума ${want.cost} ← ${label}`, (d.cost ?? null) === want.cost, got);
  if (want.cod !== undefined) check(`наложка ${want.cod} ← ${label}`, (d.codAmount ?? null) === want.cod, got);
  if (want.ready !== undefined) check(`готовність ${want.ready} ← ${label}`, isDraftReady(d) === want.ready, got);
  if (want.name !== undefined) check(`ПІБ «${want.name}» ← ${label}`, d.recipientName === want.name, got);
  check(`телефон ← ${label}`, /^\+380\d{9}$/.test(String(d.recipientPhone ?? "")), got);
}

// Наложка без суми — чернетка не готова, ТТН створити не можна.
const noSum = parseOrder("Петренко Іван\n0670000001\nКиїв 70\nналожка");
check("«наложка» без суми → не готово", noSum.codMissing === true && !isDraftReady(noSum), noSum);
const calc = parseOrder("Петренко Іван\n0670000001\nКиїв 70\nціна 2800, передоплата 200, наложка");
check("розрахована наложка має примітку для менеджера", calc.warnings.some((w) => w.includes("2800") && w.includes("200")), calc.warnings);

console.log(`parser: ${ok} passed, ${fail} failed`);
if (fail) process.exit(1);
