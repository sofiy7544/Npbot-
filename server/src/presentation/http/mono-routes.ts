/**
 * Вебхук інтернет-еквайрингу Monobank.
 *
 *   POST /webhooks/mono-acquiring   статус інвойсу; підпис X-Sign перевіряється публічним ключем Mono.
 *
 * reference інвойсу = id замовлення → на status "success" ставимо «оплату отримано» (markReceipt).
 * Оплату (onPaid → OrderService.recordBankPayment, усі канали з 19.12.2026) зараховуємо лише після звірки статусу нашим токеном
 * (`MonoAcquiringService.confirmPaid`); не підтвердилось — лишається «чек на перевірку» для менеджера.
 */
import type { FastifyInstance } from "fastify";
import { processMonoPaid, type MonoAcquiringService, type MonoPaidDeps, type MonoWebhook } from "../../application/use-cases/payments/MonoAcquiringService.js";
import { makeLogger } from "../../shared/logger.js";
import { clientIp } from "../../shared/client-ip.js";

const log = makeLogger("mono-webhook");

type RawJson = { raw: Buffer; json: unknown };

/** Обробка оплати — спільна зі звіркою (`processMonoPaid` у MonoAcquiringService). */
export type MonoWebhookDeps = MonoPaidDeps & { mono: MonoAcquiringService };

export async function registerMonoWebhook(app: FastifyInstance, deps: MonoWebhookDeps): Promise<void> {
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

    // Аудит 18.12.2026: ліміт запитів (Mono шле кілька вебхуків на інвойс — 120/хв із запасом).
    scope.post("/webhooks/mono-acquiring", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
      const body = req.body as RawJson | undefined;
      if (!body?.raw || !(await deps.mono.verifyWebhook(body.raw, req.headers["x-sign"] as string | undefined))) {
        log.warn({ ip: clientIp(req) }, "mono.webhook.bad_signature");
        return reply.code(401).send({ ok: false, error: "Invalid signature" });
      }
      reply.code(200).send({ ok: true });
      const w = body.json as MonoWebhook;
      if (w?.status === "success" && w.reference) {
        setImmediate(() => void processMonoPaid(deps, w).catch((e) => log.warn({ err: String(e) }, "mono.webhook.handle_failed")));
      }
      return reply;
    });
  });
}

