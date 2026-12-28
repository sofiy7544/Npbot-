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
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { aiState } from "../../infrastructure/ai/provider.js";
import type { HttpDeps } from "./server.js";
import { actorOf, describeActor, type Principal } from "../../application/use-cases/admin/StaffService.js";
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
import type { PrismaClient } from "@prisma/client";
import { clientIp } from "../../shared/client-ip.js";
import { badRequest, idOf, type CrmCtx } from "./route-helpers.js";
import { registerCrmOrderRoutes } from "./crm-orders-routes.js";
import { registerCrmProductRoutes } from "./crm-product-routes.js";
import { registerCrmAdminRoutes } from "./crm-admin-routes.js";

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
  // 19.12.2026: monobank — виписка ФОП (особистий токен власника). /settings і так лише власник — тут явно, на додачу.
  ...["GET", "PUT", "POST", "DELETE"].map((method) => ({ method, path: /^\/api\/crm\/settings\/mono-statement(\/|$)/ })),
];
/**
 * Шлях для перевірки прав: без query і без «#…», розкодований (як його бачить маршрутизатор). Повертає null,
 * якщо кодування зламане (такий запит маршрутизатор теж не обробив би коректно — відхиляємо).
 * Аудит 19.12.2026: find-my-way закінчує шлях на першому «?» АБО «#», тож «/api/crm/settings#x» потрапляв
 * у маршрут /settings, а перевірка бачила «/api/crm/settings#x» і не впізнавала його як «лише власник».
 */
export function crmGuardPath(url: string): string | null {
  const raw = url.split(/[?#]/)[0] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Шаблон маршруту, який реально спрацював (req.routeOptions.url, напр. «/api/crm/social/accounts/:id»), як шлях
 * для тих самих правил: кожен параметр «:x» (з можливим «(regex)») → «1» — підходить і під «[^/]+», і під «\d+».
 * Захист «на додачу» до crmGuardPath: параметр із «%2F», «%20», «%23» тощо маршрутизатор приймає (у :id), а в
 * розкодованому шляху він ламав якорі правил («…/accounts/5 », «…/campaigns/a/b/status»). null — маршрут не знайдено.
 */
export function crmRoutePath(routeUrl: string | undefined | null): string | null {
  if (!routeUrl) return null;
  return routeUrl.replace(/:[^/]+/g, "1");
}

/** Чи потрібна роль OWNER для цього методу й шляху (шлях — з crmGuardPath або crmRoutePath). HEAD = GET. */
export function crmOwnerOnly(rawMethod: string, path: string): boolean {
  const method = rawMethod === "HEAD" ? "GET" : rawMethod;
  return (
    OWNER_ONLY.some((r) => r.test(path)) ||
    STAGE9_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
    WAREHOUSE_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
    MARKETING_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
    THREADS_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
    STAGE10_OWNER_ONLY.some((r) => r.method === method && r.path.test(path)) ||
    SOCIAL_BROWSER_OWNER_ONLY.some((r) => r.method === method && r.path.test(path))
  );
}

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
      // Аудит 19.12.2026: ще й за шаблоном маршруту, що реально спрацював, — «лише власник», якщо збіглося хоч одне.
      const path = crmGuardPath(req.url);
      if (path == null) return reply.code(400).send({ ok: false, error: "Невірна адреса" });
      const routePath = crmRoutePath(req.routeOptions?.url);
      const ownerOnly = crmOwnerOnly(req.method, path) || (routePath != null && crmOwnerOnly(req.method, routePath));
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
        botDown: deps.stage5?.integration.integrations.botOutage() ?? null,
        // Етап 11: без підключеного рекламного акаунта — «Реклама не підключена», жодних демо-цифр.
        marketing: m ? { adsToday, content, adsDemo: m.ads.isDemo, adsConnected: !m.ads.isDemo } : null,
        site: site ? { funnel, online, ordersToday: siteOrders?.count ?? 0, lastOrderAt: siteOrders?.lastAt ?? null } : null,
      };
    });

    // ── Замовлення, товари, налаштування/групи/команда — окремі файли (18.12.2026) ──
    const ctx: CrmCtx = { actor, withNames, imageBase };
    await registerCrmOrderRoutes(crm, deps, ctx);
    await registerCrmProductRoutes(crm, deps, ctx);
    await registerCrmAdminRoutes(crm, deps, ctx);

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

    // Фото клієнту з CRM: завантаження картинки (base64) → сховище → надсилання в канал клієнта.
    crm.post("/conversations/:id/image", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idOf(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      const media = deps.stage10?.media;
      if (!media) return reply.code(503).send({ ok: false, error: "Сховище фото недоступне" });
      const base = (cfg.PUBLIC_URL || "").replace(/\/$/, "");
      if (!/^https:\/\//.test(base)) return reply.code(409).send({ ok: false, error: "Задайте PUBLIC_URL (https-адреса сервера) — месенджер забирає фото за посиланням" });
      const body = z.object({ data: z.string().min(10), caption: z.string().trim().max(1000).optional() }).strict().safeParse(req.body);
      if (!body.success) return reply.code(400).send({ ok: false, error: "Надішліть фото" });
      const raw = body.data.data.replace(/^data:[^;,]+;base64,/, "");
      if (raw.length > 12_000_000) return reply.code(413).send({ ok: false, error: "Фото більше 8 МБ — зменшіть і спробуйте ще раз" });
      let url: string;
      try {
        const up = await media.upload({ data: Buffer.from(raw, "base64"), by: actor(req) });
        url = base + up.item.url;
      } catch (e) {
        return reply.code((e as { status?: number }).status ?? 400).send({ ok: false, error: (e as Error).message });
      }
      const r = await conversations.managerImage(id, url, `manager:${req.principal!.login}`, body.data.caption);
      if (!r.ok) {
        const code = r.error.code === "db.not_found" ? 404 : r.error.code === "channel.window_closed" || r.error.code === "channel.approval_required" || r.error.code === "channel.disabled" || r.error.code === "channel.send_failed" ? 409 : 502;
        return reply.code(code).send({ ok: false, error: r.error.message });
      }
      return { ok: true, message: r.value };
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
