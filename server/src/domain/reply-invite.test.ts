/** npx tsx src/domain/reply-invite.test.ts */
import assert from "node:assert/strict";
import { hasInvite, INVITE_MAX_LEN, inviteHint, inviteKind, inviteLine, INVITES, withInvite, withoutInvite } from "./reply-invite.js";

// Куди кличемо — за змістом коментаря.
for (const [comment, kind] of [
  ["Скільки коштує?", "site"],
  ["А доставка у Львів є?", "site"],
  ["Добрый вечер, в Одессе есть магазин?", "site"],
  ["Где купить такой?", "site"],
  ["А 30oz у чорному є?", "site"],
  ["Есть ещё розовый?", "site"],
  ["У мене вже є такий, люблю", "profile"],
  ["How much is it?", "site"],
  ["Який об'єм краще на роботу?", "bot"],
  ["Подскажите, какой цвет лучше в подарок?", "bot"],
  ["Which size do you recommend?", "bot"],
  ["Дуже гарний колір 😍", "profile"],
  ["Красота!", "profile"],
  ["Love it", "profile"],
] as const) assert.equal(inviteKind(comment), kind, comment);

// Запрошення є завжди, мовою коментаря; своє запрошення ШІ не дублюємо.
assert.match(withInvite("Дякуємо! 🤍", "Дуже гарний колір 😍"), /^Дякуємо! 🤍\n\n.*профіл/s);
assert.match(withInvite("Спасибо!", "Очень красивый цвет"), /профил/);
assert.match(withInvite("Спасибо! Вы больше за светлые?", "Красота!"), /профил/, "коротке російське слово без «ы» в коментарі");
assert.match(withInvite("Спасибо!", "Красота!"), /профил/);
assert.match(withInvite("Дякуємо!", "❤️"), /профіл/);
assert.match(withInvite("Так, є!", "А чорний є?"), /stanleybrand/);
assert.match(withInvite("Thank you!", "Love it"), /profile/);
assert.match(withInvite("Так, у Львів відправляємо.", "А доставка у Львів є?"), /https:\/\/stanleybrand\.com\.ua\/go\/$/);
assert.equal(withInvite("Дякуємо! Ще фото в профілі", "Гарно"), "Дякуємо! Ще фото в профілі");
assert.equal(withInvite("Пишіть у @StanSmayBot", "Який обрати?"), "Пишіть у @StanSmayBot");
assert.equal(withInvite("  ", "Гарно"), "");
const long = "а".repeat(INVITE_MAX_LEN - 5);
assert.equal(withInvite(long, "Гарно"), long, "не влазить — без запрошення, а не обрізане");

// Похвала — без посилання: посилання в кожній відповіді схоже на спам.
for (const lines of Object.values(INVITES.profile)) for (const l of lines) assert.doesNotMatch(l, /https?:|t\.me/);
assert.match(inviteHint("Гарно!"), /НЕ пиши/);

// Рядки не повторюються, доки не використано всі; далі — найдавніший. У надісланому тексті посилання вже з utm.
for (const kind of ["site", "bot", "profile"] as const)
  for (const lang of ["uk", "ru", "en"] as const) {
    const all = INVITES[kind][lang];
    const recent: string[] = [];
    for (let i = 0; i < all.length * 2; i++) {
      const line = inviteLine(kind, lang, recent);
      if (i < all.length) assert.ok(!recent.some((r) => r.includes(line.replace(/https.*/, ""))), `повтор зарано: ${line}`);
      else assert.equal(line, all[i - all.length], "по колу");
      recent.unshift(`Відповідь ${i}\n\n${line}?utm_source=threads&utm_medium=reply`);
    }
    for (const l of all) {
      assert.ok(hasInvite(l), l);
      assert.doesNotMatch(l, /купуй|встигн|знижк|скидк|акці|!!/i, "без тиску");
      assert.equal(withoutInvite(`Рожевий є\n\n${l}`), "Рожевий є", l);
    }
  }
assert.equal(withoutInvite("https://stanleybrand.com.ua/go/"), "https://stanleybrand.com.ua/go/", "порожнього не лишаємо");
console.log("reply-invite: ok");
