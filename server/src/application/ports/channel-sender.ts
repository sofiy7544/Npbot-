/**
 * Відправка повідомлення клієнту в його канал (Messenger, Instagram Direct, Telegram).
 * Реалізації: MetaGraphSender, TelegramCustomerSender, MockChannelSender (без токенів).
 */
import type { Channel } from "@prisma/client";
import type { Result } from "../../shared/result.js";

export type ChannelTarget = {
  channel: Channel;
  /** PSID (Messenger), IGSID (Instagram), chat id (Telegram). */
  externalThreadId: string;
  /** Threads: id коментаря, на який відповідаємо (reply_to_id). */
  replyTo?: string | null;
  /** Етап 12 (Telegram): додати під повідомленням кнопку «🛍 Відкрити магазин» (Mini App). */
  shopButton?: boolean;
  /** 18.12.2026 (Meta): відповідь менеджера після 24 год (до 7 днів) — з позначкою HUMAN_AGENT. */
  humanAgent?: boolean;
  /** 18.12.2026 (Meta): особисте повідомлення у відповідь на коментар replyTo (recipient.comment_id). */
  privateReply?: boolean;
  /** 18.12.2026 (Telegram): рядки кнопок під повідомленням (callback_data), напр. «❌ Скасувати №1010». Інші канали ігнорують. */
  buttons?: ChannelButton[][];
};

export type ChannelButton = { text: string; data: string };

export interface ChannelSender {
  /** Чи вміє адаптер реально відправляти в цей канал (false — mock / не налаштовано). */
  isLive(channel: Channel): boolean;
  send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>>;
  /** Етап 10: фото за публічним https-посиланням (Telegram, Instagram, Messenger). Немає — канал не вміє. */
  sendImage?(target: ChannelTarget, imageUrl: string, caption?: string): Promise<Result<{ externalId: string | null }>>;
}

/** Обмеження довжини одного повідомлення в каналі. */
export const MAX_MESSAGE_LEN: Record<Channel, number> = {
  FACEBOOK: 2000,
  INSTAGRAM: 1000,
  TELEGRAM: 4096,
  THREADS: 500,
  SITE: 4000,
};

/** Ріже довгий текст на частини по абзацах / реченнях, не довші за `max`. */
export function splitMessage(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(". "), window.lastIndexOf(" "));
    const at = cut > max * 0.5 ? cut + 1 : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}
