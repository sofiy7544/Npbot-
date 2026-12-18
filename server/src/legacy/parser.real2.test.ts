// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * REAL production logs v2 — 10 actual messages from 2026-05-22.
 * Quoted VERBATIM from logs/bot.log (msg.received).
 *
 * These messages exposed 5 new categories of bugs:
 *   1) "Почтомат"/"Паштомат" typos (POSTOMAT_RE only had Ukrainian "ш")
 *   2) "Затычки набор" leaked as name (PRODUCT_NOUN_RE incomplete)
 *   3) "Відділення номер 2" extra word "номер" between keyword and digit
 *   4) "73 від Нова пошта"/"Від 4 нової почти" bare "від" suffix
 *   5) "460" bare number on own line — needs heuristic to recognize as warehouse
 */
import { parseOrder, isDraftReady } from "./parser.js";

type Expect = {
  name?: string;
  phone?: string;
  city?: string;
  warehouseType?: "branch" | "postomat" | "courier";
  warehouseNumber?: string;
  cost?: number;
};

type Case = { name: string; text: string; expect: Expect };

const cases: Case[] = [
  {
    name: "msg50 — Бавдумуд (Почтомат RU typo, must parse as postomat)",
    text: `Блек

Бавдумуд Сено Балзулоловна
0630000012
Одеса
Почтомат 24813

НАЛОЖКА 2000`,
    expect: { name: "Бавдумуд Сено Балзулоловна", phone: "+380630000012", city: "Одеса", warehouseType: "postomat", warehouseNumber: "24813", cost: 2000 },
  },
  {
    name: "msg52 — Бипісь (м. Дубляни — small city + 'Відділення номер 2')",
    text: `Пинк

Бипісь Раран Демивурович
м. Дубляни
Вул, Коцюбинського ,2
Відділення номер 2
380980000019

НАЛОЖКА 2000`,
    expect: { name: "Бипісь Раран Демивурович", phone: "+380980000019", city: "Дубляни", warehouseType: "branch", warehouseNumber: "2", cost: 2000 },
  },
  {
    name: "msg54 — Ритков (73 від Нова пошта — number-first bare 'від')",
    text: `Пинк

0930000016
Київ
Ритков Огодсій
73 від Нова пошта

Опл 2200`,
    expect: { name: "Ритков Огодсій", phone: "+380930000016", city: "Київ", warehouseType: "branch", warehouseNumber: "73", cost: 2200 },
  },
  {
    name: "msg56 — Дореш (НП2 no space — already passed but kept for regression)",
    text: `Стакан сердечко Старбакс

Дореш Ахпаана Акугівна
Ужгород
НП2
0950000018

НАЛОЖКА 1300`,
    expect: { name: "Дореш Ахпаана Акугівна", phone: "+380950000018", city: "Ужгород", warehouseType: "branch", warehouseNumber: "2", cost: 1300 },
  },
  {
    name: "msg58 — Гзамчук (м.Київ no space, НАДОЖКА typo — already passing)",
    text: `Молочный  и затычки

Гзамчук Хубенина Вогдеївна
0670000014
м.Київ
Відділення НП 451

НАДОЖКА 2200`,
    expect: { name: "Гзамчук Хубенина Вогдеївна", phone: "+380670000014", city: "Київ", warehouseType: "branch", warehouseNumber: "451", cost: 2200 },
  },
  {
    name: "msg60 — Нирининко (Нова Пошта 110 — already passing)",
    text: `Пинк

Нирининко Ткитро Имихович
місто Київ
Нова Пошта 110
0670000015

НАЛОЖка 2000`,
    expect: { name: "Нирининко Ткитро Имихович", phone: "+380670000015", city: "Київ", warehouseType: "branch", warehouseNumber: "110", cost: 2000 },
  },
  {
    name: "msg62 — Лопугбька (м Коростень + 'Від 4 нової почти')",
    text: `Пинк

м Коростень Житомисрької області
Від 4 нової почти
0930000017
Лопугбька Олена

Опл 2200`,
    expect: { name: "Лопугбька Олена", phone: "+380930000017", city: "Коростень", warehouseType: "branch", warehouseNumber: "4", cost: 2200 },
  },
  {
    name: "msg64 — Сонувонко ('Затычки набор' MUST NOT leak as name)",
    text: `Затычки набор
Колпачки бантик и цветок с желтой серединкой
Ледница

Сонувонко Ургга
Київ, відділення 230
0630000013

НАЛОЖКА 900`,
    expect: { name: "Сонувонко Ургга", phone: "+380630000013", city: "Київ", warehouseType: "branch", warehouseNumber: "230", cost: 900 },
  },
  {
    name: "msg66 — Хумосмовька (Паштомат typo + phone with parens)",
    text: `Пинк

Хумосмовька Годія
+380 (63) 000 00 10

Хмельницький
Паштомат 24191

Опл 2200`,
    expect: { name: "Хумосмовька Годія", phone: "+380630000010", city: "Хмельницький", warehouseType: "postomat", warehouseNumber: "24191", cost: 2200 },
  },
  {
    name: "msg68 — Новконко (bare number '460' on own line as warehouse)",
    text: `Роза кв

Новконко Амбрій Тидматович
Київ
460
380630000011

Опл 2200`,
    expect: { name: "Новконко Амбрій Тидматович", phone: "+380630000011", city: "Київ", warehouseType: "branch", warehouseNumber: "460", cost: 2200 },
  },
];

let passed = 0;
let failed = 0;
const failures: Array<{ name: string; errors: string[]; parsed: ReturnType<typeof parseOrder> }> = [];

for (const c of cases) {
  const d = parseOrder(c.text);
  const errors: string[] = [];

  if (c.expect.name && d.recipientName !== c.expect.name)
    errors.push(`name: got "${d.recipientName}" expected "${c.expect.name}"`);
  if (c.expect.phone && d.recipientPhone !== c.expect.phone)
    errors.push(`phone: got "${d.recipientPhone}" expected "${c.expect.phone}"`);
  if (c.expect.city && d.cityName !== c.expect.city)
    errors.push(`city: got "${d.cityName}" expected "${c.expect.city}"`);
  if (c.expect.warehouseType && d.warehouseType !== c.expect.warehouseType)
    errors.push(`whType: got "${d.warehouseType}" expected "${c.expect.warehouseType}"`);
  if (c.expect.warehouseNumber && d.warehouseNumber !== c.expect.warehouseNumber)
    errors.push(`whNumber: got "${d.warehouseNumber}" expected "${c.expect.warehouseNumber}"`);
  if (c.expect.cost && d.cost !== c.expect.cost)
    errors.push(`cost: got ${d.cost} expected ${c.expect.cost}`);

  if (errors.length === 0) {
    process.stdout.write(`✅ ${c.name}\n`);
    passed++;
  } else {
    process.stdout.write(`❌ ${c.name}\n`);
    for (const e of errors) process.stdout.write(`   • ${e}\n`);
    failures.push({ name: c.name, errors, parsed: d });
    failed++;
  }
}

process.stdout.write(`\n──────────────────────────────\n`);
process.stdout.write(`REAL log v2 tests: ${passed}/${cases.length} passed (${failed} failed)\n`);
if (failed > 0) {
  process.stdout.write(`\n--- DETAILED FAILURES ---\n`);
  for (const f of failures) {
    process.stdout.write(`\n[${f.name}]\n${JSON.stringify(f.parsed, null, 2)}\n`);
  }
  process.exit(1);
}
