/**
 * 29.12.2026 «Завдання дня» (domain/daily-tasks.ts + DailyTasksService) — без БД і мережі (Prisma, Telegram і Meta — підробки в пам'яті):
 *   A) коли надсилаємо; тексти без продажу й посилань; теми й тексти щодня інші;
 *   B) нові коментарі під нашими постами: перший запуск, приріст, наша відповідь;
 *   C) служба: раз на день, не дійшло — повтор, прибирання о 21:00, кнопки, вимикач;
 *   D) повідомлення: межі Telegram (copy_text 256, callback_data 64).
 * Run: npx tsx src/application/use-cases/marketing/daily-tasks.test.ts
 */
import assert from "node:assert/strict";
import { DailyTasksService, COMMENTS_KEY, type DailyTasksNotifier, type TaskRef } from "./DailyTasksService.js";
import { draftProblem } from "../threads/observer-rules.js";
import { commentKeyboard, commentText, planKeyboard, planText } from "../../../infrastructure/telegram/TelegramTasksNotifier.js";
import { recentInstagramMedia } from "../../../infrastructure/meta/instagram-media.js";
import { addDays } from "../../../shared/kyiv-time.js";
import { freshComments, IG_REPLIES, type IgMedia, mergeOpen, planDay, postTitle, SCENES, tasksDue, tasksKey, THREADS_QUERIES } from "../../../domain/daily-tasks.js";

const kyiv = (h: number, day = "2026-12-29") => new Date(`${day}T${String(h).padStart(2, "0")}:05:00+02:00`);

// ── A ──
assert.equal(tasksDue(kyiv(3)), null, "вночі — ні");
assert.equal(tasksDue(kyiv(10)), null);
assert.equal(tasksDue(kyiv(11)), "2026-12-29");
assert.equal(tasksDue(kyiv(19)), "2026-12-29");
assert.equal(tasksDue(kyiv(20)), null, "увечері вже не надсилаємо");

const texts = SCENES.flatMap((s) => s.texts);
assert.equal(new Set(texts).size, texts.length, "тексти не повторюються між темами");
for (const t of texts) {
  assert.equal(draftProblem(t, { text: "" }, []), null, `текст порушує правила коментарів: ${t}`);
  assert.ok(t.includes("?"), `кожен коментар — із запитанням: ${t}`);
}
for (const s of SCENES) for (const tag of s.tags) assert.match(tag, /^[\p{L}\d]+$/u, `хештег без пробілів і знаків: ${tag}`);
{
  const last = new Map<string, number>();
  for (let i = 0; i < 60; i++) {
    const p = planDay(addDays("2026-12-29", i));
    assert.equal(p.instagram.length, 3);
    assert.equal(p.comments.length, 3);
    assert.equal(new Set(p.comments.map((c) => c.text)).size, 3);
    assert.equal(new Set(p.threads.map((x) => x.url)).size, 2);
    for (const c of p.comments) {
      const prev = last.get(c.text);
      if (prev !== undefined) assert.ok(i - prev >= 10, `«${c.text}» повторено через ${i - prev} дн.`);
      last.set(c.text, i);
    }
  }
  assert.equal(last.size, texts.length, "за два місяці використано всі тексти");
}
assert.ok(THREADS_QUERIES.every((q) => q.split(" ").length <= 3));

// ── B ──
const media = (id: string, comments: number, daysAgo = 1): IgMedia => ({ id, url: `https://www.instagram.com/p/${id}/`, caption: `Пост ${id}\nдалі`, comments, at: new Date(kyiv(12).getTime() - daysAgo * 86_400_000) });
assert.deepEqual(freshComments(null, [media("a", 1), media("b", 0), media("old", 4, 40)], kyiv(12)).map((x) => [x.id, x.n]), [["a", 1]], "перший запуск: лише свіжі пости з коментарями");
assert.deepEqual(freshComments({ a: 1 }, [media("a", 3), media("new", 1), media("old", 0, 40)], kyiv(12)).map((x) => [x.id, x.n]), [["a", 2], ["new", 1]]);
assert.deepEqual(freshComments({ a: 3 }, [media("a", 2)], kyiv(12)), [], "коментар видалили — тиша");
assert.deepEqual(mergeOpen([{ id: "a", url: "u", title: "t", n: 1 }], [{ id: "a", url: "u", title: "t", n: 2 }, { id: "b", url: "u", title: "t", n: 1 }]).map((x) => [x.id, x.n]), [["a", 3], ["b", 1]]);
assert.equal(postTitle("\n\n  Рожевий  \nдругий"), "Рожевий");
assert.equal(postTitle(""), "пост без підпису");
assert.equal(postTitle("я".repeat(90)).length, 60);

