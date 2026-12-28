/**
 * Етап 7 — звідки замовлення (utm, «Передзвонити») і Threads.
 *
 *  - utm / назва джерела з лендингу → INSTAGRAM / FACEBOOK / THREADS / TELEGRAM / TIKTOK / SITE;
 *  - режим «Передзвонити» (POST /api/orders від /go/): лише ім'я й телефон, прапорець, без кнопки ТТН,
 *    «невідомий товар», фільтри CRM, «Джерела» в Маркетингу;
 *  - Threads: контейнер → статус → threads_publish; подовження токена; відповіді під нашими постами —
 *    лише чернетки, надсилає людина;
 *  - Threads-спостерігач: ліміти й паузи, правила пропуску, режим «З підтвердженням» нічого не публікує,
 *    пам'ять (виділення прийомів + злиття), відсікання повторів.
 *
 * Реальні Threads / OpenAI / Telegram НЕ викликаються: fetch, ШІ й бот — заглушки.
 * УВАГА: очищає таблиці Threads, діалоги THREADS, IntegrationSecret і Setting у тестовій базі.
 *   npm run test:stage7
 */
import "./stage7.env.js"; // має бути першим
import type { Api } from "grammy";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { attribution, isCallbackOrder, OrderBodySchema, siteOrderToInput, sourceFromLabel, sourceFromUtm } from "../src/presentation/http/site-order.js";
import { OrderService } from "../src/application/use-cases/orders/OrderService.js";
import { TelegramOrderNotifier } from "../src/infrastructure/telegram/TelegramOrderNotifier.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { ThreadsClient } from "../src/infrastructure/threads/ThreadsClient.js";
import { THREADS_PROFILE_LINKS, ThreadsSender, ThreadsService, clipThreads } from "../src/application/use-cases/threads/ThreadsService.js";
import { ThreadsObserver, type ThreadsCommentNotifier } from "../src/application/use-cases/threads/ThreadsObserver.js";
import {
  ABSOLUTE_DAILY_CAP,
  canPublish,
  draftProblem,
  effectiveCap,
  kyivHour,
  nearDuplicate,
  nextSlot,
  skipReason,
  standoutReplies,
  updatedScore,
  type PublishedLite,
} from "../src/application/use-cases/threads/observer-rules.js";
import { matchTopics } from "../src/application/use-cases/threads/observer-rules.js";
import * as site from "./fixtures/site-bodies.js";
import { httpsSite } from "../src/shared/site-url.js";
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
const H = 3_600_000;
// 13.12.2026 12:00 за Києвом (UTC+2) — у межах вікна 9:00–22:00.
const NOON = new Date("2026-12-13T10:00:00Z");
// Підроблені значення правильного формату (не справжні токени).
const TOKEN_A = "THAA" + "x".repeat(60) + "tokA";
const TOKEN_B = "THBB" + "y".repeat(60) + "tokB";

// ── Заглушка Threads Graph API ─────────────────────────────────
type TReq = { method: string; path: string; params: Record<string, string> };
type ThreadsFake = {
  reqs: TReq[];
  status: string[]; // черга статусів контейнера
  posts: unknown[];
  replies: Record<string, unknown[]>;
  search: Record<string, unknown[]>;
  insights: Record<string, Record<string, number>>;
  failCreate?: boolean;
  failTopic?: boolean;
  refreshTo?: string;
};
function threadsFetch(fake: ThreadsFake): typeof fetch {
  let n = 0;
  return (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : u.searchParams);
    const path = u.pathname.replace(/^\/v1\.0/, "");
    fake.reqs.push({ method, path, params });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/refresh_access_token") return json(200, { access_token: fake.refreshTo ?? TOKEN_B, token_type: "bearer", expires_in: 5_184_000 });
    if (path === "/me") return json(200, { id: "17841400000000001", username: "stansmay.ua", name: "Stanley UA" });
    if (path === "/me/threads") return json(200, { data: fake.posts });
    if (/\/threads_insights$/.test(path)) return json(200, { data: [{ name: "followers_count", total_value: { value: 321 } }] });
    if (path === "/keyword_search") return json(200, { data: fake.search[`${params.q}|${params.search_type}`] ?? [] });
    if (/\/replies$/.test(path)) return json(200, { data: fake.replies[path.split("/")[1]!] ?? [] });
    if (/\/insights$/.test(path)) {
      const m = fake.insights[path.split("/")[1]!] ?? {};
      return json(200, { data: Object.entries(m).map(([name, value]) => ({ name, values: [{ value }] })) });
    }
    if (method === "POST" && /\/threads$/.test(path)) {
      if (fake.failCreate) return json(400, { error: { message: "Invalid parameter", code: 100 } });
      if (fake.failTopic && params.topic_tag) return json(400, { error: { message: "Invalid topic_tag", code: 100 } });
      return json(200, { id: `cont${++n}` });
    }
    if (method === "POST" && /\/threads_publish$/.test(path)) return json(200, { id: `media${n}` });
    if (/^\/cont\d+$/.test(path)) return json(200, { status: fake.status.shift() ?? "FINISHED" });
    if (/^\/media\d+$/.test(path)) return json(200, { permalink: `https://www.threads.com/@stansmay.ua/post/${path.slice(1)}` });
    return json(404, { error: { message: `no route ${path}`, code: 803 } });
  }) as unknown as typeof fetch;
}

// ── Заглушка ШІ: відповідь за назвою JSON-схеми ───────────────
type LlmFake = { calls: LlmRequest[]; draft: (req: LlmRequest) => unknown; insights: () => unknown; reply: () => unknown };
function llmFake(f: LlmFake): LlmClient {
  return {
    provider: "openai",
    async chat(req: LlmRequest) {
      f.calls.push(req);
      const name = req.json?.name;
      const out = name === "threads_comment" ? f.draft(req) : name === "threads_insights" ? f.insights() : f.reply();
      return { stop: "end", text: JSON.stringify(out), toolCalls: [] };
    },
  };
}

