/**
 * Етап 9: CRM → «Товари» → «Склад» / «Інвентаризація».
 * Менеджер: залишки, корекції (з причиною), поріг «мало», інвентаризація. Власник — ще й опція
 * «щомісячний запит у групу ПОСТАВКИ» (див. WAREHOUSE_OWNER_ONLY).
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { StockService } from "../../application/use-cases/warehouse/StockService.js";
import { StockError } from "../../application/use-cases/warehouse/StockService.js";
import type { InventoryService } from "../../application/use-cases/warehouse/InventoryService.js";
import { InventoryError } from "../../application/use-cases/warehouse/InventoryService.js";
import { MOVEMENT_LABEL } from "../../application/use-cases/warehouse/stock-rules.js";
import type { SettingsService } from "../../application/use-cases/admin/SettingsService.js";
import type { TelegramChatService } from "../../application/use-cases/admin/TelegramChatService.js";
import { type AdminReach, startHint } from "../../infrastructure/telegram/AdminReach.js";

export type WarehouseDepsHttp = {
  stock: StockService;
  inventory: InventoryService;
  reach: AdminReach;
  settings: SettingsService;
  chats: TelegramChatService;
  adminIds: () => readonly number[];
  botUsername: () => string;
};

/** Лише власник: куди слати щомісячний запит (група ПОСТАВКИ). */
export const WAREHOUSE_OWNER_ONLY: Array<{ method: string; path: RegExp }> = [{ method: "PATCH", path: /^\/api\/crm\/warehouse\/settings$/ }];

const idParam = (req: FastifyRequest, key = "id"): bigint | null => {
  const v = (req.params as Record<string, string>)[key] ?? "";
  return /^\d{1,18}$/.test(v) ? BigInt(v) : null;
};

const reasonSchema = z.string().trim().min(3, "причина — щонайменше 3 символи").max(300);

/** Хто з адмінів ще не натиснув Start у боті — підказка в CRM. */
export async function startHints(reach: AdminReach, adminIds: readonly number[], botUsername: string) {
  const ids = new Set(adminIds);
  return (await reach.list())
    .filter((u) => ids.has(u.chatId))
    .map((u) => ({ chatId: u.chatId, since: u.since, via: u.via, reason: u.reason, hint: startHint(botUsername, u.chatId) }));
}

export async function registerWarehouseRoutes(crm: FastifyInstance, d: WarehouseDepsHttp, actor: (req: FastifyRequest) => string): Promise<void> {
  const fail = (e: unknown) => {
    if (e instanceof StockError || e instanceof InventoryError) return { status: e.status, body: { ok: false, error: e.message } };
    throw e;
  };

  const suppliesInfo = async () => {
    const chat = (await d.chats.list()).find((c) => c.purpose === "supplies" && c.isActive) ?? null;
    const mode = chat ? await d.chats.modeOf(Number(chat.chatId)) : null;
    return { enabled: await d.settings.get("inventory.suppliesGroup"), chatTitle: chat?.title ?? null, chatMode: mode, active: mode === "ACTIVE" };
  };

  crm.get("/warehouse", async () => {
    const [overview, open, hints, supplies] = await Promise.all([
      d.stock.overview(),
      d.inventory.current(),
      startHints(d.reach, d.adminIds(), d.botUsername()),
      suppliesInfo(),
    ]);
    return {
      ok: true,
      ...overview,
      openInventory: open ? { id: open.id, period: open.period, source: open.source, total: open.lines.length, counted: open.lines.filter((l) => l.counted != null).length, createdAt: open.createdAt } : null,
      startHints: hints,
      supplies,
      labels: MOVEMENT_LABEL,
    };
  });

  crm.get("/warehouse/movements", async (req, reply) => {
    const q = z
      .object({ productId: z.string().regex(/^\d{1,18}$/).transform((v) => BigInt(v)).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
    return { ok: true, items: await d.stock.movements(q.data), labels: MOVEMENT_LABEL };
  });

  crm.post("/warehouse/products/:id/adjust", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Товар не знайдено" });
    const b = z
      .union([
        z.object({ set: z.number().int().min(0).max(1_000_000).nullable(), reason: reasonSchema }).strict(),
        z.object({ delta: z.number().int().min(-1_000_000).max(1_000_000), reason: reasonSchema }).strict(),
      ])
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${b.error.issues[0]?.message ?? ""}` });
    try {
      const product = "set" in b.data ? await d.stock.setQty(id, b.data.set, b.data.reason, actor(req)) : await d.stock.adjust(id, b.data.delta, b.data.reason, actor(req));
      return { ok: true, product };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.patch("/warehouse/products/:id", async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Товар не знайдено" });
    const b = z.object({ lowStockThreshold: z.number().int().min(0).max(100_000).nullable() }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Поріг — ціле число від 0 або порожньо" });
    try {
      return { ok: true, product: await d.stock.setThreshold(id, b.data.lowStockThreshold) };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.patch("/warehouse/settings", async (req, reply) => {
    const b = z.object({ suppliesGroup: z.boolean() }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    await d.settings.update({ "inventory.suppliesGroup": b.data.suppliesGroup }, actor(req));
    return { ok: true, supplies: await suppliesInfo() };
  });

  // ── Інвентаризація ───────────────────────────────────────
  crm.get("/warehouse/inventory", async () => ({ ok: true, items: await d.inventory.list(), current: await d.inventory.current() }));

  crm.post("/warehouse/inventory", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const r = await d.inventory.open({ source: "manual", actor: actor(req) });
    if (!r) return reply.code(409).send({ ok: false, error: "Не вдалося відкрити інвентаризацію" });
    return reply.code(r.created ? 201 : 200).send({ ok: true, created: r.created, inventory: r.inventory });
  });

  crm.get("/warehouse/inventory/:id", async (req, reply) => {
    const id = idParam(req);
    const inv = id ? await d.inventory.get(id) : null;
    if (!inv) return reply.code(404).send({ ok: false, error: "Інвентаризацію не знайдено" });
    return { ok: true, inventory: inv };
  });

  crm.post("/warehouse/inventory/:id/counts", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Інвентаризацію не знайдено" });
    const b = z
      .object({
        entries: z
          .array(
            z
              .object({
                productId: z.string().regex(/^\d{1,18}$/).transform((v) => BigInt(v)).optional(),
                sku: z.string().trim().min(1).max(80).optional(),
                counted: z.number().int().min(0).max(1_000_000).nullable(),
              })
              .strict()
              .refine((e) => e.productId != null || e.sku, "вкажіть productId або sku"),
          )
          .min(1)
          .max(1000),
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${b.error.issues[0]?.message ?? ""}` });
    try {
      return { ok: true, inventory: await d.inventory.record(id, b.data.entries, actor(req)) };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.post("/warehouse/inventory/:id/close", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Інвентаризацію не знайдено" });
    try {
      const r = await d.inventory.close(id, actor(req));
      return { ok: true, ...r };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });

  crm.post("/warehouse/inventory/:id/cancel", async (req, reply) => {
    const id = idParam(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Інвентаризацію не знайдено" });
    try {
      return { ok: true, inventory: await d.inventory.cancel(id, actor(req)) };
    } catch (e) {
      const r = fail(e);
      return reply.code(r.status).send(r.body);
    }
  });
}
