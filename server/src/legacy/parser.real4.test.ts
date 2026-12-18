// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * REAL production logs v4 — msg70-86 from 2026-05-22 06:26–06:29.
 * New edge cases:
 *   - msg74: "Блек хром" leaked as name (PRODUCT_NOUN missing 'блек', 'хром')
 *   - msg78: one-line in multi-line message ("Совепвька ... 0950000030 м Львів НП 24 Зелена 186")
 *   - msg84: "АДРЕСНАЯ ДОСТАВКА" — must trigger courier mode, not branch
 */
import { parseOrder } from "./parser.js";

type Expect = {
  name?: string;
  phone?: string;
  city?: string;
  warehouseType?: "branch" | "postomat" | "courier";
  warehouseNumber?: string;
  courierAddress?: string;
  cost?: number;
};

const cases: Array<{ name: string; text: string; expect: Expect }> = [
  {
    name: "msg70 — Сонувонко (already passing — sanity check)",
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
    name: "msg74 — Рагник (Блек хром MUST NOT leak as name)",
    text: `Блек хром

Рагник Тррехуддава Гепорівна
М.Львів
Поштомат 35536
0500000027

Опл 2200`,
    expect: { name: "Рагник Тррехуддава Гепорівна", phone: "+380500000027", city: "Львів", warehouseType: "postomat", warehouseNumber: "35536", cost: 2200 },
  },
  {
    name: "msg78 — Совепвька (ALL on one line: name + phone + city + НП + extra)",
    text: `Чашка Старбакс

Совепвька Годія Ехузівна 0950000030 м Львів НП 24 Зелена 186

Опл 2499`,
    expect: { name: "Совепвька Годія Ехузівна", phone: "+380950000030", city: "Львів", warehouseType: "branch", warehouseNumber: "24", cost: 2499 },
  },
  {
    name: "msg80 — Зебевий (м.Чернігів + Нова Пошта 24)",
    text: `Шелл

Зебевий Идег
м.Чернігів
Нова Пошта 24
+380630000028

НАЛОЖКА 2000`,
    expect: { name: "Зебевий Идег", phone: "+380630000028", city: "Чернігів", warehouseType: "branch", warehouseNumber: "24", cost: 2000 },
  },
  {
    name: "msg84 — Имулга (АДРЕСНАЯ ДОСТАВКА → courier with street)",
    text: `Крем

М. Київ вул. Саксаганского 53/80
Имулга Нзабнана
096 000 00 31

Опл 2200

АДРЕСНАЯ ДОСТАВКА`,
    expect: { name: "Имулга Нзабнана", phone: "+380960000031", city: "Київ", warehouseType: "courier", cost: 2200 },
  },
  {
    name: "msg86 — Поремдова (sanity check Поштомат 32960)",
    text: `Роза кв

Поремдова Ехена Авухулиївна
Київ
Поштомат 32960
0630000029

Опл 2200`,
    expect: { name: "Поремдова Ехена Авухулиївна", phone: "+380630000029", city: "Київ", warehouseType: "postomat", warehouseNumber: "32960", cost: 2200 },
  },
];

let passed = 0, failed = 0;
const failures: Array<{ name: string; errors: string[]; parsed: ReturnType<typeof parseOrder> }> = [];
for (const c of cases) {
  const d = parseOrder(c.text);
  const errors: string[] = [];
  if (c.expect.name && d.recipientName !== c.expect.name) errors.push(`name: got "${d.recipientName}" expected "${c.expect.name}"`);
  if (c.expect.phone && d.recipientPhone !== c.expect.phone) errors.push(`phone: got "${d.recipientPhone}" expected "${c.expect.phone}"`);
  if (c.expect.city && d.cityName !== c.expect.city) errors.push(`city: got "${d.cityName}" expected "${c.expect.city}"`);
  if (c.expect.warehouseType && d.warehouseType !== c.expect.warehouseType) errors.push(`whType: got "${d.warehouseType}" expected "${c.expect.warehouseType}"`);
  if (c.expect.warehouseNumber && d.warehouseNumber !== c.expect.warehouseNumber) errors.push(`whNumber: got "${d.warehouseNumber}" expected "${c.expect.warehouseNumber}"`);
  if (c.expect.cost && d.cost !== c.expect.cost) errors.push(`cost: got ${d.cost} expected ${c.expect.cost}`);
  if (errors.length === 0) { process.stdout.write(`✅ ${c.name}\n`); passed++; }
  else { process.stdout.write(`❌ ${c.name}\n`); for (const e of errors) process.stdout.write(`   • ${e}\n`); failures.push({ name: c.name, errors, parsed: d }); failed++; }
}
process.stdout.write(`\n──────────────────────────────\nREAL log v4 tests: ${passed}/${cases.length} passed (${failed} failed)\n`);
if (failed > 0) { for (const f of failures) process.stdout.write(`\n[${f.name}]\n${JSON.stringify(f.parsed, null, 2)}\n`); process.exit(1); }
