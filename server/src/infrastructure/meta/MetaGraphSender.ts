/**
 * Відправка відповідей через Graph API:
 *   Messenger і Instagram Direct (Messenger Platform, вхід через Facebook Login) —
 *   POST /{PAGE_ID}/messages з токеном сторінки, recipient = PSID / IGSID.
 * Також підтягує ім'я клієнта (профіль) для заголовка діалогу в CRM.
 */
import type { Channel } from "@prisma/client";
import type { ChannelSender, ChannelTarget } from "../../application/ports/channel-sender.js";
import { type Result, ok, err, AppError } from "../../shared/result.js";
import { makeLogger } from "../../shared/logger.js";
import { commentRoot, isCommentThread } from "../../domain/meta-threads.js";

const log = makeLogger("meta.send");

export type MetaConfig = {
  pageAccessToken: string;
  pageId: string;
  graphVersion: string;
};

export class MetaGraphSender implements ChannelSender {
  private readonly current: () => MetaConfig;

  /** cfg — значення або функція (етап 5: токен сторінки можна змінити з CRM без перезапуску). */
  constructor(
    cfg: MetaConfig | (() => MetaConfig),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.current = typeof cfg === "function" ? cfg : () => cfg;
  }

  private get cfg(): MetaConfig {
    return this.current();
  }

  isLive(channel: Channel): boolean {
    return (channel === "FACEBOOK" || channel === "INSTAGRAM") && !!this.cfg.pageAccessToken;
  }

  private url(path: string): string {
    return `https://graph.facebook.com/${this.cfg.graphVersion}/${path}`;
  }

  async send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    // 18.12.2026: гілка коментарів — публічна відповідь на коментар (або особисте у відповідь на нього).
    if (isCommentThread(target.externalThreadId) && !target.privateReply) return this.replyToComment(target, text);
    return this.post(target, { text });
  }

  /** Публічна відповідь: Instagram — POST /{comment}/replies, Facebook — POST /{comment}/comments. */
  private async replyToComment(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    const commentId = target.replyTo || commentRoot(target.externalThreadId);
    if (!commentId) return err(new AppError("channel.send_failed", "Немає коментаря, на який відповідати"));
    const edge = target.channel === "INSTAGRAM" ? "replies" : "comments";
    return this.graphPost(`${encodeURIComponent(commentId)}/${edge}`, { message: text }, target.channel, (j) => j.id ?? null);
  }

  /** Етап 10: фото з медіатеки (публічне https-посилання PUBLIC_URL/media/lib/…). */
  async sendImage(target: ChannelTarget, imageUrl: string): Promise<Result<{ externalId: string | null }>> {
    if (!/^https:\/\//.test(imageUrl)) return err(new AppError("channel.send_failed", "Meta забирає фото лише за https-посиланням (PUBLIC_URL)"));
    return this.post(target, { attachment: { type: "image", payload: { url: imageUrl, is_reusable: true } } });
  }

  private async post(target: ChannelTarget, message: Record<string, unknown>): Promise<Result<{ externalId: string | null }>> {
    const node = this.cfg.pageId || "me";
    const privateTo = target.privateReply ? target.replyTo || commentRoot(target.externalThreadId) : null;
    const body = {
      recipient: privateTo ? { comment_id: privateTo } : { id: target.externalThreadId },
      ...(target.humanAgent ? { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" } : { messaging_type: "RESPONSE" }),
      message,
    };
    const r = await this.graphPost(`${node}/messages`, body, target.channel, (j) => j.message_id ?? null);
    if (!r.ok && target.humanAgent && /permission|tag|human/i.test(r.error.message)) {
      return err(new AppError("channel.send_failed", "Meta не дозволила відповідь після 24 годин: у застосунку Meta потрібен дозвіл «Human Agent» (App Review).", { code: r.error.context?.code }));
    }
    return r;
  }

  private async graphPost(
    path: string,
    body: Record<string, unknown>,
    channel: Channel,
    idOf: (j: { id?: string; message_id?: string }) => string | null,
  ): Promise<Result<{ externalId: string | null }>> {
    try {
      const res = await this.fetchImpl(this.url(path), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.pageAccessToken}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { id?: string; message_id?: string; error?: { message?: string; code?: number; error_subcode?: number } };
      if (!res.ok || json.error) {
        const msg = json.error?.message ?? `HTTP ${res.status}`;
        log.warn({ channel, status: res.status, code: json.error?.code, sub: json.error?.error_subcode, msg }, "meta.send_failed");
        // 10 / 2018278 — поза 24-годинним вікном; 551 — користувач недоступний
        return err(new AppError("channel.send_failed", `Meta не прийняла повідомлення: ${msg}`, { code: json.error?.code }));
      }
      return ok({ externalId: idOf(json) });
    } catch (e) {
      log.warn({ channel, err: String(e) }, "meta.send_network");
      return err(new AppError("channel.send_failed", `Meta недоступна: ${String(e)}`));
    }
  }

  /** Ім'я клієнта для CRM. Не кидає: без прав на профіль просто повертає null. */
  async fetchProfileName(channel: Channel, userId: string): Promise<string | null> {
    if (!this.cfg.pageAccessToken) return null;
    const fields = channel === "INSTAGRAM" ? "name,username" : "first_name,last_name";
    try {
      const res = await this.fetchImpl(this.url(`${encodeURIComponent(userId)}?fields=${fields}`), {
        headers: { authorization: `Bearer ${this.cfg.pageAccessToken}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const j = (await res.json()) as { name?: string; username?: string; first_name?: string; last_name?: string };
      if (channel === "INSTAGRAM") return j.name || (j.username ? `@${j.username}` : null);
      return [j.first_name, j.last_name].filter(Boolean).join(" ") || null;
    } catch {
      return null;
    }
  }
}
