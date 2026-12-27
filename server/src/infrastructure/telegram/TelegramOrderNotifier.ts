/**
 * Дублює замовлення в одну або кілька Telegram-груп: ORDER_NOTIFY_CHAT_IDS + групи,
 * увімкнені в CRM → «Налаштування» (TelegramChatService). Список читається на кожну подію,
 * тож нова група починає отримувати замовлення одразу, без перезапуску.
 * Кожен чат — окрема спроба: збій в одній групі не заважає іншим і не ламає замовлення.
 */
import { InlineKeyboard, type Api } from "grammy";
import type { Order } from "@prisma/client";
import type { ConversationRef, OrderCards, OrderCardStore, OrderNotifier, OrderWithItems } from "../../application/ports/notifier.js";
import type { ChatTargets } from "../../application/use-cases/admin/TelegramChatService.js";
import { makeLogger } from "../../shared/logger.js";
import { orderTerms, paymentState } from "../../domain/shop-rules.js";
import { esc } from "../../shared/html.js";

const log = makeLogger("tg.notify");

const uah = (n: number) => `${n.toLocaleString("uk-UA")} ₴`;

const DELIVERY_LABEL: Record<string, string> = {
  NP_BRANCH: "НП · відділення",
  NP_POSTOMAT: "НП · поштомат",
  NP_COURIER: "НП · кур'єр",
};
const PAYMENT_LABEL: Record<string, string> = {
  COD: "Накладений платіж",
  PREPAID: "Передоплата",
  ONLINE: "Онлайн-оплата",
};
const SOURCE_LABEL: Record<string, string> = {
  SITE: "сайт",
  TELEGRAM: "Telegram",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  THREADS: "Threads",
  TIKTOK: "TikTok",
  MANUAL: "вручну",
};

const CHANNEL_ICON: Record<string, string> = {
  INSTAGRAM: "📸",
  FACEBOOK: "💙",
  TELEGRAM: "✈️",
  THREADS: "🧵",
  SITE: "🌐",
};

/** «оплата: PREPAID→COD» → «оплата: Передоплата → Накладений платіж». */
function changeLabel(c: string): string {
  const m = /^(оплата|доставка): (\w+)→(\w+)$/.exec(c);
  if (!m) return c;
  const label = (code: string) => PAYMENT_LABEL[code] ?? DELIVERY_LABEL[code] ?? code;
  return `${m[1]}: ${label(m[2]!)} → ${label(m[3]!)}`;
}

