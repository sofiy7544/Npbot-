/**
 * Етап 9: CRM → «Аналітика» (лише власник — ANALYTICS_OWNER_ONLY у crm-routes).
 * Лише наші дані; дошку цін конкурентів власник заповнює вручну — сервер ці адреси ніколи не відкриває.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AnalyticsError, type AnalyticsService } from "../../application/use-cases/analytics/AnalyticsService.js";

const OfferSchema = z
  .object({
    competitor: z.string().trim().min(1).max(120),
    url: z.string().trim().min(8).max(1000),
    price: z.number().positive().max(10_000_000),
    seenAt: z.string().trim().max(40).nullable().optional(),
    productSku: z.string().trim().max(80).nullable().optional(),
    title: z.string().trim().max(200).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export async function registerAnalyticsRoutes(crm: FastifyInstance, analytics: AnalyticsService, actor: (req: FastifyRequest) => string): Promise<void> {
  const idOf = (req: FastifyRequest) => {
    const v = (req.params as { id?: string }).id ?? "";
    return /^\d{1,18}$/.test(v) ? BigInt(v) : null;
  };
  const fail = (e: unknown) => {
    if (e instanceof AnalyticsError) return { status: e.status, body: { ok: false, error: e.message } };
    throw e;
  };

  crm.get("/analytics", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "days: 1–365" });
    return { ok: true, ...(await analytics.overview(q.data.days)) };
  });

  crm.get("/analytics/market", async () => ({ ok: true, items: await analytics.offers() }));

  crm.post("/analytics/market", async (req, reply) => {
    const b = OfferSchema.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${b.error.issues[0]?.path.join(".")} — ${b.error.issues[0]?.message}` });
    try {
      return reply.code(201).send({ ok: true, offer: await analytics.addOffer(b.data, actor(req)) });
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.patch("/analytics/market/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Запис не знайдено" });
    const b = OfferSchema.partial().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${b.error.issues[0]?.path.join(".")} — ${b.error.issues[0]?.message}` });
    try {
      return { ok: true, offer: await analytics.updateOffer(id, b.data) };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.delete("/analytics/market/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id || !(await analytics.deleteOffer(id))) return reply.code(404).send({ ok: false, error: "Запис не знайдено" });
    return { ok: true };
  });
}
