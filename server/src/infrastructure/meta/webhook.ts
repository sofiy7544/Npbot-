/**
 * Meta webhooks (Messenger Platform + Instagram Messaging).
 *
 *   - verifySignature: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, APP_SECRET)
 *   - parseMetaWebhook: payload → вхідні текстові повідомлення клієнтів.
 *     Ехо наших власних повідомлень, read / delivery / reaction — ігноруються.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Channel } from "@prisma/client";

export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!appSecret || !header) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const got = Buffer.from(m[1], "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export type IncomingChannelMessage = {
  channel: Channel;
  /** Хто написав: PSID / IGSID. */
  senderId: string;
  /** Наша сторінка / IG-акаунт, якому написали. */
  recipientId: string;
  /** mid — для дедуплікації. */
  externalId: string;
  text: string;
  timestamp: Date;
  hasAttachments: boolean;
  /** Етап 10: типи вкладень (image, file, video…) — фото / PDF чека. */
  attachmentTypes?: string[];
  /** Клієнт прийшов з реклами «Написати в Direct/Messenger» (Click-to-Message): id оголошення тощо. */
  referral?: MetaReferral;
};

export type MetaReferral = { source?: string; type?: string; adId?: string; ref?: string; adTitle?: string };

/**
 * 18.12.2026: ехо — повідомлення, надіслане ВІД нашої сторінки / IG-акаунта клієнту. Це або наша ж відповідь
 * з CRM (її вже збережено — відсіюємо за mid / app_id), або відповідь менеджера прямо в Instagram /
 * Meta Business Suite — її треба записати в CRM і вимкнути ІІ в діалозі.
 */
export type EchoMessage = {
  channel: Channel;
  /** Клієнт, якому написали (PSID / IGSID). */
  customerId: string;
  externalId: string;
  text: string;
  timestamp: Date;
  /** Додаток, через який надіслано (Messenger додає для API-відправок). */
  appId: string | null;
};

/** 18.12.2026: коментар під постом Instagram / Facebook (або наша відповідь на нього). */
export type CommentEvent = {
  channel: Channel;
  commentId: string;
  /** Коментар верхнього рівня, до якого належить гілка (для відповіді — він сам). */
  rootId: string;
  /** Пост / медіа, під яким коментар. */
  postId: string;
  fromId: string;
  fromName: string | null;
  text: string;
  timestamp: Date;
};

export type MetaWebhookEvents = { messages: IncomingChannelMessage[]; echoes: EchoMessage[]; comments: CommentEvent[] };

type MetaMessaging = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    app_id?: number | string;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    attachments?: Array<{ type?: string }>;
    quick_reply?: { payload?: string };
    referral?: RawReferral;
  };
  postback?: { mid?: string; title?: string; payload?: string; referral?: RawReferral };
  referral?: RawReferral;
};
type RawReferral = { source?: string; type?: string; ad_id?: string; ref?: string; ads_context_data?: { ad_title?: string } };

type MetaChange = {
  field?: string;
  value?: {
    // Instagram comments
    id?: string;
    parent_id?: string;
    text?: string;
    from?: { id?: string; username?: string; name?: string };
    media?: { id?: string };
    // Facebook feed
    item?: string;
    verb?: string;
    comment_id?: string;
    post_id?: string;
    message?: string;
    created_time?: number | string;
  };
};

type MetaPayload = {
  object?: string;
  entry?: Array<{ id?: string; time?: number; messaging?: MetaMessaging[]; changes?: MetaChange[] }>;
};

function referralOf(r: RawReferral | undefined): MetaReferral | undefined {
  if (!r) return undefined;
  const out: MetaReferral = {};
  if (r.source) out.source = String(r.source).slice(0, 40);
  if (r.type) out.type = String(r.type).slice(0, 40);
  if (r.ad_id) out.adId = String(r.ad_id).slice(0, 40);
  if (r.ref) out.ref = String(r.ref).slice(0, 200);
  if (r.ads_context_data?.ad_title) out.adTitle = String(r.ads_context_data.ad_title).slice(0, 200);
  return Object.keys(out).length ? out : undefined;
}

