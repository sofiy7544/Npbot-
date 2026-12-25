/**
 * Етап 4 — маркетинг: реклама (Insights), права на паузу кампаній, планувальник автопілота,
 * підтвердження через Telegram і CRM, послідовність викликів Graph API для сторіс/постів,
 * розміри картинок. Meta — заглушка fetch, без мережі. Справжні Postgres/Redis.
 *
 * УВАГА: очищає ContentPost, AdSpendDaily, StaffUser, Setting тестової бази.
 *   npm run test:stage4
 */
import "./stage4.env.js"; // має бути першим
import sharp from "sharp";
import { Bot } from "grammy";
import type { ContentPost } from "@prisma/client";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { MetaGraphClient } from "../src/infrastructure/meta/MetaGraphClient.js";
import { AdsService, costPerOrder, mapMetrics, minorToMajor, periodRange } from "../src/application/use-cases/marketing/AdsService.js";
import { ContentService, planSlots, type ApprovalRef, type ContentApprovalNotifier } from "../src/application/use-cases/marketing/ContentService.js";
import { ContentGenerator, templateText } from "../src/application/use-cases/marketing/ContentGenerator.js";
import { ContentPublisher } from "../src/infrastructure/meta/ContentPublisher.js";
import { renderCard, MediaStore, makePhotoLoader } from "../src/infrastructure/media/ContentRenderer.js";
import { kyivTime } from "../src/shared/kyiv-time.js";
import { SETTINGS_DEFAULTS } from "../src/application/use-cases/admin/SettingsService.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? `\n   ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

