/**
 * 18.12.2026 (рішення власника): «Мої замовлення» й самостійне скасування НЕОПЛАЧЕНОГО замовлення в Telegram-боті.
 *
 *   - список: замовлення клієнта у роботі (нове / підтверджене / відправлене);
 *   - скасувати можна лише своє (Telegram-id → клієнт із підтвердженим номером або його діалог з ботом)
 *     і лише без грошей і посилки (domain/customer-cancel.ts) — і лише після кнопки «Так, скасувати»;
 *   - скасування йде звичайним OrderService.update (резерв повертається на склад, подія в історії замовлення),
 *     клієнту — підтвердження в діалог (його бачить і ШІ, і CRM), адмінам — в особисті.
 *
 * Інші канали (Instagram / Facebook) кнопок не мають — там список лише для ШІ, скасування робить менеджер.
 */
import type { Conversation, Prisma, PrismaClient } from "@prisma/client";
import {
  OPEN_FOR_CUSTOMER,
  adminCancelText,
  cancelButton,
  cancelledText,
  customerCancelCheck,
  customerOrdersText,
  type CustomerOrderLine,
} from "../../../domain/customer-cancel.js";
import type { OrderService } from "../orders/OrderService.js";
import type { ConversationService } from "../conversations/ConversationService.js";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("bot.customer_orders");

export const CUSTOMER_CANCEL_REASON = "клієнт скасував у Telegram-боті";

export type CustomerOrdersDeps = {
  prisma: PrismaClient;
  orders: Pick<OrderService, "update">;
  conversations: Pick<ConversationService, "sendToCustomer">;
  /** Адміни в особистих Telegram. null — не налаштовано. */
  admins?: () => { send(text: string): Promise<number> } | null;
};

export type CancelOutcome =
  | { ok: true; number: string; toldInDialog: boolean }
  | { ok: false; reason: string };

/** Пошук замовлення з сайту за номером і телефоном. manager — показати сам бот не може (інший діалог / забагато спроб). */
export type AttachOutcome =
  | { kind: "linked"; line: CustomerOrderLine }
  | { kind: "need_number" }
  | { kind: "not_found" }
  | { kind: "bad_phone" }
  | { kind: "manager" };

const ATTACH_MAX_AGE_MS = 60 * 86_400_000;
/** Невдалих спроб на діалог за добу: щоб чужі номери не підбирали. */
const ATTACH_MAX_MISSES = 5;

export class CustomerOrders {
  private readonly misses = new Map<string, { n: number; from: number }>();

  constructor(private readonly d: CustomerOrdersDeps) {}

  /** Чиї замовлення: клієнт із цим Telegram-id (номер підтверджено Telegram) або діалог з ботом. */
  private async ownerWhere(tgUserId: number): Promise<Prisma.OrderWhereInput | null> {
    const [customer, conv] = await Promise.all([
      this.d.prisma.customer.findUnique({ where: { tgUserId: BigInt(tgUserId) }, select: { id: true } }),
      this.d.prisma.conversation.findUnique({
        where: { channel_externalThreadId: { channel: "TELEGRAM", externalThreadId: String(tgUserId) } },
        select: { id: true },
      }),
    ]);
    const or: Prisma.OrderWhereInput[] = [...(customer ? [{ customerId: customer.id }] : []), ...(conv ? [{ conversationId: conv.id }] : [])];
    return or.length ? { OR: or } : null;
  }

  private static readonly INCLUDE = {
    items: true,
    shipments: { where: { deletedAt: null, status: { not: "CANCELLED" as const } }, select: { ttn: true } },
  } satisfies Prisma.OrderInclude;

