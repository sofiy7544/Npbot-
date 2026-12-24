/**
 * Етап 12 — магазин усередині Telegram (Mini App /tg/).
 *
 *  1. initData: правильний підпис приймається; змінене поле, чужий токен, прострочений auth_date — ні;
 *     номер із requestContact — лише підписаний і лише свого користувача.
 *  2. Сервер: /tg/ (CSP з frame-ancestors Telegram), вітрина з CRM (ціни, наявність, лише перевірені характеристики),
 *     замовлення з Mini App → джерело TELEGRAM, utm telegram_miniapp, діалог TELEGRAM, ціни з CRM; 401 без підпису;
 *     повтор — без дубля повідомлень; підтвердження + реквізити (лише з CRM) або «реквізити надішле менеджер»;
 *     клієнт прив'язується до Telegram лише за номером, який підтвердив Telegram; лист очікування.
 *  3. Статуси: підтверджено / відправлено (ТТН лише справжня) / отримано — по одному разу, «стоп» — не пишемо.
 *  4. Бот: /start — фото + одна кнопка web_app; старі кнопки ведуть у магазин; /catalog з кнопкою магазину;
 *     перша відповідь ШІ — з кнопкою, друга — ні; кнопка меню «🛍 Магазин» синхронізується й не валить старт.
 *  5. Браузер (Playwright, якщо встановлений): 390×844, світла й темна тема Telegram — вітрина, товар, кошик,
 *     оформлення, «Дякуємо» (скриншоти в crm-screens/miniapp/), замовлення справді створюється.
 *
 * Реальні Telegram / Нова Пошта / Meta НЕ викликаються (фейковий Api grammY).
 * УВАГА: очищає тестові записи (Telegram-користувачі 9912xxxx, телефони +38050777 12xx) у тестовій базі.
 *   npm run test:stage12
 */
import "./stage12.env.js"; // має бути першим
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Api, Bot } from "grammy";
import type { Update } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { RoutingChannelSender, TelegramCustomerSender } from "../src/infrastructure/channels/senders.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { MiniAppService } from "../src/application/use-cases/miniapp/MiniAppService.js";
import { CustomerOrderUpdates } from "../src/application/use-cases/orders/CustomerOrderUpdates.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";
import { syncBotCommands } from "../src/presentation/bot/shop-commands.js";
import { signWebAppData, verifiedContactPhone, verifyWebAppData } from "../src/shared/telegram-webapp.js";
import { customerOrderNo, groupCatalog, miniAppConfirmation, miniAppUrl, statusMessage } from "../src/domain/miniapp.js";
import { thermoClaimIssue } from "../src/domain/product-specs.js";
import { REQUISITES_BY_MANAGER } from "../src/domain/sales-playbook.js";
import { isSellable } from "../src/domain/stock.js";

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

const TOKEN = "123456789:STAGE12-test-token-AAAAAAAAAAAAAAAAAAAA";
const SHOP = "https://hub.example.com/tg/";
const ADMINS = [6967457696, 6194446543];
const U1 = 99120001;
const U2 = 99120002;
const U3 = 99120003;
const PH = (n: number) => `+38050777${String(1200 + n).padStart(4, "0")}`;
const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = "/home/user/Sofiya-Dulik/crm-screens/miniapp";

/** initData так, як його підписує Telegram. */
function initData(user: Record<string, unknown>, opts: { authDate?: number; token?: string; extra?: Record<string, string> } = {}): string {
  const fields: Record<string, string> = {
    auth_date: String(opts.authDate ?? Math.floor(Date.now() / 1000)),
    query_id: "AAH-test",
    user: JSON.stringify(user),
    ...(opts.extra ?? {}),
  };
  const hash = signWebAppData(fields, opts.token ?? TOKEN);
  return new URLSearchParams({ ...fields, hash }).toString();
}
function contactProof(userId: number, phone: string, token = TOKEN): string {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), contact: JSON.stringify({ user_id: userId, phone_number: phone.replace("+", ""), first_name: "Тест" }) };
  return new URLSearchParams({ ...fields, hash: signWebAppData(fields, token) }).toString();
}

