/**
 * CRM: товари — список, створення (власник), зміна (менеджер — лише склад), імпорт із сайту.
 * Винесено з crm-routes.ts (18.12.2026) без зміни логіки: реєструється всередині захищеної області /api/crm
 * (авторизація, ролі й «лише власник» — у хуку crm-routes.ts).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { HttpDeps } from "./server.js";
import { badRequest, idOf, nullableStr, type CrmCtx } from "./route-helpers.js";

/** Етап 9: що менеджер може змінити в товарі (лише склад). Ціни, назви, приховування — власник. */
const MANAGER_PRODUCT_FIELDS = new Set(["stockQty", "stockQtyWas", "inStock", "lowStockThreshold", "stockReason"]);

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
  /** Залишок, який людина бачила у відкритій картці (аудит 22.12.2026): якщо в базі вже інший — не перезаписуємо. */
  stockQtyWas: z.number().int().min(0).max(1_000_000).nullable(),
};
const ProductCreateSchema = z
  .object({ sku: z.string().trim().min(1).max(80).regex(/^[\w.-]+$/, "лише латиниця, цифри, - _ ."), ...ProductFields })
  .partial({ model: true, volume: true, color: true, category: true, oldPrice: true, oldPriceVerified: true, inStock: true, stockQty: true, isActive: true, imageUrl: true, desc: true })
  .strict();
const ProductPatchSchema = z.object({ ...ProductFields, ...ProductStockFields }).partial().strict();

export async function registerCrmProductRoutes(crm: FastifyInstance, deps: HttpDeps, ctx: CrmCtx): Promise<void> {
  const { admin } = deps;
  const { actor, imageBase } = ctx;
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
    const current = id ? await admin.products.get(id) : null;
    if (!id || !current) return reply.code(404).send({ ok: false, error: "Товар не знайдено" });
    const { stockQty, stockQtyWas, stockReason, lowStockThreshold, ...rest } = body.data;
    // Аудит 22.12.2026: картка була відкрита давно, а залишок за цей час змінився (ТТН, прихід, інвентаризація) —
    // старе число не записуємо поверх нового.
    if (stockQty !== undefined && stockQtyWas !== undefined && (current.stockQty ?? null) !== stockQtyWas) {
      const now = current.stockQty == null ? "облік не ведеться" : `${current.stockQty} шт`;
      return reply.code(409).send({ ok: false, error: `Залишок уже змінився: зараз ${now}. Оновіть сторінку й внесіть зміну ще раз.` });
    }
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
}