function landingBody(over: Record<string, unknown> = {}) {
  return {
    order: {
      id: `GO-${Math.random().toString(36).slice(2, 10)}`,
      createdAt: new Date().toISOString(),
      mode: "callback",
      items: [{ id: "stanley-quencher-30", siteId: "q30", colorKey: "rose", color: "Rose", name: "Quencher 30oz", qty: 1, price: 1490 }],
      contact: { phone: "+380671234567" },
      shipping: { method: "callback", firstName: "Олена", lastName: "—", city: "Уточнити під час дзвінка", locker: "" },
      payment: "cod",
      subtotal: 1490,
      shippingCost: 0,
      codFee: 0,
      total: 1490,
      lang: "uk",
      source: "Instagram",
      utm: { utm_source: "threads", utm_medium: "social", utm_campaign: "dec-gifts", utm_content: "bio", fbclid: "" },
      landing: "go",
      ...over,
    },
    website: "",
  };
}

function matchTopicsOk(): boolean {
  return (
    matchTopics("Без кави з собою зранку я не людина", ["кава з собою"]).length === 1 &&
    matchTopics("Знову в офісі до ночі", ["офіс"]).length === 1 &&
    matchTopics("Пішла в зал", ["спортзал"]).length === 0 &&
    matchTopics("Вечір з книжкою", ["кава з собою"]).length === 0
  );
}

