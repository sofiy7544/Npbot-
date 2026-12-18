// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * Quick offline test runner for parser.ts against the 6 real shop-owner formats
 * the user provided. Run with: npx tsx src/parser.test.ts
 */
import { parseOrder, isDraftReady } from "./parser.js";

type Case = {
  name: string;
  text: string;
  expect: {
    name?: string;
    phone?: string;
    city?: string;
    warehouseType?: "branch" | "postomat" | "courier";
    warehouseNumber?: string;
    cost?: number;
  };
};

const cases: Case[] = [
  {
    name: "Хикекська (Софіївська Борщагівка + НП 13)",
    text: `Хикекська Осибукутта Ихаївна
Софіївська Борщагівка
НП 13 Мартинова
0930000054
НАЛОЖКА 2800`,
    expect: {
      name: "Хикекська Осибукутта Ихаївна",
      phone: "+380930000054",
      city: "Софіївська Борщагівка",
      warehouseType: "branch",
      warehouseNumber: "13",
      cost: 2800,
    },
  },
  {
    name: "Нарунова (Дніпро нп 112)",
    text: `Нарунова Напурія
0631234567
Дніпро нп 112
наложка 2500`,
    expect: {
      name: "Нарунова Напурія",
      phone: "+380631234567",
      city: "Дніпро",
      warehouseType: "branch",
      warehouseNumber: "112",
      cost: 2500,
    },
  },
  {
    name: "Мехвевич (Поштомат Львів 6651)",
    text: `Дані отримувача мої:
Мехвевич Песрарія Имувзазпківна
+380630000055
НП Поштомат Львів 6651
Опл 2200`,
    expect: {
      name: "Мехвевич Песрарія Имувзазпківна",
      phone: "+380630000055",
      city: "Львів",
      warehouseType: "postomat",
      warehouseNumber: "6651",
      cost: 2200,
    },
  },
  {
    name: "Робелова (Київ 70 одной строкой)",
    text: `Робелова Увна
0671112233
Київ 70
наложка 2000`,
    expect: {
      name: "Робелова Увна",
      phone: "+380671112233",
      city: "Київ",
      warehouseType: "branch",
      warehouseNumber: "70",
      cost: 2000,
    },
  },
  {
    name: "Нитнилова дпабвіна (lowercase second name)",
    text: `Нитнилова дпабвіна
0960000033
Київ 70
НАЛОЖКА 2000`,
    expect: {
      name: "Нитнилова Дпабвіна",
      phone: "+380960000033",
      city: "Київ",
      warehouseType: "branch",
      warehouseNumber: "70",
      cost: 2000,
    },
  },
  {
    name: "Іванова О. (Surname + initial)",
    text: `Іванова О.
+380501234567
Харків відділення 5
сума 2500`,
    expect: {
      name: "Іванова О.",
      phone: "+380501234567",
      city: "Харків",
      warehouseType: "branch",
      warehouseNumber: "5",
      cost: 2500,
    },
  },
];

let passed = 0;
let failed = 0;
const failures: string[] = [];

for (const c of cases) {
  const d = parseOrder(c.text);
  const errors: string[] = [];

  if (c.expect.name && d.recipientName !== c.expect.name)
    errors.push(`  name:     got "${d.recipientName}" — expected "${c.expect.name}"`);
  if (c.expect.phone && d.recipientPhone !== c.expect.phone)
    errors.push(`  phone:    got "${d.recipientPhone}" — expected "${c.expect.phone}"`);
  if (c.expect.city && d.cityName !== c.expect.city)
    errors.push(`  city:     got "${d.cityName}" — expected "${c.expect.city}"`);
  if (c.expect.warehouseType && d.warehouseType !== c.expect.warehouseType)
    errors.push(`  whType:   got "${d.warehouseType}" — expected "${c.expect.warehouseType}"`);
  if (c.expect.warehouseNumber && d.warehouseNumber !== c.expect.warehouseNumber)
    errors.push(`  whNumber: got "${d.warehouseNumber}" — expected "${c.expect.warehouseNumber}"`);
  if (c.expect.cost && d.cost !== c.expect.cost)
    errors.push(`  cost:     got ${d.cost} — expected ${c.expect.cost}`);

  const ready = isDraftReady(d);
  if (!ready) errors.push(`  isDraftReady: false (missing required fields)`);

  if (errors.length === 0) {
    console.log(`✅ ${c.name}`);
    passed++;
  } else {
    console.log(`❌ ${c.name}`);
    console.log(errors.join("\n"));
    console.log(`   parsed:`, JSON.stringify(d, null, 2));
    failures.push(c.name);
    failed++;
  }
}

console.log(`\n──────────────────────────────`);
console.log(`Total: ${passed}/${cases.length} passed`);
if (failed > 0) {
  console.log(`Failed:`, failures);
  process.exit(1);
}
