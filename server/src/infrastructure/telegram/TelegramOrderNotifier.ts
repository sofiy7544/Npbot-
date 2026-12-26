/**
 * Дублює замовлення в одну або кілька Telegram-груп: ORDER_NOTIFY_CHAT_IDS + групи,
 * увімкнені в CRM → «Налаштування» (TelegramChatService). Список читається на кожну подію,
 * тож нова група починає отримувати замовлення одразу, без перезапуску.
 * Кожен чат — окрема спроба: збій в одній групі не заважає іншим і не ламає замовлення.
 */
import { InlineKeyboard, type Api } from "grammy";
import type { Order } from "@prisma/client";
import type { ConversationRef, OrderNotifier, OrderWithItems } from "../../application/ports/notifier.js";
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

export function renderNewOrder(o: OrderWithItems, unknownSkus: readonly string[] = []): string {
  const lines: string[] = [];
  lines.push(`🛒 <b>Нове замовлення ${esc(o.number)}</b> · ${esc(SOURCE_LABEL[o.source] ?? o.source)}`);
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

  /** api / crmUrl — значення або функції (етап 5: токен і адресу можна змінити без перезапуску). */
  constructor(
    api: Api | (() => Api | null),
    chats: readonly number[] | ChatTargets,
    crmUrl: string | (() => string),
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

  async orderCreated(order: OrderWithItems, opts: { unknownSkus?: string[] } = {}): Promise<void> {
    // «Передзвонити»: доставка ще невідома — ТТН створюють після дзвінка (в CRM).
    const kb = (order as { callback?: boolean }).callback ? new InlineKeyboard() : new InlineKeyboard().text("📦 Створити ТТН", `order_ttn:${order.id}`);
    if (/^https:\/\//.test(this.crmBase())) kb.url("Відкрити в CRM", `${this.crmBase()}/crm#order-${order.id}`);
    await this.broadcast(await this.targets.orders(), renderNewOrder(order, opts.unknownSkus), kb);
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

  private async broadcast(chatIds: readonly number[], text: string, kb?: InlineKeyboard): Promise<void> {
    const api = this.api();
    if (!api) return;
    await Promise.all(
      chatIds.map(async (chatId) => {
        try {
          await api.sendMessage(chatId, text, {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...(kb && kb.inline_keyboard.some((row) => row.length) ? { reply_markup: kb } : {}),
          });
        } catch (e) {
          log.warn({ chatId, err: String(e) }, "notify.failed");
        }
      }),
    );
  }
}
