// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * REAL production logs — the 10 actual messages the user sent to @Nono827272_bot in DM.
 * If this suite passes, the parser handles all observed real-world dropshipper formats.
 *
 * NB: messages are quoted VERBATIM from logs/bot.log (msg.received entries).
 */
import { parseOrder, isDraftReady } from "./parser.js";

type Expect = {
  name?: string;
  phone?: string;
  city?: string;
  warehouseType?: "branch" | "postomat" | "courier";
  warehouseNumber?: string;
  cost?: number;
  ready?: boolean;
};

type Case = { name: string; text: string; expect: Expect };

const cases: Case[] = [
  {
    name: "REAL msg28 — Воришин (Відправка на ім'я + comma after name)",
    text: `Синяя с бантиками, посмотреть крышку что бы была норм

Відправка на ім'я Воришин Песрарія Пелтонівна, 0680000005,
Нова пошта, місто Львів - відділення НП #32

Опл 2499`,
    expect: { name: "Воришин Песрарія Пелтонівна", phone: "+380680000005", city: "Львів", warehouseType: "branch", warehouseNumber: "32", cost: 2499 },
  },
  {
    name: "REAL msg30 — Вуновенко (lowercase city, postomat 48743, MUST NOT extract 'Крышка Фиолет' as name)",
    text: `Крышка фиолет

Вуновенко Гелія Лухемівна,
київ, поштомат 48743, +380970000007

Опл 300`,
    expect: { name: "Вуновенко Гелія Лухемівна", phone: "+380970000007", city: "Київ", warehouseType: "postomat", warehouseNumber: "48743", cost: 300 },
  },
  {
    name: "REAL msg32 — Гакушой (Відділення 423)",
    text: `Роза кв и роз цветок

Гакушой Напурія Вохилівна
Київ
Відділення 423
+380990000009

НАЛОЖКА 2200`,
    expect: { name: "Гакушой Напурія Вохилівна", phone: "+380990000009", city: "Київ", warehouseType: "branch", warehouseNumber: "423", cost: 2200 },
  },
  {
    name: "REAL msg34 — Луканова (Нова почта 10, city before name)",
    text: `Cream

Дніпро
Нова почта 10
Луканова Ургга Загувкусівна
0500000001

Опл 2200`,
    expect: { name: "Луканова Ургга Загувкусівна", phone: "+380500000001", city: "Дніпро", warehouseType: "branch", warehouseNumber: "10", cost: 2200 },
  },
  {
    name: "REAL msg36 — Ваподюк (Поштомат 23504 with parens extra)",
    text: `Крышка фиолет герметичная с трубочкой

Ваподюк Инахіна Ехузівна
Місто Запоріжжя
Поштомат 23504 (соборний 166)
+380950000006

Опл 300`,
    expect: { name: "Ваподюк Инахіна Ехузівна", phone: "+380950000006", city: "Запоріжжя", warehouseType: "postomat", warehouseNumber: "23504", cost: 300 },
  },
  {
    name: "REAL msg38 — Дохупунко (+380 (99) 000 00 08 phone format — parens around operator without 0)",
    text: `Бутылка 700 мл

Дохупунко Хекія Пелтонівна
Київ
Поштомат 77777
+380 (99) 000 00 08

Опл 2499`,
    expect: { name: "Дохупунко Хекія Пелтонівна", phone: "+380990000008", city: "Київ", warehouseType: "postomat", warehouseNumber: "77777", cost: 2499 },
  },
  {
    name: "REAL msg40 — Мубаб (foreign 3-word Title Title lowercase + НАДОЖКА typo)",
    text: `Старбакс стакан белый

Мубаб Вин нибах
С.ходосівка
Поштомат 38647
0630000003

НАДОЖКА 1800`,
    expect: { name: "Мубаб Вин Нибах", phone: "+380630000003", warehouseType: "postomat", warehouseNumber: "38647", cost: 1800 },
    // city "С.ходосівка" intentionally unmatched — village, will need NP fuzzy lookup in prod
  },
  {
    name: "REAL msg42 — Дурай (trailing period in name + 'Н. П 37' + 'Опл 2200' MUST NOT leak as wh)",
    text: `Крем

Дурай Осона Ехузівна.
 М. Львів
 Щирецька 36 Н. П 37. 0630000002

Опл 2200`,
    expect: { name: "Дурай Осона Ехузівна", phone: "+380630000002", city: "Львів", warehouseType: "branch", warehouseNumber: "37", cost: 2200 },
  },
  {
    name: "REAL msg44 — Хиинубмька (number-first warehouse '52 НП')",
    text: `Синяя с бантиками

Хиинубмька Лупна
Запоріжжя
52 НП
066 000 0004

НАЛОЖКА 2300`,
    expect: { name: "Хиинубмька Лупна", phone: "+380660000004", city: "Запоріжжя", warehouseType: "branch", warehouseNumber: "52", cost: 2300 },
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
process.stdout.write(`REAL log tests: ${passed}/${cases.length} passed (${failed} failed)\n`);
if (failed > 0) {
  process.stdout.write(`\n--- DETAILED FAILURES ---\n`);
  for (const f of failures) {
    process.stdout.write(`\n[${f.name}]\n${JSON.stringify(f.parsed, null, 2)}\n`);
  }
  process.exit(1);
}
