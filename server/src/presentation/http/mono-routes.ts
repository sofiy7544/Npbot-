/**
 * Вебхук інтернет-еквайрингу Monobank.
 *
 *   POST /webhooks/mono-acquiring   статус інвойсу; підпис X-Sign перевіряється публічним ключем Mono.
 *
 * reference інвойсу = id замовлення → на status "success" ставимо «оплату отримано» (markReceipt).
 * Оплату (onPaid → OrderService.recordOnlinePayment) зараховуємо лише після звірки статусу нашим токеном
 * (`MonoAcquiringService.confirmPaid`); не підтвердилось — лишається «чек на перевірку» для менеджера.
 */
import type { FastifyInstance } from "fastify";
import type { MonoAcquiringService, MonoWebhook } from "../../application/use-cases/payments/MonoAcquiringService.js";
import { makeLogger } from "../../shared/logger.js";
import { clientIp } from "../../shared/client-ip.js";

const log = makeLogger("mono-webhook");

type RawJson = { raw: Buffer; json: unknown };

export type MonoWebhookDeps = {
  mono: MonoAcquiringService;
  orders: { markReceipt(id: bigint, actor: string, payload?: Record<string, unknown>): Promise<unknown> };
  onPaid?: (p: { orderId: bigint; invoiceId: string; amountUah: number }) => Promise<void>;
  /** Рев'ю 18.12.2026: оплату інвойсу обробляємо рівно раз (Mono повторює вебхуки). false = вже оброблено. */
  claimOnce?: (invoiceId: string, orderId: bigint) => Promise<boolean>;
};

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
        setImmediate(() => void handlePaid(deps, w).catch((e) => log.warn({ err: String(e) }, "mono.webhook.handle_failed")));
      }
      return reply;
    });
  });
}

async function handlePaid(deps: MonoWebhookDeps, w: MonoWebhook): Promise<void> {
  const id = typeof w.reference === "string" && /^\d{1,18}$/.test(w.reference) ? BigInt(w.reference) : null;
  if (!id) return;
  const confirmed = await deps.mono.confirmPaid(w);
  if (confirmed.ok && deps.claimOnce && !(await deps.claimOnce(w.invoiceId, id))) {
    log.info({ orderId: String(id), invoiceId: w.invoiceId }, "mono.webhook.duplicate");
    return;
  }
  await deps.orders
    .markReceipt(id, "mono:acquiring", { invoiceId: w.invoiceId, amount: w.amount, via: "mono", confirmed: confirmed.ok })
    .catch((e) => log.warn({ orderId: String(id), err: String(e) }, "mono.webhook.receipt_failed"));
  if (!confirmed.ok) {
    log.warn({ orderId: String(id), invoiceId: w.invoiceId, reason: confirmed.reason }, "mono.webhook.unconfirmed");
    return;
  }
  await deps.onPaid?.({ orderId: id, invoiceId: w.invoiceId, amountUah: confirmed.amountUah }).catch((e) =>
    log.warn({ orderId: String(id), err: String(e) }, "mono.webhook.on_paid_failed"),
  );
  log.info({ orderId: String(id), invoiceId: w.invoiceId }, "mono.webhook.paid");
}
