/**
 * Етап 5 — інтеграції з CRM, «Схема» в реальному часі, мови, сайт, команди бота.
 *
 *  - шифрування секретів (AES-256-GCM), маски без витоку, пріоритет CRM над змінними сервера;
 *  - гаряча заміна токена Telegram: ніколи не більше одного polling, повтор після 409;
 *  - Meta OAuth: перевірка state, обмін коду, вибір сторінки, підписка subscribed_apps (заглушка Graph);
 *  - SSE /api/crm/live: короткий токен, знімок, події;
 *  - словники CRM uk/ru/en з однаковими ключами;
 *  - сайт: /api/public/catalog (формат, CORS), /api/public/track (перевірка, ліміти), site-config.js;
 *  - команди бота: клієнтські для всіх, службові — лише адмінам і в групах.
 *
 * УВАГА: очищає IntegrationSecret, StaffUser, Setting, ключі site:* у тестовій базі/Redis.
 *   npm run test:stage5
 */
import "./stage5.env.js"; // має бути першим
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { SecretBox, parseKey } from "../src/infrastructure/security/SecretBox.js";
import { RuntimeConfig, mask } from "../src/infrastructure/config/RuntimeConfig.js";
import { BotSupervisor, type SupervisedBot } from "../src/infrastructure/telegram/BotSupervisor.js";
import { MetaGraphClient } from "../src/infrastructure/meta/MetaGraphClient.js";
import { MetaConnect, META_SCOPES } from "../src/application/use-cases/integrations/MetaConnect.js";
import { IntegrationService } from "../src/application/use-cases/integrations/IntegrationService.js";
import { SiteService } from "../src/application/use-cases/site/SiteService.js";
import { LiveTokens } from "../src/presentation/http/live-routes.js";
import { syncBotCommands, CUSTOMER_COMMANDS, ADMIN_COMMANDS, botLang } from "../src/presentation/bot/shop-commands.js";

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Call = { method: string; path: string; params: Record<string, string> };
function graphStub(route: (c: Call) => unknown) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const params: Record<string, string> = {};
    u.searchParams.forEach((v, k) => (params[k] = v));
    if (init?.body instanceof URLSearchParams) init.body.forEach((v, k) => (params[k] = v));
    const call: Call = { method: init?.method ?? "GET", path: u.pathname.replace(/^\/v\d+\.\d+\//, ""), params };
    calls.push(call);
    try {
      return new Response(JSON.stringify((await route(call)) ?? {}), { status: 200, headers: { "content-type": "application/json" } });
    } catch (e) {
      return new Response(JSON.stringify({ error: { message: (e as Error).message, code: 190 } }), { status: 400 });
    }
  }) as typeof fetch;
  return { fetch: f, calls };
}

const OWNER = process.env.ADMIN_API_TOKEN!;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Підроблені, але правдоподібні значення (не справжні секрети).
const TG_A = "7000000001:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TG_B = "7000000002:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const NP_DB = "d".repeat(28) + "a1b2";