{
  const calls: string[] = [];
  const graph = {
    get: async <T>(path: string): Promise<T> => {
      calls.push(path);
      return (path === "77" ? { instagram_business_account: { id: "555" } } : { data: [{ id: "1", permalink: "https://www.instagram.com/p/x/", comments_count: 2, timestamp: "2026-12-27T10:00:00+0000" }] }) as T;
    },
  };
  const got = await recentInstagramMedia(graph, { pageToken: "t", pageId: "77", igUserId: "" });
  assert.deepEqual(calls, ["77", "555/media"]);
  assert.equal(got?.[0]?.comments, 2);
  assert.equal(got?.[0]?.at.toISOString(), "2026-12-27T10:00:00.000Z");
  assert.equal(await recentInstagramMedia(graph, { pageToken: "", pageId: "77", igUserId: "" }), null);
  assert.equal(await recentInstagramMedia(graph, { pageToken: "t", pageId: "77", igUserId: "off" }), null, "Instagram відключено в CRM");
}

// ── C ──
function world() {
  const rows = new Map<string, unknown>();
  const w = {
    rows,
    now: kyiv(11),
    enabled: true,
    deliver: true,
    media: [] as IgMedia[] | null,
    log: [] as string[],
  };
  const setting = {
    findUnique: async ({ where }: { where: { key: string } }) => (rows.has(where.key) ? { key: where.key, value: structuredClone(rows.get(where.key)) } : null),
    create: async ({ data }: { data: { key: string; value: unknown } }) => {
      if (rows.has(data.key)) throw Object.assign(new Error("dup"), { code: "P2002" });
      rows.set(data.key, structuredClone(data.value));
    },
    upsert: async ({ where, update }: { where: { key: string }; update: { value: unknown } }) => void rows.set(where.key, structuredClone(update.value)),
    delete: async ({ where }: { where: { key: string } }) => void rows.delete(where.key),
  };
  const notifier: DailyTasksNotifier = {
    sendPlan: async (p, open): Promise<TaskRef[]> => (w.log.push(`plan ${p.day} open=${open.map((o) => o.id).join()}`), w.deliver ? [{ chatId: 1, messageId: 10 }] : []),
    sendComment: async (c) => (w.log.push(`comment ${c.id} +${c.n}`), w.deliver ? 1 : 0),
    closePlan: async (_r, done) => void w.log.push(`close ${done}`),
    remove: async (r) => void w.log.push(`remove ${r.length}`),
  };
  const svc = new DailyTasksService({
    prisma: { setting } as never,
    notifier,
    enabled: async () => w.enabled,
    media: async () => w.media,
    threads: async () => ({ auto: false, yesterday: 0 }),
    now: () => w.now,
  });
  return { w, svc, take: () => w.log.splice(0) };
}
{
  const { w, svc, take } = world();
  w.now = kyiv(4);
  w.media = [media("a", 1)];
  assert.equal(await svc.tick(), null);
  assert.equal(await svc.checkComments(), 0, "вночі не турбуємо");
  assert.deepEqual(take(), []);
  w.now = kyiv(9);
  assert.equal(await svc.checkComments(), 1);
  assert.equal(await svc.checkComments(), 0, "про той самий коментар — один раз");
  w.now = kyiv(11);
  assert.equal(await svc.tick(), "sent");
  assert.equal(await svc.tick(), null, "раз на день");
  assert.deepEqual(take(), ["comment a +1", "plan 2026-12-29 open=a"]);
  // Відповіли: лічильник уже з нашою відповіддю — хибного «нового коментаря» немає.
  w.media = [media("a", 2)];
  assert.match(await svc.answered("a"), /✅/);
  assert.equal(await svc.checkComments(), 0);
  assert.deepEqual((w.rows.get(COMMENTS_KEY) as { open: unknown[] }).open, []);
  assert.match(await svc.finish("2026-12-29", true), /Завтра/);
  assert.equal(await svc.finish("2026-12-29", true), "Уже позначено");
  assert.match(await svc.finish("2020-01-01", true), /неактуальний/);
  w.now = kyiv(21);
  assert.equal(await svc.tick(), "removed");
  assert.equal(await svc.tick(), null, "прибираємо один раз");
  assert.deepEqual(take(), ["close true", "remove 1"]);
}
{
  const { w, svc, take } = world();
  w.deliver = false;
  w.media = [media("a", 1)];
  assert.equal(await svc.tick(), null);
  assert.equal(w.rows.has(tasksKey("2026-12-29")), false, "не дійшло — ключ знято");
  assert.equal(await svc.checkComments(), 0);
  w.deliver = true;
  assert.equal(await svc.checkComments(), 1, "сповіщення повторюється, поки не дійде");
  assert.equal(await svc.tick(), "sent");
  take();
  w.enabled = false;
  w.media = [media("a", 9)];
  w.now = kyiv(12, "2026-12-30");
  assert.equal(await svc.tick(), null, "вимкнено в CRM");
  assert.equal(await svc.checkComments(), 0);
  w.enabled = true;
  w.media = null;
  assert.equal(await svc.checkComments(), 0, "Instagram не підключено");
  assert.deepEqual(take(), []);
}

