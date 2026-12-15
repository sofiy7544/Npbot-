/**
 * Фінанси — /api/crm/finance* (лише власник: OWNER_ONLY у crm-routes.ts перевіряє ДО цих обробників).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { EXPENSE_KEYS, MAX_MONEY } from "../../domain/finance-rules.js";
import { FinanceError, type FinanceService } from "../../application/use-cases/finance/FinanceService.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "дата YYYY-MM-DD");
const RangeQuery = z.object({ from: day.optional(), to: day.optional() }).strict();
const amount = z.number().int("ціле число гривень").min(1, "більше 0").max(MAX_MONEY);
const ExpenseBody = z.object({ day, category: z.enum(EXPENSE_KEYS), amount, note: z.string().trim().max(300).optional() }).strict();
const ExpensePatch = ExpenseBody.partial().strict();
const CostBody = z.object({ cost: z.number().int("ціле число гривень").min(0).max(MAX_MONEY), note: z.string().trim().max(300).optional() }).strict();

function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof FinanceError) return reply.code(e.status).send({ ok: false, error: e.message });
  throw e;
}
const bad = (reply: FastifyReply, err: z.ZodError) =>
  reply.code(400).send({ ok: false, error: err.issues.map((i) => `${i.path.join(".") || "поле"}: ${i.message}`).join("; ") });
const idOf = (req: FastifyRequest) => {
  const raw = (req.params as { id: string }).id;
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
};

export async function registerFinanceRoutes(crm: FastifyInstance, finance: FinanceService, actor: (req: FastifyRequest) => string) {
  crm.get("/finance", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = RangeQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    try {
      return { ok: true, report: await finance.report(q.data.from, q.data.to), categories: finance.categories() };
    } catch (e) { return fail(reply, e); }
  });

  crm.get("/finance/costs", async () => ({ ok: true, items: await finance.costs() }));
  crm.get("/finance/costs/:sku/history", async (req) => ({ ok: true, items: await finance.costHistory((req.params as { sku: string }).sku) }));
  crm.put("/finance/costs/:sku", async (req, reply) => {
    const b = CostBody.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    const sku = (req.params as { sku: string }).sku;
    try {
      const r = await finance.setCost(sku, b.data.cost, b.data.note ?? "", actor(req));
      if (r.changed) req.log.info({ sku, actor: actor(req) }, "finance.cost_set"); // сума не логуємо
      return { ok: true, ...r };
    } catch (e) { return fail(reply, e); }
  });

  crm.get("/finance/expenses", async (req, reply) => {
    const q = RangeQuery.safeParse(req.query);
    if (!q.success) return bad(reply, q.error);
    try { return { ok: true, ...(await finance.expenses(q.data.from, q.data.to)) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/finance/expenses", async (req, reply) => {
    const b = ExpenseBody.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return reply.code(201).send({ ok: true, expense: await finance.addExpense(b.data, actor(req)) }); } catch (e) { return fail(reply, e); }
  });
  crm.patch("/finance/expenses/:id", async (req, reply) => {
    const id = idOf(req);
    const b = ExpensePatch.safeParse(req.body);
    if (!id) return reply.code(404).send({ ok: false, error: "Витрату не знайдено" });
    if (!b.success) return bad(reply, b.error);
    try { return { ok: true, expense: await finance.updateExpense(id, b.data) }; } catch (e) { return fail(reply, e); }
  });
  crm.delete("/finance/expenses/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Витрату не знайдено" });
    try {
      await finance.deleteExpense(id);
      req.log.info({ id: String(id), actor: actor(req) }, "finance.expense_deleted");
      return { ok: true };
    } catch (e) { return fail(reply, e); }
  });
}
