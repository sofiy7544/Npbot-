/**
 * Видалити ТТН замовлення (18.12.2026, власник: «в CRM добав функцію видаляти, якщо раптом щось не так»).
 *
 * Лише поки посилку НЕ передано Новій Пошті (статус НП 1 «створено відправником»; 2 «видалено» — уже видалена
 * в кабінеті, тоді лише прибираємо її з CRM). Після видалення: відправка → CANCELLED (запис лишається в історії),
 * замовлення SHIPPED → CONFIRMED (сайт без оплати → NEW), товар повертається в резерв, помилкова позначка
 * «оплачено» в наложки (оплачено менше за товар) знімається — щоб нову ТТН створили вже з наложкою.
 */
import type { PrismaClient } from "@prisma/client";
import { AppError, err, ok, type Result } from "../../../shared/result.js";
import type { NovaPoshtaClient } from "../../ports/nova-poshta.js";
import type { OrderNotifier } from "../../ports/notifier.js";
import type { OrderStockHooks } from "./OrderService.js";
import { sitePaymentApplies, sitePaymentOk } from "../../../domain/site-payment.js";
import { makeLogger } from "../../../shared/logger.js";
import { TTN_INFLIGHT } from "./CreateTtnForOrderUseCase.js";

const log = makeLogger("orders.ttn_delete");

/** NP StatusCode: 1 — створено відправником, ще не передано; 2 — видалено. */
const DELETABLE = new Set(["1", "2"]);

export type DeleteTtnResult = { ttn: string; alreadyDeletedInNp: boolean; unpaidFixed: boolean };

export class DeleteTtnForOrderUseCase {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly np: NovaPoshtaClient,
    private readonly notifier: OrderNotifier | null,
    private readonly stock?: OrderStockHooks,
  ) {}

  async execute(orderId: bigint, actor: string): Promise<Result<DeleteTtnResult>> {
    // Рев'ю 18.12.2026: спільний із створенням ТТН замок — два видалення / видалення під час створення не перетнуться.
    const key = String(orderId);
    if (TTN_INFLIGHT.has(key)) return err(new AppError("np.duplicate_ttn", "З ТТН цього замовлення вже щось відбувається — спробуйте за хвилину"));
    TTN_INFLIGHT.add(key);
    try {
      return await this.run(orderId, actor);
    } finally {
      TTN_INFLIGHT.delete(key);
    }
  }

  private async run(orderId: bigint, actor: string): Promise<Result<DeleteTtnResult>> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { shipments: { where: { deletedAt: null, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" } } },
    });
    if (!order) return err(new AppError("db.not_found", "Замовлення не знайдено"));
    const s = order.shipments[0];
    if (!s) return err(new AppError("validation.invalid_input", "У замовлення немає ТТН"));
    if (["DELIVERED", "REFUSED", "RETURNED"].includes(order.status))
      return err(new AppError("validation.invalid_input", "Замовлення вже закрите — ТТН не видаляємо"));
    if (!this.np.deleteTtn) return err(new AppError("np.api_error", "Видалення ТТН недоступне"));

    const fail = async (e: AppError): Promise<Result<never>> => {
      await this.prisma.orderEvent.create({ data: { orderId, type: "ttn_delete_failed", actor, payload: { ttn: s.ttn, message: e.message, code: e.code } } });
      return err(e);
    };

    // Спершу статус у НП: передану посилку видаляти не можна (і НП не дасть).
    const tr = await this.np.trackTtn(s.ttn, order.phone);
    // «3» = «номер не знайдено» (НП ще не бачить щойно створену) — як невідомий статус: вирішує сама НП при видаленні.
    const code = tr.ok && String(tr.value.statusCode) !== "3" ? String(tr.value.statusCode) : null;
    if (code && !DELETABLE.has(code))
      return fail(new AppError("validation.invalid_input", `Посилку вже передано Новій Пошті («${tr.ok ? tr.value.status : ""}») — видалити ТТН можна лише до відправки`));
    const alreadyDeletedInNp = code === "2";
    if (!alreadyDeletedInNp) {
      if (!s.ttnRef) return fail(new AppError("np.api_error", "У CRM немає внутрішнього номера ТТН (Ref) — видаліть її в кабінеті Нової Пошти, потім ще раз натисніть «Видалити ТТН»"));
      const r = await this.np.deleteTtn(s.ttnRef);
      if (!r.ok) return fail(r.error);
    }

    const goods = Math.max(0, order.total - order.shippingCost);
    const unpaidFixed = order.paymentType === "COD" && order.isPaid && order.prepaidAmount < goods;
    const after = { ...order, isPaid: unpaidFixed ? false : order.isPaid };
    const backTo = order.status !== "SHIPPED" ? order.status : sitePaymentApplies(after) && !sitePaymentOk(after) ? "NEW" : "CONFIRMED";

    await this.prisma.$transaction(async (tx) => {
      await tx.shipment.update({
        where: { id: s.id },
        data: { status: "CANCELLED", events: { create: { type: "status_changed", payload: { to: "CANCELLED", reason: "ttn_deleted", actor } } } },
      });
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: backTo,
          shippedAt: order.status === "SHIPPED" ? null : order.shippedAt,
          ...(unpaidFixed ? { isPaid: false } : {}),
          events: { create: { type: "ttn_deleted", actor, payload: { ttn: s.ttn, alreadyDeletedInNp, unpaidFixed, status: { from: order.status, to: backTo } } } },
        },
      });
    });
    log.info({ orderId: String(orderId), ttn: s.ttn, alreadyDeletedInNp }, "order.ttn_deleted");
    if (this.stock && backTo !== order.status) await this.stock.orderStatus(orderId, backTo, actor);
    if (this.notifier) void this.notifier.orderUpdate({ ...after, status: backTo }, `🗑 ТТН <code>${s.ttn}</code> видалено`).catch((e) => log.warn({ err: String(e) }, "ttn_delete.notify_failed"));
    return ok({ ttn: s.ttn, alreadyDeletedInNp, unpaidFixed });
  }
}
