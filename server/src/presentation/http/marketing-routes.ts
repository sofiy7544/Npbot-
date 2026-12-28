/**
 * CRM → «Маркетинг» (під /api/crm/marketing, авторизація — як у решти CRM):
 *
 *   GET   /marketing/ads?period=today|7d|30d&refresh=1     реклама: витрати, кліки, кампанії, замовлення
 *   POST  /marketing/ads/campaigns/:id/status {status}     пауза / увімкнення кампанії (лише власник)
 *   GET   /marketing/pages?refresh=1                       підключені сторінки й перевірки
 *   GET   /marketing/autopilot                             налаштування, черга, історія
 *   PATCH /marketing/autopilot                             налаштування автопілота (лише власник); вимкнули або
 *         «повністю сам» → «з підтвердженням» — заплановані пости автопілота назад у чернетки
 *   POST  /marketing/content/stop-all                      «⛔ Зупинити всі публікації»: автопілот вимкнено, усі
 *         заплановані пости (Instagram, Facebook, Threads) — назад у чернетки (лише власник)
 *   POST  /marketing/content {kind, sku?, channels?, text?, mediaId?}  «Згенерувати зараз» → чернетка;
 *         text — власний підпис (ШІ не викликається), mediaId — фото з медіатеки; kind POST +
 *         channels ["THREADS"] без sku і mediaId — пост у Threads лише з текстом (етап 10)
 *   PATCH /marketing/content/:id {caption?, scheduledAt?, channels?}
 *   POST  /marketing/content/:id/approve|reject|regenerate|publish
 *   DELETE /marketing/content/:id
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ContentPost } from "@prisma/client";
import { z } from "zod";
import type { AdsService } from "../../application/use-cases/marketing/AdsService.js";
import type { PagesService } from "../../application/use-cases/marketing/PagesService.js";
import { autopilotState, ContentError, type ContentService } from "../../application/use-cases/marketing/ContentService.js";
import type { SettingsService } from "../../application/use-cases/admin/SettingsService.js";
import { SettingsPatchSchema } from "../../application/use-cases/admin/SettingsService.js";
import { explainMetaError, MetaApiError } from "../../infrastructure/meta/MetaGraphClient.js";

export type MarketingDeps = {
  ads: AdsService;
  pages: PagesService;
  content: ContentService;
  settings: SettingsService;
  /** Публікація справжня (є токен сторінки) чи mock. */
  publishLive: () => boolean;
  /** Чи є ключ Claude (тексти від ШІ) чи шаблони. */
  aiLive: () => boolean;
  /** Етап 7: Threads підключено (пости йдуть насправді, а не mock). */
  threadsLive?: () => boolean;
};

/** Маршрути, які змінює лише власник (перевіряє хук CRM). */
export const MARKETING_OWNER_ONLY: { method: string; path: RegExp }[] = [
  { method: "POST", path: /^\/api\/crm\/marketing\/ads\/campaigns\/[^/]+\/status$/ },
  { method: "PATCH", path: /^\/api\/crm\/marketing\/autopilot$/ },
  { method: "POST", path: /^\/api\/crm\/marketing\/content\/stop-all$/ },
];

const idParam = (req: FastifyRequest): bigint | null => {
  const raw = (req.params as { id: string }).id;
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
};

const AUTOPILOT_KEYS = [
  "autopilot.enabled",
  "autopilot.mode",
  "autopilot.storiesPerDay",
  "autopilot.postsPerWeek",
  "autopilot.hourFrom",
  "autopilot.hourTo",
  "autopilot.channels",
  "autopilot.notes",
  "autopilot.skus",
  "autopilot.threads",
  "autopilot.tasks",
] as const;

/** Для CRM: картинка за публічним шляхом /media/<файл>. */
function view(p: ContentPost) {
  return { ...p, imageUrl: p.imageFile ? `/media/${p.imageFile}` : null };
}

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof ContentError) return reply.code(e.status).send({ ok: false, error: e.message });
  if (e instanceof MetaApiError) return reply.code(502).send({ ok: false, error: explainMetaError(e) });
  throw e;
}

