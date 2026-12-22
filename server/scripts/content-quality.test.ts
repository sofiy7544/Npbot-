/**
 * Автопілот: перевірка якості перед виходом, фото лише свого товару, без дублів після збою зв'язку,
 * «⛔ Зупинити все» для постів Threads, корисні пости Threads 4:1, перевірка після виходу, сповіщення.
 * Запуск: npm run test:content (потрібні Postgres і Redis, як для test:stage4). Нічого не публікує:
 * Meta і Threads — підробки в пам'яті.
 */
import "./stage4.env.js"; // має бути першим
import type { ContentPost } from "@prisma/client";
import { buildContainer } from "../src/main.container.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { ContentService, type ThreadsPublisherPort } from "../src/application/use-cases/marketing/ContentService.js";
import { ContentGenerator, nextThreadsFormat, usefulPostProblem, usefulTemplate, USEFUL_FORMATS } from "../src/application/use-cases/marketing/ContentGenerator.js";
import { MediaStore, makePhotoLoader } from "../src/infrastructure/media/ContentRenderer.js";
import { contentProblems, mentionedAmounts, threadsLength } from "../src/domain/content-quality.js";
import { photoMatchesProduct } from "../src/application/use-cases/media/MediaLibrary.js";
import { approvalCaption } from "../src/infrastructure/telegram/TelegramContentNotifier.js";
import { dailyReportText } from "../src/domain/daily-report.js";

let passed = 0;
let failed = 0;
function assert(cond: unknown, name: string, extra?: unknown) {
  if (cond) {
    passed++;
    console.log("✅", name);
  } else {
    failed++;
    console.error("❌", name, extra ?? "");
  }
}

const product = { price: 2200, oldPrice: null as number | null };
const ok = "Stanley Quencher 40oz у кольорі Cream — 2 200 ₴. Доставка Новою Поштою за 1–2 дні, передоплата 200 грн. Пишіть в Direct 💬 #stanley";

console.log("— Перевірка якості (чисті правила)");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: ok, product, generated: true }).length === 0, "нормальний підпис — без проблем");
assert(mentionedAmounts("2 200 ₴ або 2200 грн, 1199₴").join() === "2200,2200,1199", "суми в тексті розпізнаються з пробілами");
const wrong = contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: ok.replace("2 200", "1 900"), product, generated: true });
assert(wrong.some((p) => p.includes("1900") && p.includes("2200")), "ціна в тексті ≠ ціні товару → проблема", wrong);
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Було 2600 ₴, зараз 2200 ₴ — економія 400 ₴. Пишіть в Direct", product: { price: 2200, oldPrice: 2600 }, generated: true }).length === 0, "стара ціна й економія — дозволені");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Stay hydrated all day long with this amazing tumbler, order now", product: null, generated: true }).some((p) => p.includes("не українською")), "англійський текст ШІ → не українською");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Этот термокухоль — лучший выбор для ваших прогулок, пишите нам", product: null, generated: true }).some((p) => p.includes("російськ")), "російський текст → проблема");
assert(contentProblems({ kind: "STORY", channels: ["INSTAGRAM"], caption: "Stanley Quencher H2.0 FlowState 40oz — 2200 ₴. Пишіть в Direct 💬", product, generated: true }).length === 0, "сторіс з назвою моделі латиницею — українською, без проблем");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Вибачте, я не можу допомогти з цим запитом.", product: null, generated: true }).some((p) => p.includes("заглушк")), "відмова ШІ → проблема");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Lorem ipsum dolor sit amet, новинка вже тут", product: null, generated: false }).some((p) => p.includes("заглушк")), "Lorem ipsum → проблема");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "Новий колір [назва кольору] вже в наявності, пишіть", product: null, generated: false }).some((p) => p.includes("заглушк")), "«[назва …]» → проблема");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: "   ", product: null, generated: false }).some((p) => p.includes("порожній")), "порожній підпис → проблема");
assert(contentProblems({ kind: "POST", channels: ["INSTAGRAM"], caption: ok, headline: "Дуже-дуже довгий заголовок, який не влазить у сорок символів", product, generated: true }).some((p) => p.includes("Заголовок")), "задовгий заголовок на картинці → проблема");
const long = "Кава з собою — найкращий ранковий ритуал. ".repeat(14);
assert(threadsLength(long) > 500 && contentProblems({ kind: "POST", channels: ["THREADS"], caption: long, threadsCaption: long, product: null, generated: true }).some((p) => p.includes("задовгий")), "Threads > 500 → проблема (а не мовчазне обрізання)");
const prev = "Скільки води ви реально випиваєте за день — чесно, без прикрас?";
assert(contentProblems({ kind: "POST", channels: ["THREADS"], caption: prev, threadsCaption: "Скільки води ви реально випиваєте за день — чесно і без прикрас?", product: null, generated: true, recentThreads: [prev] }).some((p) => p.includes("повтор")), "майже повтор недавнього поста Threads → проблема");
assert(contentProblems({ kind: "POST", channels: ["THREADS"], caption: ok, threadsCaption: ok, product, generated: false }).length === 0, "Threads з правильною ціною — без проблем");

