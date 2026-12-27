/**
 * Orders: create (from any channel), read and edit (CRM).
 *
 * Channel-agnostic on purpose: the site, the Telegram bot and — in stage 2 — the AI
 * agent for Instagram / Facebook / Threads all create orders through `create()`.
 */
import { TTN_REQUEST_EVENTS, ttnRequestState } from "../../../domain/ttn-request.js";
import type { DeliveryType, Order, OrderSource, OrderStatus, PaymentType, Prisma, PrismaClient } from "@prisma/client";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { formatOrderNumber, ORDER_STATUS_LABEL } from "../../../domain/order-status.js";
import { sitePaymentApplies, sitePaymentDue, sitePaymentMessage, sitePaymentOk } from "../../../domain/site-payment.js";
import { codPaidShortfall, codPaidShortfallMessage, orderTerms, paymentState, prepaidExcess, prepaidExcessMessage, prepayRequired } from "../../../domain/shop-rules.js";
import { codPrepayNeed, incomingPaymentPlan } from "../../../domain/incoming-payment.js";
import type { OrderNotifier, OrderWithItems } from "../../ports/notifier.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";
import { esc } from "../../../shared/html.js";

const log = makeLogger("orders");

export type OrderItemInput = {
  sku: string;
  name: string;
  color?: string | null;
  qty: number;
  unitPrice: number;
  weightKg?: number | null;
};

export type OrderInput = {
  externalId?: string | null;
  /** Етап 7: відповідальний менеджер (StaffUser.id). */
  assigneeId?: bigint | null;
  source: OrderSource;
  conversationId?: bigint | null;

  firstName: string;
  lastName: string;
  phone: string;
  email?: string | null;

  deliveryType: DeliveryType;
  cityName: string;
  cityRef?: string | null;
  warehouseNumber?: string | null;
  warehouseRef?: string | null;
  warehouseText?: string | null;
  courierAddress?: string | null;

  paymentType: PaymentType;
  paymentMethod?: string | null;

  items: OrderItemInput[];
  discount?: number;
  shippingCost?: number;
  codFee?: number;
  /** Суми, які порахував клієнт (сайт). Сервер рахує сам і позначає розбіжність. */
  declaredSubtotal?: number | null;
  declaredTotal?: number | null;

  comment?: string | null;
  lang?: string | null;
  raw?: unknown;
  /** Етап 7: сирі utm ({ source, medium, campaign }) і шлях сторінки ("/go/"). */
  utm?: Record<string, string> | null;
  landing?: string | null;
  /** «Передзвонити»: лише ім'я й телефон, доставку уточнює менеджер. Може бути без товарів. */
  callback?: boolean;
  /**
   * Етап 10: мінімальна передоплата. Не задано — за правилами магазину (наложка — 200 грн, повна оплата — 0).
   * 0 — без передоплати (напр. домовленість менеджера).
   */
  prepayRequired?: number;
  /**
   * Аудит 18.12.2026: велике замовлення з сайту / Mini App — не резервувати товар одразу (стан складу RELEASED),
   * резерв з'явиться, коли менеджер підтвердить замовлення. Див. stock-rules.ts deferPublicReserve.
   */
  deferStock?: boolean;
};

export type OrderUpdate = Partial<{
  status: OrderStatus;
  /** Причина скасування (лише разом зі status CANCELLED): у подію status_changed і в повідомлення групі. */
  cancelReason: string;
  managerNote: string | null;
  isPaid: boolean;
  prepaidAmount: number;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  deliveryType: DeliveryType;
  cityName: string;
  cityRef: string | null;
  warehouseNumber: string | null;
  warehouseRef: string | null;
  warehouseText: string | null;
  courierAddress: string | null;
  paymentType: PaymentType;
  /** Етап 10: null — менеджер перевірив чек (знімає «чек отримано — перевірити»). */
  receiptAt: Date | null;
  prepayRequired: number;
  /** Етап 7: відповідальний менеджер; null — зняти. */
  assigneeId: bigint | null;
}>;

/** Етап 10: підпис стану оплати (CRM, Telegram). */
export function withPayment<T extends Order>(o: T): T & { payment: { code: string; label: string } } {
  // Етап 13: terms — готові суми для CRM (передоплата, наложка на пошті = сума − передоплата, орієнтовна комісія НП).
  return { ...o, payment: paymentState(o), terms: orderTerms(o) };
}