/** Час у вебхуках буває в секундах або мілісекундах. */
function unixTime(t: number | undefined): Date {
  if (!t) return new Date();
  return new Date(t > 1e12 ? t : t * 1000);
}

function attachmentsText(attachments: Array<{ type?: string }>): string {
  return `[вкладення: ${attachments.map((a) => a.type ?? "файл").join(", ")}]`;
}

/** Лише вхідні повідомлення клієнтів (зворотна сумісність). */
export function parseMetaWebhook(body: unknown): IncomingChannelMessage[] {
  return parseMetaEvents(body).messages;
}

export function parseMetaEvents(body: unknown): MetaWebhookEvents {
  const res: MetaWebhookEvents = { messages: [], echoes: [], comments: [] };
  const p = body as MetaPayload;
  const channel: Channel | null = p?.object === "page" ? "FACEBOOK" : p?.object === "instagram" ? "INSTAGRAM" : null;
  if (!channel || !Array.isArray(p.entry)) return res;

  for (const entry of p.entry) {
    for (const ev of entry.messaging ?? []) {
      const senderId = ev.sender?.id;
      const recipientId = ev.recipient?.id ?? entry.id ?? "";
      if (!senderId) continue;
      const ts = new Date(ev.timestamp ?? entry.time ?? Date.now());

      if (ev.message) {
        const m = ev.message;
        if (m.is_deleted || !m.mid) continue;
        const attachments = m.attachments ?? [];
        const text = (m.text ?? "").trim();
        if (!text && !attachments.length) continue;
        if (m.is_echo) {
          if (!ev.recipient?.id) continue;
          res.echoes.push({
            channel,
            customerId: ev.recipient.id,
            externalId: m.mid,
            text: text || attachmentsText(attachments),
            timestamp: ts,
            appId: m.app_id != null ? String(m.app_id) : null,
          });
          continue;
        }
        const referral = referralOf(m.referral ?? ev.referral);
        res.messages.push({
          channel,
          senderId,
          recipientId,
          externalId: m.mid,
          text: text || attachmentsText(attachments),
          timestamp: ts,
          hasAttachments: attachments.length > 0,
          attachmentTypes: attachments.map((a) => String(a.type ?? "file")),
          ...(referral ? { referral } : {}),
        });
      } else if (ev.postback) {
        // Натискання кнопки (Get Started, меню) — трактуємо як текст кнопки.
        const text = (ev.postback.title ?? ev.postback.payload ?? "").trim();
        if (!text) continue;
        const referral = referralOf(ev.postback.referral);
        res.messages.push({
          channel,
          senderId,
          recipientId,
          externalId: ev.postback.mid ?? `postback:${senderId}:${ts.getTime()}`,
          text,
          timestamp: ts,
          hasAttachments: false,
          ...(referral ? { referral } : {}),
        });
      }
      // read / delivery / reaction / окремий referral (без повідомлення) — не потребують відповіді
    }

    for (const ch of entry.changes ?? []) {
      const v = ch.value;
      if (!v) continue;
      if (channel === "INSTAGRAM" && ch.field === "comments") {
        const id = v.id, from = v.from?.id, media = v.media?.id;
        const text = (v.text ?? "").trim();
        if (!id || !from || !media || !text) continue;
        res.comments.push({
          channel, commentId: id, rootId: v.parent_id || id, postId: media, fromId: from,
          fromName: v.from?.username ? `@${v.from.username}` : (v.from?.name ?? null),
          text, timestamp: unixTime(entry.time),
        });
      } else if (channel === "FACEBOOK" && ch.field === "feed" && v.item === "comment" && v.verb === "add") {
        const id = v.comment_id, from = v.from?.id, post = v.post_id;
        const text = (v.message ?? "").trim();
        if (!id || !from || !post || !text) continue;
        const created = typeof v.created_time === "number" ? new Date(v.created_time * 1000) : new Date(v.created_time ?? Date.now());
        res.comments.push({
          channel, commentId: id, rootId: v.parent_id && v.parent_id !== post ? v.parent_id : id, postId: post, fromId: from,
          fromName: v.from?.name ?? null, text, timestamp: Number.isNaN(created.getTime()) ? new Date() : created,
        });
      }
    }
  }
  return res;
}