/** changes — замовлення змінив клієнт: заголовок «Змінене замовлення» і рядок, що саме змінилось. */
export function renderNewOrder(o: OrderWithItems, unknownSkus: readonly string[] = [], changes: readonly string[] = []): string {
  const lines: string[] = [];
  lines.push(`${changes.length ? "✏️ <b>Змінене" : "🛒 <b>Нове"} замовлення ${esc(o.number)}</b> · ${esc(SOURCE_LABEL[o.source] ?? o.source)}`);
  if (changes.length) lines.push(`Клієнт змінив: ${esc(changes.map(changeLabel).join("; "))}`);
  const callback = (o as { callback?: boolean }).callback === true;
  if (callback) lines.push("📞 <b>Передзвонити, уточнити доставку</b>");
  const utm = (o as { utm?: unknown }).utm as Record<string, string> | null | undefined;
  const landing = (o as { landing?: string | null }).landing;
  const via = [utm?.campaign && `кампанія ${utm.campaign}`, utm?.medium, landing].filter(Boolean);
  if (via.length) lines.push(`🔗 ${esc(via.join(" · "))}`);
  lines.push("");
  for (const it of o.items) {
    const color = it.color ? ` · ${esc(it.color)}` : "";
    lines.push(`• ${esc(it.name)}${color} × ${it.qty} — ${uah(it.unitPrice * it.qty)}`);
  }
  lines.push("");
  if (o.discount) lines.push(`Знижка: −${uah(o.discount)}`);
  if (o.shippingCost) lines.push(`Доставка: ${uah(o.shippingCost)}`);
  if (o.codFee) lines.push(`Комісія наложки: ${uah(o.codFee)}`);
  if (callback && !o.items.length) lines.push("Товар — уточнити в розмові");
  else lines.push(`<b>Разом: ${uah(o.total)}</b>`);
  // 26.12.2026: ціну такого товару прислав сайт — CRM її не підтверджує.
  if (unknownSkus.length) lines.push(`⚠️ <b>Перевірте ціну</b>: немає в «Товарах» — ${esc(unknownSkus.join(", "))}`);
  lines.push(`💳 ${esc(PAYMENT_LABEL[o.paymentType] ?? o.paymentType)}${o.paymentMethod ? ` (${esc(o.paymentMethod)})` : ""}`);
  // Етап 10: умови як в Instagram — передоплата 200 грн для наложки, доставка за тарифами НП.
  const prepay = (o as { prepayRequired?: number }).prepayRequired ?? 0;
  if (prepay > 0 || o.paymentType !== "COD") {
    const money = { ...o, prepayRequired: prepay, receiptAt: (o as { receiptAt?: Date | null }).receiptAt ?? null };
    const st = paymentState(money);
    lines.push(`⏳ <b>${esc(st.label)}</b>`);
    if (o.paymentType === "COD") {
      const t = orderTerms(money);
      lines.push(`На пошті: ${uah(t.cod)} + комісія НП ≈ ${uah(t.npFee)} (20 грн + 2%)`);
    }
    if (!o.shippingCost) lines.push("🚚 Доставка — за тарифами НП (оплачує покупець)");
  }
  lines.push("");
  lines.push(`👤 ${esc(o.lastName)} ${esc(o.firstName)}`);
  lines.push(`📞 ${esc(o.phone)}`);
  if (o.email) lines.push(`✉️ ${esc(o.email)}`);
  const place =
    o.deliveryType === "NP_COURIER"
      ? esc(o.courierAddress ?? o.warehouseText ?? "—")
      : o.warehouseNumber
        ? `№${esc(o.warehouseNumber)}${o.warehouseText ? ` — ${esc(o.warehouseText)}` : ""}`
        : esc(o.warehouseText ?? "—");
  if (callback) lines.push("🚚 Доставка: уточнить менеджер");
  else lines.push(`🚚 ${esc(DELIVERY_LABEL[o.deliveryType] ?? o.deliveryType)}: ${esc(o.cityName)}, ${place}`);
  if (o.comment) lines.push(`💬 ${esc(o.comment)}`);
  return lines.join("\n");
}

export class TelegramOrderNotifier implements OrderNotifier {
  private readonly targets: ChatTargets;
  private readonly api: () => Api | null;
  private readonly crmBase: () => string;
  /** Картки одного замовлення — по черзі: зміна може прийти, поки перша картка ще надсилається. */
  private readonly tails = new Map<string, Promise<void>>();

