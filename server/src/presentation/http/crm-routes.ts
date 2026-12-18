/**
 * CRM API. Усе під /api/crm, крім POST /api/crm/login, вимагає `Authorization: Bearer <token>`:
 *   - токен сесії з /login (власник або співробітник), або
 *   - сам ADMIN_API_TOKEN (власник; так працюють скрипти й старі клієнти).
 * Порожній ADMIN_API_TOKEN → CRM вимкнена (503), ніколи не відкрита.
 *
 * Ролі: OWNER — усе; MANAGER — замовлення, діалоги, клієнти, товари; VIEWER — лише читання.
 * Налаштування, Telegram-групи та співробітників змінює лише OWNER.
 *
 * Етап 9: менеджери входять своїм логіном і паролем (власник створює їх у «Налаштування → Команда»).
 * Менеджеру — замовлення, діалоги, склад товарів і підтвердження контенту; НЕ доступні: налаштування
 * (навіть перегляд), інтеграції й ключі, витрати на рекламу, «Аналітика», ціни / створення / приховування
 * товарів і повторне ввімкнення Threads після «⛔ Зупинити все». Вхід — з лімітом спроб і блокуванням.
 */
import { amountDueNow } from "../../domain/miniapp.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { aiState } from "../../infrastructure/ai/provider.js";
import type { HttpDeps } from "./server.js";
import { actorOf, describeActor, StaffError, type Principal } from "../../application/use-cases/admin/StaffService.js";
import { SettingsPatchSchema } from "../../application/use-cases/admin/SettingsService.js";
import { codFee, shippingCost } from "../../domain/shop-rules.js";
import { isMockMode } from "../../infrastructure/nova-poshta/np-mock.js";
import { MARKETING_OWNER_ONLY, registerMarketingRoutes } from "./marketing-routes.js";
import { registerIntegrationRoutes } from "./integration-routes.js";
import { registerThreadsRoutes, THREADS_OWNER_ONLY } from "./threads-routes.js";
import { registerLiveCrmRoutes } from "./live-routes.js";
import { registerWarehouseRoutes, WAREHOUSE_OWNER_ONLY } from "./warehouse-routes.js";
import { registerAnalyticsRoutes } from "./analytics-routes.js";
import { registerStage10Routes } from "./stage10-routes.js";
import { registerFinanceRoutes } from "./finance-routes.js";
import { registerSocialRoutes } from "./social-routes.js";
import { registerSocialBrowserRoutes, SOCIAL_BROWSER_OWNER_ONLY } from "./social-browser-routes.js";
import { registerPurchaseRoutes } from "./purchase-routes.js";
import { serial } from "../../shared/serial.js";
import { BULK_MAX, BULK_ORDER_STATUSES, bulkOrderSkip, bulkSummary } from "../../domain/bulk-rules.js";

/** Ручні замовлення CRM створюються по одному (перевірка складу + резерв атомарні в межах процесу). */
const manualOrderQueue = serial();
import type { PrismaClient } from "@prisma/client";
import { clientIp } from "../../shared/client-ip.js";

const OrderStatusEnum = z.enum(["NEW", "CONFIRMED", "SHIPPED", "DELIVERED", "REFUSED", "RETURNED", "CANCELLED"]);
const DeliveryEnum = z.enum(["NP_BRANCH", "NP_POSTOMAT", "NP_COURIER"]);
const PaymentEnum = z.enum(["COD", "PREPAID", "ONLINE"]);
const RoleEnum = z.enum(["OWNER", "MANAGER", "VIEWER"]);
const nullableStr = (max: number) => z.string().trim().max(max).nullable();
const money = z.number().int().min(0).max(10_000_000);

const PatchSchema = z
  .object({
    status: OrderStatusEnum,
    /** Причина скасування — з вікна «Скасувати замовлення» (лише разом зі status CANCELLED). */
    cancelReason: z.string().trim().min(1).max(200),
    managerNote: nullableStr(2000),
    isPaid: z.boolean(),
    prepaidAmount: money,
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(5).max(30),
    email: nullableStr(200),
    deliveryType: DeliveryEnum,
    cityName: z.string().trim().min(1).max(120),
    cityRef: nullableStr(64),
    warehouseNumber: nullableStr(16),
    warehouseRef: nullableStr(64),
    warehouseText: nullableStr(300),
    courierAddress: nullableStr(300),
    paymentType: PaymentEnum,
    /** Етап 10: true — менеджер перевірив чек клієнта (знімає «чек отримано — перевірити»). */
    receiptChecked: z.literal(true),
    prepayRequired: money,
    /** Етап 7: відповідальний менеджер (id працівника); null — зняти. */
    assigneeId: z.string().regex(/^\d{1,18}$/).nullable(),
  })
  .partial()
  .strict();

const ManualOrderSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(5).max(30),
    email: nullableStr(200).optional(),
    deliveryType: DeliveryEnum,
    cityName: z.string().trim().min(1).max(120),
    cityRef: nullableStr(64).optional(),
    warehouseNumber: nullableStr(16).optional(),
    warehouseRef: nullableStr(64).optional(),
    warehouseText: nullableStr(300).optional(),
    courierAddress: nullableStr(300).optional(),
    paymentType: PaymentEnum,
    items: z
      .array(
        z.object({
          sku: z.string().trim().min(1).max(80),
          qty: z.number().int().min(1).max(100),
          /** Своя ціна за штуку (домовленість із клієнтом). Не задано — ціна з «Товарів». */
          unitPrice: money.optional(),
        }).strict(),
      )
      .min(1)
      .max(50),
    discount: money.optional(),
    /**
     * Етап 10: доставку оплачує покупець за тарифами НП (у суму не входить) → не задано = 0.
     * Можна вказати суму, якщо менеджер домовився інакше.
     */
    shippingCost: money.optional(),
    /** Етап 10: мінімальна передоплата для наложки. Не задано — за правилами (200 грн); 0 — без передоплати. */
    prepayRequired: money.optional(),
    prepaidAmount: money.optional(),
    comment: nullableStr(2000).optional(),
    managerNote: nullableStr(2000).optional(),
    conversationId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
    confirm: z.boolean().optional(),
    /** Продати більше, ніж вільно на складі (менеджер явно підтвердив). Без нього — 409 insufficient_stock. */
    allowOversell: z.boolean().optional(),
    /**
     * Етап 7: ключ створення (генерує форма один раз). Повтор з тим самим ключем (подвійний клік, повтор мережі)
     * повертає вже створене замовлення, а не друге (externalId "crm:<ключ>").
     */
    requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
    assigneeId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
  })
  .strict();

