/**
 * Етап 3 — центр керування CRM: вхід і ролі, товари, ручні замовлення, огляд,
 * налаштування ШІ, Telegram-групи. Ганяє справжній HTTP-сервер (fastify.inject)
 * на справжньому Postgres/Redis — як у проді, але без мережі назовні.
 *
 * УВАГА: очищає таблиці Product, Setting, StaffUser, TelegramChat тестової бази.
 *   npm run test:stage3
 */
import "./stage3.env.js"; // має бути першим: змінні середовища до завантаження конфігу
import type { Api } from "grammy";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { hashPassword, StaffService, verifyPassword } from "../src/application/use-cases/admin/StaffService.js";
import { TelegramOrderNotifier } from "../src/infrastructure/telegram/TelegramOrderNotifier.js";
import { HandleIncomingMessageUseCase } from "../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { SalesAgent } from "../src/application/use-cases/conversations/SalesAgent.js";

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

const OWNER = process.env.ADMIN_API_TOKEN!;

async function main() {
  const c = await buildContainer();
  const { prisma } = c;

  // Чистий старт для таблиць етапу 3.
  await prisma.telegramChat.deleteMany();
  await prisma.staffUser.deleteMany();
  await prisma.setting.deleteMany();
  await prisma.product.deleteMany();

  const app = await buildHttpServer({
    cfg: c.config,
    prisma,
    redis: c.redis,
    np: c.np,
    orders: c.orderService,
    createTtn: c.createTtnForOrder,
    sync: c.syncOrderStatuses,
    conversations: c.conversationService,
    incoming: c.handleIncoming,
    admin: {
      products: c.products,
      settings: c.settings,
      staff: c.staff,
      dashboard: c.dashboard,
      telegramChats: c.telegramChats,
      catalog: c.catalog,
      fetchSiteCatalog: () => c.catalog.fetchExternal(),
    },
  });

  type Res = { status: number; json: any };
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
    return { status: r.statusCode, json };
  };

  // ── 1. Паролі та токени (юніт) ───────────────────────────
  console.log("\n— Паролі й сесії");
  const h = await hashPassword("correct horse battery");
  assert(h.startsWith("scrypt$"), "scrypt-хеш має префікс");
  assert(await verifyPassword("correct horse battery", h), "вірний пароль приймається");
  assert(!(await verifyPassword("wrong horse battery", h)), "невірний пароль відхиляється");
  const ownerTok = c.staff.issue(StaffService.owner(), null);
  assert((await c.staff.authenticate(ownerTok))?.role === "OWNER", "токен сесії власника валідний");
  const tampered = ownerTok.replace(/\.(\d+)\./, (_m, exp) => `.${Number(exp) + 1}.`);
  assert((await c.staff.authenticate(tampered)) === null, "змінений токен відхиляється");
  const expired = c.staff.issue(StaffService.owner(), null, Date.now() - 31 * 86_400_000);
  assert((await c.staff.authenticate(expired)) === null, "прострочений токен відхиляється");
  const otherKey = new StaffService(prisma, "another-admin-token-xyz");
  assert((await otherKey.authenticate(ownerTok)) === null, "після зміни ADMIN_API_TOKEN старі сесії недійсні");

  // ── 2. Вхід і ролі ────────────────────────────────────────
  console.log("\n— Вхід і ролі");
  assert((await call("GET", "/api/crm/me")).status === 401, "без токена — 401");
  assert((await call("GET", "/api/crm/me", "nonsense")).status === 401, "сміттєвий токен — 401");
  const meRaw = await call("GET", "/api/crm/me", OWNER);
  assert(meRaw.status === 200 && meRaw.json.user.role === "OWNER", "сирий ADMIN_API_TOKEN = власник (сумісність)");
  assert((await call("POST", "/api/crm/login", null, { password: "wrong-password-000" })).status === 401, "невірний пароль власника — 401");
  const ownerLogin = await call("POST", "/api/crm/login", null, { login: "", password: OWNER });
  assert(ownerLogin.status === 200 && typeof ownerLogin.json.token === "string", "вхід власника → токен сесії");
  const T = ownerLogin.json.token as string;
  assert((await call("GET", "/api/crm/me", T)).json.user.name === "Власник", "токен сесії працює");

  const mk = await call("POST", "/api/crm/staff", T, { login: "Olena", name: "Олена", role: "MANAGER", password: "olena-pass-123" });
  assert(mk.status === 201 && mk.json.user.login === "olena" && !("passwordHash" in mk.json.user), "власник додає менеджера (без хешу у відповіді)", mk.json);
  const dup = await call("POST", "/api/crm/staff", T, { login: "olena", name: "Ще", role: "VIEWER", password: "another-pass-1" });
  assert(dup.status === 409, "дубль логіна — 409");
  const shortPw = await call("POST", "/api/crm/staff", T, { login: "ivan", name: "Іван", role: "VIEWER", password: "short" });
  assert(shortPw.status === 400, "короткий пароль — 400");
  await call("POST", "/api/crm/staff", T, { login: "viewer", name: "Бухгалтер", role: "VIEWER", password: "viewer-pass-123" });

  const mLogin = await call("POST", "/api/crm/login", null, { login: "OLENA", password: "olena-pass-123" });
  assert(mLogin.status === 200 && mLogin.json.user.role === "MANAGER", "менеджер входить (логін без урахування регістру)");
  const M = mLogin.json.token as string;
  const V = (await call("POST", "/api/crm/login", null, { login: "viewer", password: "viewer-pass-123" })).json.token as string;
  assert((await call("POST", "/api/crm/login", null, { login: "olena", password: "bad-pass-1234" })).status === 401, "невірний пароль менеджера — 401");

  // Етап 9: менеджеру налаштування не видно зовсім (раніше — лише читання).
  assert((await call("GET", "/api/crm/settings", M)).status === 403, "менеджер НЕ бачить налаштування (етап 9)");
  assert((await call("PATCH", "/api/crm/settings", M, { "ai.enabled": false })).status === 403, "менеджер НЕ змінює налаштування");
  assert((await call("GET", "/api/crm/staff", M)).status === 403, "менеджер НЕ бачить співробітників");
  assert((await call("GET", "/api/crm/telegram-chats", M)).status === 403, "менеджер НЕ керує Telegram-групами");
  assert((await call("GET", "/api/crm/orders", V)).status === 200, "перегляд: читає замовлення");
  assert((await call("POST", "/api/crm/products/import-site", V)).status === 403, "перегляд: не змінює нічого (403)");

  // ── 3. Товари ─────────────────────────────────────────────
  console.log("\n— Товари");
  await c.bootstrapCatalog();
  const count = await prisma.product.count();
  assert(count >= 40, `перший запуск: товари імпортовано з каталогу сайту (${count})`);
  assert(c.catalog.loadedFrom === "db", "каталог ШІ тепер читається з бази", c.catalog.loadedFrom);
  const list = await call("GET", "/api/crm/products?filter=active", M);
  assert(list.status === 200 && list.json.items.length === count, "менеджер бачить товари");
  const p0 = list.json.items.find((p: { sku: string }) => p.sku === "q40-ash") ?? list.json.items[0];
  // Етап 9: ціни змінює лише власник; менеджер — тільки залишки.
  assert((await call("PATCH", `/api/crm/products/${p0.id}`, M, { price: 1999 })).status === 403, "менеджер НЕ змінює ціну (етап 9)");
  // Етап 10: закреслену ціну показуємо лише після підтвердження власником (oldPriceVerified).
  const upd = await call("PATCH", `/api/crm/products/${p0.id}`, T, { price: 1999, oldPrice: 2599, oldPriceVerified: true });
  assert(upd.status === 200 && upd.json.product.price === 1999, "власник змінює ціну");
  assert(c.catalog.get(p0.sku)?.price === 1999, "нова ціна одразу в каталозі ШІ");
  const pub = await call("GET", "/api/catalog");
  const pubItem = pub.json.items.find((i: { id: string }) => i.id === p0.sku);
  assert(pub.status === 200 && pubItem?.price === 1999 && pubItem?.compareAt === 2599, "публічний /api/catalog віддає нову ціну");
  await call("PATCH", `/api/crm/products/${p0.id}`, M, { stockQty: 0 });
  assert(c.catalog.get(p0.sku)?.inStock === false, "залишок 0 → «немає в наявності» для ШІ");
  await call("PATCH", `/api/crm/products/${p0.id}`, M, { stockQty: null });
  const hideId = list.json.items.find((p: { sku: string }) => p.sku !== p0.sku).id;
  assert((await call("PATCH", `/api/crm/products/${hideId}`, M, { isActive: false })).status === 403, "менеджер НЕ приховує товари (етап 9)");
  const hidden = await call("PATCH", `/api/crm/products/${hideId}`, T, { isActive: false });
  assert(!c.catalog.get(hidden.json.product.sku), "прихований товар зникає з каталогу ШІ");
  assert(!(await call("GET", "/api/catalog")).json.items.some((i: { id: string }) => i.id === hidden.json.product.sku), "…і з публічного каталогу");
  assert((await call("POST", "/api/crm/products", M, { sku: "test-bottle-m", name: "Від менеджера", price: 990 })).status === 403, "менеджер НЕ створює товари (етап 9)");
  const created = await call("POST", "/api/crm/products", T, { sku: "test-bottle-1", name: "Тестова пляшка", price: 990 });
  assert(created.status === 201 && c.catalog.get("test-bottle-1")?.price === 990, "новий товар доступний ШІ одразу");
  assert((await call("POST", "/api/crm/products", T, { sku: "test-bottle-1", name: "Дубль", price: 1 })).status === 409, "дубль артикула — 409");
  assert((await call("POST", "/api/crm/products", T, { sku: "bad sku!", name: "x", price: 1 })).status === 400, "невалідний артикул — 400");
  assert((await call("POST", "/api/crm/products/import-site", M)).status === 403, "менеджер НЕ імпортує з сайту (етап 9)");
  const imp = await call("POST", "/api/crm/products/import-site", T);
  assert(imp.status === 200 && imp.json.added === 0, "«Нові з сайту» не перезаписує існуючі", imp.json);
  assert((await prisma.product.findUnique({ where: { sku: p0.sku } }))?.price === 1999, "ціна з CRM збереглась після імпорту");

  // ── 4. Ручне замовлення ───────────────────────────────────
  console.log("\n— Ручне замовлення");
  const orderBody = {
    firstName: "Марія",
    lastName: "Тестова",
    phone: "+380671112233",
    deliveryType: "NP_BRANCH",
    cityName: "Київ",
    warehouseNumber: "12",
    paymentType: "COD",
    items: [{ sku: p0.sku, qty: 2 }],
    confirm: true,
    managerNote: "Дзвонила, погодили колір",
  };
  const mo = await call("POST", "/api/crm/orders", M, orderBody);
  assert(mo.status === 201, "менеджер створює замовлення", mo.json);
  const o = mo.json.order;
  // Етап 10: доставка — за тарифами НП (оплачує покупець, не в сумі); наложка — передоплата 200 грн.
  assert(o.source === "MANUAL" && o.subtotal === 3998 && o.shippingCost === 0 && o.codFee === 0 && o.total === 3998 && o.prepayRequired === 200,
    "ціна з «Товарів», доставка за тарифами НП, наложка з передоплатою 200 → 3998", { subtotal: o.subtotal, ship: o.shippingCost, cod: o.codFee, total: o.total, prepay: o.prepayRequired });
  assert(o.status === "CONFIRMED" && o.managerNote === "Дзвонила, погодили колір", "одразу підтверджене + нотатка");
  assert(o.events.every((e: { actor: string; type: string }) => e.type === "warning" || e.actor === "crm:olena"), "історія підписана менеджером (crm:olena)", o.events.map((e: { actor: string }) => e.actor));
  const free = await call("POST", "/api/crm/orders", M, { ...orderBody, items: [{ sku: p0.sku, qty: 3 }], paymentType: "PREPAID", confirm: false });
  assert(free.json.order.shippingCost === 0 && free.json.order.codFee === 0 && free.json.order.status === "NEW", "повна оплата на ФОП: без комісії, доставка за тарифами НП");
  const custom = await call("POST", "/api/crm/orders", M, { ...orderBody, items: [{ sku: p0.sku, qty: 1, unitPrice: 1500 }], shippingCost: 0, discount: 100 });
  assert(custom.json.order.total === 1500 - 100 + 0, "своя ціна, знижка й доставка вручну", custom.json.order.total);
  assert((await call("POST", "/api/crm/orders", M, { ...orderBody, items: [{ sku: "no-such-sku", qty: 1 }] })).status === 400, "невідомий товар — 400");
  assert((await call("POST", "/api/crm/orders", V, orderBody)).status === 403, "перегляд не створює замовлення");

  const conv = await c.conversationService.recordIncoming({
    channel: "INSTAGRAM",
    externalThreadId: `ig-stage3-${Date.now()}`,
    externalId: `m-${Date.now()}`,
    text: "Хочу 2 стакани",
  });
  const fromDlg = await call("POST", "/api/crm/orders", M, { ...orderBody, conversationId: String(conv.conversation.id) });
  assert(fromDlg.status === 201 && fromDlg.json.order.source === "INSTAGRAM" && fromDlg.json.order.conversationId === String(conv.conversation.id),
    "замовлення з діалогу: джерело Instagram і прив'язка до діалогу", fromDlg.json.order && { s: fromDlg.json.order.source, c: fromDlg.json.order.conversationId });

  const cust = await call("GET", `/api/crm/customers/${o.customerId}`, V);
  assert(cust.status === 200 && cust.json.customer.orders.length >= 3, "картка клієнта: усі його замовлення");

  // ── 5. Огляд ──────────────────────────────────────────────
  console.log("\n— Огляд");
  const dash = await call("GET", "/api/crm/dashboard", V);
  const d = dash.json;
  assert(dash.status === 200 && d.today.orders >= 4 && d.today.sum >= 4098, "сьогоднішні продажі пораховано", d.today);
  assert(d.series14d.length === 14 && d.series14d.at(-1).orders >= 4, "графік 14 днів без дірок, сьогодні — останній", d.series14d.at(-1));
  assert(d.attention.newOrders >= 1 && d.attention.confirmedNoTtn >= 1, "«Потрібна дія»: нові та підтверджені без ТТН", d.attention);
  assert(d.bySource30d.some((s: { source: string }) => s.source === "MANUAL") && d.topProducts30d[0]?.qty >= 1, "джерела й топ товарів");
  assert(d.products.hidden >= 1, "лічильник прихованих товарів");

  // ── 6. Налаштування ШІ ────────────────────────────────────
  console.log("\n— Налаштування ШІ");
  const st = await call("PATCH", "/api/crm/settings", T, { "ai.enabled": false, "ai.instructions": "Знижка 10% до неділі" });
  assert(st.status === 200 && st.json.settings["ai.enabled"] === false, "власник вимикає ШІ");
  assert((await call("PATCH", "/api/crm/settings", T, { "ai.unknown": 1 })).status === 400, "невідомий ключ налаштувань — 400");
  const gs = await call("GET", "/api/crm/settings", T);
  assert(gs.json.integrations.meta.webhookUrl === "https://hub.example.com/webhooks/meta", "адреса вебхука Meta для вставки");
  assert(!JSON.stringify(gs.json).includes(OWNER), "секрети не віддаються в налаштуваннях");
  // 18.12.2026: типово в «Діалогах» лише Telegram — для перевірки вимикача ШІ на Instagram вмикаємо канал (потім повертаємо).
  assert(JSON.stringify(gs.json.settings["dialogs.channels"]) === '["TELEGRAM"]', "типово в «Діалогах» лише Telegram", gs.json.settings["dialogs.channels"]);
  await call("PATCH", "/api/crm/settings", T, { "dialogs.channels": ["TELEGRAM", "INSTAGRAM"] });
  let agentCalls = 0;
  const fakeAgent = { reply: async () => { agentCalls++; return { kind: "skipped", reason: "test" }; } } as unknown as SalesAgent;
  const incoming = new HandleIncomingMessageUseCase({
    conversations: c.conversationService,
    notifier: c.notifier,
    agent: fakeAgent,
    aiEnabled: () => c.settings.get("ai.enabled"),
  });
  const r1 = await incoming.execute({ channel: "INSTAGRAM", externalThreadId: `ig-s3-off-${Date.now()}`, externalId: `x-${Date.now()}`, text: "Привіт" });
  assert(r1.status === "manager" && agentCalls === 0, "ШІ вимкнено в CRM → повідомлення йде менеджеру", r1.status);
  await call("PATCH", "/api/crm/settings", T, { "ai.enabled": true });
  const r2 = await incoming.execute({ channel: "INSTAGRAM", externalThreadId: `ig-s3-on-${Date.now()}`, externalId: `y-${Date.now()}`, text: "Привіт" });
  if (r2.status === "ai") await r2.done;
  assert(r2.status === "ai" && agentCalls === 1, "ШІ увімкнено → відповідає ШІ", r2.status);
  await call("PATCH", "/api/crm/settings", T, { "dialogs.channels": ["TELEGRAM"] });

  // ── 7. Telegram-групи ─────────────────────────────────────
  console.log("\n— Telegram-групи");
  const g1 = await call("POST", "/api/crm/telegram-chats", T, { chatId: "-1005550001", title: "Склад" });
  assert(g1.status === 201 && g1.json.chat.notifyOrders && g1.json.chat.notifyDialogs, "власник додає групу (сповіщення одразу увімкнені)");
  await c.telegramChats.seen({ id: -1005550002, title: "Маркетинг", type: "supergroup" }, true, "telegram:1");
  let orderChats = await c.telegramChats.orders();
  assert(orderChats.includes(-1005550001) && orderChats.includes(-1009990001), "замовлення: група з CRM + ORDER_NOTIFY_CHAT_IDS");
  assert(!orderChats.includes(-1005550002), "бота лише додали в групу → сповіщення вимкнені, доки власник не ввімкне");
  const listChats = await call("GET", "/api/crm/telegram-chats", T);
  const g2 = listChats.json.items.find((x: { chatId: string }) => x.chatId === "-1005550002");
  await call("PATCH", `/api/crm/telegram-chats/${g2.id}`, T, { notifyDialogs: true });
  assert((await c.telegramChats.dialogs()).includes(-1005550002) && !(await c.telegramChats.orders()).includes(-1005550002), "група лише для діалогів");
  await call("PATCH", `/api/crm/telegram-chats/${g1.json.chat.id}`, T, { notifyOrders: false });
  orderChats = await c.telegramChats.orders();
  assert(!orderChats.includes(-1005550001), "вимкнули «Замовлення» → група більше не отримує");
  const test = await call("POST", `/api/crm/telegram-chats/${g1.json.chat.id}/test`, T);
  assert(test.status === 422 && /TG_BOT_TOKEN/.test(test.json.error), "тест без токена бота — зрозуміла помилка");
  await c.telegramChats.seen({ id: -1005550002, title: "Маркетинг", type: "supergroup" }, false, "telegram:1");
  assert(!(await c.telegramChats.dialogs()).includes(-1005550002), "бота видалили з групи → сповіщення туди припиняються");

  const sent: { chatId: number; text: string }[] = [];
  const fakeApi = { sendMessage: async (chatId: number, text: string) => { sent.push({ chatId, text }); return {}; } } as unknown as Api;
  await call("PATCH", `/api/crm/telegram-chats/${g1.json.chat.id}`, T, { notifyOrders: true });
  const notifier = new TelegramOrderNotifier(fakeApi, c.telegramChats, "https://hub.example.com");
  await notifier.orderCreated(o);
  assert(sent.some((s) => s.chatId === -1005550001) && sent.some((s) => s.chatId === -1009990001), "нове замовлення дублюється в усі увімкнені групи", sent.map((s) => s.chatId));

  // ── 8. Вимкнення співробітника ────────────────────────────
  console.log("\n— Доступ співробітників");
  const staffList = await call("GET", "/api/crm/staff", T);
  const olena = staffList.json.items.find((u: { login: string }) => u.login === "olena");
  await call("PATCH", `/api/crm/staff/${olena.id}`, T, { password: "new-olena-pass-1" });
  assert((await call("GET", "/api/crm/me", M)).status === 401, "зміна пароля завершує старі сесії");
  const M2 = (await call("POST", "/api/crm/login", null, { login: "olena", password: "new-olena-pass-1" })).json.token;
  assert((await call("GET", "/api/crm/me", M2)).status === 200, "вхід з новим паролем");
  await call("PATCH", `/api/crm/staff/${olena.id}`, T, { isActive: false });
  assert((await call("GET", "/api/crm/me", M2)).status === 401, "вимкнений співробітник одразу втрачає доступ");
  assert((await call("POST", "/api/crm/login", null, { login: "olena", password: "new-olena-pass-1" })).status === 401, "…і не може увійти");

  // ── 9. Сторінка CRM ───────────────────────────────────────
  const page = await app.inject({ method: "GET", url: "/crm" });
  assert(page.statusCode === 200 && page.body.includes('data-tab="overview"') && page.body.includes('data-tab="settings"'), "сторінка CRM з новими вкладками");

  // Прибираємо за собою групи (щоб інші тести не слали в них).
  await prisma.telegramChat.deleteMany();
  await app.close();
}

main()
  .catch((e) => {
    failed++;
    console.error("💥", e);
  })
  .finally(async () => {
    await closePrisma().catch(() => {});
    await closeRedis().catch(() => {});
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