  private async query(where: Prisma.OrderWhereInput, openOnly: boolean): Promise<CustomerOrderLine[]> {
    const rows = await this.d.prisma.order.findMany({
      where: openOnly ? { AND: [where, { status: { in: [...OPEN_FOR_CUSTOMER] } }] } : where,
      orderBy: { createdAt: "desc" },
      take: 10,
      include: CustomerOrders.INCLUDE,
    });
    return rows.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      total: Number(o.total),
      items: o.items.map((it) => `${it.name}${it.color ? ` · ${it.color}` : ""} × ${it.qty}`),
      ttn: o.shipments[0]?.ttn ?? null,
      paid: o.isPaid || o.prepaidAmount > 0,
      cancellable: customerCancelCheck({
        status: o.status, isPaid: o.isPaid, prepaidAmount: o.prepaidAmount, receiptAt: o.receiptAt, stockState: o.stockState,
        hasShipment: o.shipments.length > 0,
      }).ok,
    }));
  }

  /** Замовлення в роботі для користувача Telegram (команда /order, ШІ). */
  async openForTg(tgUserId: number): Promise<CustomerOrderLine[]> {
    const where = await this.ownerWhere(tgUserId);
    return where ? this.query(where, true) : [];
  }

  /**
   * Інструмент ШІ «my_orders»: надсилає клієнту список (у Telegram — з кнопками «Скасувати» під неоплаченими)
   * і повертає його для ШІ. sent=false — надіслати не вдалося.
   */
  async showInDialog(conv: Conversation, replyTo: string | null = null): Promise<{ lines: CustomerOrderLine[]; sent: boolean; buttons: boolean; closed: CustomerOrderLine | null }> {
    const tg = conv.channel === "TELEGRAM" && /^\d{1,18}$/.test(conv.externalThreadId);
    const where = tg ? await this.ownerWhere(Number(conv.externalThreadId)) : { conversationId: conv.id };
    const lines = where ? await this.query(where, true) : [];
    // Усі замовлення вже закриті — кажемо про останнє, а не «не бачу замовлень».
    const closed = where && !lines.length ? ((await this.query(where, false))[0] ?? null) : null;
    const buttons = tg ? lines.filter((l) => l.cancellable).map((l) => [cancelButton(l.id, l.number)]) : [];
    const r = await this.d.conversations.sendToCustomer(conv, "ai", customerOrdersText(lines, closed), { kind: "orders_list", ...(replyTo ? { replyTo } : {}) }, buttons.length ? { buttons } : {});
    return { lines, sent: r.ok, buttons: buttons.length > 0, closed };
  }

  /**
   * 26.12.2026: замовлення з сайту не прив'язане до чату. Прив'язуємо лише коли збіглися І номер, І телефон замовлення:
   * сам телефон чи сам номер може знати стороння людина, тому за ними деталей не показуємо.
   */
  async attachByNumber(conv: Conversation, number: string | null, phoneRaw: string): Promise<AttachOutcome> {
    const key = String(conv.id);
    const now = Date.now();
    const seen = this.misses.get(key);
    const m = seen && now - seen.from < 86_400_000 ? seen : { n: 0, from: now };
    if (m.n >= ATTACH_MAX_MISSES) return { kind: "manager" };
    const miss = (): AttachOutcome => {
      this.misses.set(key, { ...m, n: m.n + 1 });
      return { kind: "not_found" };
    };
    const phone = Phone.tryParse(phoneRaw)?.value;
    if (!phone) return { kind: "bad_phone" };
    // Без номера навіть не шукаємо: сам факт «замовлення з таким телефоном є» — теж чужі дані.
    // «1050», «№1050.», «SB-1050», «1050 (сайт)».
    const want = (/(?:№|#|sb-?)\s*(\d+)/i.exec(number ?? "") ?? /(\d+)/.exec(number ?? ""))?.[1];
    if (!want) return { kind: "need_number" };
    const rows = await this.d.prisma.order.findMany({
      where: { phone, externalId: { startsWith: "site:" }, createdAt: { gte: new Date(now - ATTACH_MAX_AGE_MS) } },
      select: { id: true, number: true, conversationId: true, customerId: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    if (!rows.length) return miss();
    const o = rows.find((r) => /(\d+)\s*$/.exec(r.number)?.[1] === want);
    if (!o) return miss();
    if (o.conversationId !== conv.id) {
      // Умовно: замовлення, яке вже веде інший діалог, не забираємо.
      const claimed = await this.d.prisma.order.updateMany({ where: { id: o.id, conversationId: null }, data: { conversationId: conv.id } });
      if (!claimed.count) return { kind: "manager" };
      await this.d.prisma.orderEvent.create({ data: { orderId: o.id, type: "dialog_linked", actor: "ai:orders", payload: { conversationId: key } } }).catch((e) => log.warn({ err: String(e) }, "attach.event_failed"));
      if (o.customerId) await this.d.prisma.conversation.updateMany({ where: { id: conv.id, customerId: null }, data: { customerId: o.customerId } });
      log.info({ orderId: String(o.id), conversationId: key }, "customer_order.linked");
    }
    const line = (await this.query({ id: o.id }, false))[0];
    return line ? { kind: "linked", line } : { kind: "not_found" };
  }

  /** Для кнопки «Скасувати»: замовлення, якщо воно цього клієнта (інакше null). */
  async ownedLine(tgUserId: number, orderId: bigint): Promise<CustomerOrderLine | null> {
    const where = await this.ownerWhere(tgUserId);
    if (!where) return null;
    return (await this.query({ AND: [where, { id: orderId }] }, false))[0] ?? null;
  }

  /** Скасування після «Так, скасувати». Перевіряє власника й правила ще раз — на свіжих даних. */
  async cancel(tgUserId: number, orderId: bigint, who: string | null): Promise<CancelOutcome> {
    const where = await this.ownerWhere(tgUserId);
    const o = where
      ? (await this.d.prisma.order.findMany({
          where: { AND: [where, { id: orderId }] },
          include: { items: true, shipments: { where: { deletedAt: null, status: { not: "CANCELLED" } }, select: { id: true } } },
        }))[0]
      : undefined;
    if (!o) return { ok: false, reason: "Замовлення не знайдено серед Ваших." };
    const check = customerCancelCheck({
      status: o.status, isPaid: o.isPaid, prepaidAmount: o.prepaidAmount, receiptAt: o.receiptAt, stockState: o.stockState,
      hasShipment: o.shipments.length > 0,
    });
    if (!check.ok) return check;

    const r = await this.d.orders.update(o.id, { status: "CANCELLED", cancelReason: CUSTOMER_CANCEL_REASON }, `customer:telegram:${tgUserId}`);
    if (!r.ok) {
      log.warn({ orderId: String(o.id), err: r.error.message }, "customer_cancel.failed");
      return { ok: false, reason: "Не вдалося скасувати — напишіть, будь ласка, менеджер допоможе." };
    }
    log.info({ orderId: String(o.id), number: o.number }, "customer_cancel.done");

    const items = o.items.map((it) => `${it.name}${it.color ? ` · ${it.color}` : ""} × ${it.qty}`);
    const admins = this.d.admins?.() ?? null;
    if (admins) await admins.send(adminCancelText({ number: o.number, total: Number(o.total), items, who })).catch((e) => log.warn({ err: String(e) }, "customer_cancel.admin_dm_failed"));

    // Підтвердження — у діалог з ботом (тоді його бачить ШІ та CRM «Діалоги»). Немає діалогу — скаже обробник кнопки.
    const conv = await this.d.prisma.conversation.findUnique({
      where: { channel_externalThreadId: { channel: "TELEGRAM", externalThreadId: String(tgUserId) } },
    });
    let toldInDialog = false;
    if (conv) {
      const s = await this.d.conversations.sendToCustomer(conv, "system", cancelledText(o.number), { kind: "customer_cancel", orderId: String(o.id) });
      toldInDialog = s.ok;
    }
    return { ok: true, number: o.number, toldInDialog };
  }
}