const ProductFields = {
  name: z.string().trim().min(1).max(200),
  model: z.string().trim().max(120),
  volume: z.string().trim().max(40),
  color: nullableStr(80),
  category: z.string().trim().max(80),
  price: z.number().int().min(1).max(1_000_000),
  oldPrice: z.number().int().min(1).max(1_000_000).nullable(),
  oldPriceVerified: z.boolean(),
  inStock: z.boolean(),
  stockQty: z.number().int().min(0).max(1_000_000).nullable(),
  isActive: z.boolean(),
  imageUrl: nullableStr(500),
  desc: z.string().trim().max(5000),
};
/** Етап 9: лише для PATCH — поріг «мало на складі» і причина зміни залишку (журнал руху). */
const ProductStockFields = {
  lowStockThreshold: z.number().int().min(0).max(100_000).nullable(),
  stockReason: z.string().trim().max(300),
};
const ProductCreateSchema = z
  .object({ sku: z.string().trim().min(1).max(80).regex(/^[\w.-]+$/, "лише латиниця, цифри, - _ ."), ...ProductFields })
  .partial({ model: true, volume: true, color: true, category: true, oldPrice: true, oldPriceVerified: true, inStock: true, stockQty: true, isActive: true, imageUrl: true, desc: true })
  .strict();
const ProductPatchSchema = z.object({ ...ProductFields, ...ProductStockFields }).partial().strict();

function parseId(raw: string): bigint | null {
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
}
const idOf = (req: FastifyRequest) => parseId((req.params as { id: string }).id);

function badRequest(reply: FastifyReply, error: z.ZodError) {
  const i = error.issues[0];
  return reply.code(400).send({ ok: false, error: `Невірні дані: ${i?.path.join(".") || "—"} — ${i?.message}` });
}

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}

/**
 * Лише власник: налаштування, Telegram-групи, співробітники, інтеграції (етап 5).
 * Етап 9: також перегляд налаштувань і «Аналітика» (виручка, витрати, ROAS).
 */
const OWNER_ONLY = [
  /^\/api\/crm\/staff/,
  /^\/api\/crm\/telegram-chats/,
  /^\/api\/crm\/telegram\//,
  /^\/api\/crm\/integrations/,
  /^\/api\/crm\/settings(\/|$)/,
  /^\/api\/crm\/analytics(\/|$)/,
  /^\/api\/crm\/finance(\/|$)/, // фінанси: собівартість, витрати, прибуток
  /^\/api\/crm\/(purchases|suppliers)(\/|$)/, // закупки й постачальники (ціни закупівлі)
];
/** Етап 9: витрати на рекламу (Meta Ads), створення товарів та імпорт із сайту — лише власник. */
const STAGE9_OWNER_ONLY: Array<{ method: string; path: RegExp }> = [
  { method: "GET", path: /^\/api\/crm\/marketing\/ads$/ },
  { method: "POST", path: /^\/api\/crm\/products$/ },
  { method: "POST", path: /^\/api\/crm\/products\/import-site$/ },
];
/**
 * Етап 10: імпорт клієнтів, вивантаження аудиторії в Meta, медіатека — лише власник.
 * (Реквізити ФОП — під /settings, теж лише власник.)
 */