console.log("\n— Корисні пости Threads 4:1");
assert(nextThreadsFormat([]) === "tip", "перший пост — корисний (порада)");
assert(nextThreadsFormat(["tip", "question", "story", "compare"]) === "sell", "після 4 корисних — продаючий");
assert(nextThreadsFormat(["sell", "tip", "question", "story", "compare"]) !== "sell", "одразу після продаючого — знову корисний");
const afterSell = nextThreadsFormat(["question", "sell"]);
assert(afterSell !== "question" && afterSell !== "sell", "корисні формати чергуються, не повторюють останній", afterSell);
let sells = 0;
const hist: string[] = [];
for (let i = 0; i < 20; i++) {
  const f = nextThreadsFormat(hist);
  if (f === "sell") sells++;
  hist.unshift(f);
}
assert(sells === 4, "з 20 постів продаючих рівно 4 (1 на 5)", sells);
for (const f of USEFUL_FORMATS) {
  const t = usefulTemplate(f);
  assert(!usefulPostProblem(t) && contentProblems({ kind: "POST", channels: ["THREADS"], caption: t, threadsCaption: t, product: null, generated: true }).length === 0, `шаблон «${f}»: без ціни й посилань, проходить перевірку`, t);
}
assert(usefulPostProblem("Кухоль зараз 2200 ₴ — дешевше не буде") !== null, "корисний пост з ціною → проблема");
assert(usefulPostProblem("Деталі на stanleybrand.com.ua") !== null, "корисний пост з посиланням → проблема");
assert(usefulPostProblem("Купуйте поки є") !== null, "корисний пост з «купуйте» → проблема");

console.log("\n— Фото лише свого товару");
const q40cream = { sku: "q40-cream", model: "Quencher H2.0 FlowState", volume: "40oz", color: "Cream", name: "Stanley Quencher H2.0 FlowState 40oz" };
assert(photoMatchesProduct(["q40-cream"], q40cream), "тег з артикулом — підходить");
assert(photoMatchesProduct(["quencher", "40oz", "cream"], q40cream), "модель + об'єм + колір — підходить");
assert(photoMatchesProduct(["quencher", "кремовий"], q40cream) || photoMatchesProduct(["quencher", "cream"], q40cream), "колір українською або англійською");
assert(!photoMatchesProduct(["quencher", "40oz", "black"], q40cream), "інший колір — не підходить");
assert(!photoMatchesProduct(["quencher", "30oz", "cream"], q40cream), "інший об'єм — не підходить");
assert(!photoMatchesProduct(["quencher", "40oz"], q40cream), "кольоровий товар, а на фото колір не позначено — не підходить");
assert(!photoMatchesProduct(["protour", "cream"], q40cream), "інша модель — не підходить");
assert(!photoMatchesProduct(["stanley", "cream"], q40cream), "лише «stanley» — не підходить");
assert(!photoMatchesProduct([], q40cream), "фото без тегів — не підходить");
assert(photoMatchesProduct(["quencher 40oz cream"], q40cream), "підпис однією фразою без ком — підходить");
assert(!photoMatchesProduct(["quencher 30oz cream"], q40cream), "фраза з іншим об'ємом — не підходить");

