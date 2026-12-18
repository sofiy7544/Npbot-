// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * MASS stress test — 50+ cases covering everything shop owners and dropshippers
 * actually send in real Ukrainian Telegram groups.
 *
 * Categories:
 *   1) ALL 24 oblast capitals (Cyrillic)
 *   2) Latin transliterations
 *   3) Multi-word cities
 *   4) Phone format variations
 *   5) Message structures (labeled, free-form, comma, numbered, RU vs UA)
 *   6) Warehouse types (відділення/поштомат/кур'єр + abbreviations)
 *   7) Payment variations
 *   8) Group-forwarded SMS formats
 *
 * Each case checks: parsed name, phone, city, warehouse type+number, cost.
 * Only fields present in `expect` are checked — others can be anything.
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
  // ─── 1) 24 OBLAST CAPITALS (Cyrillic) ───────────────────────────────
  { name: "OBL: Київ", text: "Ативинко Идег\n0501112233\nКиїв № 5\n2000", expect: { city: "Київ", warehouseNumber: "5" } },
  { name: "OBL: Львів", text: "Вумрунко Анна\n0500000034\nЛьвів відділення 12\n1500", expect: { city: "Львів", warehouseNumber: "12" } },
  { name: "OBL: Харків", text: "Сидоренко Петро\n0500000035\nХарків НП 7\n2500", expect: { city: "Харків", warehouseNumber: "7" } },
  { name: "OBL: Одеса", text: "Декдар Упона\n0500000036\nОдеса № 22\n1800", expect: { city: "Одеса", warehouseNumber: "22" } },
  { name: "OBL: Дніпро", text: "Коваль Сергій\n0500000037\nДніпро поштомат 14\n2200", expect: { city: "Дніпро", warehouseType: "postomat", warehouseNumber: "14" } },
  { name: "OBL: Запоріжжя", text: "Лисенко Орія\n0500000038\nЗапоріжжя № 9\n1900", expect: { city: "Запоріжжя", warehouseNumber: "9" } },
  { name: "OBL: Вінниця", text: "Новконко Олена\n0507778899\nВінниця відд. 3\n2100", expect: { city: "Вінниця", warehouseNumber: "3" } },
  { name: "OBL: Полтава", text: "Бназинко Хабас\n0500000039\nПолтава 11\n2300", expect: { city: "Полтава", warehouseNumber: "11" } },
  { name: "OBL: Чернівці", text: "Романюк Годія\n0500000040\nЧернівці № 4\n1700", expect: { city: "Чернівці", warehouseNumber: "4" } },
  { name: "OBL: Чернігів", text: "Вутхник Едан\n0671112233\nЧернігів НП 6\n2400", expect: { city: "Чернігів", warehouseNumber: "6" } },
  { name: "OBL: Хмельницький", text: "Кучер Идег\n0670000042\nХмельницький 2\n2000", expect: { city: "Хмельницький", warehouseNumber: "2" } },
  { name: "OBL: Тернопіль", text: "Хехко Нзабнана\n0670000043\nТернопіль відділення 8\n1850", expect: { city: "Тернопіль", warehouseNumber: "8" } },
  { name: "OBL: Івано-Франківськ", text: "Дзюба Амбрій\n0670000044\nІвано-Франківськ № 5\n2150", expect: { city: "Івано-Франківськ", warehouseNumber: "5" } },
  { name: "OBL: Луцьк", text: "Захарчук Олена\n0670000045\nЛуцьк 10\n1950", expect: { city: "Луцьк", warehouseNumber: "10" } },
  { name: "OBL: Рівне", text: "Гуцул Богдан\n0670000046\nРівне НП 4\n2050", expect: { city: "Рівне", warehouseNumber: "4" } },
  { name: "OBL: Житомир", text: "Тарасенко Алла\n0677778899\nЖитомир поштомат 5\n1750", expect: { city: "Житомир", warehouseType: "postomat", warehouseNumber: "5" } },
  { name: "OBL: Суми", text: "Лук'яненко Ургга\n0670000047\nСуми № 7\n2250", expect: { city: "Суми", warehouseNumber: "7" } },
  { name: "OBL: Кропивницький", text: "Васильєв Максим\n0670000048\nКропивницький 3\n1650", expect: { city: "Кропивницький", warehouseNumber: "3" } },
  { name: "OBL: Черкаси", text: "Гончар Садяна\n0931112233\nЧеркаси № 14\n2350", expect: { city: "Черкаси", warehouseNumber: "14" } },
  { name: "OBL: Ужгород", text: "Кравчук Идег\n0930000049\nУжгород відділення 2\n1450", expect: { city: "Ужгород", warehouseNumber: "2" } },
  { name: "OBL: Миколаїв", text: "Молчанова Упона\n0930000050\nМиколаїв НП 6\n2450", expect: { city: "Миколаїв", warehouseNumber: "6" } },
  { name: "OBL: Херсон", text: "Тимошенко Вадим\n0930000051\nХерсон 3\n1900", expect: { city: "Херсон", warehouseNumber: "3" } },
  { name: "OBL: Луганськ (occupied — still need to parse)", text: "Сабіров Ткитро\n0930000052\nЛуганськ № 1\n2000", expect: { phone: "+380930000052" } },
  { name: "OBL: Донецьк (occupied — phone only)", text: "Карпов Едуард\n0930000053\nДонецьк № 5\n2000", expect: { phone: "+380930000053" } },

  // ─── 2) LATIN TRANSLITERATIONS ──────────────────────────────────────
  { name: "LATIN: Kyiv → Київ", text: "Smith John\n0501234567\nKyiv 5\n2000", expect: { city: "Київ", warehouseNumber: "5" } },
  { name: "LATIN: Kharkiv → Харків", text: "Хехко О.\n0501234567\nKharkiv warehouse 3\n2000", expect: { city: "Харків" } },
  { name: "LATIN: Lviv → Львів", text: "Ативинко О.\n0501234567\nLviv 12\n2000", expect: { city: "Львів", warehouseNumber: "12" } },
  { name: "LATIN: Odesa → Одеса", text: "Вумрунко І.\n0501234567\nOdesa № 7\n2000", expect: { city: "Одеса", warehouseNumber: "7" } },
  { name: "LATIN: Dnipro → Дніпро", text: "Сидоренко В.\n0501234567\nDnipro 4\n2000", expect: { city: "Дніпро", warehouseNumber: "4" } },

  // ─── 3) MULTI-WORD CITIES ───────────────────────────────────────────
  { name: "MW: Біла Церква", text: "Ативинко О.\n0501234567\nБіла Церква № 3\n2000", expect: { city: "Біла Церква", warehouseNumber: "3" } },
  { name: "MW: Кривий Ріг", text: "Вумрунко А.\n0501234567\nКривий Ріг відділення 5\n2000", expect: { city: "Кривий Ріг", warehouseNumber: "5" } },
  { name: "MW: Кам'янець-Подільський", text: "Сидоренко В.\n0501234567\nКам'янець-Подільський 2\n2000", expect: { city: "Кам'янець-Подільський", warehouseNumber: "2" } },
  { name: "MW: Софіївська Борщагівка", text: "Хикекська Е.\n0501234567\nСофіївська Борщагівка НП 13\n2000", expect: { city: "Софіївська Борщагівка", warehouseNumber: "13" } },
  { name: "MW: Володимир-Волинський", text: "Шевчук О.\n0501234567\nВолодимир-Волинський 1\n2000", expect: { city: "Володимир-Волинський", warehouseNumber: "1" } },

  // ─── 4) PHONE FORMAT VARIATIONS ─────────────────────────────────────
  { name: "PHONE: +380 with space", text: "Ативинко О.\n+38 050 123 45 67\nКиїв 5\n2000", expect: { phone: "+380501234567" } },
  { name: "PHONE: parens (067) 123-45-67", text: "Вумрунко І.\n(067) 123-45-67\nЛьвів 3\n2000", expect: { phone: "+380671234567" } },
  { name: "PHONE: dashes 067-123-45-67", text: "Сидоренко В.\n067-123-45-67\nХарків 2\n2000", expect: { phone: "+380671234567" } },
  { name: "PHONE: 380 no plus", text: "Хехко О.\n380501234567\nОдеса 7\n2000", expect: { phone: "+380501234567" } },
  { name: "PHONE: international +380", text: "Коваль С.\n+380501234567\nДніпро 4\n2000", expect: { phone: "+380501234567" } },
  { name: "PHONE: dots 050.123.45.67", text: "Лисенко Ю.\n050.123.45.67\nЗапоріжжя 5\n2000", expect: { phone: "+380501234567" } },

  // ─── 5) MESSAGE STRUCTURES ──────────────────────────────────────────
  {
    name: "STRUCT: fully labeled",
    text: `ПІБ: Ативинко Идег Бодрович
Тел: +380501234567
Місто: Київ
Відділення: 5
Сума: 2000`,
    expect: { name: "Ативинко Идег Бодрович", phone: "+380501234567", city: "Київ", warehouseNumber: "5", cost: 2000 },
  },
  {
    name: "STRUCT: numbered list",
    text: `1. Ативинко Идег
2. 0501234567
3. Київ № 5
4. 2000 грн`,
    expect: { phone: "+380501234567", city: "Київ", warehouseNumber: "5", cost: 2000 },
  },
  {
    name: "STRUCT: Russian language (dropshipping)",
    text: `Заказ:
Иванов Идег
0501234567
г. Київ, отделение №5
наложка 2000`,
    expect: { phone: "+380501234567", city: "Київ", warehouseNumber: "5", cost: 2000 },
  },
  {
    name: "STRUCT: forwarded SMS",
    text: `Forwarded from: Customer
Доброго дня! Хочу замовити:
Херунко Неполія
0671112233
Львів № 22
Оплата при отриманні 2500`,
    expect: { name: "Херунко Неполія", phone: "+380671112233", city: "Львів", warehouseNumber: "22", cost: 2500 },
  },
  {
    name: "STRUCT: short Telegram order",
    text: `Новконко О. 0501112233 Київ № 5 наложка 2000`,
    expect: { phone: "+380501112233", city: "Київ", warehouseNumber: "5", cost: 2000 },
  },
  {
    name: "STRUCT: with product link/description",
    text: `Quencher 40oz Cream
Хехко Садяна
0671234567
Чернівці № 11
наложка 2800`,
    expect: { name: "Хехко Садяна", city: "Чернівці", warehouseNumber: "11", cost: 2800 },
  },

  // ─── 6) WAREHOUSE TYPES & ABBREVIATIONS ─────────────────────────────
  { name: "WH: відд.", text: "Хехко О.\n0501234567\nТернопіль відд. 8\n2000", expect: { warehouseType: "branch", warehouseNumber: "8" } },
  { name: "WH: відділення", text: "Хехко О.\n0501234567\nТернопіль відділення 8\n2000", expect: { warehouseType: "branch", warehouseNumber: "8" } },
  { name: "WH: НП #", text: "Хехко О.\n0501234567\nТернопіль НП #8\n2000", expect: { warehouseType: "branch", warehouseNumber: "8" } },
  { name: "WH: №", text: "Хехко О.\n0501234567\nТернопіль № 8\n2000", expect: { warehouseType: "branch", warehouseNumber: "8" } },
  { name: "WH: city + bare number", text: "Хехко О.\n0501234567\nТернопіль 8\n2000", expect: { warehouseType: "branch", warehouseNumber: "8" } },
  { name: "WH: postomat", text: "Хехко О.\n0501234567\nКиїв поштомат 42\n2000", expect: { warehouseType: "postomat", warehouseNumber: "42" } },
  { name: "WH: postomat NP #", text: "Хехко О.\n0501234567\nЛьвів НП Поштомат 6651\n2000", expect: { warehouseType: "postomat", warehouseNumber: "6651" } },
  { name: "WH: courier with address", text: "Хехко О.\n0501234567\nКиїв, кур'єр вул. Хрещатик 22\n3500", expect: { warehouseType: "courier" } },

  // ─── 7) PAYMENT VARIATIONS ──────────────────────────────────────────
  { name: "PAY: наложка 2500", text: "Хехко О.\n0501234567\nКиїв 5\nналожка 2500", expect: { cost: 2500 } },
  { name: "PAY: НАЛОЖКА 2500", text: "Хехко О.\n0501234567\nКиїв 5\nНАЛОЖКА 2500", expect: { cost: 2500 } },
  { name: "PAY: ОПЛ 2200", text: "Хехко О.\n0501234567\nКиїв 5\nОПЛ 2200", expect: { cost: 2200 } },
  { name: "PAY: оплата 2300", text: "Хехко О.\n0501234567\nКиїв 5\nоплата 2300", expect: { cost: 2300 } },
  { name: "PAY: сума 2400", text: "Хехко О.\n0501234567\nКиїв 5\nсума 2400", expect: { cost: 2400 } },
  { name: "PAY: 2500 грн", text: "Хехко О.\n0501234567\nКиїв 5\n2500 грн", expect: { cost: 2500 } },
  { name: "PAY: 2500₴", text: "Хехко О.\n0501234567\nКиїв 5\n2500₴", expect: { cost: 2500 } },
  { name: "PAY: оплата при отриманні 2500", text: "Хехко О.\n0501234567\nКиїв 5\nоплата при отриманні 2500", expect: { cost: 2500 } },

  // ─── 8) GROUP-FORWARDED FORMATS (the REAL hard part) ────────────────
  {
    name: "GROUP: with quoting >",
    text: `> Ативинко Олена
> 0501234567
> Київ № 5
> 2000`,
    expect: { phone: "+380501234567", city: "Київ", warehouseNumber: "5" },
  },
  {
    name: "GROUP: dropshipper batch (single order, embedded)",
    text: `Замовлення #123 ✅
Покупець: Бназинко Годія Дпетадівна
+380501112233
Дніпро, відділення №25
Сума: 1850 грн
Товар: Stanley Quencher 40oz`,
    expect: { name: "Бназинко Годія Дпетадівна", phone: "+380501112233", city: "Дніпро", warehouseNumber: "25", cost: 1850 },
  },
  {
    name: "GROUP: messy real shop",
    text: `Девочки добрый вечер 💚
Отправьте пожалуйста по такой
Кантакова Виктория
0931234567
м. Одеса № 8
1900грн опл`,
    expect: { phone: "+380931234567", city: "Одеса", warehouseNumber: "8", cost: 1900 },
  },
  {
    name: "GROUP: with emoji separators",
    text: `📦 Замовлення
👤 Килова Гобиса Акугівна
📱 0671234567
🏙 Київ
🏤 № 12
💰 2000`,
    expect: { name: "Килова Гобиса Акугівна", phone: "+380671234567", city: "Київ", warehouseNumber: "12", cost: 2000 },
  },
  {
    name: "GROUP: with replied-to context",
    text: `Якщо є — відправ цьому покупцю:

Вед'удхенко Сергій
+380660000041
Харків, поштомат 88
Опл 1750`,
    expect: { name: "Вед'удхенко Сергій", phone: "+380660000041", city: "Харків", warehouseType: "postomat", warehouseNumber: "88", cost: 1750 },
  },
];

// ─── Run ─────────────────────────────────────────────────────────────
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
process.stdout.write(`Mass tests: ${passed}/${cases.length} passed (${failed} failed)\n`);

if (failed > 0) {
  process.stdout.write(`\n--- DETAILED FAILURES (top 5) ---\n`);
  for (const f of failures.slice(0, 5)) {
    process.stdout.write(`\n[${f.name}]\n${JSON.stringify(f.parsed, null, 2)}\n`);
  }
  process.exit(1);
}
