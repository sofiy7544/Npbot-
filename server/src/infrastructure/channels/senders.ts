/**
 * Маршрутизація відправки за каналом + Telegram і mock-адаптери.
 */
import type { Channel } from "@prisma/client";
import type { Api } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import type { ChannelSender, ChannelTarget } from "../../application/ports/channel-sender.js";
import { type Result, ok, err, AppError } from "../../shared/result.js";
import { makeLogger } from "../../shared/logger.js";
import { SHOP_BUTTON } from "../../domain/miniapp.js";

const log = makeLogger("channels");

/** Відповіді клієнтам, які пишуть боту в особисті (канал TELEGRAM). */
export class TelegramCustomerSender implements ChannelSender {
  private readonly api: () => Api | null;
  /**
   * api — сам Api або функція (етап 5: токен бота можна змінити з CRM без перезапуску).
   * shopUrl — етап 12: адреса Mini App (https) для кнопки «🛍 Відкрити магазин»; "" — без кнопки.
   */
  constructor(
    api: Api | (() => Api | null),
    private readonly shopUrl: () => string = () => "",
  ) {
    this.api = typeof api === "function" ? api : () => api;
  }

  isLive(channel: Channel): boolean {
    return channel === "TELEGRAM" && !!this.api();
  }

  async send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    const api = this.api();
    if (!api) return err(new AppError("channel.send_failed", "Telegram-бот не підключений"));
    try {
      const url = target.shopButton ? this.shopUrl() : "";
      const rows: InlineKeyboardButton[][] = (target.buttons ?? []).map((row) => row.map((b) => ({ text: b.text, callback_data: b.data })));
      if (/^https:\/\//.test(url)) rows.push([{ text: SHOP_BUTTON.uk, web_app: { url } }]);
      const m = await api.sendMessage(Number(target.externalThreadId), text, {
        link_preview_options: { is_disabled: true },
        ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
      });
      return ok({ externalId: String(m.message_id) });
    } catch (e) {
      log.warn({ err: String(e) }, "tg.customer_send_failed");
      return err(new AppError("channel.send_failed", `Telegram не прийняв повідомлення: ${String(e)}`));
    }
  }

  async sendImage(target: ChannelTarget, imageUrl: string, caption?: string): Promise<Result<{ externalId: string | null }>> {
    const api = this.api();
    if (!api) return err(new AppError("channel.send_failed", "Telegram-бот не підключений"));
    try {
      const m = await api.sendPhoto(Number(target.externalThreadId), imageUrl, caption ? { caption: caption.slice(0, 1000) } : {});
      return ok({ externalId: String(m.message_id) });
    } catch (e) {
      log.warn({ err: String(e) }, "tg.customer_photo_failed");
      return err(new AppError("channel.send_failed", `Telegram не прийняв фото: ${String(e)}`));
    }
  }
}

/** Без токенів: нічого не відправляє, лише логує (повідомлення все одно зберігається в CRM). */
export class MockChannelSender implements ChannelSender {
  readonly sent: Array<{ target: ChannelTarget; text: string }> = [];

  isLive(): boolean {
    return false;
  }

  async send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    this.sent.push({ target, text });
    log.info({ channel: target.channel, to: target.externalThreadId, len: text.length }, "channel.mock_send");
    return ok({ externalId: null });
  }

  readonly images: Array<{ target: ChannelTarget; url: string; caption?: string }> = [];
  async sendImage(target: ChannelTarget, url: string, caption?: string): Promise<Result<{ externalId: string | null }>> {
    this.images.push({ target, url, caption });
    return ok({ externalId: null });
  }
}

export class RoutingChannelSender implements ChannelSender {
  constructor(
    private readonly routes: Partial<Record<Channel, ChannelSender>>,
    private readonly fallback: ChannelSender = new MockChannelSender(),
  ) {}

  private pick(channel: Channel): ChannelSender {
    const s = this.routes[channel];
    return s && s.isLive(channel) ? s : this.fallback;
  }

  isLive(channel: Channel): boolean {
    return this.pick(channel).isLive(channel);
  }

  send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    return this.pick(target.channel).send(target, text);
  }

  async sendImage(target: ChannelTarget, url: string, caption?: string): Promise<Result<{ externalId: string | null }>> {
    const s = this.pick(target.channel);
    if (!s.sendImage) return err(new AppError("channel.send_failed", "Канал не підтримує фото"));
    return s.sendImage(target, url, caption);
  }
}
