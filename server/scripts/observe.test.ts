/**
 * Режими Telegram-чатів: OFF | OBSERVE | ACTIVE і журнал «Спостереження».
 *
 * Головна гарантія: у чат OBSERVE (і OFF) бот нічого не надсилає — ні сповіщення про замовлення,
 * ні підтвердження автопілота, ні кнопка «Тест», ні відповіді на команди. Перевіряємо на рівні
 * Telegram API: усі виклики перехоплено, мережі немає.
 *
 * УВАГА: очищає TelegramChat і ObservedMessage у тестовій базі.
 *   npm run test:observe   (входить у test:stage5)
 */
import "./observe.env.js"; // має бути першим
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Api } from "grammy";
import type { Update } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { TelegramBot } from "../src/infrastructure/telegram/TelegramBot.js";
import { TelegramOrderNotifier } from "../src/infrastructure/telegram/TelegramOrderNotifier.js";
import { TelegramContentNotifier } from "../src/infrastructure/telegram/TelegramContentNotifier.js";
import { ChatModeRefused, installSendGuard, observeGate } from "../src/infrastructure/telegram/ChatModeGuard.js";
import { OBSERVE_BY_DEFAULT, TelegramChatService } from "../src/application/use-cases/admin/TelegramChatService.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
  }
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OWNER = process.env.ADMIN_API_TOKEN!;
const ADMIN = 111111111;
const POSTA = -1002422353912; // канал, OBSERVE
const CHEKY = -4855060591; // група, OBSERVE
const POSTAVKY = -1002611951728; // супергрупа, OBSERVE
const ACTIVE_G = -1009990000001; // група зі змінних, ACTIVE
const OFF_G = -1009990000002; // нова група, OFF
const OBSERVED = [POSTA, CHEKY, POSTAVKY];

type Call = { method: string; chatId: number | string | undefined };

/** Api, де кожен виклик, що пройшов сторожу, лише записується (мережі немає). */
function recordingApi(api: Api, calls: Call[]): void {
  let n = 1000;
  api.config.use(async (_prev, method, payload) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    calls.push({ method, chatId: p.chat_id as number | undefined });
    const chat = { id: Number(p.chat_id ?? 0), type: "supergroup", title: "t" };
    const result = method.startsWith("send") || method.startsWith("edit") ? { message_id: ++n, date: 0, chat } : method === "getChat" ? chat : true;
    return { ok: true, result } as never;
  });
}

