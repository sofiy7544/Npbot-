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
};

type MetaMessaging = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    attachments?: Array<{ type?: string }>;
    quick_reply?: { payload?: string };
  };
  postback?: { mid?: string; title?: string; payload?: string };
};

type MetaPayload = {
  object?: string;
  entry?: Array<{ id?: string; time?: number; messaging?: MetaMessaging[] }>;
};

export function parseMetaWebhook(body: unknown): IncomingChannelMessage[] {
  const p = body as MetaPayload;
  const channel: Channel | null = p?.object === "page" ? "FACEBOOK" : p?.object === "instagram" ? "INSTAGRAM" : null;
  if (!channel || !Array.isArray(p.entry)) return [];

  const out: IncomingChannelMessage[] = [];
  for (const entry of p.entry) {
    for (const ev of entry.messaging ?? []) {
      const senderId = ev.sender?.id;
      const recipientId = ev.recipient?.id ?? entry.id ?? "";
      if (!senderId) continue;
      const ts = new Date(ev.timestamp ?? entry.time ?? Date.now());

      if (ev.message) {
        const m = ev.message;
        if (m.is_echo || m.is_deleted || !m.mid) continue; // ехо наших відповідей / видалені
        const attachments = m.attachments ?? [];
        const text = (m.text ?? "").trim();
        if (!text && !attachments.length) continue;
        out.push({
          channel,
          senderId,
          recipientId,
          externalId: m.mid,
          text: text || `[вкладення: ${attachments.map((a) => a.type ?? "файл").join(", ")}]`,
          timestamp: ts,
          hasAttachments: attachments.length > 0,
          attachmentTypes: attachments.map((a) => String(a.type ?? "file")),
        });
      } else if (ev.postback) {
        // Натискання кнопки (Get Started, меню) — трактуємо як текст кнопки.
        const text = (ev.postback.title ?? ev.postback.payload ?? "").trim();
        if (!text) continue;
        out.push({
          channel,
          senderId,
          recipientId,
          externalId: ev.postback.mid ?? `postback:${senderId}:${ts.getTime()}`,
          text,
          timestamp: ts,
          hasAttachments: false,
        });
      }
      // read / delivery / reaction / referral — не потребують відповіді
    }
  }
  return out;
}
