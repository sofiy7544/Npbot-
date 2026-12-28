/** npx tsx src/domain/threads-topic.test.ts */
import assert from "node:assert/strict";
import { threadsTopic, validTopic } from "./threads-topic.js";

assert.equal(threadsTopic("Black Quencher 40oz — кава, вода і спорт в одній чашці", "sell"), "Stanley", "пост про товар — Stanley");
assert.equal(threadsTopic("20oz зручно брати на каву, 40oz — на довгий день", "compare"), "Stanley");
assert.equal(threadsTopic("Старий пост без формату", null), "Stanley");
assert.equal(threadsTopic("Ви п'єте воду за звичкою чи коли вже відчуваєте спрагу?", "question"), "Вода");
assert.equal(threadsTopic("В офісі завжди є людина, яка ставить чашку на хвилинку", "story"), "Офіс");
assert.equal(threadsTopic("Кава лишається гарячою, якщо спершу прогріти чашку", "tip"), "Кава");
assert.equal(threadsTopic("Що взяти з собою на тренування?", "question"), "Спорт");
assert.equal(threadsTopic("Подарунок, яким користуються щодня", "story"), "Подарунки");
assert.equal(threadsTopic("Кришку краще зберігати окремо", "tip"), "Stanley", "нічого не збіглося");
assert.equal(threadsTopic("Трубочку краще мити одразу після кави: тепла вода і крапля засобу", "tip"), "Stanley", "миття — не «Кава» і не «Вода»");
assert.equal(threadsTopic("Перед заливанням киньте в чашу лід або промийте її холодною водою", "tip"), "Stanley");
assert.equal(threadsTopic("Як привчити себе пити більше води?", "question"), "Вода");
assert.equal(threadsTopic("Заводний настрій і кавалер", "fact"), "Stanley", "частина іншого слова — не тема");
assert.equal(threadsTopic("Cream у ProTour виглядає спокійно #Stanley", "sell"), null, "свій #тег у тексті");
assert.equal(threadsTopic("Ми #1 у списку справ", "fact"), "Stanley", "#1 Threads темою не робить");
for (const f of ["sell", "tip", "question", "story", "compare", "fact", null]) {
  const t = threadsTopic("подарунок спорт подорож кава офіс", f);
  assert.ok(t && validTopic(t));
}
assert.ok(!validTopic("") && !validTopic("a.b") && !validTopic("a&b") && !validTopic("а".repeat(51)));
console.log("threads-topic: ok");
