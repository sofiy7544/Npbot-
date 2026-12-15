/**
 * Закупки й постачальники — /api/crm/purchases*, /api/crm/suppliers* (лише власник: OWNER_ONLY у crm-routes.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { MAX_LINES, MAX_QTY, MAX_UNIT_COST, PURCHASE_STATUSES } from "../../domain/purchase-rules.js";
import { MAX_MONEY } from "../../domain/finance-rules.js";
import { PurchaseError, type PurchaseService } from "../../application/use-cases/purchases/PurchaseService.js";
import { FinanceError } from "../../application/use-cases/finance/FinanceService.js";

const text = (max: number) => z.string().trim().max(max);
const SupplierBody = z.object({ name: text(120), contact: text(120).optional(), phone: text(40).optional(), note: text(500).optional() }).strict();
const SupplierPatch = SupplierBody.partial().strict();
const Line = z
  .object({
    productId: z.string().regex(/^\d{1,18}$/, "невірний товар"),
    qty: z.number().int("ціле число").min(1, "від 1").max(MAX_QTY),
    unitCost: z.number().int("ціле число гривень").min(0).max(MAX_UNIT_COST),
  })
  .strict();
const PurchaseBody = z
  .object({ supplierId: z.string().regex(/^\d{1,18}$/, "невірний постачальник"), items: z.array(Line).min(1, "додайте товар").max(MAX_LINES), note: text(500).optional() })
  .strict();
const PurchasePatch = PurchaseBody.partial().strict();
const ReceiveBody = z.object({ updateCost: z.boolean().optional() }).strict();
const PayBody = z
  .object({ amount: z.number().int("ціле число гривень").min(1, "більше 0").max(MAX_MONEY), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: text(200).optional() })
  .strict();
const ListQuery = z.object({ status: z.enum(PURCHASE_STATUSES).optional() }).strict();

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof PurchaseError || e instanceof FinanceError) return reply.code(e.status).send({ ok: false, error: e.message });
  throw e;
}
const bad = (reply: FastifyReply, err: z.ZodError) =>
  reply.code(400).send({ ok: false, error: err.issues.map((i) => `${i.path.join(".") || "поле"}: ${i.message}`).join("; ") });
const idOf = (req: FastifyRequest) => {
  const raw = (req.params as { id: string }).id;
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
};
const notFound = (reply: FastifyReply, what: string) => reply.code(404).send({ ok: false, error: `${what} не знайдено` });

export async function registerPurchaseRoutes(crm: FastifyInstance, svc: PurchaseService, actor: (req: FastifyRequest) => string) {
  crm.get("/suppliers", async () => ({ ok: true, items: await svc.suppliers() }));
  crm.post("/suppliers", async (req, reply) => {
    const b = SupplierBody.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return reply.code(201).send({ ok: true, supplier: await svc.addSupplier(b.data) }); } catch (e) { return fail(reply, e); }
  });
  crm.patch("/suppliers/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Постачальника");
    const b = SupplierPatch.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { await svc.updateSupplier(id, b.data); return { ok: true }; } catch (e) { return fail(reply, e); }
  });
  crm.delete("/suppliers/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Постачальника");
    try { await svc.archiveSupplier(id); return { ok: true }; } catch (e) { return fail(reply, e); }
  });

  crm.get("/purchases", async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    return { ok: true, items: await svc.list(q.data.status) };
  });
  crm.get("/purchases/suggestions", async () => ({ ok: true, items: await svc.suggestions() }));
  crm.get("/purchases/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    try { return { ok: true, purchase: await svc.get(id) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/purchases", async (req, reply) => {
    const b = PurchaseBody.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return reply.code(201).send({ ok: true, purchase: await svc.create(b.data, actor(req)) }); } catch (e) { return fail(reply, e); }
  });
  crm.patch("/purchases/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    const b = PurchasePatch.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return { ok: true, purchase: await svc.update(id, b.data) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/purchases/:id/ordered", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    try { return { ok: true, purchase: await svc.markOrdered(id) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/purchases/:id/receive", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    const b = ReceiveBody.safeParse(req.body ?? {});
    if (!b.success) return bad(reply, b.error);
    try {
      const purchase = await svc.receive(id, actor(req), b.data);
      req.log.info({ id: String(id), actor: actor(req) }, "purchase.received_via_crm");
      return { ok: true, purchase };
    } catch (e) { return fail(reply, e); }
  });
  crm.post("/purchases/:id/cancel", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    try { return { ok: true, purchase: await svc.cancel(id) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/purchases/:id/payments", async (req, reply) => {
    const id = idOf(req);
    if (!id) return notFound(reply, "Закупку");
    const b = PayBody.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return reply.code(201).send({ ok: true, purchase: await svc.pay(id, b.data, actor(req)) }); } catch (e) { return fail(reply, e); }
  });
}
