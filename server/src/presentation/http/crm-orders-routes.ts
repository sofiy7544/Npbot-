/**
 * CRM: замовлення — список, ручне створення, масові дії, відповідальні, оплата Mono, ТТН.
 * Винесено з crm-routes.ts (18.12.2026) без зміни логіки: реєструється всередині захищеної області /api/crm
 * (авторизація, ролі й «лише власник» — у хуку crm-routes.ts).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { HttpDeps } from "./server.js";
import { badRequest, idOf, money, nullableStr, type CrmCtx } from "./route-helpers.js";
import { amountDueNow } from "../../domain/miniapp.js";
import { codFee, prepaidExcess, prepaidExcessMessage, shippingCost } from "../../domain/shop-rules.js";
import { serial } from "../../shared/serial.js";
import { BULK_MAX, BULK_ORDER_STATUSES, bulkOrderSkip, bulkSummary } from "../../domain/bulk-rules.js";

/** Ручні замовлення CRM створюються по одному (перевірка складу + резерв атомарні в межах процесу). */
const manualOrderQueue = serial();

const OrderStatusEnum = z.enum(["NEW", "CONFIRMED", "SHIPPED", "DELIVERED", "REFUSED", "RETURNED", "CANCELLED"]);
const DeliveryEnum = z.enum(["NP_BRANCH", "NP_POSTOMAT", "NP_COURIER"]);
const PaymentEnum = z.enum(["COD", "PREPAID", "ONLINE"]);

const PatchSchema = z
  .object({
    status: OrderStatusEnum,
    /** Причина скасування — з вікна «Скасувати замовлення» (лише разом зі status CANCELLED). */
    cancelReason: z.string().trim().min(1).max(200),
    managerNote: nullableStr(2000),
    isPaid: z.boolean(),
    prepaidAmount: money,
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(5).max(30),
    email: nullableStr(200),
    deliveryType: DeliveryEnum,
    cityName: z.string().trim().min(1).max(120),
    cityRef: nullableStr(64),
    warehouseNumber: nullableStr(16),
    warehouseRef: nullableStr(64),
    warehouseText: nullableStr(300),
    courierAddress: nullableStr(300),
    paymentType: PaymentEnum,
    /** Етап 10: true — менеджер перевірив чек клієнта (знімає «чек отримано — перевірити»). */
    receiptChecked: z.literal(true),
    prepayRequired: money,
    /** Етап 7: відповідальний менеджер (id працівника); null — зняти. */
    assigneeId: z.string().regex(/^\d{1,18}$/).nullable(),
  })
  .partial()
  .strict();

const ManualOrderSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(5).max(30),
    email: nullableStr(200).optional(),
    deliveryType: DeliveryEnum,
    cityName: z.string().trim().min(1).max(120),
    cityRef: nullableStr(64).optional(),
    warehouseNumber: nullableStr(16).optional(),
    warehouseRef: nullableStr(64).optional(),
    warehouseText: nullableStr(300).optional(),
    courierAddress: nullableStr(300).optional(),
    paymentType: PaymentEnum,
    items: z
      .array(
        z.object({
          sku: z.string().trim().min(1).max(80),
          qty: z.number().int().min(1).max(100),
          /** Своя ціна за штуку (домовленість із клієнтом). Не задано — ціна з «Товарів». */
          unitPrice: money.optional(),
        }).strict(),
      )
      .min(1)
      .max(50),
    discount: money.optional(),
    /**
     * Етап 10: доставку оплачує покупець за тарифами НП (у суму не входить) → не задано = 0.
     * Можна вказати суму, якщо менеджер домовився інакше.
     */
    shippingCost: money.optional(),
    /** Етап 10: мінімальна передоплата для наложки. Не задано — за правилами (200 грн); 0 — без передоплати. */
    prepayRequired: money.optional(),
    prepaidAmount: money.optional(),
    comment: nullableStr(2000).optional(),
    managerNote: nullableStr(2000).optional(),
    conversationId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
    confirm: z.boolean().optional(),
    /** Продати більше, ніж вільно на складі (менеджер явно підтвердив). Без нього — 409 insufficient_stock. */
    allowOversell: z.boolean().optional(),
    /**
     * Етап 7: ключ створення (генерує форма один раз). Повтор з тим самим ключем (подвійний клік, повтор мережі)
     * повертає вже створене замовлення, а не друге (externalId "crm:<ключ>").
     */
    requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
    assigneeId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
  })
  .strict();

