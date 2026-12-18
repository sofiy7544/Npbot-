/**
 * Етап 12: магазин усередині Telegram (Mini App, /tg/).
 *
 *  - catalog(): вітрина з каталогу CRM (ціни, наявність, видимість) — моделі з кольорами;
 *  - afterOrder(): після замовлення з Mini App — діалог TELEGRAM у CRM, прив'язка замовлення до нього,
 *    підтвердження клієнту в бот і оплата: посилання monobank на суму (з 18.12.2026 реквізити ФОП не надсилаємо),
 *    інакше — «реквізити надішле менеджер» + повідомлення адмінам в особисті. Робочі групи — ніколи.
 *
 * Клієнта (Customer.tgUserId) прив'язуємо до Telegram лише за номером, який підтвердив сам Telegram
 * (підписана відповідь requestContact) — щоб чужий номер у формі не відкривав чужі замовлення в /order.
 */
import type { Order, OrderItem, PrismaClient } from "@prisma/client";
import type { ConversationService } from "../conversations/ConversationService.js";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { REQUISITES_BY_MANAGER, payLinkMessage } from "../../../domain/sales-playbook.js";
import { amountDueNow, groupCatalog, miniAppConfirmation, miniLang, type CatalogItem, type MiniModel } from "../../../domain/miniapp.js";
import type { WebAppUser } from "../../../shared/telegram-webapp.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("miniapp");

export type MiniAppDeps = {
  prisma: PrismaClient;
  conversations: Pick<ConversationService, "ensure" | "sendToCustomer" | "markRequisitesSent" | "linkCustomer" | "getConversation">;
  /** Текст реквізитів ФОП із CRM або "" (не задано). З 18.12.2026 клієнтам не надсилається (лише оплата карткою). */
  requisites?: () => Promise<string>;
  /** Еквайринг Mono: посилання на оплату з проставленою сумою (Apple Pay/картка). null — не налаштовано. */
  paymentLink?: (o: { amountUah: number; reference: string; destination: string }) => Promise<string | null>;
  /** Адміни в особистих (HTML). Ніколи не групи. */
  admins: () => { send(text: string): Promise<number> } | null;
  catalog: () => readonly CatalogItem[];
  siteBase: () => string;
  publicUrl: () => string;
};

export type AfterOrderInput = {
  orderId: bigint;
  created: boolean;
  user: WebAppUser;
  /** Номер, підтверджений Telegram (requestContact), або null. */
  verifiedPhone: string | null;
};

export type AfterOrderResult = { conversationId: bigint | null; confirmed: boolean; requisites: "sent" | "manager" | "skipped"; customerLinked: boolean };

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

export function telegramTitle(u: WebAppUser): string {
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
  return [name, u.username ? `@${u.username}` : ""].filter(Boolean).join(" ") || `Telegram ${u.id}`;
}

export class MiniAppService {
  constructor(private readonly d: MiniAppDeps) {}

  catalog(): MiniModel[] {
    return groupCatalog(this.d.catalog(), this.d.siteBase());
  }

