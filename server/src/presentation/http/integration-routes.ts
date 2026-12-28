/**
 * Етап 5 — HTTP:
 *
 * CRM (лише власник, усе під /api/crm/integrations):
 *   GET    /integrations                      картки інтеграцій (секрети — лише хвости ••••a1b2)
 *   POST   /integrations/telegram             { token } → getMe → збережено → бот перепідключився
 *   POST   /integrations/np                   { apiKey?, senderRef?, contactRef?, cityRef?, warehouseRef?, phone? }
 *   POST   /integrations/np/senders           { apiKey? } → відправники й контактні особи з кабінету НП
 *   POST   /integrations/ai                   { provider?, openaiKey?, openaiModel?, apiKey?, model?, effort? } → перевірка → збережено
 *   POST   /integrations/ai/models            { apiKey? } → моделі GPT для списку (ключ з форми або збережений)
 *   POST   /integrations/meta/app             { appId?, appSecret?, verifyToken? }
 *   POST   /integrations/meta/start           → посилання «Увійти через Facebook»
 *   GET    /integrations/meta/assets          сторінки, Instagram, рекламні акаунти (без токенів)
 *   POST   /integrations/meta/select          { pageId, instagram?, adAccountId? }
 *   POST   /integrations/meta/token           { token } — ручне підключення (токен сторінки або користувача)
 *   POST   /integrations/meta/webhooks        оновити підписки вебхука (сторінка + застосунок)
 *   POST   /integrations/meta/verify-token    показати Verify token (для налаштування вебхука; пишеться в журнал)
 *   POST   /integrations/threads/app          { appId?, appSecret? }   (етап 7)
 *   POST   /integrations/threads/start        → посилання «Підключити Threads» ({review:true} — + дозволи для App Review)
 *   POST   /integrations/threads/token        { token } — токен вручну (короткий подовжується до 60 днів)
 *   POST   /integrations/ads                  { adAccountId }
 *   POST   /integrations/site                 { siteUrl?, origins? }
 *   POST   /integrations/site/check           site-config.js + пробне замовлення (лише перевірка, нічого не зберігається)
 *   POST   /integrations/:id/test             перевірити
 *   DELETE /integrations/:id                  відключити
 *   POST   /integrations/:id/reset            повернути змінні сервера
 *   POST   /integrations/secrets-key/reveal   показати автоматично створений ключ шифрування (для SECRETS_KEY)
 *
 * Публічно:
 *   GET  /api/integrations/meta/callback      повернення з Facebook (state — захист від CSRF)
 *   GET  /api/integrations/threads/callback   повернення з Threads (етап 7, state — захист від CSRF)
 *   GET  /api/public/catalog                  ціни/наявність/видимість товарів для сайту (CORS, кеш 60 с)
 *   GET  /api/public/google-feed.xml          товарний файл для Google Merchant Center
 *   POST /api/public/track                    анонімні події сайту, ліміт запитів
 */
import { isSellable } from "../../domain/stock.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { RuntimeConfig } from "../../infrastructure/config/RuntimeConfig.js";
import { CARD_IDS, IntegrationError, type CardId, type IntegrationService } from "../../application/use-cases/integrations/IntegrationService.js";
import { MetaConnectError, type MetaConnect } from "../../application/use-cases/integrations/MetaConnect.js";
import { TrackSchema, type SiteService } from "../../application/use-cases/site/SiteService.js";
import { MetaApiError, explainMetaError, type MetaGraphClient } from "../../infrastructure/meta/MetaGraphClient.js";
import type { LiveBus } from "../../infrastructure/live/LiveBus.js";
import { OrderBodySchema, siteOrderToInput } from "./site-order.js";
import { Phone } from "../../domain/value-objects/Phone.js";
import { makeLogger } from "../../shared/logger.js";
import { ThreadsError, explainThreadsError, type ThreadsService } from "../../application/use-cases/threads/ThreadsService.js";
import { ThreadsApiError } from "../../infrastructure/threads/ThreadsClient.js";

const log = makeLogger("http.integrations");

