/**
 * Етап 6 — GPT (OpenAI) замість / поряд із Claude.
 *
 *  - OpenAIClient: інструменти як function-схеми з тих самих TOOL_SPECS, tool_choice: "auto",
 *    цикл tool_calls → role: "tool" (tool_call_id) → фінальна відповідь; зупинка на AI_MAX_ITERATIONS;
 *    повтор після 429 / 5xx, тайм-аут, без повтору на 400 / insufficient_quota; ключ не потрапляє в помилки;
 *  - автопілот контенту — той самий провайдер (response_format json_schema);
 *  - перемикання провайдера (AI_PROVIDER, CRM), гаряче, статус «ai=openai gpt-5.5»;
 *  - CRM: картка ШІ, список моделей gpt-*, «Перевірити», ключ ніколи не йде в браузер.
 *
 * Реальний OpenAI API НЕ викликається: усі запити йдуть у заглушку fetch.
 * УВАГА: очищає IntegrationSecret, StaffUser, Setting у тестовій базі.
 *   npm run test:stage6
 */
import "./stage6.env.js"; // має бути першим
import { randomUUID } from "node:crypto";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { OpenAIClient, OpenAIError, toOpenAITool } from "../src/infrastructure/ai/OpenAIClient.js";
import { aiState } from "../src/infrastructure/ai/provider.js";
import { Catalog, type CatalogItem } from "../src/infrastructure/catalog/Catalog.js";
import { MockChannelSender } from "../src/infrastructure/channels/senders.js";
import { OrderService } from "../src/application/use-cases/orders/OrderService.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { SalesAgent, TOOLS, TOOL_SPECS } from "../src/application/use-cases/conversations/SalesAgent.js";
import { HandleIncomingMessageUseCase } from "../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { ContentGenerator } from "../src/application/use-cases/marketing/ContentGenerator.js";
import { IntegrationService } from "../src/application/use-cases/integrations/IntegrationService.js";
import type { OrderNotifier } from "../src/application/ports/notifier.js";
import type { NovaPoshtaClient } from "../src/application/ports/nova-poshta.js";
import { ok as okResult } from "../src/shared/result.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 800));
  }
}

const OWNER = process.env.ADMIN_API_TOKEN!;
// Підроблені значення правильного формату (не справжні ключі).
const OAI_KEY = "sk-test-" + "Z".repeat(40) + "tail9f8e";
const OAI_BAD = "sk-test-" + "Y".repeat(40) + "badk1234";

type Req = { url: string; method: string; headers: Record<string, string>; body: any };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const completion = (message: Record<string, unknown>, finish = "stop") => ({
  id: `chatcmpl-${randomUUID()}`,
  object: "chat.completion",
  choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: null, ...message } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
});
const toolCall = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

/** Заглушка fetch: відповіді за чергою, усі запити записуються. */
function scripted(steps: Array<(r: Req) => Response | Promise<Response>>) {
  const reqs: Req[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const r: Req = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    reqs.push(r);
    const step = steps[Math.min(reqs.length - 1, steps.length - 1)];
    if (!step) throw new Error("unexpected fetch");
    return step(r);
  }) as unknown as typeof fetch;
  return { f, reqs };
}

const CATALOG: CatalogItem[] = [
  { sku: "Q40-ROSE", name: "Stanley Quencher H2.0 1.18 л", model: "Quencher", volume: "1.18 л", color: "Rose Quartz", category: "cups", price: 2200, inStock: true, status: "", desc: "Термокухоль з ручкою" },
  { sku: "PT30-BLACK", name: "Stanley ProTour 30oz", model: "ProTour", volume: "887 мл", color: "Black", category: "cups", price: 2999, inStock: false, status: "", desc: "" },
];
const alerts: string[] = [];
const notifier: OrderNotifier = { async orderCreated() {}, async orderUpdate() {}, async conversationAlert(_c, text) { alerts.push(text); } };
const np = {
  async searchCities() { return okResult([{ ref: "CITY-KYIV", description: "Київ", area: "Київська" }]); },
  async listWarehouses() { return okResult([{ ref: "WH-5", number: "5", description: "Відділення №5", shortAddress: "Федорова, 32" }]); },
} as unknown as NovaPoshtaClient;
const noSleep = async () => {};