export async function registerCrmOrderRoutes(crm: FastifyInstance, deps: HttpDeps, ctx: CrmCtx): Promise<void> {
  const { orders, admin } = deps;
  const { actor, withNames } = ctx;
  // ── Замовлення ──────────────────────────────────────────
  crm.get("/orders", async (req, reply) => {
    const q = z
      .object({
        status: OrderStatusEnum.optional(),
        source: z.enum(["SITE", "TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS", "TIKTOK", "MANUAL"]).optional(),
        callback: z.enum(["1", "0", "true", "false"]).transform((v) => v === "1" || v === "true").optional(),
        receipt: z.enum(["1", "true"]).transform(() => true).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(200).optional(),
        /** Етап 7: «me» — мої, «none» — без менеджера, або id працівника. */
        assignee: z.union([z.enum(["me", "none"]), z.string().regex(/^\d{1,18}$/)]).optional(),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ok: false, error: "Невірний фільтр" });
    const { assignee, ...rest } = q.data;
    const assigneeId =
      assignee === undefined ? undefined : assignee === "none" ? null : assignee === "me" ? (req.principal!.staffId ?? null) : BigInt(assignee);
    return { ok: true, ...(await orders.list({ ...rest, ...(assigneeId !== undefined ? { assigneeId } : {}) })) };
  });

  crm.post("/orders", async (req, reply) => {
    const body = ManualOrderSchema.safeParse(req.body);
    if (!body.success) return badRequest(reply, body.error);
    const b = body.data;
    // Перевірка складу й створення замовлення — одна черга: інакше два одночасні замовлення
    // бачать той самий вільний залишок і обидва проходять (продано більше, ніж є).
    return manualOrderQueue(async () => {
    // Повтор того самого створення (подвійний клік / повтор мережі) — віддаємо вже створене, без перевірки складу.
    const externalId = b.requestId ? `crm:${b.requestId}` : null;
    if (externalId) {
      const existing = await deps.prisma.order.findUnique({ where: { externalId }, select: { id: true } });
      if (existing) return reply.code(200).send({ ok: true, duplicate: true, order: await orders.get(existing.id) });
    }
    const assigneeId = await assigneeOf(b.assigneeId);
    if (assigneeId === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });

    const products = await admin.products.findBySkus(b.items.map((i) => i.sku));
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const missing = b.items.filter((i) => !bySku.has(i.sku)).map((i) => i.sku);
    if (missing.length) return reply.code(400).send({ ok: false, error: `Немає таких товарів: ${missing.join(", ")}` });
    // Склад: менеджер не продає більше, ніж вільно (фізичний − резерв), без явного підтвердження.
    // Товари без обліку (stockQty = null) не перевіряються.
    if (!b.allowOversell) {
      const want = new Map<string, number>();
      for (const i of b.items) want.set(i.sku, (want.get(i.sku) ?? 0) + i.qty);
      const shortages = [...want.entries()]
        .map(([s, qty]) => {
          const p = bySku.get(s)!;
          const free = p.stockQty == null ? null : p.stockQty - (p.reservedQty ?? 0);
          return { sku: s, name: p.name, qty, free };
        })
        .filter((x) => x.free != null && x.qty > x.free);
      if (shortages.length) {
        return reply.code(409).send({
          ok: false,
          code: "insufficient_stock",
          error: `Недостатньо на складі: ${shortages.map((x) => `${x.name} — вільно ${Math.max(0, x.free!)}, потрібно ${x.qty}`).join("; ")}`,
          shortages,
        });
      }
    }
    const items = b.items.map((i) => {
      const p = bySku.get(i.sku)!;
      return { sku: p.sku, name: p.name, color: p.color, qty: i.qty, unitPrice: i.unitPrice ?? p.price };
    });

    let source: "MANUAL" | "INSTAGRAM" | "FACEBOOK" | "TELEGRAM" | "THREADS" | "SITE" = "MANUAL";
    let conversationId: bigint | null = null;
    if (b.conversationId) {
      const conv = await deps.conversations.getConversation(BigInt(b.conversationId));
      if (!conv) return reply.code(400).send({ ok: false, error: "Діалог не знайдено" });
      conversationId = conv.id;
      source = conv.channel;
    }

    const goods = items.reduce((s, i) => s + i.unitPrice * i.qty, 0) - (b.discount ?? 0);
    // 26.12.2026: перевіряємо до створення — інакше замовлення з'явилось би без записаної передоплати.
    const money = { total: Math.max(0, goods), shippingCost: 0, prepaidAmount: b.prepaidAmount ?? 0 };
    if (prepaidExcess(money) > 0) return reply.code(400).send({ ok: false, error: prepaidExcessMessage(money) });
    const r = await orders.create(
      {
        source,
        externalId,
        assigneeId,
        conversationId,
        firstName: b.firstName,
        lastName: b.lastName,
        phone: b.phone,
        email: b.email ?? null,
        deliveryType: b.deliveryType,
        cityName: b.cityName,
        cityRef: b.cityRef ?? null,
        warehouseNumber: b.warehouseNumber ?? null,
        warehouseRef: b.warehouseRef ?? null,
        warehouseText: b.warehouseText ?? null,
        courierAddress: b.courierAddress ?? null,
        paymentType: b.paymentType,
        paymentMethod: "crm",
        items,
        discount: b.discount ?? 0,
        shippingCost: b.shippingCost ?? shippingCost(b.deliveryType, Math.max(0, goods)),
        codFee: codFee(b.paymentType),
        ...(b.prepayRequired !== undefined ? { prepayRequired: b.prepayRequired } : {}),
        comment: b.comment ?? null,
        raw: { createdIn: "crm", by: actor(req) },
      },
      actor(req),
    );
    if (!r.ok) return reply.code(r.error.code.startsWith("validation") ? 400 : 500).send({ ok: false, error: r.error.message });
    const id = r.value.order.id;
    const follow = {
      ...(b.confirm ? { status: "CONFIRMED" as const } : {}),
      ...(b.prepaidAmount ? { prepaidAmount: b.prepaidAmount } : {}),
      ...(b.managerNote ? { managerNote: b.managerNote } : {}),
    };
    if (Object.keys(follow).length) await orders.update(id, follow, actor(req));
    return reply.code(201).send({ ok: true, order: await orders.get(id) });
    });
  });

  crm.get("/orders/:id", async (req, reply) => {
    const id = idOf(req);
    const order = id ? await orders.get(id) : null;
    if (!order) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    const name = await withNames();
    return { ok: true, order: { ...order, events: order.events.map((e) => ({ ...e, actorName: name(e.actor) })) } };
  });

  // ── Етап 7: відповідальні менеджери й масові дії ─────────
  /** id працівника → bigint; null — зняти; false — такого активного працівника немає. */
  const assigneeOf = async (raw: string | null | undefined): Promise<bigint | null | undefined | false> => {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    const u = await deps.prisma.staffUser.findUnique({ where: { id: BigInt(raw) }, select: { isActive: true, role: true } });
    return u?.isActive && u.role !== "VIEWER" ? BigInt(raw) : false;
  };

  /** Кого можна призначити відповідальним (усі ролі бачать імена; логіни й ролі — ні). */
  crm.get("/team", async (req) => ({
    ok: true,
    items: await deps.prisma.staffUser.findMany({ where: { isActive: true, role: { not: "VIEWER" } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    /** Хто я (id працівника; null — власник за токеном): форма ставить «відповідальний — я» за замовчуванням. */
    meId: req.principal!.staffId == null ? null : String(req.principal!.staffId),
  }));

  crm.post("/orders/bulk", async (req, reply) => {
    const b = z
      .object({
        ids: z.array(z.string().regex(/^\d{1,18}$/)).min(1).max(BULK_MAX),
        action: z.enum(["status", "assign"]),
        status: z.enum(BULK_ORDER_STATUSES).optional(),
        assigneeId: z.string().regex(/^\d{1,18}$/).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!b.success) return badRequest(reply, b.error);
    const { ids, action, status } = b.data;
    if (action === "status" && !status) return reply.code(400).send({ ok: false, error: "Оберіть статус" });
    let assigneeId: bigint | null = null;
    if (action === "assign") {
      if (b.data.assigneeId === undefined) return reply.code(400).send({ ok: false, error: "Оберіть менеджера" });
      const a = await assigneeOf(b.data.assigneeId);
      if (a === false || a === undefined) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
      assigneeId = a;
    }
    const results: Array<{ id: string; ok: boolean; reason?: string }> = [];
    // По одному й послідовно: кожне замовлення проходить звичайний update (резерв / списання / події),
    // а черга спільна з ручним створенням — склад не рахується двічі.
    await manualOrderQueue(async () => {
      for (const raw of [...new Set(ids)]) {
        const id = BigInt(raw);
        const o = await deps.prisma.order.findUnique({ where: { id }, select: { status: true } });
        if (!o) { results.push({ id: raw, ok: false, reason: "не знайдено" }); continue; }
        if (action === "status") {
          const skip = bulkOrderSkip(o.status, status!);
          if (skip) { results.push({ id: raw, ok: false, reason: skip }); continue; }
        }
        const r = await orders.update(id, action === "status" ? { status: status! } : { assigneeId }, actor(req));
        results.push(r.ok ? { id: raw, ok: true } : { id: raw, ok: false, reason: r.error.message });
      }
    });
    return { ok: true, ...bulkSummary(results) };
  });

  crm.patch("/orders/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    const body = PatchSchema.safeParse(req.body);
    if (!body.success) return badRequest(reply, body.error);
    const { receiptChecked, assigneeId: rawAssignee, ...patch } = body.data;
    const assigneeId = rawAssignee === undefined ? undefined : await assigneeOf(rawAssignee);
    if (assigneeId === false) return reply.code(400).send({ ok: false, error: "Такого активного працівника немає" });
    const r = await orders.update(id, { ...patch, ...(assigneeId !== undefined ? { assigneeId } : {}), ...(receiptChecked ? { receiptAt: null } : {}) }, actor(req));
    if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 400).send({ ok: false, error: r.error.message });
    return { ok: true, order: await orders.get(id) };
  });

  // 18.12.2026 (власник): клієнти платять лише карткою — менеджер бере посилання monobank на суму «зараз»
  // (передоплата / уся сума) й надсилає клієнту сам (Instagram, дзвінок, замовлення з CRM). Банк сам повідомить про оплату.
  crm.post("/orders/:id/pay-link", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idOf(req);
    const o = id ? await deps.prisma.order.findUnique({ where: { id } }) : null;
    if (!o) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    if (o.isPaid || o.status === "CANCELLED" || ["DELIVERED", "REFUSED", "RETURNED"].includes(o.status)) {
      return reply.code(422).send({ ok: false, error: "Замовлення вже оплачене або закрите — посилання не потрібне" });
    }
    // Аудит 19.12.2026: сума — лише ЗАЛИШОК (уже сплачене віднімаємо); нічого не лишилось — посилання не робимо.
    const due = amountDueNow(o);
    if (due <= 0) {
      const error = o.prepaidAmount <= 0
        ? "Сума до сплати — 0 ₴: посилання на оплату не потрібне"
        : o.paymentType === "COD"
        ? "Передоплату вже отримано — решту клієнт сплатить на пошті"
        : `Замовлення вже сплачено повністю (внесено ${o.prepaidAmount} ₴) — нове посилання не потрібне`;
      return reply.code(422).send({ ok: false, error });
    }
    if (!deps.payLink) return reply.code(503).send({ ok: false, error: "Еквайринг Mono не підключено (Налаштування → Реквізити ФОП → токен Mono)" });
    // Подію pay_link (сума, invoiceId, хто взяв) записує сам payLink (main.container.ts) — для звірки оплат Mono.
    const link: { amountUah: number; reference: string; destination: string; actor?: string } = {
      amountUah: due,
      reference: String(o.id),
      destination: `Оплата замовлення ${o.number}`,
      actor: actor(req),
    };
    const url = await deps.payLink(link).catch(() => null);
    if (!url) return reply.code(502).send({ ok: false, error: "Mono не створив посилання — перевірте токен еквайрингу в Налаштуваннях" });
    return { ok: true, url, amount: due };
  });

  crm.post("/orders/:id/ttn", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    // Перший час — лише з підтвердженням у групі Posta: тут тільки запит, ТТН створить «✅» у Posta.
    if (deps.ttnApproval && (await deps.ttnApproval.mode()) === "approval") {
      const q = await deps.ttnApproval.request(id, actor(req));
      if (!q.ok) return reply.code(q.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: q.error.message });
      return { ok: true, pending: true, already: q.value.already, order: await orders.get(id) };
    }
    const r = await deps.createTtn.execute(id, actor(req));
    if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: r.error.message });
    return { ok: true, ...r.value, order: await orders.get(id) };
  });

  // 18.12.2026 (власник): «видаляти, якщо раптом щось не так» — лише поки посилку не передано НП.
  crm.post("/orders/:id/ttn/delete", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    if (!deps.deleteTtn) return reply.code(503).send({ ok: false, error: "Видалення ТТН недоступне" });
    const r = await deps.deleteTtn.execute(id, actor(req));
    if (!r.ok) return reply.code(r.error.code === "db.not_found" ? 404 : 422).send({ ok: false, error: r.error.message });
    return { ok: true, ...r.value, order: await orders.get(id) };
  });

  crm.post("/orders/:id/refresh-status", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(404).send({ ok: false, error: "Замовлення не знайдено" });
    const r = await deps.sync.refreshOrder(id, actor(req));
    return { ok: true, ...r, order: await orders.get(id) };
  });
}
