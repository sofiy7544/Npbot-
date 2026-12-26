/**
 * HTTP surface of the hub:
 *
 *   GET  /health                         Postgres + Redis probe (Railway healthcheck)
 *   POST /api/orders                     order from the site (docs/order-api.js)
 *   POST /api/tg/order                   same, legacy payload of docs/premium-patch.js
 *   GET  /api/np/cities?q=               NP city autocomplete for checkout
 *   GET  /api/np/warehouses?cityRef=&type=branch|postomat&q=
 *   GET  /api/catalog                    актуальні ціни/наявність із CRM → «Товари» (для сайту)
 *   POST /api/crm/login                  вхід у CRM (власник або співробітник) → токен сесії
 *   /api/crm/*                           CRM API (Bearer токен сесії або ADMIN_API_TOKEN) — see crm-routes.ts
 *   GET|POST /webhooks/meta              Messenger + Instagram Direct webhook — see meta-routes.ts
 *   GET  /crm                            CRM web UI (server/public/crm); /crm/ → 302 /crm
 *   GET  /media/:file                    картинки автопілота (публічно — Meta забирає їх за посиланням)
 *   Етап 10: GET /media/lib/:id(.jpg|_thumb.jpg), GET /api/public/media?tag=site, POST /api/public/waitlist,
 *            /api/crm/{settings/requisites, clients, media, waitlist} — see stage10-routes.ts
 *   Етап 12: GET /tg/ (Mini App), GET /api/tg/miniapp/catalog, POST /api/tg/miniapp/order|waitlist — see miniapp-routes.ts
 *   Етап 5: /api/crm/integrations/*, /api/crm/live (SSE), /api/integrations/meta/callback,
 *           GET /api/public/catalog, POST /api/public/track — see integration-routes.ts, live-routes.ts
 */
import { SITE_FAKE_PHONE_MESSAGE, isSiteCheckout, sitePhoneLooksFake } from "../../domain/site-payment.js";
import type { SocialService } from "../../application/use-cases/social/SocialService.js";
import type { SocialBrowserService } from "../../application/use-cases/social/SocialBrowserService.js";
import { registerHelperRoutes } from "./social-browser-routes.js";
import { isRestrictedWarehouse } from "../../domain/np-warehouses.js";
import type { ObservedMessageStore } from "../../infrastructure/telegram/ChatModeGuard.js";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type { AppConfig } from "../../shared/config.js";
import type { NovaPoshtaClient } from "../../application/ports/nova-poshta.js";
import type { OrderService } from "../../application/use-cases/orders/OrderService.js";
import type { CreateTtnForOrderUseCase } from "../../application/use-cases/orders/CreateTtnForOrderUseCase.js";
import type { SyncOrderStatusesUseCase } from "../../application/use-cases/orders/SyncOrderStatusesUseCase.js";
import { isCallbackOrder, OrderBodySchema, siteOrderToInput } from "./site-order.js";
import { registerCrmRoutes } from "./crm-routes.js";
import { registerMetaWebhook } from "./meta-routes.js";
import { registerMonoWebhook, type MonoWebhookDeps } from "./mono-routes.js";
import type { ConversationService } from "../../application/use-cases/conversations/ConversationService.js";
import type { HandleIncomingMessageUseCase } from "../../application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { ProductService } from "../../application/use-cases/admin/ProductService.js";
import type { SettingsService } from "../../application/use-cases/admin/SettingsService.js";
import type { StaffService } from "../../application/use-cases/admin/StaffService.js";
import type { DashboardService } from "../../application/use-cases/admin/DashboardService.js";
import type { TelegramChatService } from "../../application/use-cases/admin/TelegramChatService.js";
import type { Catalog, CatalogItem } from "../../infrastructure/catalog/Catalog.js";
import type { MarketingDeps } from "./marketing-routes.js";
import type { ThreadsDepsHttp } from "./threads-routes.js";
import type { WarehouseDepsHttp } from "./warehouse-routes.js";
import type { AnalyticsService } from "../../application/use-cases/analytics/AnalyticsService.js";
import type { FinanceService } from "../../application/use-cases/finance/FinanceService.js";
import type { PurchaseService } from "../../application/use-cases/purchases/PurchaseService.js";
import { registerPublicStage5Routes, type IntegrationDeps } from "./integration-routes.js";
import { registerLiveStream, type LiveDeps, type LiveTokens } from "./live-routes.js";
import { registerPublicStage10Routes, type Stage10DepsHttp } from "./stage10-routes.js";
import { registerMiniAppRoutes, type MiniAppDepsHttp } from "./miniapp-routes.js";
import { MediaStore } from "../../infrastructure/media/ContentRenderer.js";
import { makeLogger } from "../../shared/logger.js";
import { shownOldPrice } from "../../domain/product-specs.js";
import { amountDueNow } from "../../domain/miniapp.js";
import { parseSiteOrderToken, siteOrderToken } from "../../domain/site-order-token.js";
import { clientIp } from "../../shared/client-ip.js";
import { deferPublicReserve } from "../../application/use-cases/warehouse/stock-rules.js";