  /** Ніколи не кидає: замовлення вже збережене, повідомлення — «найкраще, що можемо». */
  async afterOrder(input: AfterOrderInput): Promise<AfterOrderResult> {
    const res: AfterOrderResult = { conversationId: null, confirmed: false, requisites: "skipped", customerLinked: false };
    if (!input.created) return res; // повтор того самого замовлення — нічого не дублюємо
    try {
      const order = await this.d.prisma.order.findUnique({ where: { id: input.orderId }, include: { items: true } });
      if (!order) return res;
      const conv = await this.d.conversations.ensure("TELEGRAM", String(input.user.id), telegramTitle(input.user));
      res.conversationId = conv.id;
      if (!order.conversationId) {
        await this.d.prisma.order.update({
          where: { id: order.id },
          data: { conversationId: conv.id, events: { create: { type: "telegram_linked", actor: "miniapp", payload: { conversationId: String(conv.id) } } } },
        });
      }
      if (order.customerId) await this.d.conversations.linkCustomer(conv.id, order.customerId);
      res.customerLinked = await this.linkVerifiedCustomer(order, input);

      const l = miniLang(input.user.language_code ?? order.lang);
      const latest = (await this.d.conversations.getConversation(conv.id)) ?? conv;
      const sent = await this.d.conversations.sendToCustomer(latest, "bot", miniAppConfirmation(confirmView(order), l), { miniapp: true, orderId: String(order.id) });
      res.confirmed = sent.ok;

      // 18.12.2026 (власник): лише оплата карткою за посиланням monobank — реквізити ФОП для переказу не надсилаємо.
      const due = amountDueNow(order);
      const payUrl = this.d.paymentLink && due > 0
        ? await this.d.paymentLink({ amountUah: due, reference: String(order.id), destination: `Оплата замовлення ${order.number}` }).catch(() => null)
        : null;
      if (payUrl) {
        const r = await this.d.conversations.sendToCustomer(latest, "bot", payLinkMessage(due, payUrl), { requisites: true, payLink: true, orderId: String(order.id) });
        if (r.ok) {
          await this.d.conversations.markRequisitesSent(conv.id);
          res.requisites = "sent";
        }
      } else {
        await this.d.conversations.sendToCustomer(latest, "bot", REQUISITES_BY_MANAGER, { orderId: String(order.id) });
        res.requisites = "manager";
      }
      await this.notifyAdmins(order, input.user, res.requisites === "manager", conv.id);
    } catch (e) {
      log.warn({ orderId: String(input.orderId), err: String(e) }, "miniapp.after_order_failed");
    }
    return res;
  }

  /** Номер підтвердив Telegram і він збігається з номером замовлення → клієнт = цей Telegram-користувач. */
  private async linkVerifiedCustomer(order: Order, input: AfterOrderInput): Promise<boolean> {
    if (!order.customerId || !input.verifiedPhone) return false;
    const p = Phone.tryParse(input.verifiedPhone);
    if (!p || p.value !== order.phone) return false;
    const tg = BigInt(input.user.id);
    await this.d.prisma.$transaction([
      this.d.prisma.customer.updateMany({ where: { tgUserId: tg, NOT: { id: order.customerId } }, data: { tgUserId: null } }),
      this.d.prisma.customer.update({ where: { id: order.customerId }, data: { tgUserId: tg } }),
    ]);
    return true;
  }

  private async notifyAdmins(order: Order, user: WebAppUser, noRequisites: boolean, conversationId: bigint): Promise<void> {
    const admins = this.d.admins();
    if (!admins) return;
    const pub = this.d.publicUrl().replace(/\/+$/, "");
    const link = /^https:\/\//.test(pub) ? `\n<a href="${pub}/crm#order-${order.id}">Відкрити в CRM</a>` : "";
    const lines = [
      `🛍 <b>Замовлення з Telegram-магазину</b> · ${esc(order.number)} · ${order.total} ₴`,
      `${esc(telegramTitle(user))} · ${esc(order.cityName)}`,
      noRequisites ? "⚠️ Посилання на оплату monobank не створилось (перевірте токен еквайрингу в CRM → Налаштування) — надішліть клієнту посилання вручну (діалог #" + conversationId + ")." : "",
    ].filter(Boolean);
    await admins.send(lines.join("\n") + link).catch(() => 0);
  }
}

export function confirmView(o: Order & { items: OrderItem[] }) {
  return {
    number: o.number,
    paymentType: o.paymentType,
    total: o.total,
    shippingCost: o.shippingCost,
    prepaidAmount: o.prepaidAmount,
    prepayRequired: o.prepayRequired,
    isPaid: o.isPaid,
    cityName: o.cityName,
    warehouseText: o.warehouseText,
    warehouseNumber: o.warehouseNumber,
    courierAddress: o.courierAddress,
    deliveryType: o.deliveryType,
    items: o.items.map((i) => ({ name: i.name, color: i.color, qty: i.qty, unitPrice: i.unitPrice })),
  };
}
