/**
 * Етап 8 — Threads: авто-відповіді під НАШИМИ постами і «пости за посиланням» (без keyword_search).
 *
 *  - рейки авто-відповідей (100/добу, ≥ 60 с + пауза, 500 символів, посилання, ціни з каталогу, персональні дані,
 *    повтори) і передача менеджеру (скарга, негатив, замовлення / доставка, повернення, лайка, спам, сумнів ШІ);
 *  - вузький виняток у ConversationService: інші канали, чужі пости, інші автори — як і раніше заборонено;
 *  - перемикач «Авто-відповіді під нашими постами» типово УВІМКНЕНО; «⛔ Зупинити все» вимикає і його;
 *  - сповіщення адмінам — лише в особисті чати; робочі групи в «Спостереженні» мовчать (ChatModeGuard);
 *  - oEmbed: успіх (лише показ, не зберігається й не йде в ШІ), токен застосунку, помилка → «вставте текст»;
 *  - пости за посиланням: навчання → пам'ять, 1–3 чернетки, «Відправити» лише якщо API дозволяє (кеш), «Скопіювати»;
 *  - команда /threads і посилання в боті — лише адмінам в особистому чаті; щотижневий звіт; Data deletion callback.
 *
 * Реальні Threads / ШІ / Telegram НЕ викликаються: fetch, ШІ й Telegram API — заглушки.
 * УВАГА: очищає таблиці Threads, діалоги THREADS, IntegrationSecret і Setting у тестовій базі.
 *   npm run test:stage8
 */
import "./stage8.env.js"; // має бути першим
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import { Api, Bot } from "grammy";
import type { Update } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { ThreadsClient } from "../src/infrastructure/threads/ThreadsClient.js";
import { ThreadsSender, ThreadsService, type HandoffInfo } from "../src/application/use-cases/threads/ThreadsService.js";
import { ThreadsObserver } from "../src/application/use-cases/threads/ThreadsObserver.js";
import { ThreadsAutoReply, AUTO_NEXT_KEY } from "../src/application/use-cases/threads/ThreadsAutoReply.js";
import { CAP_KEY, ThreadsLinks, parseThreadsUrl, splitLinkMessage, strongReplyText } from "../src/application/use-cases/threads/ThreadsLinks.js";
import {
  AUTO_AUTHOR,
  AUTO_DAILY_CAP,
  aiHandoffReason,
  badLinks,
  canAutoSend,
  handoffReason,
  mentionedPrices,
  nextAutoSlot,
  replyProblem,
  withReplyUtm,
} from "../src/application/use-cases/threads/auto-reply-rules.js";
import { SETTINGS_DEFAULTS } from "../src/application/use-cases/admin/SettingsService.js";
import { Catalog } from "../src/infrastructure/catalog/Catalog.js";
import { TelegramAdminNotifier } from "../src/infrastructure/telegram/TelegramAdminNotifier.js";
import { ChatModeRefused, installSendGuard } from "../src/infrastructure/telegram/ChatModeGuard.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";
import { LiveTokens } from "../src/presentation/http/live-routes.js";
import type { LlmClient, LlmRequest } from "../src/application/ports/llm.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 900));
  }
}

const OWNER = process.env.ADMIN_API_TOKEN!;
const ADMINS = [6967457696, 6194446543];
const H = 3_600_000;
// 13.12.2026 12:00 за Києвом (UTC+2).
const NOON = new Date("2026-12-13T10:00:00Z");
const TOKEN_A = "THAA" + "x".repeat(60) + "tokA";
const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef".repeat(2);
const OEMBED_SECRET_TEXT = "ТЕКСТ-З-OEMBED-НЕ-ДЛЯ-ШІ";

// ── Заглушка Threads Graph API ─────────────────────────────────
type TReq = { method: string; path: string; params: Record<string, string> };
type Fake = {
  reqs: TReq[];
  posts: unknown[];
  replies: Record<string, unknown[]>;
  oembed: "ok" | "needToken" | "fail";
  replyCap: "allow" | "deny";
  mentions?: unknown[];
};
function threadsFetch(fake: Fake): typeof fetch {
  let n = 0;
  return (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : u.searchParams);
    const path = u.pathname.replace(/^\/v1\.0/, "");
    fake.reqs.push({ method, path, params });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/oembed") {
      if (fake.oembed === "fail") return json(404, { error: { message: "Post not found", code: 100 } });
      if (fake.oembed === "needToken" && !params.access_token) return json(401, { error: { message: "An access token is required", code: 190 } });
      return json(200, { type: "rich", version: "1.0", provider_name: "Threads", provider_url: "https://www.threads.com/", width: 540, html: `<blockquote class="text-post-media">${OEMBED_SECRET_TEXT}</blockquote><script src="https://www.threads.com/embed.js"></script>` });
    }
    if (path === "/me") return json(200, { id: "17841400000000001", username: "stansmay.ua" });
    if (path === "/me/threads") return json(200, { data: fake.posts });
    if (/\/mentions$/.test(path)) return fake.mentions ? json(200, { data: fake.mentions }) : json(403, { error: { message: "Application does not have permission for this action", code: 10 } });
    if (/\/replies$/.test(path)) return json(200, { data: fake.replies[path.split("/")[1]!] ?? [] });
    if (method === "POST" && /\/threads$/.test(path)) {
      // Відповідь на чужий пост (не наш і не коментар під нашим) — дозвіл залежить від сценарію.
      const foreign = params.reply_to_id && !/^(c\d|own)/.test(params.reply_to_id);
      if (foreign && fake.replyCap === "deny") return json(403, { error: { message: "Application does not have permission for this action", code: 10 } });
      return json(200, { id: `cont${++n}` });
    }
    if (method === "POST" && /\/threads_publish$/.test(path)) return json(200, { id: `media${n}` });
    if (/^\/cont\d+$/.test(path)) return json(200, { status: "FINISHED" });
    if (/^\/media\d+$/.test(path)) return json(200, { permalink: `https://www.threads.com/@stansmay.ua/post/${path.slice(1)}` });
    return json(404, { error: { message: `no route ${path}`, code: 803 } });
  }) as unknown as typeof fetch;
}
const posts = (f: Fake) => f.reqs.filter((r) => r.method === "POST" && r.path.endsWith("/threads"));

// ── Заглушка ШІ ───────────────────────────────────────────────
type ReplyOut = { reply: string; intent: string; confidence: number; handoff: boolean; reason: string };
type LlmFake = { calls: LlmRequest[]; reply: (comment: string) => ReplyOut; link: () => unknown };
function llmFake(f: LlmFake): LlmClient {
  return {
    provider: "openai",
    async chat(req: LlmRequest) {
      f.calls.push(req);
      const name = req.json?.name;
      const m0 = req.messages[0];
      const content = m0 && "content" in m0 ? String(m0.content) : "";
      const comment = /Коментар @[^:]*: «([\s\S]*)»$/.exec(content)?.[1] ?? "";
      const out = name === "threads_reply" ? f.reply(comment) : name === "threads_link" ? f.link() : { insights: [] };
      return { stop: "end", text: JSON.stringify(out), toolCalls: [] };
    },
  };
}

