/** Розкладка стрічки: сусіди в сітці не схожі. Запуск: npx tsx src/domain/feed-layout.test.ts */
import { chooseLayoutPhoto, cropOf, isLayoutTag, sceneKey, sceneOf, storiesOnly, type LayoutPhoto, type LayoutPost } from "./feed-layout.js";

let ok = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
}

const now = new Date("2026-12-28T10:00:00Z");
const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
const photo = (id: number, color: string, tags: string[] = [], lastUsedAt: Date | null = null): LayoutPhoto => ({ id: BigInt(id), color, tags, lastUsedAt });
const feed = (n: number, scene: string, color: string): LayoutPost => ({ kind: "POST", at: day(n), scene, color });
const pick = (photos: LayoutPhoto[], posts: LayoutPost[], kind: "POST" | "STORY" = "POST", at = day(1)) => {
  const r = chooseLayoutPhoto(photos, { kind, at, now, restDays: 14, posts }, () => 0.5);
  return r ? Number(r.id) : null;
};

check("теги: сцена, кадр, лише сторіс", sceneOf(["q40-cream", "сцена: крісло"]) === "крісло" && cropOf(["кадр:низ"]) === "bottom" && cropOf(["кадр:щось"]) === null && storiesOnly(["лише сторіс"]));
check("звичайні теги — не службові", !["q40-cream", "archive", "quencher 40oz cream"].some(isLayoutTag) && isLayoutTag("сцена:кафе"));
check("без тегу сцени фото — сама собі сцена", sceneKey(5n, ["q40-cream"]) === "#5");
check("двійник учорашнього поста — не поруч", pick([photo(1, "Cream", ["сцена:крісло"]), photo(2, "Cream", ["сцена:кафе"])], [feed(0, "крісло", "Cream")]) === 2);
check("той самий колір поспіль — беремо інший", pick([photo(1, "Black"), photo(2, "Cream")], [feed(0, "a", "Black")]) === 2);
check("колір рівно під новим постом (3-й назад) теж рахуємо", pick([photo(1, "Black"), photo(2, "Cream")], [feed(0, "a", "Rose"), feed(-1, "b", "Rose"), feed(-2, "c", "Black")]) === 2);
check("усе схоже → сцена, що була найдавніше, а не пропуск", pick([photo(1, "Cream", ["сцена:а"]), photo(2, "Cream", ["сцена:б"])], [feed(0, "а", "Cream"), feed(-3, "б", "Cream")]) === 2);
check("заміна посеред черги: дивимось і на наступний пост", pick([photo(1, "Cream", ["сцена:а"]), photo(2, "Cream", ["сцена:б"])], [feed(2, "а", "Rose")]) === 2);
check("фото, що виходило менше 14 днів тому, не беремо", pick([photo(1, "Cream", [], day(-13))], []) === null && pick([photo(1, "Cream", [], day(-14))], []) === 1);
check("«лише сторіс» не йде в стрічку", pick([photo(1, "Cream", ["лише сторіс"])], []) === null && pick([photo(1, "Cream", ["лише сторіс"])], [], "STORY") === 1);
check("сторіс бере зайвий кадр сцени, а єдиний береже для стрічки", pick([photo(1, "Cream", ["сцена:а"]), photo(2, "Cream", ["сцена:б"]), photo(3, "Cream", ["сцена:б"])], [], "STORY") !== 1);

console.log(`${fail ? "❌" : "✅"} feed-layout: ${ok} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
