/**
 * ТТН через підтвердження в групі Posta (власник: «перед створенням пиши, що створюєш, кидай у групу
 * й питай підтвердити — перший час так»).
 *
 *   CRM «Створити ТТН» / кнопка в групі замовлень → request(): бот пише в Posta картку замовлення
 *   з кнопками «✅ Створити ТТН» / «❌ Скасувати». Нічого в НП ще не створено.
 *   Адмін (ADMIN_TG_IDS) натискає ✅ → decide(): ТТН створюється (CreateTtnForOrderUseCase — той самий,
 *   з усіма перевірками й захистом від дубля), картка в Posta стає «✅ ТТН створено: …».
 *
 * Працює, лише коли ввімкнено налаштування «ttn.confirmInPosta» І група Posta в режимі ACTIVE;
 * інакше mode() === "direct" і ТТН створюється одразу, як раніше.
 *
 * Рішення по запиту приймається рівно один раз: ключ `ttn.decision:<eventId>` у Setting (PK) —
 * подвійне натискання / два адміни одночасно не створять дві ТТН. Невдача НП знімає ключ —
 * можна «Спробувати ще раз».
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { AppError, err, ok, type Result } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";
import { codPaidShortfall, codPaidShortfallMessage, prepaidUnpaid, prepaidUnpaidMessage } from "../../../domain/shop-rules.js";
import { sitePaymentMessage, sitePaymentOk, type SitePayView } from "../../../domain/site-payment.js";
import { REQUEST_TTL_MS } from "../../../domain/ttn-request.js";
import { TTN_BUTTONS, ttnDoneText, ttnFailedText, ttnRejectedText, ttnStaleText, ttnRequestText, type TtnOrderView } from "../../../domain/group-posts.js";

const log = makeLogger("ttn.approval");

/** Запит, на який ніхто не відповів за цей час, можна надіслати знову (стара картка лишиться без дії). */
export { REQUEST_TTL_MS };

export type Button = { text: string; data: string };

export type TtnApprovalDeps = {
  prisma: PrismaClient;
  createTtn: { execute(orderId: bigint, actor: string, opts?: { fromPosta?: boolean }): Promise<Result<{ ttn: string }>> };
  /** Chat id групи Posta, якщо вона ACTIVE; інакше null. */
  postaChat: () => Promise<number | null>;
  enabled: () => Promise<boolean>;
  /** Надіслати картку з кнопками; повертає message_id. */
  post: (chatId: number, html: string, buttons: Button[]) => Promise<number>;
  /** Замінити текст картки (buttons порожні — кнопки прибрати). */
  edit: (chatId: number, messageId: number, html: string, buttons: Button[]) => Promise<void>;
  describe?: (actor: string) => Promise<string | null>;
  now?: () => Date;
};

type Pending = { eventId: bigint; chatId: number; messageId: number };

