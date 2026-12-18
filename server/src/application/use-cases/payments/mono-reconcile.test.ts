/**
 * Аудит 19.12.2026 (tsx-скрипт, без БД): залишок до сплати (amountDueNow) і звірка оплат Mono, вебхук яких загубився.
 * Запуск: LOG_LEVEL=fatal npx tsx src/application/use-cases/payments/mono-reconcile.test.ts
 */
import assert from "node:assert/strict";
import { amountDueNow } from "../../../domain/miniapp.js";
import {
  MONO_RECONCILE,
  invoicesToReconcile,
  reconcileMonoInvoices,
  reconcileWebhook,
  type MonoInvoiceRecord,
  type MonoReconcileDeps,
  type MonoWebhook,
} from "./MonoAcquiringService.js";

function testAmountDueNow(): void {
  const cod = { paymentType: "COD" as const, total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false };
  assert.equal(amountDueNow(cod), 200, "наложка: передоплата 200");
  assert.equal(amountDueNow({ ...cod, prepaidAmount: 200 }), 0, "наложка: передоплату внесено — 0");
  assert.equal(amountDueNow({ ...cod, prepaidAmount: 50 }), 150, "наложка: внесено 50 — лишилось 150");
  assert.equal(amountDueNow({ ...cod, prepaidAmount: 1000 }), 0, "наложка: внесено більше — не менше 0");
  assert.equal(amountDueNow({ ...cod, prepayRequired: 0 }), 200, "стара наложка без prepayRequired — 200");
  assert.equal(amountDueNow({ ...cod, prepayRequired: 0, total: 150 }), 150, "стара наложка: не більше суми товарів");
  assert.equal(amountDueNow({ ...cod, isPaid: true }), 0, "оплачено — 0");

  const full = { paymentType: "PREPAID" as const, total: 2999, shippingCost: 0, prepaidAmount: 0, prepayRequired: 0, isPaid: false };
  assert.equal(amountDueNow(full), 2999, "повна оплата: уся сума");
  assert.equal(amountDueNow({ ...full, prepaidAmount: 1000 }), 1999, "повна оплата: мінус уже внесене");
  assert.equal(amountDueNow({ ...full, prepaidAmount: 2999 }), 0, "повна оплата: усе внесено — 0");
  assert.equal(amountDueNow({ ...full, prepaidAmount: 5000 }), 0, "повна оплата: не менше 0");
  assert.equal(amountDueNow({ ...full, paymentType: "ONLINE" as const, prepaidAmount: 999 }), 2000, "онлайн — так само, як повна оплата");
  assert.equal(amountDueNow({ ...full, isPaid: true }), 0, "оплачено — 0");
  console.log("✅ amountDueNow: лише залишок до сплати");
}