// ── D ──
type Btn = { text: string; url?: string; callback_data?: string; copy_text?: { text: string } };
for (let i = 0; i < 20; i++) {
  const p = planDay(addDays("2026-12-29", i));
  const buttons = planKeyboard(p, { auto: false, yesterday: 0 }).inline_keyboard.flat() as Btn[];
  for (const b of buttons) {
    if (b.copy_text) assert.ok(b.copy_text.text.length <= 256);
    if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
    if (b.url) assert.match(b.url, /^https:\/\/www\.(threads|instagram)\.com\/[\x21-\x7e]+$/);
  }
  assert.equal(buttons.filter((b) => b.copy_text).length, 3);
  assert.ok(planText(p, [], { auto: false, yesterday: 0 }).length < 3500);
}
{
  const p = planDay("2026-12-29");
  const auto = planKeyboard(p, { auto: true, yesterday: 4 }).inline_keyboard.flat() as Btn[];
  assert.equal(auto.some((b) => b.text.startsWith("🧵")), false, "Threads коментує сам — шукати не треба");
  assert.match(planText(p, [], { auto: true, yesterday: 4 }), /За минулу добу: 4/);
  const t = commentText({ id: "1", url: "https://www.instagram.com/p/x/", title: "<b>Rose</b>", n: 2 });
  assert.match(t, /&lt;b&gt;Rose/);
  const kb = commentKeyboard({ id: "18091234567890123", url: "https://www.instagram.com/p/x/", title: "Rose", n: 1 }).inline_keyboard.flat() as Btn[];
  assert.deepEqual(kb.filter((b) => b.copy_text).map((b) => b.copy_text!.text), IG_REPLIES.map((r) => r.text), "готові відповіді — кнопками «📋»");
  assert.ok(kb.some((b) => b.url === "https://www.instagram.com/p/x/") && kb.some((b) => b.callback_data === "igc_ok:18091234567890123"));
  for (const r of IG_REPLIES) {
    assert.ok(r.text.length <= 256 && /профіл/.test(r.text), `відповідь запрошує в профіль: ${r.label}`);
    assert.doesNotMatch(r.text, /https?:|\d+\s?грн/, "посилання в коментарях не натискаються, ціни змінюються");
  }
  assert.match(planText(p, [{ id: "1", url: "https://www.instagram.com/p/x/", title: "Rose", n: 1 }], { auto: false, yesterday: 0 }), /Спершу/);
}
console.log("daily-tasks: ok");
