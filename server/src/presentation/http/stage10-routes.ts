/**
 * Етап 10 — CRM (під /api/crm, авторизація як у решти CRM; «лише власник» — у crm-routes.ts STAGE10_OWNER_ONLY):
 *
 *   GET  /settings/requisites                  чи задані «Реквізити ФОП» (+ сам текст — лише власнику)
 *   PUT  /settings/requisites {text}           зберегти (шифрується SecretBox; порожньо — видалити)
 *   GET|PUT|DELETE /settings/mono-statement {token}   monobank — виписка ФОП (токен лише записується; видно перші 4)
 *   POST /settings/mono-statement/check        перевірити виписку зараз (≥ 61 с між запитами до банку)
 *   GET  /clients?q&segment&city&color&loss&buyers&page   база клієнтів з фільтрами
 *   GET  /clients/analytics                    картка «Клієнти»: сегменти, міста, кольори, причини втрати
 *   POST /clients/import  [ {name, phones[], igName, igLogin, loginHint, city, npBranch,
 *                            firstContact, lastContact, orderCount, source, tags[]} … ]  (≤ 5000, власник)
 *   POST /clients/audience {confirm:true, all?}  CSV для Meta Custom Audience (власник; журнал)
 *   PATCH /clients/:id {tags?, optOut?}
 *   GET  /media?tag&site&autopilot             медіатека (власник)
 *   POST /media                                 фото: image/* у тілі (?tags=&site=1&autopilot=1&name=) або
 *                                               JSON {data: base64 | dataURL, name?, tags?, site?, autopilot?}
 *   PATCH /media/:id {tags?, site?, autopilot?} · DELETE /media/:id
 *   GET  /waitlist                              «Повідомити, коли з'явиться» по товарах
 *   POST /waitlist {sku, phone?, name?}         запис менеджером (дзвінок)
 *   POST /waitlist/:id/done                     менеджер повідомив сам
 *   POST /waitlist/check                        перевірити наявність і написати в Telegram (раз)
 *   GET  /conversations/:id/handoff             причина «потрібен менеджер» і чернетка
 *   POST /conversations/:id/resolve {handoff?, receipt?}   зняти позначки
 *
 * Публічно (server.ts): GET /api/public/media?tag=site, POST /api/public/waitlist, GET /media/lib/:file.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { BULK_MAX, bulkSummary } from "../../domain/bulk-rules.js";
import { WAITING_REASON } from "../../domain/manager-wait.js";
import type { RequisitesService } from "../../application/use-cases/admin/RequisitesService.js";
import type { MonoAcquiringService } from "../../application/use-cases/payments/MonoAcquiringService.js";
import type { MonoStatementService } from "../../application/use-cases/payments/MonoStatementService.js";
import { CLIENT_SORTS, ClientError, ClientService } from "../../application/use-cases/clients/ClientService.js";
import { MEDIA_MAX_BYTES, MediaError, type MediaLibrary } from "../../application/use-cases/media/MediaLibrary.js";
import { WaitlistError, type WaitlistService } from "../../application/use-cases/waitlist/WaitlistService.js";
import type { ConversationService } from "../../application/use-cases/conversations/ConversationService.js";
import { idOf, parseId as big } from "./route-helpers.js";

export type Stage10DepsHttp = {
  prisma: PrismaClient;
  requisites: RequisitesService;
  monoAcquiring?: MonoAcquiringService;
  monoStatement?: MonoStatementService;
  clients: ClientService;
  media: MediaLibrary;
  waitlist: WaitlistService;
  conversations: ConversationService;
};

const MEDIA_BODY_LIMIT = 12 * 1024 * 1024; // base64 від 8 МБ ≈ 11 МБ
const IMPORT_BODY_LIMIT = 6 * 1024 * 1024;

const truthy = (v: unknown) => v === true || v === "1" || v === "true" || v === "on";

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof ClientError || e instanceof MediaError || e instanceof WaitlistError) return reply.code(e.status).send({ ok: false, error: e.message });
  throw e;
}

export async function registerStage10Routes(crm: FastifyInstance, d: Stage10DepsHttp, actor: (req: FastifyRequest) => string): Promise<void> {
  // Сирі картинки в тілі запиту (curl --data-binary @photo.jpg -H 'content-type: image/jpeg').
  crm.addContentTypeParser(/^image\//, { parseAs: "buffer", bodyLimit: MEDIA_BODY_LIMIT }, (_req, body, done) => done(null, body));

  // ── Реквізити ФОП ─────────────────────────────────────────
  crm.get("/settings/requisites", async () => ({ ok: true, ...(await d.requisites.describe()), text: await d.requisites.get() }));
  crm.put("/settings/requisites", async (req, reply) => {
    const b = z.object({ text: z.string().max(4000) }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "text: до 2000 символів" });
    await d.requisites.set(b.data.text, actor(req));
    return { ok: true, ...(await d.requisites.describe()) };
  });

  // ── Еквайринг Mono (plata by mono) — токен; сам токен назад не віддаємо ──
  if (d.monoAcquiring) {
    const mono = d.monoAcquiring;
    crm.get("/settings/mono-acquiring", async () => ({ ok: true, ...(await mono.describe()) }));
    crm.put("/settings/mono-acquiring", async (req, reply) => {
      const b = z.object({ token: z.string().trim().max(200), clear: z.literal(true).optional() }).strict().safeParse(req.body);
      if (!b.success) return reply.code(400).send({ ok: false, error: "token: до 200 символів" });
      // 26.12.2026: порожнє поле раніше мовчки видаляло токен і вимикало оплату. Видалити — лише явно (clear).
      if (!b.data.token && !b.data.clear) return reply.code(400).send({ ok: false, error: "Поле порожнє — чинний токен не змінено. Щоб вимкнути оплату, натисніть «Вимкнути оплату Mono»." });
      await mono.setToken(b.data.clear ? "" : b.data.token, actor(req));
      return { ok: true, ...(await mono.describe()) };
    });
    // Перевірка підключення: пробний інвойс на 1 грн → посилання або текст помилки.
    crm.post("/settings/mono-acquiring/test", async () => mono.test());
  }

  // ── 19.12.2026: monobank — виписка ФОП (особистий токен; назад — лише перші 4 символи) ──
  if (d.monoStatement) {
    const st = d.monoStatement;
    crm.get("/settings/mono-statement", async () => ({ ok: true, ...(await st.describe()) }));
    crm.put("/settings/mono-statement", async (req, reply) => {
      const b = z.object({ token: z.string().max(200) }).strict().safeParse(req.body);
      if (!b.success) return reply.code(400).send({ ok: false, error: "token: до 200 символів" });
      await st.setToken(b.data.token, actor(req));
      return { ok: true, ...(await st.describe()) };
    });
    crm.delete("/settings/mono-statement", async (req) => {
      await st.setToken("", actor(req));
      return { ok: true, ...(await st.describe()) };
    });
    // «Перевірити зараз»: той самий прохід, що й таймер; не чекає — monobank дозволяє 1 запит на 60 с (waitSec).
    crm.post("/settings/mono-statement/check", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async () => {
      // ok: true — запит виконано; результат перевірки — у check (CRM api() вважає ok:false помилкою).
      const check = await st.tick({ manual: true });
      return { ok: true, check, state: await st.describe() };
    });
  }

  // ── Клієнти ───────────────────────────────────────────────
  crm.get("/clients", async (req, reply) => {
    const q = z
      .object({
        q: z.string().max(100).optional(),
        segment: z.string().max(40).optional(),
        city: z.string().max(120).optional(),
        color: z.string().max(60).optional(),
        loss: z.string().max(40).optional(),
        source: z.string().max(120).optional(),
        buyers: z.string().optional(),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
        pageSize: z.coerce.number().int().min(1).max(200).optional(),
        sort: z.enum(CLIENT_SORTS).optional(),
        assignee: z.union([z.enum(["me", "none"]), z.string().regex(/^\d{1,18}$/)]).optional(),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
    const { assignee, ...rest } = q.data;
    const assigneeId = assignee === undefined ? undefined : assignee === "none" ? null : assignee === "me" ? (req.principal?.staffId ?? null) : BigInt(assignee);
    return { ok: true, ...(await d.clients.list({ ...rest, buyers: truthy(rest.buyers), ...(assigneeId !== undefined ? { assigneeId } : {}) })) };
  });
  crm.get("/clients/analytics", async () => ({ ok: true, ...(await d.clients.analytics()) }));

  crm.post("/clients/import", { bodyLimit: IMPORT_BODY_LIMIT, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    try {
      const { rows, invalid } = ClientService.parseImport(req.body);
      const r = await d.clients.import(rows, actor(req), invalid.length);
      return { ok: true, ...r, errors: invalid.slice(0, 50) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/clients/audience", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = z.object({ confirm: z.literal(true), all: z.boolean().optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ ok: false, error: "Підтвердіть: дані покупців буде передано в Meta" });
    const r = await d.clients.audienceCsv({ buyersOnly: !b.data.all }, actor(req));
    const date = new Date().toISOString().slice(0, 10);
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="stansmay-audience-${date}.csv"`)
      .header("cache-control", "no-store")
      .header("x-rows", String(r.rows))
      .send(r.csv);
  });

  /** id працівника → bigint; null — зняти; false — немає такого активного. */
  const activeStaff = async (raw: string | null): Promise<bigint | null | false> => {
    if (raw === null) return null;
    const u = await d.prisma.staffUser.findUnique({ where: { id: BigInt(raw) }, select: { isActive: true, role: true } });
    return u?.isActive && u.role !== "VIEWER" ? BigInt(raw) : false;
  };

  // Етап 7: масові дії з клієнтами. Видалення — лише власник і лише «порожніх» клієнтів (див. domain/bulk-rules.ts).
  crm.post("/clients/bulk", async (req, reply) => {
    const b = z
      .object({
        ids: z.array(z.string().regex(/^\d{1,18}$/)).min(1).max(BULK_MAX),
        action: z.enum(["tags", "assign", "delete"]),
        addTags: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
        removeTags: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
        assigneeId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    const ids = [...new Set(b.data.ids)].map((x) => BigInt(x));
    let results: Array<{ id: string; ok: boolean; reason?: string }>;
    if (b.data.action === "tags") {
      if (!b.data.addTags?.length && !b.data.removeTags?.length) return reply.code(400).send({ ok: false, error: "Вкажіть тег" });
      results = await d.clients.bulkTags(ids, b.data.addTags ?? [], b.data.removeTags ?? []);
    } else if (b.data.action === "assign") {
      if (b.data.assigneeId === undefined) return reply.code(400).send({ ok: false, error: "Оберіть менеджера" });
      const a = await activeStaff(b.data.assigneeId);
      if (a === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
      results = await d.clients.assign(ids, a);
    } else {
      if (req.principal?.role !== "OWNER") return reply.code(403).send({ ok: false, error: "Видаляти клієнтів може лише власник" });
      results = await d.clients.deleteEmpty(ids);
      req.log.warn({ by: actor(req), requested: ids.length, deleted: results.filter((r) => r.ok).length }, "clients.bulk_delete");
    }
    return { ok: true, ...bulkSummary(results) };
  });

  crm.patch("/clients/:id", async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ tags: z.array(z.string().trim().max(60)).max(30), optOut: z.boolean(), assigneeId: z.string().regex(/^\d{1,18}$/).nullable() }).partial().strict().safeParse(req.body);
    if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    if (b.data.assigneeId !== undefined) {
      const a = await activeStaff(b.data.assigneeId);
      if (a === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
      if (!(await d.clients.assign([id], a)).some((r) => r.ok || r.reason === "без змін")) return reply.code(404).send({ ok: false, error: "Клієнта не знайдено" });
    }
    if (b.data.optOut !== undefined && !(await d.clients.setOptOut(id, b.data.optOut))) return reply.code(404).send({ ok: false, error: "Клієнта не знайдено" });
    const client = b.data.tags ? await d.clients.setTags(id, b.data.tags) : await d.prisma.customer.findUnique({ where: { id } });
    if (!client) return reply.code(404).send({ ok: false, error: "Клієнта не знайдено" });
    return { ok: true, client };
  });

  // ── Медіатека ─────────────────────────────────────────────
  crm.get("/media", async (req) => {
    const q = req.query as Record<string, string | undefined>;
    return {
      ok: true,
      ...(await d.media.list({
        tag: q.tag || undefined,
        site: q.site === undefined ? undefined : truthy(q.site),
        autopilot: q.autopilot === undefined ? undefined : truthy(q.autopilot),
        before: q.before ? (big(q.before) ?? undefined) : undefined,
        take: q.take ? Number(q.take) : undefined,
      })),
    };
  });

  crm.post("/media", { bodyLimit: MEDIA_BODY_LIMIT, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    let data: Buffer | null = null;
    let meta: { name?: string | null; tags?: unknown; site?: boolean; autopilot?: boolean } = {
      name: q.name ?? null,
      tags: q.tags,
      site: truthy(q.site),
      autopilot: truthy(q.autopilot),
    };
    if (Buffer.isBuffer(req.body)) data = req.body;
    else {
      const b = z
        .object({
          data: z.string().min(10),
          name: z.string().max(200).nullable().optional(),
          tags: z.union([z.array(z.string().max(60)).max(20), z.string().max(600)]).optional(),
          site: z.boolean().optional(),
          autopilot: z.boolean().optional(),
        })
        .strict()
        .safeParse(req.body);
      if (!b.success) return reply.code(400).send({ ok: false, error: "Надішліть картинку (image/*) або JSON {data: base64}" });
      const raw = b.data.data.replace(/^data:[^;,]+;base64,/, "");
      if (raw.length > Math.ceil((MEDIA_MAX_BYTES * 4) / 3) + 8) return reply.code(413).send({ ok: false, error: "Фото більше 8 МБ — зменшіть і спробуйте ще раз" });
      data = Buffer.from(raw, "base64");
      meta = { name: b.data.name ?? null, tags: b.data.tags, site: b.data.site === true, autopilot: b.data.autopilot === true };
    }
    try {
      const r = await d.media.upload({ data, ...meta, by: actor(req) });
      return reply.code(r.duplicate ? 200 : 201).send({ ok: true, duplicate: r.duplicate, item: r.item });
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.patch("/media/:id", async (req, reply) => {
    const id = idOf(req);
    const b = z
      .object({ tags: z.union([z.array(z.string().max(60)).max(20), z.string().max(600)]), site: z.boolean(), autopilot: z.boolean() })
      .partial()
      .strict()
      .safeParse(req.body);
    if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    try {
      return { ok: true, item: await d.media.patch(id, b.data, actor(req)) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.delete("/media/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Фото не знайдено" });
    try {
      await d.media.remove(id, actor(req));
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ── Лист очікування ───────────────────────────────────────
  crm.get("/waitlist", async () => ({ ok: true, items: await d.waitlist.overview() }));
  crm.post("/waitlist", async (req, reply) => {
    const b = z.object({ sku: z.string().trim().min(1).max(80), phone: z.string().trim().min(5).max(30), name: z.string().trim().max(120).optional() }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Потрібні артикул і телефон" });
    try {
      const r = await d.waitlist.subscribe({ ...b.data, source: "crm" });
      return { ok: true, ...r };
    } catch (e) {
      return fail(reply, e);
    }
  });
  crm.post("/waitlist/:id/done", async (req, reply) => {
    const id = idOf(req);
    if (!id || !(await d.waitlist.markDone(id, actor(req)))) return reply.code(404).send({ ok: false, error: "Запис не знайдено або вже позначено" });
    return { ok: true };
  });
  crm.post("/waitlist/check", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async () => ({ ok: true, ...(await d.waitlist.checkRestock()) }));

  // ── Діалоги: «потрібен менеджер», чек ─────────────────────
  crm.get("/conversations/:id/handoff", async (req, reply) => {
    const id = idOf(req);
    const c = id ? await d.prisma.conversation.findUnique({ where: { id }, select: { handoffReason: true, handoffAt: true, receiptAt: true, requisitesSentAt: true, funnelStage: true, optOut: true, followUpAt: true } }) : null;
    if (!c || !id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
    const drafts = await d.prisma.replyDraft.findMany({ where: { conversationId: id, status: "PENDING", handoff: { not: null } }, orderBy: { createdAt: "desc" }, take: 3 });
    return { ok: true, ...c, drafts };
  });
  crm.post("/conversations/:id/resolve", async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ handoff: z.boolean(), receipt: z.boolean() }).partial().strict().safeParse(req.body ?? {});
    if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    const opts = b.data.handoff === undefined && b.data.receipt === undefined ? { handoff: true, receipt: true } : b.data;
    // «Вирішено» — далі знову відповідає ШІ (лише якщо він сам передав діалог менеджеру).
    const aiResumed = opts.handoff ? await d.conversations.resumeAi(id, WAITING_REASON) : false;
    await d.conversations.resolveFlags(id, actor(req), opts);
    return { ok: true, aiResumed };
  });
}

/** Публічні маршрути етапу 10 (сайт): фото «Реальні фото від StanSmay», «Повідомити, коли з'явиться», файли медіатеки. */
export async function registerPublicStage10Routes(app: FastifyInstance, d: Pick<Stage10DepsHttp, "media" | "waitlist">): Promise<void> {
  app.get("/api/public/media", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = req.query as { tag?: string; limit?: string };
    const items = await d.media.publicList(q.tag ?? "site", q.limit ? Number(q.limit) || 24 : 24);
    return reply.header("cache-control", "public, max-age=300").send({ ok: true, items });
  });

  app.post("/api/public/waitlist", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    let body: unknown = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return reply.code(400).send({ ok: false, error: "Невірні дані" });
      }
    }
    const b = z
      .object({ sku: z.string().trim().min(1).max(80), phone: z.string().trim().min(5).max(30), name: z.string().trim().max(120).optional(), website: z.string().max(200).optional() })
      .strict()
      .safeParse(body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Вкажіть номер телефону" });
    if (b.data.website) return { ok: true }; // пастка для ботів
    try {
      const r = await d.waitlist.subscribe({ sku: b.data.sku, phone: b.data.phone, name: b.data.name, source: "site" });
      return { ok: true, available: r.available, duplicate: r.duplicate };
    } catch (e) {
      if (e instanceof WaitlistError) return reply.code(e.status).send({ ok: false, error: e.message });
      throw e;
    }
  });

  app.get("/media/lib/:file", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = /^(\d{1,18})(_thumb)?\.jpg$/.exec((req.params as { file: string }).file);
    if (!m) return reply.code(404).send({ ok: false, error: "not found" });
    const k = (req.query as { k?: string }).k;
    const buf = await d.media.file(BigInt(m[1]!), Boolean(m[2]), k);
    if (!buf) return reply.code(404).send({ ok: false, error: "not found" });
    return reply
      .header("content-type", "image/jpeg")
      .header("cache-control", k ? "private, max-age=3600" : "public, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .send(buf);
  });
}