  private queue(orderId: bigint, fn: () => Promise<void>): Promise<void> {
    const key = String(orderId);
    const next = (this.tails.get(key) ?? Promise.resolve()).then(fn, fn);
    this.tails.set(key, next);
    return next.finally(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    });
  }

  /** api / crmUrl — значення або функції (етап 5: токен і адресу можна змінити без перезапуску). */
  constructor(
    api: Api | (() => Api | null),
    chats: readonly number[] | ChatTargets,
    crmUrl: string | (() => string),
    /** Немає — картки не замінюються (зміна приходить новою карткою). */
    private readonly cards?: OrderCardStore,
  ) {
    this.api = typeof api === "function" ? api : () => api;
    this.crmBase = typeof crmUrl === "function" ? () => crmUrl().replace(/\/$/, "") : () => crmUrl;
    if (Array.isArray(chats)) {
      const fixed = [...(chats as readonly number[])];
      this.targets = { orders: async () => fixed, dialogs: async () => fixed };
    } else {
      this.targets = chats as ChatTargets;
    }
  }

  private orderKb(order: OrderWithItems): InlineKeyboard {
    // «Передзвонити»: доставка ще невідома — ТТН створюють після дзвінка (в CRM).
    const kb = (order as { callback?: boolean }).callback ? new InlineKeyboard() : new InlineKeyboard().text("📦 Створити ТТН", `order_ttn:${order.id}`);
    if (/^https:\/\//.test(this.crmBase())) kb.url("Відкрити в CRM", `${this.crmBase()}/crm#order-${order.id}`);
    return kb;
  }

  private async loadCards(orderId: bigint): Promise<OrderCards | null> {
    return (await this.cards?.load(orderId).catch((e) => (log.warn({ orderId: String(orderId), err: String(e) }, "order_card.load_failed"), null))) ?? null;
  }

  private async saveCards(orderId: bigint, c: OrderCards): Promise<void> {
    await this.cards?.save(orderId, c).catch((e) => log.warn({ orderId: String(orderId), err: String(e) }, "order_card.save_failed"));
  }

  async orderCreated(order: OrderWithItems, opts: { unknownSkus?: string[] } = {}): Promise<void> {
    await this.queue(order.id, async () => {
      const cards = await this.broadcast(await this.targets.orders(), renderNewOrder(order, opts.unknownSkus), this.orderKb(order));
      if (cards.length) await this.saveCards(order.id, { cards, ...(opts.unknownSkus?.length ? { unknownSkus: opts.unknownSkus } : {}) });
    });
  }

  /** Нова картка → і лише потім прибираємо стару: якщо нова не дійшла, стара лишається. */
  async orderRevised(order: OrderWithItems, changes: readonly string[]): Promise<void> {
    await this.queue(order.id, async () => {
      const old = await this.loadCards(order.id);
      const sent = await this.broadcast(await this.targets.orders(), renderNewOrder(order, old?.unknownSkus, changes), this.orderKb(order));
      if (!sent.length) return;
      const fresh = new Set(sent.map((c) => c.chatId));
      const replaced = (old?.cards ?? []).filter((c) => fresh.has(c.chatId));
      await this.saveCards(order.id, { cards: [...(old?.cards ?? []).filter((c) => !fresh.has(c.chatId)), ...sent], ...(old?.unknownSkus ? { unknownSkus: old.unknownSkus } : {}) });
      for (const c of replaced) await this.removeCard(order, c);
    });
  }

  /** Telegram не дає видаляти повідомлення, старші за 48 год, — тоді стара картка стає одним рядком без кнопок. */
  private async removeCard(order: Order, c: { chatId: number; messageId: number }): Promise<void> {
    const api = this.api();
    if (!api) return;
    try {
      await api.deleteMessage(c.chatId, c.messageId);
    } catch {
      await api
        .editMessageText(c.chatId, c.messageId, `♻️ ${esc(order.number)}: замовлення змінено — дивіться нову картку нижче.`, { parse_mode: "HTML" })
        .catch((e) => log.warn({ chatId: c.chatId, err: String(e) }, "order_card.remove_failed"));
    }
  }

  async orderPaid(order: OrderWithItems): Promise<void> {
    await this.queue(order.id, async () => {
      const api = this.api();
      const old = await this.loadCards(order.id);
      if (!api || !old) return;
      const kb = this.orderKb(order);
      for (const c of old.cards) {
        await api
          .editMessageText(c.chatId, c.messageId, renderNewOrder(order, old.unknownSkus), {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...(kb.inline_keyboard.some((row) => row.length) ? { reply_markup: kb } : {}),
          })
          .catch((e) => log.warn({ chatId: c.chatId, err: String(e) }, "order_card.edit_failed"));
      }
    });
  }

  async orderUpdate(order: Order, text: string): Promise<void> {
    await this.broadcast(await this.targets.orders(), `<b>${esc(order.number)}</b> · ${esc(order.lastName)} ${esc(order.firstName)}\n${text}`);
  }

  async conversationAlert(conv: ConversationRef, text: string): Promise<void> {
    const icon = CHANNEL_ICON[conv.channel] ?? "💬";
    const who = conv.title ? esc(conv.title) : `діалог #${conv.id}`;
    const kb = /^https:\/\//.test(this.crmBase())
      ? new InlineKeyboard().url("Відкрити діалог у CRM", `${this.crmBase()}/crm#dialog-${conv.id}`)
      : undefined;
    await this.broadcast(await this.targets.dialogs(), `${icon} <b>${esc(SOURCE_LABEL[conv.channel] ?? conv.channel)}</b> · ${who}\n${esc(text)}`, kb);
  }

  private async broadcast(chatIds: readonly number[], text: string, kb?: InlineKeyboard): Promise<OrderCards["cards"]> {
    const api = this.api();
    if (!api) return [];
    const sent: OrderCards["cards"] = [];
    await Promise.all(
      chatIds.map(async (chatId) => {
        try {
          const m = await api.sendMessage(chatId, text, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...(kb && kb.inline_keyboard.some((row) => row.length) ? { reply_markup: kb } : {}),
          });
          if (typeof m?.message_id === "number") sent.push({ chatId, messageId: m.message_id });
        } catch (e) {
          log.warn({ chatId, err: String(e) }, "notify.failed");
        }
      }),
    );
    return sent;
  }
}