/** Фейковий Api grammY: записує виклики, нічого не надсилає в мережу. */
type Call = { method: string; payload: Record<string, unknown> };
let messageSeq = 5000;
function fakeApi(calls: Call[], fail: string[] = []): Api {
  const api = new Api("123456:FAKE");
  api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (fail.includes(method)) throw new Error(`${method} failed (test)`);
    return { ok: true, result: method === "sendMessage" || method === "sendPhoto" ? { message_id: ++messageSeq, date: 0, chat: { id: 1, type: "private" } } : true } as never;
  });
  return api;
}
const webAppUrl = (p: Record<string, unknown> | undefined): string | null => {
  const kb = (p?.reply_markup as { inline_keyboard?: Array<Array<{ web_app?: { url: string } }>> } | undefined)?.inline_keyboard;
  return kb?.flat().find((b) => b.web_app)?.web_app?.url ?? null;
};
const waitFor = async (fn: () => Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

// ── 1. initData ───────────────────────────────────────────────
function initDataChecks() {
  console.log("\n— Підпис Telegram (initData)");
  const user = { id: U1, first_name: "Олена", last_name: "Коваль", language_code: "uk" };
  const good = initData(user);
  const ok = verifyWebAppData(good, TOKEN);
  assert(ok.ok && ok.value.user?.id === U1 && ok.value.fields.query_id === "AAH-test", "правильний підпис — приймається, користувач з initData", ok);
  const tampered = good.replace(encodeURIComponent(`"id":${U1}`), encodeURIComponent(`"id":${U2}`));
  assert(tampered !== good && !verifyWebAppData(tampered, TOKEN).ok, "змінене поле (інший id) — відхиляється");
  const wrongTok = verifyWebAppData(initData(user, { token: "987654321:OTHER-token-BBBBBBBBBBBBBBBBBBBBBBBB" }), TOKEN);
  assert(!wrongTok.ok && wrongTok.reason === "bad_hash", "підпис іншим ботом — bad_hash", wrongTok);
  const old = verifyWebAppData(initData(user, { authDate: Math.floor(Date.now() / 1000) - 25 * 3600 }), TOKEN);
  assert(!old.ok && old.reason === "expired", "auth_date старший за 24 год — expired", old);
  const fresh = verifyWebAppData(initData(user, { authDate: Math.floor(Date.now() / 1000) - 23 * 3600 }), TOKEN);
  assert(fresh.ok, "23 год — ще дійсний");
  assert(!verifyWebAppData("", TOKEN).ok && !verifyWebAppData("user=1&auth_date=1", TOKEN).ok, "порожній / без hash — відхиляється");
  assert(!verifyWebAppData(good, "").ok, "без токена бота — нічого не приймаємо");
  assert(verifiedContactPhone(contactProof(U1, PH(1)), TOKEN, U1) === PH(1).replace("+", ""), "номер із requestContact (підписаний, свій) — приймається");
  assert(verifiedContactPhone(contactProof(U2, PH(1)), TOKEN, U1) === null, "номер іншого користувача — ні");
  assert(verifiedContactPhone(contactProof(U1, PH(1)).replace("hash=", "hash=0"), TOKEN, U1) === null, "зіпсований підпис номера — ні");
  assert(miniAppUrl("https://npbot-production.up.railway.app/") === "https://npbot-production.up.railway.app/tg/" && miniAppUrl("http://x.y") === "" && miniAppUrl("") === "", "адреса Mini App — лише https PUBLIC_URL + /tg/");
}

async function main() {
  initDataChecks();

  const c = await buildContainer();
  const { prisma } = c;
  await c.bootstrapCatalog();
  await c.catalog.load();
  const cleanup = async () => {
    const convs = await prisma.conversation.findMany({ where: { channel: "TELEGRAM", externalThreadId: { in: [U1, U2, U3].map(String) } }, select: { id: true } });
    const ids = convs.map((x) => x.id);
    const orders = await prisma.order.findMany({ where: { OR: [{ externalId: { startsWith: "tg:9912" } }, { phone: { startsWith: "+38050777120" } }, { conversationId: { in: ids } }] }, select: { id: true } });
    const oids = orders.map((o) => o.id);
    await prisma.orderEvent.deleteMany({ where: { orderId: { in: oids } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: oids } } });
    await prisma.shipmentEvent.deleteMany({ where: { shipment: { orderId: { in: oids } } } }).catch(() => undefined);
    await prisma.shipment.deleteMany({ where: { orderId: { in: oids } } });
    await prisma.shipment.deleteMany({ where: { ttn: "20450000012345" } }); // залишок від перерваного прогону
    await prisma.stockMovement.deleteMany({ where: { orderId: { in: oids } } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { id: { in: oids } } });
    await prisma.message.deleteMany({ where: { conversationId: { in: ids } } });
    await prisma.replyDraft.deleteMany({ where: { conversationId: { in: ids } } }).catch(() => undefined);
    await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    await prisma.customer.deleteMany({ where: { phone: { startsWith: "+38050777120" } } });
    await prisma.waitlistEntry.deleteMany({ where: { tgChatId: { in: [U1, U2, U3].map((x) => BigInt(x)) } } });
    await prisma.product.deleteMany({ where: { sku: "s12-oos" } });
  };
  await cleanup();
  const reqBefore = await c.requisites.get();

  // Відправка клієнту — через справжній TelegramCustomerSender з фейковим Api.
  const calls: Call[] = [];
  const api = fakeApi(calls);
  const sender = new RoutingChannelSender({ TELEGRAM: new TelegramCustomerSender(() => api, () => SHOP) });
  const conversations = new ConversationService(prisma, sender);
  const adminDms: string[] = [];
  let payLinkOn = true;
  const miniApp = new MiniAppService({
    prisma,
    conversations,
    requisites: () => c.requisites.get(),
    // 18.12.2026: клієнту — лише посилання monobank (реквізити ФОП не надсилаються).
    paymentLink: async (o: { amountUah: number }) => (payLinkOn ? `https://pay.mbnk.biz/s12-${o.amountUah}` : null),
    admins: () => ({ send: async (t: string) => (adminDms.push(t), ADMINS.length) }),
    catalog: () => c.catalog.all,
    siteBase: () => "https://stanleybrand.com.ua/",
    publicUrl: () => "https://hub.example.com",
  });

  const http = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
    miniapp: { service: miniApp, botToken: () => TOKEN, waitlist: c.waitlist, siteBase: () => "https://stanleybrand.com.ua/", awaitAfterOrder: true },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Res = { status: number; json: any; body: string; headers: Record<string, unknown> };
  const call = async (method: string, url: string, body?: unknown): Promise<Res> => {
    const r = await http.inject({ method: method as "GET", url, headers: body !== undefined ? { "content-type": "application/json" } : {}, payload: body === undefined ? undefined : JSON.stringify(body) });
    let json: unknown = null;
    try { json = r.json(); } catch { json = null; }
    return { status: r.statusCode, json, body: r.body, headers: r.headers as Record<string, unknown> };
  };

  // ── 2. Сторінка й вітрина ────────────────────────────────────
  console.log("\n— Сторінка /tg/ і вітрина");
  const pageRes = await call("GET", "/tg/");
  const csp = String(pageRes.headers["content-security-policy"] ?? "");
  assert(pageRes.status === 200 && pageRes.body.includes("https://telegram.org/js/telegram-web-app.js") && pageRes.body.includes('src="app.js"'), "/tg/ віддає Mini App з telegram-web-app.js");
  assert(/frame-ancestors[^;]*web\.telegram\.org/.test(csp) && /script-src 'self' https:\/\/telegram\.org/.test(csp) && !pageRes.headers["x-frame-options"], "CSP: скрипт Telegram дозволено, вбудовування — лише Telegram (без X-Frame-Options)", { csp, xfo: pageRes.headers["x-frame-options"] });
  assert((await call("GET", "/tg")).status === 302, "/tg → /tg/");
  assert((await call("GET", "/tg/app.js")).status === 200 && (await call("GET", "/tg/app.css")).status === 200 && (await call("GET", "/tg/secret.env")).status === 404, "лише app.js / app.css; інші файли — 404");
  const js = readFileSync(resolve(ROOT, "public/tg/app.js"), "utf8");
  assert(!/onerror=|onclick=|on\w+="/.test(js.replace(/addEventListener/g, "")) && !/innerHTML\s*=\s*[^;]*tg\.initData\b/.test(js), "без inline-обробників (CSP) і без initData у розмітці");
  assert(/requestContact/.test(js) && /MainButton/.test(js) && /BackButton/.test(js) && /HapticFeedback/.test(js) && /themeParams/.test(js) && /expand\(\)/.test(js), "Mini App: MainButton, BackButton, вібровідгук, тема Telegram, expand, requestContact");

  const cat = await call("GET", "/api/tg/miniapp/catalog");
  const models = (cat.json?.models ?? []) as ReturnType<typeof groupCatalog>;
  const dbProducts = await prisma.product.findMany({ where: { isActive: true } });
  const priceOf = new Map(dbProducts.map((p) => [p.sku, p]));
  const allColors = models.flatMap((m) => m.colors);
  assert(cat.status === 200 && models.length >= 3 && allColors.length >= 10, "вітрина: моделі з кольорами з каталогу CRM", { models: models.length, colors: allColors.length });
  // Етап 13: наявність — одне правило isSellable (прапорець + вільний залишок), як на сайті й у ШІ.
  assert(allColors.every((x) => { const p = priceOf.get(x.sku); return p?.price === x.price && !!p && isSellable(p) === x.inStock; }), "ціни й наявність — з CRM (Товари)",
    allColors.filter((x) => { const p = priceOf.get(x.sku); return !(p?.price === x.price && !!p && isSellable(p) === x.inStock); }).map((x) => ({ sku: x.sku, price: x.price, inStock: x.inStock, db: priceOf.get(x.sku) && { price: priceOf.get(x.sku)!.price, f: priceOf.get(x.sku)!.inStock, q: priceOf.get(x.sku)!.stockQty, r: priceOf.get(x.sku)!.reservedQty } })).slice(0, 5));
  assert(allColors.every((x) => !x.oldPrice || priceOf.get(x.sku)?.oldPriceVerified === true), "закреслена ціна — лише підтверджена власником");
  assert(models.every((m) => !thermoClaimIssue(m.specs.map((s) => `${s.label} ${s.value}`).join(". ") + ". " + m.desc, { name: m.title, volume: m.title })), "характеристики й опис — лише перевірені цифри (product-specs)");
  assert(allColors.every((x) => x.images.every((u) => u.startsWith("https://stanleybrand.com.ua/"))), "фото — https-адреси сайту");
  assert(cat.json.terms?.prepay === 200 && cat.json.terms?.npCodFeeFixed === 20 && cat.json.terms?.npCodFeePercent === 2, "умови з shop-rules: передоплата 200, комісія НП 20 + 2%");
  const hidden = dbProducts[0]!;
  await prisma.product.update({ where: { id: hidden.id }, data: { isActive: false } });
  await c.catalog.load();
  assert(!(await call("GET", "/api/tg/miniapp/catalog")).json.models.some((m: { colors: Array<{ sku: string }> }) => m.colors.some((x) => x.sku === hidden.sku)), "прихований у CRM товар не показується");
  await prisma.product.update({ where: { id: hidden.id }, data: { isActive: true } });
  await c.catalog.load();

  // ── Замовлення ──────────────────────────────────────────────
  console.log("\n— Замовлення з Mini App");
  const pick = dbProducts.filter((p) => p.inStock && p.price > 0).sort((a, b) => a.sku.localeCompare(b.sku))[0]!;
  const orderBody = (id: string, phone: string, extra: Record<string, unknown> = {}) => ({
    order: {
      id,
      mode: "order",
      items: [{ id: pick.sku, color: pick.color, qty: 2, name: pick.name, price: 1 }], // ціну з тіла сервер ігнорує
      contact: { phone },
      shipping: { method: "np-branch", firstName: "Олена", lastName: "Коваль", city: "Одеса", locker: "Відділення №5" },
      payment: "cod",
      lang: "uk",
      total: 2,
    },
    np: { warehouseNumber: "5", warehouseText: "Відділення №5" },
    ...extra,
  });
  const u1 = { id: U1, first_name: "Олена", last_name: "Коваль", username: "olena_test", language_code: "uk" };

  const noAuth = await call("POST", "/api/tg/miniapp/order", orderBody("TG-NOAUTH", PH(1), { initData: "" }));
  const bad = await call("POST", "/api/tg/miniapp/order", orderBody("TG-BAD", PH(1), { initData: initData(u1).replace("hash=", "hash=1") }));
  const expired = await call("POST", "/api/tg/miniapp/order", orderBody("TG-OLD", PH(1), { initData: initData(u1, { authDate: Math.floor(Date.now() / 1000) - 3 * 86400 }) }));
  assert(noAuth.status === 401 && bad.status === 401 && expired.status === 401 && /застаріла/.test(expired.json.error), "без підпису / зіпсований / прострочений — 401, замовлення не створюється", [noAuth.status, bad.status, expired.status]);
  assert((await prisma.order.count({ where: { externalId: { startsWith: `tg:${U1}:` } } })) === 0, "у базі нічого не з'явилось");

  await c.requisites.set("ФОП Тестовий Т.Т.\nIBAN UA00 0000 0000 0000 0000 0000 000", "stage12-test");
  calls.length = 0;
  const r1 = await call("POST", "/api/tg/miniapp/order", orderBody("TG-A1", PH(1), { initData: initData(u1, { extra: { start_param: "ig_bio" } }), contact: contactProof(U1, PH(1)) }));
  const o1 = await prisma.order.findFirst({ where: { externalId: `tg:${U1}:TG-A1` }, include: { items: true, conversation: true, customer: true } });
  assert(r1.status === 201 && r1.json.ok && o1?.number === r1.json.number, "підписане замовлення — 201, номер", r1.json);
  assert(o1?.source === "TELEGRAM" && (o1.utm as Record<string, string>)?.source === "telegram_miniapp" && (o1.utm as Record<string, string>)?.campaign === "ig_bio" && o1.landing === "/tg/", "джерело TELEGRAM, utm telegram_miniapp (+ start_param), сторінка /tg/", { source: o1?.source, utm: o1?.utm, landing: o1?.landing });
  assert(o1?.items[0]?.unitPrice === pick.price && o1.total === pick.price * 2, "ціна — з CRM, а не з тіла запиту", { unit: o1?.items[0]?.unitPrice, crm: pick.price });
  assert(o1?.paymentType === "COD" && o1.prepayRequired === 200, "наложка з передоплатою 200 (shop-rules)");
  assert(o1?.conversation?.channel === "TELEGRAM" && o1.conversation.externalThreadId === String(U1) && /Олена Коваль @olena_test/.test(o1.conversation.title ?? ""), "замовлення прив'язане до діалогу TELEGRAM цього користувача", o1?.conversation);
  assert(o1?.customer?.tgUserId === BigInt(U1), "номер підтвердив Telegram → клієнт прив'язаний до Telegram (для /order)", o1?.customer?.tgUserId);
  const dms = calls.filter((x) => x.method === "sendMessage" && x.payload.chat_id === U1).map((x) => String(x.payload.text));
  assert(dms.length === 2 && dms[0]!.includes(`Ваше замовлення №${o1!.number.replace(/\D/g, "")} прийнято`) && !dms[0]!.includes(o1!.number) && /передоплата 200 ₴ карткою онлайн/.test(dms[0]!) && !/ФОП/.test(dms[0]!), "бот написав клієнту підтвердження з товарами й умовами", dms);
  assert(/https:\/\/pay\.mbnk\.biz\/s12-200/.test(dms[1] ?? "") && /Оплатити 200 грн карткою онлайн/.test(dms[1] ?? "") && !/ФОП|IBAN/.test(dms[1] ?? ""), "оплата — посилання monobank на передоплату 200 (реквізити ФОП не надсилаються, хоч і задані в CRM)", dms[1]);
  assert(calls.every((x) => !("chat_id" in x.payload) || Number(x.payload.chat_id) > 0), "лише особисті чати — жодної групи");
  assert(!!(await prisma.conversation.findFirst({ where: { channel: "TELEGRAM", externalThreadId: String(U1), requisitesSentAt: { not: null } } })), "діалог позначено «посилання на оплату надіслано»");
  assert((await prisma.message.count({ where: { conversation: { externalThreadId: String(U1) }, direction: "OUT", author: "bot" } })) === 2, "повідомлення видно в CRM «Діалоги» (автор — бот магазину)");
  assert(adminDms.length === 1 && adminDms[0]!.includes(o1!.number) && adminDms[0]!.includes("/crm#order-"), "адмінам в особисті — нове замовлення з Telegram-магазину", adminDms);

  calls.length = 0;
  const again = await call("POST", "/api/tg/miniapp/order", orderBody("TG-A1", PH(1), { initData: initData(u1) }));
  assert(again.status === 200 && again.json.duplicate === true && calls.length === 0 && adminDms.length === 1, "повтор того самого замовлення — без дубля й без повторних повідомлень", { status: again.status, calls: calls.length });

  // Чужий номер без підтвердження Telegram — клієнт НЕ прив'язується (щоб не відкрити чужі замовлення в /order).
  await c.requisites.set("", "stage12-test");
  payLinkOn = false;
  calls.length = 0;
  const u2 = { id: U2, first_name: "Ігор", language_code: "ru" };
  const r2 = await call("POST", "/api/tg/miniapp/order", { ...orderBody("TG-B1", PH(2), { initData: initData(u2) }), order: { ...orderBody("TG-B1", PH(2)).order, payment: "prepaid", lang: "ru" } });
  const o2 = await prisma.order.findFirst({ where: { externalId: `tg:${U2}:TG-B1` }, include: { customer: true } });
  assert(r2.status === 201 && o2?.paymentType === "PREPAID" && o2.prepayRequired === 0, "повна оплата карткою — без передоплати");
  assert(o2?.customer?.tgUserId === null && o2.conversationId !== null, "номер не підтверджено Telegram → клієнт не прив'язаний, лише діалог", o2?.customer);
  const dms2 = calls.filter((x) => x.method === "sendMessage").map((x) => String(x.payload.text));
  assert(/Спасибо! Ваш заказ №\d+ принят/.test(dms2[0] ?? "") && /Полная оплата/.test(dms2[0] ?? ""), "мова — з Telegram (ru)", dms2[0]);
  assert(dms2[1] === REQUISITES_BY_MANAGER && adminDms.at(-1)!.includes("Посилання на оплату monobank не створилось"), "посилання не створилось → «посилання надішле менеджер» + адмінам підказка", { dm: dms2[1], admin: adminDms.at(-1) });
  const foreign = await call("POST", "/api/tg/miniapp/order", orderBody("TG-B2", PH(1), { initData: initData(u2), contact: contactProof(U1, PH(1)) }));
  const cust1 = await prisma.customer.findUnique({ where: { phone: PH(1) } });
  assert(foreign.status === 201 && cust1?.tgUserId === BigInt(U1), "чужий номер (+ чужий підтверджений контакт) не перепривʼязує клієнта", cust1?.tgUserId);

  // Лист очікування
  await prisma.product.create({ data: { sku: "s12-oos", name: "Stanley Test 40oz · Mint", model: "Test", volume: "40oz", color: "Mint", price: 2200, inStock: false, isActive: true } });
  const wl = await call("POST", "/api/tg/miniapp/waitlist", { initData: initData(u1), sku: "s12-oos" });
  const wlEntry = await prisma.waitlistEntry.findFirst({ where: { sku: "s12-oos", tgChatId: BigInt(U1) } });
  assert(wl.status === 200 && wl.json.ok && wlEntry?.source === "bot", "«Повідомити, коли з'явиться» → запис із Telegram-чатом користувача", wl.json);
  assert((await call("POST", "/api/tg/miniapp/waitlist", { initData: "x", sku: "s12-oos" })).status === 401, "лист очікування без підпису — 401");

  // ── 3. Статуси ──────────────────────────────────────────────
  console.log("\n— Повідомлення клієнту про статус");
  const updates = new CustomerOrderUpdates({ prisma, conversations, realTtn: () => true });
  calls.length = 0;
  assert((await updates.onStatus(o1!.id, "CONFIRMED")) === "sent", "підтверджено → повідомлення");
  assert((await updates.onStatus(o1!.id, "CONFIRMED")) === "duplicate", "повтор статусу — не дублюється");
  await prisma.shipment.create({ data: { orderId: o1!.id, idempotencyKey: `s12:${o1!.id}`, ttn: "20450000012345", recipientName: "Коваль Олена", recipientPhone: PH(1), cityName: "Одеса", cityRef: "x", warehouseType: "BRANCH", cost: 1000, weightKg: 1, description: "test", paymentMethod: "CASH", payerType: "RECIPIENT", rawNpResponse: {} } as never });
  assert((await updates.onStatus(o1!.id, "SHIPPED")) === "sent", "відправлено → повідомлення");
  assert((await updates.onStatus(o1!.id, "DELIVERED")) === "sent" && (await updates.onStatus(o1!.id, "NEW")) === "skipped", "отримано → повідомлення; інші статуси — ні");
  const st = calls.filter((x) => x.method === "sendMessage").map((x) => String(x.payload.text));
  assert(st.length === 3 && /підтверджено/.test(st[0]!) && /20450000012345/.test(st[1]!) && /отримано/.test(st[2]!), "тексти: підтверджено / відправлено з ТТН / отримано", st);
  // Рев'ю 18.12.2026: ТТН видалили й створили нову — клієнт отримує новий номер (раз на кожну ТТН).
  assert((await updates.onStatus(o1!.id, "SHIPPED")) === "duplicate", "та сама ТТН — вдруге не пишемо");
  const sh1 = await prisma.shipment.findFirstOrThrow({ where: { orderId: o1!.id } });
  await prisma.shipment.update({ where: { id: sh1.id }, data: { status: "CANCELLED", deletedAt: new Date() } });
  const { id: _sid, createdAt: _ca, updatedAt: _ua, ...shCopy } = sh1;
  await prisma.shipment.create({ data: { ...shCopy, idempotencyKey: `s12b:${o1!.id}`, ttn: "20450000067890", status: "CREATED" } as never });
  calls.length = 0;
  assert((await updates.onStatus(o1!.id, "SHIPPED")) === "sent" && /20450000067890/.test(String(calls[0]?.payload.text)), "нова ТТН — клієнту новий номер", calls[0]?.payload.text);
  const mockTtn = new CustomerOrderUpdates({ prisma, conversations, realTtn: () => false });
  await prisma.orderEvent.deleteMany({ where: { orderId: o1!.id, type: { startsWith: "customer_dm:shipped" } } });
  calls.length = 0;
  await mockTtn.onStatus(o1!.id, "SHIPPED");
  assert(calls.length === 1 && !/2045/.test(String(calls[0]!.payload.text)), "Нова Пошта в тестовому режимі — номер ТТН клієнту не надсилаємо", calls[0]?.payload.text);
  // 24.12.2026 (SB-1028): «🗑 Видалити ТТН» ставить лише status = CANCELLED (deletedAt = null). Статус «Відправлено»
  // вручну після цього — клієнт НЕ отримує номер видаленої ТТН.
  await prisma.shipment.updateMany({ where: { orderId: o1!.id, ttn: "20450000067890" }, data: { status: "CANCELLED" } });
  await prisma.orderEvent.deleteMany({ where: { orderId: o1!.id, type: { startsWith: "customer_dm:shipped" } } });
  calls.length = 0;
  const afterDelete = await updates.onStatus(o1!.id, "SHIPPED");
  assert(afterDelete === "sent" && calls.length === 1 && !/2045/.test(String(calls[0]!.payload.text)), "ТТН видалено (CANCELLED) → «відправлено» без номера видаленої ТТН", calls[0]?.payload.text);
  assert((await prisma.orderEvent.count({ where: { orderId: o1!.id, type: "customer_dm:shipped" } })) === 1 && (await prisma.orderEvent.count({ where: { orderId: o1!.id, type: { startsWith: "customer_dm:shipped:" } } })) === 0, "подія «відправлено» без номера видаленої ТТН");
  const listed = (await c.orderService.list({ q: o1!.number })).items.find((x) => x.id === o1!.id);
  assert(!!listed && listed.shipments.length === 0, "список CRM / CSV: видалена ТТН не показується як ТТН замовлення", listed?.shipments);
  const full = await c.orderService.get(o1!.id);
  assert(!!full && full.shipments.some((x) => x.status === "CANCELLED"), "картка замовлення: видалена ТТН лишається в історії");
  const refreshed = await c.syncOrderStatuses.refreshOrder(o1!.id, "test");
  assert(refreshed.status === null && refreshed.changed === false, "«Оновити статус»: видалену ТТН не перевіряємо в НП і не вважаємо посилкою", refreshed);
  await prisma.conversation.update({ where: { id: o2!.conversationId! }, data: { optOut: true } });
  assert((await updates.onStatus(o2!.id, "CONFIRMED")) === "skipped", "клієнт написав «стоп» — не пишемо");
  const site = await prisma.order.create({ data: { number: "S12-SITE", source: "SITE", firstName: "А", lastName: "Б", phone: PH(9), cityName: "Київ", subtotal: 1, total: 1 } });
  assert((await updates.onStatus(site.id, "CONFIRMED")) === "skipped", "замовлення не з Telegram — не пишемо");
  await prisma.order.delete({ where: { id: site.id } });
  // Через сервіс замовлень контейнера (зміна статусу в CRM): подія один раз, навіть якщо статус ставлять двічі.
  await c.orderService.update(o1!.id, { status: "CANCELLED", cancelReason: "  Купив в іншому місці " }, "test");
  const cx = await prisma.orderEvent.findFirst({ where: { orderId: o1!.id, type: "status_changed" }, orderBy: { id: "desc" } });
  assert((cx?.payload as { to?: string; reason?: string } | null)?.reason === "Купив в іншому місці" && (cx?.payload as { to?: string }).to === "CANCELLED", "скасування з причиною — причина в історії замовлення", cx?.payload);
  const fresh = await call("POST", "/api/tg/miniapp/order", orderBody("TG-A2", PH(1), { initData: initData(u1) }));
  const o3 = await prisma.order.findFirstOrThrow({ where: { number: fresh.json.number } });
  await c.orderService.update(o3.id, { status: "CONFIRMED" }, "test");
  await c.orderService.update(o3.id, { status: "NEW" }, "test");
  await c.orderService.update(o3.id, { status: "CONFIRMED" }, "test");
  const got = await waitFor(async () => (await prisma.orderEvent.count({ where: { orderId: o3.id, type: "customer_dm:confirmed" } })) === 1);
  await new Promise((r) => setTimeout(r, 200));
  assert(got && (await prisma.orderEvent.count({ where: { orderId: o3.id, type: "customer_dm:confirmed" } })) === 1, "CRM: «Підтверджено» двічі → клієнту одне повідомлення (через хуки статусу)");

  // ── 4. Бот ──────────────────────────────────────────────────
  console.log("\n— Бот: привітання, кнопка магазину, меню");
  const botCalls: Call[] = [];
  const bot = new Bot("123456:TEST-TOKEN", {
    botInfo: { id: 42, is_bot: true, first_name: "Stan", username: "StanSmayBot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    botCalls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: { message_id: 700 + botCalls.length, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  registerHandlers(bot, {
    ingest: { execute: async () => ({ ok: true, value: null }) } as never,
    createTtn: null as never, draftRepo: null as never, np: c.np, createTtnForOrder: null as never,
    orderChats: [], adminIds: ADMINS, chats: c.telegramChats,
    customerChat: { execute: async () => ({ ok: true }) } as never,
    shop: { queries: c.shopQueries, siteUrl: () => "https://stanleybrand.com.ua", shopUrl: () => SHOP },
  });
  let uid = 1;
  const send = (fromId: number, text: string) =>
    bot.handleUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: "Клієнт", language_code: "uk" }, text, ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}) } } as unknown as Update);
  await send(U3, "/start");
  const start = botCalls.find((x) => x.method === "sendPhoto");
  assert(!!start && start.payload.photo === `${SHOP}hero.jpg` && webAppUrl(start.payload) === SHOP, "/start — фото й кнопка web_app «Відкрити магазин»", start?.payload);
  const kb = (start?.payload.reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard;
  assert(kb.length === 1 && kb[0]!.length === 1, "одна кнопка замість п'яти");
  assert(/Оригінальні Stanley/.test(String(start?.payload.caption)) && /Просто напишіть — відповімо/.test(String(start?.payload.caption)) && String(start?.payload.caption).length < 300, "короткий підпис: оригінал, Одеса 1–2 дні, «просто напишіть»", start?.payload.caption);
  botCalls.length = 0;
  await bot.handleUpdate({ update_id: uid++, callback_query: { id: "cb1", chat_instance: "x", from: { id: U3, is_bot: false, first_name: "К" }, data: "shop:colors", message: { message_id: 5, date: 0, chat: { id: U3, type: "private" } } } } as unknown as Update);
  assert(webAppUrl(botCalls.find((x) => x.method === "sendMessage")?.payload) === SHOP, "стара кнопка «Кольори і ціни» тепер веде в магазин");
  botCalls.length = 0;
  await send(U3, "/catalog");
  assert(webAppUrl(botCalls.find((x) => x.method === "sendMessage")?.payload) === SHOP, "/catalog — з кнопкою магазину");
  botCalls.length = 0;
  await send(ADMINS[0]!, "/client");
  assert(botCalls.some((x) => x.method === "sendPhoto" && webAppUrl(x.payload) === SHOP), "/client (адмін) — те саме привітання клієнта");
  await send(ADMINS[0]!, "/admin");
  // Фото не відкрилось (напр. сайт недоступний) — текст із тією ж кнопкою.
  const bot2 = new Bot("123456:TEST-TOKEN", { botInfo: { id: 42, is_bot: true, first_name: "Stan", username: "StanSmayBot" } as never });
  const calls2: Call[] = [];
  bot2.api.config.use(async (_p, method, payload) => {
    calls2.push({ method, payload: payload as Record<string, unknown> });
    if (method === "sendPhoto") throw new Error("Bad Request: wrong file");
    return { ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  registerHandlers(bot2, { ingest: null as never, createTtn: null as never, draftRepo: null as never, np: c.np, createTtnForOrder: null as never, orderChats: [], adminIds: ADMINS, shop: { queries: c.shopQueries, siteUrl: () => "https://stanleybrand.com.ua", shopUrl: () => SHOP } });
  await bot2.handleUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: U3, type: "private" }, from: { id: U3, is_bot: false, first_name: "К" }, text: "/start", entities: [{ type: "bot_command", offset: 0, length: 6 }] } } as unknown as Update);
  assert(calls2.some((x) => x.method === "sendMessage" && webAppUrl(x.payload) === SHOP), "фото не надіслалось — привітання текстом з тією ж кнопкою");

  // Перша відповідь ШІ — з кнопкою магазину, наступні — без.
  calls.length = 0;
  const conv3 = await conversations.ensure("TELEGRAM", String(U3), "Клієнт");
  await conversations.sendToCustomer(conv3, "ai", "Вітаю💖 Які кольори вас цікавлять?");
  await conversations.sendToCustomer(conv3, "ai", "Рожевий є в наявності 🤍");
  const aiMsgs = calls.filter((x) => x.method === "sendMessage");
  assert(webAppUrl(aiMsgs[0]?.payload) === SHOP && webAppUrl(aiMsgs[1]?.payload) === null, "перша відповідь ШІ — з кнопкою «Відкрити магазин», друга — без", aiMsgs.map((x) => !!webAppUrl(x.payload)));
  const conv4 = await conversations.ensure("TELEGRAM", String(U2) + "0", "Інший");
  calls.length = 0;
  await conversations.sendToCustomer(conv4, "manager:owner", "Добрий день!");
  assert(webAppUrl(calls[0]?.payload) === null, "відповідь менеджера — без кнопки");
  await prisma.message.deleteMany({ where: { conversationId: conv4.id } });
  await prisma.conversation.delete({ where: { id: conv4.id } });

  // Кнопка меню
  const menuCalls: Call[] = [];
  const n = await syncBotCommands(fakeApi(menuCalls), [], { menuUrl: SHOP });
  const menu = menuCalls.find((x) => x.method === "setChatMenuButton");
  const mb = menu?.payload.menu_button as { type: string; text: string; web_app: { url: string } } | undefined;
  assert(mb?.type === "web_app" && mb.text === "🛍 Магазин" && mb.web_app.url === SHOP && n === 6, "кнопка меню «🛍 Магазин» → Mini App", { mb, n });
  const failCalls: Call[] = [];
  const n2 = await syncBotCommands(fakeApi(failCalls, ["setChatMenuButton"]), [], { menuUrl: SHOP });
  assert(n2 === 5, "помилка кнопки меню не зупиняє налаштування команд");
  // 18.12.2026: адмінам — без «🛍 Магазин» і без команд покупця.
  const admCalls: Call[] = [];
  await syncBotCommands(fakeApi(admCalls), [777000111], { menuUrl: SHOP });
  const admMenu = admCalls.find((x) => x.method === "setChatMenuButton" && x.payload.chat_id === 777000111);
  const admCmds = admCalls.find((x) => x.method === "setMyCommands" && (x.payload.scope as { chat_id?: number } | undefined)?.chat_id === 777000111);
  const names = ((admCmds?.payload.commands ?? []) as Array<{ command: string }>).map((c) => c.command);
  assert((admMenu?.payload.menu_button as { type?: string } | undefined)?.type === "commands" && !names.includes("catalog") && !names.includes("start") && names.includes("stats"),
    "адмін: кнопка меню — команди (без «Магазин»), у списку немає /start /catalog, є /stats", { menu: admMenu?.payload, names });
  const noUrl: Call[] = [];
  await syncBotCommands(fakeApi(noUrl), [], { menuUrl: "" });
  assert(!noUrl.some((x) => x.method === "setChatMenuButton"), "без https-адреси кнопку меню не чіпаємо");

  // Тексти (чисті функції)
  const conf = miniAppConfirmation({ number: "SB-1", paymentType: "COD", total: 4400, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false, cityName: "Київ", warehouseText: "Відділення №1", warehouseNumber: "1", courierAddress: null, deliveryType: "NP_BRANCH", items: [{ name: "Stanley Quencher 40oz", color: "Rose", qty: 2, unitPrice: 2200 }] }, "uk");
  assert(/Разом: 4 400 ₴/.test(conf) && /решту 4 200 ₴/.test(conf) && /~104 ₴/.test(conf) && /Відправка з Одеси 1–2 дні/.test(conf), "підтвердження: сума, наложка, комісія НП 20 + 2%, відправка", conf);
  assert(customerOrderNo("SB-1013") === "№1013" && customerOrderNo("1013") === "№1013" && customerOrderNo("") === "", "клієнту — «№1013», не службовий «SB-1013»");
  assert(!/SB-/.test(conf) && /Ваше замовлення №1 прийнято/.test(conf), "підтвердження без «SB-»", conf);
  assert(["confirmed", "shipped", "delivered"].every((k) => !/SB-/.test(statusMessage(k as "confirmed", "SB-1013", "2045", "uk")) && statusMessage(k as "confirmed", "SB-1013", "2045", "uk").includes("№1013")), "статуси клієнту — «№1013»");
  assert(statusMessage("shipped", "SB-1", null, "en").indexOf("Tracking") === -1 && /Tracking number: 2045/.test(statusMessage("shipped", "SB-1", "2045", "en")), "статус «відправлено»: ТТН лише коли є");

  await browserChecks(http, miniApp);

  await c.requisites.set(reqBefore, "stage12-test");
  await cleanup();
  await http.close();
  await c.redis.quit().catch(() => undefined);
}