const log = makeLogger("http");

export type HttpDeps = {
  cfg: AppConfig;
  prisma: PrismaClient;
  redis: Redis;
  np: NovaPoshtaClient;
  orders: OrderService;
  /** Еквайринг Mono: посилання на оплату з проставленою сумою для замовлень із сайту. null — не налаштовано. */
  payLink?: (o: { amountUah: number; reference: string; destination: string }) => Promise<string | null>;
  /** 26.12.2026: посилання не створилось — сказати адмінам (один раз на замовлення). */
  payLinkFailed?: (o: { id: bigint; number: string }, due: number) => Promise<void>;
  /** Ключ підпису міток замовлень із сайту (кнопка «Статус замовлення в Telegram», повтор посилання на оплату). */
  siteOrderKey?: () => string;
  createTtn: CreateTtnForOrderUseCase;
  /** 18.12.2026: видалити ТТН (поки посилку не передано НП). */
  deleteTtn?: import("../../application/use-cases/orders/DeleteTtnForOrderUseCase.js").DeleteTtnForOrderUseCase;
  /** ТТН через підтвердження в групі Posta (коли ввімкнено й Posta ACTIVE). */
  ttnApproval?: import("../../application/use-cases/orders/TtnApprovalService.js").TtnApprovalService;
  sync: SyncOrderStatusesUseCase;
  conversations: ConversationService;
  /** null — вебхук Meta приймає події, але не обробляє (не повинно траплятися в проді). */
  incoming: HandleIncomingMessageUseCase | null;
  /** Етап 3: центр керування (товари, налаштування, співробітники, Telegram-групи, огляд). */
  admin: {
    products: ProductService;
    settings: SettingsService;
    staff: StaffService;
    dashboard: DashboardService;
    telegramChats: TelegramChatService;
    /** Етап 5: повідомлення з чатів у режимі «Спостереження». */
    observed?: ObservedMessageStore;
    catalog: Catalog;
    /** Каталог сайту (для «Додати нові з сайту»). */
    fetchSiteCatalog: () => Promise<CatalogItem[]>;
  };
  /** Етап 4: реклама, сторінки, автопілот. Не задано — вкладка «Маркетинг» вимкнена. */
  marketing?: MarketingDeps & { media: MediaStore };
  /** Етап 5: інтеграції з CRM, «Схема» в реальному часі, сайт (каталог, аналітика). */
  stage5?: { integration: IntegrationDeps; live: LiveDeps; tokens: LiveTokens };
  /** Етап 7: Threads (статистика, спостерігач, чернетки відповідей). */
  threads?: ThreadsDepsHttp;
  /** Етап 9: склад та інвентаризація («Товари» → «Склад»). */
  warehouse?: WarehouseDepsHttp;
  /** Етап 9: «Аналітика» (лише власник). */
  analytics?: AnalyticsService;
  /** Фінанси: собівартість, витрати, прибуток (лише власник). */
  finance?: FinanceService;
  purchases?: PurchaseService;
  social?: SocialService;
  socialBrowser?: SocialBrowserService;
  /** Етап 10: реквізити ФОП, клієнти, медіатека, лист очікування. */
  stage10?: Stage10DepsHttp;
  /** Етап 12: магазин усередині Telegram (Mini App /tg/). */
  miniapp?: MiniAppDepsHttp;
  /** Еквайринг Mono: вебхук статусу оплати. */
  mono?: MonoWebhookDeps;
};

