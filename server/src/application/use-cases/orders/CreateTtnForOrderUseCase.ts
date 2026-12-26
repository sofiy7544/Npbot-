/**
 * Order → Nova Poshta TTN.
 *
 *   - resolves city / warehouse refs (uses the ones the customer picked on the site if present)
 *   - cash on delivery: NP collects (goods total − prepayment) from the recipient
 *   - delivery fee is paid by the recipient per NP tariff (payer from config)
 *   - one TTN at a time per order (in-process lock; the app runs as a single replica)
 */
import { warehouseNumberFromText } from "../../../domain/np-warehouses.js";
import { orderParcel } from "../../../domain/parcel.js";
import type { PrismaClient, ShipmentStatus, WarehouseType } from "@prisma/client";
import type { NovaPoshtaClient, CreateTtnInput } from "../../ports/nova-poshta.js";
import type { OrderNotifier } from "../../ports/notifier.js";
import type { OrderStockHooks } from "./OrderService.js";
import type { AppConfig } from "../../../shared/config.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";
import { codPaidShortfall, codPaidShortfallMessage, prepaidUnpaid, prepaidUnpaidMessage } from "../../../domain/shop-rules.js";
import { sitePaymentMessage, sitePaymentOk } from "../../../domain/site-payment.js";

const log = makeLogger("orders.ttn");

/** Одна операція з ТТН замовлення за раз (створення / видалення) — в межах процесу (сервер один). */
export const TTN_INFLIGHT = new Set<string>();
const INFLIGHT = TTN_INFLIGHT;
const DEAD_SHIPMENT: readonly ShipmentStatus[] = ["CANCELLED"];

export type TtnResult = { ttn: string; costOnSite: number | null; estimatedDelivery: Date | null; shipmentId: bigint };

