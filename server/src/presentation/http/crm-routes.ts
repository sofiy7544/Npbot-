/**
 * CRM API — everything under /api/crm requires `Authorization: Bearer <ADMIN_API_TOKEN>`.
 * Empty ADMIN_API_TOKEN → CRM is switched off (503), never open.
 */
import type { FastifyInstance } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { HttpDeps } from "./server.js";

const OrderStatusEnum = z.enum(["NEW", "CONFIRMED", "SHIPPED", "DELIVERED", "REFUSED", "RETURNED", "CANCELLED"]);
const nullableStr = (max: number) => z.string().trim().max(max).nullable();

const PatchSchema = z
  .object({
    status: OrderStatusEnum,
    managerNote: nullableStr(2000),
    isPaid: z.boolean(),
    prepaidAmount: z.number().int().min(0).max(10_000_000),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(5).max(30),
    email: nullableStr(200),
    deliveryType: z.enum(["NP_BRANCH", "NP_POSTOMAT", "NP_COURIER"]),
    cityName: z.string().trim().min(1).max(120),
    cityRef: nullableStr(64),
    warehouseNumber: nullableStr(16),
    warehouseRef: nullableStr(64),
    warehouseText: nullableStr(300),
    courierAddress: nullableStr(300),
    paymentType: z.enum(["COD", "PREPAID", "ONLINE"]),
  })
  .partial()
  .strict();

const digest = (s: string) => createHash("sha256").update(s).digest();

function parseId(raw: string): bigint | null {
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
}

export async function registerCrmRoutes(app: FastifyInstance, deps: HttpDeps): Promise<void> {
  const { cfg, orders } = deps;
  const expected = cfg.ADMIN_API_TOKEN ? digest(cfg.ADMIN_API_TOKEN) : null;

  await app.register(async (crm) => {
    crm.addHook("onRequest", async (req, reply) => {
      if (!expected) {
        return reply.code(503).send({ ok: false, error: "CRM вимкнена: задайте ADMIN_API_TOKEN на сервері" });
      }
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
      if (!m || !timingSafeEqual(digest(m[1].trim()), expected)) {
        return reply.code(401).send({ ok: false, error: "Невірний пароль" });
      }
    });

    crm.get("/me", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async () => ({ ok: true }));

    crm.get("/stats", async () => ({ ok: true, ...(await orders.stats()) }));

    crm.get("/orders", async (req, reply) => {
      const q = z
        .object({
          status: OrderStatusEnum.optional(),
          q: z.string().trim().max(100).optional(),
          page: z.coerce.number().int().min(1).optional(),
          pageSize: z.coerce.number().int().min(1).max(200).optional(),
        })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
      return { ok: true, ...(await orders.list(q.data)) };
    });

    crm.get("/orders/:id", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      const order = id ? await orders.get(id) : null;
      if (!order) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      return { ok: true, order };
    });

    crm.patch("/orders/:id", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const body = PatchSchema.safeParse(req.body);
      if (!body.success) {
        const i = body.error.issues[0];
        return reply.code(400).send({ ok: false, error: `Невірні дані: ${i?.path.join(".")} — ${i?.message}` });
      }
      const r = await orders.update(id, body.data, "crm");
      if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 400).send({ ok: false, error: r.error.message });
      return { ok: true, order: await orders.get(id) };
    });

    crm.post("/orders/:id/ttn", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const r = await deps.createTtn.execute(id, "crm");
      if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: r.error.message });
      return { ok: true, ...r.value, order: await orders.get(id) };
    });

    crm.post("/orders/:id/refresh-status", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
      const r = await deps.sync.refreshOrder(id, "crm");
      return { ok: true, ...r, order: await orders.get(id) };
    });

    // ── Діалоги (Instagram / Facebook / Telegram) ─────────────
    const conversations = deps.conversations;
    const ChannelEnum = z.enum(["SITE", "TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS"]);
    const ConvStatusEnum = z.enum(["OPEN", "WAITING", "CLOSED"]);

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
      const [list, unread] = await Promise.all([conversations.list(q.data), conversations.unreadTotal()]);
      return { ok: true, ...list, unreadTotal: unread, aiConfigured: Boolean(cfg.ANTHROPIC_API_KEY) };
    });

    crm.get("/conversations/:id", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      const conversation = id ? await conversations.get(id) : null;
      if (!conversation || !id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      if (conversation.unreadCount > 0) await conversations.markRead(id);
      return { ok: true, conversation, aiConfigured: Boolean(cfg.ANTHROPIC_API_KEY) };
    });

    crm.post("/conversations/:id/messages", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      const body = z.object({ text: z.string().trim().min(1).max(4000) }).strict().safeParse(req.body);
      if (!body.success) return reply.code(400).send({ ok: false, error: "Порожнє або задовге повідомлення" });
      const r = await conversations.managerReply(id, body.data.text, "manager");
      if (!r.ok) {
        const code = r.error.code === "db.not_found" ? 404 : r.error.code === "channel.window_closed" ? 409 : 502;
        return reply.code(code).send({ ok: false, error: r.error.message });
      }
      return { ok: true, messages: r.value };
    });

    crm.patch("/conversations/:id", async (req, reply) => {
      const id = parseId((req.params as { id: string }).id);
      if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      const body = z.object({ aiEnabled: z.boolean(), status: ConvStatusEnum }).partial().strict().safeParse(req.body);
      if (!body.success || !Object.keys(body.data).length) return reply.code(400).send({ ok: false, error: "Невірні дані" });
      const updated = await conversations.update(id, body.data);
      if (!updated) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
      return { ok: true, conversation: updated };
    });

    crm.get("/customers", async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional() }).safeParse(req.query);
      return { ok: true, items: await orders.customers({ q: q.success ? q.data.q : undefined }) };
    });
  }, { prefix: "/api/crm" });
}