export class TtnApprovalService {
  constructor(private readonly d: TtnApprovalDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  /** "approval" — ТТН лише через Posta; "direct" — одразу (вимкнено або Posta не активна). */
  async mode(): Promise<"approval" | "direct"> {
    const on = await this.d.enabled().catch(() => false);
    if (!on) return "direct";
    const chat = await this.d.postaChat().catch(() => null);
    return chat != null ? "approval" : "direct";
  }

  private async view(orderId: bigint): Promise<(TtnOrderView & { status: string; hasTtn: string | null; pay: SitePayView }) | null> {
    const o = await this.d.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, shipments: { where: { deletedAt: null, status: { not: "CANCELLED" } }, select: { ttn: true } } },
    });
    if (!o) return null;
    return {
      number: o.number,
      firstName: o.firstName,
      lastName: o.lastName,
      phone: o.phone,
      cityName: o.cityName,
      deliveryType: o.deliveryType,
      warehouseNumber: o.warehouseNumber,
      warehouseText: o.warehouseText,
      courierAddress: o.courierAddress,
      paymentType: o.paymentType,
      isPaid: o.isPaid,
      total: o.total,
      shippingCost: o.shippingCost,
      prepaidAmount: o.prepaidAmount,
      items: o.items.map((it) => ({ name: it.name, color: it.color, qty: it.qty })),
      status: o.status,
      hasTtn: o.shipments[0]?.ttn ?? null,
      pay: o,
    };
  }

  /** Останній запит без рішення (і не старіший за добу). */
  private async pending(orderId: bigint): Promise<Pending | null> {
    const last = await this.d.prisma.orderEvent.findFirst({
      where: { orderId, type: { in: ["ttn_requested", "ttn_approved", "ttn_rejected"] } },
      orderBy: { id: "desc" },
    });
    if (!last || last.type !== "ttn_requested") return null;
    if (this.now().getTime() - last.createdAt.getTime() > REQUEST_TTL_MS) return null;
    const p = (last.payload ?? {}) as { chatId?: number; messageId?: number };
    if (typeof p.chatId !== "number" || typeof p.messageId !== "number") return null;
    return { eventId: last.id, chatId: p.chatId, messageId: p.messageId };
  }

  /** Надіслати запит у Posta. Повторний запит, поки попередній чекає, нової картки не створює. */
  async request(orderId: bigint, actor: string): Promise<Result<{ chatId: number; already: boolean }>> {
    const chatId = await this.d.postaChat();
    if (chatId == null) return err(new AppError("validation.invalid_input", "Група Posta не активна — увімкніть її в CRM → Telegram-групи"));
    const o = await this.view(orderId);
    if (!o) return err(new AppError("db.not_found", "Замовлення не знайдено"));
    if (o.status === "CANCELLED") return err(new AppError("validation.invalid_input", "Замовлення скасоване"));
    if (o.hasTtn) return err(new AppError("np.duplicate_ttn", `У замовлення вже є ТТН ${o.hasTtn}`, { ttn: o.hasTtn }));
    // 18.12.2026: не просимо ТТН «без наложки», якщо насправді сплачено лише передоплату.
    const short = codPaidShortfall(o);
    if (short > 0) return err(new AppError("validation.cod_paid_partial", codPaidShortfallMessage(o, short), { short }));
    // 18.12.2026: замовлення з сайту — ТТН лише після оплати (передоплати).
    if (!sitePaymentOk(o.pay)) return err(new AppError("validation.site_unpaid", sitePaymentMessage(o.pay, "створити ТТН")));
    // 19.12.2026 (аудит): повна оплата, а грошей ще немає — не просимо ТТН без наложки (будь-який канал).
    const unpaid = prepaidUnpaid(o);
    if (unpaid > 0) return err(new AppError("validation.invalid_input", prepaidUnpaidMessage(unpaid), { unpaid, reason: "prepaid_unpaid" }));
    const open = await this.pending(orderId);
    if (open) return ok({ chatId: open.chatId, already: true });

    const by = (await this.d.describe?.(actor).catch(() => null)) ?? null;
    const ev = await this.d.prisma.orderEvent.create({ data: { orderId, type: "ttn_requested", actor, payload: { chatId } } });
    let messageId: number;
    try {
      messageId = await this.d.post(chatId, ttnRequestText(o, by), buttons(orderId, "ok"));
    } catch (e) {
      await this.d.prisma.orderEvent.update({ where: { id: ev.id }, data: { type: "ttn_request_failed", payload: { chatId, error: String(e).slice(0, 300) } } });
      log.warn({ orderId: String(orderId), err: String(e) }, "ttn.request_post_failed");
      return err(new AppError("validation.invalid_input", "Не вдалося написати в групу Posta — перевірте, що бот є адміністратором каналу"));
    }
    await this.d.prisma.orderEvent.update({ where: { id: ev.id }, data: { payload: { chatId, messageId } } });
    log.info({ orderId: String(orderId), chatId }, "ttn.requested");
    return ok({ chatId, already: false });
  }

  /**
   * 27.12.2026 (власник: «побачив оплату — автоматично створює»): оплату підтверджено → запит ТТН сам іде в Posta.
   * Сама накладна, як і раніше, — лише після ✅. Режим «direct» не чіпаємо: без підтвердження ТТН не створюємо.
   */
  async requestAfterPayment(orderId: bigint): Promise<"sent" | "skipped"> {
    if ((await this.mode()) !== "approval") return "skipped";
    const o = await this.d.prisma.order.findUnique({ where: { id: orderId }, select: { status: true, callback: true } });
    if (!o || o.callback || (o.status !== "NEW" && o.status !== "CONFIRMED")) return "skipped";
    const r = await this.request(orderId, "system:payment");
    if (!r.ok) log.info({ orderId: String(orderId), code: r.error.code }, "ttn.auto_request_skipped");
    return r.ok && !r.value.already ? "sent" : "skipped";
  }

  /** Замовлення змінили, поки запит чекає ✅ — картка в Posta показує нові дані (ТТН і так створюється за новими). */
  async refresh(orderId: bigint): Promise<void> {
    const open = await this.pending(orderId);
    const o = open ? await this.view(orderId) : null;
    if (open && o && !o.hasTtn) await this.d.edit(open.chatId, open.messageId, ttnRequestText(o, null), buttons(orderId, "ok"));
  }

  /**
   * Рішення з кнопки в Posta. Повертає короткий текст для спливаючої підказки.
   * by — «telegram:<id>:<ім'я>»; права (лише адміни) перевіряє обробник бота.
   */
  async decide(orderId: bigint, approve: boolean, by: string, byName: string, at: { chatId: number; messageId: number }): Promise<string> {
    const open = await this.pending(orderId);
    const o = await this.view(orderId);
    if (!o) return "Замовлення не знайдено";
    if (!open || open.chatId !== at.chatId || open.messageId !== at.messageId) {
      // Стара картка (вже вирішено, прострочено або є новіша) — прибираємо кнопки, нічого не робимо.
      await this.d.edit(at.chatId, at.messageId, o.hasTtn ? ttnDoneText(o, o.hasTtn, "—") : ttnStaleText(o), []).catch(() => {});
      return o.hasTtn ? `ТТН уже є: ${o.hasTtn}` : "Цей запит уже не діє — ТТН НЕ створено. Натисніть «Створити ТТН» у CRM ще раз.";
    }
    const key = `ttn.decision:${open.eventId}`;
    try {
      await this.d.prisma.setting.create({ data: { key, value: { approve, by } as Prisma.InputJsonValue, updatedBy: by } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "Уже обробляється";
      throw e;
    }

    if (!approve) {
      await this.d.prisma.orderEvent.create({ data: { orderId, type: "ttn_rejected", actor: by, payload: { requestId: String(open.eventId) } } });
      await this.d.edit(at.chatId, at.messageId, ttnRejectedText(o, byName), []).catch((e) => log.warn({ err: String(e) }, "ttn.edit_failed"));
      return "Скасовано — ТТН не створено";
    }

    const r = await this.d.createTtn.execute(orderId, by, { fromPosta: true });
    if (!r.ok) {
      // Можна спробувати ще раз після виправлення замовлення.
      await this.d.prisma.setting.delete({ where: { key } }).catch(() => {});
      // НП не відповіла (тайм-аут / мережа / 5xx) — ТТН могла створитися: картка попереджає перевірити кабінет НП.
      const maybeCreated = r.error.context?.maybeCreated === true;
      await this.d.edit(at.chatId, at.messageId, ttnFailedText(o, r.error.message, { maybeCreated }), buttons(orderId, "retry")).catch((e) => log.warn({ err: String(e) }, "ttn.edit_failed"));
      return `Помилка: ${r.error.message}`.slice(0, 190);
    }
    await this.d.prisma.orderEvent.create({ data: { orderId, type: "ttn_approved", actor: by, payload: { requestId: String(open.eventId), ttn: r.value.ttn } } });
    await this.d.edit(at.chatId, at.messageId, ttnDoneText(o, r.value.ttn, byName), []).catch((e) => log.warn({ err: String(e) }, "ttn.edit_failed"));
    log.info({ orderId: String(orderId), ttn: r.value.ttn }, "ttn.approved");
    return `ТТН ${r.value.ttn} створено`;
  }
}

function buttons(orderId: bigint, first: "ok" | "retry"): Button[] {
  return [
    { text: first === "ok" ? TTN_BUTTONS.ok : TTN_BUTTONS.retry, data: `ttnc_ok:${orderId}` },
    { text: TTN_BUTTONS.no, data: `ttnc_no:${orderId}` },
  ];
}