const NOW = Date.parse("2026-12-19T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000);
const rec = (invoiceId: string, orderId: number, minAgo: number): MonoInvoiceRecord => ({ invoiceId, orderId: BigInt(orderId), createdAt: ago(minAgo) });

function testPick(): void {
  const records = [
    rec("inv_fresh", 1, 1), // молодший за 2 хв — вебхук ще може прийти
    rec("inv_ok", 2, 30),
    rec("inv_ok", 2, 40), // той самий інвойс двічі — один раз
    rec("inv_done", 3, 30), // уже оброблений (mono.paid:inv_done)
    rec("inv_old", 4, 49 * 60), // старший за 48 год
    rec("bad id!", 5, 30), // сміття в payload
    rec("inv_ok2", 6, 47 * 60),
  ];
  const todo = invoicesToReconcile(records, new Set(["inv_done"]), NOW);
  assert.deepEqual(todo.map((r) => r.invoiceId), ["inv_ok", "inv_ok2"], "лише необроблені інвойси у вікні 2 хв … 48 год, без повторів");
  const many = Array.from({ length: 150 }, (_, i) => rec(`inv_${i}`, i + 1, 10 + i));
  assert.equal(invoicesToReconcile(many, new Set(), NOW).length, MONO_RECONCILE.maxPerRun, "не більше maxPerRun запитів до Mono за прохід");
  console.log("✅ mono-reconcile: вибір інвойсів для перевірки");
}

function testDecision(): void {
  const r = rec("inv_1", 42, 30);
  assert.equal(reconcileWebhook(r, null), null, "Mono не відповів — нічого");
  assert.equal(reconcileWebhook(r, { invoiceId: "inv_1", status: "processing", amount: 20000, reference: "42" }), null, "ще не оплачено — нічого");
  assert.equal(reconcileWebhook(r, { invoiceId: "inv_1", status: "expired", amount: 20000, reference: "42" }), null, "прострочено — нічого");
  assert.equal(reconcileWebhook(r, { invoiceId: "inv_1", status: "success", amount: 20000, reference: "43" }), null, "інше замовлення — нічого");
  const w = reconcileWebhook(r, { invoiceId: "inv_1", status: "success", amount: 20000, ccy: 980, reference: "42" });
  assert.deepEqual(w, { invoiceId: "inv_1", status: "success", amount: 20000, ccy: 980, reference: "42" }, "оплачено — «вебхук» для того самого шляху");
  console.log("✅ mono-reconcile: рішення за статусом Mono");
}

async function testRun(): Promise<void> {
  const statuses: Record<string, MonoWebhook> = {
    inv_paid: { invoiceId: "inv_paid", status: "success", amount: 20000, ccy: 980, reference: "7" },
    inv_wait: { invoiceId: "inv_wait", status: "created", amount: 20000, reference: "8" },
  };
  const claimedKeys = new Set<string>(["inv_old_done"]);
  const paid: Array<{ orderId: bigint; invoiceId: string; amountUah: number }> = [];
  const receipts: unknown[] = [];
  let statusCalls = 0;
  let enabled = true;
  const deps: MonoReconcileDeps = {
    mono: {
      enabled: async () => enabled,
      getStatus: async (id: string) => (statusCalls++, statuses[id] ?? null),
      confirmPaid: async (w: MonoWebhook) => {
        const s = statuses[w.invoiceId];
        return s?.status === "success" && s.reference === w.reference ? { ok: true as const, amountUah: Math.round(s.amount / 100) } : { ok: false as const, reason: "status" };
      },
    },
    orders: { markReceipt: async (_id, _a, p) => void receipts.push(p) },
    onPaid: async (p) => void paid.push(p),
    claimOnce: async (inv) => (claimedKeys.has(inv) ? false : (claimedKeys.add(inv), true)),
    recentInvoices: async () => [rec("inv_paid", 7, 30), rec("inv_wait", 8, 30), rec("inv_old_done", 9, 30)],
    claimed: async (ids) => new Set(ids.filter((id) => claimedKeys.has(id))),
  };

  const r1 = await reconcileMonoInvoices(deps, NOW);
  assert.deepEqual(r1, { checked: 2, paid: 1 }, "перевірено 2 необроблені інвойси, оплачений — 1");
  assert.equal(paid.length, 1, "оплата пройшла тим самим шляхом, що й вебхук (onPaid)");
  assert.equal(paid[0]!.orderId, 7n);
  assert.equal(paid[0]!.amountUah, 200, "сума — з відповіді Mono (копійки → грн)");
  assert.equal(receipts.length, 1, "«оплату отримано» — один раз");
  assert.ok(claimedKeys.has("inv_paid"), "інвойс позначено оброблений (mono.paid:<invoiceId>)");

  const r2 = await reconcileMonoInvoices(deps, NOW + 10 * 60_000);
  assert.deepEqual(r2, { checked: 1, paid: 0 }, "наступний прохід: оброблений інвойс не перепитуємо");
  assert.equal(paid.length, 1, "повтор звірки не зараховує оплату вдруге");

  // Вебхук прийшов якраз під час звірки: claimOnce уже зайнятий — onPaid не викликається вдруге.
  statuses.inv_race = { invoiceId: "inv_race", status: "success", amount: 30000, reference: "10" };
  const raceDeps: MonoReconcileDeps = { ...deps, recentInvoices: async () => [rec("inv_race", 10, 30)], claimed: async () => new Set() };
  claimedKeys.add("inv_race");
  await reconcileMonoInvoices(raceDeps, NOW);
  assert.equal(paid.length, 1, "інвойс уже взяв вебхук — звірка не дублює оплату");

  enabled = false;
  const before = statusCalls;
  assert.deepEqual(await reconcileMonoInvoices(deps, NOW), { checked: 0, paid: 0 }, "без токена Mono — нічого не робимо");
  assert.equal(statusCalls, before, "без токена Mono — жодного запиту до банку");
  console.log("✅ mono-reconcile: прохід звірки ідемпотентний і йде шляхом вебхука");
}

async function main(): Promise<void> {
  testAmountDueNow();
  testPick();
  testDecision();
  await testRun();
  console.log("mono-reconcile: усі перевірки пройдено");
}

main().catch((e) => {
  console.error("❌ mono-reconcile:", e);
  process.exit(1);
});