const CATALOG = Catalog.fromItems([
  { sku: "q40-rose", name: "Stanley Quencher 40oz", model: "Quencher", volume: "40oz", color: "Rose", category: "cups", price: 1490, oldPrice: 1790, inStock: true, status: "active", desc: "" },
  { sku: "q30-black", name: "Stanley Quencher 30oz", model: "Quencher", volume: "30oz", color: "Black", category: "cups", price: 1290, inStock: true, status: "active", desc: "" },
]);

async function main() {
  // ═══ 1. Рейки й передача менеджеру (чисті функції) ═══════════════
  const ho: [string, string, string | null][] = [
    ["скарга", "Кухоль протікає, це брак!", "скарга"],
    ["негатив", "Ненавиджу таке обслуговування 😡", "негатив"],
    ["проблема із замовленням", "Де моє замовлення? Досі не прийшло", "замовленням"],
    ["доставка (рос.)", "Мой заказ до сих пор не пришел", "замовленням"],
    ["повернення", "Хочу повернути гроші за кухоль", "повернення"],
    ["лайка", "бля, знову не той колір", "лайка"],
    ["спам", "Заробіток у крипті від 1000$ на день, пиши мені", "спам"],
    ["чуже посилання", "Дивіться тут https://cheap-cups.example/sale", "спам"],
    ["персональні дані", "Мій номер 067 123 45 67, передзвоніть", "персональні"],
    ["питання про ціну — можна", "Скільки коштує Quencher 40oz?", null],
    ["похвала — можна", "Дуже гарний колір! Сукня в тон 😍", null],
    ["питання про доставку — можна", "А доставка у Львів є?", null],
  ];
  for (const [label, text, want] of ho) {
    const got = handoffReason(text);
    assert(want === null ? got === null : !!got && got.includes(want), `менеджеру: ${label}`, got);
  }
  assert(aiHandoffReason({ intent: "praise", confidence: 0.55 })?.includes("низька впевненість") === true, "низька впевненість ШІ (< 0.7) → менеджеру");
  assert(aiHandoffReason({ intent: "refund", confidence: 0.99 }) === "повернення / гроші назад" && aiHandoffReason({ intent: "price", confidence: 0.9, handoff: true, reason: "незрозуміло" })?.startsWith("ШІ:") === true, "ШІ: тип «повернення» або handoff=true → менеджеру");
  assert(aiHandoffReason({ intent: "price", confidence: 0.92 }) === null, "впевнена відповідь на питання — можна");

  const ctx = { catalogPrices: [1490, 1790, 1290], recent: ["Дякуємо! Quencher 40oz — 1490 грн, замовити можна на сайті 🙌"] };
  const utm = withReplyUtm("Замовити: https://stanleybrand.com.ua/go/ або www.stanleybrand.com.ua");
  assert(utm.includes("https://stanleybrand.com.ua/go/?utm_source=threads&utm_medium=reply") && utm.includes("https://stanleybrand.com.ua/?utm_source=threads&utm_medium=reply"), "посилання на сайт — https + utm_source=threads&utm_medium=reply", utm);
  assert(replyProblem(utm, ctx) === null && replyProblem("Пишіть https://t.me/StanSmayBot або @StanSmayBot", ctx) === null, "дозволено: сайт з utm і бот");
  assert(!!replyProblem("Деталі: https://stanleybrand.com.ua/go/", ctx)?.includes("посилання"), "сайт без utm — ні");
  assert(!!replyProblem("http://stanleybrand.com.ua/?utm_source=threads&utm_medium=reply", ctx) && !!replyProblem("Дивіться https://rozetka.com.ua", ctx) && !!replyProblem("Спитайте @rivalcups", ctx), "http, чужий сайт, чужа @згадка — ні");
  assert(badLinks("t.me/StanSmayBot").length === 1, "бот без https — ні");
  assert(!!replyProblem("а".repeat(501), ctx)?.includes("задовга") && replyProblem("а".repeat(500), ctx) === null, "≤ 500 символів");
  assert(mentionedPrices("Quencher — 1 490 ₴, а було ₴1790; 30oz за 1290грн").join() === "1490,1790,1290", "ціни в тексті розпізнаються (₴, грн, пробіли)");
  assert(!!replyProblem("Quencher 40oz зараз 999 грн!", ctx)?.includes("не з каталогу") && replyProblem("Quencher 40oz — 1490 грн, 30oz — 1290 грн", ctx) === null, "ціни — лише з каталогу");
  assert(!!replyProblem("Наберіть нас: +380 67 123 45 67", ctx)?.includes("персональні") && !!replyProblem("ТТН 20450000000001 вже в дорозі", ctx), "без персональних даних (телефон, ТТН)");
  assert(!!replyProblem("Дякуємо! Quencher 40oz — 1490 грн, замовити можна на сайті 🙌!", ctx)?.includes("повтор"), "майже повтор недавньої відповіді — ні");
  assert(replyProblem("Відправимо з Одеси, передоплата 200 грн, решта при отриманні", ctx) === null && !!replyProblem("Кухоль за 200 грн!", ctx) && !!replyProblem("Передоплата 300 грн", ctx), "«передоплата 200 грн» — умова магазину, а не ціна; інші суми — ні");
  {
    const line = "\n\nУсі кольори й ціни тут: https://stanleybrand.com.ua/go/?utm_source=threads&utm_medium=reply";
    const c2 = { ...ctx, recent: [`Так, доставка у Львів є 🙌${line}`] };
    assert(replyProblem(`Рожевий зараз є${line}`, c2) === null && !!replyProblem(`Так, доставка у Львів є!${line}`, c2)?.includes("повтор"), "спільне запрошення — не повтор, та сама відповідь — повтор");
  }
  const t0 = NOON;
  assert(canAutoSend({ now: t0, sentToday: AUTO_DAILY_CAP, lastAt: null, nextAllowedAt: null }).ok === false && AUTO_DAILY_CAP === 100, "≤ 100 авто-відповідей на добу");
  assert(!canAutoSend({ now: t0, sentToday: 1, lastAt: new Date(t0.getTime() - 59_000), nextAllowedAt: null }).ok, "≥ 60 с між відповідями");
  assert(!canAutoSend({ now: t0, sentToday: 1, lastAt: new Date(t0.getTime() - 61_000), nextAllowedAt: new Date(t0.getTime() + 5_000) }).ok, "плюс випадкова пауза");
  const slots = [0, 0.999].map((r) => (nextAutoSlot(t0, () => r).getTime() - t0.getTime()) / 1000);
  assert(slots[0] === 60 && slots[1]! > 60 && slots[1]! <= 150, "наступна — 60 с + до 90 с випадково", slots);

  // ═══ 2. Перемикач типово УВІМКНЕНО ═════════════════════════════
  const sql = readFileSync(resolve(import.meta.dirname, "../prisma/migrations/7_threads_auto_links/migration.sql"), "utf8");
  assert(SETTINGS_DEFAULTS["threadsReplies.auto"] === true && /INSERT INTO "Setting"[\s\S]*'threadsReplies\.auto', 'true'::jsonb[\s\S]*ON CONFLICT \("key"\) DO NOTHING/.test(sql), "«Авто-відповіді під нашими постами» — типово увімкнено (налаштування + міграція, вибір власника не перезаписує)");

  const c = await buildContainer();
  const prisma = c.prisma;
  const redis = c.redis;
  await prisma.threadsComment.deleteMany();
  await prisma.threadsObserved.deleteMany();
  await prisma.threadsInsight.deleteMany();
  await prisma.threadsLink.deleteMany();
  await prisma.replyDraft.deleteMany();
  await prisma.conversation.deleteMany({ where: { channel: { in: ["THREADS"] } } });
  await prisma.conversation.deleteMany({ where: { externalThreadId: { startsWith: "s8-" } } });
  await prisma.setting.deleteMany();
  for (const pat of ["thobs:*", "thlink:*", "threads:*"]) {
    const ks = await redis.keys(pat);
    if (ks.length) await redis.del(...ks);
  }
  assert((await c.settings.all())["threadsReplies.auto"] === true, "без запису в базі — увімкнено");
  // 18.12.2026: типово в «Діалогах» лише Telegram; етап 8 перевіряє Threads — вмикаємо канал (вимкнений Threads — test:dialogs).
  assert(!(await c.settings.get("dialogs.channels")).includes("THREADS"), "типово Threads у «Діалогах» вимкнено");
  await c.settings.update({ "dialogs.channels": ["TELEGRAM", "THREADS"] }, "test");

  // ═══ 3. Авто-відповіді під нашими постами ═══════════════════════
  const fake: Fake = { reqs: [], posts: [], replies: {}, oembed: "ok", replyCap: "deny" };
  const client = new ThreadsClient({ fetch: threadsFetch(fake), timeoutMs: 2000 });
  let now = NOON;
  const lf: LlmFake = {
    calls: [],
    reply: (comment) => {
      if (/Скільки коштує/.test(comment)) return { reply: "Quencher 40oz Rose — 1490 грн 🙌 Замовити: https://stanleybrand.com.ua/go/", intent: "price", confidence: 0.93, handoff: false, reason: "" };
      if (/30oz/.test(comment)) return { reply: "Так, 30oz Black є в наявності — 1290 грн. Пишіть у Telegram @StanSmayBot", intent: "question", confidence: 0.9, handoff: false, reason: "" };
      if (/Класний/.test(comment)) return { reply: "Дякуємо! ❤️", intent: "praise", confidence: 0.55, handoff: false, reason: "" };
      if (/знижк/.test(comment)) return { reply: "Зараз Quencher 40oz лише 999 грн!", intent: "price", confidence: 0.95, handoff: false, reason: "" };
      return { reply: "Перепрошуємо! Напишіть нам у Telegram @StanSmayBot — розберемося", intent: "complaint", confidence: 0.9, handoff: true, reason: "скарга" };
    },
    link: () => ({ relevant: false, why: "", insights: [], drafts: [] }),
  };
  const llm = { client: llmFake(lf), model: "gpt-5.5" };
  const handoffs: HandoffInfo[] = [];
  // Telegram: справжня сторожа режимів на заглушці API.
  await c.telegramChats.ensureDefaults();
  const tgCalls: { method: string; chat: unknown; text: string }[] = [];
  const tgApi = new Api("123456:TEST-TOKEN");
  tgApi.config.use(async (_prev, method, payload) => {
    const p = payload as { chat_id?: unknown; text?: string };
    tgCalls.push({ method, chat: p.chat_id, text: String(p.text ?? "") });
    return { ok: true, result: { message_id: tgCalls.length, date: 0, chat: { id: Number(p.chat_id), type: "private" } } } as never;
  });
  installSendGuard(tgApi, c.telegramChats);
  const adminNotifier = new TelegramAdminNotifier(() => tgApi, () => ADMINS, () => "https://hub.example.com");

  let threads!: ThreadsService;
  let auto!: ThreadsAutoReply;
  const conversations = new ConversationService(prisma, new ThreadsSender(() => threads), () => auto);
  threads = new ThreadsService({
    client, redis, runtime: c.runtime, prisma, conversations, publicUrl: () => "https://hub.example.com", llm: () => llm,
    now: () => now, sleep: async () => undefined, pollIntervalMs: 1,
    settings: c.settings, catalog: CATALOG,
    memory: async () => "Пам'ять Threads (прийоми, що працюють; використовуй, якщо пасують):\n[1] Питання до автора — запрошує до розмови",
    handoff: { handoff: async (i) => { handoffs.push(i); await adminNotifier.handoff(i); } },
    afterPoll: () => auto.processDue(),
  });
  auto = new ThreadsAutoReply({ prisma, redis, settings: c.settings, threads, conversations: () => conversations, now: () => now, random: () => 0 });
  await c.runtime.set({ THREADS_TOKEN: TOKEN_A, THREADS_USER_ID: "17841400000000001", THREADS_USERNAME: "stansmay.ua", THREADS_APP_ID: APP_ID, THREADS_APP_SECRET: APP_SECRET, THREADS_TOKEN_ISSUED: NOON.toISOString(), THREADS_TOKEN_EXPIRES: new Date(NOON.getTime() + 59 * 24 * H).toISOString() }, "test", "integration.connect");

  const iso = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();
  fake.posts = [{ id: "own1", text: "Quencher 40oz Rose вже в наявності", timestamp: iso(180), permalink: "https://www.threads.com/@stansmay.ua/post/OWN1" }];
  fake.replies.own1 = [
    { id: "c1", text: "Скільки коштує Quencher 40oz?", username: "olena.k", timestamp: iso(30), permalink: "https://www.threads.com/@olena.k/post/C1" },
    { id: "c2", text: "Кухоль протікає, це брак! Хочу повернути гроші", username: "ivan.p", timestamp: iso(25) },
    { id: "c3", text: "Класний колір", username: "maria", timestamp: iso(20) },
    { id: "c4", text: "А 30oz у чорному є?", username: "petro", timestamp: iso(15) },
    { id: "c5", text: "наша власна відповідь", username: "stansmay.ua", is_reply_owned_by_me: true },
  ];
  const fresh = await threads.pollReplies();
  const drafts = await prisma.replyDraft.findMany({ orderBy: { id: "asc" }, include: { conversation: true } });
  const by = (u: string) => drafts.find((d) => d.conversation.title === `@${u}`)!;
  assert(fresh === 4 && drafts.length === 4, "4 нові коментарі під нашим постом (наш власний пропущено)", { fresh, n: drafts.length });
  const p1 = posts(fake);
  const wantInvite = (t: string) => /stanleybrand\.com\.ua|StanSmayBot|профіл/.test(t);
  assert(p1.length === 1 && p1[0]!.params.reply_to_id === "c1" && p1[0]!.params.text.includes("utm_source=threads&utm_medium=reply"), "безпечне питання про ціну → ШІ відповів сам (reply_to_id, сайт з utm)", p1);
  const d1 = by("olena.k");
  assert(d1.status === "SENT" && d1.approvedBy === "auto" && d1.auto && d1.intent === "price", "чернетка → SENT, підтвердив «auto»", d1);
  const out1 = await prisma.message.findFirst({ where: { conversationId: d1.conversationId, direction: "OUT" } });
  assert(out1?.author === AUTO_AUTHOR && (out1.meta as { replyToId?: string }).replyToId === "c1", "у «Діалогах» — повідомлення автора ai:auto («ШІ (авто)»)", out1);
  const d2 = by("ivan.p");
  assert(d2.status === "PENDING" && !d2.auto && !!d2.handoff && /скарга|повернення/.test(d2.handoff), "скарга + повернення → не надіслано, чернетка «потрібен менеджер»", d2);
  const d3 = by("maria");
  assert(d3.status === "PENDING" && !d3.auto && /низька впевненість/.test(d3.handoff ?? ""), "низька впевненість ШІ → менеджеру", d3);
  const d4 = by("petro");
  assert(d4.status === "PENDING" && d4.auto && !d4.handoff, "друга безпечна відповідь чекає паузи ≥ 60 с", d4);
  assert(handoffs.length === 2 && handoffs.some((h) => h.username === "ivan.p") && handoffs.some((h) => h.username === "maria"), "адмінам — два «потрібен менеджер»", handoffs);
  const sent = tgCalls.filter((x) => x.method === "sendMessage");
  assert(sent.length === 4 && sent.every((x) => ADMINS.includes(Number(x.chat))) && sent.some((x) => x.text.includes("потрібен менеджер") && x.text.includes("ivan.p")), "сповіщення — лише в особисті чати адмінів 6967457696 і 6194446543", sent);
  assert(!tgCalls.some((x) => [-1002422353912, -4855060591, -1002611951728].includes(Number(x.chat))), "у робочі групи Posta / Чеки / ПОСТАВКИ — нічого");
  assert(wantInvite(d1.text) && wantInvite(d4.text) && !/\n\n/.test(d2.text), "кожна звичайна відповідь запрошує (сайт / бот / профіль); скарга — без реклами", [d1.text, d4.text, d2.text]);
  const replyPrompt = lf.calls.find((x) => x.json?.name === "threads_reply")!.system.map((s) => s.text).join("\n");
  assert(/1490 грн/.test(replyPrompt) && /Пам'ять Threads/.test(replyPrompt) && /handoff=true/.test(replyPrompt) && /Запрошення в цій відповіді: на сайт/.test(replyPrompt) && /фізичного магазину немає/.test(replyPrompt), "ШІ отримує ціни з каталогу, «Пам'ять Threads» і правило передачі менеджеру");

  // Пауза: через 30 с — ні; через 60 с (+ випадкова пауза 0) — так.
  fake.reqs.length = 0;
  now = new Date(NOON.getTime() + 30_000);
  assert((await auto.processDue()) === 0 && posts(fake).length === 0 && (await prisma.replyDraft.findUnique({ where: { id: d4.id } }))?.status === "PENDING", "через 30 с — ще ні (≥ 60 с)");
  now = new Date(NOON.getTime() + 61_000);
  assert((await auto.processDue()) === 1 && posts(fake)[0]?.params.reply_to_id === "c4", "через 61 с — надіслано наступну");
  assert(Number(await redis.get(AUTO_NEXT_KEY)) === now.getTime() + 60_000, "наступна — не раніше ніж через 60 с + пауза");

  // Вузький виняток: усе інше — заборонено.
  fake.reqs.length = 0;
  now = new Date(NOON.getTime() + 10 * 60_000);
  const conv1 = d1.conversation;
  const again = await conversations.sendToCustomer(conv1, AUTO_AUTHOR, "Ще раз: Quencher 40oz Rose коштує 1490 грн", { replyToId: "c1" });
  assert(!again.ok && /уже відповіли/.test(again.error.message), "одна відповідь ШІ на коментар", again);
  const asAi = await conversations.sendToCustomer(conv1, "ai", "x");
  const asSys = await conversations.sendToCustomer(conv1, "system:autopilot", "x");
  assert(!asAi.ok && asAi.error.code === "channel.approval_required" && !asSys.ok && asSys.error.code === "channel.approval_required", "автори ai / system — як і раніше заборонено");
  const tg = await prisma.conversation.create({ data: { channel: "TELEGRAM", externalThreadId: "s8-tg-1", title: "Клієнт" } });
  const gateTg = await auto.check(tg, AUTO_AUTHOR, "Привіт", { replyToId: "1" });
  assert(!gateTg.ok && /лише для Threads/.test(gateTg.reason), "виняток не діє для інших каналів (Telegram, Instagram, Facebook)", gateTg);
  // Коментар під ЧУЖИМ постом (не з /me/threads).
  const foreign = await conversations.recordIncoming({ channel: "THREADS", externalThreadId: "foreign9:anna", externalId: "f1", text: "Скільки коштує?", title: "@anna", meta: { rootPost: "foreign9", username: "anna" } });
  const onForeign = await conversations.sendToCustomer(foreign.conversation, AUTO_AUTHOR, "Quencher 40oz — 1490 грн", { replyToId: "f1" });
  assert(!onForeign.ok && /не під нашим постом/.test(onForeign.error.message), "коментар під чужим постом — заборонено", onForeign);
  const fakeRef = await conversations.sendToCustomer(conv1, AUTO_AUTHOR, "Quencher 40oz — 1490 грн", { replyToId: "f1" });
  assert(!fakeRef.ok && /не з цього діалогу/.test(fakeRef.error.message), "чужий id коментаря в meta — заборонено (перевірка з бази)");
  const ownAcc = await conversations.recordIncoming({ channel: "THREADS", externalThreadId: "own1:stansmay.ua", externalId: "c9", text: "тест", title: "@stansmay.ua", meta: { rootPost: "own1", username: "stansmay.ua" } });
  const toSelf = await conversations.sendToCustomer(ownAcc.conversation, AUTO_AUTHOR, "Дякуємо!", { replyToId: "c9" });
  assert(!toSelf.ok && /наш власний акаунт/.test(toSelf.error.message), "власному акаунту — ніколи");
  const c6 = await conversations.recordIncoming({ channel: "THREADS", externalThreadId: "own1:dima", externalId: "c6", text: "А є знижки?", title: "@dima", meta: { rootPost: "own1", username: "dima" } });
  const badPrice = await conversations.sendToCustomer(c6.conversation, AUTO_AUTHOR, "Зараз Quencher 40oz лише 999 грн!", { replyToId: "c6" });
  const badLink = await conversations.sendToCustomer(c6.conversation, AUTO_AUTHOR, "Дивіться https://rozetka.com.ua/stanley", { replyToId: "c6" });
  const tooLong = await conversations.sendToCustomer(c6.conversation, AUTO_AUTHOR, "Дуже ".repeat(120), { replyToId: "c6" });
  assert(!badPrice.ok && /не з каталогу/.test(badPrice.error.message) && !badLink.ok && /посилання/.test(badLink.error.message) && !tooLong.ok, "рейки в самій перевірці: ціна не з каталогу, чуже посилання, > 500 символів");
  assert(posts(fake).length === 0, "жодного запиту на публікацію для заборонених");
  // Ліміт 100 на добу.
  const filler = await prisma.conversation.create({ data: { channel: "THREADS", externalThreadId: "s8-filler", title: "@filler" } });
  await prisma.message.createMany({ data: Array.from({ length: 98 }, (_, i) => ({ conversationId: filler.id, direction: "OUT" as const, author: AUTO_AUTHOR, text: `filler ${i} ${"x".repeat(i)}`, createdAt: new Date(NOON.getTime() - (i + 5) * 60_000) })) });
  const capped = await auto.check(c6.conversation, AUTO_AUTHOR, "Так, є 30oz Black — 1290 грн", { replyToId: "c6" });
  assert(!capped.ok && capped.retry === true && /100/.test(capped.reason), "100 авто-відповідей за добу — більше ні (чекаємо наступного дня)", capped);
  await prisma.conversation.delete({ where: { id: filler.id } });

  // ═══ 4. «⛔ Зупинити все» і перемикач ═══════════════════════════
  const tokens = new LiveTokens();
  const integration = { prisma, runtime: c.runtime, integrations: c.integrations, meta: c.metaConnect, site: c.site, bus: c.bus, graph: c.graph, threads };
  const observer = new ThreadsObserver({ prisma, redis, client, threads, settings: c.settings, llm: () => llm, now: () => now, random: () => 0 });
  const tgAdminSent: string[] = [];
  const links = new ThreadsLinks({
    prisma, redis, client, threads, observer, settings: c.settings, llm: () => llm, now: () => now,
    appToken: () => `TH|${APP_ID}|${APP_SECRET}`,
    notifier: { send: async (t) => { tgAdminSent.push(t); return ADMINS.length; } },
  });
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
    threads: { service: threads, observer, settings: c.settings, auto, links },
    stage5: { integration, live: { bus: c.bus, status: c.liveStatus, heartbeatMs: 50 }, tokens },
  });
  const call = async (method: string, url: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: method as "GET", url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined && typeof body !== "string" ? { "content-type": "application/json" } : {}), ...headers }, payload: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    let json: any = null;
    try {
      json = r.json();
    } catch {
      json = null;
    }
    return { status: r.statusCode, json, headers: r.headers, body: r.body };
  };
  await call("POST", "/api/crm/staff", OWNER, { login: "s8-manager", name: "Менеджер", role: "MANAGER", password: "s8-manager-pass-1" });
  const M = (await call("POST", "/api/crm/login", null, { login: "s8-manager", password: "s8-manager-pass-1" })).json.token as string;
  const st0 = await call("GET", "/api/crm/threads/auto", M);
  assert(st0.status === 200 && st0.json.enabled === true && st0.json.today === 2 && st0.json.cap === 100 && st0.json.handoffs >= 2, "CRM: перемикач увімкнено, сьогодні 2 / 100, чекають менеджера", st0.json);
  assert((await call("PATCH", "/api/crm/threads/auto", M, { enabled: false })).status === 403, "менеджер не змінює перемикач (лише власник; зупинити — «⛔»)");
  const pending = await prisma.replyDraft.create({ data: { conversationId: c6.conversation.id, replyToId: "c6", text: "Так, є 30oz Black — 1290 грн", createdBy: "ai", auto: true } });
  const stop = await call("POST", "/api/crm/threads/observer/stop", M);
  const sAfter = await c.settings.all();
  assert(stop.status === 200 && !sAfter["threadsReplies.auto"] && !sAfter["threadsObs.enabled"], "«⛔ Зупинити все» (може й менеджер) вимикає і спостерігача, і авто-відповіді");
  fake.reqs.length = 0;
  now = new Date(NOON.getTime() + 30 * 60_000);
  assert((await auto.processDue()) === 0 && posts(fake).length === 0 && (await prisma.replyDraft.findUnique({ where: { id: pending.id } }))?.status === "PENDING", "після зупинки — нічого не надсилається");
  const killed = await conversations.sendToCustomer(c6.conversation, AUTO_AUTHOR, "Так, є 30oz Black — 1290 грн", { replyToId: "c6" });
  assert(!killed.ok && /вимкнено/.test(killed.error.message), "пряма спроба ai:auto після зупинки — заборонено");
  fake.replies.own1 = [{ id: "c7", text: "Скільки коштує Quencher 40oz?", username: "nina", timestamp: iso(1) }];
  await threads.pollReplies();
  const d7 = await prisma.replyDraft.findFirst({ where: { replyToId: "c7" } });
  assert(!!d7 && !d7.auto && d7.status === "PENDING" && posts(fake).length === 0, "вимкнено → лише чернетка для менеджера (як в етапі 7)", d7);
  const on = await call("PATCH", "/api/crm/threads/auto", OWNER, { enabled: true });
  assert(on.status === 200 && on.json.enabled === true, "власник вмикає знову");
  await prisma.replyDraft.update({ where: { id: pending.id }, data: { status: "REJECTED" } });

  // ═══ 5. Telegram: лише особисті чати адмінів ════════════════════
  let refused = "";
  await tgApi.sendMessage(-1002422353912, "test").catch((e) => (refused = e instanceof ChatModeRefused ? e.mode : String(e)));
  assert(refused === "OBSERVE", "ChatModeGuard: канал Posta у «Спостереженні» — відмова ще до мережі", refused);
  const mixed = new TelegramAdminNotifier(() => tgApi, () => [...ADMINS, -4855060591, 0], () => "");
  assert(mixed.targets().join() === ADMINS.join(), "навіть якщо в списку група — пишемо лише особистим id", mixed.targets());

  // ═══ 6. Пости за посиланням ═════════════════════════════════════
  const u1 = parseThreadsUrl("https://threads.net/@Anna.Coffee/post/DAbc123xyz?xmt=AQGz");
  assert(u1?.url === "https://www.threads.com/@Anna.Coffee/post/DAbc123xyz" && u1.username === "anna.coffee" && u1.shortcode === "DAbc123xyz", "threads.net → канонічне https://www.threads.com/@…/post/…", u1);
  assert(parseThreadsUrl("https://www.threads.com/t/DAbc123xyz/")?.shortcode === "DAbc123xyz" && parseThreadsUrl("https://www.threads.com/@anna") === null && parseThreadsUrl("https://evil.example/@a/post/DAbc123xyz") === null, "короткі /t/ — так; профіль і чужі домени — ні");
  const sp = splitLinkMessage("https://www.threads.com/@anna/post/DAbc123xyz\nРанок без кави — не ранок ☕\nкрутий коментар: А я п'ю каву, поки чекаю ліфт");
  assert(sp.url?.endsWith("DAbc123xyz") === true && sp.postText === "Ранок без кави — не ранок ☕" && sp.strong.join() === "А я п'ю каву, поки чекаю ліфт", "повідомлення: посилання + текст поста + «крутий коментар:»", sp);
  assert(strongReplyText("Крутой комментарий: огонь") === "огонь" && strongReplyText("Крутий коментар про каву") === null && strongReplyText("крутий коментар — так") === "так", "префікс «крутий коментар:» (укр./рос.)");

  // oEmbed: успіх — лише для показу.
  fake.reqs.length = 0;
  fake.oembed = "ok";
  const linksBefore = await prisma.threadsLink.count();
  const pv = await links.preview("https://www.threads.net/@anna/post/DAbc123xyz");
  const oreq = fake.reqs.find((r) => r.path === "/oembed");
  assert(pv.ok && pv.html.includes(OEMBED_SECRET_TEXT) && oreq?.params.url === "https://www.threads.com/@anna/post/DAbc123xyz" && !oreq.params.access_token, "oEmbed: graph.threads.com/v1.0/oembed без токена → HTML поста", oreq);
  assert((await prisma.threadsLink.count()) === linksBefore, "oEmbed нічого не зберігає в базі");
  fake.oembed = "needToken";
  fake.reqs.length = 0;
  const pv2 = await links.preview("https://www.threads.com/@anna/post/DAbc123xyz");
  const oreqs = fake.reqs.filter((r) => r.path === "/oembed");
  assert(pv2.ok && oreqs.length === 2 && oreqs[1]!.params.access_token === `TH|${APP_ID}|${APP_SECRET}`, "Threads вимагає токен → повтор з app token TH|app_id|app_secret", oreqs.map((r) => r.params.access_token ?? "-"));
  fake.oembed = "fail";
  const pv3 = await links.preview("https://www.threads.com/@anna/post/DAbc123xyz");
  assert(!pv3.ok && /вставте текст/.test(pv3.error) && pv3.url === "https://www.threads.com/@anna/post/DAbc123xyz", "oEmbed не відповів → посилання + «вставте текст»", pv3);
  const pvHttp = await call("GET", `/api/crm/threads/links/preview?url=${encodeURIComponent("https://www.threads.com/@anna/post/DAbc123xyz")}`, M);
  assert(pvHttp.status === 200 && pvHttp.json.shown === false && String(pvHttp.headers["cache-control"]) === "no-store", "CRM: прев'ю без кешу; помилка — запасний шлях", pvHttp.json);
  fake.oembed = "ok";

  // Додали пост без тексту → чекає текст; текст → навчання й чернетки.
  await prisma.threadsInsight.create({ data: { pattern: "Питання до автора наприкінці", why: "Запрошує до розмови, автор відповідає", tags: ["кава"], score: 6 } });
  lf.calls.length = 0;
  lf.link = () => ({
    relevant: true,
    why: "побутовий пост про каву",
    insights: [
      { pattern: "Питання до автора наприкінці коментаря", why: "Запрошує до розмови — автор охоче відповідає", example: "Пита, як автор п'є каву зранку", tags: ["кава"], score: 8 },
      { pattern: "Побутовий лайфхак у тему", why: "Корисна дрібниця, яку хочеться зберегти", example: "Пити каву, поки чекаєш ліфт", tags: ["кава", "лайфхак"], score: 7 },
    ],
    drafts: [
      { text: "Ранкова кава — святе ☕ А ви п'єте вдома чи вже по дорозі?", why: "питання до автора", usedInsights: [] },
      { text: "Лайфхак: кава в термокухлі не холоне до обіду — і ранок вже не такий страшний", why: "порада", usedInsights: [] },
      { text: "Більше про каву тут https://stanleybrand.com.ua", why: "посилання", usedInsights: [] },
    ],
  });
  const added = await links.add({ url: "https://www.threads.net/@anna/post/DAbc123xyz", source: "crm", actor: "crm:owner" });
  assert(added.status === "WAITING_TEXT" && !lf.calls.length, "посилання без тексту → «чекає текст поста», ШІ ще не викликано");
  const memId = String((await prisma.threadsInsight.findFirst())!.id);
  const prevLink = lf.link;
  lf.link = () => {
    const o = prevLink() as { drafts: { usedInsights: string[] }[] };
    o.drafts[0]!.usedInsights = [memId];
    return o;
  };
  const done = await links.setText(added.id, "Ранок без кави — не ранок. Хто зі мною? ☕");
  const ds = ThreadsLinks.drafts(done);
  assert(done.status === "DRAFTED" && ds.length === 2 && !ds.some((d) => /https?:/.test(d.text)), "ШІ: 3 варіанти, той, що з посиланням, відкинуто правилами → 2", ds);
  const linkCall = lf.calls.find((x) => x.json?.name === "threads_link");
  const linkPrompt = JSON.stringify(linkCall);
  assert(!!linkCall && linkPrompt.includes("Ранок без кави") && !linkPrompt.includes(OEMBED_SECRET_TEXT) && /Жодних посилань/.test(linkPrompt) && linkPrompt.includes("Питання до автора наприкінці"), "в ШІ — лише текст від власника (не oEmbed), правила й «Пам'ять Threads»");
  const mem = await prisma.threadsInsight.findMany({ orderBy: { id: "asc" } });
  assert(mem.length === 2 && mem[0]!.sources === 2 && done.learned === 2, "навчання: схожий прийом злито, новий додано (редагується в «Пам'ять Threads»)", mem.map((m) => `${m.pattern}:${m.sources}`));
  // «Відправити»: id поста невідомий → лише копіювання.
  const cap0 = await links.capability(done);
  assert(!cap0.canSend && /threads_keyword_search/.test(cap0.reason) && !posts(fake).length, "без id поста в API — «Відправити» приховано, копіювати можна", cap0);
  // Пост раніше знайшов пошук → є id → пробуємо один раз (неопублікований контейнер), Threads відмовляє → кеш.
  await prisma.threadsObserved.create({ data: { mediaId: "1799000111", kind: "POST", rootId: "1799000111", username: "anna", text: "Ранок без кави", permalink: "https://www.threads.com/@anna/post/DAbc123xyz", postedAt: new Date(now.getTime() - H) } });
  const withId = await links.add({ url: "https://www.threads.com/@anna/post/DAbc123xyz", source: "crm", actor: "crm:owner" });
  fake.reqs.length = 0;
  const cap1 = await links.capability(withId);
  const probe = posts(fake);
  assert(withId.id === added.id && withId.mediaId === "1799000111" && !cap1.canSend && probe.length === 1 && probe[0]!.params.reply_to_id === "1799000111" && !fake.reqs.some((r) => r.path.endsWith("threads_publish")), "один пробний контейнер (без публікації) → Threads відмовив → «Відправити» приховано", { cap1, probe });
  fake.reqs.length = 0;
  const cap2 = await links.capability(withId);
  assert(!cap2.canSend && fake.reqs.length === 0 && (await redis.get(CAP_KEY))?.startsWith("denied") === true, "відмову закешовано — повторно не пробуємо");
  let sendErr = "";
  await links.send(withId.id, 0, "crm:owner").catch((e: Error) => (sendErr = e.message));
  assert(/зупинено|не дозволяє/i.test(sendErr) && posts(fake).length === 0, "«Відправити» в обхід кнопки — теж ні", sendErr);
  // Якщо Threads дозволяє — «Відправити» з'являється й іде через ліміти спостерігача.
  await redis.del(CAP_KEY);
  fake.replyCap = "allow";
  await c.settings.update({ "threadsObs.enabled": true }, "test");
  const cap3 = await links.capability(withId);
  assert(cap3.canSend && (await redis.get(CAP_KEY)) === "allowed", "Threads дозволив → «Відправити» (кеш 7 днів)");
  const sentC = await links.send(withId.id, 0, "crm:owner");
  assert(sentC.status === "PUBLISHED" && sentC.createdBy === "link" && posts(fake).some((r) => r.params.reply_to_id === "1799000111" && r.params.text.startsWith("Ранкова кава")), "«Відправити» → коментар під постом через API", sentC);
  const usedSend = await prisma.threadsLink.findUnique({ where: { id: withId.id } });
  assert(usedSend?.status === "USED" && usedSend.usedVia === "send" && usedSend.usedDraft === 0 && usedSend.commentId === sentC.id, "записано: використано варіант 1 через API");
  const memRow = await prisma.threadsInsight.findUnique({ where: { id: BigInt(memId) } });
  assert(memRow?.uses === 1, "прийом, що спрацював у чернетці, — «використано» +1", { uses: memRow?.uses, drafts: usedSend?.drafts, memId });
  await c.settings.update({ "threadsObs.enabled": false }, "test");
  fake.replyCap = "deny";
  await redis.del(CAP_KEY);

  // Пост, де згадали наш акаунт (threads_manage_mentions) — id береться зі згадок.
  fake.mentions = [{ id: "1799000222", text: "Дякую @stansmay.ua за кухоль!", username: "lina", permalink: "https://www.threads.com/@lina/post/DMent00001", timestamp: iso(60) }];
  fake.reqs.length = 0;
  const ment = await links.add({ url: "https://www.threads.com/@lina/post/DMent00001", source: "crm", actor: "crm:owner" });
  const mreq = fake.reqs.find((r) => r.path.endsWith("/mentions"));
  assert(ment.mediaId === "1799000222" && mreq?.path === "/17841400000000001/mentions", "пост зі згадкою нашого акаунта → id зі згадок (threads_manage_mentions)", { mediaId: ment.mediaId, mreq });
  fake.mentions = undefined;
  const noMent = await links.add({ url: "https://www.threads.com/@lina/post/DMent00002", source: "crm", actor: "crm:owner" });
  assert(noMent.mediaId === null, "без дозволу на згадки — без id, лише копіювання");
  await prisma.threadsLink.deleteMany({ where: { shortcode: { in: ["DMent00001", "DMent00002"] } } });

  // Чутливий пост — без ШІ; CRM «Додати пост» з текстом і «крутими коментарями».
  lf.calls.length = 0;
  const pol = await links.add({ url: "https://www.threads.com/@vova/post/DPol1tics1", text: "Вибори знову, а я з кавою", source: "crm", actor: "crm:owner" });
  assert(pol.status === "SKIPPED" && /політика/.test(pol.skipReason ?? "") && !lf.calls.length, "пост про політику — пропущено, навіть не йде в ШІ", pol);
  lf.link = () => ({ relevant: true, why: "", insights: [], drafts: [{ text: "Спортзал о сьомій — повага! Що п'єте після тренування?", why: "", usedInsights: [] }] });
  const addHttp = await call("POST", "/api/crm/threads/links", M, { url: "https://www.threads.com/@max.fit/post/DGym000001", text: "Спортзал о 7 ранку 💪", strong: "крутий коментар: О сьомій я ще сплю 😅\n\nА я біжу о шостій" });
  assert(addHttp.status === 200 && addHttp.json.link.status === "DRAFTED" && addHttp.json.link.strongReplies.length === 2 && addHttp.json.link.capability.canSend === false, "CRM «Додати пост»: текст + 2 круті коментарі → чернетка, «Відправити» приховано", addHttp.json);
  const usedHttp = await call("POST", `/api/crm/threads/links/${addHttp.json.link.id}/used`, M, { draft: 0 });
  assert(usedHttp.status === 200 && usedHttp.json.link.usedVia === "copy" && usedHttp.json.link.status === "USED", "«Скопіювати + відкрити пост» → записано, який варіант використали");
  const list = await call("GET", "/api/crm/threads/links", M);
  assert(list.status === 200 && list.json.items.length === 3 && list.json.items.every((x: any) => typeof x.capability?.canSend === "boolean"), "CRM: список постів за посиланням");

  // ═══ 7. Бот: лише адміни в особистому чаті ═════════════════════
  const botCalls: { method: string; payload: any }[] = [];
  const bot = new Bot("123456:TEST-TOKEN", {
    botInfo: { id: 42, is_bot: true, first_name: "Stan", username: "StanSmayBot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    botCalls.push({ method, payload });
    return { ok: true, result: { message_id: 500 + botCalls.length, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  const ingested: string[] = [];
  registerHandlers(bot, {
    ingest: { execute: async (x: { text: string }) => { ingested.push(x.text); return { ok: true, value: null }; } } as never,
    createTtn: null as never, draftRepo: null as never, np: c.np, createTtnForOrder: null as never,
    orderChats: [], adminIds: ADMINS, chats: c.telegramChats,
    threads: { observer, askEdit: async () => undefined, editTarget: async () => null, links },
  });
  let uid = 1;
  const msg = (fromId: number, text: string, chat: { id: number; type: string; title?: string } = { id: fromId, type: "private" }) =>
    bot.handleUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat, from: { id: fromId, is_bot: false, first_name: "Юля" }, text, ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}) } } as unknown as Update);
  const press = (fromId: number, data: string) =>
    bot.handleUpdate({ update_id: uid++, callback_query: { id: `q${uid}`, from: { id: fromId, is_bot: false, first_name: "Юля" }, chat_instance: "ci", data, message: { message_id: 9, date: 0, chat: { id: fromId, type: "private" } } } } as unknown as Update);
  const replies = () => botCalls.filter((x) => x.method === "sendMessage");
  const linkCount = await prisma.threadsLink.count();
  await msg(555, "/threads https://www.threads.com/@kate/post/DKate00001");
  assert(replies().length === 1 && !/варіант/.test(replies()[0]!.payload.text) && (await prisma.threadsLink.count()) === linkCount, "/threads від не-адміна — «немає доступу», нічого не створено", replies()[0]?.payload.text);
  botCalls.length = 0;
  await msg(555, "Гляньте https://www.threads.com/@kate/post/DKate00001 класний пост");
  assert((await prisma.threadsLink.count()) === linkCount && !replies().some((x) => /текст поста/.test(x.payload.text)), "посилання від клієнта — не обробляється як пост за посиланням");
  botCalls.length = 0;
  await msg(ADMINS[0]!, "/threads", { id: -1009990001, type: "supergroup", title: "Група" });
  assert((await prisma.threadsLink.count()) === linkCount && replies().length === 1 && !/Пости Threads за посиланням/.test(replies()[0]!.payload.text), "адмін у групі — /threads не працює (лише особистий чат)");
  botCalls.length = 0;
  await msg(ADMINS[0]!, "/threads");
  assert(/Пости Threads за посиланням/.test(replies()[0]?.payload.text ?? ""), "/threads без посилання — підказка");
  botCalls.length = 0;
  await msg(ADMINS[0]!, "https://www.threads.net/@kate/post/DKate00001");
  const kate = await prisma.threadsLink.findFirst({ where: { shortcode: "DKate00001" } });
  assert(!!kate && kate.status === "WAITING_TEXT" && kate.source === "telegram" && /надішліть текст поста/i.test(replies()[0]?.payload.text ?? ""), "адмін надіслав посилання → бот просить «надішліть текст поста»", replies().map((x) => x.payload.text));
  botCalls.length = 0;
  lf.link = () => ({ relevant: true, why: "", insights: [{ pattern: "Щире захоплення деталлю", why: "Автор бачить, що пост справді прочитали", example: "Похвала кольору чашки", tags: ["кава"], score: 6 }], drafts: [{ text: "Оце колір! Під такий ранок і кава смакує інакше 😍", why: "захоплення", usedInsights: [] }] });
  await msg(ADMINS[0]!, "Мій новий кухоль і кава на балконі ☕");
  const kate2 = await prisma.threadsLink.findUnique({ where: { id: kate!.id } });
  const draftMsg = replies().find((x) => /Варіант 1/.test(x.payload.text));
  const kb = JSON.stringify(draftMsg?.payload.reply_markup ?? {});
  assert(kate2?.status === "DRAFTED" && !!draftMsg && kb.includes("copy_text") && kb.includes("https://www.threads.com/@kate/post/DKate00001") && kb.includes(`thl_used:${kate!.id}:0`) && !kb.includes("thl_send"), "текст поста → варіант із кнопками «📋 Скопіювати», «↗️ Відкрити пост», «✅ Використав» (без «Відправити»)", kb);
  assert(!ingested.some((t) => /Мій новий кухоль|threads.net/.test(t)), "повідомлення адміна з постом не пішли в розбір замовлень", ingested);
  botCalls.length = 0;
  await msg(ADMINS[1]!, "крутий коментар: А в мене такий самий, тільки зелений!");
  assert(/Спершу надішліть посилання/.test(replies()[0]?.payload.text ?? ""), "«крутий коментар:» без поста в цьому чаті — підказка");
  botCalls.length = 0;
  await msg(ADMINS[0]!, "крутий коментар: А в мене такий самий, тільки зелений!");
  assert(/Запам'ятав/.test(replies()[0]?.payload.text ?? "") && (await prisma.threadsLink.findUnique({ where: { id: kate!.id } }))!.strongReplies.length === 1, "«крутий коментар:» → навчання");
  await press(555, `thl_used:${kate!.id}:0`);
  assert((await prisma.threadsLink.findUnique({ where: { id: kate!.id } }))?.usedAt === null && botCalls.some((x) => x.method === "answerCallbackQuery" && x.payload.show_alert), "«✅ Використав» від не-адміна — ні");
  await press(ADMINS[0]!, `thl_used:${kate!.id}:0`);
  const kate3 = await prisma.threadsLink.findUnique({ where: { id: kate!.id } });
  assert(kate3?.usedVia === "telegram" && kate3.status === "USED", "«✅ Використав» від адміна — записано");

  // ═══ 8. Щотижневий звіт ═════════════════════════════════════════
  const dg = await links.digest();
  assert(/Threads за тиждень/.test(dg) && /Побутовий лайфхак у тему/.test(dg) && /Ранкова кава/.test(dg) && /Авто-відповіді під нашими постами: 2/.test(dg), "звіт: чого навчились, які чернетки використали, авто-відповіді", dg);
  now = new Date("2026-12-14T08:30:00Z"); // понеділок 10:30 за Києвом
  const w1 = await links.weeklyIfDue();
  const w2 = await links.weeklyIfDue();
  now = new Date("2026-12-15T08:30:00Z"); // вівторок
  assert(w1 && !w2 && !(await links.weeklyIfDue()) && tgAdminSent.length === 1, "щотижня в понеділок, один раз — адмінам", { w1, w2, n: tgAdminSent.length });
  now = new Date(NOON.getTime() + H);

  // ═══ 9. «Схема», CRM-тексти, Data deletion callback ═════════════
  const live = await c.liveStatus();
  assert(typeof (live.threads.metrics as Record<string, unknown>)?.autoReplies === "number", "«Схема»: на вузлі Threads — авто-відповіді сьогодні", live.threads.metrics);
  const appJs = readFileSync(resolve(import.meta.dirname, "../public/crm/app.js"), "utf8");
  assert(appJs.includes('m.author === "ai:auto"') && appJs.includes("🤖 ШІ (авто)") && appJs.includes("потрібен менеджер") && appJs.includes("📋 Скопіювати + відкрити пост"), "CRM: «ШІ (авто)», «потрібен менеджер», «Скопіювати + відкрити пост»");
  const plain = new URL((await threads.start("crm:owner")).url).searchParams.get("scope") ?? "";
  const review = new URL((await threads.start("crm:owner", { review: true })).url).searchParams.get("scope") ?? "";
  assert(!plain.includes("threads_keyword_search") && review.split(",").includes("threads_keyword_search") && review.split(",").includes("threads_manage_mentions") && review.includes("threads_manage_replies"), "«Підключити Threads» з галочкою App Review — запитує threads_keyword_search і threads_manage_mentions", { plain, review });
  const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "17841400000000001", issued_at: 1 })).toString("base64url");
  const sig = (secret: string) => createHmac("sha256", secret).update(payload).digest("base64url");
  const badDel = await call("POST", "/api/integrations/threads/callback", null, `signed_request=${sig("wrong-secret")}.${payload}`, { "content-type": "application/x-www-form-urlencoded" });
  assert(badDel.status === 400 && threads.connected, "Data deletion: невірний підпис — відмова, нічого не видалено");
  const del = await call("POST", "/api/integrations/threads/callback", null, `signed_request=${sig(APP_SECRET)}.${payload}`, { "content-type": "application/x-www-form-urlencoded" });
  assert(del.status === 200 && /^https:\/\/hub\.example\.com\/api\/integrations\/threads\/deletion\?code=/.test(del.json.url) && !!del.json.confirmation_code, "Data deletion: { url, confirmation_code } як вимагає Meta", del.json);
  assert(!threads.connected && (await prisma.conversation.count({ where: { channel: "THREADS" } })) === 0 && (await prisma.threadsLink.count()) === 0, "токен і дані Threads видалено");
  const delSt = await call("GET", `/api/integrations/threads/deletion?code=${del.json.confirmation_code}`, null);
  assert(delSt.status === 200 && delSt.json.status === "deleted", "сторінка статусу видалення");
  await app.close();

  // Прибирання
  await prisma.threadsComment.deleteMany();
  await prisma.threadsObserved.deleteMany();
  await prisma.threadsInsight.deleteMany();
  await prisma.threadsLink.deleteMany();
  await prisma.replyDraft.deleteMany();
  await prisma.conversation.deleteMany({ where: { channel: "THREADS" } });
  await prisma.conversation.deleteMany({ where: { externalThreadId: { startsWith: "s8-" } } });
  await prisma.integrationSecret.deleteMany();
  await prisma.setting.deleteMany();
  await prisma.staffUser.deleteMany({ where: { login: "s8-manager" } });
  for (const pat of ["thobs:*", "thlink:*", "threads:*"]) {
    const ks = await redis.keys(pat);
    if (ks.length) await redis.del(...ks);
  }
  console.log(`\n${failed ? "❌" : "✅"} stage8: ${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(async () => {
    await closePrisma().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    process.exit(failed ? 1 : 0);
  });
