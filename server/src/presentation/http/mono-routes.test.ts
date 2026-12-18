/**
 * Вебхук Mono (tsx-скрипт, без БД): звірка статусу перед зарахуванням і «рівно раз» на інвойс.
 * Запуск: npx tsx src/presentation/http/mono-routes.test.ts
 */
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerMonoWebhook, type MonoWebhookDeps } from "./mono-routes.js";
import type { MonoAcquiringService, MonoWebhook } from "../../application/use-cases/payments/MonoAcquiringService.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(confirm: { ok: true; amountUah: number } | { ok: false; reason: string }, deliveries: number) {
  const receipts: unknown[] = [];
  const paid: Array<{ orderId: bigint; amountUah: number }> = [];
  const claimed = new Set<string>();
  const mono = {
    verifyWebhook: async () => true,
    confirmPaid: async (_w: MonoWebhook) => confirm,
  } as unknown as MonoAcquiringService;
  const deps: MonoWebhookDeps = {
    mono,
    orders: { markReceipt: async (_id, _a, p) => void receipts.push(p) },
    onPaid: async (p) => void paid.push(p),
    claimOnce: async (inv) => (claimed.has(inv) ? false : (claimed.add(inv), true)),
  };
  const app = Fastify();
  await registerMonoWebhook(app, deps);
  for (let i = 0; i < deliveries; i++) {
    const r = await app.inject({
      method: "POST",
      url: "/webhooks/mono-acquiring",
      headers: { "content-type": "application/json", "x-sign": "x" },
      payload: JSON.stringify({ invoiceId: "inv_1", status: "success", amount: 999_900, reference: "42" }),
    });
    assert.equal(r.statusCode, 200);
  }
  await wait(50);
  await app.close();
  return { receipts, paid };
}

async function main(): Promise<void> {
  const a = await run({ ok: true, amountUah: 200 }, 3);
  assert.equal(a.paid.length, 1, "Mono повторив вебхук тричі — оплата зарахована один раз");
  assert.equal(a.paid[0]!.amountUah, 200, "сума — підтверджена Mono, а не з тіла вебхука (9999)");
  assert.equal(a.receipts.length, 1, "«оплату отримано» — теж один раз");
  console.log("✅ mono-webhook: повтори вебхука не дублюють оплату");

  const b = await run({ ok: false, reason: "status_unavailable" }, 1);
  assert.equal(b.paid.length, 0, "статус не підтвердився нашим токеном — не зараховуємо");
  assert.equal(b.receipts.length, 1, "але менеджер бачить «чек на перевірку»");
  console.log("✅ mono-webhook: непідтверджений вебхук → лише перевірка менеджером");
  console.log("mono-webhook: усі перевірки пройдено");
}

main().catch((e) => {
  console.error("❌ mono-webhook:", e);
  process.exit(1);
});