/** Заглушка Graph API: відповідає за правилами, записує всі виклики. */
type Call = { method: string; path: string; params: Record<string, string> };
function graphStub(route: (c: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const params: Record<string, string> = {};
    u.searchParams.forEach((v, k) => (params[k] = v));
    if (init?.body instanceof URLSearchParams) init.body.forEach((v, k) => (params[k] = v));
    const call: Call = { method: init?.method ?? "GET", path: u.pathname.replace(/^\/v\d+\.\d+\//, ""), params };
    calls.push(call);
    try {
      const body = await route(call);
      return new Response(JSON.stringify(body ?? {}), { status: 200, headers: { "content-type": "application/json" } });
    } catch (e) {
      const err = e as { code?: number; message?: string };
      return new Response(JSON.stringify({ error: { message: err.message ?? "fail", code: err.code ?? 100 } }), { status: 400 });
    }
  }) as typeof fetch;
  return { fetch: f, calls };
}

const OWNER = process.env.ADMIN_API_TOKEN!;

async function main() {
  const c = await buildContainer();
  const { prisma, redis } = c;

  await prisma.contentPost.deleteMany();
  await prisma.adSpendDaily.deleteMany();
  await prisma.staffUser.deleteMany();
  await prisma.setting.deleteMany();
  await c.bootstrapCatalog();
  const productCount = await prisma.product.count();
  assert(productCount > 0, `товари в базі для автопілота (${productCount})`);

  // ── 1. Час за Києвом ─────────────────────────────────────
  console.log("\n— Київський час");
  assert(kyivTime("2026-07-01", 10, 0).toISOString() === "2026-07-01T07:00:00.000Z", "літо: 10:00 Київ = 07:00 UTC");
  assert(kyivTime("2026-12-13", 10, 0).toISOString() === "2026-12-13T08:00:00.000Z", "зима: 10:00 Київ = 08:00 UTC");
  assert(kyivTime("2026-03-29", 12, 0).toISOString() === "2026-03-29T09:00:00.000Z", "день переходу на літній час");

  // ── 2. Реклама: розбір Insights ───────────────────────────
  console.log("\n— Реклама: метрики");
  const m = mapMetrics({
    spend: "1234.567",
    impressions: "50000",
    reach: "30000",
    clicks: "800",
    ctr: "1.6",
    cpc: "1.54",
    actions: [
      { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "40" },
      { action_type: "lead", value: "3" },
      { action_type: "omni_purchase", value: "5" },
      { action_type: "purchase", value: "5" },
      { action_type: "link_click", value: "700" },
    ],
  });
  assert(m.spend === 1234.57 && m.impressions === 50000 && m.clicks === 800, "spend/покази/кліки з рядків", m);
  assert(m.messages === 40 && m.leads === 3 && m.purchases === 5 && m.results === 48, "результати = переписки + ліди + покупки (покупки без дубля)", m);
  const m2 = mapMetrics({ spend: "100", impressions: "1000", clicks: "20" });
  assert(m2.ctr === 2 && m2.cpc === 5, "CTR і ціна кліку рахуються, якщо Meta їх не дала", m2);
  assert(minorToMajor("150000") === 1500 && minorToMajor(undefined) === null, "бюджет з копійок у гривні");
  assert(costPerOrder(1000, 8) === 125 && costPerOrder(1000, 0) === null, "витрати на 1 замовлення");
  const pr = periodRange("7d", new Date("2026-12-13T10:00:00Z"));
  assert(pr.since === "2026-12-07" && pr.until === "2026-12-13", "7 днів = сьогодні + 6 попередніх", pr);

  // Справжній режим з заглушкою Meta. Час — у майбутньому, щоб рахувати лише тестові замовлення.
  console.log("\n— Реклама: акаунт Meta (заглушка)");
  const NOW = new Date("2031-05-20T12:00:00Z");
  const testOrders = [];
  for (const [i, src, total] of [[1, "INSTAGRAM", 2200], [2, "FACEBOOK", 1800], [3, "SITE", 5000], [4, "INSTAGRAM", 900]] as const) {
    testOrders.push(
      await prisma.order.create({
        data: {
          number: `T4-${Date.now()}-${i}`, source: src, firstName: "Тест", lastName: "Реклама", phone: "+380671112233", cityName: "Київ",
          subtotal: total, total, createdAt: new Date(NOW.getTime() - i * 3_600_000),
        },
      }),
    );
  }
  const ads = graphStub((call) => {
    if (call.path === "act_555000111" ) return { name: "StanSmay Ads", currency: "UAH", account_status: 1, amount_spent: "1234500", balance: "0" };
    if (call.path === "act_555000111/insights" && call.params.level === "account")
      return { data: [{ spend: "600.00", impressions: "24000", reach: "15000", clicks: "360", ctr: "1.5", cpc: "1.67", actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "30" }] }] };
    if (call.path === "act_555000111/insights" && call.params.level === "campaign")
      return { data: [{ campaign_id: "120001", campaign_name: "Direct", spend: "450", impressions: "18000", clicks: "300", actions: [] }, { campaign_id: "120002", spend: "150", impressions: "6000", clicks: "60" }] };
    if (call.path === "act_555000111/campaigns")
      return { data: [
        { id: "120001", name: "Direct", status: "ACTIVE", effective_status: "ACTIVE", daily_budget: "40000" },
        { id: "120002", name: "Ретаргет", status: "PAUSED", effective_status: "PAUSED", daily_budget: "15000" },
        { id: "120003", name: "Стара", status: "DELETED", effective_status: "DELETED" },
      ] };
    if (call.method === "POST" && call.path === "120001") return { success: true };
    throw new Error(`unexpected ${call.method} ${call.path}`);
  });
  const liveAds = new AdsService({
    prisma, redis,
    graph: new MetaGraphClient(() => "v21.0", ads.fetch),
    creds: () => ({ accountId: "555000111", token: "ads-token" }),
    now: () => NOW,
  });
  await liveAds.invalidate();
  const sum = await liveAds.summary("today", { refresh: true });
  assert(!sum.demo && !sum.error, "живий режим без помилок", sum.error);
  assert(sum.totals.spend === 600 && sum.totals.results === 30, "підсумок акаунта: 600 ₴, 30 переписок", sum.totals);
  assert(sum.orders.count === 3 && sum.orders.revenue === 4900, "замовлення з Instagram/Facebook за період (сайт не рахується)", sum.orders);
  assert(sum.costPerOrder === 200, "реклама на 1 замовлення = 600 / 3 = 200 ₴", sum.costPerOrder);
  assert(sum.campaigns.length === 2 && sum.campaigns[0]!.id === "120001", "видалені кампанії сховано, активні — першими");
  assert(sum.campaigns[0]!.dailyBudget === 400 && sum.campaigns[0]!.spend === 450, "бюджет 40000 коп. = 400 ₴; витрати кампанії зведено", sum.campaigns[0]);
  assert(sum.account?.amountSpent === 12345 && sum.account.statusText === "активний", "акаунт: витрачено за весь час і статус", sum.account);
  const tr = ads.calls.find((x) => x.params.level === "account");
  assert(tr?.params.time_range === JSON.stringify({ since: "2031-05-20", until: "2031-05-20" }), "time_range за київською датою", tr?.params);
  assert(ads.calls.every((x) => !x.params.access_token), "токен іде в заголовку, а не в URL");
  const n = ads.calls.length;
  await liveAds.summary("today");
  assert(ads.calls.length === n, "повторний запит — з кешу Redis (без звернення до Meta)");
  await liveAds.setCampaignStatus("120001", "PAUSED", "crm:owner");
  const post = ads.calls.at(-1)!;
  assert(post.method === "POST" && post.path === "120001" && post.params.status === "PAUSED", "пауза: POST /{campaign_id} status=PAUSED", post);
  const audit = await prisma.auditLog.findFirst({ where: { action: "ads.campaign_paused" }, orderBy: { id: "desc" } });
  assert(!!audit && (audit.after as { by?: string }).by === "crm:owner", "пауза записана в журнал");
  await liveAds.summary("today");
  assert(ads.calls.length > n + 1, "після паузи кеш скинуто");
  await liveAds.snapshot();
  const snap = await liveAds.today();
  assert(snap?.spend === 600 && snap.currency === "UAH", "щоденний знімок витрат для «Огляду»", snap);
  await prisma.order.deleteMany({ where: { id: { in: testOrders.map((o) => o.id) } } });

  // ── 3. HTTP: права, редирект, картинки ────────────────────
  console.log("\n— HTTP: ролі й маршрути");
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
    marketing: { ads: c.ads, pages: c.pages, content: c.content, settings: c.settings, media: c.media, publishLive: () => false, aiLive: () => false },
  });
  type Res = { status: number; json: any; headers: Record<string, unknown>; raw: Buffer };
  const call = async (method: string, url: string, token?: string | null, body?: unknown): Promise<Res> => {
    const r = await app.inject({
      method: method as "GET",
      url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json: unknown = null;
    try {
      json = r.json();
    } catch {
      json = r.body;
    }
    return { status: r.statusCode, json, headers: r.headers, raw: r.rawPayload };
  };
  const slash = await call("GET", "/crm/");
  assert(slash.status === 302 && slash.headers.location === "/crm", "/crm/ → 302 на /crm", slash.headers);
  assert((await call("GET", "/crm")).status === 200, "/crm відкривається");

  await call("POST", "/api/crm/staff", OWNER, { login: "manager4", name: "Олена", role: "MANAGER", password: "manager4-pass-123" });
  await call("POST", "/api/crm/staff", OWNER, { login: "viewer4", name: "Бух", role: "VIEWER", password: "viewer4-pass-123" });
  const M = (await call("POST", "/api/crm/login", null, { login: "manager4", password: "manager4-pass-123" })).json.token as string;
  const V = (await call("POST", "/api/crm/login", null, { login: "viewer4", password: "viewer4-pass-123" })).json.token as string;

  // Етап 9: витрати на рекламу — лише власнику.
  assert((await call("GET", "/api/crm/marketing/ads?period=30d", M)).status === 403, "менеджер НЕ бачить витрати на рекламу (етап 9)");
  const adsDemo = await call("GET", "/api/crm/marketing/ads?period=30d", OWNER);
  assert(adsDemo.status === 200 && adsDemo.json.demo === true && adsDemo.json.campaigns.length === 3, "власник бачить рекламу (демо без акаунта)", adsDemo.json);
  assert((await call("GET", "/api/crm/marketing/ads?period=year", OWNER)).status === 400, "невірний період — 400");
  assert((await call("GET", "/api/crm/marketing/ads")).status === 401, "без входу — 401");
  const mPause = await call("POST", "/api/crm/marketing/ads/campaigns/demo-1/status", M, { status: "PAUSED" });
  assert(mPause.status === 403, "менеджер НЕ може ставити кампанію на паузу — 403", mPause.json);
  assert((await call("POST", "/api/crm/marketing/ads/campaigns/demo-1/status", V, { status: "PAUSED" })).status === 403, "перегляд — 403");
  const oPause = await call("POST", "/api/crm/marketing/ads/campaigns/demo-1/status", OWNER, { status: "PAUSED" });
  assert(oPause.status === 200, "власник ставить на паузу", oPause.json);
  const after = await call("GET", "/api/crm/marketing/ads?period=30d", OWNER);
  assert(after.json.campaigns.find((x: { id: string }) => x.id === "demo-1")?.status === "PAUSED", "статус кампанії змінився");
  await call("POST", "/api/crm/marketing/ads/campaigns/demo-1/status", OWNER, { status: "ACTIVE" });
  assert((await call("POST", "/api/crm/marketing/ads/campaigns/1;drop/status", OWNER, { status: "PAUSED" })).status === 400, "сміттєвий id кампанії — 400");

  const pages = await call("GET", "/api/crm/marketing/pages", M);
  assert(pages.status === 200 && pages.json.demo === true && pages.json.items.length === 3, "сторінки: FB, IG, реклама (демо)", pages.json);

  assert((await call("PATCH", "/api/crm/marketing/autopilot", M, { "autopilot.enabled": true })).status === 403, "менеджер НЕ змінює налаштування автопілота");
  assert((await call("PATCH", "/api/crm/marketing/autopilot", OWNER, { "ai.enabled": false })).status === 400, "через автопілот не можна змінити інші налаштування");
  assert((await call("PATCH", "/api/crm/marketing/autopilot", OWNER, { "autopilot.hourFrom": 20, "autopilot.hourTo": 10 })).status === 400, "вікно «з 20 до 10» — 400");
  const ap = await call("PATCH", "/api/crm/marketing/autopilot", OWNER, { "autopilot.storiesPerDay": 3, "autopilot.notes": "Акція на Quencher" });
  assert(ap.status === 200 && ap.json.settings["autopilot.storiesPerDay"] === 3, "власник змінює налаштування автопілота", ap.json);

  const gen = await call("POST", "/api/crm/marketing/content", M, { kind: "STORY" });
  assert(gen.status === 201 && gen.json.post.status === "DRAFT" && gen.json.post.createdBy === "manager:Олена", "менеджер генерує сторіс → чернетка", gen.json);
  const img = await call("GET", gen.json.post.imageUrl);
  assert(img.status === 200 && img.headers["content-type"] === "image/jpeg", "картинка віддається публічно на /media/…");
  assert((await call("GET", "/media/..%2F..%2Fetc%2Fpasswd")).status === 404, "/media не виходить за межі папки");
  assert((await call("POST", "/api/crm/marketing/content", V, { kind: "POST" })).status === 403, "перегляд не генерує");
  const appr = await call("POST", `/api/crm/marketing/content/${gen.json.post.id}/approve`, M);
  assert(appr.status === 200 && appr.json.post.status === "SCHEDULED", "менеджер підтверджує в CRM → заплановано", appr.json);
  assert((await call("POST", `/api/crm/marketing/content/${gen.json.post.id}/approve`, M)).status === 409, "повторне підтвердження — 409");
  const pub = await call("POST", `/api/crm/marketing/content/${gen.json.post.id}/publish`, M);
  assert(pub.status === 200 && pub.json.post.status === "PUBLISHED" && pub.json.post.externalIds.INSTAGRAM?.mock === true, "«Опублікувати зараз» у тестовому режимі", pub.json);
  const dash = await call("GET", "/api/crm/dashboard", M);
  assert(dash.status === 200 && dash.json.marketing && typeof dash.json.marketing.content.scheduled === "number", "«Огляд» має картки маркетингу", dash.json.marketing);
  const set = await call("GET", "/api/crm/settings", OWNER);
  assert(set.json.integrations.marketing && set.json.integrations.marketing.adAccount === false, "«Налаштування» показують стан маркетингу");

  // ── 4. Планувальник автопілота ────────────────────────────
  console.log("\n— Автопілот: слоти");
  const S = { ...SETTINGS_DEFAULTS, "autopilot.storiesPerDay": 2, "autopilot.postsPerWeek": 3, "autopilot.hourFrom": 10, "autopilot.hourTo": 20 };
  const now = new Date("2026-12-14T06:00:00Z"); // 08:00 Київ, понеділок
  const slots = planSlots(S, now);
  const stories = slots.filter((x) => x.kind === "STORY");
  assert(stories.length === 4, "2 сторіс на день × 2 доби = 4", slots.map((x) => x.key));
  assert(stories[0]!.key === "STORY:2026-12-14T12:30" && stories[1]!.key === "STORY:2026-12-14T17:30", "сторіс рівномірно у вікні 10–20", stories.map((x) => x.key));
  assert(slots.every((x) => x.at > now && x.at.getTime() <= now.getTime() + 48 * 3_600_000), "лише майбутні слоти в межах 48 год");
  const inWindow = slots.every((x) => {
    const h = Number(x.key.slice(-5, -3));
    return h >= 10 && h < 20;
  });
  assert(inWindow, "усі слоти в межах вікна публікацій");
  let weekPosts = 0;
  for (let d = 0; d < 7; d++) weekPosts += planSlots(S, new Date(Date.UTC(2026, 11, 14 + d, 0, 0)), 24).filter((x) => x.kind === "POST" && x.key.includes(`2026-12-${14 + d}`)).length;
  assert(weekPosts === 3, `3 пости на тиждень → за 7 днів рівно 3 (вийшло ${weekPosts})`);
  assert(planSlots({ ...S, "autopilot.storiesPerDay": 0, "autopilot.postsPerWeek": 0 }, now).length === 0, "0/0 — нічого не планує");

  console.log("\n— Автопілот: черга, Telegram, CRM");
  const sent: { post: ContentPost; path: string | null }[] = [];
  const resolved: { id: bigint; note: string }[] = [];
  const notifier: ContentApprovalNotifier = {
    remove: async () => [],
    async requestApproval(p, path) {
      sent.push({ post: p, path });
      return [{ chatId: -1009990001, messageId: 100 + sent.length } satisfies ApprovalRef];
    },
    async resolve(p, _refs, note) {
      resolved.push({ id: p.id, note });
    },
  };
  let clock = now;
  const media = new MediaStore(process.env.MEDIA_DIR!);
  const mkService = (publisher: ContentPublisher, opts: { publicUrl?: string; generator?: ContentGenerator } = {}) =>
    new ContentService({
      prisma,
      settings: c.settings,
      generator: opts.generator ?? new ContentGenerator(() => null),
      publisher,
      media,
      loadPhoto: makePhotoLoader(() => ""),
      publicUrl: () => opts.publicUrl ?? "https://hub.example.com",
      notifier,
      now: () => clock,
    });
  const mockPublisher = new ContentPublisher(new MetaGraphClient(() => "v21.0"), () => ({ pageToken: "", pageId: "", igUserId: "" }));
  const svc = mkService(mockPublisher);
  await prisma.contentPost.deleteMany();
  await c.settings.update({ "autopilot.enabled": false }, "test");
  assert((await svc.plan()) === 0, "автопілот вимкнено — нічого не планує");
  await c.settings.update(
    { "autopilot.enabled": true, "autopilot.mode": "approve", "autopilot.storiesPerDay": 2, "autopilot.postsPerWeek": 3, "autopilot.hourFrom": 10, "autopilot.hourTo": 20 },
    "test",
  );
  const expected = planSlots(await c.settings.all(), clock).length;
  const first = await svc.plan();
  assert(first === 3, "за один прохід — не більше 3 нових (не перевантажуємо ШІ)", first);
  let total = first;
  for (let i = 0; i < 5; i++) total += await svc.plan();
  assert(total === expected, `черга заповнена на 2 доби: ${total} з ${expected}`);
  assert((await svc.plan()) === 0, "повторний прохід не дублює слоти");
  const drafts = await prisma.contentPost.findMany({ where: { status: "DRAFT" }, orderBy: { scheduledAt: "asc" } });
  assert(drafts.length === expected && drafts.every((d) => d.slotKey && d.imageFile), "режим «з підтвердженням» → усі чернетки з картинкою");
  assert(sent.length === expected && sent.every((x) => !!x.path?.endsWith(".jpg")), "кожна чернетка пішла в Telegram з картинкою", sent.length);
  const story = drafts.find((d) => d.kind === "STORY")!;
  const st = await sharp(media.path(story.imageFile!)).metadata();
  assert(st.format === "jpeg" && st.width === 1080 && st.height === 1920, "сторіс — JPEG 1080×1920", st);
  const postD = drafts.find((d) => d.kind === "POST");
  if (postD) {
    const pm = await sharp(media.path(postD.imageFile!)).metadata();
    assert(pm.format === "jpeg" && pm.width === 1080 && pm.height === 1350, "пост — JPEG 1080×1350", pm);
  }

  // Кнопки в Telegram через справжній обробник grammy (API — заглушка).
  const tgCalls: { method: string; payload: any }[] = [];
  const bot = new Bot("123456:TEST-TOKEN", {
    botInfo: { id: 1, is_bot: true, first_name: "Stanley", username: "stanley_test_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as any,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    tgCalls.push({ method, payload });
    return { ok: true, result: true } as any;
  });
  registerHandlers(bot, {
    ingest: null as any, createTtn: null as any, draftRepo: null as any, np: c.np, createTtnForOrder: null as any,
    orderChats: [], adminIds: [777], chats: c.telegramChats, content: svc,
  });
  const press = (data: string, fromId: number, chatId: number) =>
    bot.handleUpdate({
      update_id: Math.floor(Math.random() * 1e9),
      callback_query: {
        id: `q${Math.random()}`, from: { id: fromId, is_bot: false, first_name: "Олена" }, chat_instance: "ci", data,
        message: { message_id: 101, date: 0, chat: { id: chatId, type: "supergroup", title: "Stanley" } },
      },
    } as any);
  const d1 = drafts[0]!;
  await press(`content_ok:${d1.id}`, 555, -1001112223334);
  assert((await prisma.contentPost.findUnique({ where: { id: d1.id } }))!.status === "DRAFT", "чужа група / не адмін — кнопка не діє");
  assert(tgCalls.some((x) => x.method === "answerCallbackQuery" && x.payload.show_alert), "… і показує «немає доступу»");
  // 20.12.2026: не-адмін підтверджує лише в групі з галочкою «Контент» (групи замовлень / Posta — ні).
  const testChat = await prisma.telegramChat.upsert({
    where: { chatId: BigInt(-1009990001) },
    create: { chatId: BigInt(-1009990001), title: "Контент (тест)", type: "supergroup", mode: "ACTIVE", addedBy: "test" },
    update: {},
  });
  await c.telegramChats.update(testChat.id, { mode: "ACTIVE", notifyContent: true });
  await press(`content_ok:${d1.id}`, 555, -1009990001);
  const ok1 = (await prisma.contentPost.findUnique({ where: { id: d1.id } }))!;
  assert(ok1.status === "SCHEDULED" && ok1.scheduledAt!.getTime() === d1.scheduledAt!.getTime(), "✅ у групі для контенту → заплановано на свій слот", ok1.status);
  assert(resolved.some((r) => r.id === d1.id && r.note.includes("Олена")), "повідомлення в Telegram оновлено (хто підтвердив)");
  const d2 = drafts[1]!;
  await press(`content_skip:${d2.id}`, 777, 777);
  assert((await prisma.contentPost.findUnique({ where: { id: d2.id } }))!.status === "REJECTED", "❌ від адміна → пропущено");
  const d3 = drafts[2]!;
  const before = sent.length;
  await press(`content_again:${d3.id}`, 777, 777);
  const again = (await prisma.contentPost.findUnique({ where: { id: d3.id } }))!;
  assert(again.status === "DRAFT" && again.imageFile !== d3.imageFile, "🔄 → новий варіант (нова картинка), знову чернетка");
  assert(sent.length === before + 1, "новий варіант знову надіслано на підтвердження");
  assert(!(await media.exists(d3.imageFile)), "стара картинка видалена");

  // Автоматичний режим
  await prisma.contentPost.deleteMany();
  await c.settings.update({ "autopilot.mode": "auto" }, "test");
  const sentBefore = sent.length;
  await svc.plan();
  const autoPosts = await prisma.contentPost.findMany();
  assert(autoPosts.length > 0 && autoPosts.every((p) => p.status === "SCHEDULED"), "режим «повністю сам» → одразу заплановано");
  assert(sent.length === sentBefore, "… і нічого не надсилає на підтвердження");

  // Публікація в свій час + картинка зникла з диска
  const due = autoPosts[0]!;
  await media.remove(due.imageFile);
  clock = new Date(due.scheduledAt!.getTime() + 60_000);
  await svc.publishDue();
  const pubd = (await prisma.contentPost.findUnique({ where: { id: due.id } }))!;
  assert(pubd.status === "PUBLISHED" && !!pubd.publishedAt, "настав час → опубліковано (mock)", pubd.status);
  assert(pubd.imageFile === due.imageFile && (await media.exists(pubd.imageFile)), "картинку, що зникла з диска, намальовано знову — під тим самим ім'ям");

  // Превʼю в CRM / посилання для Meta після перезапуску: GET /media/<файл> малює картинку знову
  const other = autoPosts.find((p) => p.id !== due.id && p.imageFile);
  if (other) {
    await media.remove(other.imageFile);
    const [b1, b2] = await Promise.all([svc.restoreImage(other.imageFile!), svc.restoreImage(other.imageFile!)]);
    assert(!!b1 && b1.length > 1000 && b1[0] === 0xff && b1[1] === 0xd8, "restoreImage: зниклу картинку публікації намальовано (JPEG)", b1?.length);
    assert(!!b2 && (await media.exists(other.imageFile)), "… під тим самим ім'ям, два одночасні запити — без помилок");
    const keep = (await prisma.contentPost.findUnique({ where: { id: other.id } }))!;
    assert(keep.imageFile === other.imageFile, "… запис публікації не змінився");
  } else assert(false, "для перевірки restoreImage потрібна ще одна публікація з картинкою");
  assert((await svc.restoreImage("c-post-000000000000.jpg")) === null, "restoreImage: чужий/невідомий файл → null (404)");
  assert((await svc.restoreImage("../../etc/passwd")) === null, "restoreImage: небезпечне ім'я → null");

  // Прострочені чернетки
  await prisma.contentPost.deleteMany();
  await c.settings.update({ "autopilot.mode": "approve" }, "test");
  clock = now;
  await svc.plan();
  clock = new Date(now.getTime() + 72 * 3_600_000);
  const expired = await svc.expireDrafts();
  assert(expired > 0 && (await prisma.contentPost.count({ where: { status: "DRAFT", slotKey: { not: null } } })) === 0, "непідтверджені вчасно чернетки → пропущено", expired);
  await c.settings.update({ "autopilot.enabled": false }, "test");

  // ── 5. Публікація: послідовність викликів Graph API ───────
  console.log("\n— Публікація: Graph API");
  let polls = 0;
  const g = graphStub((call) => {
    if (call.method === "POST" && call.path === "1789/media") return { id: "cont-1" };
    if (call.method === "GET" && call.path === "cont-1") return { status_code: polls++ === 0 ? "IN_PROGRESS" : "FINISHED" };
    if (call.method === "POST" && call.path === "1789/media_publish") return { id: "ig-media-9" };
    if (call.method === "GET" && call.path === "ig-media-9") return { permalink: "https://instagram.com/p/abc" };
    if (call.method === "POST" && call.path === "4242/photos" && call.params.published === "false") return { id: "photo-7" };
    if (call.method === "POST" && call.path === "4242/photos") return { id: "photo-8", post_id: "4242_888" };
    if (call.method === "POST" && call.path === "4242/photo_stories") return { success: true, post_id: "story-55" };
    throw new Error(`unexpected ${call.method} ${call.path}`);
  });
  const creds = { pageToken: "page-token", pageId: "4242", igUserId: "1789" };
  const live = new ContentPublisher(new MetaGraphClient(() => "v21.0", g.fetch), () => creds, { sleep: async () => undefined });
  const img1 = "https://hub.example.com/media/c-story-abc123.jpg";
  const rs = await live.publish({ kind: "STORY", caption: "Підпис", imageUrl: img1, channels: ["INSTAGRAM", "FACEBOOK"], done: {} });
  const seq = g.calls.map((x) => `${x.method} ${x.path}`);
  assert(
    JSON.stringify(seq) ===
      JSON.stringify(["POST 1789/media", "GET cont-1", "GET cont-1", "POST 1789/media_publish", "GET ig-media-9", "POST 4242/photos", "POST 4242/photo_stories"]),
    "сторіс: IG контейнер → статус до FINISHED → media_publish; FB фото без публікації → photo_stories",
    seq,
  );
  assert(g.calls[0]!.params.media_type === "STORIES" && g.calls[0]!.params.image_url === img1 && !g.calls[0]!.params.caption, "IG сторіс: media_type=STORIES, без підпису", g.calls[0]);
  assert(g.calls[3]!.params.creation_id === "cont-1", "media_publish з creation_id контейнера");
  assert(g.calls[5]!.params.published === "false" && g.calls[6]!.params.photo_id === "photo-7", "FB сторіс: published=false, далі photo_id", [g.calls[5], g.calls[6]]);
  assert(rs.results.INSTAGRAM?.id === "ig-media-9" && rs.results.INSTAGRAM.permalink === "https://instagram.com/p/abc" && rs.results.FACEBOOK?.id === "story-55", "id і посилання збережено", rs);

  g.calls.length = 0;
  polls = 1;
  const rp = await live.publish({ kind: "POST", caption: "Підпис поста #stanley", imageUrl: img1, channels: ["INSTAGRAM", "FACEBOOK"], done: {} });
  const ig = g.calls.find((x) => x.path === "1789/media")!;
  const fb = g.calls.find((x) => x.path === "4242/photos")!;
  assert(ig.params.caption === "Підпис поста #stanley" && !ig.params.media_type, "пост IG: з підписом, без media_type", ig.params);
  assert(fb.params.url === img1 && fb.params.caption === "Підпис поста #stanley" && fb.params.published === undefined, "пост FB: /photos з url і підписом", fb.params);
  assert(rp.results.FACEBOOK?.id === "4242_888" && rp.results.FACEBOOK.permalink === "https://www.facebook.com/4242_888", "FB пост: post_id і посилання");

  // 20.12.2026: перевірка після виходу. Сторіс Facebook Graph не віддає (400 «nonexisting field (id)», код 100) —
  // не перевіряємо й не шлемо хибне «не знайдено»; сторіс і пости Instagram перевіряємо як раніше.
  const gv = graphStub((call) => {
    if (call.path === "story-55") throw Object.assign(new Error("(#100) Tried accessing nonexisting field (id) on node type (Story)"), { code: 100 });
    if (call.path === "fb-odd") throw Object.assign(new Error("(#100) Tried accessing nonexisting field (message) on node type (Photo)"), { code: 100 });
    if (call.path === "ig-story-1") return { id: "ig-story-1" };
    if (call.path === "ig-post-1") return { id: "ig-post-1", caption: "Інший текст" };
    if (call.path === "ig-gone") throw Object.assign(new Error("Unsupported get request. Object with ID 'ig-gone' does not exist"), { code: 100 });
    return {};
  });
  const ver = new ContentPublisher(new MetaGraphClient(() => "v21.0", gv.fetch), () => creds, { sleep: async () => undefined });
  assert((await ver.verify("FACEBOOK", "STORY", { id: "story-55" }, "")) === null && gv.calls.length === 0, "сторіс Facebook: не перевіряємо (без запиту до Graph)", gv.calls);
  assert((await ver.verify("FACEBOOK", "POST", { id: "fb-odd" }, "Підпис")) === null, "Graph 100 «nonexisting field» — не розбіжність");
  assert((await ver.verify("INSTAGRAM", "STORY", { id: "ig-story-1" }, "")) === null, "сторіс Instagram існує — гаразд");
  assert((await ver.verify("INSTAGRAM", "STORY", { id: "ig-missing" }, "")) === "публікацію не знайдено після виходу", "сторіс Instagram без id — «не знайдено»");
  assert((await ver.verify("INSTAGRAM", "POST", { id: "ig-gone" }, "Підпис")) === "публікацію не знайдено після виходу", "інша помилка Graph 100 (об'єкта немає) — «не знайдено»");
  assert((await ver.verify("INSTAGRAM", "POST", { id: "ig-post-1" }, "Підпис")) === "текст відрізняється від підготовленого", "пост Instagram: текст звіряємо як раніше");

  // Частковий збій: Facebook падає, Instagram вийшов → повтор лише для Facebook.
  let fbDown = true;
  const g2 = graphStub((call) => {
    if (call.path === "4242/photos") {
      if (fbDown) throw Object.assign(new Error("(#200) Requires pages_manage_posts permission"), { code: 200 });
      return { id: "p", post_id: "4242_1" };
    }
    if (call.path === "1789/media") return { id: "cont-2" };
    if (call.path === "cont-2") return { status_code: "FINISHED" };
    if (call.path === "1789/media_publish") return { id: "ig-2" };
    return {};
  });
  const flaky = new ContentPublisher(new MetaGraphClient(() => "v21.0", g2.fetch), () => creds, { sleep: async () => undefined });
  const svc2 = mkService(flaky);
  await prisma.contentPost.deleteMany();
  clock = now;
  const p2 = await svc2.create({ kind: "POST", by: "manager:test", status: "SCHEDULED", scheduledAt: now });
  const r1 = await svc2.publishOne(p2.id);
  assert(r1.status === "SCHEDULED" && r1.attempts === 1 && !!r1.nextAttemptAt, "помилка → повтор пізніше (спроба 1)", r1);
  assert((r1.externalIds as any).INSTAGRAM?.id === "ig-2" && /Facebook: .*дозвол/i.test(r1.error ?? ""), "Instagram збережено, помилка Facebook зрозуміла", r1.error);
  assert(r1.nextAttemptAt!.getTime() - now.getTime() === 5 * 60_000, "перший повтор — через 5 хв");
  fbDown = false;
  g2.calls.length = 0;
  clock = new Date(r1.nextAttemptAt!.getTime() + 1000);
  await svc2.publishDue();
  const r2 = (await prisma.contentPost.findUnique({ where: { id: p2.id } }))!;
  assert(r2.status === "PUBLISHED" && !g2.calls.some((x) => x.path.startsWith("1789/")), "повтор опублікував лише Facebook — Instagram не задубльовано", g2.calls.map((x) => x.path));

  // Три невдалі спроби → FAILED
  fbDown = true;
  const p3 = await svc2.create({ kind: "POST", by: "manager:test", status: "SCHEDULED", scheduledAt: clock, channels: ["FACEBOOK"] });
  for (let i = 0; i < 3; i++) {
    const cur = (await prisma.contentPost.findUnique({ where: { id: p3.id } }))!;
    clock = new Date((cur.nextAttemptAt ?? cur.scheduledAt!).getTime() + 1000);
    await svc2.publishDue();
  }
  const r3 = (await prisma.contentPost.findUnique({ where: { id: p3.id } }))!;
  assert(r3.status === "FAILED" && r3.attempts === 3, "після 3 невдалих спроб → помилка в CRM", r3.status);
  const okAgain = await svc2.approve(p3.id, "crm:owner");
  assert(okAgain.status === "SCHEDULED" && okAgain.attempts === 1, "з помилки можна підтвердити ще раз (з пошуком, чи пост уже вийшов)");

  // Без https PUBLIC_URL справжня публікація неможлива — зрозуміла помилка.
  const svc3 = mkService(flaky, { publicUrl: "" });
  const p4 = await svc3.create({ kind: "STORY", by: "manager:test", status: "SCHEDULED", scheduledAt: clock });
  const r4 = await svc3.publishOne(p4.id);
  assert(/PUBLIC_URL/.test(r4.error ?? ""), "без PUBLIC_URL — підказка в помилці", r4.error);

  // ── 6. Тексти: ШІ і шаблон ────────────────────────────────
  console.log("\n— Тексти");
  const product = (await prisma.product.findFirst({ where: { oldPrice: { not: null } } })) ?? (await prisma.product.findFirstOrThrow());
  const t = templateText("POST", { ...product, desc: product.desc });
  assert(t.headline.length <= 40 && t.caption.includes("Новою Поштою") && t.caption.includes("Direct"), "шаблон: заголовок ≤ 40, доставка й заклик", t);
  let req: any = null;
  let llmCalls = 0;
  const fakeLlm = async (params: any) => {
    req = params;
    llmCalls++;
    return {
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ headline: "Дуже-дуже довгий заголовок, який точно не влазить у сорок символів", subline: "Тримає холод 11 годин", caption: "Новинка! 2200 ₴. Пишіть в Direct #stanley" }) }],
    } as any;
  };
  const aiGen = new ContentGenerator(() => ({ create: fakeLlm, model: "claude-opus-5-5" }));
  const gt = await aiGen.generate({ kind: "STORY", product: { ...product, desc: product.desc }, notes: "Акція до неділі", avoid: ["Старий заголовок"] });
  // Задовгий заголовок ШІ більше не обрізаємо мовчки: ще одна спроба з поясненням, потім — шаблон.
  assert(gt.by === "template" && gt.text.headline.length <= 40 && !gt.text.headline.endsWith("…"), "ШІ: задовгий заголовок → не обрізаємо, а беремо шаблон", gt);
  assert(llmCalls === 2 && JSON.stringify(req.messages).includes("не пройшов перевірку"), "ШІ: друга спроба з поясненням, що не так", llmCalls);
  assert(req.output_config?.format?.type === "json_schema" && req.model === "claude-opus-5-5", "ШІ: structured output за JSON-схемою", req.output_config);
  assert(JSON.stringify(req.messages).includes("Акція до неділі") && JSON.stringify(req.messages).includes("Старий заголовок"), "ШІ бачить вказівки власника й попередні заголовки");
  const badGen = new ContentGenerator(() => ({ create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "не JSON" }] }) as any, model: "m" }));
  assert((await badGen.generate({ kind: "POST", product: { ...product, desc: product.desc }, notes: "", avoid: [] })).by === "template", "ШІ відповів не JSON → шаблон, без падіння");

  // ── 7. Картинки ───────────────────────────────────────────
  console.log("\n— Картинки");
  const noPhoto = await sharp(await renderCard({ kind: "POST", headline: "Без фото", subline: "", price: 999, oldPrice: null, photo: null })).metadata();
  assert(noPhoto.width === 1080 && noPhoto.height === 1350, "без фото товару картинка все одно рендериться");
  const garbage = await sharp(await renderCard({ kind: "STORY", headline: "<script>&", subline: "\"'", price: 1, oldPrice: 2, photo: Buffer.from("not an image") })).metadata();
  assert(garbage.width === 1080 && garbage.height === 1920, "спецсимволи й бите фото не ламають рендер");

  await prisma.contentPost.deleteMany();
  await prisma.staffUser.deleteMany();
  await c.settings.update({ "autopilot.enabled": false, "autopilot.storiesPerDay": 2 }, "test");
  await app.close();
}

main()
  .catch((e) => {
    failed++;
    console.error("💥", e);
  })
  .finally(async () => {
    await closePrisma().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    console.log(`\n${failed ? "❌" : "✅"} stage4: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