export class CreateTtnForOrderUseCase {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly np: NovaPoshtaClient,
    private readonly notifier: OrderNotifier,
    private readonly cfg: AppConfig,
    /** Етап 9: ТТН створено → товар списується зі складу. */
    private readonly stock?: OrderStockHooks,
  ) {}

  /**
   * 18.12.2026, правило власника «раз і назавжди»: кожна створена ТТН іде в групу Posta.
   * Викликається після успіху, крім підтвердження в самій Posta (там картку вже редагують на «ТТН створено»).
   */
  onCreated: ((orderId: bigint, ttn: string, actor: string) => Promise<void>) | null = null;

  async execute(orderId: bigint, actor: string, opts?: { fromPosta?: boolean }): Promise<Result<TtnResult>> {
    const key = String(orderId);
    if (INFLIGHT.has(key)) return err(new AppError("np.duplicate_ttn", "ТТН для цього замовлення вже створюється"));
    INFLIGHT.add(key);
    try {
      const r = await this.run(orderId, actor);
      if (r.ok && !opts?.fromPosta && this.onCreated) await this.onCreated(orderId, r.value.ttn, actor).catch((e) => log.warn({ err: String(e) }, "ttn.posta_post_failed"));
      return r;
    } finally {
      INFLIGHT.delete(key);
    }
  }

  private async run(orderId: bigint, actor: string): Promise<Result<TtnResult>> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, shipments: { where: { deletedAt: null } } },
    });
    if (!order) return err(new AppError("db.not_found", "Замовлення не знайдено"));
    if (order.status === "CANCELLED") return err(new AppError("validation.invalid_input", "Замовлення скасоване"));
    const live = order.shipments.find((s) => !DEAD_SHIPMENT.includes(s.status));
    if (live) return err(new AppError("np.duplicate_ttn", `У замовлення вже є ТТН ${live.ttn}`, { ttn: live.ttn }));

    const fail = async (e: AppError): Promise<Result<never>> => {
      await this.prisma.orderEvent.create({ data: { orderId, type: "ttn_failed", actor, payload: { message: e.message, code: e.code } } });
      return err(e);
    };

    // 18.12.2026 (SB-1028): наложка + «оплачено», а сплачено лише передоплату → ТТН вийшла б без наложки. Не створюємо.
    const short = codPaidShortfall(order);
    if (short > 0) return fail(new AppError("validation.cod_paid_partial", codPaidShortfallMessage(order, short), { short }));
    // 18.12.2026: замовлення з сайту — спершу оплата (передоплата), потім ТТН. Інші канали — як і раніше.
    if (!sitePaymentOk(order)) return fail(new AppError("validation.site_unpaid", sitePaymentMessage(order, "створити ТТН")));
    // 19.12.2026 (аудит): повна оплата (PREPAID / ONLINE), а грошей ще немає — ТТН вийшла б без наложки й без оплати.
    // Будь-який канал (сайт — уже вище, своїм текстом); це остання лінія захисту (і прямий режим, коли Posta не активна).
    const unpaid = prepaidUnpaid(order);
    if (unpaid > 0) return fail(new AppError("validation.invalid_input", prepaidUnpaidMessage(unpaid), { unpaid, reason: "prepaid_unpaid" }));

    // ── Місто ───────────────────────────────────────────────
    let cityRef = order.cityRef;
    if (!cityRef && !order.cityName.trim()) {
      return fail(new AppError("np.city_not_found", "Місто доставки ще не вказано (замовлення «Передзвонити») — уточніть у клієнта й впишіть у замовлення."));
    }
    if (!cityRef) {
      const c = await this.np.findCity(order.cityName);
      if (!c.ok) return fail(c.error);
      if (!c.value) return fail(new AppError("np.city_not_found", `Місто «${order.cityName}» не знайдено в НП. Виправте місто в замовленні.`));
      cityRef = c.value.ref;
    }

    // ── Відділення / поштомат / кур'єр ──────────────────────
    const isCourier = order.deliveryType === "NP_COURIER";
    const isPostomat = order.deliveryType === "NP_POSTOMAT";
    let warehouseRef = order.warehouseRef;
    let warehouseNumber = order.warehouseNumber;
    if (!isCourier && !warehouseRef) {
      warehouseNumber = warehouseNumber ?? warehouseNumberFromText(order.warehouseText);
      if (!warehouseNumber) {
        return fail(new AppError("np.warehouse_not_found", order.warehouseText?.trim()
          ? `Клієнт вказав «${order.warehouseText.trim().slice(0, 80)}» — номера відділення тут не видно. Уточніть його в клієнта й впишіть у доставку.`
          : "Не вказано номер відділення/поштомату. Виправте доставку в замовленні."));
      }
      const w = await this.np.findWarehouse({ cityRef, number: warehouseNumber, isPostomat });
      if (!w.ok) return fail(w.error);
      if (!w.value) {
        return fail(new AppError("np.warehouse_not_found", `${isPostomat ? "Поштомат" : "Відділення"} №${warehouseNumber} у місті ${order.cityName} не знайдено.`));
      }
      warehouseRef = w.value.ref;
    }
    const courierAddress = isCourier ? (order.courierAddress ?? order.warehouseText ?? "") : undefined;
    if (isCourier && !courierAddress) return fail(new AppError("validation.missing_field", "Не вказано адресу для кур'єра."));

    // ── Вантаж і гроші ──────────────────────────────────────
    // 18.12.2026: вага й коробка за моделлю (domain/parcel.ts), а не 0,6 кг / 0,0004 м³ на все.
    const parcel = orderParcel(
      order.items.map((it) => ({ sku: it.sku, qty: it.qty, weightKg: it.weightKg != null ? Number(it.weightKg) : null })),
      { kg: this.cfg.NP_DEFAULT_WEIGHT_KG, m3: this.cfg.NP_DEFAULT_VOLUME_M3 },
    );
    const weightKg = parcel.kg;
    const goodsValue = Math.max(1, order.subtotal - order.discount);
    const codAmount =
      order.paymentType === "COD" && !order.isPaid
        ? Math.max(0, order.total - order.shippingCost - order.prepaidAmount)
        : 0;
    const description = (order.items.map((it) => it.name).join(", ") || this.cfg.NP_DEFAULT_DESCRIPTION).slice(0, 100);

    const input: CreateTtnInput = {
      recipientName: `${order.lastName} ${order.firstName}`.trim(),
      recipientPhone: order.phone,
      cityRecipientRef: cityRef,
      warehouseRecipientRef: warehouseRef ?? undefined,
      courierAddress,
      weightKg: Math.round(weightKg * 1000) / 1000,
      volumeM3: parcel.m3,
      cost: goodsValue,
      codAmount: codAmount || undefined,
      description,
      serviceType: isCourier ? "WarehouseDoors" : "WarehouseWarehouse",
      paymentMethod: this.cfg.NP_DEFAULT_PAYMENT_METHOD,
      payerType: this.cfg.NP_DEFAULT_PAYER,
    };

    const r = await this.np.createTtn(input);
    if (!r.ok) return fail(r.error);
    const t = r.value;

    const warehouseType: WarehouseType = isCourier ? "COURIER" : isPostomat ? "POSTOMAT" : "BRANCH";
    const shipment = await this.prisma.$transaction(async (tx) => {
      const s = await tx.shipment.create({
        data: {
          orderId,
          customerId: order.customerId,
          userId: null,
          idempotencyKey: `order:${orderId}:${order.shipments.length + 1}`,
          ttn: t.ttn,
          ttnRef: t.ref,
          estimatedDelivery: t.estimatedDelivery,
          costOnSite: t.costOnSite != null ? Math.round(t.costOnSite) : null,
          recipientName: input.recipientName,
          recipientPhone: order.phone,
          cityName: order.cityName,
          cityRef,
          warehouseType,
          warehouseNumber,
          warehouseRef,
          courierAddress: courierAddress ?? null,
          cost: goodsValue,
          codAmount: codAmount || null,
          weightKg: input.weightKg,
          description,
          paymentMethod: input.paymentMethod === "NonCash" ? "NON_CASH" : "CASH",
          payerType: input.payerType === "Sender" ? "SENDER" : "RECIPIENT",
          rawNpResponse: (t.rawResponse ?? {}) as object,
          events: { create: { type: "created", payload: { actor, orderId: String(orderId) } } },
        },
      });
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: "SHIPPED",
          shippedAt: new Date(),
          cityRef,
          warehouseRef,
          warehouseNumber,
          events: { create: { type: "ttn_created", actor, payload: { ttn: t.ttn, codAmount, costOnSite: t.costOnSite } } },
        },
      });
      return s;
    });

    log.info({ orderId, ttn: t.ttn, codAmount }, "order.ttn_created");
    if (this.stock) await this.stock.orderStatus(orderId, "SHIPPED", actor);
    const cod = codAmount ? `, наложка ${codAmount} ₴` : "";
    void this.notifier
      .orderUpdate(order, `📦 ТТН <code>${t.ttn}</code> створено${cod}`)
      .catch((e) => log.warn({ orderId: String(orderId), err: String(e) }, "ttn.notify_failed"));
    return ok({ ttn: t.ttn, costOnSite: t.costOnSite ?? null, estimatedDelivery: t.estimatedDelivery, shipmentId: shipment.id });
  }
}
