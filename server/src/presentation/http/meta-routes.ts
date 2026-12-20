/**
 * Вебхук Meta (Facebook Messenger + Instagram Direct).
 *
 *   GET  /webhooks/meta   підтвердження підписки: віддає hub.challenge, якщо hub.verify_token збігся
 *   POST /webhooks/meta   події повідомлень; підпис X-Hub-Signature-256 = HMAC-SHA256(сире тіло, App Secret)
 *
 * Meta чекає відповідь 200 за кілька секунд, тож відповідаємо одразу, а обробляємо після.
 */
import { timingSafeEqual, createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../shared/config.js";
import type { HandleIncomingMessageUseCase } from "../../application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { parseMetaEvents, verifySignature, type CommentEvent, type EchoMessage, type IncomingChannelMessage } from "../../infrastructure/meta/webhook.js";
import { commentThreadId } from "../../domain/meta-threads.js";
import { makeLogger } from "../../shared/logger.js";
import { clientIp } from "../../shared/client-ip.js";

const log = makeLogger("http.meta");

type RawJson = { raw: Buffer; json: unknown };

function sameSecret(a: string, b: string): boolean {
  const da = createHash("sha256").update(a).digest();
  const db = createHash("sha256").update(b).digest();
  return timingSafeEqual(da, db);
}

export async function registerMetaWebhook(
  app: FastifyInstance,
  deps: { cfg: AppConfig; incoming: HandleIncomingMessageUseCase | null },
): Promise<void> {
  const { cfg } = deps;
  // 18.12.2026: щоразу з поточних налаштувань (сторінку можна підключити з CRM без перезапуску).
  const ownIds = () => new Set([cfg.META_PAGE_ID, cfg.META_IG_USER_ID].filter((x) => x && x !== "off"));

  await app.register(async (scope) => {
    // Для підпису потрібне сире тіло — лише в межах цього плагіна.
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => {
      const raw = body as Buffer;
      try {
        done(null, { raw, json: raw.length ? JSON.parse(raw.toString("utf8")) : {} } satisfies RawJson);
      } catch {
        const e = new Error("Invalid JSON") as Error & { statusCode: number };
        e.statusCode = 400;
        done(e, undefined);
      }
    });

    scope.get("/webhooks/meta", async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      if (!cfg.META_VERIFY_TOKEN) return reply.code(503).send("Meta webhook is not configured");
      if (q["hub.mode"] === "subscribe" && q["hub.verify_token"] && sameSecret(q["hub.verify_token"], cfg.META_VERIFY_TOKEN)) {
        log.info("meta.webhook.verified");
        return reply.type("text/plain").send(q["hub.challenge"] ?? "");
      }
      return reply.code(403).send("Forbidden");
    });

    scope.post("/webhooks/meta", async (req, reply) => {
      if (!cfg.META_APP_SECRET) return reply.code(503).send({ ok: false, error: "Meta webhook is not configured" });
      const body = req.body as RawJson | undefined;
      if (!body?.raw || !verifySignature(body.raw, req.headers["x-hub-signature-256"] as string | undefined, cfg.META_APP_SECRET)) {
        log.warn({ ip: clientIp(req) }, "meta.webhook.bad_signature");
        return reply.code(401).send({ ok: false, error: "Invalid signature" });
      }

      const own = ownIds();
      const parsed = parseMetaEvents(body.json);
      const events = parsed.messages.filter((m) => !own.has(m.senderId));
      // Ехо від нашого ж застосунку (відправка з CRM / ШІ) уже записане — відсіюємо одразу.
      const echoes = parsed.echoes.filter((e) => !e.appId || e.appId !== cfg.META_APP_ID);
      const comments = parsed.comments;
      reply.code(200).send({ ok: true });

      const total = events.length + echoes.length + comments.length;
      if (total && deps.incoming) {
        const incoming = deps.incoming;
        setImmediate(() => void processEvents(incoming, events));
        if (comments.length) setImmediate(() => void processComments(incoming, comments, own));
        // Ехо обробляємо із затримкою: відправка з CRM мусить встигнути записати свій mid, інакше буде дубль.
        if (echoes.length) setTimeout(() => void processEchoes(incoming, echoes), ECHO_DELAY_MS).unref?.();
      } else if (total) {
        log.warn({ count: total }, "meta.webhook.no_handler");
      }
      return reply;
    });
  });
}

export const ECHO_DELAY_MS = 4_000;

async function processEchoes(incoming: HandleIncomingMessageUseCase, echoes: EchoMessage[]): Promise<void> {
  for (const e of echoes) {
    try {
      const r = await incoming.echo({
        channel: e.channel,
        externalThreadId: e.customerId,
        externalId: e.externalId,
        text: e.text,
        at: e.timestamp,
        author: e.channel === "INSTAGRAM" ? "manager:instagram" : "manager:facebook",
      });
      if (r === "recorded") log.info({ channel: e.channel }, "meta.webhook.echo_recorded");
    } catch (x) {
      log.error({ err: x instanceof Error ? x.stack : String(x), mid: e.externalId }, "meta.webhook.echo_failed");
    }
  }
}

async function processComments(incoming: HandleIncomingMessageUseCase, comments: CommentEvent[], own: Set<string>): Promise<void> {
  for (const c of comments) {
    const thread = commentThreadId(c.rootId);
    const meta = { comment: true, commentId: c.commentId, postId: c.postId, fromId: c.fromId, fromName: c.fromName, ...(c.rootId !== c.commentId ? { parentId: c.rootId } : {}) };
    try {
      if (own.has(c.fromId)) {
        // Наша відповідь на коментар (з CRM — відсіється за id, із застосунку — запишеться як відповідь менеджера).
        await incoming.echo({
          channel: c.channel, externalThreadId: thread, externalId: c.commentId, text: c.text, at: c.timestamp,
          author: c.channel === "INSTAGRAM" ? "manager:instagram" : "manager:facebook", meta,
        });
        continue;
      }
      await incoming.comment({
        channel: c.channel,
        externalThreadId: thread,
        externalId: c.commentId,
        text: c.text,
        at: c.timestamp,
        title: c.fromName ? `💬 ${c.fromName}` : "💬 Коментар",
        meta,
      });
    } catch (x) {
      log.error({ err: x instanceof Error ? x.stack : String(x), comment: c.commentId }, "meta.webhook.comment_failed");
    }
  }
}

async function processEvents(incoming: HandleIncomingMessageUseCase, events: IncomingChannelMessage[]): Promise<void> {
  for (const m of events) {
    try {
      await incoming.execute({
        channel: m.channel,
        externalThreadId: m.senderId,
        externalId: m.externalId,
        text: m.text,
        at: m.timestamp,
        meta: { recipientId: m.recipientId, hasAttachments: m.hasAttachments, attachments: m.attachmentTypes ?? [], ...(m.referral ? { referral: m.referral } : {}) },
      });
    } catch (e) {
      log.error({ err: e instanceof Error ? e.stack : String(e), mid: m.externalId }, "meta.webhook.process_failed");
    }
  }
}