async function main() {
  const c = await buildContainer();
  const { prisma, redis } = c;
  await prisma.integrationSecret.deleteMany();
  await prisma.staffUser.deleteMany();
  await prisma.setting.deleteMany();
  const siteKeys = await redis.keys("site:*");
  if (siteKeys.length) await redis.del(...siteKeys);
  await c.runtime.load();
  await c.bootstrapCatalog();

  // ── 1. Шифрування ─────────────────────────────────────────
  console.log("\n— Шифрування секретів");
  const box = new SecretBox(parseKey(process.env.SECRETS_KEY!), "env");
  const ct = box.encrypt("секрет-123");
  assert(ct.startsWith("v1.") && !ct.includes("секрет"), "шифротекст не містить відкритого тексту", ct);
  assert(box.decrypt(ct) === "секрет-123", "розшифровка повертає оригінал");
  assert(box.encrypt("x") !== box.encrypt("x"), "кожне шифрування з новим IV");
  const parts = ct.split(".");
  const tampered = [parts[0], parts[1], parts[2], parts[3]!.slice(0, -2) + (parts[3]!.endsWith("A") ? "BB" : "AA")].join(".");
  let threw = false;
  try {
    box.decrypt(tampered);
  } catch {
    threw = true;
  }
  assert(threw, "підмінений шифротекст не розшифровується (GCM tag)");
  const other = new SecretBox(parseKey("інший ключ"), "env");
  threw = false;
  try {
    other.decrypt(ct);
  } catch {
    threw = true;
  }
  assert(threw && other.keyId !== box.keyId, "чужий ключ не відкриває секрет");
  assert(parseKey("ab".repeat(32)).length === 32 && parseKey(Buffer.alloc(32, 7).toString("base64")).length === 32, "ключ: hex і base64 з 32 байтів");

  // ── 2. Маски, пріоритет CRM над env ───────────────────────
  console.log("\n— Маски й пріоритет");
  assert(mask("1234567890abcdefa1b2") === "••••a1b2" && mask("short") === "••••", "маска: лише 4 останні символи, короткі — повністю приховані");
  assert(c.config.NP_API_KEY === "e".repeat(32) && c.runtime.source("NP_API_KEY") === "env", "без запису в CRM — значення зі змінних сервера");
  await c.runtime.set({ NP_API_KEY: NP_DB }, "test", "integration.connect");
  assert(c.config.NP_API_KEY === NP_DB && c.runtime.source("NP_API_KEY") === "crm", "значення з CRM перекриває змінну сервера (config читає живе значення)");
  const row = await prisma.integrationSecret.findUnique({ where: { key: "NP_API_KEY" } });
  assert(!!row && !row.value.includes(NP_DB) && row.keyId === c.secretBox.keyId, "у базі зберігається лише шифротекст");
  await c.runtime.disconnect(["NP_API_KEY"], "test");
  assert(c.config.NP_API_KEY === "", "«Відключити» = порожнє значення, перекриває змінну сервера");
  await c.runtime.reset(["NP_API_KEY"], "test");
  assert(c.config.NP_API_KEY === "e".repeat(32), "«Повернути змінні сервера» — знову env");
  const audits = await prisma.auditLog.findMany({ where: { entityType: "Integration" }, orderBy: { id: "desc" }, take: 5 });
  assert(audits.some((a) => a.action === "integration.connect") && audits.some((a) => a.action === "integration.disconnect"), "підключення й відключення пишуться в журнал");
  assert(!JSON.stringify(audits.map((a) => [a.before, a.after])).includes(NP_DB), "у журналі немає значень секретів");
  let invalid = false;
  try {
    await c.runtime.set({ NP_API_KEY: "не-ключ" }, "test");
  } catch {
    invalid = true;
  }
  assert(invalid, "невірний формат ключа відхиляється");

  // Нечитаний секрет (змінився SECRETS_KEY): сервер працює, CRM попереджає.
  await prisma.integrationSecret.create({ data: { key: "AI_MODEL", value: other.encrypt("claude-x"), keyId: other.keyId, updatedBy: "test" } });
  await c.runtime.load();
  assert(c.runtime.unreadable().includes("AI_MODEL") && c.runtime.source("AI_MODEL") !== "crm", "секрет, зашифрований іншим ключем, позначено «нечитаним» і пропущено");
  const cards0 = await c.integrations.cards();
  assert(cards0.secrets.unreadable.includes("AI_MODEL"), "картки показують нечитані секрети", cards0.secrets);
  await c.runtime.reset(["AI_MODEL"], "test");
  await c.runtime.load();
  assert(c.runtime.unreadable().length === 0, "скидання прибирає нечитаний запис");

  // ── 3. Гаряча заміна токена Telegram ──────────────────────
  console.log("\n— Telegram: гаряча заміна без подвійного polling");
  const started: string[] = [];
  let polling = 0;
  let maxPolling = 0;
  let conflictOnce = true;
  class FakeBot implements SupervisedBot {
    me: { id: number; username: string } | null = null;
    onPollingError?: (e: unknown) => void;
    private on = false;
    constructor(readonly token: string) {}
    async start() {
      await sleep(5);
      if (this.token === TG_B && conflictOnce) {
        conflictOnce = false;
        throw new Error("Call to 'getUpdates' failed! (409: Conflict: terminated by other getUpdates request)");
      }
      this.on = true;
      polling++;
      maxPolling = Math.max(maxPolling, polling);
      this.me = { id: Number(this.token.split(":")[0]), username: `bot_${this.token.slice(0, 10)}` };
      started.push(this.token);
    }
    async stop() {
      await sleep(5);
      if (this.on) polling--;
      this.on = false;
    }
  }
  const sup = new BotSupervisor((t) => new FakeBot(t), () => c.config.TG_BOT_TOKEN, undefined, { retryBaseMs: 20, retryMaxMs: 50 });
  const onChange = (keys: string[]) => {
    if (keys.includes("TG_BOT_TOKEN")) void sup.sync();
  };
  c.runtime.on("change", onChange);
  const tgFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    const ok = u.includes(TG_A) || u.includes(TG_B);
    return new Response(JSON.stringify(ok ? { ok: true, result: { id: 7, username: "stan_test_bot" } } : { ok: false, error_code: 401, description: "Unauthorized" }), {
      status: ok ? 200 : 401,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const svc = new IntegrationService({
    prisma,
    runtime: c.runtime,
    meta: c.metaConnect,
    site: c.site,
    botState: () => sup.state(),
    botDisabled: () => false,
    syncBot: () => sup.sync(),
    chats: c.telegramChats,
    envOrderChats: [],
    adminIds: c.config.ADMIN_TG_IDS,
    publicUrl: () => c.config.PUBLIC_URL,
    npUrl: () => c.config.NP_API_URL,
    fetchImpl: tgFetch,
  });
  await sup.sync();
  assert(!sup.state().running && polling === 0, "без токена бот не запущений");
  const r1 = await svc.connectTelegram(TG_A, "owner");
  assert(r1.username === "stan_test_bot" && sup.state().running && started.at(-1) === TG_A, "вставили токен → getMe → збережено → бот запустився");
  // Швидка подвійна зміна (два вкладки CRM) — супервізор серіалізує.
  await Promise.all([svc.connectTelegram(TG_B, "owner"), sup.sync(), sup.sync()]);
  assert(maxPolling === 1 && sup.maxActive === 1, "ніколи не більше одного polling одночасно", { maxPolling, maxActive: sup.maxActive });
  assert(!conflictOnce && sup.state().running && started.at(-1) === TG_B && polling === 1, "409 Conflict (стара копія ще працює) — без падіння, бот із новим токеном запущено", { started, polling });
  // Окремо: 409 при старті → пауза з наростанням → повтор сам по собі.
  let fails = 2;
  const sup2 = new BotSupervisor(
    () => ({
      me: { id: 1, username: "x" },
      start: async () => {
        if (fails-- > 0) throw new Error("409: Conflict: terminated by other getUpdates request");
      },
      stop: async () => undefined,
    }),
    () => TG_A,
    undefined,
    { retryBaseMs: 20, retryMaxMs: 40 },
  );
  await sup2.sync();
  assert(/409/.test(sup2.state().error ?? "") && !sup2.state().running, "409 під час деплою — без падіння, повтор заплановано", sup2.state());
  await sleep(150);
  assert(sup2.state().running && fails < 0, "після пауз бот запустився сам", sup2.state());
  await sup2.stop();
  let attempts = 0;
  const sup3 = new BotSupervisor(
    () => ({
      start: async () => {
        attempts++;
        throw new Error("401: Unauthorized");
      },
      stop: async () => undefined,
    }),
    () => TG_A,
    undefined,
    { retryBaseMs: 10, retryMaxMs: 10 },
  );
  await sup3.sync();
  await sleep(60);
  assert(attempts === 1 && /401/.test(sup3.state().error ?? ""), "невірний токен (401) — без нескінченних повторів", { attempts });
  await sup3.stop();
  let rejected = false;
  try {
    await svc.connectTelegram("7000000003:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", "owner");
  } catch {
    rejected = true;
  }
  assert(rejected && c.config.TG_BOT_TOKEN === TG_B, "токен, який Telegram не прийняв, не зберігається");
  await svc.disconnect("telegram", "owner");
  await sleep(30);
  assert(!sup.state().running && polling === 0 && c.config.TG_BOT_TOKEN === "", "«Відключити» зупиняє бота");
  await sup.stop();
  c.runtime.off("change", onChange);
  await c.runtime.reset(["TG_BOT_TOKEN"], "test");

  // ── 4. HTTP: картки, маски, права ─────────────────────────
  console.log("\n— HTTP: інтеграції");
  const graph = graphStub((call) => {
    if (call.path === "oauth/access_token") {
      if (call.params.grant_type === "fb_exchange_token") return { access_token: "LONG-user-token-zzzz9999", expires_in: 5_000_000 };
      if (call.params.code === "good-code") return { access_token: "SHORT-user-token" };
      throw new Error("bad code");
    }
    if (call.path === "me/accounts")
      return {
        data: [
          {
            id: "1234567890",
            name: "Stanley UA",
            access_token: "PAGE-token-secret-pppp7777",
            tasks: ["MESSAGING"],
            instagram_business_account: { id: "17841400000000000", username: "stanley.ua" },
          },
        ],
      };
    if (call.path === "me/adaccounts") return { data: [{ account_id: "555000111", name: "Stanley ads", currency: "UAH", account_status: 1 }] };
    if (call.path === "me") return { id: "42", name: "Owner" };
    if (call.path === "1234567890/subscribed_apps") return { success: true };
    return {};
  });
  const meta = new MetaConnect({
    graph: new MetaGraphClient(() => "v21.0", graph.fetch),
    redis,
    runtime: c.runtime,
    publicUrl: () => c.config.PUBLIC_URL,
    graphVersion: () => "v21.0",
  });
  const tokens = new LiveTokens();
  const integrationDeps = { prisma, runtime: c.runtime, integrations: c.integrations, meta, site: c.site, bus: c.bus, graph: c.graph };
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
    stage5: { integration: integrationDeps, live: { bus: c.bus, status: c.liveStatus, heartbeatMs: 50 }, tokens },
  });
  type Res = { status: number; json: any; headers: Record<string, unknown>; body: string };
  const call = async (method: string, url: string, token?: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
    const r = await app.inject({
      method: method as "GET",
      url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined && typeof body !== "string" ? { "content-type": "application/json" } : {}), ...headers },
      payload: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    let json: unknown = null;
    try {
      json = r.json();
    } catch {
      json = r.body;
    }
    return { status: r.statusCode, json, headers: r.headers, body: r.body };
  };

  await call("POST", "/api/crm/staff", OWNER, { login: "manager5", name: "Олена", role: "MANAGER", password: "manager5-pass-123" });
  const M = (await call("POST", "/api/crm/login", null, { login: "manager5", password: "manager5-pass-123" })).json.token as string;
  assert((await call("GET", "/api/crm/integrations", M)).status === 403, "менеджер не бачить і не змінює інтеграції");
  assert((await call("POST", "/api/crm/integrations/np", M, { apiKey: NP_DB })).status === 403, "менеджер не може підключити НП");

  await c.runtime.set({ NP_API_KEY: NP_DB, ANTHROPIC_API_KEY: "sk-ant-test-0000000000000000000000000000-secretTAIL", META_APP_SECRET: "f".repeat(28) + "c3d4" }, "test");
  const cards = await call("GET", "/api/crm/integrations", OWNER);
  assert(cards.status === 200 && Array.isArray(cards.json.cards) && cards.json.cards.length === 9 && cards.json.cards.some((x: { id: string }) => x.id === "threads"), "9 карток інтеграцій (етап 7: + Threads)", cards.json.cards?.map((x: { id: string }) => x.id));
  assert(!cards.body.includes(NP_DB) && !cards.body.includes("secretTAIL") && !cards.body.includes("f".repeat(28)), "у браузер не потрапляє жоден секрет");
  assert(cards.body.includes("••••a1b2") && cards.body.includes("••••c3d4"), "видно лише хвости ••••a1b2");
  assert(cards.json.secrets.keySource === "env" && cards.json.secrets.keyId === c.secretBox.keyId, "ключ шифрування зі змінної SECRETS_KEY");
  assert((await call("POST", "/api/crm/integrations/secrets-key/reveal", OWNER)).status === 400, "ключ із SECRETS_KEY не показується");
  const dis = await call("DELETE", "/api/crm/integrations/ai", OWNER);
  assert(dis.status === 200 && c.config.ANTHROPIC_API_KEY === "", "«Відключити» ШІ через CRM");
  await call("POST", "/api/crm/integrations/ai/reset", OWNER);
  await c.runtime.reset(["NP_API_KEY", "META_APP_SECRET"], "test");

  // ── 5. Meta OAuth ─────────────────────────────────────────
  console.log("\n— Meta: вхід через Facebook");
  const noApp = await call("POST", "/api/crm/integrations/meta/start", OWNER);
  assert(noApp.status >= 400 && /App/i.test(noApp.json.error), "без App ID/Secret — зрозуміла помилка", noApp.json);
  await call("POST", "/api/crm/integrations/meta/app", OWNER, { appId: "987654321012345", appSecret: "0".repeat(28) + "abcd" });
  const st = await call("POST", "/api/crm/integrations/meta/start", OWNER);
  const url = new URL(st.json.url);
  const state = url.searchParams.get("state")!;
  assert(url.hostname === "www.facebook.com" && url.searchParams.get("client_id") === "987654321012345", "посилання на діалог Facebook");
  assert(url.searchParams.get("redirect_uri") === "https://hub.example.com/api/integrations/meta/callback", "redirect_uri = PUBLIC_URL/api/integrations/meta/callback");
  assert(META_SCOPES.every((s) => url.searchParams.get("scope")!.split(",").includes(s)) && META_SCOPES.includes("pages_messaging") && META_SCOPES.includes("ads_management"), "усі потрібні дозволи в scope");
  const forged = await call("GET", "/api/integrations/meta/callback?code=good-code&state=" + "x".repeat(32));
  assert(forged.status === 302 && String(forged.headers.location).startsWith("/crm#settings/meta-error/"), "чужий state відхиляється (CSRF)", forged.headers.location);
  assert(!graph.calls.some((x) => x.path === "oauth/access_token"), "з чужим state Facebook навіть не питаємо");
  const cb = await call("GET", `/api/integrations/meta/callback?code=good-code&state=${state}`);
  assert(cb.status === 302 && cb.headers.location === "/crm#settings/meta-pick", "правильний state → перехід до вибору сторінки", cb.headers.location);
  assert(c.runtime.get("META_USER_TOKEN") === "LONG-user-token-zzzz9999", "короткий токен обміняно на довгостроковий і збережено");
  const replay = await call("GET", `/api/integrations/meta/callback?code=good-code&state=${state}`);
  assert(String(replay.headers.location).includes("meta-error"), "state одноразовий");
  const assets = await call("GET", "/api/crm/integrations/meta/assets", OWNER);
  assert(assets.json.pages?.[0]?.instagram?.username === "stanley.ua" && assets.json.adAccounts?.[0]?.id === "555000111", "сторінки, Instagram і рекламні акаунти для вибору", assets.json);
  assert(!assets.body.includes("PAGE-token") && !assets.body.includes("LONG-user"), "вибір сторінок без токенів у браузері");
  const pick = await call("POST", "/api/crm/integrations/meta/select", OWNER, { pageId: "1234567890", instagram: true, adAccountId: "act_555000111" });
  assert(pick.status === 200 && pick.json.subscribed === true, "сторінку обрано, вебхук підписано", pick.json);
  const sub = graph.calls.find((x) => x.path === "1234567890/subscribed_apps");
  assert(!!sub && sub.method === "POST" && /messages/.test(sub.params.subscribed_fields ?? ""), "POST /{page_id}/subscribed_apps з полями messages", sub);
  assert(c.config.META_PAGE_ACCESS_TOKEN === "PAGE-token-secret-pppp7777" && c.config.META_PAGE_ID === "1234567890", "токен сторінки збережено й одразу діє");
  assert(c.config.META_IG_USER_ID === "17841400000000000" && c.config.META_AD_ACCOUNT_ID === "555000111", "Instagram і рекламний акаунт збережено");
  const vt = await call("POST", "/api/crm/integrations/meta/verify-token", OWNER);
  assert(!!vt.json.verifyToken && vt.json.webhookUrl === "https://hub.example.com/webhooks/meta", "Verify token створено, адреса вебхука показана", vt.json);
  await c.runtime.reset(
    ["META_APP_ID", "META_APP_SECRET", "META_USER_TOKEN", "META_PAGE_ACCESS_TOKEN", "META_PAGE_ID", "META_IG_USER_ID", "META_AD_ACCOUNT_ID", "META_ADS_TOKEN", "META_VERIFY_TOKEN"],
    "test",
  );

  // ── 6. SSE «Схема» ────────────────────────────────────────
  console.log("\n— «Схема»: SSE");
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  assert((await fetch(`${base}/api/crm/live`)).status === 401, "без токена — 401");
  assert((await fetch(`${base}/api/crm/live?token=abc.def`)).status === 401, "підроблений токен — 401");
  const expired = new LiveTokens(undefined, () => Date.now() - 10 * 60_000).issue({ login: "x", name: "x", role: "OWNER" }).token;
  assert((await fetch(`${base}/api/crm/live?token=${expired}`)).status === 401, "прострочений токен — 401");
  const tk = await call("POST", "/api/crm/live/token", OWNER);
  assert(tk.status === 200 && typeof tk.json.token === "string" && tk.json.expiresAt - Date.now() <= 120_000, "короткий токен (≤ 2 хв) для потоку");
  assert((await call("POST", "/api/crm/live/token", null)).status === 401, "токен потоку лише для входу в CRM");
  const ac = new AbortController();
  const res = await fetch(`${base}/api/crm/live?token=${encodeURIComponent(tk.json.token)}`, { signal: ac.signal });
  assert(res.status === 200 && String(res.headers.get("content-type")).includes("text/event-stream"), "потік відкрито (text/event-stream)");
  const reader = res.body!.getReader();
  let buf = "";
  const until = async (re: RegExp, ms = 3000) => {
    const end = Date.now() + ms;
    while (!re.test(buf) && Date.now() < end) {
      const r = await Promise.race([reader.read(), sleep(end - Date.now()).then(() => null)]);
      if (!r || r.done) break;
      buf += new TextDecoder().decode(r.value);
    }
    return re.test(buf);
  };
  assert(await until(/retry: 3000/), "клієнту сказано перепідключатися через 3 с");
  assert(await until(/event: snapshot\ndata: .*"nodes_order"/), "перший пакет — знімок усіх вузлів");
  c.bus.emitEvent({ node: "np", kind: "ttn", text: "ТТН 2045 створено", path: ["crm", "api", "np"] });
  assert(await until(/event: event\ndata: .*ТТН 2045 створено/), "подія доходить у потік одразу");
  assert(await until(/: ping/), "серцебиття (ping) тримає з'єднання");
  ac.abort();
  const nodeEv = await call("GET", "/api/crm/live/node/np", OWNER);
  assert(nodeEv.json.events?.[0]?.text === "ТТН 2045 створено" && nodeEv.json.events.length <= 20, "панель вузла: останні події (до 20)");
  for (let i = 0; i < 30; i++) c.bus.emitEvent({ node: "redis", kind: "x", text: `e${i}` });
  assert(c.bus.recent("redis").length === 20, "зберігаються лише останні 20 подій вузла");

  // ── 7. Сайт: каталог, аналітика, site-config.js ───────────
  console.log("\n— Сайт");
  const cat = await call("GET", "/api/public/catalog", null, undefined, { origin: "https://shop.example.com" });
  const item = cat.json.items?.[0];
  assert(cat.status === 200 && cat.json.ok && cat.json.items.length > 0, "публічний каталог", cat.json.items?.length);
  assert(
    !!item && item.id === item.slug && typeof item.price === "number" && "oldPrice" in item && typeof item.inStock === "boolean" && typeof item.visible === "boolean",
    "формат: id = slug, price, oldPrice, inStock, visible",
    item,
  );
  const dataJson = JSON.parse(readFileSync(resolve(ROOT, "../docs/catalog-data.json"), "utf8")) as { products: { id: string }[] };
  const ids = new Set(cat.json.items.map((x: { id: string }) => x.id));
  assert(dataJson.products.some((p) => ids.has(p.id)), "id збігаються з catalog-data.json сайту");
  assert(Object.keys(item).sort().join() === "id,inStock,oldPrice,price,slug,visible", "у каталозі немає зайвого (собівартості, залишків тощо)", Object.keys(item));
  assert(cat.headers["access-control-allow-origin"] === "https://shop.example.com", "CORS: дозволено сайту", cat.headers);
  assert(String(cat.headers["cache-control"]).includes("max-age=60"), "кешується на 60 с");
  const evil = await call("GET", "/api/public/catalog", null, undefined, { origin: "https://evil.example.org" });
  assert(!evil.headers["access-control-allow-origin"], "CORS: чужий сайт не отримує дозвіл");
  await call("POST", "/api/crm/integrations/site", OWNER, { origins: "https://shop.example.com,https://new.example.com" });
  const newO = await call("GET", "/api/public/catalog", null, undefined, { origin: "https://new.example.com" });
  assert(newO.headers["access-control-allow-origin"] === "https://new.example.com", "нове джерело CORS діє одразу, без перезапуску");
  await c.runtime.reset(["SITE_ORIGINS"], "test");

  // Товарний файл Google: тексти — з docs/p/products.json, ціна — з бази; сайт недоступний — 503, а не порожній файл.
  const realFetch = globalThis.fetch;
  let siteUp = false;
  globalThis.fetch = (async (u: string | URL | Request, o?: RequestInit) =>
    String(u).endsWith("/p/products.json")
      ? new Response(siteUp ? readFileSync(resolve(ROOT, "../docs/p/products.json"), "utf8") : "", { status: siteUp ? 200 : 502 })
      : realFetch(u, o)) as typeof fetch;
  const feedDown = await call("GET", "/api/public/google-feed.xml", null);
  siteUp = true;
  const feed = await app.inject({ method: "GET", url: "/api/public/google-feed.xml" });
  globalThis.fetch = realFetch;
  const black = cat.json.items.find((x: { id: string }) => x.id === "q40-black");
  assert(feedDown.status === 503, "файл Google: сайт недоступний → 503", feedDown.status);
  assert(
    feed.statusCode === 200 && String(feed.headers["content-type"]).startsWith("application/xml") && feed.body.includes("<g:id>q40-black</g:id>") && feed.body.includes(`<g:price>${black?.price}.00 UAH</g:price>`),
    "файл Google: XML з цінами CRM",
    feed.body.slice(0, 300),
  );

  const sid = "sessA_" + "x".repeat(10);
  const bad1 = await call("POST", "/api/public/track", null, JSON.stringify({ e: "hack", sid }), { "content-type": "text/plain" });
  const bad2 = await call("POST", "/api/public/track", null, JSON.stringify({ e: "page_view", sid, email: "a@b.c" }), { "content-type": "text/plain" });
  const bad3 = await call("POST", "/api/public/track", null, JSON.stringify({ e: "page_view", sid: "short" }), { "content-type": "text/plain" });
  const bad4 = await call("POST", "/api/public/track", null, JSON.stringify({ e: "page_view", sid, p: "/x?phone=380" }), { "content-type": "text/plain" });
  assert([bad1, bad2, bad3, bad4].every((r) => r.status === 400), "невідомі події, зайві поля (ПД), короткий id, query в шляху — 400", [bad1, bad2, bad3, bad4].map((r) => r.status));
  const ok1 = await call("POST", "/api/public/track", null, JSON.stringify({ e: "page_view", sid, p: "/catalog.html" }), { "content-type": "text/plain" });
  assert(ok1.status === 204, "page_view через sendBeacon (text/plain) → 204");
  for (const e of ["product_view", "add_to_cart", "checkout_start", "order_sent"]) await call("POST", "/api/public/track", null, { e, sid, sku: "q40-ash" });
  await call("POST", "/api/public/track", null, { e: "page_view", sid: "sessB_" + "y".repeat(10) });
  let f = await c.site.funnel();
  assert(f.views === 2 && f.visitors === 2 && f.products === 1 && f.carts === 1 && f.checkouts === 1 && f.orders === 1, "воронка: перегляди → кошик → оформлення → замовлення", f);
  assert((await c.site.online()) === 2, "відвідувачі онлайн");
  const flood = "sessC_" + "z".repeat(10);
  for (let i = 0; i < 70; i++) await call("POST", "/api/public/track", null, { e: "page_view", sid: flood });
  f = await c.site.funnel();
  assert(f.views === 2 + 60, "одна сесія — не більше 60 подій за хвилину", f.views);
  let limited = 0;
  for (let i = 0; i < 60; i++) {
    const r = await call("POST", "/api/public/track", null, { e: "page_view", sid: `sessD_${String(i).padStart(10, "0")}` });
    if (r.status === 429) limited++;
  }
  assert(limited > 0, "з однієї IP — ліміт запитів (429)", limited);

  const configBody = (v: string) => `/* cfg */\nwindow.STANLEY_API_BASE = "${v}";\n`;
  const siteFetch = (body: string, status = 200) =>
    (async (input: string | URL | Request) => {
      assert(String(input).startsWith("https://shop.example.com/site-config.js"), "перевірка читає <сайт>/site-config.js", String(input));
      return new Response(body, { status });
    }) as typeof fetch;
  const mk = (fi: typeof fetch) => new SiteService({ prisma, redis, siteUrl: () => "https://shop.example.com/", publicUrl: () => "https://hub.example.com", fetchImpl: fi });
  const good = await mk(siteFetch(configBody("https://hub.example.com/"))).checkConfig();
  assert(good.ok && good.found === "https://hub.example.com", "site-config.js вказує на цей сервер → ок", good);
  const wrong = await mk(siteFetch(configBody(""))).checkConfig();
  assert(!wrong.ok && /STANLEY_API_BASE|порожн/i.test(wrong.message), "порожній STANLEY_API_BASE → зрозуміле попередження", wrong.message);
  const other2 = await mk(siteFetch(configBody("https://old.example.com"))).checkConfig();
  assert(!other2.ok && other2.found === "https://old.example.com", "сайт дивиться на інший сервер → попередження", other2);
  const down = await mk(siteFetch("nope", 404)).checkConfig();
  assert(!down.ok && /404/.test(down.message), "немає site-config.js → 404 у повідомленні");
  const orders0 = await prisma.order.count();
  const chk = await call("POST", "/api/crm/integrations/site/check", OWNER);
  assert(chk.status === 200 && chk.json.order?.ok === true && (await prisma.order.count()) === orders0, "пробне замовлення: лише перевірка, нічого не збережено", chk.json.order);

  // ── 8. Мови CRM ───────────────────────────────────────────
  console.log("\n— Мови CRM");
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(readFileSync(resolve(ROOT, "public/crm/i18n.js"), "utf8"), { window: ctx, globalThis: ctx });
  const I = ctx.CRM_I18N as { dict: Record<string, Record<string, string>>; langs: string[] };
  const keys = (l: string) => Object.keys(I.dict[l] ?? {}).sort();
  assert(I.langs.join() === "uk,ru,en", "три мови: uk (типова), ru, en");
  assert(keys("uk").length > 150, `словник непорожній (${keys("uk").length} ключів)`);
  const diff = (a: string, b: string) => keys(a).filter((k) => !(k in I.dict[b]!));
  assert(diff("uk", "ru").length === 0 && diff("ru", "uk").length === 0, "uk і ru мають однакові ключі", [diff("uk", "ru"), diff("ru", "uk")]);
  assert(diff("uk", "en").length === 0 && diff("en", "uk").length === 0, "uk і en мають однакові ключі", [diff("uk", "en"), diff("en", "uk")]);
  const empty = ["uk", "ru", "en"].flatMap((l) => Object.entries(I.dict[l]!).filter(([, v]) => typeof v !== "string" || !v.trim()).map(([k]) => `${l}.${k}`));
  assert(empty.length === 0, "немає порожніх перекладів", empty.slice(0, 10));
  const appJs = readFileSync(resolve(ROOT, "public/crm/app.js"), "utf8") + readFileSync(resolve(ROOT, "public/crm/schema.js"), "utf8");
  const used = [...appJs.matchAll(/\bt\(\s*"([\w.]+)"\s*[,)]/g)].map((m) => m[1]!);
  // Динамічні ключі: назви карток і вузлів «Схеми».
  const dyn = ["telegram", "facebook", "instagram", "ads", "np", "ai", "site", "groups"].map((id) => `ig.${id}.title`)
    .concat(["low", "medium", "high", "xhigh", "max"].map((e) => `ig.ai.effort.${e}`))
    .concat(["site", "instagram", "facebook", "tgbot", "tggroups", "ai", "api", "postgres", "redis", "np", "ads", "autopilot", "crm"].map((n) => `node.${n}`));
  used.push(...dyn);
  const missing = [...new Set(used)].filter((k) => !(k in I.dict.uk!));
  assert(missing.length === 0, "усі ключі t(\"…\") з app.js і schema.js є в словнику", missing.slice(0, 20));
  const prefs = await call("PATCH", "/api/crm/me/prefs", M, { lang: "en", theme: "stanley" });
  const me = await call("GET", "/api/crm/me", M);
  assert(prefs.status === 200 && me.json.user?.prefs?.lang === "en" && me.json.user?.prefs?.theme === "stanley", "мова й тема зберігаються для співробітника", me.json.user?.prefs);
  await call("PATCH", "/api/crm/me/prefs", OWNER, { lang: "ru", theme: "dark" });
  const meO = await call("GET", "/api/crm/me", OWNER);
  assert(meO.json.user?.prefs?.lang === "ru" && meO.json.user?.prefs?.theme === "dark", "і для власника");
  assert((await call("PATCH", "/api/crm/me/prefs", M, { lang: "de" })).status === 400, "невідома мова — 400");
  // Сезонний ефект (seasons.js): зберігається поруч, не скидає мову й тему.
  await call("PATCH", "/api/crm/me/prefs", M, { season: "autumn", seasonLevel: "normal" });
  const meS = await call("GET", "/api/crm/me", M);
  const ps = meS.json.user?.prefs;
  assert(ps?.season === "autumn" && ps?.seasonLevel === "normal" && ps?.lang === "en" && ps?.theme === "stanley", "сезонний ефект зберігається, мова й тема лишаються", ps);
  assert((await call("PATCH", "/api/crm/me/prefs", M, { season: "monsoon" })).status === 400, "невідома пора року — 400");
  await call("PATCH", "/api/crm/me/prefs", M, { season: null });
  assert((await call("GET", "/api/crm/me", M)).json.user?.prefs?.season === null, "«Авто» (null) зберігається");

  // ── 9. Команди бота ───────────────────────────────────────
  console.log("\n— Команди @бота");
  const cmdCalls: { cmds: { command: string }[]; opts: { scope: { type: string; chat_id?: number }; language_code?: string } }[] = [];
  const n = await syncBotCommands({ setMyCommands: async (cmds: unknown, opts: unknown) => void cmdCalls.push({ cmds, opts } as never) } as never, [111111111, 222222222]);
  const names = (x: { cmds: { command: string }[] }) => x.cmds.map((c) => c.command).sort().join();
  const defaults = cmdCalls.filter((x) => x.opts.scope.type === "default");
  assert(n === cmdCalls.length && defaults.length === 4, "типовий набір + uk/ru/en");
  assert(defaults.every((x) => names(x) === "catalog,help,order,start"), "клієнтам — лише /start /catalog /order /help", defaults.map(names));
  assert(defaults.every((x) => !x.cmds.some((c) => ["test", "whoami", "stats", "register"].includes(c.command))), "службові команди не видно клієнтам");
  assert(new Set(defaults.map((x) => x.opts.language_code ?? "-")).size === 4, "окремий опис для кожної мови");
  const ru = defaults.find((x) => x.opts.language_code === "ru")!;
  const en = defaults.find((x) => x.opts.language_code === "en")!;
  assert(JSON.stringify(ru.cmds) === JSON.stringify(CUSTOMER_COMMANDS.ru) && JSON.stringify(en.cmds) === JSON.stringify(CUSTOMER_COMMANDS.en), "описи команд російською й англійською");
  const groups = cmdCalls.find((x) => x.opts.scope.type === "all_group_chats");
  assert(!!groups && names(groups) === ADMIN_COMMANDS.map((c) => c.command).sort().join(), "у групах — службові команди");
  const admins = cmdCalls.filter((x) => x.opts.scope.type === "chat");
  assert(admins.length === 2 && admins.every((x) => names(x).includes("stats") && !names(x).includes("catalog") && !names(x).includes("start")) && admins.map((x) => x.opts.scope.chat_id).join() === "111111111,222222222", "кожному адміну (ADMIN_TG_IDS) — службові, без команд покупця (18.12.2026)");
  assert(botLang("ru") === "ru" && botLang("en-US") === "en" && botLang("de") === "uk" && botLang(undefined) === "uk", "мова за language_code, типова — українська");

  await app.close();
  await prisma.integrationSecret.deleteMany();
  console.log(`\n${failed ? "❌" : "✅"} stage5: ${passed} passed, ${failed} failed`);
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