export type IntegrationDeps = {
  prisma: PrismaClient;
  runtime: RuntimeConfig;
  integrations: IntegrationService;
  meta: MetaConnect;
  site: SiteService;
  bus: LiveBus;
  graph: MetaGraphClient;
  /** Етап 7. */
  threads?: ThreadsService | null;
};

const isCard = (s: string): s is CardId => (CARD_IDS as string[]).includes(s);
const str = (max: number) => z.string().trim().max(max);

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof IntegrationError) return reply.code(e.status).send({ ok: false, error: e.message, field: e.field ?? null });
  if (e instanceof MetaConnectError) return reply.code(e.status).send({ ok: false, error: e.message });
  if (e instanceof MetaApiError) return reply.code(502).send({ ok: false, error: explainMetaError(e) });
  if (e instanceof ThreadsError) return reply.code(e.status).send({ ok: false, error: e.message });
  if (e instanceof ThreadsApiError) return reply.code(502).send({ ok: false, error: explainThreadsError(e) });
  throw e;
}

function bad(reply: FastifyReply, e: z.ZodError) {
  const i = e.issues[0];
  return reply.code(400).send({ ok: false, error: `Невірні дані: ${i?.path.join(".") || "—"} — ${i?.message}` });
}

export async function registerIntegrationRoutes(
  crm: FastifyInstance,
  d: IntegrationDeps,
  actor: (req: FastifyRequest) => string,
): Promise<void> {
  const svc = d.integrations;
  const changed = (card: string, what: string, ok = true) =>
    d.bus.emitEvent({ node: cardNode(card), kind: "integration", text: what, ok, path: ["crm", "api", cardNode(card)] });

  crm.get("/integrations", async () => ({ ok: true, ...(await svc.cards()) }));

  crm.post("/integrations/telegram", async (req, reply) => {
    const b = z.object({ token: str(200).min(1) }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await svc.connectTelegram(b.data.token, actor(req));
      changed("telegram", `Бот @${r.username} підключено`);
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/np/senders", async (req, reply) => {
    const b = z.object({ apiKey: str(64).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, senders: await svc.npSenders(b.data.apiKey) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/np", async (req, reply) => {
    const b = z
      .object({
        apiKey: str(64).optional(),
        senderRef: str(64).optional(),
        contactRef: str(64).optional(),
        cityRef: str(64).optional(),
        warehouseRef: str(64).optional(),
        phone: str(20).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await svc.connectNp(b.data, actor(req));
      changed("np", "Нову Пошту підключено");
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/ai/models", async (req, reply) => {
    const b = z.object({ apiKey: str(300).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, ...(await svc.openaiModels(b.data.apiKey)) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/ai", async (req, reply) => {
    const b = z
      .object({
        provider: z.enum(["openai", "anthropic"]).optional(),
        openaiKey: str(300).optional(),
        openaiModel: str(80).optional(),
        apiKey: str(300).optional(),
        model: str(80).optional(),
        effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await svc.connectAi(b.data, actor(req));
      changed("ai", `${r.provider === "openai" ? "GPT (OpenAI)" : "Claude"} підключено (${r.model})`);
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/meta/app", async (req, reply) => {
    const b = z.object({ appId: str(40).optional(), appSecret: str(64).optional(), verifyToken: str(200).optional() }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    const patch: Record<string, string> = {};
    if (b.data.appId !== undefined) patch.META_APP_ID = b.data.appId;
    if (b.data.appSecret) patch.META_APP_SECRET = b.data.appSecret;
    if (b.data.verifyToken) patch.META_VERIFY_TOKEN = b.data.verifyToken;
    try {
      await svc.set(patch, actor(req));
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/meta/start", async (req, reply) => {
    try {
      const comments = (req.body as { comments?: unknown } | null)?.comments === true;
      return { ok: true, ...(await d.meta.start(actor(req), { comments })) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // 18.12.2026: оновити підписки вебхука (ехо, коментарі, прихід з реклами) без повторного входу.
  crm.post("/integrations/meta/webhooks", async (req, reply) => {
    try {
      return { ok: true, ...(await d.meta.resubscribe()) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.get("/integrations/meta/assets", async (_req, reply) => {
    try {
      return { ok: true, ...(await d.meta.assets()) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/meta/select", async (req, reply) => {
    const b = z
      .object({ pageId: z.string().regex(/^\d{3,30}$/), instagram: z.boolean().optional(), adAccountId: z.string().regex(/^(act_)?\d{5,20}$/).nullable().optional() })
      .strict()
      .safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await d.meta.select({ ...b.data, adAccountId: b.data.adAccountId?.replace(/^act_/, "") ?? null }, actor(req));
      changed("facebook", `Сторінку «${r.page}» підключено${r.subscribed ? ", вебхук підписано" : ""}`);
      if (r.instagram) changed("instagram", `Instagram ${r.instagram} підключено`);
      if (r.adAccount) changed("ads", `Рекламний акаунт act_${r.adAccount} підключено`);
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/meta/token", async (req, reply) => {
    const b = z.object({ token: z.string().trim().min(20).max(2000) }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await d.meta.manualToken(b.data.token, actor(req));
      changed("facebook", r.kind === "page" ? `Токен сторінки «${r.name}» підключено` : `Токен користувача ${r.name} збережено`);
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/meta/verify-token", async (req) => {
    const v = d.runtime.get("META_VERIFY_TOKEN");
    await audit(d.prisma, "integration.reveal", { key: "META_VERIFY_TOKEN", by: actor(req) });
    return { ok: true, verifyToken: v || null, webhookUrl: d.meta.webhookUrl() };
  });

  crm.post("/integrations/ads", async (req, reply) => {
    const b = z.object({ adAccountId: z.string().trim().regex(/^(act_)?\d{5,20}$/, "номер рекламного акаунта") }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const patch: Record<string, string> = { META_AD_ACCOUNT_ID: b.data.adAccountId };
      if (!d.runtime.get("META_ADS_TOKEN") && d.runtime.get("META_USER_TOKEN")) patch.META_ADS_TOKEN = d.runtime.get("META_USER_TOKEN");
      await svc.set(patch, actor(req));
      changed("ads", `Рекламний акаунт ${b.data.adAccountId} підключено`);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/site", async (req, reply) => {
    const b = z.object({ siteUrl: str(200).optional(), origins: str(2000).optional() }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    const patch: Record<string, string> = {};
    if (b.data.siteUrl !== undefined) patch.SITE_URL = b.data.siteUrl;
    if (b.data.origins !== undefined) patch.SITE_ORIGINS = b.data.origins;
    try {
      await svc.set(patch, actor(req));
      changed("site", "Налаштування сайту змінено");
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/site/check", async () => {
    const [config, dry] = await Promise.all([d.site.checkConfig(), dryRunOrder(d)]);
    const origins = d.runtime.get("SITE_ORIGINS").split(",").filter(Boolean);
    let siteOrigin = "";
    try {
      siteOrigin = new URL(d.runtime.get("SITE_URL")).origin;
    } catch {
      /* ignore */
    }
    const cors = { ok: !!siteOrigin && origins.includes(siteOrigin), origin: siteOrigin, origins };
    const ok = config.ok && dry.ok && cors.ok;
    d.bus.emitEvent({ node: "site", kind: "check", text: ok ? "Перевірка сайту: усе гаразд" : "Перевірка сайту: є проблеми", ok, path: ["crm", "api", "site"] });
    return { ok: true, passed: ok, config, cors, order: dry };
  });

  // ── Threads (етап 7) ──────────────────────────────────────
  const threads = () => {
    if (!d.threads) throw new IntegrationError("Threads не налаштовано на сервері", 503);
    return d.threads;
  };
  crm.post("/integrations/threads/app", async (req, reply) => {
    const b = z.object({ appId: str(30).optional(), appSecret: str(64).optional() }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    const patch: Record<string, string> = {};
    if (b.data.appId !== undefined) patch.THREADS_APP_ID = b.data.appId;
    if (b.data.appSecret) patch.THREADS_APP_SECRET = b.data.appSecret;
    try {
      const keys = await svc.set(patch, actor(req));
      changed("threads", "Збережено дані застосунку Threads");
      return { ok: true, keys };
    } catch (e) {
      return fail(reply, e);
    }
  });
  crm.post("/integrations/threads/start", async (req, reply) => {
    try {
      const review = (req.body as { review?: unknown } | null)?.review === true;
      return { ok: true, ...(await threads().start(actor(req), { review })) };
    } catch (e) {
      return fail(reply, e);
    }
  });
  crm.post("/integrations/threads/token", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = z.object({ token: str(2000).min(20) }).strict().safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      const r = await threads().manualToken(b.data.token, actor(req));
      changed("threads", `Threads @${r.username} підключено`);
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/:id/test", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isCard(id)) return reply.code(404).send({ ok: false, error: "Невідома інтеграція" });
    let r: { ok: boolean; message: string };
    if (id === "telegram") r = await svc.testTelegram();
    else if (id === "np") r = await svc.testNp();
    else if (id === "ai") r = await svc.testAi();
    else if (id === "threads") r = await svc.testThreads();
    else if (id === "site") {
      const c = await d.site.checkConfig();
      r = { ok: c.ok, message: c.message };
    } else if (id === "facebook" || id === "instagram" || id === "ads") r = await testMeta(d, id);
    else r = { ok: true, message: "Групи перевіряються кнопкою «Тест» у списку нижче" };
    d.bus.emitEvent({ node: cardNode(id), kind: "test", text: r.message, ok: r.ok, path: ["crm", "api", cardNode(id)] });
    return { ok: true, test: r };
  });

  crm.delete("/integrations/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isCard(id)) return reply.code(404).send({ ok: false, error: "Невідома інтеграція" });
    try {
      const keys = await svc.disconnect(id, actor(req));
      changed(id, "Відключено", false);
      return { ok: true, keys };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/integrations/:id/reset", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isCard(id)) return reply.code(404).send({ ok: false, error: "Невідома інтеграція" });
    const keys = await svc.reset(id, actor(req));
    changed(id, "Повернено змінні сервера");
    return { ok: true, keys };
  });

  crm.post("/integrations/secrets-key/reveal", async (req, reply) => {
    const box = d.runtime.box;
    if (box.source === "env") return reply.code(400).send({ ok: false, error: "Ключ уже задано змінною SECRETS_KEY — показувати нічого" });
    await audit(d.prisma, "integration.reveal", { key: "SECRETS_KEY", by: actor(req) });
    return { ok: true, key: box.exportKey(), keyId: box.keyId };
  });
}

/** Маршрути поза CRM: повернення з Facebook, каталог і аналітика для сайту. */
export async function registerPublicStage5Routes(app: FastifyInstance, d: IntegrationDeps): Promise<void> {
  app.get("/api/integrations/meta/callback", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    try {
      await d.meta.callback({ code: q.code, state: q.state, error: q.error, error_description: q.error_description });
      d.bus.emitEvent({ node: "facebook", kind: "integration", text: "Вхід через Facebook — успішно", path: ["facebook", "api", "crm"] });
      return reply.redirect("/crm#settings/meta-pick", 302);
    } catch (e) {
      const msg = e instanceof MetaConnectError ? e.message : e instanceof MetaApiError ? explainMetaError(e) : "Помилка підключення";
      if (!(e instanceof MetaConnectError || e instanceof MetaApiError)) log.error({ err: String(e) }, "meta.oauth_failed");
      return reply.redirect(`/crm#settings/meta-error/${encodeURIComponent(msg.slice(0, 200))}`, 302);
    }
  });

  app.get("/api/integrations/threads/callback", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    try {
      if (!d.threads) throw new ThreadsError("Threads не налаштовано на сервері");
      const r = await d.threads.callback({ code: q.code, state: q.state, error: q.error, error_reason: q.error_reason, error_description: q.error_description });
      d.bus.emitEvent({ node: "threads", kind: "integration", text: `Threads @${r.username} підключено`, path: ["threads", "api", "crm"] });
      return reply.redirect("/crm#settings/threads-ok", 302);
    } catch (e) {
      const msg = e instanceof ThreadsError ? e.message : e instanceof ThreadsApiError ? explainThreadsError(e) : "Помилка підключення Threads";
      if (!(e instanceof ThreadsError || e instanceof ThreadsApiError)) log.error({ err: String(e) }, "threads.oauth_failed");
      return reply.redirect(`/crm#settings/threads-error/${encodeURIComponent(msg.slice(0, 200))}`, 302);
    }
  });

  // Етап 8: Uninstall / Data deletion callback Threads (та сама адреса, POST signed_request від Meta).
  // Відповідь — як вимагає Meta: { url, confirmation_code }; url — сторінка статусу видалення.
  await app.register(async (scope) => {
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(String(body))));
      } catch (e) {
        done(e as Error, undefined);
      }
    });
    scope.post("/api/integrations/threads/callback", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!d.threads) return reply.code(503).send({ ok: false, error: "Threads не налаштовано" });
      const body = (req.body ?? {}) as Record<string, unknown>;
      const signed = typeof body.signed_request === "string" ? body.signed_request : "";
      const data = signed ? d.threads.verifySignedRequest(signed) : null;
      if (!data) return reply.code(400).send({ ok: false, error: "invalid signed_request" });
      // Стерти все й відключити Threads — лише якщо user_id = акаунт магазину; інший користувач — токен не чіпаємо.
      const r = await d.threads.deleteUserData(data.user_id);
      const text = r.scope === "shop" ? "Meta: запит на видалення даних Threads виконано" : "Meta: запит на видалення даних іншого користувача Threads (дані магазину не чіпали)";
      d.bus.emitEvent({ node: "threads", kind: "integration", text, ok: false, path: ["threads", "api"] });
      const base = d.threads.publicBase();
      return { url: `${base}/api/integrations/threads/deletion?code=${r.code}`, confirmation_code: r.code };
    });
  });
  app.get("/api/integrations/threads/deletion", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const code = String((req.query as { code?: string }).code ?? "");
    const st = d.threads ? await d.threads.deletionStatus(code) : null;
    if (!st) return reply.code(404).send({ ok: false, status: "unknown", message: "Запит не знайдено / Request not found" });
    return { ok: true, status: "deleted", confirmation_code: code, deletedAt: st.at, message: "Дані Threads видалено / Threads data deleted" };
  });

  app.get("/api/public/catalog", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (_req, reply) => {
    const items = await d.site.publicCatalog();
    return reply.header("cache-control", "public, max-age=60").send({ ok: true, updatedAt: new Date().toISOString(), items });
  });

  app.get("/api/public/google-feed.xml", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (_req, reply) => {
    const body = await d.site.googleFeed().catch(() => null);
    // 503 — Google лишає попередню версію; порожній файл прибрав би всі товари з показу.
    if (!body) return reply.code(503).send({ ok: false, error: "Список товарів сайту зараз недоступний" });
    return reply.header("cache-control", "public, max-age=300").type("application/xml; charset=utf-8").send(body);
  });

  app.post("/api/public/track", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    let body: unknown = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return reply.code(400).send({ ok: false });
      }
    }
    const t = TrackSchema.safeParse(body);
    if (!t.success) return reply.code(400).send({ ok: false });
    const accepted = await d.site.track(t.data).catch(() => false);
    if (accepted) {
      const label: Record<string, string> = {
        page_view: "перегляд сторінки",
        product_view: "перегляд товару",
        add_to_cart: "додали в кошик",
        checkout_start: "почали оформлення",
        order_sent: "надіслали замовлення",
      };
      d.bus.emitEvent({ node: "site", kind: t.data.e, text: `${label[t.data.e]}${t.data.sku ? ` · ${t.data.sku}` : ""}`, path: ["site", "api", "redis"] });
    }
    return reply.code(204).send();
  });
}

async function audit(prisma: PrismaClient, action: string, after: Record<string, unknown>) {
  await prisma.auditLog.create({ data: { action, entityType: "Integration", after: after as object } }).catch(() => undefined);
}

function cardNode(card: string): "tgbot" | "instagram" | "facebook" | "threads" | "ads" | "np" | "ai" | "site" | "tggroups" {
  return ({ telegram: "tgbot", groups: "tggroups" } as Record<string, "tgbot" | "tggroups">)[card] ?? (card as "instagram");
}

async function testMeta(d: IntegrationDeps, id: "facebook" | "instagram" | "ads"): Promise<{ ok: boolean; message: string }> {
  const token = d.runtime.get("META_PAGE_ACCESS_TOKEN");
  if (id === "ads") {
    const acc = d.runtime.get("META_AD_ACCOUNT_ID");
    const t = d.runtime.get("META_ADS_TOKEN") || token;
    if (!acc || !t) return { ok: false, message: "Рекламний акаунт не підключено — показуються демо-дані" };
  } else if (!token) return { ok: false, message: "Сторінку не підключено" };
  try {
    const graph = d.graph;
    if (id === "facebook") {
      // Перевіряємо підписку вебхука через /{page}/subscribed_apps — для цього досить pages_manage_metadata
      // (її ми запитуємо). Читати назву сторінки токеном сторінки нового типу не можна без pages_read_engagement,
      // тож не читаємо назву: сам успішний виклик підтверджує, що токен дійсний.
      const pageId = d.runtime.get("META_PAGE_ID");
      if (!pageId) return { ok: false, message: "Сторінку не підключено" };
      const appId = d.runtime.get("META_APP_ID");
      const subs = await graph.get<{ data: { id?: string }[] }>(`${pageId}/subscribed_apps`, token);
      const subscribed = subs.data.length > 0 && (!appId || subs.data.some((a) => a.id === appId));
      return {
        ok: subscribed,
        message: subscribed
          ? "Сторінка підключена, вебхук підписано"
          : "Сторінка підключена, але вебхук НЕ підписано — натисніть «Перепідключити»",
      };
    }
    if (id === "instagram") {
      let ig = d.runtime.get("META_IG_USER_ID");
      if (ig === "off") return { ok: false, message: "Instagram відключено" };
      if (!ig) {
        const p = await graph.get<{ instagram_business_account?: { id: string } }>(d.runtime.get("META_PAGE_ID") || "me", token, { fields: "instagram_business_account" });
        ig = p.instagram_business_account?.id ?? "";
      }
      if (!ig) return { ok: false, message: "До сторінки не привʼязаний професійний Instagram" };
      const a = await graph.get<{ username?: string; followers_count?: number }>(ig, token, { fields: "username,followers_count" });
      return { ok: true, message: `@${a.username ?? ig} доступний${a.followers_count != null ? `, підписників: ${a.followers_count}` : ""}` };
    }
    const acc = await graph.get<{ name?: string; account_status?: number }>(`act_${d.runtime.get("META_AD_ACCOUNT_ID")}`, d.runtime.get("META_ADS_TOKEN") || token, {
      fields: "name,account_status",
    });
    return { ok: acc.account_status === 1, message: acc.account_status === 1 ? `Рекламний акаунт «${acc.name}» активний` : `Рекламний акаунт «${acc.name}» не активний (статус ${acc.account_status})` };
  } catch (e) {
    return { ok: false, message: e instanceof MetaApiError ? explainMetaError(e) : String(e) };
  }
}

/** Пробне замовлення з сайту: та сама перевірка, що й POST /api/orders, але нічого не зберігається. */
async function dryRunOrder(d: IntegrationDeps): Promise<{ ok: boolean; message: string }> {
  const product = (
    await d.prisma.product.findMany({ where: { isActive: true, inStock: true }, select: { sku: true, name: true, price: true, inStock: true, stockQty: true, reservedQty: true } })
  ).find((p) => isSellable(p));
  if (!product) return { ok: false, message: "У «Товарах» немає жодного товару в наявності" };
  const sample = {
    order: {
      id: `check-${Date.now()}`,
      items: [{ id: product.sku, qty: 1, name: product.name, price: product.price }],
      contact: { phone: "+380671234567", email: null },
      shipping: { method: "np-branch", firstName: "Тест", lastName: "Перевірка", city: "Київ", locker: "Відділення №1" },
      payment: "cod",
      total: product.price,
    },
  };
  const p = OrderBodySchema.safeParse(sample);
  if (!p.success) return { ok: false, message: `Формат замовлення не проходить перевірку: ${p.error.issues[0]?.message}` };
  const input = siteOrderToInput(p.data);
  try {
    Phone.parse(input.phone);
  } catch {
    return { ok: false, message: "Перевірка телефону не працює" };
  }
  return { ok: true, message: `Пробне замовлення (${product.name}) пройшло перевірку — нічого не збережено` };
}