/** Етап 9: що OrderService повідомляє складу (StockService). Обидва методи ніколи не кидають. */
export interface OrderStockHooks {
  orderCreated(orderId: bigint, actor: string, opts?: { defer?: boolean }): Promise<void>;
  orderStatus(orderId: bigint, status: OrderStatus, actor: string): Promise<void>;
}

/** Статуси, які менеджер може виставити вручну (решту рухає НП). */
const MANUAL_STATUSES: readonly OrderStatus[] = ["NEW", "CONFIRMED", "CANCELLED", "SHIPPED", "DELIVERED", "REFUSED", "RETURNED"];

export class OrderService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly notifier: OrderNotifier,
    private readonly numberPrefix: string,
    /** Етап 9: склад (резерв / списання). Необов'язково — без нього залишки не рухаються. */
    private readonly stock?: OrderStockHooks,
  ) {}

  /**
   * Етап 10: менеджер підтвердив оплату (позначка «оплачено» або передоплата ≥ потрібної) — подяка
   * клієнту в діалог (якщо замовлення з діалогу). Підставляє main.container.ts. Ніколи не автоматично за чеком.
   */
  onPaymentConfirmed: ((order: Order, actor: string) => Promise<void>) | null = null;

  /** Створює замовлення. Ідемпотентно за externalId: повтор повертає існуюче (created=false). */
  async create(input: OrderInput, actor: string): Promise<Result<{ order: OrderWithItems; created: boolean }>> {
    if (!input.items.length && !input.callback) return err(new AppError("validation.missing_field", "Замовлення без товарів", { field: "items" }));

    if (input.externalId) {
      const existing = await this.prisma.order.findUnique({ where: { externalId: input.externalId }, include: { items: true } });
      if (existing) return ok({ order: existing, created: false });
    }

    const phone = Phone.tryParse(input.phone);
    const subtotal = input.items.reduce((s, it) => s + it.unitPrice * it.qty, 0);
    const discount = Math.max(0, Math.round(input.discount ?? 0));
    const shippingCost = Math.max(0, Math.round(input.shippingCost ?? 0));
    const codFee = Math.max(0, Math.round(input.codFee ?? 0));
    const total = Math.max(0, subtotal - discount + shippingCost + codFee);

    const warnings: Record<string, unknown>[] = [];
    if (!phone) warnings.push({ kind: "phone_invalid", phone: input.phone });
    if (input.declaredTotal != null && Math.round(input.declaredTotal) !== total) {
      warnings.push({ kind: "total_mismatch", declared: input.declaredTotal, computed: total });
    }
    if (input.items.some((it) => !it.unitPrice)) warnings.push({ kind: "item_without_price" });
    // Етап 7: артикул, якого немає в «Товарах» (напр. stanley-quencher-30 з лендингу) — приймаємо, але позначаємо.
    let unknown: string[] = [];
    const skus = [...new Set(input.items.map((it) => it.sku))];
    if (skus.length) {
      const known = new Set(
        (await this.prisma.product.findMany({ where: { sku: { in: skus } }, select: { sku: true } }).catch(() => skus.map((sku) => ({ sku })))).map((p) => p.sku),
      );
      unknown = skus.filter((s) => !known.has(s));
      if (unknown.length) warnings.push({ kind: "unknown_product", skus: unknown });
    }

    try {
      const order = await this.prisma.$transaction(async (tx) => {
        const customer = phone
          ? await tx.customer.upsert({
              where: { phone: phone.value },
              create: {
                phone: phone.value,
                email: input.email ?? null,
                fullName: `${input.lastName} ${input.firstName}`.trim(),
                cityName: input.cityName,
                totalOrders: 1,
                lastOrderAt: new Date(),
              },
              update: {
                totalOrders: { increment: 1 },
                lastOrderAt: new Date(),
                cityName: input.cityName,
                ...(input.email ? { email: input.email } : {}),
              },
            })
          : null;

        const created = await tx.order.create({
          data: {
            number: `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            externalId: input.externalId ?? null,
            assigneeId: input.assigneeId ?? null,
            source: input.source,
            customerId: customer?.id ?? null,
            conversationId: input.conversationId ?? null,
            firstName: input.firstName.trim(),
            lastName: input.lastName.trim(),
            phone: phone?.value ?? input.phone.trim(),
            email: input.email ?? null,
            deliveryType: input.deliveryType,
            cityName: input.cityName.trim(),
            cityRef: input.cityRef ?? null,
            warehouseNumber: input.warehouseNumber ?? null,
            warehouseRef: input.warehouseRef ?? null,
            warehouseText: input.warehouseText ?? null,
            courierAddress: input.courierAddress ?? null,
            paymentType: input.paymentType,
            paymentMethod: input.paymentMethod ?? null,
            subtotal,
            discount,
            shippingCost,
            codFee,
            total,
            comment: input.comment ?? null,
            lang: input.lang ?? null,
            utm: input.utm ? (input.utm as Prisma.InputJsonValue) : undefined,
            landing: input.landing ?? null,
            callback: input.callback ?? false,
            prepayRequired: Math.max(0, Math.round(input.prepayRequired ?? prepayRequired(input.paymentType, total))),
            rawPayload: (input.raw ?? {}) as Prisma.InputJsonValue,
            items: {
              create: input.items.map((it) => ({
                sku: it.sku,
                name: it.name,
                color: it.color ?? null,
                qty: it.qty,
                unitPrice: Math.round(it.unitPrice),
                weightKg: it.weightKg ?? null,
              })),
            },
            events: {
              create: [
                { type: "created", actor, payload: { source: input.source, ...(input.utm ? { utm: input.utm } : {}), ...(input.landing ? { landing: input.landing } : {}), ...(input.callback ? { callback: true } : {}) } },
                ...warnings.map((w) => ({ type: "warning", actor: "system", payload: w as Prisma.InputJsonValue })),
              ],
            },
          },
        });
        return tx.order.update({
          where: { id: created.id },
          data: { number: formatOrderNumber(this.numberPrefix, created.id) },
          include: { items: true },
        });
      });

      log.info({ orderId: order.id, number: order.number, source: order.source, total: order.total }, "order.created");
      if (this.stock) await this.stock.orderCreated(order.id, actor, { defer: input.deferStock === true });
      void this.notifier.orderCreated(order, unknown.length ? { unknownSkus: unknown } : {}).catch((e) => log.warn({ err: String(e) }, "order.notify_failed"));
      return ok({ order, created: true });
    } catch (e) {
      // Гонка двох однакових запитів: другий упирається в unique(externalId).
      if (input.externalId && (e as { code?: string }).code === "P2002") {
        const existing = await this.prisma.order.findUnique({ where: { externalId: input.externalId }, include: { items: true } });
        if (existing) return ok({ order: existing, created: false });
      }
      log.error({ err: String(e) }, "order.create_failed");
      return err(new AppError("db.transaction_failed", "Не вдалося зберегти замовлення", {}, e));
    }
  }

  /**
   * Оновлення активного замовлення на місці (бот: клієнт змінив відділення / доставку / оплату / контакти).
   * Безпечно лише коли замовлення ще редаговане (NEW|CONFIRMED, не оплачене, без ТТН, не відправлене) І набір
   * товарів НЕ змінюється (склад на льоту не чіпаємо). Інакше revised=false з reason — рішення за менеджером.
   */
  async revise(
    orderId: bigint,
    input: OrderInput,
    actor: string,
  ): Promise<Result<{ order: OrderWithItems; revised: boolean; reason?: "not_editable" | "items_changed" }>> {
    const current = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true, shipments: { select: { ttn: true } } } });
    if (!current) return err(new AppError("db.not_found", "Замовлення не знайдено", { orderId: String(orderId) }));

    const editable =
      (current.status === "NEW" || current.status === "CONFIRMED") && !current.isPaid && current.stockState !== "SHIPPED" && !current.shipments.some((s) => s.ttn);
    if (!editable) return ok({ order: { ...current, shipments: undefined } as unknown as OrderWithItems, revised: false, reason: "not_editable" });

    // Товар/кількість лишаємо менеджеру — зміна складу (резерв) на льоту небезпечна.
    const multiset = (items: Array<{ sku: string | null; qty: number }>) =>
      [...items.reduce((m, it) => m.set(it.sku ?? "", (m.get(it.sku ?? "") ?? 0) + it.qty), new Map<string, number>())].sort(([a], [b]) => a.localeCompare(b)).map(([s, q]) => `${s}:${q}`).join(",");
    if (multiset(input.items) !== multiset(current.items)) return ok({ order: { ...current, shipments: undefined } as unknown as OrderWithItems, revised: false, reason: "items_changed" });

    const phone = Phone.tryParse(input.phone);
    const subtotal = current.items.reduce((s, it) => s + it.unitPrice * it.qty, 0); // ті самі товари — ціни не чіпаємо
    const discount = Math.max(0, Math.round(current.discount ?? 0));
    const shippingCost = Math.max(0, Math.round(input.shippingCost ?? 0));
    const codFee = Math.max(0, Math.round(input.codFee ?? 0));
    const total = Math.max(0, subtotal - discount + shippingCost + codFee);
    const prepay = Math.max(0, Math.round(input.prepayRequired ?? prepayRequired(input.paymentType, total)));

    const changes: string[] = [];
    if (current.deliveryType !== input.deliveryType) changes.push(`доставка: ${current.deliveryType}→${input.deliveryType}`);
    if ((current.warehouseNumber ?? "") !== (input.warehouseNumber ?? "")) changes.push(`відділення: ${current.warehouseNumber ?? "—"}→${input.warehouseNumber ?? "—"}`);
    if (current.paymentType !== input.paymentType) changes.push(`оплата: ${current.paymentType}→${input.paymentType}`);
    if ((current.courierAddress ?? "") !== (input.courierAddress ?? "")) changes.push("адреса кур'єра");
    if (current.phone !== (phone?.value ?? input.phone.trim())) changes.push("телефон");
    if (`${current.lastName} ${current.firstName}`.trim() !== `${input.lastName} ${input.firstName}`.trim()) changes.push("ПІБ");
    // 26.12.2026: місто й побажання теж — інакше в групі видно «змінено», а що саме — ні.
    if (current.cityName.trim() !== input.cityName.trim()) changes.push(`місто: ${current.cityName || "—"}→${input.cityName.trim()}`);
    if (input.comment != null && (current.comment ?? "") !== input.comment) changes.push(`побажання: ${input.comment.slice(0, 200)}`);
    if (current.total !== total) changes.push(`сума: ${current.total}→${total} грн`);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        externalId: input.externalId ?? current.externalId,
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        phone: phone?.value ?? input.phone.trim(),
        deliveryType: input.deliveryType,
        cityName: input.cityName.trim(),
        cityRef: input.cityRef ?? null,
        warehouseNumber: input.warehouseNumber ?? null,
        warehouseRef: input.warehouseRef ?? null,
        warehouseText: input.warehouseText ?? null,
        courierAddress: input.courierAddress ?? null,
        paymentType: input.paymentType,
        shippingCost,
        codFee,
        total,
        prepayRequired: prepay,
        ...(input.comment != null ? { comment: input.comment } : {}),
        events: { create: { type: "revised", actor, payload: { changes } } },
      },
      include: { items: true },
    });
    log.info({ orderId: order.id, number: order.number, changes }, "order.revised");
    // Аудит 19.12.2026: текст іде в Telegram як HTML — номер відділення й інші значення від клієнта екрануємо.
    // 27.12.2026 (власник): одна картка на замовлення — нова замість попередньої, а не ще одне повідомлення знизу.
    if (changes.length) void (this.notifier.orderRevised
      ? this.notifier.orderRevised(order, changes)
      : this.notifier.orderUpdate(order, `✏️ Замовлення ${esc(order.number)} змінено клієнтом: ${esc(changes.join("; "))}.`)
    ).catch((e) => log.warn({ err: String(e) }, "order.revise_notify_failed"));
    return ok({ order, revised: true });
  }

  async list(opts: { status?: OrderStatus; source?: OrderSource; callback?: boolean; receipt?: boolean; q?: string; page?: number; pageSize?: number; assigneeId?: bigint | null }) {
    const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const q = opts.q?.trim();
    const where: Prisma.OrderWhereInput = {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.source ? { source: opts.source } : {}),
      ...(opts.callback !== undefined ? { callback: opts.callback } : {}),
      // Етап 11: «🧾 Чек отримано — перевірити» з «Огляду».
      ...(opts.receipt ? { receiptAt: { not: null } } : {}),
      // Етап 7: «мої замовлення» / «без менеджера» (null).
      ...(opts.assigneeId !== undefined ? { assigneeId: opts.assigneeId } : {}),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { phone: { contains: q.replace(/[^\d+]/g, "") || q } },
              { lastName: { contains: q, mode: "insensitive" } },
              { firstName: { contains: q, mode: "insensitive" } },
              { cityName: { contains: q, mode: "insensitive" } },
              { shipments: { some: { ttn: { contains: q } } } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          // Список і CSV показують чинну ТТН; видалені (CANCELLED) видно в картці замовлення (get).
          shipments: { where: { deletedAt: null, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 1 },
          assignee: { select: { id: true, name: true } },
        },
      }),
    ]);
    // 26.12.2026: «ТТН чекає підтвердження в Posta» — щоб у списку не пропонувати створити її ще раз.
    const open = items.filter((o) => !o.shipments.length && (o.status === "NEW" || o.status === "CONFIRMED")).map((o) => o.id);
    const asks = open.length
      ? await this.prisma.orderEvent.findMany({ where: { orderId: { in: open }, type: { in: [...TTN_REQUEST_EVENTS] } }, select: { id: true, orderId: true, type: true, createdAt: true } })
      : [];
    const now = new Date();
    return { total, page, pageSize, items: items.map((o) => ({ ...withPayment(o), ttnRequest: ttnRequestState(asks.filter((e) => e.orderId === o.id), now) })) };
  }

  async get(id: bigint) {
    const o = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        events: { orderBy: { createdAt: "desc" } },
        shipments: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
        customer: true,
        assignee: { select: { id: true, name: true } },
      },
    });
    return o ? { ...withPayment(o), ttnRequest: o.shipments.some((s) => s.status !== "CANCELLED") ? null : ttnRequestState(o.events, new Date()) } : null;
  }

  /**
   * Етап 10: клієнт надіслав чек (фото / PDF) — «чек отримано — перевірити». Оплату НЕ підтверджує:
   * isPaid / prepaidAmount змінює лише менеджер.
   */
  async markReceipt(id: bigint, actor: string, payload: Record<string, unknown> = {}): Promise<Order | null> {
    const o = await this.prisma.order.findUnique({ where: { id } });
    if (!o || o.isPaid) return o;
    return this.prisma.order.update({
      where: { id },
      data: { receiptAt: new Date(), events: { create: { type: "receipt", actor, payload: { ...payload, note: "чек отримано — перевірити" } as Prisma.InputJsonValue } } },
    });
  }

  /**
   * 19.12.2026 (власник): банк підтвердив оплату — записуємо її САМІ в будь-якому каналі (сайт, Mini App, бот,
   * Instagram / CRM). Джерела: посилання Mono (після confirmPaid, actor "mono:acquiring") і переказ на рахунок ФОП
   * із виписки monobank (actor "mono:statement"). Кожен платіж сюди потрапляє рівно раз (claimOnce mono.paid:<invoiceId> /
   * bank.tx:<id>), тож оплату ДОДАЄМО до вже внесеного. Арифметика — domain/incoming-payment.ts (наложка «оплачено»
   * лише за всю суму товарів). Статус змінюється лише для замовлень із сайту (автопідтвердження в update);
   * інші канали — лише поля оплати. Не закриває крок (менше передоплати / решти) — нічого не змінюємо, менеджер звіряє.
   * source — у подію payment_recorded (invoiceId / txId, сума, платник «Прізвище І.»). Подія пишеться в ТІЙ САМІЙ
   * транзакції, що й оплата: є подія з txId ⇔ оплату записано (MonoStatementService так перевіряє збій посеред запису).
   * Оптимістично: записуємо, лише якщо prepaidAmount / isPaid не змінились після читання (інакше — ще одна спроба),
   * щоб одночасні вебхук / виписка / менеджер не загубили одне одного.
   */
  async recordBankPayment(
    id: bigint,
    amountUah: number,
    actor: string,
    source: Record<string, string | number | null> = {},
  ): Promise<{ recorded: boolean; confirmed: boolean; reason?: string; isPaid?: boolean; prepaidAmount?: number; overpaid?: number }> {
    for (let attempt = 0; ; attempt++) {
      const o = await this.prisma.order.findUnique({ where: { id } });
      if (!o) return { recorded: false, confirmed: false, reason: "not_found" };
      const plan = incomingPaymentPlan(o, amountUah);
      if (!plan.ok) return { recorded: false, confirmed: false, reason: plan.reason };
      const event: Prisma.OrderEventCreateWithoutOrderInput = {
        type: "payment_recorded",
        actor,
        payload: { amount: Math.round(amountUah), paidTotal: plan.paidTotal, overpaid: plan.overpaid, ...source } as Prisma.InputJsonValue,
      };
      const r = await this.update(id, plan.patch, actor, { expect: { prepaidAmount: o.prepaidAmount, isPaid: o.isPaid }, events: [event] });
      if (!r.ok) {
        if (r.error.code === "db.conflict" && attempt === 0) continue; // хтось змінив оплату саме зараз — читаємо знову
        log.warn({ orderId: String(id), err: r.error.code }, "order.bank_payment_not_recorded");
        return { recorded: false, confirmed: false, reason: r.error.code };
      }
      return {
        recorded: true,
        confirmed: o.status === "NEW" && r.value.status === "CONFIRMED",
        isPaid: r.value.isPaid,
        prepaidAmount: r.value.prepaidAmount,
        overpaid: plan.overpaid,
      };
    }
  }

  /**
   * opts.expect — оптимістичне оновлення: записати, лише якщо prepaidAmount / isPaid досі такі (інакше db.conflict);
   * opts.events — додаткові події в тій самій транзакції (payment_recorded).
   */
  async update(
    id: bigint,
    patch: OrderUpdate,
    actor: string,
    opts: { expect?: { prepaidAmount: number; isPaid: boolean }; events?: Prisma.OrderEventCreateWithoutOrderInput[] } = {},
  ): Promise<Result<Order>> {
    const before = await this.prisma.order.findUnique({ where: { id } });
    if (!before) return err(new AppError("db.not_found", "Замовлення не знайдено", { id: String(id) }));
    // Оплату змінили, поки ми рахували (банк / менеджер водночас) — конфлікт, а не помилка введення: викликач перечитає.
    if (opts.expect && (before.prepaidAmount !== opts.expect.prepaidAmount || before.isPaid !== opts.expect.isPaid)) {
      return err(new AppError("db.conflict", "Замовлення щойно змінили — спробуйте ще раз", { id: String(id) }));
    }

    // 18.12.2026: замовлення з сайту — спершу оплата. Без неї не підтверджуємо й не відправляємо;
    // щойно оплату (передоплату) записано — нове замовлення підтверджується саме.
    if (sitePaymentApplies(before)) {
      const after = {
        ...before,
        isPaid: patch.isPaid ?? before.isPaid,
        prepaidAmount: patch.prepaidAmount ?? before.prepaidAmount,
        paymentType: patch.paymentType ?? before.paymentType,
        prepayRequired: patch.prepayRequired ?? before.prepayRequired,
      };
      const target = patch.status && patch.status !== before.status ? patch.status : null;
      if ((target === "CONFIRMED" || target === "SHIPPED") && !sitePaymentOk(after)) {
        const what = target === "CONFIRMED" ? "підтвердити" : "позначити відправленим";
        return err(new AppError("validation.site_unpaid", sitePaymentMessage(after, what), { due: sitePaymentDue(after) }));
      }
      if (!target && before.status === "NEW" && !sitePaymentOk(before) && sitePaymentOk(after)) patch = { ...patch, status: "CONFIRMED" };
    }

    const data: Prisma.OrderUpdateInput = {};
    const events: Prisma.OrderEventCreateWithoutOrderInput[] = [];

    if (patch.status && patch.status !== before.status) {
      if (!MANUAL_STATUSES.includes(patch.status)) {
        return err(new AppError("validation.invalid_input", "Недопустимий статус", { status: patch.status }));
      }
      data.status = patch.status;
      if (patch.status === "CONFIRMED") data.confirmedAt = new Date();
      if (["DELIVERED", "REFUSED", "RETURNED", "CANCELLED"].includes(patch.status)) data.closedAt = new Date();
      const reason = patch.status === "CANCELLED" ? patch.cancelReason?.trim().slice(0, 200) : undefined;
      events.push({ type: "status_changed", actor, payload: { from: before.status, to: patch.status, ...(reason ? { reason } : {}) } });
    }
    if (patch.phone !== undefined) {
      const p = Phone.tryParse(patch.phone);
      if (!p) return err(new AppError("validation.invalid_input", "Невірний номер телефону", { phone: patch.phone }));
      data.phone = p.value;
    }
    const plain = [
      "managerNote", "isPaid", "prepaidAmount", "firstName", "lastName", "email", "deliveryType",
      "cityName", "cityRef", "warehouseNumber", "warehouseRef", "warehouseText", "courierAddress", "paymentType",
      "prepayRequired",
    ] as const;
    const changed: Record<string, unknown> = {};
    for (const k of plain) {
      if (patch[k] !== undefined && patch[k] !== (before as Record<string, unknown>)[k]) {
        (data as Record<string, unknown>)[k] = patch[k];
        changed[k] = patch[k];
      }
    }
    // 18.12.2026 (SB-1028): наложку не можна позначити «оплачено», поки сплачено лише частину (передоплату) —
    // інакше ТТН вийде без наложки. Перевіряємо лише коли змінюють оплату, щоб старі записи можна було редагувати.
    if ("isPaid" in changed || "prepaidAmount" in changed || "paymentType" in changed) {
      const after = {
        paymentType: (changed.paymentType ?? before.paymentType) as PaymentType,
        isPaid: Boolean(changed.isPaid ?? before.isPaid),
        total: before.total,
        shippingCost: before.shippingCost,
        prepaidAmount: Number(changed.prepaidAmount ?? before.prepaidAmount),
      };
      const short = codPaidShortfall(after);
      if (short > 0) return err(new AppError("validation.cod_paid_partial", codPaidShortfallMessage(after, short), { short }));
      // 26.12.2026: внесли всю суму товарів — це «оплачено» (інакше ТТН просила б оплату ще раз); більше за суму — помилка вводу.
      // Банківські записи (opts.expect) сюди не потрапляють: їх рахує incoming-payment.ts.
      if ("prepaidAmount" in changed && !opts.expect) {
        if (prepaidExcess(after) > 0) return err(new AppError("validation.invalid_input", prepaidExcessMessage(after), { prepaid: after.prepaidAmount }));
        if (after.prepaidAmount > 0 && prepaidExcess({ ...after, prepaidAmount: after.prepaidAmount + 1 }) > 0 && !before.isPaid && patch.isPaid === undefined) {
          data.isPaid = true;
          changed.isPaid = true;
        }
      }
      // Змінили спосіб оплати — потрібна передоплата рахується заново (наложка — 200 ₴, повна оплата — 0).
      if ("paymentType" in changed && patch.prepayRequired === undefined) {
        const need = prepayRequired(after.paymentType, after.total);
        if (need !== before.prepayRequired) data.prepayRequired = changed.prepayRequired = need;
      }
    }
    // Етап 7: відповідальний менеджер — окремою подією «assigned».
    if (patch.assigneeId !== undefined && patch.assigneeId !== before.assigneeId) {
      data.assignee = patch.assigneeId == null ? { disconnect: true } : { connect: { id: patch.assigneeId } };
      events.push({ type: "assigned", actor, payload: { from: before.assigneeId == null ? null : String(before.assigneeId), to: patch.assigneeId == null ? null : String(patch.assigneeId) } });
    }
    // Нотатка менеджера пишеться окремою подією, щоб історія читалась.
    if ("managerNote" in changed) {
      events.push({ type: "note", actor, payload: { text: String(changed.managerNote ?? "") } });
      delete changed.managerNote;
    }
    if ("isPaid" in changed) events.push({ type: "paid", actor, payload: { isPaid: Boolean(changed.isPaid) } });
    // Етап 10: менеджер перевірив чек (або підтвердив оплату / передоплату) — знімаємо «чек отримано».
    if (before.receiptAt && (patch.receiptAt === null || changed.isPaid === true || ("prepaidAmount" in changed && Number(changed.prepaidAmount) > 0))) {
      data.receiptAt = null;
      events.push({ type: "receipt_checked", actor, payload: {} });
    }
    if (Object.keys(changed).length) events.push({ type: "edited", actor, payload: changed as Prisma.InputJsonValue });

    if (opts.events?.length) events.push(...opts.events);
    if (!events.length) return ok(before);
    data.events = { create: events };

    let order: Order;
    if (opts.expect) {
      try {
        order = await this.prisma.order.update({ where: { id, prepaidAmount: opts.expect.prepaidAmount, isPaid: opts.expect.isPaid }, data });
      } catch (e) {
        if ((e as { code?: string })?.code === "P2025") return err(new AppError("db.conflict", "Замовлення щойно змінили — спробуйте ще раз", { id: String(id) }));
        throw e;
      }
    } else {
      order = await this.prisma.order.update({ where: { id }, data });
    }
    // «Чеки» / подяка: наложка — щойно внесено передоплату (старі замовлення без prepayRequired — 200 ₴ або вся сума
    // товарів, codPrepayNeed), повна оплата — prepayRequired або вся сума.
    const need = before.paymentType === "COD" ? codPrepayNeed(before) : before.prepayRequired > 0 ? before.prepayRequired : before.total;
    const paidNow = (changed.isPaid === true && !before.isPaid) || ("prepaidAmount" in changed && order.prepaidAmount >= need && before.prepaidAmount < need && !before.isPaid);
    if (paidNow && this.onPaymentConfirmed) void this.onPaymentConfirmed(order, actor).catch((e) => log.warn({ orderId: String(id), err: String(e) }, "order.payment_hook_failed"));
    if (this.stock && patch.status && patch.status !== before.status) await this.stock.orderStatus(id, patch.status, actor);
    if (patch.status && patch.status !== before.status && ["CONFIRMED", "CANCELLED"].includes(patch.status)) {
      const icon = patch.status === "CONFIRMED" ? "✅" : "🚫";
      const why = patch.status === "CANCELLED" && patch.cancelReason?.trim() ? ` · причина: ${esc(patch.cancelReason.trim().slice(0, 200))}` : ""; // текст іде в Telegram як HTML
      void this.notifier.orderUpdate(order, `${icon} ${ORDER_STATUS_LABEL[patch.status]}${why}`).catch((e) => log.warn({ orderId: String(id), err: String(e) }, "order.notify_failed"));
    }
    return ok(order);
  }

  async stats() {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, last30, revenue30] = await Promise.all([
      this.prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.order.count({ where: { createdAt: { gte: since } } }),
      this.prisma.order.aggregate({ where: { status: "DELIVERED", closedAt: { gte: since } }, _sum: { total: true } }),
    ]);
    const counts = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]));
    const callbacks = await this.prisma.order.count({ where: { callback: true, status: "NEW" } });
    return { callbacksOpen: callbacks, byStatus: counts, ordersLast30d: last30, deliveredRevenueLast30d: revenue30._sum.total ?? 0 };
  }

  customers(opts: { q?: string; take?: number }) {
    const q = opts.q?.trim();
    return this.prisma.customer.findMany({
      where: q
        ? {
            OR: [
              { phone: { contains: q.replace(/[^\d+]/g, "") || q } },
              { fullName: { contains: q, mode: "insensitive" } },
              { cityName: { contains: q, mode: "insensitive" } },
            ],
          }
        : {},
      orderBy: { lastOrderAt: { sort: "desc", nulls: "last" } },
      take: Math.min(opts.take ?? 100, 500),
      include: { _count: { select: { orders: true } } },
    });
  }

  /** Картка клієнта: дані + усі замовлення + діалоги. */
  customer(id: bigint) {
    return this.prisma.customer.findUnique({
      where: { id },
      include: {
        orders: {
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, number: true, status: true, total: true, source: true, createdAt: true, isPaid: true },
        },
        conversations: {
          orderBy: { lastMessageAt: "desc" },
          take: 20,
          select: { id: true, channel: true, title: true, status: true, lastMessageAt: true },
        },
      },
    });
  }
}