console.log("\n— Підтвердження в Telegram показує текст Threads");
const draft = {
  id: 7n,
  kind: "POST",
  channels: ["INSTAGRAM", "FACEBOOK", "THREADS"],
  caption: ok.repeat(3),
  threadsCaption: "Скільки води ви реально випиваєте за день?",
  threadsFormat: "question",
  scheduledAt: null,
  error: "⚠️ Перевірка якості: Підпис: ціна 1900 ₴ не збігається з ціною товару 2200 ₴",
} as unknown as ContentPost;
const cap = approvalCaption(draft);
assert(cap.length <= 1024, "підпис до фото ≤ 1024 символів", cap.length);
assert(cap.includes("🧵 Threads (питання, лише текст)") && cap.includes("Скільки води"), "видно окремий текст для Threads і його формат", cap);
assert(cap.includes("⚠️ Перевірка якості"), "видно, що знайшла перевірка", cap);

console.log("\n— Щоденний звіт: рядок про публікації");
const rep = dailyReportText({ day: "2026-12-18", created: { n: 0, sum: 0 }, delivered: { n: 0, sum: 0 }, failed: 0, attention: { newOrders: 0, confirmedNoTtn: 0, receipts: 0, unreadDialogs: 0 }, lowStock: [], content: { published: 2, failed: 1, awaiting: 3, checkIssues: 1 } });
assert(rep.includes("📣 Публікації: вийшло <b>2</b> · не вийшло <b>1</b> · чекають ✅ <b>3</b> · з розбіжністю після виходу <b>1</b>"), "звіт показує, скільки вийшло / не вийшло / чекає", rep);
const rep0 = dailyReportText({ day: "2026-12-18", created: { n: 0, sum: 0 }, delivered: { n: 0, sum: 0 }, failed: 0, attention: { newOrders: 0, confirmedNoTtn: 0, receipts: 0, unreadDialogs: 0 }, lowStock: [], content: { published: 0, failed: 0, awaiting: 0, checkIssues: 0 } });
assert(!rep0.includes("Публікації"), "немає публікацій — рядка немає");

