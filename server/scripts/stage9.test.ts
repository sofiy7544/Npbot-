// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * Етап 9 — менеджери з логінами, склад, інвентаризація, аналітика.
 *
 *  - ролі: менеджер — замовлення, діалоги, склад, контент; БЕЗ налаштувань, інтеграцій, витрат на рекламу,
 *    аналітики, цін і створення товарів; вхід власника й ADMIN_API_TOKEN — як і раніше;
 *  - паролі (scrypt), блокування після невдалих спроб, сесії: вихід, «завершити всі», вимкнення;
 *  - ім'я менеджера в журналі замовлення й у «Діалогах»;
 *  - склад: резерв при замовленні, зняття при скасуванні, списання при відправці (і ТТН), повернення; ідемпотентність;
 *    ручні корекції лише з причиною; «мало на складі» — один раз адмінам в особисті;
 *  - інвентаризація: розбір «q40-cream 5», різниці, звіт; щомісячний запит 1-го о 10:00 (Київ) — ЛИШЕ в особисті,
 *    ніколи в чати «Спостереження» (ПОСТАВКИ); група — тільки якщо власник сам увімкнув і чат ACTIVE;
 *  - «chat not found»: один запис, підказка «Натисніть Start…», команди бота для інших адмінів працюють;
 *  - аналітика: продажі, воронка, джерела + ROAS, викуп, теплова дувта; дошка цін конкурентів без жодного fetch.
 *
 * Реальні Telegram / Нова Пошта НЕ викликаються.
 * УВАГА: очищає склад, інвентаризації, ціни конкурентів і тестові товари / замовлення (s9-*) у тестовій базі.
 *   npm run test:stage9
 */
import "./stage9.env.js"; // має бути першим
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Api, Bot } from "grammy";
import type { Update } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { LiveTokens } from "../src/presentation/http/live-routes.js";
import { describeActor, hashPassword, verifyPassword } from "../src/application/use-cases/admin/StaffService.js";
import { SETTINGS_DEFAULTS } from "../src/application/use-cases/admin/SettingsService.js";
import { StockService } from "../src/application/use-cases/warehouse/StockService.js";
import { InventoryService } from "../src/application/use-cases/warehouse/InventoryService.js";
import { available, deltaFor, initialStockState, isLow, reorderSuggestion, stockTransition } from "../src/application/use-cases/warehouse/stock-rules.js";
import { inventoryReport, isCloseCommand, monthlyPeriodDue, parseCountLines, suppliesTarget } from "../src/application/use-cases/warehouse/inventory-rules.js";
import {
  bySource,
  codBuyout,
  funnelSteps,
  heatmap,
  kyivWeekdayHour,
  priceGap,
  returnsSummary,
  roas,
  salesBy,
  slowMovers,
  validOfferUrl,
  type OrderLite,
  type ProductLite,
} from "../src/application/use-cases/analytics/analytics-rules.js";
import { AdminReach, isChatUnreachable, startHint } from "../src/infrastructure/telegram/AdminReach.js";
import { TelegramAdminNotifier, splitForTelegram } from "../src/infrastructure/telegram/TelegramAdminNotifier.js";
import { ChatModeRefused, installSendGuard } from "../src/infrastructure/telegram/ChatModeGuard.js";
import { syncBotCommands } from "../src/presentation/bot/shop-commands.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";
import { THREADS_OWNER_ONLY } from "../src/presentation/http/threads-routes.js";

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
const OBSERVE_CHATS = [-1002422353912, -4855060591, -1002611951728];
const SUPPLIES = -1002611951728;
const SKU_A = "s9-q40-cream";
const SKU_B = "s9-q30-black";
const SKU_C = "s9-untracked";
/** Telegram «chat not found» — так відповідає Bot API, поки людина не натиснула Start. */
const chatNotFound = () => Object.assign(new Error("Call to 'sendMessage' failed! (400: Bad Request: chat not found)"), { error_code: 400, description: "Bad Request: chat not found" });

