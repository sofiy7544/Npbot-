/**
 * 26.12.2026 — покупець із сайту (лише локальна тестова БД!):
 *   - будинок у полі «Відділення» не стає номером відділення;
 *   - Mono не відповів → payRetry, адмінам одне повідомлення, повторне посилання за міткою;
 *   - повторне надсилання того самого замовлення: мітка й посилання — лише тому, чий телефон збігся;
 *   - мітка → замовлення прив'язується до Telegram; чужий діалог не забираємо;
 *   - ttnRequest у списку й картці замовлення; порожній токен Mono не видаляє чинний.
 * Запуск: npm run test:site-buyer
 */
import "./stage12.env.js"; // має бути першим
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { CustomerOrders } from "../src/application/use-cases/bot/CustomerOrders.js";
import { siteOrderToken } from "../src/domain/site-order-token.js";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) { passed++; console.log("✅", name); } else { failed++; console.error("❌", name, JSON.stringify(extra ?? "", (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 600)); }
};
const PHONE = "+380670000071", OTHER = "+380670000072", SKU = "sb-test-40", TG1 = 99130001, TG2 = 99130002;
const run = `SBT-${Date.now().toString(36)}`;

async function main() {
  const c = await buildContainer();
  const { prisma } = c;
  const cleanup = async () => {
    const orders = await prisma.order.findMany({ where: { phone: { in: [PHONE, OTHER] } }, select: { id: true } });
    const ids = orders.map((o) => o.id);
    await prisma.orderEvent.deleteMany({ where: { orderId: { in: ids } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: ids } } });
    await prisma.stockMovement.deleteMany({ where: { orderId: { in: ids } } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
    const convs = await prisma.conversation.findMany({ where: { channel: "TELEGRAM", externalThreadId: { in: [String(TG1), String(TG2)] } }, select: { id: true } });
    await prisma.message.deleteMany({ where: { conversationId: { in: convs.map((x) => x.id) } } });
    await prisma.conversation.deleteMany({ where: { id: { in: convs.map((x) => x.id) } } });
    await prisma.customer.deleteMany({ where: { phone: { in: [PHONE, OTHER] } } });
    await prisma.product.deleteMany({ where: { sku: SKU } });
  };
  await cleanup();
  await prisma.product.create({ data: { sku: SKU, name: "Stanley Test 40oz", model: "Test", volume: "40oz", color: "Black", price: 2200, inStock: true, isActive: true } });
  await c.catalog.load();

  let mono: "ok" | "down" = "down";
  const alerts: string[] = [];
  const KEY = "site-buyer-test-key-000000000000";
  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    payLink: async (o) => (mono === "ok" ? `https://pay.mbnk.biz/t-${o.amountUah}` : null),
    payLinkFailed: async (o, due) => { alerts.push(`${o.number}:${due}`); },
    siteOrderKey: () => KEY,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
  });
  const call = async (url: string, body: unknown) => {
    const r = await app.inject({ method: "POST", url, headers: { "content-type": "application/json" }, payload: JSON.stringify(body) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: r.statusCode, json: r.json() as any };
  };
  const body = (id: string, phone: string, locker: string) => ({
    order: {
      id: `${run}-${id}`, createdAt: new Date().toISOString(), items: [{ id: SKU, siteId: "x", color: "Black", name: "Test", qty: 1, price: 2200 }],
      contact: { phone }, shipping: { method: "np-branch", firstName: "Тест", lastName: "Покупець", city: "Київ", locker },
      payment: "cod", subtotal: 2200, shippingCost: 0, codFee: 0, total: 2200, lang: "uk",
    },
    website: "",
  });

  const a = await call("/api/orders", body("1", PHONE, "вул. Садова 5"));
  const oa = await prisma.order.findFirstOrThrow({ where: { number: a.json.number } });
  check("«вул. Садова 5» → без номера відділення, текст збережено", a.status === 201 && oa.warehouseNumber === null && oa.warehouseText === "вул. Садова 5", { a, wh: oa.warehouseNumber, t: oa.warehouseText });
  check("Mono не відповів → payRetry + мітка, без payUrl, адмінам 200 грн", a.json.payRetry === true && !a.json.payUrl && a.json.orderToken === siteOrderToken(oa.id, KEY) && alerts[0] === `${oa.number}:200`, { a: a.json, alerts });

  const r1 = await call("/api/orders/pay-link", { token: a.json.orderToken });
  check("повтор, поки банк мовчить → 502", r1.status === 502, r1);
  mono = "ok";
  const r2 = await call("/api/orders/pay-link", { token: a.json.orderToken });
  check("повтор → посилання на передоплату 200", r2.status === 200 && r2.json.payUrl === "https://pay.mbnk.biz/t-200", r2);
  const bad = await call("/api/orders/pay-link", { token: a.json.orderToken.replace(String(oa.id), String(oa.id + 1n)) });
  check("підроблена мітка / без мітки → 404", bad.status === 404 && (await call("/api/orders/pay-link", {})).status === 404, bad);

  const dup = await call("/api/orders", body("1", PHONE, "вул. Садова 5"));
  check("повторне надсилання → те саме замовлення з кнопкою оплати", dup.json.duplicate === true && dup.json.number === oa.number && !!dup.json.payUrl && !!dup.json.orderToken, dup.json);
  const thief = await call("/api/orders", body("1", OTHER, "Відділення №5"));
  check("той самий id з іншим телефоном → ні мітки, ні посилання", !thief.json.orderToken && !thief.json.payUrl, thief.json);

  const b = await call("/api/orders", body("2", PHONE, "Відділення №5"));
  const ob = await prisma.order.findFirstOrThrow({ where: { number: b.json.number } });
  check("«Відділення №5» → 5; посилання одразу, без payRetry", ob.warehouseNumber === "5" && !!b.json.payUrl && !b.json.payRetry, b.json);

  // ── Telegram ──
  const sent: string[] = [];
  const co = new CustomerOrders({
    prisma, orders: c.orderService, admins: () => null, siteOrderKey: () => KEY,
    conversations: { ensure: c.conversationService.ensure.bind(c.conversationService), sendToCustomer: async (_v: unknown, _a: string, t: string) => (sent.push(t), { ok: true }) } as never,
  });
  const l1 = await co.linkByToken(TG1, "Тест", a.json.orderToken);
  const linked = await prisma.order.findUniqueOrThrow({ where: { id: oa.id }, include: { conversation: true } });
  check("мітка → замовлення прив'язано до цього Telegram, статус надіслано", l1.sent && linked.conversation?.externalThreadId === String(TG1) && /чекаємо оплату/.test(sent[0] ?? ""), { l1, sent });
  const l2 = await co.linkByToken(TG2, "Інший", a.json.orderToken);
  const still = await prisma.order.findUniqueOrThrow({ where: { id: oa.id }, include: { conversation: true } });
  check("друге посилання з іншого Telegram не забирає замовлення", !l2.sent && still.conversation?.externalThreadId === String(TG1), l2);
  check("зіпсована мітка → ввічлива відмова", !(await co.linkByToken(TG2, null, "ord_1_xxx")).sent);

  // ── Запит на ТТН у списку й картці ──
  const state = async () => {
    const one = await c.orderService.get(ob.id);
    const list = await c.orderService.list({ q: ob.number });
    return [one?.ttnRequest?.state ?? null, list.items.find((x) => x.id === ob.id)?.ttnRequest?.state ?? null].join();
  };
  const ev = await prisma.orderEvent.create({ data: { orderId: ob.id, type: "ttn_requested", actor: "t" } });
  check("запит чекає → pending", (await state()) === "pending,pending", await state());
  await prisma.orderEvent.update({ where: { id: ev.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
  check("минула доба → expired", (await state()) === "expired,expired", await state());
  await prisma.orderEvent.create({ data: { orderId: ob.id, type: "ttn_rejected", actor: "t" } });
  check("скасували → rejected", (await state()) === "rejected,rejected", await state());

  await app.close();
  await cleanup();
  console.log(`\n${failed ? "❌" : "✅"} site-buyer-db: ${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => { console.error(e); failed++; })
  .finally(async () => {
    await closePrisma().catch(() => undefined);
    await closeRedis().catch(() => undefined);
    process.exit(failed ? 1 : 0);
  });