export async function registerMarketingRoutes(
  crm: FastifyInstance,
  deps: MarketingDeps,
  actor: (req: FastifyRequest) => string,
  actorName: (req: FastifyRequest) => string,
): Promise<void> {
  const { ads, pages, content, settings } = deps;

  // ── Реклама ───────────────────────────────────────────────
  crm.get("/marketing/ads", async (req, reply) => {
    const q = z
      .object({ period: z.enum(["today", "7d", "30d"]).default("7d"), refresh: z.enum(["1", "true"]).optional() })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "period: today | 7d | 30d" });
    return { ok: true, ...(await ads.summary(q.data.period, { refresh: !!q.data.refresh })) };
  });

  crm.post("/marketing/ads/campaigns/:id/status", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^(\d{5,30}|demo-\d+)$/.test(id)) return reply.code(400).send({ ok: false, error: "Невірний id кампанії" });
    const body = z.object({ status: z.enum(["PAUSED", "ACTIVE"]) }).strict().safeParse(req.body);
    if (!body.success) return reply.code(400).send({ ok: false, error: "status: PAUSED | ACTIVE" });
    try {
      await ads.setCampaignStatus(id, body.data.status, actor(req));
    } catch (e) {
      return fail(reply, e);
    }
    return { ok: true, status: body.data.status };
  });

  // ── Сторінки ──────────────────────────────────────────────
  crm.get("/marketing/pages", async (req) => {
    const refresh = (req.query as { refresh?: string }).refresh;
    return { ok: true, ...(await pages.status({ refresh: refresh === "1" || refresh === "true" })) };
  });

  // ── Автопілот ─────────────────────────────────────────────
  crm.get("/marketing/autopilot", async () => {
    const [all, list, overview] = await Promise.all([settings.all(), content.list(), content.overview()]);
    const s = Object.fromEntries(AUTOPILOT_KEYS.map((k) => [k, all[k]]));
    return {
      ok: true,
      settings: s,
      live: { publish: deps.publishLive(), ai: deps.aiLive(), threads: deps.threadsLive?.() ?? false },
      overview,
      queue: list.queue.map(view),
      history: list.history.map(view),
    };
  });

  crm.patch("/marketing/autopilot", async (req, reply) => {
    const body = SettingsPatchSchema.safeParse(req.body);
    if (!body.success) {
      const i = body.error.issues[0];
      return reply.code(400).send({ ok: false, error: `Невірні дані: ${i?.path.join(".") || "—"} — ${i?.message}` });
    }
    if (Object.keys(body.data).some((k) => !(AUTOPILOT_KEYS as readonly string[]).includes(k))) {
      return reply.code(400).send({ ok: false, error: "Тут змінюються лише налаштування автопілота" });
    }
    const current = await settings.all();
    const merged = { ...current, ...body.data };
    if (merged["autopilot.hourFrom"] >= merged["autopilot.hourTo"]) {
      return reply.code(400).send({ ok: false, error: "Вікно публікацій: «з» має бути раніше, ніж «до»" });
    }
    const all = await settings.update(body.data, actor(req));
    // Увімкнули — одразу заповнюємо чергу, не чекаючи наступного проходу планувальника.
    if (body.data["autopilot.enabled"] === true) void content.plan().catch(() => 0);
    // Вимкнули або перейшли на «з підтвердженням» — уже заплановані пости автопілота самі не вийдуть.
    // Збій тут не скасовує збережені налаштування: планувальник (tick) повторить.
    const held = await content.autopilotChanged(autopilotState(current), autopilotState(all)).catch((e) => (req.log.warn({ err: String(e) }, "content.autopilot_hold_failed"), 0));
    return { ok: true, settings: Object.fromEntries(AUTOPILOT_KEYS.map((k) => [k, all[k]])), held };
  });

  // «⛔ Зупинити всі публікації» (Instagram, Facebook, Threads): автопілот вимкнено + уся черга — у чернетки.
  crm.post("/marketing/content/stop-all", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const current = await settings.all();
    const all = await settings.update({ "autopilot.enabled": false }, actor(req));
    const autopilot = await content.autopilotChanged(autopilotState(current), autopilotState(all));
    const rest = await content.stopAll();
    return { ok: true, stopped: autopilot + rest, settings: Object.fromEntries(AUTOPILOT_KEYS.map((k) => [k, all[k]])) };
  });

  // ── Публікації ────────────────────────────────────────────
  crm.post("/marketing/content", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z
      .object({
        kind: z.enum(["STORY", "POST"]),
        sku: z.string().trim().max(80).nullable().optional(),
        channels: z.array(z.enum(["INSTAGRAM", "FACEBOOK", "THREADS"])).min(1).max(3).optional(),
        text: z.string().trim().max(2200).nullable().optional(),
        mediaId: z.union([z.string().regex(/^\d{1,18}$/), z.number().int().positive()]).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${body.error.issues[0]?.path.join(".") || "kind: STORY | POST"}` });
    try {
      const b = body.data;
      const post = await content.create({
        kind: b.kind,
        sku: b.sku || null,
        channels: b.channels,
        text: b.text || null,
        mediaId: b.mediaId != null ? BigInt(b.mediaId) : null,
        by: `manager:${actorName(req)}`,
      });
      return reply.code(201).send({ ok: true, post: view(post) });
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.patch("/marketing/content/:id", async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Публікацію не знайдено" });
    const body = z
      .object({
        caption: z.string().trim().min(1).max(2200),
        threadsCaption: z.string().trim().min(1).max(600),
        scheduledAt: z.string().datetime({ offset: true }).nullable(),
        channels: z.array(z.enum(["INSTAGRAM", "FACEBOOK", "THREADS"])).min(1).max(3),
      })
      .partial()
      .strict()
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${body.error.issues[0]?.path.join(".")}` });
    try {
      const { scheduledAt, ...rest } = body.data;
      const post = await content.update(id, { ...rest, ...(scheduledAt !== undefined ? { scheduledAt: scheduledAt ? new Date(scheduledAt) : null } : {}) });
      return { ok: true, post: view(post) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  const action = (name: string, fn: (id: bigint, who: string) => Promise<ContentPost>) =>
    crm.post(`/marketing/content/:id/${name}`, { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = idParam(req);
      if (!id) return reply.code(404).send({ ok: false, error: "Публікацію не знайдено" });
      try {
        return { ok: true, post: view(await fn(id, actor(req))) };
      } catch (e) {
        return fail(reply, e);
      }
    });
  action("approve", (id, who) => content.approve(id, who));
  action("reject", (id, who) => content.reject(id, who));
  action("regenerate", (id, who) => content.regenerate(id, who));
  action("publish", (id, who) => content.publishNow(id, who));

  crm.delete("/marketing/content/:id", async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Публікацію не знайдено" });
    try {
      await content.remove(id);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });
}