// ── 5. Браузер ────────────────────────────────────────────────
function findPlaywright(): string | null {
  const req = createRequire(import.meta.url);
  const paths = [ROOT, process.env.PLAYWRIGHT_MODULE_PATH, "/opt/node-tools/node_modules", "/usr/local/lib/node_modules", "/usr/lib/node_modules"].filter(Boolean) as string[];
  try { return req.resolve("playwright", { paths }); } catch { return null; }
}

const THEMES = {
  light: { bg_color: "#ffffff", text_color: "#000000", hint_color: "#8e8e93", link_color: "#2481cc", button_color: "#2481cc", button_text_color: "#ffffff", secondary_bg_color: "#efeff4", section_bg_color: "#ffffff", section_separator_color: "#e0e0e5", destructive_text_color: "#e53935" },
  dark: { bg_color: "#1c1c1d", text_color: "#ffffff", hint_color: "#98989e", link_color: "#3e88f7", button_color: "#3e88f7", button_text_color: "#ffffff", secondary_bg_color: "#000000", section_bg_color: "#2c2c2e", section_separator_color: "#3d3d3f", destructive_text_color: "#eb5545" },
};

/** Заглушка telegram-web-app.js: initData підписаний тестовим токеном, MainButton малюється як у Telegram. */
function telegramMock(scheme: "light" | "dark", init: string, user: Record<string, unknown>): string {
  return `(function(){
    var handlers=[], backHandlers=[], visible=false;
    function bar(){ return document.getElementById("mainbar"); }
    var MainButton={ text:"", isVisible:false,
      setParams:function(p){ if(p.text!=null) this.text=p.text; if(p.is_visible!=null) visible=p.is_visible; var b=bar(); if(b){ b.hidden=!visible; var btn=document.getElementById("mainbtn"); btn.textContent=this.text; btn.disabled=p.is_active===false; btn.onclick=function(){ handlers.forEach(function(h){h();}); }; } return this; },
      show:function(){ visible=true; var b=bar(); if(b) b.hidden=false; return this; }, hide:function(){ visible=false; var b=bar(); if(b) b.hidden=true; return this; },
      onClick:function(h){ handlers.push(h); return this; }, showProgress:function(){ return this; }, hideProgress:function(){ return this; } };
    window.__tg = { sent: [], back: function(){ backHandlers.forEach(function(h){h();}); } };
    window.Telegram = { WebApp: {
      initData: ${JSON.stringify(init)}, initDataUnsafe: { user: ${JSON.stringify(user)}, auth_date: 0 },
      colorScheme: ${JSON.stringify(scheme)}, themeParams: ${JSON.stringify(THEMES[scheme])}, version: "8.0", platform: "ios",
      ready:function(){}, expand:function(){}, close:function(){ window.__tg.closed=true; }, disableVerticalSwipes:function(){},
      setHeaderColor:function(){}, setBackgroundColor:function(){}, onEvent:function(){},
      MainButton: MainButton,
      BackButton: { show:function(){ window.__tg.backVisible=true; }, hide:function(){ window.__tg.backVisible=false; }, onClick:function(h){ backHandlers.push(h); } },
      HapticFeedback: { impactOccurred:function(){}, notificationOccurred:function(){}, selectionChanged:function(){} },
      requestContact:function(cb){ cb(false); }
    } };
  })();`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function browserChecks(http: any, miniApp: MiniAppService) {
  console.log("\n— Браузер: Mini App 390×844, світла й темна тема Telegram");
  void miniApp;
  const pw = findPlaywright();
  if (!pw) {
    console.log("⚠️  Playwright не встановлено — браузерну частину пропущено.");
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = createRequire(import.meta.url)(pw) as any;
  await http.listen({ host: "127.0.0.1", port: 0 });
  const base = `http://127.0.0.1:${http.server.address().port}`;
  mkdirSync(SHOTS, { recursive: true });
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    assert(false, "Chromium для Playwright запускається", String(e).slice(0, 300));
    return;
  }
  const { PrismaClient } = await import("@prisma/client");
  void PrismaClient;
  try {
    for (const scheme of ["light", "dark"] as const) {
      const user = { id: U3, first_name: "Олена", last_name: "Коваль", language_code: "uk" };
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e: Error) => errors.push(String(e)));
      page.on("console", (m: { type: () => string; text: () => string }) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
      await page.route("https://telegram.org/js/telegram-web-app.js", (route: { fulfill: (o: unknown) => unknown }) =>
        route.fulfill({ status: 200, contentType: "application/javascript", body: telegramMock(scheme, initData(user), user) }),
      );
      await page.goto(`${base}/tg/`, { waitUntil: "networkidle" });
      await page.waitForSelector(".card");
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/${scheme}-1-catalog.png` });
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert(scheme === "light" ? bg === "rgb(239, 239, 244)" : bg === "rgb(0, 0, 0)", `${scheme}: кольори з теми Telegram`, bg);

      await page.click(".card:not(.card--out)");
      await page.waitForSelector(".price");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/${scheme}-2-product.png` });
      const buyText = await page.textContent("#mainbtn");
      assert(/^Купити · /.test(buyText ?? "") && (await page.evaluate(() => (window as unknown as { __tg: { backVisible: boolean } }).__tg.backVisible)), `${scheme}: головна кнопка «Купити · ціна» і «Назад»`, buyText);
      await page.click("#mainbtn");
      await page.waitForSelector(".total");
      assert((await page.$("#f_phone")) === null && /^Оформити · /.test((await page.textContent("#mainbtn")) ?? ""), `${scheme}: кошик — «Оформити · сума» (одне натискання — один крок)`);
      await page.screenshot({ path: `${SHOTS}/${scheme}-3-cart.png` });
      await page.click("#mainbtn");
      await page.waitForSelector("#f_phone");
      assert((await page.inputValue("#f_firstName")) === "Олена" && (await page.inputValue("#f_lastName")) === "Коваль", `${scheme}: ім'я й прізвище — з Telegram`);
      await page.fill("#f_phone", PH(5));
      await page.fill("#f_city", "Київ");
      await page.waitForTimeout(500);
      const sug = await page.$("#citySug button");
      if (sug) await sug.click();
      await page.waitForSelector("#f_whText");
      await page.fill("#f_whText", "Відділення №1");
      await page.waitForTimeout(300);
      await page.evaluate(() => { const b = document.getElementById("whSug"); if (b) b.hidden = true; });
      await page.screenshot({ path: `${SHOTS}/${scheme}-4-checkout.png`, fullPage: true });
      await page.click("#mainbtn");
      await page.waitForSelector(".done", { timeout: 8000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/${scheme}-5-success.png` });
      const num = (await page.textContent(".num"))?.trim() ?? "";
      assert(/^[A-Z]+-\d+/.test(num), `${scheme}: «Дякуємо» з номером замовлення`, num);
      assert(errors.length === 0, `${scheme}: без помилок у консолі`, errors);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}

main()
  .catch((e) => {
    failed++;
    console.error("❌ stage12 crashed:", e);
  })
  .finally(async () => {
    await closePrisma().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    console.log(`\n${failed ? "❌" : "✅"} stage12: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