async function main() {
  const c = await buildContainer();
  const { prisma } = c;
  await prisma.integrationSecret.deleteMany();
  await prisma.observedMessage.deleteMany();
  await prisma.telegramChat.deleteMany();
  await c.runtime.load();
  const chats = c.telegramChats;

  // ── 1. Міграція і типові режими ───────────────────────────
  console.log("\n— Типові режими");
  const sql = readFileSync(join(ROOT, "prisma/migrations/5_tg_observe/migration.sql"), "utf8");
  assert(OBSERVED.every((id) => sql.includes(String(id))) && /ON CONFLICT \("chatId"\) DO UPDATE SET\s+"mode" = 'OBSERVE'/.test(sql), "міграція: три робочі чати → OBSERVE");
  assert(OBSERVE_BY_DEFAULT.map((x) => x.chatId).join() === OBSERVED.join(), "код і міграція — ті самі три чати");
  assert(/DEFAULT 'OFF'/.test(sql) && !/DROP|DELETE|TRUNCATE/i.test(sql), "міграція лише додає (нові чати — OFF, нічого не видаляє)");
  assert((await chats.modeOf(POSTA)) === "OBSERVE" && (await chats.modeOf(CHEKY)) === "OBSERVE" && (await chats.modeOf(POSTAVKY)) === "OBSERVE", "без запису в базі робочі чати однаково OBSERVE");
  assert((await chats.modeOf(OFF_G)) === "OFF", "нова група — OFF");
  assert((await chats.modeOf(ACTIVE_G)) === "ACTIVE" && (await chats.modeOf(ADMIN)) === "ACTIVE", "група зі змінних і особисті чати — ACTIVE");
  assert((await chats.ensureDefaults()) === 3, "старт: створено записи трьох чатів");
  const rows = await prisma.telegramChat.findMany({ where: { chatId: { in: OBSERVED.map(BigInt) } } });
  assert(rows.length === 3 && rows.every((r) => r.mode === "OBSERVE" && !r.notifyOrders), "записи в режимі OBSERVE, сповіщення вимкнені", rows);
  assert(rows.map((r) => r.purpose).sort().join() === "payments,shipping,supplies", "призначення: shipping / payments / supplies");
  const postavky = rows.find((r) => Number(r.chatId) === POSTAVKY)!;
  await chats.update(postavky.id, { mode: "ACTIVE" });
  assert((await chats.ensureDefaults()) === 0 && (await chats.modeOf(POSTAVKY)) === "ACTIVE", "повторний старт не перезаписує вибір власника");
  await chats.update(postavky.id, { mode: "OBSERVE" });
  const off = await chats.seen({ id: OFF_G, title: "Нова", type: "supergroup" }, true, "telegram:1");
  assert(off.mode === "OFF", "бота додали в нову групу → OFF");
  await chats.seen({ id: CHEKY, title: "Чеки(контроль оплаты)", type: "group" }, true, "telegram:1");
  assert((await chats.modeOf(CHEKY)) === "OBSERVE", "my_chat_member не змінює режим OBSERVE");
  const posta = rows.find((r) => Number(r.chatId) === POSTA)!;
  await chats.update(posta.id, { notifyOrders: true, notifyDialogs: true, notifyContent: true });
  const orderT = await chats.orders();
  assert(!orderT.includes(POSTA) && orderT.includes(ACTIVE_G), "сповіщення: OBSERVE не в цілях навіть із галочками і в ORDER_NOTIFY_CHAT_IDS", orderT);
  assert(!(await chats.dialogs()).includes(POSTA) && !(await chats.content()).includes(POSTA), "діалоги й автопілот — теж без OBSERVE");
  assert(!orderT.includes(OFF_G), "OFF не отримує сповіщень");
  {
    // 20.12.2026, власник: у Posta — лише ТТН. Навіть ACTIVE + «Контент» → пости на підтвердження туди не йдуть.
    await chats.update(posta.id, { mode: "ACTIVE" });
    const adm = new TelegramChatService(prisma, [ACTIVE_G], null, () => true, [], [7001]);
    const c = await adm.content();
    assert(!c.includes(POSTA) && !c.includes(ACTIVE_G) && c.includes(7001), "контент: не в Posta і не в групи замовлень — адмінам в особисті", c);
    await chats.update(posta.id, { mode: "OBSERVE" });
  }

  // ── 2. Сторожа на Telegram API ────────────────────────────
  console.log("\n— Сторожа на Telegram API");
  const calls: Call[] = [];
  const api = new Api(process.env.TG_BOT_TOKEN!);
  recordingApi(api, calls);
  installSendGuard(api, chats);
  const refused = async (f: () => Promise<unknown>) => {
    try {
      await f();
      return false;
    } catch (e) {
      return e instanceof ChatModeRefused;
    }
  };
  for (const id of OBSERVED) {
    assert(await refused(() => api.sendMessage(id, "x")), `sendMessage у ${id} відхилено`);
  }
  assert(await refused(() => api.sendPhoto(POSTA, "https://example.com/x.jpg")), "sendPhoto відхилено");
  assert(await refused(() => api.editMessageText(CHEKY, 1, "x")), "editMessageText відхилено");
  assert(await refused(() => api.sendChatAction(POSTAVKY, "typing")), "sendChatAction («друкує…») відхилено");
  assert(await refused(() => api.pinChatMessage(POSTA, 1)) && (await refused(() => api.deleteMessage(POSTA, 1))), "pin / delete відхилено");
  assert(await refused(() => api.sendMessage(String(CHEKY), "x")), "chat id рядком — теж відхилено");
  assert(await refused(() => api.sendMessage(OFF_G, "x")), "у групу OFF — відхилено");
  assert(calls.length === 0, "жоден виклик не дійшов до мережі", calls);
  await api.getChat(POSTA);
  await api.sendMessage(ACTIVE_G, "ok");
  await api.sendMessage(ADMIN, "ok");
  assert(calls.map((x) => `${x.method}:${x.chatId}`).join() === `getChat:${POSTA},sendMessage:${ACTIVE_G},sendMessage:${ADMIN}`, "читання, ACTIVE і особисті — дозволено", calls);
  let cont = c.tgApi();
  assert(!!cont && (await refused(() => cont!.sendMessage(POSTA, "x"))), "Api сповіщень у контейнері теж зі сторожею");

  // ── 3. Сповіщення, автопілот, «Тест» ──────────────────────
  console.log("\n— Сповіщення, автопілот, «Тест»");
  calls.length = 0;
  const order = {
    id: 1n, number: "ST-0001", source: "SITE", items: [{ name: "Quencher", color: null, qty: 1, unitPrice: 1500 }],
    discount: 0, shippingCost: 0, codFee: 0, total: 1500, paymentType: "COD", paymentMethod: null,
    lastName: "Тест", firstName: "Тест", phone: "+380000000000", city: "Київ", warehouse: "1", deliveryType: "NP_BRANCH", comment: null,
  } as never;
  // Навіть якщо список цілей «забуде» про режим, сторожа не пропустить.
  const leaky = new TelegramOrderNotifier(() => api, [...OBSERVED, ACTIVE_G], "https://hub.example.com");
  await leaky.orderCreated(order);
  await leaky.orderUpdate(order, "статус");
  await leaky.conversationAlert({ id: 5n, channel: "INSTAGRAM", title: "x" }, "питання");
  assert(calls.length === 3 && calls.every((x) => x.chatId === ACTIVE_G), "нотифікатор замовлень: лише ACTIVE (3 повідомлення)", calls);
  calls.length = 0;
  const real = new TelegramOrderNotifier(() => api, chats, "https://hub.example.com");
  await real.orderCreated(order);
  assert(calls.length === 1 && calls[0]!.chatId === ACTIVE_G, "нотифікатор із цілями CRM: лише ACTIVE", calls);
  calls.length = 0;
  const img = join(mkdtempSync(join(tmpdir(), "obs-")), "p.png");
  writeFileSync(img, Buffer.from("89504e470d0a1a0a", "hex"));
  const contentN = new TelegramContentNotifier(() => api, async () => [...OBSERVED, ACTIVE_G], () => "https://hub.example.com");
  const post = { id: 7n, kind: "STORY", caption: "x", channels: ["INSTAGRAM"], scheduledAt: null, productSku: "a", status: "PENDING" } as never;
  const refs = await contentN.requestApproval(post, img);
  await contentN.resolve(post, [...refs, { chatId: POSTA, messageId: 1 }], "✅");
  assert(refs.length === 1 && refs[0]!.chatId === ACTIVE_G && calls.every((x) => x.chatId === ACTIVE_G), "автопілот: підтвердження й редагування лише в ACTIVE", calls);
  calls.length = 0;
  const svc = new TelegramChatService(prisma, [ACTIVE_G], async (id, text) => void (await api.sendMessage(id, text)));
  const tPosta = await svc.sendTest(posta.id, "Власник");
  assert(!tPosta.ok && /Спостереження/.test(tPosta.error) && calls.length === 0, "«Тест» у чат OBSERVE: відмова, нічого не надіслано", tPosta);
  const tOff = await svc.sendTest(off.id, "Власник");
  assert(!tOff.ok && calls.length === 0, "«Тест» у чат OFF: відмова");

  // ── 4. Бот: оновлення з чатів OBSERVE ─────────────────────
  console.log("\n— Бот у чатах «Спостереження»");
  const botCalls: Call[] = [];
  const tb = new TelegramBot(
    process.env.TG_BOT_TOKEN!,
    c.rateLimiter,
    observeGate({ policy: chats, store: c.observed, onMigrate: (a, b) => chats.migrated(a, b) }),
  );
  tb.bot.botInfo = { id: 123456789, is_bot: true, first_name: "Stan", username: "StanSmayBot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never;
  recordingApi(tb.bot.api, botCalls);
  installSendGuard(tb.bot.api, chats);
  let ingested = 0;
  const ingest = { execute: async () => { ingested++; return { ok: true, value: null }; } } as never;
  registerHandlers(tb.bot, {
    ingest, createTtn: c.createTtnUseCase, createTtnForOrder: c.createTtnForOrder, draftRepo: c.draftRepo, np: c.np,
    orderChats: [ACTIVE_G, POSTA], adminIds: [ADMIN], customerChat: null, allowedChatIds: [CHEKY], chats, content: null,
    shop: { queries: c.shopQueries, siteUrl: () => "https://shop.example.com" },
  });
  let uid = 1;
  const from = { id: ADMIN, is_bot: false, first_name: "Admin" };
  const msg = (chat: { id: number; type: string; title?: string }, text: string, extra: Record<string, unknown> = {}) => ({
    message_id: uid, date: 1_765_000_000 + uid, chat, from, text,
    ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}), ...extra,
  });
  let silenced = 0;
  // Під час polling помилку ловить bot.catch (тихий журнал); handleUpdate напряму — кидає її далі.
  const send = (u: Record<string, unknown>) =>
    tb.bot.handleUpdate({ update_id: uid++, ...u } as unknown as Update).catch((e: { error?: unknown }) => {
      if (e.error instanceof ChatModeRefused) silenced++;
      else throw e;
    });
  const cheky = { id: CHEKY, type: "group", title: "Чеки(контроль оплаты)" };
  const postaChat = { id: POSTA, type: "channel", title: "Posta" };
  const postavkyChat = { id: POSTAVKY, type: "supergroup", title: "ПОСТАВКИ" };

  for (const cmd of ["/whoami", "/register", "/stats", "/test", "/start", "/help", "/catalog", "/order"]) await send({ message: msg(cheky, cmd) });
  await send({ message: msg(cheky, "Оплата 1500 грн за ST-0001, Іваненко, карта") });
  await send({ message: msg(postavkyChat, "Прийшло 20 шт Quencher 40oz чорні, 10 рожеві", { photo: [{ file_id: "f", file_unique_id: "u", width: 1, height: 1 }], caption: "накладна" }) });
  await send({ channel_post: { message_id: 50, date: 1_765_000_100, chat: postaChat, author_signature: "Оля", text: "Іваненко Іван 0671234567 Київ НП 12 Quencher 40oz накладка 1500" } });
  await send({ edited_channel_post: { message_id: 50, date: 1_765_000_100, edit_date: 1_765_000_200, chat: postaChat, author_signature: "Оля", text: "Іваненко Іван 0671234567 Київ НП 15 Quencher 40oz накладка 1500" } });
  await send({ edited_message: { ...msg(cheky, "Оплата 1600 грн"), edit_date: 1_765_000_300 } });
  await send({ callback_query: { id: "cb1", from, chat_instance: "x", data: "order_ttn:1", message: msg(cheky, "x") } });
  assert(botCalls.length === 0, "жодної відповіді в чати OBSERVE (команди, текст, пости, кнопки)", botCalls);
  assert(ingested === 0, "розбір замовлень / ТТН у чатах OBSERVE не запускався");
  assert((await chats.modeOf(CHEKY)) === "OBSERVE", "/register від адміна в OBSERVE ігнорується");
  const stored = await prisma.observedMessage.findMany({ orderBy: { id: "asc" } });
  const kinds = stored.map((s) => s.kind);
  assert(stored.length === 13, "збережено всі 13 повідомлень (8 команд, текст, фото, пост, 2 редагування)", stored.length);
  assert(kinds.includes("channel_post") && kinds.includes("edited_channel_post") && kinds.includes("edited_message"), "типи: message, edited_message, channel_post, edited_channel_post", kinds);
  const cp = stored.find((s) => s.kind === "channel_post")!;
  assert(cp.authorSignature === "Оля" && Number(cp.chatId) === POSTA && cp.text!.includes("НП 12") && cp.fromId === null, "пост каналу: підпис автора, текст", cp);
  const ph = stored.find((s) => s.hasPhoto)!;
  assert(!!ph && ph.caption === "накладна" && Number(ph.fromId) === ADMIN && ph.fromName === "Admin", "фото з підписом і автором");
  assert(stored.every((s) => s.raw && typeof s.raw === "object"), "сирий JSON збережено");
  await send({ channel_post: { message_id: 50, date: 1_765_000_100, chat: postaChat, text: "дубль" } });
  assert((await prisma.observedMessage.count()) === 13, "повторна доставка того самого поста не дублюється");

  // Активна група і особистий чат працюють як раніше; у групі OFF бот мовчить.
  await send({ message: msg({ id: ACTIVE_G, type: "supergroup", title: "Замовлення" }, "/whoami") });
  await send({ message: msg({ id: ADMIN, type: "private" }, "/whoami") });
  await send({ message: msg({ id: OFF_G, type: "supergroup", title: "Нова" }, "/whoami") });
  assert(botCalls.map((x) => x.chatId).join() === `${ACTIVE_G},${ADMIN}` && silenced === 1, "ACTIVE і особисті — відповідь є; OFF — тиша (відповідь відхилено сторожею)", botCalls);
  botCalls.length = 0;
  await send({ message: msg({ id: OFF_G, type: "supergroup", title: "Нова" }, "/register") });
  assert((await chats.modeOf(OFF_G)) === "ACTIVE" && botCalls.length === 1 && botCalls[0]!.chatId === OFF_G, "/register від адміна в групі OFF → ACTIVE і підтвердження");
  await send({ channel_post: { message_id: 9, date: 1, chat: { id: -1009990000003, type: "channel", title: "Інший" }, text: "x" } });
  assert((await prisma.observedMessage.count({ where: { chatId: -1009990000003n } })) === 0, "пости інших каналів не зберігаються");

  // Група стала супергрупою — режим переходить на новий chat id.
  const NEW_ID = -1009990000099;
  await send({ message: { message_id: 999, date: 1_765_000_400, chat: cheky, from, migrate_to_chat_id: NEW_ID } });
  assert((await chats.modeOf(NEW_ID)) === "OBSERVE", "міграція групи в супергрупу зберігає OBSERVE");
  assert(botCalls.length === 1, "і нічого не надіслано", botCalls);

  // ── 5. CRM ────────────────────────────────────────────────
  console.log("\n— CRM");
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: chats, observed: c.observed, catalog: c.catalog, fetchSiteCatalog: () => c.catalog.fetchExternal() },
  });
  const call = async (method: string, url: string, token: string | null, body?: unknown) => {
    const r = await app.inject({ method: method as "GET", url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, payload: body ? JSON.stringify(body) : undefined });
    return { status: r.statusCode, json: r.json() as any };
  };
  const list = await call("GET", "/api/crm/telegram-chats", OWNER);
  const pRow = list.json.items.find((x: any) => String(x.chatId) === String(POSTA));
  assert(list.status === 200 && pRow?.mode === "OBSERVE" && pRow.observedCount === 2, "список груп: режим і кількість повідомлень", pRow);
  const p1 = await call("GET", `/api/crm/telegram/observed?chatId=${CHEKY}&limit=4`, OWNER);
  assert(p1.status === 200 && p1.json.items.length === 4 && !!p1.json.next, "повідомлення: перша сторінка", p1.json);
  assert(BigInt(p1.json.items[0].id) > BigInt(p1.json.items[3].id) && !("raw" in p1.json.items[0]), "найновіші зверху, без сирого JSON");
  const p2 = await call("GET", `/api/crm/telegram/observed?chatId=${CHEKY}&limit=4&before=${p1.json.next}`, OWNER);
  assert(p2.status === 200 && p2.json.items.every((x: any) => BigInt(x.id) < BigInt(p1.json.next)), "«Ще»: наступна сторінка старіших");
  assert((await call("GET", "/api/crm/telegram/observed", OWNER)).status === 400, "без chatId — 400");
  await call("POST", "/api/crm/staff", OWNER, { login: "obs-manager", name: "Менеджер", role: "MANAGER", password: "obs-manager-pass-1" });
  const M = (await call("POST", "/api/crm/login", null, { login: "obs-manager", password: "obs-manager-pass-1" })).json.token as string;
  assert((await call("GET", `/api/crm/telegram/observed?chatId=${CHEKY}`, M)).status === 403, "менеджер не бачить повідомлення спостереження");
  assert((await call("PATCH", `/api/crm/telegram-chats/${posta.id}`, M, { mode: "ACTIVE" })).status === 403, "менеджер не змінює режим");
  assert((await call("PATCH", `/api/crm/telegram-chats/${posta.id}`, OWNER, { mode: "LOUD" })).status === 400, "невідомий режим — 400");
  const t = await call("POST", `/api/crm/telegram-chats/${posta.id}/test`, OWNER);
  assert(t.status === 422 && /Спостереження/.test(t.json.error), "кнопка «Тест» для OBSERVE: 422", t.json);
  const sw = await call("PATCH", `/api/crm/telegram-chats/${off.id}`, OWNER, { mode: "OBSERVE" });
  assert(sw.status === 200 && sw.json.chat.mode === "OBSERVE" && (await chats.modeOf(OFF_G)) === "OBSERVE", "власник перемикає режим, діє одразу");
  cont = c.tgApi();
  assert(await refused(() => cont!.sendMessage(OFF_G, "x")), "після перемикання в OBSERVE — сторожа одразу не пускає");
  const off2 = await chats.seen({ id: -1009990000004, title: "Ще одна", type: "supergroup" }, true, "telegram:1");
  const tick = await call("PATCH", `/api/crm/telegram-chats/${off2.id}`, OWNER, { notifyOrders: true });
  assert(tick.json.chat.mode === "ACTIVE" && (await chats.orders()).includes(-1009990000004), "галочка «Замовлення» у вимкненій групі вмикає її (як раніше)");
  const tickObs = await call("PATCH", `/api/crm/telegram-chats/${posta.id}`, OWNER, { notifyOrders: true });
  assert(tickObs.json.chat.mode === "OBSERVE" && !(await chats.orders()).includes(POSTA), "…а в «Спостереженні» — ні");
  const reg = await call("POST", "/api/crm/telegram-chats", OWNER, { chatId: String(CHEKY) });
  assert(reg.status === 201 && reg.json.chat.mode === "OBSERVE", "«Додати групу» для чату OBSERVE не вмикає його випадково");
  const html = readFileSync(join(ROOT, "public/crm/app.js"), "utf8");
  assert(html.includes("data-cmode") && html.includes("/telegram/observed") && html.includes("Переглянути повідомлення"), "CRM: перемикач режиму і перегляд повідомлень");
  await app.close();

  await prisma.observedMessage.deleteMany();
  await prisma.staffUser.deleteMany({ where: { login: "obs-manager" } });
  console.log(`\n${failed ? "❌" : "✅"} observe: ${passed} passed, ${failed} failed`);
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