async function main() {
  // ═══ 1. Звідки замовлення: чисті функції ═══════════════════════
  assert(
    sourceFromUtm("instagram") === "INSTAGRAM" && sourceFromUtm("Facebook") === "FACEBOOK" && sourceFromUtm("threads") === "THREADS" &&
      sourceFromUtm("telegram") === "TELEGRAM" && sourceFromUtm("tiktok") === "TIKTOK" && sourceFromUtm("google") === "SITE" && sourceFromUtm("") === "SITE",
    "utm_source → instagram/facebook/threads/telegram/tiktok, інше — SITE",
  );
  assert(
    sourceFromLabel("Instagram") === "INSTAGRAM" && sourceFromLabel("Facebook/Instagram") === "FACEBOOK" && sourceFromLabel("TikTok") === "TIKTOK" &&
      sourceFromLabel("l.threads.com") === "THREADS" && sourceFromLabel("t.me") === "TELEGRAM" && sourceFromLabel("google.com") === null,
    "назва джерела з лендингу (Instagram, Facebook/Instagram, TikTok, домен) → джерело",
  );
  const a1 = attribution({}, { source: "Instagram", utm: { utm_source: "threads", utm_campaign: "dec", fbclid: "abc" }, landing: "go" });
  assert(a1.source === "THREADS" && a1.utm?.campaign === "dec" && a1.utm?.fbclid === "abc" && a1.landing === "/go/", "utm має пріоритет над назвою; landing \"go\" → /go/", a1);
  const a2 = attribution({ utm_source: "tiktok", utm_campaign: "top" }, { utm: { source: "instagram" } });
  assert(a2.source === "TIKTOK" && a2.utm?.campaign === "top", "utm_* на верхньому рівні тіла — найвищий пріоритет (зворотна сумісність)", a2);
  const a3 = attribution({}, {});
  assert(a3.source === "SITE" && a3.utm === null && a3.landing === null, "без міток — SITE, utm не зберігається", a3);

  const cb = OrderBodySchema.safeParse(landingBody());
  assert(cb.success && isCallbackOrder(cb.data.order), "тіло лендингу «Передзвонити» приймається (місто/прізвище — заглушки)", cb.success ? undefined : cb.error.issues);
  if (cb.success) {
    const inp = siteOrderToInput(cb.data);
    assert(
      inp.callback === true && inp.source === "THREADS" && inp.cityName === "" && inp.lastName === "" && inp.cityRef == null &&
        inp.warehouseText === "уточнить менеджер" && inp.landing === "/go/" && (inp.utm as Record<string, string>).campaign === "dec-gifts",
      "callback → прапорець, без міста й НП, доставка «уточнить менеджер», utm і landing збережено",
      inp,
    );
  }
  const noCity = landingBody({ mode: "order", shipping: { method: "np-branch", firstName: "А", city: "" } });
  const bad = OrderBodySchema.safeParse(noCity);
  assert(!bad.success && bad.error.issues.map((i) => i.path.join(".")).join() === "order.shipping.lastName,order.shipping.city", "звичайне замовлення без міста й прізвища — помилка", bad.success ? null : bad.error.issues);
  assert(httpsSite("http://stanleybrand.com.ua/go/") === "https://stanleybrand.com.ua/go/" && httpsSite("http://www.stanleybrand.com.ua") === "https://www.stanleybrand.com.ua" && httpsSite("http://example.com") === "http://example.com", "посилання на сайт підвищуються до https");
  assert(THREADS_PROFILE_LINKS.every((l) => l.url.startsWith("https://")) && THREADS_PROFILE_LINKS.some((l) => l.url === "https://stanleybrand.com.ua/go/?utm_source=threads"), "посилання для біо Threads — лише https", THREADS_PROFILE_LINKS);

  // ═══ 2. POST /api/orders від лендингу + CRM ════════════════════
  const c = await buildContainer();
  const prisma = c.prisma;
  await prisma.order.deleteMany({ where: { number: { startsWith: "TS7" } } });
  const tgSent: { chat: number; text: string; kb: string }[] = [];
  const fakeApi = { sendMessage: async (chat: number, text: string, opts?: { reply_markup?: unknown }) => { tgSent.push({ chat, text, kb: JSON.stringify(opts?.reply_markup ?? null) }); return { message_id: tgSent.length }; } } as unknown as Api;
  const orders = new OrderService(prisma, new TelegramOrderNotifier(fakeApi, [-1001], "https://hub.example.com"), "TS7");
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
  });
  const call = async (method: string, url: string, token: string | null, body?: unknown) => {
    const r = await app.inject({ method: method as "GET", url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.statusCode, json: r.json() as any, body: r.body };
  };

  const r1 = await call("POST", "/api/orders", null, landingBody());
  assert(r1.status === 201 && r1.json.callback === true && /^TS7/.test(r1.json.number), "лендинг: «Передзвонити» → 201, callback:true", r1.json);
  const o1 = await prisma.order.findFirst({ where: { number: r1.json.number }, include: { events: true } });
  assert(!!o1 && o1.callback && o1.source === "THREADS" && o1.landing === "/go/" && (o1.utm as Record<string, string>)?.campaign === "dec-gifts", "у базі: callback, THREADS, landing, utm", o1);
  const warn = o1?.events.find((e) => e.type === "warning" && (e.payload as { kind?: string }).kind === "unknown_product");
  assert(!!warn && JSON.stringify(warn.payload).includes("stanley-quencher-30"), "товару без рядка в «Товарах» — попередження «невідомий товар»", o1?.events);
  const tg = tgSent[tgSent.length - 1];
  assert(!!tg && tg.text.includes("📞 <b>Передзвонити, уточнити доставку</b>") && !tg.kb.includes("order_ttn"), "Telegram: позначка «📞 Передзвонити», без кнопки «Створити ТТН»", tg);
  assert(!!tg && tg.text.includes("dec-gifts"), "Telegram: показано кампанію", tg?.text);

  const r2 = await call("POST", "/api/orders", null, landingBody({ mode: "order", source: "TikTok", utm: {}, shipping: { method: "np-branch", firstName: "Ігор", lastName: "Петренко", city: "Київ", locker: "12" } }));
  assert(r2.status === 201 && r2.json.callback === undefined, "звичайне замовлення з лендингу — як раніше", r2.json);
  const o2 = await prisma.order.findFirst({ where: { number: r2.json.number } });
  assert(o2?.source === "TIKTOK" && !o2.callback, "назва «TikTok» без utm → TIKTOK", o2);
  const tg2 = tgSent[tgSent.length - 1];
  assert(!!tg2 && tg2.kb.includes("order_ttn") && !tg2.text.includes("Передзвонити"), "звичайне — з кнопкою «Створити ТТН»");
  const legacy = await call("POST", "/api/orders", null, { ...landingBody({ mode: undefined, source: undefined, utm: undefined, landing: undefined, shipping: { method: "np-branch", firstName: "Ія", lastName: "Коваль", city: "Львів", locker: "3" } }), utm_source: "instagram", utm_campaign: "old-site" });
  const o3 = await prisma.order.findFirst({ where: { number: legacy.json.number } });
  assert(legacy.status === 201 && o3?.source === "INSTAGRAM" && (o3.utm as Record<string, string>)?.campaign === "old-site", "старий формат з utm_source на верхньому рівні — працює", legacy.json);

  // Тіла, які будують справжні docs/order-api.js (кошик) і docs/go/assets/landing.js (лендинг).
  const fixtures: [string, () => unknown, { source: string; callback: boolean; landing: string; campaign?: string; city?: string }][] = [
    ["кошик (order-api.js): «Передзвонити»", site.checkoutCallback, { source: "INSTAGRAM", callback: true, landing: "/shop.html", campaign: "winter", city: "" }],
    ["кошик (order-api.js): звичайне, оплата карткою", site.checkoutOrder, { source: "FACEBOOK", callback: false, landing: "/", city: "Київ" }],
    ["лендинг /go/: «Передзвонити» із заглушками", site.landingCallback, { source: "FACEBOOK", callback: true, landing: "/go/", city: "" }],
    ["лендинг /go/: з доставкою, utm_source=tiktok", site.landingOrder, { source: "TIKTOK", callback: false, landing: "/go/", campaign: "promo", city: "Львів" }],
  ];
  for (const [label, mk, want] of fixtures) {
    const rr = await call("POST", "/api/orders", null, mk());
    const oo = rr.json.number ? await prisma.order.findFirst({ where: { number: rr.json.number } }) : null;
    assert(
      rr.status === 201 && !!oo && oo.source === want.source && oo.callback === want.callback && oo.landing === want.landing &&
        (want.campaign === undefined || (oo.utm as Record<string, string>)?.campaign === want.campaign) && (want.city === undefined || oo.cityName === want.city) &&
        (!want.callback || (oo.warehouseText === "уточнить менеджер" && !oo.cityRef)),
      `сайт → сервер: ${label}`,
      { status: rr.status, body: rr.json, order: oo && { source: oo.source, callback: oo.callback, landing: oo.landing, utm: oo.utm, city: oo.cityName, wh: oo.warehouseText } },
    );
  }

  const onlyCb = await call("GET", "/api/crm/orders?callback=1&pageSize=50", OWNER);
  assert(onlyCb.status === 200 && onlyCb.json.items.length >= 1 && onlyCb.json.items.every((x: any) => x.callback), "CRM: фільтр «Передзвонити»", onlyCb.json);
  const bySrc = await call("GET", "/api/crm/orders?source=TIKTOK&pageSize=50", OWNER);
  assert(bySrc.status === 200 && bySrc.json.items.some((x: any) => x.number === r2.json.number) && bySrc.json.items.every((x: any) => x.source === "TIKTOK"), "CRM: фільтр за джерелом", bySrc.json.items?.length);
  const src = await call("GET", "/api/crm/marketing/sources?days=30", OWNER);
  const thRow = src.json.rows?.find((x: any) => x.source === "THREADS");
  assert(src.status === 200 && !!thRow && thRow.callbacks >= 1 && src.json.campaigns.some((x: any) => x.campaign === "dec-gifts"), "Маркетинг → Джерела: замовлення, «Передзвонити», кампанії", src.json);
  const dash = await call("GET", "/api/crm/dashboard", OWNER);
  assert(dash.status === 200 && dash.json.attention.callbacks >= 1, "Огляд: плитка «Передзвонити»", dash.json.attention);
  await app.close();

  // ═══ 3. Threads: підключення, подовження токена, публікація ══════
  await prisma.threadsComment.deleteMany();
  await prisma.threadsObserved.deleteMany();
  await prisma.threadsInsight.deleteMany();
  await prisma.replyDraft.deleteMany();
  await prisma.conversation.deleteMany({ where: { channel: "THREADS" } });
  const ks = await c.redis.keys("thobs:*");
  if (ks.length) await c.redis.del(...ks);

  const fake: ThreadsFake = { reqs: [], status: [], posts: [], replies: {}, search: {}, insights: {} };
  const client = new ThreadsClient({ fetch: threadsFetch(fake), timeoutMs: 2000 });
  let now = NOON;
  const sleeps: number[] = [];
  const lf: LlmFake = {
    calls: [],
    draft: () => ({ relevant: true, reply: "Кава з собою — це святе ☕ А ви п'єте по дорозі чи вже на місці?", usedInsights: [], why: "питання до автора" }),
    insights: () => ({ insights: [] }),
    reply: () => ({ reply: "Дякуємо! Ціну підкажемо в Direct 🙌", intent: "price" }),
  };
  const llm = { client: llmFake(lf), model: "gpt-5.5" };
  let threads!: ThreadsService;
  const conversations = new ConversationService(prisma, new ThreadsSender(() => threads));
  threads = new ThreadsService({
    client, redis: c.redis, runtime: c.runtime, prisma, conversations, publicUrl: () => "https://hub.example.com", llm: () => llm,
    now: () => now, sleep: async (ms) => { sleeps.push(ms); }, pollIntervalMs: 1000,
  });

  assert(!threads.connected && (await threads.refreshIfDue()) === "none", "без токена: не підключено, подовжувати нічого");
  await c.runtime.set({ THREADS_TOKEN: TOKEN_A, THREADS_USER_ID: "17841400000000001", THREADS_USERNAME: "stansmay.ua", THREADS_TOKEN_ISSUED: new Date(now.getTime() - 2 * H).toISOString(), THREADS_TOKEN_EXPIRES: new Date(now.getTime() + 59 * 24 * H).toISOString() }, "test", "integration.connect");
  fake.reqs.length = 0;
  assert((await threads.refreshIfDue()) === "not_due" && fake.reqs.length === 0, "токен молодший за 24 год — не подовжуємо");
  await c.runtime.set({ THREADS_TOKEN_ISSUED: new Date(now.getTime() - 55 * 24 * H).toISOString(), THREADS_TOKEN_EXPIRES: new Date(now.getTime() + 5 * 24 * H).toISOString() }, "test", "integration.connect");
  const rf = await threads.refreshIfDue();
  const refreshReq = fake.reqs.find((r) => r.path === "/refresh_access_token");
  assert(rf === "refreshed" && refreshReq?.params.grant_type === "th_refresh_token" && refreshReq.params.access_token === TOKEN_A, "до кінця < 7 днів — refresh_access_token (th_refresh_token)", { rf, refreshReq });
  const newExp = Date.parse(c.runtime.get("THREADS_TOKEN_EXPIRES"));
  assert(threads.token() === TOKEN_B && Math.round((newExp - now.getTime()) / (24 * H)) === 60, "новий токен збережено, діє 60 днів");
  const stored = await prisma.integrationSecret.findUnique({ where: { key: "THREADS_TOKEN" } });
  assert(!!stored && !JSON.stringify(stored).includes(TOKEN_B) && !JSON.stringify(stored).includes("tokB"), "токен у базі зашифровано");
  assert((await threads.refreshIfDue()) === "not_due", "щойно подовжений — не чіпаємо");
  now = new Date(now.getTime() + 61 * 24 * H);
  assert((await threads.refreshIfDue()) === "expired", "прострочений — «підключіть знову»");
  now = NOON;
  await c.runtime.set({ THREADS_TOKEN_ISSUED: now.toISOString(), THREADS_TOKEN_EXPIRES: new Date(now.getTime() + 60 * 24 * H).toISOString() }, "test", "integration.connect");

  fake.reqs.length = 0;
  fake.status.push("IN_PROGRESS", "FINISHED");
  const pub = await threads.publish({ text: "Новий колір Quencher 🌸", imageUrl: "https://hub.example.com/media/p1.png" });
  const seq = fake.reqs.map((r) => `${r.method} ${r.path}`);
  assert(
    seq.join() === "POST /17841400000000001/threads,GET /cont1,GET /cont1,POST /17841400000000001/threads_publish,GET /media1" &&
      fake.reqs[0]!.params.media_type === "IMAGE" && fake.reqs[0]!.params.image_url === "https://hub.example.com/media/p1.png" && fake.reqs[3]!.params.creation_id === "cont1",
    "публікація: контейнер IMAGE → статус (IN_PROGRESS → FINISHED) → threads_publish → посилання",
    seq,
  );
  assert(pub.id === "media1" && /threads\.com/.test(pub.permalink ?? "") && sleeps.length === 1, "повернуто id і посилання; між перевірками — пауза", { pub, sleeps });
  fake.reqs.length = 0;
  await threads.publish({ text: "Просто текст" });
  assert(fake.reqs[0]!.params.media_type === "TEXT" && !fake.reqs[0]!.params.image_url, "без картинки — TEXT-контейнер");
  assert(!("topic_tag" in fake.reqs[0]!.params), "без теми — параметра topic_tag немає");
  fake.reqs.length = 0;
  await threads.publish({ text: "Кава в дорогу", topic: "Кава" });
  assert(fake.reqs[0]!.params.topic_tag === "Кава", "тема поста → topic_tag");
  fake.reqs.length = 0;
  fake.failTopic = true;
  const noTopic = await threads.publish({ text: "Кава в дорогу", topic: "Кава" });
  const creates = fake.reqs.filter((r) => r.method === "POST" && r.path.endsWith("/threads"));
  const published = fake.reqs.filter((r) => r.path.endsWith("/threads_publish"));
  assert(!!noTopic.id && creates.length === 2 && !("topic_tag" in creates[1]!.params) && published.length === 1, "тему відхилено — пост виходить без неї, один раз", { creates: creates.length, published: published.length });
  fake.failTopic = false;
  fake.reqs.length = 0;
  fake.status.push("ERROR");
  let errMsg = "";
  await threads.publish({ text: "x", imageUrl: "https://hub.example.com/media/bad.png" }).catch((e: Error) => (errMsg = e.message));
  assert(/ERROR/.test(errMsg) && !fake.reqs.some((r, i) => i > 3 && r.path.endsWith("threads_publish")), "контейнер ERROR — не публікуємо, зрозуміла помилка", errMsg);
  assert(clipThreads("а".repeat(700)).length <= 500, "текст обрізається до 500 символів");

  // ═══ 4. Коментарі під нашими постами: лише чернетки, надсилає людина ═══
  fake.posts = [{ id: "post1", text: "Quencher 40oz — новий колір", timestamp: new Date(now.getTime() - 3 * H).toISOString(), permalink: "https://www.threads.com/@stansmay.ua/post/1" }];
  fake.replies.post1 = [
    { id: "rep1", text: "Скільки коштує?", username: "olena.k", timestamp: new Date(now.getTime() - H).toISOString() },
    { id: "rep2", text: "наш коментар", username: "stansmay.ua", is_reply_owned_by_me: true },
    { id: "rep3", text: "прихований", username: "spam", hide_status: "HIDDEN" },
  ];
  fake.reqs.length = 0;
  const fresh = await threads.pollReplies();
  const conv = await prisma.conversation.findFirst({ where: { channel: "THREADS" }, include: { drafts: true } });
  assert(fresh === 1 && !!conv && conv.title === "@olena.k" && !conv.aiEnabled, "новий коментар → «Діалоги» (THREADS), наші й приховані пропущено, ШІ вимкнено", { fresh, conv });
  assert(conv?.drafts.length === 1 && conv.drafts[0]!.status === "PENDING" && conv.drafts[0]!.replyToId === "rep1" && conv.drafts[0]!.createdBy === "ai", "ШІ лише підготував чернетку", conv?.drafts);
  assert(!fake.reqs.some((r) => r.method === "POST"), "нічого не надіслано в Threads без людини");
  assert((await threads.pollReplies()) === 0, "повторне опитування — без дублів");
  const aiSend = await conversations.sendToCustomer(conv!, "ai", "Привіт від ШІ");
  assert(!aiSend.ok && aiSend.error.code === "channel.approval_required" && !fake.reqs.some((r) => r.method === "POST"), "ШІ напряму в Threads — заборонено (channel.approval_required)", aiSend);
  const sysSend = await conversations.sendToCustomer(conv!, "system:autopilot", "x");
  assert(!sysSend.ok && sysSend.error.code === "channel.approval_required", "система / автопілот — теж заборонено");
  const draftId = conv!.drafts[0]!.id;
  const notMgr = await threads.approveDraft(draftId, "ai");
  assert(!notMgr.ok && notMgr.error.code === "channel.approval_required", "підтвердити чернетку може лише менеджер");
  const sent = await threads.approveDraft(draftId, "manager:Оля", "Дякуємо! Ціну й наявність підкажемо в Direct 🙌");
  const replyCreate = fake.reqs.find((r) => r.method === "POST" && r.path.endsWith("/threads"));
  assert(sent.ok && sent.value.status === "SENT" && sent.value.approvedBy === "manager:Оля" && replyCreate?.params.reply_to_id === "rep1" && replyCreate.params.text.startsWith("Дякуємо! Ціну"), "менеджер підтвердив (з правкою) → відповідь під коментарем (reply_to_id)", { sent, replyCreate });
  const again = await threads.approveDraft(draftId, "manager:Оля");
  assert(!again.ok, "повторне підтвердження — відхилено (не дублюємо)");
  const outMsg = await prisma.message.findFirst({ where: { conversationId: conv!.id, direction: "OUT" } });
  assert(outMsg?.author === "manager:Оля", "у діалозі — повідомлення від менеджера", outMsg);

  // ═══ 5. Спостерігач: правила ═══════════════════════════════════
  const ctx = { now: NOON, ownUsername: "stansmay.ua", competitors: ["rivalcups"] };
  const post = (text: string, extra: Record<string, unknown> = {}) => ({ username: "anna.m", text, postedAt: new Date(NOON.getTime() - 2 * H), ...extra });
  const cases: [string, string | null, ReturnType<typeof post>][] = [
    ["звичайний пост — можна", null, post("Без кави з собою зранку я не людина ☕")],
    ["старший за 48 год", "старший", post("кава з собою", { postedAt: new Date(NOON.getTime() - 50 * H) })],
    ["здоров'я", "чутлива", post("Лікар поставив діагноз, тепер п'ю лише воду з термоса")],
    ["політика", "чутлива", post("Вибори знову, а я з кавою з собою")],
    ["війна", "чутлива", post("Знову обстріл, сиджу в укритті з термосом")],
    ["неповнолітні", "неповнолітні", post("Мені 14 і я хочу Stanley на день народження")],
    ["негатив", "негатив", post("Ненавиджу цей спортзал, все бісить 😡")],
    ["конкурент (зі списку)", "конкурент", post("Наші термокухлі найкращі", { username: "rivalcups" })],
    ["продавець (ціни, наявність)", "конкурент", post("Термокухлі в наявності, ціна 899 грн, пишіть в дірект")],
    ["автор обмежив відповіді", "обмежив", post("Тренування о 7 ранку 💪", { audience: "MENTIONED_ONLY" })],
    ["наш власний пост", "наш", post("Новий колір", { username: "stansmay.ua" })],
  ];
  for (const [label, want, p] of cases) {
    const got = skipReason(p, ctx);
    assert(want === null ? got === null : !!got && got.includes(want), `пропуск: ${label}`, got);
  }

  const at = (iso: string) => new Date(iso);
  const pubd = (user: string, root: string, when: Date): PublishedLite => ({ targetUsername: user, rootId: root, publishedAt: when });
  const base = { author: "new.user", rootId: "rootX", dailyCap: 20, nextAllowedAt: null };
  assert(kyivHour(NOON) === 12, "часовий пояс — Europe/Kyiv");
  const night = canPublish({ ...base, now: at("2026-12-13T20:30:00Z") }, []);
  const early = canPublish({ ...base, now: at("2026-12-13T06:30:00Z") }, []);
  assert(!night.ok && night.retry && !early.ok, "лише 9:00–22:00 за Києвом (22:30 і 8:30 — ні)", { night, early });
  const twenty = Array.from({ length: 20 }, (_, i) => pubd(`u${i}`, `r${i}`, new Date(NOON.getTime() - (i + 1) * 10 * 60_000)));
  const capped = canPublish({ ...base, now: NOON }, twenty);
  assert(!capped.ok && /20/.test(capped.reason), "ліміт 20 коментарів на день", capped);
  assert(canPublish({ ...base, now: NOON, dailyCap: 21 }, twenty).ok, "ліміт налаштовується");
  assert(effectiveCap(80) === ABSOLUTE_DAILY_CAP && ABSOLUTE_DAILY_CAP === 50, "абсолютна стеля — 50, навіть якщо задати більше");
  const fifty = Array.from({ length: 50 }, (_, i) => pubd(`u${i}`, `r${i}`, new Date(NOON.getTime() - (i + 1) * 4 * 60_000)));
  assert(!canPublish({ ...base, now: NOON, dailyCap: 999 }, fifty).ok, "понад 50 — ніколи");
  const tooSoon = canPublish({ ...base, now: NOON }, [pubd("x", "r1", new Date(NOON.getTime() - 2 * 60_000))]);
  assert(!tooSoon.ok && tooSoon.retry && /3 хв/.test(tooSoon.reason), "≥ 3 хв між коментарями", tooSoon);
  const jitter = canPublish({ ...base, now: NOON, nextAllowedAt: new Date(NOON.getTime() + 60_000) }, [pubd("x", "r1", new Date(NOON.getTime() - 5 * 60_000))]);
  assert(!jitter.ok && jitter.retry, "випадкова пауза ще не минула — чекаємо", jitter);
  const slots = [0, 0.5, 0.999].map((r) => (nextSlot(NOON, () => r).getTime() - NOON.getTime()) / 60_000);
  assert(slots[0] === 3 && slots[1]! > 3 && slots[2]! < 10, "наступний слот — 3 хв + випадково до 7 хв", slots);
  const sameThread = canPublish({ ...base, now: NOON }, [pubd("other", "rootX", new Date(NOON.getTime() - 3 * 24 * H))]);
  assert(!sameThread.ok && !sameThread.retry, "в одному треді — ніколи двічі", sameThread);
  const sameAuthor = canPublish({ ...base, now: NOON }, [pubd("NEW.user", "rootY", new Date(NOON.getTime() - 6 * 24 * H))]);
  assert(!sameAuthor.ok && !sameAuthor.retry, "одному автору — раз на 7 днів", sameAuthor);
  assert(canPublish({ ...base, now: NOON }, [pubd("new.user", "rootY", new Date(NOON.getTime() - 8 * 24 * H))]).ok, "через 8 днів тому ж автору — можна");

  const prev = ["Кава з собою — це святе ☕ А ви п'єте по дорозі чи вже на місці?"];
  assert(nearDuplicate("Кава з собою — це святе ☕ А ви п’єте по дорозі чи вже на місці?!", prev), "майже повтор (інші лапки й знак) — впізнається");
  assert(!nearDuplicate("О, тренування о сьомій — повага! Що п'єте після залу?", prev), "інший текст — не повтор");
  assert(/повтор/.test(draftProblem("Кава з собою — це святе ☕ А ви п'єте по дорозі чи вже на місці?", { text: "кава" }, prev) ?? ""), "чернетка-повтор відхиляється");
  assert(!!draftProblem("Дивіться тут https://stanleybrand.com.ua", { text: "кава" }, []), "посилання в коментарі — ні");
  assert(!!draftProblem("Купуйте Stanley зі знижкою!", { text: "Що подарувати мамі?" }, []), "нав'язливий продаж — ні");
  assert(!!draftProblem("Stanley тримає каву гарячою", { text: "Ранок, кава, офіс" }, []), "товар без прохання порадити — ні");
  assert(draftProblem("Якщо шукаєте подарунок — термокухоль Stanley тримає тепло цілий день, мамі точно сподобається", { text: "Порадьте, що подарувати мамі на день народження?" }, []) === null, "товар один раз, коли просять порадити подарунок — можна");

  // ═══ 6. Спостерігач: від пошуку до публікації ══════════════════
  const approvals: bigint[] = [];
  const notifier: ThreadsCommentNotifier = {
    async requestApproval(cm) { approvals.push(cm.id); return [{ chatId: -100, messageId: approvals.length }]; },
    async resolve() {},
  };
  const observer = new ThreadsObserver({ prisma, redis: c.redis, client, threads, settings: c.settings, llm: () => llm, notifier, now: () => now, random: () => 0 });
  await c.settings.update({ "threadsObs.enabled": true, "threadsObs.mode": "approve", "threadsObs.dailyCap": 20, "threadsObs.competitors": ["rivalcups"], "threadsObs.topics": ["кава з собою", "спортзал", "термокухоль", "подарунок"] }, "test");

  const iso = (h: number) => new Date(now.getTime() - h * H).toISOString();
  fake.search["кава з собою|TOP"] = [
    { id: "pA", text: "Без кави з собою зранку я не людина ☕", username: "anna.m", timestamp: iso(2), permalink: "https://www.threads.com/@anna.m/post/A", has_replies: true },
    { id: "pOwn", text: "Наш пост про каву з собою", username: "stansmay.ua", timestamp: iso(1) },
  ];
  fake.search["кава з собою|RECENT"] = [
    { id: "pSick", text: "Лікар поставив діагноз, тепер кава з собою лише без кофеїну", username: "ira.v", timestamp: iso(1) },
    { id: "pOld", text: "Кава з собою по дорозі в офіс", username: "oleh", timestamp: iso(60) },
  ];
  fake.search["спортзал|TOP"] = [{ id: "pB", text: "Спортзал о 7 ранку, а кава з собою вже чекає 💪", username: "max.fit", timestamp: iso(3) }];
  fake.replies.pA = [
    { id: "rA1", text: "А я каву п'ю, поки чекаю ліфт — це мій лайфхак", username: "u1", has_replies: true },
    { id: "rA2", text: "+1", username: "u2" },
  ];
  fake.reqs.length = 0;
  const found = await observer.discover();
  const obs = await prisma.threadsObserved.findMany({ orderBy: { id: "asc" } });
  assert(found.found === 4 && !obs.some((o) => o.mediaId === "pOwn") && obs.some((o) => o.mediaId === "rA1" && o.kind === "REPLY" && o.rank === 1 && o.hasReplies), "пошук: TOP і RECENT за темами, наші пости пропущено, відповіді під популярним постом збережено", { found, obs: obs.map((o) => `${o.kind}:${o.mediaId}`) });
  assert(fake.reqs.filter((r) => r.path === "/keyword_search").every((r) => r.params.access_token === threads.token()) && !fake.reqs.some((r) => r.method === "POST"), "пошук нічого не публікує");

  lf.calls.length = 0;
  fake.reqs.length = 0;
  const made = await observer.draftNew();
  const st = Object.fromEntries((await prisma.threadsObserved.findMany({ where: { kind: "POST" } })).map((o) => [o.mediaId, `${o.status}:${o.skipReason ?? ""}`]));
  const draftsA = await prisma.threadsComment.findMany({ orderBy: { id: "asc" } });
  assert(made >= 1 && draftsA[0]?.status === "DRAFT" && draftsA[0].targetId === "pA" && draftsA[0].lang === "uk", "режим «З підтвердженням»: чернетка в черзі CRM", { made, draftsA });
  assert(st.pSick?.startsWith("SKIPPED:чутлива") && st.pOld?.startsWith("SKIPPED:старший"), "чутлива тема й старий пост — пропущено до ШІ", st);
  assert(approvals.length === draftsA.length && approvals.length >= 1, "чернетки пішли на ✅ / ✏️ / ❌ у Telegram", approvals);
  const dupB = st.pB ?? "";
  assert(dupB.includes("повтор"), "друга чернетка з тим самим текстом — відхилена як повтор", st);
  assert(!fake.reqs.some((r) => r.method === "POST"), "жодного запиту на публікацію під час підготовки");
  const sysPrompt = lf.calls.find((x) => x.json?.name === "threads_comment")?.system.map((s) => s.text).join("\n") ?? "";
  assert(/Жодних посилань/.test(sysPrompt) && /Мова — та сама/.test(sysPrompt), "інструкція ШІ: без посилань, мова поста");

  fake.reqs.length = 0;
  for (let i = 0; i < 3; i++) await observer.publishDue();
  await observer.tick();
  assert(!fake.reqs.some((r) => r.method === "POST") && (await prisma.threadsComment.count({ where: { status: "PUBLISHED" } })) === 0, "«З підтвердженням»: без ✅ нічого не публікується (createContainer не викликано)");

  const cA = draftsA[0]!;
  const ap = await observer.approve(cA.id, "crm:Власник");
  assert(ap.status === "APPROVED" && ap.approvedBy === "crm:Власник", "✅ у CRM → у черзі на публікацію");
  now = new Date("2026-12-13T21:00:00Z"); // 23:00 за Києвом
  assert((await observer.publishDue()) === null && !fake.reqs.some((r) => r.method === "POST"), "о 23:00 за Києвом — не публікуємо, чекаємо ранку");
  now = NOON;
  const done = await observer.publishDue();
  const create = fake.reqs.find((r) => r.method === "POST" && r.path.endsWith("/threads"));
  assert(done?.status === "PUBLISHED" && create?.params.reply_to_id === "pA" && create.params.media_type === "TEXT" && !!done.permalink, "публікація: коментар під постом (reply_to_id), посилання збережено", { done, create });
  assert((await prisma.threadsObserved.findUnique({ where: { mediaId: "pA" } }))?.status === "COMMENTED", "пост позначено «прокоментовано»");
  assert(Number(await c.redis.get("thobs:nextAt")) === NOON.getTime() + 3 * 60_000, "наступний коментар — не раніше ніж через 3 хв (+ випадкова пауза)");

  // Друга чернетка (інший автор) підтверджена одразу — має чекати паузу.
  const second = await prisma.threadsComment.create({ data: { targetId: "pZ", rootId: "pZ", targetUsername: "zoya", targetText: "Тренування й термос", lang: "uk", text: "Термос на тренуванні — розумно! Що всередині, чай чи вода?", status: "APPROVED", approvedBy: "crm:test", createdBy: "manual" } });
  fake.reqs.length = 0;
  now = new Date(NOON.getTime() + 60_000);
  assert((await observer.publishDue()) === null && !fake.reqs.some((r) => r.method === "POST"), "через 1 хв після попереднього — ще ні (≥ 3 хв)");
  now = new Date(NOON.getTime() + 4 * 60_000);
  const p2 = await observer.publishDue();
  assert(p2?.id === second.id && p2.status === "PUBLISHED", "після паузи — публікується наступний");
  // Той самий автор, що й pA, — у межах 7 днів.
  const third = await prisma.threadsComment.create({ data: { targetId: "pA2", rootId: "pA2", targetUsername: "anna.m", targetText: "Знову кава", lang: "uk", text: "Ранкова кава — найкращий ритуал. Яка улюблена?", status: "APPROVED", approvedBy: "crm:test", createdBy: "manual" } });
  now = new Date(NOON.getTime() + 20 * 60_000);
  await observer.publishDue();
  const t3 = await prisma.threadsComment.findUnique({ where: { id: third.id } });
  assert(t3?.status === "REJECTED" && /7 днів/.test(t3.error ?? ""), "тому ж автору за 7 днів — відхилено", t3);
  // У той самий тред — ніколи двічі.
  const fourth = await prisma.threadsComment.create({ data: { targetId: "pA", rootId: "pA", targetUsername: "someone", targetText: "x", lang: "uk", text: "Ще один коментар у той самий тред, але інший", status: "APPROVED", approvedBy: "crm:test", createdBy: "manual" } });
  now = new Date(NOON.getTime() + 40 * 60_000);
  await observer.publishDue();
  assert((await prisma.threadsComment.findUnique({ where: { id: fourth.id } }))?.status === "REJECTED", "у тред, де вже є наш коментар, — відхилено");

  // Аварійний вимикач.
  const fifth = await prisma.threadsComment.create({ data: { targetId: "pK", rootId: "pK", targetUsername: "kate", targetText: "Спортзал", lang: "uk", text: "Після залу — тільки вода і гарний настрій 💪", status: "APPROVED", approvedBy: "crm:test", createdBy: "manual" } });
  await c.settings.update({ "threadsObs.enabled": false }, "test");
  fake.reqs.length = 0;
  now = new Date(NOON.getTime() + 2 * H);
  await observer.publishDue();
  await observer.tick();
  assert(!fake.reqs.length && (await prisma.threadsComment.findUnique({ where: { id: fifth.id } }))?.status === "APPROVED", "вимикач: спостерігач вимкнено — жодного запиту до Threads");
  await prisma.threadsComment.update({ where: { id: fifth.id }, data: { status: "REJECTED" } });

  // Режим «Авто» — лише явним перемикачем; чернетка одразу APPROVED.
  await c.settings.update({ "threadsObs.enabled": true, "threadsObs.mode": "auto" }, "test");
  await prisma.threadsObserved.create({ data: { mediaId: "pG", kind: "POST", rootId: "pG", username: "gift.hunter", text: "Порадьте, що подарувати мамі? Вона п'є каву з собою щодня", postedAt: new Date(now.getTime() - H), topic: "подарунок" } });
  lf.draft = () => ({ relevant: true, reply: "Якщо мама п'є каву в дорозі — термокухоль Stanley, щоб не холола до обіду, буде дуже доречним", usedInsights: [], why: "просить порадити" });
  approvals.length = 0;
  await observer.draftNew();
  const auto = await prisma.threadsComment.findFirst({ where: { targetId: "pG" } });
  assert(auto?.status === "APPROVED" && auto.approvedBy === "auto" && approvals.length === 0, "«Авто» (явний перемикач власника): чернетка одразу в черзі на публікацію", auto);
  await c.settings.update({ "threadsObs.mode": "approve" }, "test");

  // ═══ 7. Пам'ять: виділення прийомів і злиття ═══════════════════
  await prisma.threadsInsight.create({ data: { pattern: "Питання до автора наприкінці", why: "Запрошує до розмови, автор відповідає", example: "", tags: ["кава"], score: 6 } });
  lf.insights = () => ({
    insights: [
      { pattern: "Питання до автора наприкінці коментаря", why: "Запрошує до розмови — автор охоче відповідає, гілка росте", example: "Пита, як автор п'є каву в дорозі", tags: ["Кава", "ранок"], score: 8 },
      { pattern: "Побутовий лайфхак у тему", why: "Корисна дрібниця, яку хочеться зберегти", example: "Порада пити каву, поки чекаєш ліфт", tags: ["кава", "лайфхак"], score: 7 },
    ],
  });
  lf.calls.length = 0;
  const learned = await observer.learn();
  const learnCall = lf.calls.find((x) => x.json?.name === "threads_insights");
  assert(learned.created === 1 && learned.merged === 1 && learned.analyzed >= 2, "щогодинний аналіз: 1 новий прийом, 1 злитий зі схожим", learned);
  assert(!!learnCall && /ліфт/.test(JSON.stringify(learnCall.messages)) && !/\+1/.test(JSON.stringify(learnCall.messages).replace(/місце у TOP/g, "")), "в ШІ пішли лише «вистрілені» відповіді (TOP + обговорення)", learnCall?.messages);
  const mem = await prisma.threadsInsight.findMany({ orderBy: { id: "asc" } });
  assert(mem.length === 2 && mem[0]!.sources === 2 && mem[0]!.score === 7 && mem[0]!.tags.includes("ранок") && mem[1]!.tags.join() === "кава,лайфхак", "злиття: джерел 2, оцінка усереднена, теги об'єднано", mem);
  assert((await prisma.threadsObserved.count({ where: { kind: "REPLY", analyzedAt: null } })) === 0, "проаналізовані відповіді позначено");
  assert(standoutReplies([{ id: "a", rootId: "r", likes: 30, rank: null, hasReplies: false }, { id: "b", rootId: "r", likes: 2, rank: null, hasReplies: false }, { id: "c", rootId: "r", likes: 3, rank: null, hasReplies: false }]).join() === "a", "якщо лайки відомі — ≥ 3× медіани сусідів");
  assert(updatedScore(5, 10, 2) > 5 && updatedScore(5, 0, 0) < 5, "оцінка росте з лайками й відповідями наших коментарів");

  fake.insights[done!.mediaId!] = { likes: 12, replies: 3, views: 400 };
  await prisma.threadsComment.update({ where: { id: cA.id }, data: { insightIds: [String(mem[0]!.id)] } });
  const before = mem[0]!.score;
  assert(matchTopicsOk(), "тема впізнається в різних відмінках (кава → кави, офіс → офісі), прийменники не рахуються");
  await observer.refreshMetrics();
  const afterC = await prisma.threadsComment.findUnique({ where: { id: cA.id } });
  const afterI = await prisma.threadsInsight.findUnique({ where: { id: mem[0]!.id } });
  assert(afterC?.likes === 12 && afterC.replies === 3 && (afterI?.score ?? 0) !== before, "лайки й відповіді наших коментарів → оцінка прийому", { afterC, afterI });

  // ═══ 8. CRM: маршрути Threads ══════════════════════════════════
  const app2 = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
    threads: { service: threads, observer, settings: c.settings },
  });
  const call2 = async (method: string, url: string, token: string | null, body?: unknown) => {
    const r = await app2.inject({ method: method as "GET", url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.statusCode, json: r.json() as any, body: r.body };
  };
  await call2("POST", "/api/crm/staff", OWNER, { login: "s7-manager", name: "Менеджер", role: "MANAGER", password: "s7-manager-pass-1" });
  const M = (await call2("POST", "/api/crm/login", null, { login: "s7-manager", password: "s7-manager-pass-1" })).json.token as string;
  const ov = await call2("GET", "/api/crm/threads/observer", M);
  assert(ov.status === 200 && ov.json.settings.mode === "approve" && ov.json.today.cap === 20 && ov.json.limits.noLikeCounts === true && Array.isArray(ov.json.published), "CRM: огляд спостерігача (налаштування, ліміти API, опубліковане)", ov.json.settings);
  assert((await call2("PATCH", "/api/crm/threads/observer", M, { mode: "auto" })).status === 403, "менеджер не вмикає «Авто»");
  assert((await call2("PATCH", "/api/crm/threads/observer", OWNER, { dailyCap: 51 })).status === 400, "ліміт понад 50 — не приймається");
  const stop = await call2("POST", "/api/crm/threads/observer/stop", M);
  assert(stop.status === 200 && !(await c.settings.all())["threadsObs.enabled"], "«Зупинити все» може і менеджер");
  const memList = await call2("GET", "/api/crm/threads/memory", M);
  assert(memList.status === 200 && memList.json.items.length === 2, "CRM: «Пам'ять Threads»");
  const off = await call2("PATCH", `/api/crm/threads/memory/${mem[1]!.id}`, M, { enabled: false, why: "Корисна дрібниця, яку хочеться зберегти собі" });
  assert(off.status === 200 && off.json.item.enabled === false, "запис пам'яті можна вимкнути й відредагувати");
  const draftsHttp = await call2("GET", `/api/crm/conversations/${conv!.id}/drafts`, M);
  assert(draftsHttp.status === 200 && draftsHttp.json.items[0]?.status === "SENT", "CRM: чернетки діалогу Threads");
  await app2.close();

  // Прибирання
  await prisma.threadsComment.deleteMany();
  await prisma.threadsObserved.deleteMany();
  await prisma.threadsInsight.deleteMany();
  await prisma.replyDraft.deleteMany();
  await prisma.conversation.deleteMany({ where: { channel: "THREADS" } });
  await prisma.order.deleteMany({ where: { number: { startsWith: "TS7" } } });
  await prisma.integrationSecret.deleteMany();
  await prisma.setting.deleteMany();
  await prisma.staffUser.deleteMany({ where: { login: "s7-manager" } });
  const left = await c.redis.keys("thobs:*");
  if (left.length) await c.redis.del(...left);
  console.log(`\n${failed ? "❌" : "✅"} stage7: ${passed} passed, ${failed} failed`);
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
