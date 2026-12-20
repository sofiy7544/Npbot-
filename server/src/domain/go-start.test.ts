import assert from "node:assert/strict";
import { goStartReply, goStartRequest, parseGoStart } from "./go-start.js";

let n = 0;
const ok = (name: string, fn: () => void) => { fn(); n++; console.log("✅", name); };

ok("go_q40-cream → q40-cream", () => assert.equal(parseGoStart("go_q40-cream"), "q40-cream"));
ok("великі літери → малі", () => assert.equal(parseGoStart("go_Q40-Ash"), "q40-ash"));
ok("пробіли довкола — ок", () => assert.equal(parseGoStart("  go_pt20-cream "), "pt20-cream"));
ok("лист очікування (wl_) — не наше", () => assert.equal(parseGoStart("wl_q40-cream"), null));
ok("порожньо / null", () => { assert.equal(parseGoStart(""), null); assert.equal(parseGoStart(null), null); });
ok("зайві символи — ні", () => { assert.equal(parseGoStart("go_q40 cream"), null); assert.equal(parseGoStart("go_../x"), null); assert.equal(parseGoStart("go_"), null); });
ok("задовге — ні", () => assert.equal(parseGoStart("go_" + "a".repeat(60)), null));
ok("запит із кольором і ціною", () =>
  assert.equal(goStartRequest({ name: "Stanley Quencher 40oz", color: "Ваніль (Cream)", price: 2200 }), "🛒 З сайту: хочу замовити Stanley Quencher 40oz, колір Ваніль (Cream) (2200 грн)."));
ok("колір уже в назві — не дублюємо", () =>
  assert.equal(goStartRequest({ name: "Чохол Rose", color: "Rose", price: 599 }), "🛒 З сайту: хочу замовити Чохол Rose (599 грн)."));
ok("без кольору", () => assert.equal(goStartRequest({ name: "Трубочки", color: null, price: 299 }), "🛒 З сайту: хочу замовити Трубочки (299 грн)."));
ok("відповідь без ШІ — товар, ціна, форма", () => {
  const t = goStartReply({ name: "Stanley Quencher 40oz", color: "Чорний", price: 2200 }, "FORM");
  assert.ok(t.startsWith("Вітаю💖 Ви обрали Stanley Quencher 40oz, колір Чорний — 2200 грн."));
  assert.ok(t.endsWith("\n\nFORM"));
});
console.log(`go-start: ${n} passed`);