const STAGE10_OWNER_ONLY: Array<{ method: string; path: RegExp }> = [
  { method: "POST", path: /^\/api\/crm\/clients\/(import|audience)$/ },
  { method: "GET", path: /^\/api\/crm\/media(\/|$)/ },
  { method: "POST", path: /^\/api\/crm\/media(\/|$)/ },
  { method: "PATCH", path: /^\/api\/crm\/media\// },
  { method: "DELETE", path: /^\/api\/crm\/media\// },
];
/**
 * Шлях для перевірки прав: без query, розкодований (як його бачить маршрутизатор). Повертає null, якщо
 * кодування зламане (такий запит маршрутизатор теж не обробив би коректно — відхиляємо).
 */
export function crmGuardPath(url: string): string | null {
  const raw = url.split("?")[0] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** Етап 9: що менеджер може змінити в товарі (лише склад). Ціни, назви, приховування — власник. */
const MANAGER_PRODUCT_FIELDS = new Set(["stockQty", "inStock", "lowStockThreshold", "stockReason"]);

// ── Етап 5: тема й мова CRM — для кожного користувача ──────────
// Сезонний ефект (seasons.js): null = «Авто» (за датою в Києві), "off" = вимкнено; інтенсивність null = «Ледь помітно».
export const SEASON_PREFS = ["winter", "spring", "summer", "autumn", "off"] as const;
export const SEASON_LEVELS = ["subtle", "normal"] as const;
export const PrefsSchema = z
  .object({
    theme: z.enum(["light", "dark", "stanley"]).nullable().optional(),
    lang: z.enum(["uk", "ru", "en"]).nullable().optional(),
    season: z.enum(SEASON_PREFS).nullable().optional(),
    seasonLevel: z.enum(SEASON_LEVELS).nullable().optional(),
  })
  .strict();
export type Prefs = {
  theme: "light" | "dark" | "stanley" | null;
  lang: "uk" | "ru" | "en" | null;
  season: (typeof SEASON_PREFS)[number] | null;
  seasonLevel: (typeof SEASON_LEVELS)[number] | null;
};
const OWNER_PREFS_KEY = "prefs.owner";

export function cleanPrefs(raw: unknown): Prefs {
  const r = PrefsSchema.safeParse(raw ?? {});
  const d = r.success ? r.data : {};
  return { theme: d.theme || null, lang: d.lang || null, season: d.season || null, seasonLevel: d.seasonLevel || null };
}

export async function loadPrefs(prisma: PrismaClient, p: Principal): Promise<Prefs> {
  if (p.kind === "owner") {
    const row = await prisma.setting.findUnique({ where: { key: OWNER_PREFS_KEY } }).catch(() => null);
    return cleanPrefs(row?.value);
  }
  const u = p.staffId ? await prisma.staffUser.findUnique({ where: { id: p.staffId }, select: { prefs: true } }).catch(() => null) : null;
  return cleanPrefs(u?.prefs);
}

async function savePrefs(prisma: PrismaClient, p: Principal, patch: Partial<Prefs>): Promise<Prefs> {
  const next = { ...(await loadPrefs(prisma, p)), ...patch };
  if (p.kind === "owner") {
    await prisma.setting.upsert({ where: { key: OWNER_PREFS_KEY }, create: { key: OWNER_PREFS_KEY, value: next, updatedBy: "owner" }, update: { value: next } });
  } else if (p.staffId) {
    await prisma.staffUser.update({ where: { id: p.staffId }, data: { prefs: next } });
  }
  return next;
}

export async function registerCrmRoutes(app: FastifyInstance, deps: HttpDeps): Promise<void> {
  const { cfg, orders, admin } = deps;
  const { staff } = admin;
  /** Відносні шляхи фото (img/…) — від адреси сайту, звідки береться каталог. */
  const imageBase = (() => {
    try {
      if (cfg.CATALOG_URL) return new URL(".", cfg.CATALOG_URL).href;
      return cfg.SITE_ORIGINS[0] ? `${cfg.SITE_ORIGINS[0].replace(/\/$/, "")}/` : "";
    } catch {
      return "";
    }
  })();

  // ── Вхід (без токена) ─────────────────────────────────────
  app.post("/api/crm/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!staff.enabled) return reply.code(503).send({ ok: false, error: "CRM вимкнена: задайте ADMIN_API_TOKEN на сервері" });
    const body = z
      .object({ login: z.string().trim().max(60).default(""), password: z.string().min(1).max(200) })
      .strict()
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ ok: false, error: "Введіть пароль" });
    const r = await staff.login(body.data.login, body.data.password, { ip: clientIp(req), userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300) });
    if (!r.ok && r.locked) {
      const min = Math.max(1, Math.ceil(r.retryAfterSec / 60));
      return reply.code(429).header("retry-after", String(r.retryAfterSec)).send({ ok: false, locked: true, retryAfterSec: r.retryAfterSec, error: `Забагато невдалих спроб. Спробуйте через ${min} хв.` });
    }
    if (!r.ok) return reply.code(401).send({ ok: false, error: "Невірний логін або пароль" });
    return { ok: true, token: r.token, user: { ...publicPrincipal(r.user), prefs: await loadPrefs(deps.prisma, r.user) } };
  });

  await app.register(async (crm) => {
    crm.addHook("onRequest", async (req, reply) => {
      if (!staff.enabled) {
        return reply.code(503).send({ ok: false, error: "CRM вимкнена: задайте ADMIN_API_TOKEN на сервері" });
      }
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
      const p = m ? await staff.authenticate(m[1]!.trim()) : null;
      if (!p) return reply.code(401).send({ ok: false, error: "Потрібен вхід" });
      req.principal = p;
      deps.stage5?.live.bus.touch(p.login, p.name, p.role);
      if (p.role === "VIEWER" && req.method !== "GET") {
        return reply.code(403).send({ ok: false, error: "Ваша роль — лише перегляд" });
      }
      // Аудит 18.12.2026: правила «лише власник» перевіряємо на РОЗКОДОВАНОМУ шляху — маршрутизатор Fastify
      // сам розкодовує %XX, тож «/api/crm/%73ettings» інакше обходив перевірку. HEAD = GET.
      const path = crmGuardPath(req.url);
      if (path == null) return reply.code(400).send({ ok: false, error: "Невірна адреса" });
      const method = req.method === "HEAD" ? "GET" : req.method;
      const ownerOnly =
        OWNER_ONLY.some((r) => r.test(path)) ||
        STAGE9_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
        WAREHOUSE_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
        MARKETING_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
        THREADS_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
        STAGE10_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
        SOCIAL_BROWSER_OWNER_ONLY.some((r) => r.method === method && r.path.test(path));
      if (ownerOnly && p.role !== "OWNER") {
        return reply.code(403).send({ ok: false, error: "Доступно лише власнику" });
      }
    });
    const actor = (req: FastifyRequest) => actorOf(req.principal!);
    /** Етап 9: службовий id («crm:olena», «manager:olena») → ім'я для журналу й «Діалогів». */
    const withNames = async () => {
      const names = await staff.names().catch(() => new Map<string, string>());
      return (a: string | null | undefined) => describeActor(a, names);
    };

    crm.post("/logout", async (req) => {
      const raw = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
      return { ok: true, revoked: await staff.logout(req.principal!, raw) };
    });

    // ── Маркетинг (етап 4) ──────────────────────────────────
    if (deps.marketing) await registerMarketingRoutes(crm, deps.marketing, actor, (req) => req.principal!.name);
    // ── Етап 7: Threads ─────────────────────────────────────
    if (deps.threads) await registerThreadsRoutes(crm, deps.threads, actor, (req) => `manager:${req.principal!.login}`);
    // ── Етап 9: склад та аналітика ──────────────────────────
    if (deps.warehouse) await registerWarehouseRoutes(crm, deps.warehouse, actor);
    if (deps.analytics) await registerAnalyticsRoutes(crm, deps.analytics, actor);
    // ── Етап 10: реквізити, клієнти, медіатека, лист очікування, «потрібен менеджер» ──
    if (deps.stage10) await registerStage10Routes(crm, deps.stage10, actor);
    // ── Фінанси (лише власник) ───────────────────────────────
    if (deps.finance) await registerFinanceRoutes(crm, deps.finance, actor);
    if (deps.purchases) await registerPurchaseRoutes(crm, deps.purchases, actor);
    // ── Social Engine: стан соцмереж, ручні звернення ──
    if (deps.social) await registerSocialRoutes(crm, deps.social, actor);
    if (deps.socialBrowser) await registerSocialBrowserRoutes(crm, deps.socialBrowser, actor);

    crm.get("/me", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => ({
      ok: true,
      user: { ...publicPrincipal(req.principal!), prefs: await loadPrefs(deps.prisma, req.principal!) },
      // 18.12.2026: які канали увімкнені в «Діалогах» — меню «Соцмережі» і підписи (для всіх ролей, не лише власника).
      dialogChannels: await admin.settings.get("dialogs.channels").catch(() => ["TELEGRAM"]),
    }));
    crm.patch("/me/prefs", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      const b = PrefsSchema.safeParse(req.body);
      if (!b.success) return badRequest(reply, b.error);
      const patch: Partial<Prefs> = {};
      if (b.data.theme !== undefined) patch.theme = b.data.theme;
      if (b.data.lang !== undefined) patch.lang = b.data.lang;
      if (b.data.season !== undefined) patch.season = b.data.season;
      if (b.data.seasonLevel !== undefined) patch.seasonLevel = b.data.seasonLevel;
      return { ok: true, prefs: await savePrefs(deps.prisma, req.principal!, patch) };
    });

    // ── Етап 5: інтеграції + «Схема» ─────────────────────────
    if (deps.stage5) {
      await registerIntegrationRoutes(crm, deps.stage5.integration, actor);
      await registerLiveCrmRoutes(crm, deps.stage5.live, deps.stage5.tokens);
      const bus = deps.stage5.live.bus;
      // Дії в CRM (усе, що змінює дані) — подія на вузлі «CRM».
      crm.addHook("onResponse", async (req, reply) => {
        if (req.method === "GET" || !req.principal || reply.statusCode >= 400) return;
        const path = req.routeOptions.url ?? "";
        if (path.startsWith("/api/crm/live") || path.startsWith("/api/crm/me")) return;
        bus.emitEvent({ node: "crm", kind: "action", text: `${req.principal.name}: ${crmActionLabel(req.method, path)}`, path: ["crm", "api", "postgres"] });
      });
    }

    // ── Огляд ───────────────────────────────────────────────
    crm.get("/stats", async () => ({ ok: true, ...(await orders.stats()) }));
    // Етап 7: замовлення й виручка за джерелами (utm_source) — «Маркетинг», поруч із витратами на рекламу.
    crm.get("/marketing/sources", async (req, reply) => {
      const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "days: 1–365" });
      return { ok: true, ...(await admin.dashboard.sources(q.data.days)) };
    });
    // Редизайн, крок 3: показники за період + порівняння з попереднім (картки головної панелі).
    crm.get("/dashboard/period", async (req, reply) => {
      const q = z.object({ days: z.coerce.number().pipe(z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)])).default(7) }).safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "days: 1, 7, 30 або 90" });
      return { ok: true, ...(await admin.dashboard.period(q.data.days)) };
    });
    crm.get("/dashboard", async (req) => {
      const m = deps.marketing;
      const site = deps.stage5?.integration.site;
      // Етап 9: витрати на рекламу — лише власнику.
      const owner = req.principal!.role === "OWNER";
      const [base, adsToday, content, funnel, online, siteOrders] = await Promise.all([
        admin.dashboard.overview(),
        m && owner ? m.ads.today().catch(() => null) : null,
        m ? m.content.overview().catch(() => null) : null,
        site ? site.funnel().catch(() => null) : null,
        site ? site.online().catch(() => null) : null,
        site ? site.ordersToday().catch(() => null) : null,
      ]);
      return {
        ok: true,
        ...base,
        // Етап 11: без підключеного рекламного акаунта — «Реклама не підключена», жодних демо-цифр.
        marketing: m ? { adsToday, content, adsDemo: m.ads.isDemo, adsConnected: !m.ads.isDemo } : null,
        site: site ? { funnel, online, ordersToday: siteOrders?.count ?? 0, lastOrderAt: siteOrders?.lastAt ?? null } : null,
      };
    });

    // ── Замовлення ──────────────────────────────────────────
    crm.get("/orders", async (req, reply) => {
      const q = z
        .object({
          status: OrderStatusEnum.optional(),
          source: z.enum(["SITE", "TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS", "TIKTOK", "MANUAL"]).optional(),
          callback: z.enum(["1", "0", "true", "false"]).transform((v) => v === "1" || v === "true").optional(),
          receipt: z.enum(["1", "true"]).transform(() => true).optional(),
          q: z.string().trim().max(100).optional(),
          page: z.coerce.number().int().min(1).optional(),
          pageSize: z.coerce.number().int().min(1).max(200).optional(),
          /** Етап 7: «me» — мої, «none» — без менеджера, або id працівника. */
          assignee: z.union([z.enum(["me", "none"]), z.string().regex(/^\d{1,18}$/)]).optional(),
        })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
      const { assignee, ...rest } = q.data;
      const assigneeId =
        assignee === undefined ? undefined : assignee === "none" ? null : assignee === "me" ? (req.principal!.staffId ?? null) : BigInt(assignee);
      return { ok: true, ...(await orders.list({ ...rest, ...(assigneeId !== undefined ? { assigneeId } : {}) })) };
    });

    crm.post("/orders", async (req, reply) => {
      const body = ManualOrderSchema.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const b = body.data;
      // Перевірка складу й створення замовлення — одна черга: інакше два одночасні замовлення
      // бачать той самий вільний залишок і обидва проходять (продано більше, ніж є).
      return manualOrderQueue(async () => {
      // Повтор того самого створення (подвійний клік / повтор мережі) — віддаємо вже створене, без перевірки складу.
      const externalId = b.requestId ? `crm:${b.requestId}` : null;
      if (externalId) {
        const existing = await deps.prisma.order.findUnique({ where: { externalId }, select: { id: true } });
        if (existing) return reply.code(200).send({ ok: true, duplicate: true, order: await orders.get(existing.id) });
      }
      const assigneeId = await assigneeOf(b.assigneeId);
      if (assigneeId === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });

      const products = await admin.products.findBySkus(b.items.map((i) => i.sku));
      const bySku = new Map(products.map((p) => [p.sku, p]));
      const missing = b.items.filter((i) => !bySku.has(i.sku)).map((i) => i.sku);
      if (missing.length) return reply.code(400).send({ ok: false, error: `Немає таких товарів: ${missing.join(", ")}` });
      // Склад: менеджер не продає більше, ніж вільно (фізичний − резерв), без явного підтвердження.
      // Товари без обліку (stockQty = null) не перевіряються.
      if (!b.allowOversell) {
        const want = new Map<string, number>();
        for (const i of b.items) want.set(i.sku, (want.get(i.sku) ?? 0) + i.qty);
        const shortages = [...want.entries()]
          .map(([s, qty]) => {
            const p = bySku.get(s)!;
            const free = p.stockQty == null ? null : p.stockQty - (p.reservedQty ?? 0);
            return { sku: s, name: p.name, qty, free };
          })
          .filter((x) => x.free != null && x.qty > x.free);
        if (shortages.length) {
          return reply.code(409).send({
            ok: false,
            code: "insufficient_stock",
            error: `Недостатньо на складі: ${shortages.map((x) => `${x.name} — вільно ${Math.max(0, x.free!)}, потрібно ${x.qty}`).join("; ")}`,
            shortages,
          });
        }
      }
      const items = b.items.map((i) => {
        const p = bySku.get(i.sku)!;
        return { sku: p.sku, name: p.name, color: p.color, qty: i.qty, unitPrice: i.unitPrice ?? p.price };
      });

      let source: "MANUAL" | "INSTAGRAM" | "FACEBOOK" | "TELEGRAM" | "THREADS" | "SITE" = "MANUAL";
      let conversationId: bigint | null = null;
      if (b.conversationId) {
        const conv = await deps.conversations.getConversation(BigInt(b.conversationId));
        if (!conv) return reply.code(400).send({ ok: false, error: "Діалог не знайдено" });
        conversationId = conv.id;
        source = conv.channel;
      }

      const goods = items.reduce((s, i) => s + i.unitPrice * i.qty, 0) - (b.discount ?? 0);
      const r = await orders.create(
        {
          source,
          externalId,
          assigneeId,
          conversationId,
          firstName: b.firstName,
          lastName: b.lastName,
          phone: b.phone,
          email: b.email ?? null,
          deliveryType: b.deliveryType,
          cityName: b.cityName,
          cityRef: b.cityRef ?? null,
          warehouseNumber: b.warehouseNumber ?? null,
          warehouseRef: b.warehouseRef ?? null,
          warehouseText: b.warehouseText ?? null,
          courierAddress: b.courierAddress ?? null,
          paymentType: b.paymentType,
          paymentMethod: "crm",
          items,
          discount: b.discount ?? 0,
          shippingCost: b.shippingCost ?? shippingCost(b.deliveryType, Math.max(0, goods)),
          codFee: codFee(b.paymentType),
          ...(b.prepayRequired !== undefined ? { prepayRequired: b.prepayRequired } : {}),
          comment: b.comment ?? null,
          raw: { createdIn: "crm", by: actor(req) },
        },
        actor(req),
      );
      if (!r.ok) return reply.code(r.error.code.startsWith("validation") ? 400 : 500).send({ ok: false, error: r.error.message });
      const id = r.value.order.id;
      const follow = {
        ...(b.confirm ? { status: "CONFIRMED" as const } : {}),
        ...(b.prepaidAmount ? { prepaidAmount: b.prepaidAmount } : {}),
        ...(b.managerNote ? { managerNote: b.managerNote } : {}),
      };
      if (Object.keys(follow).length) await orders.update(id, follow, actor(req));
      return reply.code(201).send({ ok: true, order: await orders.get(id) });
      });
    });

    crm.get("/orders/:id", async (req, reply) => {
      const id = idOf(req);
      const order = id ? await orders.get(id) : null;
      if (!order) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const name = await withNames();
      return { ok: true, order: { ...order, events: order.events.map((e) => ({ ...e, actorName: name(e.actor) })) } };
    });

    // ── Етап 7: відповідальні менеджери й масові дії ─────────
    /** id працівника → bigint; null — зняти; false — такого активного працівника немає. */
    const assigneeOf = async (raw: string | null | undefined): Promise<bigint | null | undefined | false> => {
      if (raw === undefined) return undefined;
      if (raw === null) return null;
      const u = await deps.prisma.staffUser.findUnique({ where: { id: BigInt(raw) }, select: { isActive: true, role: true } });
      return u?.isActive && u.role !== "VIEWER" ? BigInt(raw) : false;
    };

    /** Кого можна призначити відповідальним (усі ролі бачать імена; логіни й ролі — ні). */
    crm.get("/team", async (req) => ({
      ok: true,
      items: await deps.prisma.staffUser.findMany({ where: { isActive: true, role: { not: "VIEWER" } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      /** Хто я (id працівника; null — власник за токеном): форма ставить «відповідальний — я» за замовчуванням. */
      meId: req.principal!.staffId == null ? null : String(req.principal!.staffId),
    }));

    crm.post("/orders/bulk", async (req, reply) => {
      const b = z
        .object({
          ids: z.array(z.string().regex(/^\d{1,18}$/)).min(1).max(BULK_MAX),
          action: z.enum(["status", "assign"]),
          status: z.enum(BULK_ORDER_STATUSES).optional(),
          assigneeId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
        })
        .strict()
        .safeParse(req.body);
      if (!b.success) return badRequest(reply, b.error);
      const { ids, action, status } = b.data;
      if (action === "status" && !status) return reply.code(400).send({ ok: false, error: "Оберіть статус" });
      let assigneeId: bigint | null = null;
      if (action === "assign") {
        if (b.data.assigneeId === undefined) return reply.code(400).send({ ok: false, error: "Оберіть менеджера" });
        const a = await assigneeOf(b.data.assigneeId);
        if (a === false || a === undefined) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
        assigneeId = a;
      }
      const results: Array<{ id: string; ok: boolean; reason?: string }> = [];
      // По одному й послідовно: кожне замовлення проходить звичайний update (резерв / списання / події),
      // а черга спільна з ручним створенням — склад не рахується двічі.
      await manualOrderQueue(async () => {
        for (const raw of [...new Set(ids)]) {
          const id = BigInt(raw);
          const o = await deps.prisma.order.findUnique({ where: { id }, select: { status: true } });
          if (!o) { results.push({ id: raw, ok: false, reason: "не знайдено" }); continue; }
          if (action === "status") {
            const skip = bulkOrderSkip(o.status, status!);
            if (skip) { results.push({ id: raw, ok: false, reason: skip }); continue; }
          }
          const r = await orders.update(id, action === "status" ? { status: status! } : { assigneeId }, actor(req));
          results.push(r.ok ? { id: raw, ok: true } : { id: raw, ok: false, reason: r.error.message });
        }
      });
      return { ok: true, ...bulkSummary(results) };
    });

    crm.patch("/orders/:id", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const body = PatchSchema.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const { receiptChecked, assigneeId: rawAssignee, ...patch } = body.data;
      const assigneeId = rawAssignee === undefined ? undefined : await assigneeOf(rawAssignee);
      if (assigneeId === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
      const r = await orders.update(id, { ...patch, ...(assigneeId !== undefined ? { assigneeId } : {}), ...(receiptChecked ? { receiptAt: null } : {}) }, actor(req));
      if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 400).send({ ok: false, error: r.error.message });
      return { ok: true, order: await orders.get(id) };
    });

    // 18.12.2026 (власник): клієнти платять лише карткою — менеджер бере посилання monobank на суму «зараз»
    // (передоплата / уся сума) й надсилає клієнту сам (Instagram, дзвінок, замовлення з CRM). Банк сам повідомить про оплату.
    crm.post("/orders/:id/pay-link", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idOf(req);
      const o = id ? await deps.prisma.order.findUnique({ where: { id } }) : null;
      if (!o) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      if (o.isPaid || o.status === "CANCELLED" || ["DELIVERED", "REFUSED", "RETURNED"].includes(o.status)) {
        return reply.code(422).send({ ok: false, error: "Замовлення вже оплачене або закрите — посилання не потрібне" });
      }
      const due = amountDueNow(o);
      if (o.paymentType === "COD" && o.prepaidAmount >= due) return reply.code(422).send({ ok: false, error: "Передоплату вже отримано — решту клієнт сплатить на пошті" });
      if (!deps.payLink) return reply.code(503).send({ ok: false, error: "Еквайринг Mono не підключено (Налаштування → Реквізити ФОП → токен Mono)" });
      const url = await deps.payLink({ amountUah: due, reference: String(o.id), destination: `Оплата замовлення ${o.number}` }).catch(() => null);
      if (!url) return reply.code(502).send({ ok: false, error: "Mono не створив посилання — перевірте токен еквайрингу в Налаштуваннях" });
      await deps.prisma.orderEvent
        .create({ data: { orderId: o.id, type: "pay_link", actor: actor(req), payload: { amount: due } } })
        .catch(() => undefined);
      return { ok: true, url, amount: due };
    });

    crm.post("/orders/:id/ttn", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      // Перший час — лише з підтвердженням у групі Posta: тут тільки запит, ТТН створить «✅» у Posta.
      if (deps.ttnApproval && (await deps.ttnApproval.mode()) === "approval") {
        const q = await deps.ttnApproval.request(id, actor(req));
        if (!q.ok) return reply.code(q.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: q.error.message });
        return { ok: true, pending: true, already: q.value.already, order: await orders.get(id) };
      }
      const r = await deps.createTtn.execute(id, actor(req));
      if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: r.error.message });
      return { ok: true, ...r.value, order: await orders.get(id) };
    });

    // 18.12.2026 (власник): «видаляти, якщо раптом щось не так» — лише поки посилку не передано НП.
    crm.post("/orders/:id/ttn/delete", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      if (!deps.deleteTtn) return reply.code(503).send({ ok: false, error: "Видалення ТТН недоступне" });
      const r = await deps.deleteTtn.execute(id, actor(req));
      if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: r.error.message });
      return { ok: true, ...r.value, order: await orders.get(id) };
    });

    crm.post("/orders/:id/refresh-status", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const r = await deps.sync.refreshOrder(id, actor(req));
      return { ok: true, ...r, order: await orders.get(id) };
    });

    // ── Діалоги (Instagram / Facebook / Telegram) ─────────────
    const conversations = deps.conversations;
    const ChannelEnum = z.enum(["SITE", "TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS"]);
    const ConvStatusEnum = z.enum(["OPEN", "WAITING", "CLOSED"]);
    const aiReady = async () => Boolean(aiState(cfg).provider) && (await admin.settings.get("ai.enabled"));

    crm.get("/conversations", async (req, reply) => {
      const q = z
        .object({
          status: ConvStatusEnum.optional(),
          channel: ChannelEnum.optional(),
          q: z.string().trim().max(100).optional(),
          page: z.coerce.number().int().min(1).optional(),
          pageSize: z.coerce.number().int().min(1).max(200).optional(),
        })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
      const [list, unread, ai] = await Promise.all([conversations.list(q.data), conversations.unreadTotal(), aiReady()]);
      return { ok: true, ...list, unreadTotal: unread, aiConfigured: ai, aiKey: Boolean(aiState(cfg).provider) };
    });

    crm.get("/conversations/:id", async (req, reply) => {
      const id = idOf(req);
      const conversation = id ? await conversations.get(id) : null;
      if (!conversation || !id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      if (conversation.unreadCount > 0 && req.principal!.role !== "VIEWER") await conversations.markRead(id);
      const name = await withNames();
      const msgs = (conversation as { messages?: Array<{ author: string }> }).messages;
      const withAuthors = msgs ? { ...conversation, messages: msgs.map((m) => ({ ...m, authorName: name(m.author) })) } : conversation;
      return { ok: true, conversation: withAuthors, aiConfigured: await aiReady() };
    });

    crm.post("/conversations/:id/messages", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      const body = z.object({ text: z.string().trim().min(1).max(4000), privateReply: z.boolean().optional() }).strict().safeParse(req.body);
      if (!body.success) return reply.code(400).send({ ok: false, error: "Порожнє або задовге повідомлення" });
      const r = await conversations.managerReply(id, body.data.text, `manager:${req.principal!.login}`, { privateReply: body.data.privateReply === true });
      if (!r.ok) {
        const code = r.error.code === "db.not_found" ? 404 : r.error.code === "channel.window_closed" || r.error.code === "channel.approval_required" || r.error.code === "channel.disabled" ? 409 : 502;
        return reply.code(code).send({ ok: false, error: r.error.message });
      }
      return { ok: true, messages: r.value };
    });

    crm.patch("/conversations/:id", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      const body = z.object({ aiEnabled: z.boolean(), status: ConvStatusEnum }).partial().strict().safeParse(req.body);
      if (!body.success || !Object.keys(body.data).length) return reply.code(400).send({ ok: false, error: "Невірні дані" });
      const updated = await conversations.update(id, body.data);
      if (!updated) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      return { ok: true, conversation: updated };
    });

    // ── Клієнти ─────────────────────────────────────────────
    crm.get("/customers", async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional() }).safeParse(req.query);
      return { ok: true, items: await orders.customers({ q: q.success ? q.data.q : undefined }) };
    });

    crm.get("/customers/:id", async (req, reply) => {
      const id = idOf(req);
      const customer = id ? await orders.customer(id) : null;
      if (!customer) return reply.code(404).send({ ok: false, error: "Клієнта не знайдено" });
      return { ok: true, customer };
    });

    // ── Товари ──────────────────────────────────────────────
    crm.get("/products", async (req, reply) => {
      const q = z
        .object({ q: z.string().trim().max(100).optional(), filter: z.enum(["all", "active", "hidden", "out"]).optional() })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
      return { ok: true, items: await admin.products.list(q.data), catalogSource: admin.catalog.loadedFrom, imageBase };
    });

    crm.post("/products", async (req, reply) => {
      const body = ProductCreateSchema.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      if ((await admin.products.findBySkus([body.data.sku])).length) {
        return reply.code(409).send({ ok: false, error: "Товар з таким артикулом уже є" });
      }
      try {
        return reply.code(201).send({ ok: true, product: await admin.products.create(body.data) });
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") return reply.code(409).send({ ok: false, error: "Товар з таким артикулом уже є" });
        throw e;
      }
    });

    crm.patch("/products/:id", async (req, reply) => {
      const id = idOf(req);
      const body = ProductPatchSchema.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      // Етап 9: менеджер змінює лише склад (залишок, «в наявності», поріг); ціни й видимість — власник.
      if (req.principal!.role !== "OWNER") {
        const denied = Object.keys(req.body as object).filter((k) => !MANAGER_PRODUCT_FIELDS.has(k));
        if (denied.length) return reply.code(403).send({ ok: false, error: `Менеджер може змінювати лише залишки (не: ${denied.join(", ")})` });
      }
      if (!id || !(await admin.products.get(id))) return reply.code(404).send({ ok: false, error: "Товар не знайдено" });
      const { stockQty, stockReason, lowStockThreshold, ...rest } = body.data;
      const stock = deps.warehouse?.stock;
      try {
        // Залишок — через склад: рух у журналі з причиною й автором.
        if (stockQty !== undefined) {
          if (stock) await stock.setQty(id, stockQty, stockReason || "Зміна залишку в «Товарах»", actor(req));
          else (rest as Record<string, unknown>).stockQty = stockQty;
        }
        if (lowStockThreshold !== undefined && stock) await stock.setThreshold(id, lowStockThreshold);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply.code((e as { status?: number }).status ?? 400).send({ ok: false, error: msg });
      }
      const product = Object.keys(rest).length ? await admin.products.update(id, rest) : await admin.products.get(id);
      if (!product) return reply.code(404).send({ ok: false, error: "Товар не знайдено" });
      return { ok: true, product };
    });

    crm.post("/products/import-site", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (_req, reply) => {
      const items = await admin.fetchSiteCatalog();
      if (!items.length) return reply.code(502).send({ ok: false, error: "Не вдалося завантажити каталог сайту" });
      return { ok: true, ...(await admin.products.importMissing(items)) };
    });

    // ── Налаштування та інтеграції ──────────────────────────
    crm.get("/settings", async () => {
      const [settings, chats] = await Promise.all([admin.settings.all(), admin.telegramChats.orders()]);
      const base = cfg.PUBLIC_URL.replace(/\/$/, "");
      return {
        ok: true,
        settings,
        integrations: {
          telegram: {
            token: Boolean(cfg.TG_BOT_TOKEN),
            botRunning: Boolean(cfg.TG_BOT_TOKEN) && !cfg.TG_BOT_DISABLED,
            orderChats: chats.length,
            envChats: admin.telegramChats.envChats.length,
            customerChat: cfg.TG_CUSTOMER_CHAT,
            admins: cfg.ADMIN_TG_IDS.length,
          },
          novaPoshta: {
            mode: isMockMode() ? "mock" : "live",
            sender: Boolean(cfg.NP_SENDER_REF && cfg.NP_SENDER_CONTACT_REF && cfg.NP_SENDER_CITY_REF && cfg.NP_SENDER_WAREHOUSE_REF),
            statusSyncMinutes: cfg.STATUS_SYNC_MINUTES,
          },
          meta: {
            appSecret: Boolean(cfg.META_APP_SECRET),
            verifyToken: Boolean(cfg.META_VERIFY_TOKEN),
            pageToken: Boolean(cfg.META_PAGE_ACCESS_TOKEN),
            pageId: Boolean(cfg.META_PAGE_ID),
            webhookUrl: base ? `${base}/webhooks/meta` : null,
          },
          ai: (() => {
            const a = aiState(cfg);
            return { key: Boolean(a.provider), provider: a.chosen, model: a.model, label: a.label, effort: cfg.AI_EFFORT, enabled: settings["ai.enabled"] };
          })(),
          marketing: {
            adAccount: Boolean(cfg.META_AD_ACCOUNT_ID),
            adsToken: Boolean(cfg.META_ADS_TOKEN || cfg.META_PAGE_ACCESS_TOKEN),
            publish: Boolean(cfg.META_PAGE_ACCESS_TOKEN),
            publicUrl: /^https:\/\//.test(base),
            autopilot: settings["autopilot.enabled"],
          },
          catalog: { source: admin.catalog.loadedFrom, items: admin.catalog.all.length },
          site: { origins: cfg.SITE_ORIGINS, publicUrl: base || null, crmUrl: base ? `${base}/crm` : null },
        },
      };
    });

    crm.patch("/settings", async (req, reply) => {
      const body = SettingsPatchSchema.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      return { ok: true, settings: await admin.settings.update(body.data, actor(req)) };
    });

    // ── Telegram-групи (лише власник) ───────────────────────
    crm.get("/telegram-chats", async () => {
      const [rows, counts] = await Promise.all([admin.telegramChats.list(), admin.observed?.counts() ?? new Map<string, number>()]);
      return {
        ok: true,
        items: rows.map((r) => ({ ...r, observedCount: counts.get(String(r.chatId)) ?? 0 })),
        envChats: admin.telegramChats.envChats,
        canSend: admin.telegramChats.canSend,
      };
    });

    // Повідомлення з чатів «Спостереження»: найновіші спочатку, before — курсор «Ще».
    crm.get("/telegram/observed", async (req, reply) => {
      const q = z
        .object({
          chatId: z.string().regex(/^-?\d{1,18}$/).transform(Number),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          before: z.string().regex(/^\d{1,18}$/).transform((v) => BigInt(v)).optional(),
        })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "Вкажіть chatId (число)" });
      if (!admin.observed) return { ok: true, items: [], next: null };
      const page = await admin.observed.list(q.data.chatId, q.data.limit, q.data.before);
      return { ok: true, ...page };
    });

    crm.post("/telegram-chats", async (req, reply) => {
      const body = z
        .object({
          chatId: z.union([z.number().int(), z.string().regex(/^-?\d{1,18}$/)]).transform((v) => Number(v)),
          title: z.string().trim().max(120).optional(),
          notifyOrders: z.boolean().optional(),
          notifyDialogs: z.boolean().optional(),
          notifyContent: z.boolean().optional(),
        })
        .strict()
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ ok: false, error: "Вкажіть chat id групи (число, для груп починається з -100…)" });
      const { chatId, title, ...flags } = body.data;
      const chat = await admin.telegramChats.register({ id: chatId, title: title || null }, actor(req), flags);
      return reply.code(201).send({ ok: true, chat });
    });

    crm.patch("/telegram-chats/:id", async (req, reply) => {
      const id = idOf(req);
      const body = z
        .object({
          title: z.string().trim().max(120),
          notifyOrders: z.boolean(),
          notifyDialogs: z.boolean(),
          notifyContent: z.boolean(),
          isActive: z.boolean(),
          mode: z.enum(["OFF", "OBSERVE", "ACTIVE"]),
          /** 18.12.2026: «Оплати» — сюди бот пише кожну отриману оплату (група без іншого призначення). */
          paymentsLog: z.boolean(),
        })
        .partial()
        .strict()
        .safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const chat = id ? await admin.telegramChats.update(id, body.data) : null;
      if (!chat) return reply.code(404).send({ ok: false, error: "Групу не знайдено" });
      return { ok: true, chat };
    });

    crm.post("/telegram-chats/:id/test", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Групу не знайдено" });
      const r = await admin.telegramChats.sendTest(id, req.principal!.name);
      if (!r.ok) return reply.code(422).send(r);
      return r;
    });

    // ── Співробітники (лише власник) ────────────────────────
    const password = z.string().min(10, "пароль — щонайменше 10 символів").max(200);
    crm.get("/staff", async () => ({ ok: true, items: await staff.list() }));

    crm.post("/staff", async (req, reply) => {
      const body = z
        .object({
          login: z.string().trim().toLowerCase().min(3).max(40).regex(/^[a-z0-9._-]+$/, "лише латиниця, цифри, . _ -"),
          name: z.string().trim().min(1).max(80),
          role: RoleEnum,
          password,
        })
        .strict()
        .safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      try {
        return reply.code(201).send({ ok: true, user: await staff.create(body.data) });
      } catch (e) {
        if (e instanceof StaffError) return reply.code(409).send({ ok: false, error: e.message });
        throw e;
      }
    });

    crm.patch("/staff/:id", async (req, reply) => {
      const id = idOf(req);
      const body = z
        .object({ name: z.string().trim().min(1).max(80), role: RoleEnum, isActive: z.boolean(), password })
        .partial()
        .strict()
        .safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const user = id ? await staff.update(id, body.data, actor(req)) : null;
      if (!user) return reply.code(404).send({ ok: false, error: "Співробітника не знайдено" });
      return { ok: true, user };
    });

    // Етап 9: сесії співробітника — переглянути, завершити одну чи всі; зняти блокування входу.
    crm.get("/staff/:id/sessions", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Співробітника не знайдено" });
      return { ok: true, items: await staff.sessions(id) };
    });
    crm.post("/staff/:id/sessions/revoke", async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Співробітника не знайдено" });
      return { ok: true, revoked: await staff.revokeAll(id, actor(req)) };
    });
    crm.delete("/staff/sessions/:sid", async (req, reply) => {
      const sid = (req.params as { sid: string }).sid;
      if (!/^[\w-]{8,64}$/.test(sid) || !(await staff.revokeSession(sid, actor(req)))) return reply.code(404).send({ ok: false, error: "Сесію не знайдено" });
      return { ok: true };
    });
    crm.post("/staff/:id/unlock", async (req, reply) => {
      const id = idOf(req);
      if (!id || !(await staff.unlock(id))) return reply.code(404).send({ ok: false, error: "Співробітника не знайдено" });
      return { ok: true };
    });
  }, { prefix: "/api/crm" });
}

function crmActionLabel(method: string, path: string): string {
  const p = path.replace(/^\/api\/crm\//, "");
  const map: [RegExp, string][] = [
    [/^orders\/:id\/ttn/, "створено ТТН"],
    [/^orders\/:id/, "змінено замовлення"],
    [/^orders/, "нове замовлення вручну"],
    [/^conversations/, "відповідь у діалозі"],
    [/^products/, "змінено товари"],
    [/^warehouse\/inventory/, "інвентаризація"],
    [/^warehouse/, "склад"],
    [/^analytics/, "аналітика"],
    [/^logout/, "вихід"],
    [/^marketing/, "маркетинг"],
    [/^threads/, "Threads"],
    [/^integrations/, "інтеграції"],
    [/^settings/, "налаштування"],
    [/^staff/, "співробітники"],
    [/^telegram-chats/, "Telegram-групи"],
  ];
  return map.find(([r]) => r.test(p))?.[1] ?? `${method} ${p}`;
}

function publicPrincipal(p: Principal) {
  return { login: p.login, name: p.name, role: p.role, kind: p.kind };
}
