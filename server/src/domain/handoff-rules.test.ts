/**
 * 26.12.2026: правила «до менеджера», чек за фото й обіцянки менеджера — на живих фразах покупців.
 * Запуск: npx tsx src/domain/handoff-rules.test.ts
 */
import { detectHandoff, looksLikeReceipt } from "./sales-playbook.js";
import { answersQuestion, promisesManager } from "./manager-wait.js";
import { codPaidShortfall, prepaidExcess } from "./shop-rules.js";

let ok = 0;
let fail = 0;
function check(name: string, got: unknown, want: unknown) {
  if (got === want) ok++;
  else {
    fail++;
    console.error("❌", name, "→", got, "замість", want);
  }
}

// Питання до покупки — відповідає ШІ.
for (const t of [
  "Яка кришка, не протікає?", "Чи протікає кришка?", "Кришка не протікає?", "Чи можна обміняти, якщо не підійде?",
  "Чи можна повернути, якщо не підійде?", "Я повернуся пізніше", "Повернусь до вас завтра", "Який розмір оптимальний?",
  "Який об'єм оптимальний?", "Які умови повернення?", "Чи є обмін, якщо не сподобається?", "А якщо прийде пошкоджений?",
  "Це оригінал із США?", "Це точно оригінал з Америки?", "Мене вже обманули в іншому магазині, у вас точно оригінал?",
  "Беру один для офісу", "Це не обман?", "Товар в наявності чи під замовлення?", "Чи буває брак?",
  "А якщо оплата карткою, чи повернуть гроші, якщо не підійде?",
]) check(`ШІ: «${t}»`, detectHandoff(t)?.reason ?? null, null);

// Справжні випадки — менеджер.
for (const [t, want] of [
  ["Хочу повернути кухоль, він протікає", "return"], ["Кухоль протікає", "return"], ["Прийшов пошкоджений кухоль", "return"],
  ["Отримала сьогодні, а кришка протікає?", "return"], ["Хочу обміняти на інший колір", "return"], ["Кришка зламалась", "return"],
  ["Добрий день! Кухоль отримала. Є подряпини", "return"], ["Хочу вернуть товар", "return"], ["Пришла кружка с браком", "return"],
  ["Посилання не працює", "payment_failed"], ["Посилання на оплату не відкривається", "payment_failed"],
  ["Це обман, жахливий сервіс", "complaint"], ["Верніть гроші!", "complaint"],
  ["Можна оптом?", "b2b"], ["Цікавить оптова ціна", "b2b"], ["Потрібно 20 штук", "b2b"],
  ["Привезете з Америки рожевий?", "us_order"], ["Під замовлення можна привезти?", "us_order"],
  ["А знижка є?", "discount"], ["Обмін на контент цікавить?", "collab"], ["Покличте менеджера", "human_requested"],
] as const) check(`менеджер: «${t}»`, detectHandoff(t)?.reason ?? null, want);
check("знижка — ШІ лишається", detectHandoff("А знижка є?")?.keepAi, true);
check("повернення — далі веде менеджер", detectHandoff("Кухоль протікає")?.keepAi, false);

const img = { attachments: ["image"], hasAttachments: true };
for (const [t, want] of [["[фото]", true], ["[вкладення: image]", true], ["[файл: check.pdf]", true], ["Ось чек", true], ["Оплатила", true], ["Є такий колір?", false], ["Хочу такий", false], ["Чи можна оплатити частинами", false]] as const)
  check(`чек: «${t}»`, looksLikeReceipt(t, img), want);
check("текст без вкладення — не чек", looksLikeReceipt("Оплатила", {}), false);

for (const [t, want] of [
  ["Передам менеджеру питання, коли буде рожевий", true], ["Відповість менеджер найближчим часом", true], ["Менеджер зателефонує Вам", true],
  ["менеджер ответит вам", true], ["Після оплати менеджер надішле ТТН", false], ["Якщо надішлете фото, передам менеджеру", false], ["Коли надішлете фото, менеджер перевірить", false],
] as const) check(`обіцянка: «${t}»`, promisesManager(t), want);
for (const [t, q, want] of [["+", "Відправляємо на 5 відділення?", true], ["👍", "Чорний підійде? 🤍", true], ["Дякую", "Підійшло?", false], ["Добре", "Відправимо завтра.", false]] as const)
  check(`«${t}» на «${q}»`, answersQuestion(t, q), want);

const m = { total: 2200, shippingCost: 0, isPaid: true };
check("повна оплата «оплачено», записано 200 із 2200", codPaidShortfall({ ...m, paymentType: "PREPAID", prepaidAmount: 200 }), 2000);
check("повна оплата «оплачено» без запису суми", codPaidShortfall({ ...m, paymentType: "PREPAID", prepaidAmount: 0 }), 0);
check("передоплата більша за суму", prepaidExcess({ ...m, prepaidAmount: 22000 }), 19800);

console.log(`handoff-rules: ${ok} passed, ${fail} failed`);
if (fail) process.exit(1);
