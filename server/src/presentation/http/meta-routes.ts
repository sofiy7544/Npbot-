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
import { parseMetaWebhook, verifySignature, type IncomingChannelMessage } from "../../infrastructure/meta/webhook.js";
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
  const ownIds = new Set([cfg.META_PAGE_ID, cfg.META_IG_USER_ID].filter(Boolean));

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

      const events = parseMetaWebhook(body.json).filter((m) => !ownIds.has(m.senderId));
      reply.code(200).send({ ok: true });

      if (events.length && deps.incoming) {
        const incoming = deps.incoming;
        setImmediate(() => void processEvents(incoming, events));
      } else if (events.length) {
        log.warn({ count: events.length }, "meta.webhook.no_handler");
      }
      return reply;
    });
  });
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
        meta: { recipientId: m.recipientId, hasAttachments: m.hasAttachments, attachments: m.attachmentTypes ?? [] },
      });
    } catch (e) {
      log.error({ err: e instanceof Error ? e.stack : String(e), mid: m.externalId }, "meta.webhook.process_failed");
    }
  }
}
