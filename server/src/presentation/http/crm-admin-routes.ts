/**
 * CRM (лише власник): налаштування, Telegram-групи, співробітники та їхні сесії.
 * Винесено з crm-routes.ts (18.12.2026) без зміни логіки: реєструється всередині захищеної області /api/crm
 * (авторизація, ролі й «лише власник» — у хуку crm-routes.ts).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { HttpDeps } from "./server.js";
import { badRequest, idOf, type CrmCtx } from "./route-helpers.js";
import { aiState } from "../../infrastructure/ai/provider.js";
import { isMockMode } from "../../infrastructure/nova-poshta/np-mock.js";
import { SettingsPatchSchema } from "../../application/use-cases/admin/SettingsService.js";
import { StaffError } from "../../application/use-cases/admin/StaffService.js";

const RoleEnum = z.enum(["OWNER", "MANAGER", "VIEWER"]);

export async function registerCrmAdminRoutes(crm: FastifyInstance, deps: HttpDeps, ctx: CrmCtx): Promise<void> {
  const { cfg, admin } = deps;
  const { staff } = admin;
  const { actor } = ctx;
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
}
