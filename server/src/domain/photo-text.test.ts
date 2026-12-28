/** Фраза на живому фото: коли ставимо, що пишемо поруч із ціною, які обіцянки не пропускаємо. Запуск: npx tsx src/domain/photo-text.test.ts */
import assert from "node:assert/strict";
import { hasPhotoText, imagePrefix, nameInsteadOfHook, photoTextLines, textPlaceOf, timeClaimProblem, wantsText } from "./photo-text.js";
import { isLayoutTag } from "./feed-layout.js";
import { templateText } from "../application/use-cases/marketing/ContentGenerator.js";
import { contentProblems } from "./content-quality.js";

const day = (n: number) => new Date(Date.UTC(2027, 0, n, 10));
const q40 = { name: "Stanley Quencher H2.0 FlowState 40oz", model: "Quencher H2.0", volume: "40oz", color: "Black" as string | null };
const pt20 = { name: "Stanley ProTour 20oz", model: "ProTour", volume: "20oz", color: "Rose" as string | null };

// Теги фото.
assert.equal(textPlaceOf(["q40-black", "Текст: верх"]), "top");
assert.equal(textPlaceOf(["текст:ні"]), "none");
assert.equal(textPlaceOf(["q40-black", "сцена:вогонь"]), null);
assert.ok(isLayoutTag("текст:низ"), "службовий тег не показуємо в описі фото");

// Сторіс — завжди; у стрічці — кожен третій, скільки б постів не планували наперед.
assert.ok(wantsText("STORY", day(1), [{ at: day(1), text: true }], []));
assert.ok(!wantsText("STORY", day(1), [], ["текст:ні"]));
const feed: { at: Date; text: boolean }[] = [];
for (let d = 1; d <= 9; d++) feed.push({ at: day(d), text: wantsText("POST", day(d), feed, []) });
assert.deepEqual(feed.map((p) => p.text), [true, false, false, true, false, false, true, false, false]);
assert.ok(!wantsText("POST", day(5), [{ at: day(6), text: true }], []), "пост між уже запланованими не псує ритм");

// Назва файлу пам'ятає вигляд картинки; старі файли — без тексту.
assert.ok(hasPhotoText(`${imagePrefix("STORY", true)}-0a1b2c3d4e5f.jpg`));
assert.ok(!hasPhotoText("c-story-0a1b2c3d4e5f.jpg") && !hasPhotoText(null));

// Рядки поруч із ціною.
assert.deepEqual(photoTextLines("STORY", q40), ["Quencher 40oz", "Напишіть нам «чорний»"]);
assert.deepEqual(photoTextLines("POST", q40), ["Quencher 40oz"]);
assert.deepEqual(photoTextLines("STORY", { ...q40, color: null }), ["Quencher 40oz", "Напишіть нам, оформимо"]);

// Обіцянки про час — не більші, ніж тримає модель (40oz: тепло 7, холод 11; ProTour 20oz: 5 і 9).
assert.equal(timeClaimProblem("О 8:00 налили чай. О 15:00 ще теплий", q40), null);
assert.ok(timeClaimProblem("О 8:00 налили чай. О 20:00 ще гарячий", q40));
assert.ok(timeClaimProblem("О 8:00 налили чай. О 15:00 ще теплий", pt20));
assert.equal(timeClaimProblem("7:00 зал. 18:00 дорога додому. Лід ще є", q40), null);
assert.ok(timeClaimProblem("Тримає тепло 12 годин", q40));
assert.equal(timeClaimProblem("Тримає холод до 11 годин, тепло до 7 годин", q40), null);
assert.ok(timeClaimProblem("О 8:00 налили. О 11:00 теплий", { name: "Термокружка", model: "", volume: "" }), "години моделі невідомі — обіцяти нічого");
assert.equal(timeClaimProblem("Відправка з Одеси 1–2 дні, 2200 грн", q40), null);

// Гачок, а не назва товару.
for (const t of ["Stanley Quencher 40oz у кольорі Black", "Новинка: Stanley ProTour", "40oz · холод до 11 год", "Quencher Cream 40oz", "🖤 Термокухоль Stanley на день"]) assert.ok(nameInsteadOfHook(t), t);
for (const t of ["Скільки кави ви п'єте за день?", "О 8:00 налили чай. О 15:00 ще теплий", "Ранок без метушні\nStanley Quencher 40oz — 2200 ₴"]) assert.ok(!nameInsteadOfHook(t), t);

// Запасні тексти без ШІ проходять ті самі перевірки, що й тексти ШІ, і не повторюють недавню фразу.
for (const p of [q40, pt20, { name: "Набір трубочок", model: "", volume: "", color: null }]) {
  const lite = { ...p, sku: "x", category: "", price: 2200, oldPrice: null, imageUrl: null, desc: "" };
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    for (const kind of ["POST", "STORY"] as const) {
      const t = templateText(kind, lite, i, seen);
      assert.deepEqual(contentProblems({ kind, channels: ["INSTAGRAM"], caption: t.caption, headline: t.headline, card: { headline: t.headline, subline: "" }, product: { price: 2200, oldPrice: null }, generated: true }), [], t.headline);
      assert.equal(timeClaimProblem(`${t.headline}\n${t.caption}`.split("\n")[0]!, p), null, t.headline);
      assert.ok(!nameInsteadOfHook(t.headline) && !nameInsteadOfHook(t.caption), t.caption);
    }
    seen.push(templateText("POST", lite, i, seen.length ? seen : ["—"]).headline);
  }
  if (p === q40) assert.equal(new Set(seen).size, 4, seen.join(" | "));
}
console.log("✅ photo-text: фраза на фото, ритм стрічки й обіцянки");