async function main() {
  const c = await buildContainer();
  const { prisma } = c;
  await prisma.integrationSecret.deleteMany();
  await prisma.staffUser.deleteMany();
  await prisma.setting.deleteMany();
  await c.runtime.load();

  // ── 1. Одне джерело інструментів ──────────────────────────
  console.log("\n— Інструменти: одне джерело правди");
  const oaTools = TOOL_SPECS.map(toOpenAITool);
  assert(
    oaTools.map((t) => t.function.name).join() === "search_catalog,send_photos,quote_total,np_find_city,np_find_warehouses,create_order,send_requisites,waitlist_subscribe,my_orders,cancel_order,find_site_order,handoff_to_manager" &&
      oaTools.map((t) => t.function.name).join() === TOOLS.map((t) => t.name).join(),
    "ті самі 12 інструментів для GPT і Claude (етап 10: фото, сума, реквізити, лист очікування; 18.12: мої замовлення; 26.12: замовлення з сайту; 27.12: скасування текстом)",
  );
  assert(oaTools.every((t, i) => t.type === "function" && t.function.strict === true && JSON.stringify(t.function.parameters) === JSON.stringify(TOOLS[i]!.input_schema)), "function-схеми = input_schema Claude (strict)");

  // ── 2. Цикл інструментів GPT ──────────────────────────────
  console.log("\n— GPT: tool_calls → role: tool → відповідь");
  const catalog = Catalog.fromItems(CATALOG);
  const sender = new MockChannelSender();
  const conversations = new ConversationService(prisma, sender);
  const orders = new OrderService(prisma, notifier, "TS6");
  const mkAgent = (client: OpenAIClient, maxIterations = 6) =>
    new HandleIncomingMessageUseCase({
      conversations,
      notifier,
      agent: new SalesAgent({ llm: client, model: "gpt-5.5", effort: "medium", maxIterations, catalog, np, orders, conversations, notifier }),
    });
  const run = async (uc: HandleIncomingMessageUseCase, text: string) => {
    const r = await uc.execute({ channel: "INSTAGRAM", externalThreadId: `s6-${randomUUID()}`, externalId: `m-${randomUUID()}`, text });
    if (r.status === "ai") await r.done;
    return r;
  };

  const s1 = scripted([
    () => json(200, completion({ tool_calls: [toolCall("call_1", "search_catalog", { query: "quencher рожевий", only_in_stock: true })] }, "tool_calls")),
    () => json(200, completion({ content: "Так, Quencher 1.18 л Rose Quartz є в наявності — 2200 ₴." })),
  ]);
  const r1 = await run(mkAgent(new OpenAIClient({ apiKey: OAI_KEY, fetch: s1.f, sleep: noSleep })), "Добрий день! Є рожевий Quencher?");
  assert(r1.status === "ai" && s1.reqs.length === 2, "два запити до GPT: інструмент і відповідь", s1.reqs.length);
  const q1 = s1.reqs[0]!.body;
  assert(s1.reqs[0]!.url === "https://api.openai.com/v1/chat/completions" && s1.reqs[0]!.method === "POST", "Chat Completions API");
  assert(s1.reqs[0]!.headers.authorization === `Bearer ${OAI_KEY}`, "ключ лише в заголовку Authorization");
  assert(q1.model === "gpt-5.5" && q1.tool_choice === "auto" && q1.tools.length === 12 && q1.reasoning_effort === "medium" && q1.max_completion_tokens > 0, "model, tools, tool_choice: auto, reasoning_effort", { model: q1.model, tc: q1.tool_choice });
  assert(q1.messages[0].role === "system" && /продавчиня магазину StanSmay/.test(q1.messages[0].content) && q1.messages[0].content.includes("Q40-ROSE"), "системний промпт із правилами й каталогом — першим");
  assert(q1.messages.some((m: any) => m.role === "user" && m.content.includes("рожевий Quencher")) && q1.messages.at(-1).role === "system" && /Канал: Instagram/.test(q1.messages.at(-1).content), "повідомлення клієнта + контекст каналу");
  const m2 = s1.reqs[1]!.body.messages as any[];
  const ai = m2.findIndex((m) => m.role === "assistant" && m.tool_calls);
  assert(ai > 0 && m2[ai].tool_calls[0].id === "call_1" && m2[ai].tool_calls[0].type === "function" && JSON.parse(m2[ai].tool_calls[0].function.arguments).query === "quencher рожевий", "повідомлення асистента з tool_calls повернуто", m2[ai]);
  assert(m2[ai + 1]?.role === "tool" && m2[ai + 1].tool_call_id === "call_1" && m2[ai + 1].content.includes("Q40-ROSE") && !m2[ai + 1].content.includes("PT30"), "role: tool з tool_call_id і результатом пошуку (лише в наявності)", m2[ai + 1]);
  const conv1 = r1.status === "ai" ? r1.conversationId : 0n;
  const out1 = await prisma.message.findMany({ where: { conversationId: conv1, direction: "OUT" } });
  assert(out1.length === 1 && out1[0]!.author === "ai" && out1[0]!.text.includes("2200 ₴"), "відповідь GPT надіслано клієнту від «ai»");

  // Кілька викликів за раз: кожен — окреме role: tool
  const s2 = scripted([
    () => json(200, completion({ tool_calls: [toolCall("c_a", "np_find_city", { query: "Київ" }), toolCall("c_b", "search_catalog", { query: "protour", only_in_stock: false })] }, "tool_calls")),
    () => json(200, completion({ content: "ProTour зараз немає в наявності, а відділення в Києві знайду." })),
  ]);
  await run(mkAgent(new OpenAIClient({ apiKey: OAI_KEY, fetch: s2.f, sleep: noSleep })), "Доставка в Київ і ProTour чорний");
  const tm = (s2.reqs[1]!.body.messages as any[]).filter((m) => m.role === "tool");
  assert(tm.length === 2 && tm[0].tool_call_id === "c_a" && tm[0].content.includes("CITY-KYIV") && tm[1].tool_call_id === "c_b" && tm[1].content.includes("немає в наявності"), "два виклики → два повідомлення role: tool по порядку", tm);

  // Зламані аргументи — помилка інструмента, а не падіння
  const s3 = scripted([
    () => json(200, completion({ tool_calls: [{ id: "c_x", type: "function", function: { name: "np_find_warehouses", arguments: "{не json" } }] }, "tool_calls")),
    () => json(200, completion({ content: "Уточніть, будь ласка, місто." })),
  ]);
  await run(mkAgent(new OpenAIClient({ apiKey: OAI_KEY, fetch: s3.f, sleep: noSleep })), "Яке відділення найближче?");
  const t3 = (s3.reqs[1]!.body.messages as any[]).find((m) => m.role === "tool");
  assert(s3.reqs.length === 2 && t3?.tool_call_id === "c_x", "битий JSON аргументів не ламає цикл", t3);

  // ── 3. Зупинка на AI_MAX_ITERATIONS ───────────────────────
  console.log("\n— Межа кроків");
  alerts.length = 0;
  let n = 0;
  const s4 = scripted([() => json(200, completion({ tool_calls: [toolCall(`loop_${++n}`, "search_catalog", { query: "x", only_in_stock: false })] }, "tool_calls"))]);
  const r4 = await run(mkAgent(new OpenAIClient({ apiKey: OAI_KEY, fetch: s4.f, sleep: noSleep }), 3), "Покажіть усе");
  const conv4 = r4.status === "ai" ? await prisma.conversation.findUniqueOrThrow({ where: { id: r4.conversationId } }) : null;
  assert(s4.reqs.length === 3, "рівно AI_MAX_ITERATIONS (3) запити, далі — стоп", s4.reqs.length);
  assert(conv4?.aiEnabled === false && alerts.some((a) => /за 3 кроки\./.test(a)), "діалог передано менеджеру зі сповіщенням", alerts);
  assert((await prisma.message.count({ where: { conversationId: conv4!.id, direction: "OUT" } })) === 0, "клієнту нічого не надіслано");

  // Відмова моделі → менеджер
  alerts.length = 0;
  const s5 = scripted([() => json(200, completion({ content: null, refusal: "I can't help with that." }))]);
  const r5 = await run(mkAgent(new OpenAIClient({ apiKey: OAI_KEY, fetch: s5.f, sleep: noSleep })), "…");
  const conv5 = r5.status === "ai" ? await prisma.conversation.findUniqueOrThrow({ where: { id: r5.conversationId } }) : null;
  assert(conv5?.aiEnabled === false && alerts.length === 1, "refusal → передача менеджеру");

  // ── 4. Повтори, тайм-аут, помилки ─────────────────────────
  console.log("\n— Повтори й помилки");
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);
  const msgReq = { model: "gpt-5.5", maxTokens: 50, system: [{ text: "s" }], messages: [{ role: "user" as const, content: "привіт" }] };
  const s6 = scripted([
    () => json(429, { error: { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" } }, { "retry-after": "2" }),
    () => json(429, { error: { message: "Rate limit reached", code: "rate_limit_exceeded" } }),
    () => json(200, completion({ content: "Вітаю!" })),
  ]);
  const t6 = await new OpenAIClient({ apiKey: OAI_KEY, fetch: s6.f, sleep, retryBaseMs: 100 }).chat(msgReq);
  assert(s6.reqs.length === 3 && t6.text === "Вітаю!" && t6.stop === "end", "429 → повтор → відповідь", s6.reqs.length);
  assert(sleeps[0] === 2000 && sleeps[1] === 200, "пауза: Retry-After (2 с), далі 0.1 с · 2ⁿ", sleeps);
  sleeps.length = 0;
  const s7 = scripted([() => json(503, { error: { message: "overloaded" } }), () => json(500, { error: { message: "boom" } }), () => json(200, completion({ content: "ok" }))]);
  assert((await new OpenAIClient({ apiKey: OAI_KEY, fetch: s7.f, sleep, retryBaseMs: 10 }).chat(msgReq)).text === "ok" && s7.reqs.length === 3, "5xx → повтори → відповідь");
  const s8 = scripted([() => json(429, { error: { message: "busy" } })]);
  let err: unknown = null;
  try {
    await new OpenAIClient({ apiKey: OAI_KEY, fetch: s8.f, sleep, maxRetries: 2 }).chat(msgReq);
  } catch (e) {
    err = e;
  }
  assert(err instanceof OpenAIError && err.status === 429 && s8.reqs.length === 3, "після maxRetries — помилка 429 (1 + 2 повтори)", s8.reqs.length);
  const s9 = scripted([() => json(400, { error: { message: "Invalid schema for function", code: "invalid_request_error" } })]);
  err = null;
  try {
    await new OpenAIClient({ apiKey: OAI_KEY, fetch: s9.f, sleep }).chat(msgReq);
  } catch (e) {
    err = e;
  }
  assert(err instanceof OpenAIError && err.status === 400 && s9.reqs.length === 1, "400 — без повторів");
  const s10 = scripted([() => json(429, { error: { message: "You exceeded your current quota", code: "insufficient_quota" } })]);
  err = null;
  try {
    await new OpenAIClient({ apiKey: OAI_KEY, fetch: s10.f, sleep }).chat(msgReq);
  } catch (e) {
    err = e;
  }
  assert(err instanceof OpenAIError && err.code === "insufficient_quota" && s10.reqs.length === 1, "insufficient_quota — без повторів (гроші не з'являться)");
  const hang = (async (_u: unknown, init?: RequestInit) =>
    new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
  err = null;
  try {
    await new OpenAIClient({ apiKey: OAI_KEY, fetch: hang, sleep, timeoutMs: 20, maxRetries: 1 }).chat(msgReq);
  } catch (e) {
    err = e;
  }
  assert(err instanceof OpenAIError && /тайм-аут/.test(err.message), "тайм-аут запиту → помилка (після повтору)", String(err));
  const s11 = scripted([() => json(401, { error: { message: `Incorrect API key provided: ${OAI_BAD}. You can find your API key at https://platform.openai.com/account/api-keys.`, code: "invalid_api_key" } })]);
  err = null;
  try {
    await new OpenAIClient({ apiKey: OAI_BAD, fetch: s11.f, sleep }).chat(msgReq);
  } catch (e) {
    err = e;
  }
  assert(err instanceof OpenAIError && err.status === 401 && !err.message.includes(OAI_BAD) && !err.message.includes("badk1234"), "ключ із тексту помилки OpenAI замасковано", (err as Error)?.message);

  // ── 5. Автопілот контенту — той самий провайдер ───────────
  console.log("\n— Тексти автопілота через GPT");
  const s12 = scripted([() => json(200, completion({ content: JSON.stringify({ headline: "Рожевий ранок із чаєм", subline: "1.18 л · тримає холод 11 год", caption: "Пишіть в Direct #stanley" }) }))]);
  const gen = new ContentGenerator(() => ({ client: new OpenAIClient({ apiKey: OAI_KEY, fetch: s12.f, sleep: noSleep }), model: "gpt-5.4-mini" }));
  const product = { sku: "Q40-ROSE", name: "Stanley Quencher", model: "Quencher", volume: "1.18 л", color: "Rose", category: "cups", price: 2200, oldPrice: null, desc: "", image: null } as never;
  const g = await gen.generate({ kind: "POST", product, notes: "", avoid: [] });
  const gb = s12.reqs[0]!.body;
  assert(g.by === "ai" && g.text.headline === "Рожевий ранок із чаєм", "текст від GPT розібрано", g);
  assert(gb.model === "gpt-5.4-mini" && gb.response_format?.type === "json_schema" && gb.response_format.json_schema.strict === true && !gb.tools, "response_format: json_schema (strict), без інструментів");

  // ── 6. Перемикання провайдера ─────────────────────────────
  console.log("\n— Перемикання провайдера");
  const base = { AI_PROVIDER: "", ANTHROPIC_API_KEY: "", AI_MODEL: "claude-opus-5-5", OPENAI_API_KEY: "", OPENAI_MODEL: "gpt-5.5" };
  assert(aiState({ ...base, AI_PROVIDER: "openai", OPENAI_API_KEY: OAI_KEY }).label === "ai=openai gpt-5.5", "AI_PROVIDER=openai → «ai=openai gpt-5.5»");
  assert(aiState({ ...base, AI_PROVIDER: "openai" }).provider === null && /disabled/.test(aiState({ ...base, AI_PROVIDER: "openai" }).label), "openai без ключа — ШІ вимкнено (не підміняється Claude)");
  assert(aiState({ ...base, OPENAI_API_KEY: OAI_KEY }).provider === "openai" && aiState({ ...base, ANTHROPIC_API_KEY: "sk-ant-x", OPENAI_API_KEY: OAI_KEY }).provider === "anthropic", "без AI_PROVIDER — той, чий ключ є (спершу Claude, як раніше)");
  assert(c.ai().provider === null && c.handleIncoming && c.config.AI_PROVIDER === "", "старт без ключів: ШІ вимкнено");
  await c.runtime.set({ AI_PROVIDER: "openai", OPENAI_API_KEY: OAI_KEY }, "test");
  assert(c.ai().label === "ai=openai gpt-5.5", "з CRM: GPT увімкнено без перезапуску", c.ai().label);
  await c.runtime.set({ OPENAI_MODEL: "gpt-5.4-mini" }, "test");
  assert(c.ai().label === "ai=openai gpt-5.4-mini", "модель змінено гаряче");
  await c.runtime.set({ ANTHROPIC_API_KEY: "sk-ant-test-0000000000000000000000000000-tail", AI_PROVIDER: "anthropic" }, "test");
  assert(c.ai().label === "ai=anthropic claude-opus-5-5", "назад на Claude одним перемикачем");
  await c.runtime.set({ AI_PROVIDER: "openai", OPENAI_MODEL: "" }, "test");
  assert(c.ai().label === "ai=openai gpt-5.5", "порожня модель → OPENAI_MODEL зі змінних (gpt-5.5)");
  await c.runtime.reset(["AI_PROVIDER", "OPENAI_API_KEY", "OPENAI_MODEL", "ANTHROPIC_API_KEY"], "test").catch(async () => {
    await prisma.integrationSecret.deleteMany();
    await c.runtime.load();
  });
  assert(c.ai().provider === null, "скидання → змінні сервера (тут ключів немає)");

  // ── 7. CRM: картка ШІ, моделі, «Перевірити», секрет не в браузері ──
  console.log("\n— CRM: картка ШІ");
  const MODELS = ["gpt-5.5", "gpt-5.4-mini", "gpt-4.1", "dall-e-3", "text-embedding-3-large", "whisper-1", "o4-mini"];
  const apiCalls: Req[] = [];
  const oaFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const auth = String((init?.headers as Record<string, string>)?.authorization ?? "");
    const r: Req = { url: u, method: init?.method ?? "GET", headers: { authorization: auth }, body: init?.body ? JSON.parse(String(init.body)) : null };
    apiCalls.push(r);
    if (!u.startsWith("https://api.openai.com/v1/")) throw new Error(`unexpected ${u}`);
    if (auth !== `Bearer ${OAI_KEY}`) return json(401, { error: { message: `Incorrect API key provided: ${auth.slice(7)}.`, code: "invalid_api_key" } });
    if (u.endsWith("/models")) return json(200, { object: "list", data: MODELS.map((id) => ({ id, object: "model" })) });
    if (u.endsWith("/chat/completions")) return json(200, completion({ content: "pong" }));
    return json(404, { error: { message: "nope" } });
  }) as unknown as typeof fetch;
  const svc = new IntegrationService({
    prisma, runtime: c.runtime, meta: c.metaConnect, site: c.site,
    botState: () => ({ running: false, username: null, since: null, error: null }) as never, botDisabled: () => true, syncBot: async () => {},
    chats: c.telegramChats, envOrderChats: [], adminIds: [], publicUrl: () => c.config.PUBLIC_URL, npUrl: () => c.config.NP_API_URL,
    fetchImpl: oaFetch,
  });
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
    stage5: { integration: { prisma, runtime: c.runtime, integrations: svc, meta: c.metaConnect, site: c.site, bus: c.bus, graph: c.graph }, live: { bus: c.bus, status: c.liveStatus, heartbeatMs: 50 }, tokens: new (await import("../src/presentation/http/live-routes.js")).LiveTokens() },
  });
  const raw: string[] = [];
  const call = async (method: string, url: string, token: string | null, body?: unknown) => {
    const r = await app.inject({ method: method as "GET", url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    raw.push(r.body);
    return { status: r.statusCode, json: r.json() as any, body: r.body };
  };

  const bad = await call("POST", "/api/crm/integrations/ai", OWNER, { provider: "openai", openaiKey: OAI_BAD, openaiModel: "gpt-5.5" });
  assert(bad.status === 400 && /не прийняв ключ/.test(bad.json.error) && !bad.body.includes(OAI_BAD) && !bad.body.includes("badk1234"), "невірний ключ: 400, ключ у відповіді не повторюється", bad.json);
  assert(c.ai().provider === null && !c.runtime.stored("OPENAI_API_KEY"), "невірний ключ не збережено");
  const noModel = await call("POST", "/api/crm/integrations/ai", OWNER, { provider: "openai", openaiKey: OAI_KEY, openaiModel: "gpt-9-imaginary" });
  assert(noModel.status === 400 && noModel.json.field === "OPENAI_MODEL", "модель, якої немає в ключа, — 400 з полем OPENAI_MODEL", noModel.json);
  apiCalls.length = 0;
  const good = await call("POST", "/api/crm/integrations/ai", OWNER, { provider: "openai", openaiKey: OAI_KEY, openaiModel: "gpt-5.5", effort: "medium" });
  assert(good.status === 200 && good.json.provider === "openai" && good.json.model === "gpt-5.5", "GPT підключено з CRM", good.json);
  assert(apiCalls.map((x) => `${x.method} ${x.url.replace("https://api.openai.com/v1", "")}`).join() === "GET /models,POST /chat/completions" && apiCalls[1]!.body.max_completion_tokens <= 16, "перевірка: список моделей + найдешевший виклик (≤16 токенів)", apiCalls.map((x) => x.url));
  assert(c.ai().label === "ai=openai gpt-5.5", "діє одразу (гаряче)");
  const stored = await prisma.integrationSecret.findUnique({ where: { key: "OPENAI_API_KEY" } });
  assert(!!stored && !JSON.stringify(stored).includes(OAI_KEY) && !JSON.stringify(stored).includes("tail9f8e"), "ключ у базі зашифровано");

  const cards = await call("GET", "/api/crm/integrations", OWNER);
  const aiCard = cards.json.cards.find((x: any) => x.id === "ai");
  const keyField = aiCard.fields.find((x: any) => x.key === "OPENAI_API_KEY");
  assert(aiCard.state === "ok" && aiCard.summary === "ai=openai gpt-5.5" && aiCard.extra.provider === "openai" && aiCard.extra.fastModel === "gpt-5.4-mini" && aiCard.extra.defaultModel === "gpt-5.5", "картка: «ai=openai gpt-5.5», типова й швидка моделі", aiCard);
  assert(keyField.secret && keyField.display === "••••9f8e" && keyField.source === "crm", "ключ у картці — лише хвіст ••••9f8e", keyField);
  const models = await call("POST", "/api/crm/integrations/ai/models", OWNER, {});
  assert(models.status === 200 && models.json.models.join() === "gpt-5.5,gpt-5.4-mini,gpt-4.1" && models.json.current === "gpt-5.5", "список моделей — лише gpt-*", models.json);
  const test = await call("POST", "/api/crm/integrations/ai/test", OWNER);
  assert(test.status === 200 && test.json.test?.ok === true && /gpt-5\.5/.test(test.json.test.message), "«Перевірити» — дешевий виклик, модель відповіла", test.json);
  const settings = await call("GET", "/api/crm/settings", OWNER);
  assert(settings.json.integrations?.ai?.label === "ai=openai gpt-5.5" && settings.json.integrations.ai.provider === "openai", "Налаштування: «ai=openai gpt-5.5»", settings.json.integrations?.ai);
  const live = await c.liveStatus();
  assert(live.ai.state === "ok" && JSON.stringify(live.ai).includes("ai=openai gpt-5.5"), "«Схема»: вузол ШІ — ai=openai gpt-5.5", live.ai);

  await call("POST", "/api/crm/staff", OWNER, { login: "s6-manager", name: "Менеджер", role: "MANAGER", password: "s6-manager-pass-1" });
  const M = (await call("POST", "/api/crm/login", null, { login: "s6-manager", password: "s6-manager-pass-1" })).json.token as string;
  assert((await call("POST", "/api/crm/integrations/ai", M, { provider: "anthropic" })).status === 403 && (await call("POST", "/api/crm/integrations/ai/models", M, {})).status === 403, "менеджер не змінює ШІ і не бачить моделей");

  const sw = await call("POST", "/api/crm/integrations/ai", OWNER, { provider: "openai", openaiModel: "gpt-5.4-mini" });
  assert(sw.status === 200 && c.ai().label === "ai=openai gpt-5.4-mini", "зміна моделі без повторного ключа");
  const off = await call("DELETE", "/api/crm/integrations/ai", OWNER);
  assert(off.status === 200 && c.ai().provider === null, "«Відключити» — ШІ вимкнено", off.json);

  const leaked = raw.filter((b) => b.includes(OAI_KEY) || b.includes(OAI_BAD) || b.includes("Z".repeat(40)) || b.includes("Y".repeat(40)));
  assert(leaked.length === 0, "жодна відповідь CRM не містить ключа OpenAI", leaked.map((b) => b.slice(0, 120)));
  assert(apiCalls.every((x) => x.url.startsWith("https://api.openai.com/v1/")), "усі запити до OpenAI — лише в заглушку (мережі немає)");

  // gpt-5.5: /chat/completions відмовляє на tools + reasoning_effort → повтор з reasoning_effort "none".
  {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_url: string, init?: { body?: string }) => {
      const b = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(b);
      if (b.reasoning_effort !== "none") {
        return new Response(JSON.stringify({ error: { message: "Function tools with reasoning_effort are not supported for gpt-5.5 in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "Вітаю💖" } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const cli = new OpenAIClient({ apiKey: OAI_KEY, fetch: f, sleep: noSleep });
    const tool = { name: "catalog_search", description: "x", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } };
    const req = { model: "gpt-5.5", system: [{ text: "s" }], messages: [{ role: "user", content: "привіт" }], maxTokens: 100, tools: [tool], effort: "medium" } as never;
    const t1 = await cli.chat(req).catch((e) => e as Error);
    assert(!(t1 instanceof Error) && bodies.length === 2 && bodies[1]!.reasoning_effort === "none", "gpt-5.5 + tools: 400 → повтор з reasoning_effort none", bodies.map((b) => b.reasoning_effort));
    await cli.chat(req);
    assert(bodies.length === 3 && bodies[2]!.reasoning_effort === "none", "далі одразу none, без зайвого запиту", bodies.length);
  }

  await app.close();
  await prisma.integrationSecret.deleteMany();
  await prisma.staffUser.deleteMany({ where: { login: "s6-manager" } });
  console.log(`\n${failed ? "❌" : "✅"} stage6: ${passed} passed, ${failed} failed`);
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