// ── З базою ─────────────────────────────────────────────────
const c = await buildContainer();
const prisma = c.prisma;
const SKU = "cq-test-q40";
try {
  console.log("\n— Публікація: перевірка перед виходом, дублі, Threads, перевірка після виходу");
  await prisma.contentPost.deleteMany();
  await prisma.product.upsert({
    where: { sku: SKU },
    update: { price: 2200, isActive: true, inStock: true, stockQty: null },
    create: { sku: SKU, name: "Stanley Quencher H2.0 FlowState 40oz", model: "Quencher H2.0 FlowState", volume: "40oz", color: "Cream", category: "tumbler", price: 2200, isActive: true, inStock: true },
  });
  const alerts: string[] = [];
  const calls = { publish: 0, find: 0, verify: 0, thPublish: [] as (string | null | undefined)[] };
  let findResult: "none" | "found" | "error" = "none";
  let verifyNote: string | null = null;
  const publisher = {
    isMock: false,
    async publish(v: { channels: string[] }) {
      calls.publish++;
      return { results: Object.fromEntries(v.channels.map((ch) => [ch, { id: `${ch}-${calls.publish}`, permalink: `https://example.com/${ch}` }])), errors: {} };
    },
    async findRecent() {
      calls.find++;
      if (findResult === "error") throw new Error("Meta недоступна");
      return findResult === "found" ? { id: "already-1", permalink: "https://example.com/already" } : null;
    },
    async verify() {
      calls.verify++;
      return verifyNote;
    },
  };
  const threads: ThreadsPublisherPort = {
    connected: true,
    async publish(v) {
      calls.thPublish.push(v.imageUrl);
      return { id: `th-${calls.thPublish.length}`, permalink: null };
    },
    async findRecent() {
      return null;
    },
    async verifyPost() {
      return null;
    },
    async isPaused() {
      return false;
    },
  };
  const media = new MediaStore(process.env.MEDIA_DIR!);
  const svc = new ContentService({
    prisma,
    settings: c.settings,
    generator: new ContentGenerator(() => null),
    publisher: publisher as never,
    media,
    loadPhoto: makePhotoLoader(() => ""),
    publicUrl: () => "https://hub.example.com",
    notifier: null,
    threads,
    alert: async (html) => void alerts.push(html),
  });
  const mk = (data: Partial<ContentPost>) =>
    prisma.contentPost.create({
      data: {
        kind: "POST",
        channels: ["INSTAGRAM", "FACEBOOK"],
        productSku: SKU,
        headline: "Quencher 40oz",
        caption: ok,
        imageFile: null,
        status: "SCHEDULED",
        scheduledAt: new Date(Date.now() - 60_000),
        createdBy: "ai",
        ...(data as object),
      },
    });
  const img = await media.save("c-post", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  // 1) Неправильна ціна в тексті ШІ — блок одразу, без спроб публікації, сповіщення власниці.
  let p = await mk({ caption: ok.replace("2 200", "1 900"), imageFile: img });
  p = await svc.publishOne(p.id);
  assert(p.status === "FAILED" && p.attempts === 0 && calls.publish === 0, "ціна ≠ ціні товару → не публікуємо, одразу «помилка»", p);
  assert(p.error?.startsWith("⚠️ Перевірка якості") && alerts.at(-1)?.includes("не пройшла перевірка"), "причина в CRM і повідомлення в Telegram", alerts.at(-1));

  // 2) Товар закінчився до часу публікації.
  await prisma.product.update({ where: { sku: SKU }, data: { inStock: false } });
  p = await svc.publishOne((await mk({ imageFile: img })).id);
  assert(p.status === "FAILED" && calls.publish === 0 && /закінчився/.test(p.error ?? ""), "товар закінчився → пост про нього не виходить", p.error);
  await prisma.product.update({ where: { sku: SKU }, data: { inStock: true } });

  // 3) Звичайна публікація + перевірка після виходу.
  p = await svc.publishOne((await mk({ imageFile: img })).id);
  assert(p.status === "PUBLISHED" && calls.publish === 1 && calls.find === 0, "нормальний пост виходить (перша спроба — без пошуку дублів)");
  assert(p.checkNote === "ok" && calls.verify === 2, "після виходу перечитали Instagram і Facebook — усе збігається", p.checkNote);

  // 4) Перевірка після виходу знайшла розбіжність → запис і повідомлення (нічого не видаляємо).
  verifyNote = "текст відрізняється від підготовленого";
  p = await svc.publishOne((await mk({ imageFile: img })).id);
  assert(p.status === "PUBLISHED" && /відрізняється/.test(p.checkNote ?? "") && alerts.at(-1)?.includes("🔎"), "розбіжність після виходу → у CRM і в Telegram", p.checkNote);
  verifyNote = null;

  // 5) Повтор після збою: пост уже вийшов (таймаут) → не публікуємо вдруге.
  const before = calls.publish;
  findResult = "found";
  p = await svc.publishOne((await mk({ imageFile: img, attempts: 1 })).id);
  const ids = p.externalIds as Record<string, { id: string; recovered?: boolean }>;
  assert(p.status === "PUBLISHED" && calls.publish === before && ids.INSTAGRAM?.recovered === true, "повтор: публікацію знайдено → другої не робимо", p.externalIds);

  // 6) Не змогли перевірити, чи вийшло → не публікуємо наосліп, спробуємо пізніше.
  findResult = "error";
  p = await svc.publishOne((await mk({ imageFile: img, attempts: 1 })).id);
  assert(p.status === "SCHEDULED" && calls.publish === before && /не вдалося перевірити/.test(p.error ?? ""), "перевірка недоступна → не публікуємо наосліп", p.error);
  findResult = "none";

  // 7) Threads: корисний пост — лише текст; продаючий — з карткою.
  p = await svc.publishOne((await mk({ channels: ["THREADS"], imageFile: img, threadsCaption: usefulTemplate("tip"), threadsFormat: "tip" })).id);
  assert(p.status === "PUBLISHED" && calls.thPublish.at(-1) === null, "корисний пост Threads — без картинки з ціною", calls.thPublish);
  p = await svc.publishOne((await mk({ channels: ["THREADS"], imageFile: img, threadsCaption: "Quencher 40oz Cream — 2200 ₴. Який колір обрали б ви?", threadsFormat: "sell" })).id);
  assert(p.status === "PUBLISHED" && /^https:\/\/hub\.example\.com\/media\//.test(String(calls.thPublish.at(-1))), "продаючий пост Threads — з карткою товару", calls.thPublish);

  // 8) Завис у «публікується» (перезапуск) → назад у чергу як повтор (з пошуком дубля).
  const stuck = await mk({ imageFile: img, status: "PUBLISHING" });
  await prisma.$executeRaw`UPDATE "ContentPost" SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '20 minutes' WHERE id = ${stuck.id}`;
  assert((await svc.recoverStuck()) === 1, "завислий пост знайдено");
  const back = await prisma.contentPost.findUniqueOrThrow({ where: { id: stuck.id } });
  assert(back.status === "SCHEDULED" && back.attempts === 1, "повернуто в чергу як повтор (перед ним — перевірка, чи вийшло)", back);

  // 9) «⛔ Зупинити все»: Threads прибирається з черги; пости лише для Threads — пропускаються.
  await prisma.contentPost.deleteMany();
  const mixed = await mk({ channels: ["INSTAGRAM", "THREADS"], imageFile: img, threadsCaption: usefulTemplate("tip") });
  const only = await mk({ channels: ["THREADS"], threadsCaption: usefulTemplate("question"), status: "DRAFT" });
  const published = await mk({ channels: ["THREADS"], threadsCaption: usefulTemplate("fact"), status: "PUBLISHED" });
  assert((await svc.stopThreads()) === 2, "зупинка зачепила 2 неопубліковані пости");
  const m2 = await prisma.contentPost.findUniqueOrThrow({ where: { id: mixed.id } });
  const o2 = await prisma.contentPost.findUniqueOrThrow({ where: { id: only.id } });
  const p2 = await prisma.contentPost.findUniqueOrThrow({ where: { id: published.id } });
  assert(m2.channels.join() === "INSTAGRAM" && m2.status === "SCHEDULED", "Instagram + Threads → лишився лише Instagram");
  assert(o2.status === "REJECTED", "пост лише для Threads → пропущено");
  assert(p2.status === "PUBLISHED", "уже опублікований не чіпаємо");

  // 10) Автопілот «повністю сам»: текст з проблемою не йде в чергу, а чекає ✅ + повідомлення.
  await prisma.contentPost.deleteMany();
  const badGen = {
    async generate() {
      return { text: { headline: "Quencher 40oz", subline: "", caption: "Stay hydrated all day with this tumbler, order now in Direct" }, by: "ai" as const };
    },
    async threadsCaption() {
      return { text: usefulTemplate("tip"), by: "ai" as const, format: "tip" as const };
    },
  };
  const autoSvc = new ContentService({
    prisma,
    settings: c.settings,
    generator: badGen as never,
    publisher: publisher as never,
    media,
    loadPhoto: async () => null,
    publicUrl: () => "https://hub.example.com",
    notifier: null,
    threads,
    alert: async (html) => void alerts.push(html),
  });
  const draftPost = await autoSvc.create({ kind: "POST", sku: SKU, by: "autopilot", status: "SCHEDULED", scheduledAt: new Date(Date.now() + 3_600_000), slotKey: "POST:test-auto", channels: ["INSTAGRAM"] });
  assert(draftPost.status === "DRAFT" && draftPost.error?.includes("не українською"), "режим «повністю сам» + проблема → чернетка на ✅, а не в чергу", draftPost);

  // 11) Без фото товару в продакшені — картку з порожньою рамкою не робимо.
  const strictSvc = new ContentService({
    prisma,
    settings: c.settings,
    generator: new ContentGenerator(() => null),
    publisher: publisher as never,
    media,
    loadPhoto: async () => null,
    publicUrl: () => "https://hub.example.com",
    notifier: null,
    requireProductPhoto: true,
  });
  let photoErr = "";
  await strictSvc.create({ kind: "POST", sku: SKU, by: "autopilot", channels: ["INSTAGRAM"] }).catch((e) => (photoErr = String(e)));
  assert(/фото товару/.test(photoErr), "фото товару не завантажилось → картку не робимо", photoErr);

  // 12) Власний текст задовгий для Threads — пояснення замість обрізання.
  let longErr = "";
  await svc.create({ kind: "POST", by: "crm:owner", text: long, channels: ["THREADS"] }).catch((e) => (longErr = String(e)));
  assert(/задовгий для Threads/.test(longErr), "задовгий текст для Threads → підказка, без обрізання", longErr);
} finally {
  await prisma.contentPost.deleteMany();
  await prisma.product.deleteMany({ where: { sku: SKU } });
  await closePrisma().catch(() => undefined);
  await closeRedis().catch(() => undefined);
}

console.log(`\n${failed ? "❌" : "✅"} content-quality: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