/** server/public — works from src/ (tsx) and dist/ (node) alike. */
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../public");
const CRM_FILES: Record<string, string> = {
  "app.js": "application/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
  "i18n.js": "application/javascript; charset=utf-8",
  "schema.js": "application/javascript; charset=utf-8",
  "swarm.js": "application/javascript; charset=utf-8",
  "seasons.js": "application/javascript; charset=utf-8",
};

async function probe(fn: () => Promise<unknown>, ms = 2000): Promise<{ ok: boolean; error?: string }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`timeout ${ms}ms`)), ms);
      }),
    ]);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

export async function buildHttpServer(deps: HttpDeps): Promise<FastifyInstance> {
  const { cfg } = deps;
  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 256 * 1024 });

  // BigInt ids і Prisma Decimal → JSON
  app.setReplySerializer((payload) =>
    JSON.stringify(payload, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  );

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
      },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  });

  const devOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // curl, same-origin
      if (cfg.SITE_ORIGINS.includes(origin)) return cb(null, true);
      if (cfg.NODE_ENV !== "production" && devOrigin.test(origin)) return cb(null, true);
      cb(null, false);
    },
    methods: ["GET", "POST", "PATCH", "DELETE"],
    maxAge: 600,
  });

  await app.register(rateLimit, {
    global: false,
    keyGenerator: (req) => clientIp(req), // не підроблюваний X-Forwarded-For (див. shared/client-ip.ts)
    // Відповідь українською (типово плагін пише англійською «Rate limit exceeded…», а CRM і сайт показують її як є).
    errorResponseBuilder: (_req, ctx) => {
      const sec = Math.max(1, Math.ceil(ctx.ttl / 1000));
      return Object.assign(new Error(`Забагато спроб. Спробуйте ще раз через ${sec} с.`), { statusCode: 429 });
    },
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    if (status >= 500) log.error({ err: error.stack, url: req.url.split("?")[0] }, "http.error"); // без query: там бувають ?k= / ?code=
    reply.code(status).send({ ok: false, error: status >= 500 ? "Внутрішня помилка сервера" : error.message });
  });

  // ── Health ─────────────────────────────────────────────────
  const startedAt = Date.now();
  app.get("/", async () => ({ status: "alive", uptimeSec: Math.round((Date.now() - startedAt) / 1000) }));
  app.get("/health", async (_req, reply) => {
    const [db, redis] = await Promise.all([
      probe(() => deps.prisma.$queryRaw`SELECT 1`),
      probe(() => deps.redis.ping()),
    ]);
    const healthy = db.ok && redis.ok;
    // Аудит 19.12.2026: текст помилки драйвера (внутрішні адреси й порти) — лише в лог сервера, назовні — тільки ok.
    if (!healthy) log.warn({ postgres: db.error ?? null, redis: redis.error ?? null }, "health.degraded");
    reply.code(healthy ? 200 : 503);
    return { status: healthy ? "ok" : "degraded", uptimeSec: Math.round((Date.now() - startedAt) / 1000), checks: { postgres: { ok: db.ok }, redis: { ok: redis.ok } } };
  });

  // ── Orders from the site ───────────────────────────────────
  const orderRoute = {
    config: { rateLimit: { max: cfg.ORDER_RATE_LIMIT_PER_MIN, timeWindow: "1 minute" } },
  };
  /** tweak — етап 12: Mini App підміняє джерело / utm / externalId (Telegram-користувач). */
  const acceptOrder = async (
    body: unknown,
    actor: string,
    tweak?: (input: ReturnType<typeof siteOrderToInput>) => void,
  ): Promise<{ code: number; body: Record<string, unknown>; orderId?: bigint; created?: boolean }> => {
    const parsed = OrderBodySchema.safeParse(body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return { code: 400, body: { ok: false, error: `Невірні дані замовлення: ${first?.path.join(".")} — ${first?.message}` } };
    }
    if (parsed.data.website) {
      log.warn({ actor }, "order.honeypot");
      return { code: 200, body: { ok: true } }; // бот — мовчки ігноруємо
    }
    // Етап 7: order.mode / shipping.method = "callback" — «Передзвонити» (лендинг /go/).
    const isCallback = isCallbackOrder(parsed.data.order);
    const input = siteOrderToInput(parsed.data);
    tweak?.(input);
    // 18.12.2026: лише сайт — явно вигаданий номер (067 000 00 00) не приймаємо.
    if (isSiteCheckout(input.externalId) && sitePhoneLooksFake(input.phone)) return { code: 400, body: { ok: false, error: SITE_FAKE_PHONE_MESSAGE } };
    // Етап 10 (рішення власника): ціни — ЛИШЕ з каталогу CRM («Товари»). Ціна з тіла сайту — лише для
    // артикулів, яких у CRM немає (позначка unknown_product); розбіжність із «Разом» сайту → total_mismatch.
    // 26.12.2026: артикул звіряємо без зайвих пробілів і регістру; не прочитали ціни — замовлення не приймаємо
    // (раніше мовчки бралась ціна з запиту).
    const crm = await deps.prisma.product
      // Аудит 18.12.2026: і прихований (неактивний) товар — за ціною CRM, а не за ціною з запиту.
      .findMany({ where: { sku: { in: [...new Set(input.items.map((i) => i.sku.trim()))], mode: "insensitive" } }, select: { sku: true, price: true } })
      .catch((e) => {
        log.error({ err: String(e) }, "order.prices_failed");
        return null;
      });
    if (!crm) return { code: 503, body: { ok: false, error: "Не вдалося перевірити ціни — спробуйте, будь ласка, ще раз за хвилину." } };
    const exact = new Map(crm.map((p) => [p.sku, p]));
    const loose = new Map(crm.map((p) => [p.sku.toLowerCase(), p]));
    let unknownPrice = false;
    input.items = input.items.map((i) => {
      const p = exact.get(i.sku) ?? loose.get(i.sku.trim().toLowerCase());
      if (!p || p.price <= 0) unknownPrice = true;
      return p ? { ...i, sku: p.sku, ...(p.price > 0 ? { unitPrice: p.price } : {}) } : i;
    });
    // Аудит 18.12.2026: велике замовлення без входу не резервує склад до підтвердження менеджером.
    input.deferStock = deferPublicReserve(input.items);
    const r = await deps.orders.create(input, actor);
    if (!r.ok) return { code: r.error.code.startsWith("validation") ? 400 : 500, body: { ok: false, error: r.error.message } };
    // Еквайринг Mono: для нового замовлення (не «Передзвонити») — посилання на оплату з сумою до сплати.
    let payUrl: string | null = null;
    let payRetry = false;
    const o = r.value.order;
    // Повторне надсилання того самого замовлення (обрив зв'язку): покупець теж має отримати кнопку оплати — якщо це він
    // (телефон збігся). Інакше за чужим id замовлення віддали б його мітку.
    const same = (p: string) => p.replace(/\D/g, "").slice(-9);
    const own = r.value.created || same(o.phone) === same(input.phone);
    // Ціна товару не з CRM — посилання на оплату не даємо: суму спершу перевіряє менеджер.
    if (deps.payLink && own && !isCallback && !unknownPrice && (o.status === "NEW" || o.status === "CONFIRMED")) {
      const due = amountDueNow(o);
      if (due > 0) {
        payUrl = await deps
          .payLink({ amountUah: due, reference: String(o.id), destination: `Оплата замовлення ${o.number}` })
          .catch(() => null);
        payRetry = !payUrl;
        if (!payUrl) await deps.payLinkFailed?.(o, due).catch((e) => log.warn({ err: String(e) }, "order.pay_link_alert_failed"));
      }
    }
    const token = own && isSiteCheckout(o.externalId) ? siteOrderToken(o.id, deps.siteOrderKey?.() ?? "") : null;
    return {
      code: r.value.created ? 201 : 200,
      body: { ok: true, number: r.value.order.number, duplicate: !r.value.created, ...(isCallback ? { callback: true } : {}), ...(payUrl ? { payUrl } : {}), ...(payRetry && token ? { payRetry: true } : {}), ...(token ? { orderToken: token } : {}) },
      orderId: r.value.order.id,
      created: r.value.created,
    };
  };

  app.post("/api/orders", orderRoute, async (req, reply) => {
    const r = await acceptOrder(req.body, "site");
    return reply.code(r.code).send(r.body);
  });
  // 26.12.2026: Mono не відповів під час оформлення — кнопка «Отримати посилання на оплату» на сторінці «Дякуємо».
  app.post("/api/orders/pay-link", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = parseSiteOrderToken((req.body as { token?: unknown } | null)?.token as string | undefined, deps.siteOrderKey?.() ?? "");
    const o = id ? await deps.prisma.order.findUnique({ where: { id } }) : null;
    if (!o || !isSiteCheckout(o.externalId)) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено — напишіть нам, будь ласка." });
    if (o.status !== "NEW" && o.status !== "CONFIRMED") return reply.code(409).send({ ok: false, error: "Замовлення вже закрите або відправлене — напишіть нам, будь ласка." });
    const due = amountDueNow(o);
    if (due <= 0) return { ok: true, paid: true };
    // Ціна товару не з CRM — суму спершу перевіряє менеджер (як і під час оформлення).
    const unknown = await deps.prisma.orderEvent.findFirst({ where: { orderId: o.id, type: "warning", payload: { path: ["kind"], equals: "unknown_product" } }, select: { id: true } });
    if (o.callback || unknown || !deps.payLink) return reply.code(409).send({ ok: false, error: "Посилання на оплату надішле менеджер." });
    const payUrl = await deps.payLink({ amountUah: due, reference: String(o.id), destination: `Оплата замовлення ${o.number}` }).catch(() => null);
    if (!payUrl) return reply.code(502).send({ ok: false, error: "Банк поки не відповідає. Спробуйте ще раз за хвилину — менеджер уже знає." });
    return { ok: true, payUrl };
  });
  app.post("/api/tg/order", orderRoute, async (req, reply) => {
    const r = await acceptOrder(req.body, "site-legacy");
    return reply.code(r.code).send(r.body);
  });

  // ── Nova Poshta lookups for checkout ───────────────────────
  const npRoute = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  app.get("/api/np/cities", npRoute, async (req, reply) => {
    const q = z.object({ q: z.string().trim().max(60).default("") }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "q" });
    const r = await deps.np.searchCities(q.data.q, 10);
    // Етап 10: НП недоступна → 503 і порожній список; сайт показує звичайні текстові поля (адресу звірить менеджер).
    if (!r.ok) return reply.code(503).send({ ok: false, items: [], error: "Нова Пошта не відповідає — впишіть місто вручну" });
    return { ok: true, items: r.value.map((c) => ({ ref: c.ref, name: c.description, area: c.area })) };
  });
  app.get("/api/np/warehouses", npRoute, async (req, reply) => {
    const q = z
      .object({
        cityRef: z.string().trim().min(8).max(64),
        type: z.enum(["branch", "postomat"]).default("branch"),
        q: z.string().trim().max(60).optional(),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "cityRef/type" });
    const r = await deps.np.listWarehouses({ cityRef: q.data.cityRef, kind: q.data.type, query: q.data.q, limit: 50 });
    if (!r.ok) return reply.code(503).send({ ok: false, items: [], error: "Нова Пошта не відповідає — впишіть відділення вручну" });
    return {
      ok: true,
      // Етап 13: restricted — «тільки для мешканців» тощо (вони вже в кінці списку).
      items: r.value.map((w) => ({ ref: w.ref, number: w.number, name: w.description, address: w.shortAddress, restricted: isRestrictedWarehouse(w.description) })),
    };
  });

  // ── Каталог для сайту: ціни й наявність, якими керують у CRM ──
  app.get("/api/catalog", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (_req, reply) => {
    const items = deps.admin.catalog.all
      .filter((i) => i.status !== "hidden")
      .map((i) => ({ id: i.sku, name: i.name, price: i.price, compareAt: shownOldPrice(i), inStock: i.inStock, color: i.color, volume: i.volume }));
    return reply.header("cache-control", "public, max-age=60").send({ ok: true, source: deps.admin.catalog.loadedFrom, items });
  });

  // ── Етап 12: магазин у Telegram (Mini App /tg/) ────────────
  if (deps.miniapp) await registerMiniAppRoutes(app, { ...deps.miniapp, acceptOrder, orderRateLimit: cfg.ORDER_RATE_LIMIT_PER_MIN });

  // ── CRM ────────────────────────────────────────────────────
  await registerCrmRoutes(app, deps);
  // Social Browser: помічник на комп'ютері менеджера (власний токен, лише свої команди).
  if (deps.socialBrowser) await registerHelperRoutes(app, deps.socialBrowser);
  if (deps.stage10) await registerPublicStage10Routes(app, deps.stage10);
  if (deps.stage5) {
    await registerPublicStage5Routes(app, deps.stage5.integration);
    await registerLiveStream(app, deps.stage5.live, deps.stage5.tokens);
  }

  // ── Meta (Facebook Messenger + Instagram Direct) ──────────
  await registerMetaWebhook(app, { cfg, incoming: deps.incoming });

  // ── Еквайринг Mono (plata by mono) ────────────────────────
  if (deps.mono) await registerMonoWebhook(app, deps.mono);

  const sendCrmFile = async (name: string, type: string, reply: import("fastify").FastifyReply) => {
    const body = await readFile(join(PUBLIC_DIR, "crm", name));
    return reply.header("content-type", type).header("cache-control", "no-cache").send(body);
  };
  app.get("/crm", async (_req, reply) => sendCrmFile("index.html", "text/html; charset=utf-8", reply));
  app.get("/crm/", async (_req, reply) => reply.redirect("/crm", 302));

  // ── Картинки автопілота: Meta забирає їх за публічним посиланням ──
  const media = deps.marketing?.media;
  app.get("/media/:file", { config: { rateLimit: { max: 300, timeWindow: "1 minute" } } }, async (req, reply) => {
    const file = (req.params as { file: string }).file;
    let buf = media && MediaStore.isSafeName(file) ? await media.read(file) : null;
    // Диск Railway очищується при перезапуску — картинку публікації малюємо знову з тих самих даних.
    if (!buf && media && MediaStore.isSafeName(file)) buf = (await deps.marketing?.content.restoreImage(file)) ?? null;
    if (!buf) return reply.code(404).send({ ok: false, error: "not found" });
    return reply.header("content-type", "image/jpeg").header("cache-control", "public, max-age=86400").send(buf);
  });
  app.get("/crm/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    const type = CRM_FILES[file];
    if (!type) return reply.code(404).send({ ok: false, error: "not found" });
    return sendCrmFile(file, type, reply);
  });

  return app;
}

export async function startHttpServer(app: FastifyInstance, host: string, port: number): Promise<void> {
  await app.listen({ host, port });
  log.info({ host, port }, "http.listening");
}