async function main() {
  // ═══ 1. Чисті правила складу ══════════════════════════════════
  console.log("\n— Правила складу");
  assert(initialStockState("NEW") === "RESERVED" && initialStockState("CONFIRMED") === "RESERVED" && initialStockState("CANCELLED") === null, "нове / підтверджене замовлення → резерв");
  const tr = (s: string | null, st: Parameters<typeof stockTransition>[1]) => stockTransition(s, st);
  assert(tr("RESERVED", "CANCELLED")?.action === "release" && tr("RESERVED", "SHIPPED")?.action === "ship" && tr("RESERVED", "RETURNED")?.action === "release", "резерв: скасування → зняти, відправка → списати");
  assert(tr("SHIPPED", "RETURNED")?.action === "return" && tr("SHIPPED", "DELIVERED") === null && tr("SHIPPED", "REFUSED") === null, "відправлене: «Повернення» → на склад; отримано / відмова — без змін");
  assert(tr("RELEASED", "NEW")?.action === "reserve" && tr("RELEASED", "SHIPPED")?.action === "ship_free" && tr(null, "SHIPPED") === null, "відновлене замовлення → резерв; старі замовлення (null) не чіпаємо");
  const dShip = deltaFor("ship", 2, 2, 0);
  const dRet = deltaFor("return", 2, 0, 2);
  assert(dShip.stock === -2 && dShip.reserved === -2 && dRet.stock === 2 && dRet.reserved === 0, "відправка: −2 залишок, −2 резерв; повернення: +2", { dShip, dRet });
  assert(available(10, 3) === 7 && available(null, 3) === null && isLow(5, 2, 3) && !isLow(6, 2, 3) && !isLow(null, 0, 3) && !isLow(1, 0, null), "вільно = залишок − резерв; «мало» лише з порогом і обліком");
  const ro = reorderSuggestion(10, 30);
  assert(ro.perDay === 1 && ro.daysLeft === 10 && ro.suggest === 27 && !ro.urgent, "дозамовити: 1/день, запас 30+7 днів − 10 вільних = 27", ro);
  assert(reorderSuggestion(5, 30).urgent && reorderSuggestion(null, 30).suggest === 0 && reorderSuggestion(10, 0).suggest === 0, "терміново, коли вистачить ≤ 7 днів; без продажів — не радимо");

  // ═══ 2. Інвентаризація: розбір і підсумок ══════════════════════
  console.log("\n— Інвентаризація (правила)");
  const skus = ["q40-cream", "q30-black", "q40-rose"];
  const pc = parseCountLines("q40-cream 5\nQ30-BLACK: 3; q40-rose - 0", skus);
  assert(pc.entries.length === 3 && pc.entries.find((e) => e.sku === "q30-black")?.counted === 3 && pc.entries.find((e) => e.sku === "q40-rose")?.counted === 0 && !pc.bad.length, "«q40-cream 5», «Q30-BLACK: 3», «q40-rose - 0» розібрано", pc);
  assert(parseCountLines("q40-cream=7 шт", skus).entries[0]?.counted === 7, "«q40-cream=7 шт» теж");
  const pu = parseCountLines("q99-none 4", skus);
  assert(pu.entries.length === 0 && pu.unknown.join() === "q99-none", "невідомий артикул — окремо, нічого не записано");
  assert(parseCountLines("Привіт, як справи?", skus).bad.length >= 1 && parseCountLines("Привіт", skus).entries.length === 0, "звичайний текст — не підрахунок");
  assert(isCloseCommand("готово") && isCloseCommand("Готово!") && !isCloseCommand("готово 5"), "«готово» закриває");
  const rep = inventoryReport([
    { sku: "a", name: "A", price: 1000, expected: 5, counted: 5 },
    { sku: "b", name: "B", price: 2000, expected: 4, counted: 2 },
    { sku: "c", name: "C", price: 500, expected: 1, counted: 3 },
    { sku: "d", name: "D", price: 100, expected: 2, counted: null },
    { sku: "e", name: "E", price: 100, expected: null, counted: 4 },
  ]);
  assert(rep.counted === 4 && rep.matched === 1 && rep.minus === 1 && rep.plus === 2 && rep.uncounted === 1 && rep.diffUnits === 4 && rep.diffValue === -4000 + 1000 + 400 && rep.newlyTracked === 1, "звіт: збіг / нестача / надлишок, різниця в штуках і гривнях", rep);
  // 01.12.2026 — UTC+2: 10:00 за Києвом = 08:00Z.
  assert(monthlyPeriodDue(new Date("2026-12-01T07:59:00Z")) === null && monthlyPeriodDue(new Date("2026-12-01T08:00:00Z")) === "2026-12" && monthlyPeriodDue(new Date("2026-12-02T08:00:00Z")) === null, "щомісячний запит — 1-го числа з 10:00 за Києвом");
  assert(monthlyPeriodDue(new Date("2026-07-01T07:00:00Z")) === "2026-07" && monthlyPeriodDue(new Date("2026-06-30T22:30:00Z")) === null, "влітку (UTC+3) — теж за київським часом");
  assert(suppliesTarget(false, "ACTIVE") === "dm" && suppliesTarget(true, "OBSERVE") === "dm" && suppliesTarget(true, null) === "dm" && suppliesTarget(true, "ACTIVE") === "group", "група ПОСТАВКИ — лише опція + ACTIVE, інакше особисті");
  assert(SETTINGS_DEFAULTS["inventory.suppliesGroup"] === false, "опція «у групу ПОСТАВКИ» типово вимкнена");

  // ═══ 3. Аналітика (чисті агрегації) ════════════════════════════
  console.log("\n— Аналітика (правила)");
  const prodMap = new Map<string, ProductLite>([
    ["q40-cream", { sku: "q40-cream", name: "Quencher 40 Cream", model: "Quencher 40oz", color: "Cream", price: 1490, stockQty: 10, reservedQty: 0, isActive: true }],
    ["q30-black", { sku: "q30-black", name: "Quencher 30 Black", model: "Quencher 30oz", color: "Black", price: 1290, stockQty: 6, reservedQty: 1, isActive: true }],
    ["iceflow", { sku: "iceflow", name: "IceFlow", model: "IceFlow", color: "Rose", price: 990, stockQty: 8, reservedQty: 0, isActive: true }],
  ]);
  const at = (iso: string) => new Date(iso);
  const it = (sku: string, qty: number, unitPrice: number) => ({ sku, name: sku, color: null, qty, unitPrice });
  const ol: OrderLite[] = [
    { id: 1, createdAt: at("2026-12-07T08:30:00Z"), status: "DELIVERED", source: "INSTAGRAM", paymentType: "COD", total: 2980, utm: { source: "instagram", campaign: "dec" }, items: [it("q40-cream", 2, 1490)] },
    { id: 2, createdAt: at("2026-12-07T08:45:00Z"), status: "REFUSED", source: "SITE", paymentType: "COD", total: 1290, utm: null, items: [it("q30-black", 1, 1290)] },
    { id: 3, createdAt: at("2026-12-08T18:10:00Z"), status: "RETURNED", source: "SITE", paymentType: "PREPAID", total: 1490, utm: { utm_source: "facebook" }, items: [it("q40-cream", 1, 1490)] },
    { id: 4, createdAt: at("2026-12-08T18:20:00Z"), status: "CANCELLED", source: "SITE", paymentType: "COD", total: 990, utm: null, items: [it("iceflow", 1, 990)] },
    { id: 5, createdAt: at("2026-12-09T10:00:00Z"), status: "NEW", source: "MANUAL", paymentType: "COD", total: 1290, utm: null, items: [it("q30-black", 1, 1290)] },
  ];
  assert(kyivWeekdayHour(at("2026-12-07T08:30:00Z")).wd === 0 && kyivWeekdayHour(at("2026-12-07T08:30:00Z")).h === 10 && kyivWeekdayHour(at("2026-12-13T22:30:00Z")).wd === 0, "день тижня й година — за Києвом (неділя 22:30Z = понеділок 00:30)");
  const hm = heatmap(ol.filter((o) => o.status !== "CANCELLED").map((o) => o.createdAt));
  assert(hm.length === 7 && hm[0]!.length === 24 && hm[0]![10] === 2 && hm[1]![20] === 1 && hm.flat().reduce((a, b) => a + b, 0) === 4, "теплова дувта 7×24: пн 10:00 — 2 замовлення, вт 20:00 — 1", hm[0]);
  const byModel = salesBy(ol, prodMap, "model");
  const byColor = salesBy(ol, prodMap, "color");
  assert(byModel[0]?.key === "Quencher 40oz" && byModel[0].units === 3 && byModel[0].orders === 2 && byModel[0].revenue === 4470 && !byModel.some((r) => r.key === "IceFlow"), "продажі за моделлю (скасовані не рахуються)", byModel);
  assert(byColor.find((r) => r.key === "Black")?.units === 2 && byColor.find((r) => r.key === "Cream")?.revenue === 4470, "продажі за кольором", byColor);
  const cod = codBuyout(ol);
  assert(cod.delivered === 1 && cod.refused === 1 && cod.rate === 50, "викуп наложки: отримали / (отримали + відмова + повернення)", cod);
  assert(roas(5000, 1000) === 5 && roas(100, 0) === null, "ROAS = виручка / витрати; без витрат — немає");
  const src = bySource(ol, (o) => o.source);
  assert(src.find((r) => r.source === "SITE")?.orders === 2 && src.find((r) => r.source === "INSTAGRAM")?.revenue === 2980, "джерела: замовлення й викуплена виручка", src);
  const rs = returnsSummary(ol);
  assert(rs.returned === 1 && rs.refused === 1 && rs.shipped === 3 && rs.rate === 66.7, "повернення й відмови від відправлених", rs);
  const slow = slowMovers([...prodMap.values()], new Map([["q40-cream", 3], ["q30-black", 2]]));
  assert(slow.length === 1 && slow[0]!.sku === "iceflow" && slow[0]!.frozen === 8 * 990, "застоялись: є на складі, майже не продаються", slow);
  const fs = funnelSteps({ visitors: 200, products: 100, carts: 20, checkouts: 10, orders: 5 });
  assert(fs[1]!.fromPrev === 50 && fs[4]!.fromStart === 2.5 && fs[4]!.fromPrev === 50, "воронка: конверсія від попереднього і від першого кроку", fs);
  const pg = priceGap(1490, 1390);
  assert(pg.diff === 100 && pg.pct === 7.2 && pg.verdict === "pricier" && priceGap(null, 1000).diff === null, "ціни конкурентів: ми дорожчі на 100 ₴ (7.2%)", pg);
  assert(validOfferUrl("https://rozetka.com.ua/x") && !validOfferUrl("javascript:alert(1)") && !validOfferUrl("ftp://x.y") && !validOfferUrl("not a url"), "посилання конкурента — лише http(s)");

  // ═══ 4. Паролі й «chat not found» (чисті) ═════════════════════
  console.log("\n— Паролі, підказки");
  const h1 = await hashPassword("manager-pass-123");
  const h2 = await hashPassword("manager-pass-123");
  assert(h1.startsWith("scrypt") && h1 !== h2 && !h1.includes("manager-pass-123"), "пароль — scrypt з сіллю (не зберігається відкрито)", h1.slice(0, 12));
  assert((await verifyPassword("manager-pass-123", h1)) && !(await verifyPassword("manager-pass-124", h1)), "перевірка пароля");
  const names = new Map([["olena9", "Олена"]]);
  assert(describeActor("crm:olena9", names) === "Олена" && describeActor("manager:olena9", names) === "Олена" && describeActor("crm:owner", names) === "Власник" && describeActor("telegram:1:Юля", names) === "Юля (Telegram)", "службовий id → ім'я для журналу");
  assert(isChatUnreachable(chatNotFound()) && isChatUnreachable({ description: "Forbidden: bot can't initiate conversation with a user" }) && !isChatUnreachable(new Error("ETIMEDOUT")), "«chat not found» / «can't initiate» розпізнаються, мережеві помилки — ні");
  assert(startHint("StanSmayBot", 6194446543) === "Натисніть Start у @StanSmayBot з акаунта 6194446543", "підказка «Натисніть Start у @StanSmayBot з акаунта …»");
  assert(splitForTelegram("x\n".repeat(3000), 3900).every((p) => p.length <= 3900), "довгий список ділиться на повідомлення ≤ 3900");

  // ═══ 5. Міграція: лише додає, режими чатів не чіпає ════════════
  const sql = readFileSync(resolve(import.meta.dirname, "../prisma/migrations/8_staff_stock_analytics/migration.sql"), "utf8");
  assert(!/\bDROP\s+(TABLE|COLUMN)/i.test(sql) && !/"TelegramChat"/.test(sql) && !/"mode"/.test(sql), "міграція 8 лише додає; чати й режими (OBSERVE) не змінює");

  // ═══ 6. Контейнер, HTTP ═══════════════════════════════════════
  const c = await buildContainer();
  const prisma = c.prisma;
  await prisma.inventoryCount.deleteMany();
  await prisma.competitorOffer.deleteMany();
  await prisma.stockMovement.deleteMany({ where: { sku: { startsWith: "s9-" } } });
  await prisma.order.deleteMany({ where: { phone: "+380500000056" } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: "s9-" } } });
  await prisma.crmSession.deleteMany({ where: { staff: { login: { startsWith: "s9" } } } });
  await prisma.staffUser.deleteMany({ where: { login: { startsWith: "s9" } } });
  await prisma.setting.deleteMany({ where: { key: { in: ["inventory.suppliesGroup", "tg.adminUnreachable"] } } });
  c.adminReach.reset();
  await c.telegramChats.ensureDefaults();
  for (const id of OBSERVE_CHATS) assert((await c.telegramChats.modeOf(id)) === "OBSERVE", `робочий чат ${id} — у «Спостереженні»`);

  const app = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
    marketing: { ads: c.ads, pages: c.pages, content: c.content, settings: c.settings, media: c.media, publishLive: () => false, aiLive: () => false, threadsLive: () => false },
    warehouse: { stock: c.stock, inventory: c.inventory, reach: c.adminReach, settings: c.settings, chats: c.telegramChats, adminIds: () => ADMINS, botUsername: () => "StanSmayBot" },
    analytics: c.analytics,
    stage5: {
      integration: { prisma, runtime: c.runtime, integrations: c.integrations, meta: c.metaConnect, site: c.site, bus: c.bus, graph: c.graph, threads: c.threads },
      live: { bus: c.bus, status: c.liveStatus, heartbeatMs: 50 },
      tokens: new LiveTokens(),
    },
  });
  // Вхід обмежено 10/хв з однієї IP (окремий захист) — тут кожен запит входу з «нової» адреси, щоб перевіряти саме блокування облікового запису.
  let ipN = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: string, url: string, token: string | null, body?: unknown): Promise<{ status: number; json: any }> => {
    const ip = url === "/api/crm/login" ? { "x-forwarded-for": `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}` } : {};
    const r = await app.inject({ method: method as "GET", url, headers: { ...ip, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    let json: unknown = null;
    try {
      json = r.json();
    } catch {
      json = null;
    }
    return { status: r.statusCode, json };
  };

  // ── Вхід, ролі, блокування, сесії ──
  console.log("\n— Менеджери: вхід, права, сесії");
  assert((await call("GET", "/api/crm/me", OWNER)).json?.user?.role === "OWNER", "ADMIN_API_TOKEN, як і раніше, — власник");
  const ownerLogin = await call("POST", "/api/crm/login", null, { login: "", password: OWNER });
  assert(ownerLogin.status === 200 && typeof ownerLogin.json.token === "string", "вхід власника — як раніше");
  const T = ownerLogin.json.token as string;
  const mk = await call("POST", "/api/crm/staff", T, { login: "s9olena", name: "Олена", role: "MANAGER", password: "olena-pass-9999" });
  assert(mk.status === 201 && !("passwordHash" in mk.json.user), "власник створює менеджера (ім'я, логін, пароль)");
  await call("POST", "/api/crm/staff", T, { login: "s9viewer", name: "Дунсегтер", role: "VIEWER", password: "viewer-pass-9999" });
  const stored = await prisma.staffUser.findUnique({ where: { login: "s9olena" } });
  assert(!!stored && stored.passwordHash.startsWith("scrypt") && !stored.passwordHash.includes("olena-pass-9999"), "у базі — лише scrypt-хеш");
  const mLogin = await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" });
  assert(mLogin.status === 200 && mLogin.json.user.role === "MANAGER" && mLogin.json.user.name === "Олена" && /^s2\./.test(mLogin.json.token), "менеджер входить своїм логіном (сесія s2)");
  const M = mLogin.json.token as string;
  const V = (await call("POST", "/api/crm/login", null, { login: "s9viewer", password: "viewer-pass-9999" })).json.token as string;

  const denied: [string, string, unknown?][] = [
    ["GET", "/api/crm/settings"],
    ["PATCH", "/api/crm/settings", { "ai.enabled": false }],
    ["GET", "/api/crm/integrations"],
    ["GET", "/api/crm/staff"],
    ["GET", "/api/crm/telegram-chats"],
    ["GET", "/api/crm/analytics"],
    ["GET", "/api/crm/analytics/market"],
    ["GET", "/api/crm/marketing/ads?period=7d"],
    ["POST", "/api/crm/products", { sku: "s9-mgr", name: "x", price: 1 }],
    ["POST", "/api/crm/products/import-site"],
    ["PATCH", "/api/crm/warehouse/settings", { suppliesGroup: true }],
    // Аудит 18.12.2026: закодований шлях (%73 = «s», %69 = «i») не обходить перевірку «лише власник».
    ["GET", "/api/crm/%73ettings"],
    ["GET", "/api/crm/%61nalytics"],
    ["POST", "/api/crm/%73taff", { login: "s9-hacker", name: "x", role: "OWNER", password: "1234567890ab" }],
    ["GET", "/api/crm/%69ntegrations"],
    ["GET", "/api/crm/telegram-%63hats"],
    ["HEAD", "/api/crm/marketing/ads"],
  ];
  for (const [m, u, b] of denied) {
    const r = await call(m, u, M, b);
    assert(r.status === 403, `менеджер: ${m} ${u.split("?")[0]} — 403`, r);
  }
  assert(THREADS_OWNER_ONLY.some((r) => r.method === "PATCH" && r.path.test("/api/crm/threads/observer")), "повторне ввімкнення Threads після «⛔ Зупинити все» — лише власник (як і було)");
  for (const u of ["/api/crm/orders", "/api/crm/conversations", "/api/crm/products", "/api/crm/warehouse", "/api/crm/marketing/autopilot"]) {
    assert((await call("GET", u, M)).status === 200, `менеджер: GET ${u} — 200`);
  }
  const dashM = await call("GET", "/api/crm/dashboard", M);
  const dashO = await call("GET", "/api/crm/dashboard", T);
  assert(dashM.status === 200 && dashM.json.marketing?.adsToday === null && !!dashM.json.marketing?.content && dashO.json.marketing?.adsToday !== undefined, "«Огляд» менеджера — без витрат на рекламу, підтвердження контенту є");
  assert((await call("GET", "/api/crm/settings", T)).status === 200 && (await call("GET", "/api/crm/analytics", T)).status === 200, "власник бачить налаштування й аналітику");

  // Блокування: 5 невдалих спроб → 429 навіть із правильним паролем; власник розблоковує.
  const bad = [] as number[];
  for (let i = 0; i < 5; i++) bad.push((await call("POST", "/api/crm/login", null, { login: "s9olena", password: `wrong-pass-${i}000` })).status);
  const lockedTry = await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" });
  assert(bad.slice(0, 4).every((s) => s === 401) && lockedTry.status === 429 && /Спробуйте через 15 хв/.test(lockedTry.json.error), "після 5 невдалих спроб — блокування на 15 хв (429), навіть із правильним паролем", { bad, lockedTry });
  assert((await call("GET", "/api/crm/me", M)).status === 200, "уже відкрита сесія під час блокування працює");
  const listed = await call("GET", "/api/crm/staff", T);
  assert(listed.json.items.find((u: { login: string }) => u.login === "s9olena")?.lockedUntil, "у «Команді» видно, що вхід заблоковано");
  assert((await call("POST", `/api/crm/staff/${stored!.id}/unlock`, T)).status === 200, "власник розблоковує");
  const relog = await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" });
  assert(relog.status === 200, "після розблокування — вхід працює");
  const ghosts = [] as number[];
  for (let i = 0; i < 6; i++) ghosts.push((await call("POST", "/api/crm/login", null, { login: "s9nobody", password: `wrong-pass-${i}000` })).status);
  assert(ghosts.slice(0, 5).every((s) => s === 401) && ghosts[5] === 429, "неіснуючий логін блокується так само (не видно, чи такий є)", ghosts);

  const sess = await call("GET", `/api/crm/staff/${stored!.id}/sessions`, T);
  assert(sess.status === 200 && sess.json.items.length === 2 && sess.json.items.every((s: { ip: string | null }) => "ip" in s), "власник бачить сесії менеджера", sess.json);
  const M2 = relog.json.token as string;
  const out = await call("POST", "/api/crm/logout", M2);
  assert(out.status === 200 && out.json.revoked === true && (await call("GET", "/api/crm/me", M2)).status === 401, "«Вийти» завершує сесію на сервері");
  const one = (await call("GET", `/api/crm/staff/${stored!.id}/sessions`, T)).json.items[0];
  const M3 = (await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" })).json.token as string;
  assert((await call("DELETE", `/api/crm/staff/sessions/${one.id}`, T)).status === 200 && (await call("GET", "/api/crm/me", M)).status === 401 && (await call("GET", "/api/crm/me", M3)).status === 200, "власник завершує одну сесію — інші працюють");
  const rAll = await call("POST", `/api/crm/staff/${stored!.id}/sessions/revoke`, T);
  assert(rAll.status === 200 && (await call("GET", "/api/crm/me", M3)).status === 401, "«Завершити всі сесії»");
  const M4 = (await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" })).json.token as string;
  assert((await call("GET", "/api/crm/me", M4)).status === 200, "після «завершити всі» можна увійти знову");
  // Аудит 18.12.2026: «Вийти» власника відкликає саме цей токен (інші входи власника діють далі).
  const T2 = (await call("POST", "/api/crm/login", null, { login: "", password: OWNER })).json.token as string;
  assert(T2 !== T && (await call("GET", "/api/crm/me", T2)).status === 200, "кожен вхід власника — окремий токен");
  const outO = await call("POST", "/api/crm/logout", T2);
  assert(outO.status === 200 && outO.json.revoked === true && (await call("GET", "/api/crm/me", T2)).status === 401, "«Вийти» власника — токен більше не діє");
  assert((await call("GET", "/api/crm/me", T)).status === 200 && (await call("GET", "/api/crm/me", OWNER)).status === 200, "інший вхід власника й ADMIN_API_TOKEN діють далі");
  await call("PATCH", `/api/crm/staff/${stored!.id}`, T, { isActive: false });
  assert((await call("GET", "/api/crm/me", M4)).status === 401 && (await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" })).status === 401, "вимкнений менеджер — сесії недійсні, вхід заборонено");
  await call("PATCH", `/api/crm/staff/${stored!.id}`, T, { isActive: true });
  const MM = (await call("POST", "/api/crm/login", null, { login: "s9olena", password: "olena-pass-9999" })).json.token as string;
  assert((await call("GET", "/api/crm/me", T)).json.user.kind === "owner", "токен власника не зачеплено");

  // ── Склад ──
  console.log("\n— Склад: резерв, відправка, повернення");
  await prisma.product.createMany({
    data: [
      { sku: SKU_A, name: "S9 Quencher 40oz Cream", model: "Quencher 40oz", color: "Cream", price: 1490, stockQty: 10, lowStockThreshold: 3 },
      { sku: SKU_B, name: "S9 Quencher 30oz Black", model: "Quencher 30oz", color: "Black", price: 1290, stockQty: 4 },
      { sku: SKU_C, name: "S9 Без обліку", model: "Test", price: 500, stockQty: null },
    ],
  });
  await c.catalog.load();
  const pA = (await prisma.product.findUnique({ where: { sku: SKU_A } }))!;
  const pB = (await prisma.product.findUnique({ where: { sku: SKU_B } }))!;
  const pC = (await prisma.product.findUnique({ where: { sku: SKU_C } }))!;
  const prod = (id: bigint) => prisma.product.findUniqueOrThrow({ where: { id } });
  const orderBody = (items: { sku: string; qty: number }[]) => ({
    firstName: "Тест", lastName: "Склад", phone: "+380500000056", deliveryType: "NP_BRANCH", cityName: "Київ", warehouseNumber: "1", paymentType: "COD", items,
  });
  const o1 = await call("POST", "/api/crm/orders", MM, orderBody([{ sku: SKU_A, qty: 2 }, { sku: SKU_C, qty: 1 }]));
  assert(o1.status === 201, "менеджер створює замовлення", o1.json);
  const o1id = o1.json.order.id as string;
  let a = await prod(pA.id);
  assert(a.stockQty === 10 && a.reservedQty === 2 && (await prisma.order.findUnique({ where: { id: BigInt(o1id) } }))?.stockState === "RESERVED", "нове замовлення резервує 2 шт (на складі 10, вільно 8)", a);
  const cU = await prod(pC.id);
  assert(cU.stockQty === null && cU.reservedQty === 1, "товар без обліку: резерв рахується, залишок не з'являється", cU);
  const ev = await call("GET", `/api/crm/orders/${o1id}`, T);
  assert(ev.json.order.events.some((e: { actor: string; actorName: string }) => e.actor === "crm:s9olena" && e.actorName === "Олена"), "у журналі замовлення — ім'я менеджера «Олена»", ev.json.order.events);
  await call("PATCH", `/api/crm/orders/${o1id}`, MM, { status: "CANCELLED" });
  a = await prod(pA.id);
  assert(a.stockQty === 10 && a.reservedQty === 0, "скасування знімає резерв", a);
  await call("PATCH", `/api/crm/orders/${o1id}`, MM, { status: "NEW" });
  assert((await prod(pA.id)).reservedQty === 2, "відновлене замовлення — знову резерв");
  await call("PATCH", `/api/crm/orders/${o1id}`, MM, { status: "SHIPPED" });
  a = await prod(pA.id);
  assert(a.stockQty === 8 && a.reservedQty === 0 && (await prod(pC.id)).stockQty === null, "відправлено: −2 зі складу, резерв знято; без обліку — як було", a);
  await c.stock.orderStatus(BigInt(o1id), "SHIPPED", "np-sync");
  await c.stock.orderStatus(BigInt(o1id), "DELIVERED", "np-sync");
  assert((await prod(pA.id)).stockQty === 8, "повторна подія (синхронізація НП, друга вкладка) нічого не задвоює");
  await call("PATCH", `/api/crm/orders/${o1id}`, MM, { status: "RETURNED" });
  a = await prod(pA.id);
  assert(a.stockQty === 10 && a.reservedQty === 0, "«Повернення» повертає на склад", a);
  const mv = await prisma.stockMovement.findMany({ where: { orderId: BigInt(o1id), productId: pA.id }, orderBy: { id: "asc" } });
  assert(mv.map((m) => m.kind).join() === "reserve,release,reserve,ship,return" && mv.every((m) => m.actor && m.reservedAfter >= 0), "журнал руху по замовленню", mv.map((m) => m.kind));

  // ТТН (Нова Пошта, тестовий режим) теж списує.
  const o2 = await call("POST", "/api/crm/orders", MM, orderBody([{ sku: SKU_B, qty: 1 }]));
  const o2id = o2.json.order.id as string;
  assert((await prod(pB.id)).reservedQty === 1, "друге замовлення — резерв 1");
  const ttn = await call("POST", `/api/crm/orders/${o2id}/ttn`, MM);
  const b1 = await prod(pB.id);
  assert(ttn.status === 200 && b1.stockQty === 3 && b1.reservedQty === 0, "створено ТТН → товар списано зі складу", { ttn: ttn.status, err: ttn.json.error, b1 });

  // Каталог ШІ / сайту рахує вільний залишок.
  await c.stock.setQty(pB.id, 1, "Тест: залишився один", "crm:owner");
  const o3 = await call("POST", "/api/crm/orders", MM, orderBody([{ sku: SKU_B, qty: 1 }]));
  assert(o3.status === 201 && c.catalog.get(SKU_B)?.inStock === false, "останній шт. у резерві → для ШІ / сайту «немає в наявності»", c.catalog.get(SKU_B));
  await call("PATCH", `/api/crm/orders/${o3.json.order.id}`, MM, { status: "CANCELLED" });
  assert(c.catalog.get(SKU_B)?.inStock === true, "скасували — знову в наявності");

  // Ручні корекції — лише з причиною; менеджер може, перегляд — ні.
  const noReason = await call("POST", `/api/crm/warehouse/products/${pA.id}/adjust`, MM, { delta: 5, reason: "" });
  assert(noReason.status === 400, "корекція без причини — 400");
  const adj = await call("POST", `/api/crm/warehouse/products/${pA.id}/adjust`, MM, { delta: 5, reason: "Прихід від постачальника" });
  assert(adj.status === 200 && adj.json.product.stockQty === 15, "менеджер: +5 «Прихід від постачальника»", adj.json);
  const lastMv = await prisma.stockMovement.findFirst({ where: { productId: pA.id }, orderBy: { id: "desc" } });
  assert(lastMv?.kind === "adjust" && lastMv.qty === 5 && lastMv.reason === "Прихід від постачальника" && lastMv.actor === "crm:s9olena" && lastMv.actorName === "Олена", "у журналі: хто, скільки, чому", lastMv);
  assert((await call("POST", `/api/crm/warehouse/products/${pA.id}/adjust`, V, { delta: 1, reason: "Спроба" })).status === 403, "перегляд не змінює склад");
  assert((await call("POST", `/api/crm/warehouse/products/${pA.id}/adjust`, MM, { delta: -100, reason: "Брак" })).status === 400, "залишок не може стати від'ємним");
  const viaProducts = await call("PATCH", `/api/crm/products/${pA.id}`, MM, { stockQty: 14, stockReason: "Перерахунок полиці" });
  const pm = await prisma.stockMovement.findFirst({ where: { productId: pA.id }, orderBy: { id: "desc" } });
  assert(viaProducts.status === 200 && pm?.qty === -1 && pm.reason === "Перерахунок полиці", "зміна залишку в «Товарах» теж іде в журнал з причиною", pm);
  // Аудит 22.12.2026: картка товару відкрита давно (бачила 15), а залишок уже 14 — старе число не записується.
  const stale = await call("PATCH", `/api/crm/products/${pA.id}`, MM, { stockQty: 20, stockQtyWas: 15, stockReason: "Стара картка" });
  const afterStale = await prisma.product.findUniqueOrThrow({ where: { id: pA.id }, select: { stockQty: true } });
  assert(stale.status === 409 && /14/.test(String(stale.json.error)) && afterStale.stockQty === 14, "застаріла картка: 409 з поточним залишком, у базі без змін", { status: stale.status, json: stale.json, afterStale });
  const fresh = await call("PATCH", `/api/crm/products/${pA.id}`, MM, { stockQty: 14, stockQtyWas: 14, stockReason: "Свіжа картка" });
  assert(fresh.status === 200, "картка з актуальним залишком зберігається", fresh.json);
  const noStock = await call("PATCH", `/api/crm/products/${pA.id}`, MM, { inStock: true });
  assert(noStock.status === 200 && (await prisma.product.findUniqueOrThrow({ where: { id: pA.id } })).stockQty === 14, "збереження без поля залишку його не чіпає");

  const wh = await call("GET", "/api/crm/warehouse", MM);
  const whA = wh.json.items.find((x: { sku: string }) => x.sku === SKU_A);
  assert(wh.status === 200 && whA.available === 14 && whA.sold30 >= 2 && typeof whA.suggest === "number" && typeof wh.json.totals.units === "number", "«Склад»: вільно, продажі за 30 днів, рекомендація дозамовити", whA);

  // «Мало на складі» — один раз адмінам в особисті.
  const lowSent: string[] = [];
  const lowStock = new StockService({ prisma, alerts: () => ({ send: async (t: string) => (lowSent.push(t), 2) }) });
  await lowStock.adjust(pA.id, -11, "Тест: розпродаж", "crm:owner");
  await lowStock.adjust(pA.id, -1, "Тест: ще один", "crm:owner");
  assert(lowSent.length === 1 && lowSent[0]!.includes("Мало на складі") && lowSent[0]!.includes(SKU_A) && lowSent[0]!.includes("вільно 3"), "вільно ≤ порогу (3) → одне сповіщення, повтор — ні", lowSent);
  await lowStock.adjust(pA.id, 10, "Тест: прихід", "crm:owner");
  assert(!(await prod(pA.id)).lowStockAlertedAt, "залишок піднявся — позначку знято");
  await lowStock.adjust(pA.id, -10, "Тест: знову мало", "crm:owner");
  assert(lowSent.length === 2, "знову впав — нове сповіщення");

  // ── Telegram: «chat not found», лише особисті, сторожа режимів ──
  console.log("\n— Telegram: особисті, «chat not found»");
  const tgCalls: { method: string; chat: number; text: string }[] = [];
  const tgApi = new Api("123456:TEST-TOKEN");
  tgApi.config.use(async (_prev, method, payload) => {
    const p = payload as { chat_id?: unknown; text?: string; scope?: { chat_id?: number } };
    const chat = Number(p.chat_id ?? p.scope?.chat_id ?? 0);
    tgCalls.push({ method, chat, text: String(p.text ?? "") });
    if (chat === 6194446543) throw chatNotFound();
    return { ok: true, result: method === "sendMessage" ? { message_id: tgCalls.length, date: 0, chat: { id: chat, type: "private" } } : true } as never;
  });
  installSendGuard(tgApi, c.telegramChats);
  const reach = c.adminReach;
  const notifier = new TelegramAdminNotifier(() => tgApi, () => ADMINS, () => "https://hub.example.com", reach);
  const r1 = await notifier.sendEach("Перевірка");
  assert(r1.find((x) => x.chatId === 6967457696)?.ok === true && r1.find((x) => x.chatId === 6194446543)?.unreachable === true, "один адмін отримав, другий — «chat not found» (не аварія)", r1);
  const firstFresh = await reach.unreachable(6194446543, "chat not found", "dm");
  assert(!firstFresh && (await reach.list()).some((u) => u.chatId === 6194446543), "записано один раз (повтор — не новий запис)");
  const whHints = await call("GET", "/api/crm/warehouse", MM);
  assert(whHints.json.startHints.length === 1 && whHints.json.startHints[0].hint === "Натисніть Start у @StanSmayBot з акаунта 6194446543", "CRM показує «Натисніть Start у @StanSmayBot з акаунта 6194446543»", whHints.json.startHints);
  let refused = 0;
  try {
    await tgApi.sendMessage(SUPPLIES, "тест");
  } catch (e) {
    if (e instanceof ChatModeRefused) refused++;
  }
  assert(refused === 1 && !tgCalls.some((x) => x.chat === SUPPLIES), "сторожа: у ПОСТАВКИ (OBSERVE) нічого не йде навіть напряму");

  // Команди бота: кожна область окремо; невдача одного адміна не зупиняє решту.
  tgCalls.length = 0;
  const unreachable: number[] = [];
  const reachable: number[] = [];
  const nCmd = await syncBotCommands(tgApi, ADMINS, { onUnreachable: (id) => unreachable.push(id), onReachable: (id) => reachable.push(id) });
  const cmdCalls = tgCalls.filter((x) => x.method === "setMyCommands");
  const menuCalls = tgCalls.filter((x) => x.method === "setChatMenuButton");
  // + 18.12.2026: кнопка меню «команди» в особистому чаті кожного адміна (недосяжний — теж без помилки).
  assert(nCmd === cmdCalls.length - 1 + menuCalls.length - 1 && menuCalls.length === 2 && unreachable.join() === "6194446543" && reachable.join() === "6967457696", "setMyCommands: «chat not found» в одного адміна — тихо, решта налаштована", { nCmd, n: cmdCalls.length, unreachable, reachable });

  // ── Інвентаризація ──
  console.log("\n— Інвентаризація: щомісяця в особисті");
  let now = new Date("2026-12-01T07:30:00Z"); // 09:30 за Києвом
  const groupSent: number[] = [];
  const inv = new InventoryService({
    prisma,
    stock: c.stock,
    dm: () => notifier,
    sendGroup: async (chatId, text) => {
      groupSent.push(chatId);
      await tgApi.sendMessage(chatId, text);
    },
    chatMode: (id) => c.telegramChats.modeOf(id),
    suppliesOption: () => c.settings.get("inventory.suppliesGroup"),
    publicUrl: () => "https://hub.example.com",
    now: () => now,
  });
  tgCalls.length = 0;
  assert((await inv.monthlyIfDue()) === null, "1-ше число, 09:30 — ще рано");
  await c.settings.update({ "inventory.suppliesGroup": true }, "test"); // власник увімкнув групу, але чат у «Спостереженні»
  now = new Date("2026-12-01T08:05:00Z");
  const monthly = await inv.monthlyIfDue();
  const dms = tgCalls.filter((x) => x.method === "sendMessage");
  assert(!!monthly && monthly.inventory.key === "monthly:2026-12" && monthly.inventory.lines.some((l) => l.sku === SKU_A), "1-ше число, 10:05 — інвентаризація 2026-12 відкрита", monthly?.inventory.key);
  assert(dms.length > 0 && dms.every((x) => ADMINS.includes(x.chat)) && dms.some((x) => x.text.includes(SKU_A) && /Інвентаризація 2026-12/.test(x.text)), "запит зі списком залишків — адмінам в особисті", dms.map((x) => x.chat));
  assert(groupSent.length === 0 && !tgCalls.some((x) => OBSERVE_CHATS.includes(x.chat)), "ПОСТАВКИ в «Спостереженні» → у групу НІЧОГО (навіть з увімкненою опцією)");
  const deliv = monthly!.delivered;
  assert(deliv.some((d) => d.chatId === 6967457696 && d.ok && d.kind === "dm") && deliv.some((d) => d.chatId === 6194446543 && d.unreachable), "куди доставлено — записано (адмін без Start позначений)", deliv);
  assert((await inv.monthlyIfDue()) === null, "повторний виклик того ж дня — не дублюється");
  now = new Date("2026-12-01T12:00:00Z");
  assert((await inv.monthlyIfDue()) === null && (await prisma.inventoryCount.count({ where: { key: "monthly:2026-12" } })) === 1, "один запит на місяць");

  // Підготовлена опція: група — лише якщо власник сам перевів чат у ACTIVE (тут — заглушка режиму).
  const groupOnly: number[] = [];
  const invActive = new InventoryService({
    prisma, stock: c.stock, dm: () => ({ sendEach: async () => [] }),
    sendGroup: async (id) => void groupOnly.push(id),
    chatMode: async (id) => (id === SUPPLIES ? "ACTIVE" : "OBSERVE"),
    suppliesOption: async () => true,
  });
  const dGroup = await invActive.deliver(monthly!.inventory);
  assert(groupOnly.join() === String(SUPPLIES) && dGroup[0]?.kind === "group", "опція + чат ACTIVE → запит у ПОСТАВКИ");
  const invOff = new InventoryService({ prisma, stock: c.stock, dm: () => ({ sendEach: async () => [{ chatId: 1, ok: true }] }), sendGroup: async (id) => void groupOnly.push(id), chatMode: async () => "ACTIVE", suppliesOption: async () => false });
  const dOff = await invOff.deliver(monthly!.inventory);
  assert(groupOnly.length === 1 && dOff.every((d) => d.kind === "dm"), "опцію вимкнено → лише особисті");
  await c.settings.update({ "inventory.suppliesGroup": false }, "test");

  // Відповіді в боті: «s9-q40-cream 5» — лише адмін в особистому чаті.
  console.log("\n— Інвентаризація: бот і CRM");
  const botCalls: { method: string; payload: { text?: string; chat_id?: number } }[] = [];
  const bot = new Bot("123456:TEST-TOKEN", {
    botInfo: { id: 42, is_bot: true, first_name: "Stan", username: "StanSmayBot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    botCalls.push({ method, payload: payload as never });
    return { ok: true, result: { message_id: 700 + botCalls.length, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  const ingested: string[] = [];
  registerHandlers(bot, {
    ingest: { execute: async (x: { text: string }) => { ingested.push(x.text); return { ok: true, value: null }; } } as never,
    createTtn: null as never, draftRepo: null as never, np: c.np, createTtnForOrder: null as never,
    orderChats: [], adminIds: ADMINS, chats: c.telegramChats, inventory: inv,
  });
  let uid = 1;
  const msg = (fromId: number, text: string, chat: { id: number; type: string; title?: string } = { id: fromId, type: "private" }) =>
    bot.handleUpdate({ update_id: uid++, message: { message_id: uid, date: 0, chat, from: { id: fromId, is_bot: false, first_name: "Юля" }, text, ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}) } } as unknown as Update);
  const replies = () => botCalls.filter((x) => x.method === "sendMessage").map((x) => String(x.payload.text ?? ""));
  const lineA = () => prisma.inventoryLine.findFirstOrThrow({ where: { inventoryId: monthly!.inventory.id, sku: SKU_A } });
  const expectedA = (await prod(pA.id)).stockQty!;
  await msg(555, `${SKU_A} 5`);
  assert((await lineA()).counted === null, "клієнт не може вносити підрахунок");
  await msg(ADMINS[0]!, `${SKU_A} 5`, { id: -1009990001, type: "supergroup", title: "Група" });
  assert((await lineA()).counted === null, "у групі — не приймається (лише особистий чат)");
  botCalls.length = 0;
  await msg(ADMINS[0]!, `${SKU_A} ${expectedA + 3}\n${SKU_B}: 0`);
  const la = await lineA();
  assert(la.counted === expectedA + 3 && la.expected === expectedA && la.diff === 3 && /Записав 2/.test(replies()[0] ?? ""), `адмін в особистих: «${SKU_A} ${expectedA + 3}» → записано, різниця +3`, { la, r: replies() });
  assert(!ingested.some((t) => t.includes(`${SKU_B}: 0`)), "підрахунок адміна не пішов у розбір замовлень", ingested);
  botCalls.length = 0;
  await msg(ADMINS[0]!, "/inventory");
  assert(/пораховано 2 з/.test(replies()[0] ?? ""), "/inventory — скільки пораховано", replies());
  botCalls.length = 0;
  await msg(ADMINS[0]!, "Привіт, як справи?");
  assert(!replies().some((t) => /Записав/.test(t)), "звичайне повідомлення адміна — не підрахунок");

  // CRM: внести, закрити, звіт.
  const cur = await call("GET", "/api/crm/warehouse/inventory", MM);
  assert(cur.status === 200 && cur.json.current?.id === String(monthly!.inventory.id), "CRM «Інвентаризація»: відкрита щомісячна");
  const cntC = await call("POST", `/api/crm/warehouse/inventory/${monthly!.inventory.id}/counts`, MM, { entries: [{ productId: String(pC.id), counted: 7 }] });
  assert(cntC.status === 200 && cntC.json.inventory.lines.find((l: { sku: string }) => l.sku === SKU_C)?.counted === 7, "CRM: менеджер вносить кількість");
  assert((await call("POST", `/api/crm/warehouse/inventory/${monthly!.inventory.id}/counts`, MM, { entries: [{ sku: "no-such", counted: 1 }] })).status === 400, "невідомий товар — 400");
  assert((await call("POST", `/api/crm/warehouse/inventory/${monthly!.inventory.id}/counts`, V, { entries: [{ productId: String(pC.id), counted: 1 }] })).status === 403, "перегляд не вносить");
  // Між підрахунком і закриттям — ще замовлення й відправка: різниця застосовується до поточного залишку.
  const o4 = await call("POST", "/api/crm/orders", MM, orderBody([{ sku: SKU_A, qty: 1 }]));
  await call("PATCH", `/api/crm/orders/${o4.json.order.id}`, MM, { status: "SHIPPED" });
  const beforeClose = (await prod(pA.id)).stockQty!;
  botCalls.length = 0;
  await msg(ADMINS[0]!, "готово");
  const closed = await prisma.inventoryCount.findUniqueOrThrow({ where: { id: monthly!.inventory.id } });
  const report = closed.report as { counted: number; plus: number; minus: number; diffUnits: number; diffValue: number };
  const afterA = await prod(pA.id);
  const afterB = await prod(pB.id);
  const afterC = await prod(pC.id);
  assert(closed.status === "CLOSED" && /закрито/.test(replies()[0] ?? ""), "«готово» в боті закриває інвентаризацію", replies());
  assert(afterA.stockQty === beforeClose + 3, "різниця (+3) додана до поточного залишку (з урахуванням відправки після підрахунку)", { beforeClose, after: afterA.stockQty });
  assert(afterB.stockQty === 0 && afterC.stockQty === 7, "нестача списана; товар без обліку отримав пораховане (7)", { b: afterB.stockQty, c: afterC.stockQty });
  assert(report.counted === 3 && report.plus === 2 && report.minus === 1 && report.diffUnits === 3 - 1 + 7, "звіт збережено: пораховано, надлишок, нестача, різниця", report);
  const invMv = await prisma.stockMovement.findMany({ where: { inventoryId: monthly!.inventory.id } });
  assert(invMv.length === 3 && invMv.every((m) => m.kind === "inventory" && m.reason === "Інвентаризація 2026-12" && m.actor.startsWith("telegram:6967457696")), "рухи «Інвентаризація 2026-12» з автором", invMv.map((m) => [m.sku, m.qty, m.actor]));
  assert(tgCalls.filter((x) => x.method === "sendMessage" && /закрито/.test(x.text)).every((x) => ADMINS.includes(x.chat)) && !tgCalls.some((x) => OBSERVE_CHATS.includes(x.chat)), "звіт — лише в особисті; у робочі групи нічого");
  assert((await call("POST", `/api/crm/warehouse/inventory/${monthly!.inventory.id}/close`, MM)).status === 400, "повторне закриття — 400 (застосовано один раз)");

  const manual = await call("POST", "/api/crm/warehouse/inventory", MM);
  assert(manual.status === 201 && manual.json.inventory.source === "manual", "CRM: «Почати інвентаризацію» вручну");
  assert((await call("POST", "/api/crm/warehouse/inventory", MM)).json.created === false, "друга відкрита — не створюється (повертає наявну)");
  const mid = manual.json.inventory.id as string;
  const curB = (await prod(pB.id)).stockQty!;
  await call("POST", `/api/crm/warehouse/inventory/${mid}/counts`, MM, { entries: [{ productId: String(pB.id), counted: curB + 2 }] });
  const cl = await call("POST", `/api/crm/warehouse/inventory/${mid}/close`, MM);
  assert(cl.status === 200 && cl.json.report.diffUnits === 2 && (await prod(pB.id)).stockQty === curB + 2, "CRM: закрити → залишок оновлено, звіт", cl.json.report);
  const lastInv = await prisma.stockMovement.findFirst({ where: { inventoryId: BigInt(mid) } });
  assert(lastInv?.actorName === "Олена", "автор корекції — ім'я менеджера");
  const cancelOpen = await call("POST", "/api/crm/warehouse/inventory", MM);
  assert((await call("POST", `/api/crm/warehouse/inventory/${cancelOpen.json.inventory.id}/cancel`, MM)).status === 200, "скасувати інвентаризацію");
  const sup = await call("PATCH", "/api/crm/warehouse/settings", T, { suppliesGroup: true });
  assert(sup.status === 200 && sup.json.supplies.enabled === true && sup.json.supplies.chatMode === "OBSERVE" && sup.json.supplies.active === false, "власник вмикає опцію; CRM показує, що ПОСТАВКИ у «Спостереженні» → піде в особисті", sup.json.supplies);
  await call("PATCH", "/api/crm/warehouse/settings", T, { suppliesGroup: false });
  assert((await c.telegramChats.modeOf(SUPPLIES)) === "OBSERVE", "режим ПОСТАВКИ не змінився");

  // ── Діалоги: ім'я менеджера ──
  // 18.12.2026: Telegram — типово єдиний увімкнений канал «Діалогів» (Instagram вимкнений → «канал вимкнено»).
  const conv = await c.conversationService.recordIncoming({ channel: "TELEGRAM", externalThreadId: `s9-${Date.now()}`, externalId: `s9m-${Date.now()}`, text: "Привіт" });
  await prisma.message.create({ data: { conversationId: conv.conversation.id, direction: "OUT", author: "manager:s9olena", text: "Добрий день!" } });
  const cv = await call("GET", `/api/crm/conversations/${conv.conversation.id}`, MM);
  assert(cv.json.conversation.messages.some((m: { author: string; authorName: string }) => m.author === "manager:s9olena" && m.authorName === "Олена"), "у «Діалогах» — ім'я менеджера");
  await prisma.conversation.delete({ where: { id: conv.conversation.id } });

  // ── Аналітика (HTTP) ──
  console.log("\n— Аналітика");
  for (const e of ["page_view", "product_view", "add_to_cart"] as const) await c.site.track({ e, sid: "s9session0001" });
  const fr = await c.site.funnelRange(7);
  assert(fr.days.length === 7 && fr.total.visitors >= 1 && fr.total.carts >= 1, "воронка за період: унікальні сесії за всі дні", fr.total);
  const an = await call("GET", "/api/crm/analytics?days=30", T);
  assert(an.status === 200 && an.json.totals.orders >= 3 && an.json.heatmap.length === 7 && Array.isArray(an.json.sales.byModel) && an.json.funnel?.steps.length === 5, "«Аналітика»: продажі, воронка, теплова дувта", an.json.totals);
  assert(an.json.sales.byModel.some((r: { key: string }) => r.key === "Quencher 40oz") && typeof an.json.marketing.spend === "number" && "roas" in an.json.marketing && "rate" in an.json.marketing.buyout, "за моделлю, витрати, ROAS, викуп наложки", an.json.marketing);
  assert((await call("GET", "/api/crm/analytics?days=0", T)).status === 400, "невірний період — 400");
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => { fetched++; throw new Error("no network"); }) as typeof fetch;
  const offer = await call("POST", "/api/crm/analytics/market", T, { competitor: "Rozetka", url: "https://rozetka.com.ua/stanley-quencher", price: 1390, productSku: SKU_A, seenAt: "2026-12-10" });
  const badUrl = await call("POST", "/api/crm/analytics/market", T, { competitor: "X", url: "javascript:alert(1)", price: 100 });
  const board = await call("GET", "/api/crm/analytics/market", T);
  globalThis.fetch = realFetch;
  assert(offer.status === 201 && badUrl.status === 400 && fetched === 0, "ціни конкурентів вносяться вручну; сервер нічого не завантажує", { offer: offer.status, bad: badUrl.status, fetched });
  const row = board.json.items.find((x: { competitor: string }) => x.competitor === "Rozetka");
  assert(row?.ourPrice === 1490 && row.diff === 100 && row.verdict === "pricier", "порівняння: наша 1490 ₴ проти їхніх 1390 ₴", row);
  assert((await call("PATCH", `/api/crm/analytics/market/${row.id}`, T, { price: 1590 })).json.offer.price === 1590, "редагування запису");
  assert((await call("DELETE", `/api/crm/analytics/market/${row.id}`, T)).status === 200 && (await call("DELETE", `/api/crm/analytics/market/${row.id}`, T)).status === 404, "видалення запису");

  // ── Прибирання ──
  await app.close();
  await prisma.inventoryCount.deleteMany();
  await prisma.competitorOffer.deleteMany();
  await prisma.stockMovement.deleteMany({ where: { sku: { startsWith: "s9-" } } });
  await prisma.order.deleteMany({ where: { phone: "+380500000056" } });
  await prisma.product.deleteMany({ where: { sku: { startsWith: "s9-" } } });
  await prisma.staffUser.deleteMany({ where: { login: { startsWith: "s9" } } });
  await prisma.setting.deleteMany({ where: { key: { in: ["inventory.suppliesGroup", "tg.adminUnreachable"] } } });
  console.log(`\n${failed ? "❌" : "✅"} stage9: ${passed} passed, ${failed} failed`);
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
