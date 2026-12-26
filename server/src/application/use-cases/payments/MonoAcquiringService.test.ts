/**
 * Тест еквайрингу Mono (tsx-скрипт, без БД): створення інвойсу (форма запиту), перевірка підпису
 * вебхука (ECDSA P-256) і текст реквізитів із посиланням на оплату. Запуск: npx tsx <файл>.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { SecretBox } from "../../../infrastructure/security/SecretBox.js";
import { payLinkMessage } from "../../../domain/sales-playbook.js";
import { MonoAcquiringService } from "./MonoAcquiringService.js";

const box = new SecretBox(Buffer.alloc(32, 7), "generated");
const prismaWith = (token: string | null) =>
  ({
    setting: {
      findUnique: async () => (token == null ? null : { value: { box: box.encrypt(token) }, updatedAt: new Date(), updatedBy: "test" }),
    },
  }) as unknown as import("@prisma/client").PrismaClient;

async function testCreateInvoice(): Promise<void> {
  let seen: { url: string; init: RequestInit } | null = null;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen = { url: String(url), init };
    return { ok: true, json: async () => ({ invoiceId: "inv_1", pageUrl: "https://pay.mbnk.biz/inv_1" }) } as Response;
  }) as unknown as typeof fetch;

  const svc = new MonoAcquiringService(prismaWith("tok_live_1"), box, {
    fetch: fakeFetch,
    webhookUrl: () => "https://hub.example/webhooks/mono-acquiring",
  });
  const inv = await svc.createInvoice({ amountUah: 2999, reference: "123", destination: "Оплата замовлення StanSmay" });
  assert.ok(inv, "інвойс має створитися");
  assert.equal(inv!.pageUrl, "https://pay.mbnk.biz/inv_1");
  const req = seen as { url: string; init: RequestInit } | null; // TS не бачить присвоєння в замиканні
  assert.ok(req, "fetch мав викликатися");
  assert.match(req.url, /\/invoice\/create$/);
  assert.equal((req.init.headers as Record<string, string>)["X-Token"], "tok_live_1");
  const body = JSON.parse(String(req.init.body));
  assert.equal(body.amount, 299900, "сума у копійках");
  assert.equal(body.ccy, 980);
  assert.equal(body.merchantPaymInfo.reference, "123", "reference = id замовлення (для вебхука)");
  assert.equal(body.webHookUrl, "https://hub.example/webhooks/mono-acquiring");
  console.log("✅ mono: createInvoice форма запиту");
}

async function testDisabled(): Promise<void> {
  const svc = new MonoAcquiringService(prismaWith(null), box, { fetch: (async () => { throw new Error("не має викликатися"); }) as unknown as typeof fetch });
  assert.equal(await svc.enabled(), false);
  assert.equal(await svc.createInvoice({ amountUah: 100, reference: "1", destination: "x" }), null);
  console.log("✅ mono: без токена вимкнено, інвойс не створюється");
}

async function testInvoiceRetry(): Promise<void> {
  let n = 0;
  const flaky = (status: number, okAfter: number) => (async () => (++n > okAfter ? { ok: true, json: async () => ({ invoiceId: "i", pageUrl: "https://pay.mbnk.biz/i" }) } : { ok: false, status, text: async () => "" })) as unknown as typeof fetch;
  const o = { amountUah: 200, reference: "1", destination: "x" };
  assert.ok(await new MonoAcquiringService(prismaWith("tok"), box, { fetch: flaky(503, 1) }).createInvoice(o), "503, потім успіх → посилання є");
  assert.equal(n, 2);
  n = 0;
  assert.equal(await new MonoAcquiringService(prismaWith("tok"), box, { fetch: flaky(403, 1) }).createInvoice(o), null, "403 (токен) не повторюємо");
  assert.equal(n, 1);
  n = 0;
  assert.equal(await new MonoAcquiringService(prismaWith("tok"), box, { fetch: flaky(500, 9) }).createInvoice(o), null);
  assert.equal(n, 2, "не більше двох спроб");
  console.log("✅ mono: одна повторна спроба після збою банку");
}

async function testWebhookSignature(): Promise<void> {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const keyB64 = Buffer.from(pem).toString("base64");
  const fakeFetch = (async () => ({ ok: true, json: async () => ({ key: keyB64 }) }) as Response) as unknown as typeof fetch;
  const svc = new MonoAcquiringService(prismaWith("tok"), box, { fetch: fakeFetch });

  const raw = Buffer.from(JSON.stringify({ invoiceId: "inv_1", status: "success", amount: 299900, reference: "123" }));
  const sig = cryptoSign("sha256", raw, { key: privateKey, dsaEncoding: "der" }).toString("base64");

  assert.equal(await svc.verifyWebhook(raw, sig), true, "правильний підпис проходить");
  assert.equal(await svc.verifyWebhook(Buffer.from(raw.toString() + "x"), sig), false, "змінене тіло — підпис не сходиться");
  assert.equal(await svc.verifyWebhook(raw, undefined), false, "без підпису — відмова");
  console.log("✅ mono: перевірка підпису вебхука (ECDSA P-256)");
}

async function testConfirmPaid(): Promise<void> {
  // Аудит 18.12.2026: підписаний вебхук ≠ наш інвойс — звіряємо статус нашим токеном.
  const statusFetch = (status: Record<string, unknown> | null) =>
    (async (url: string) => {
      assert.match(String(url), /\/invoice\/status\?invoiceId=inv_7$/);
      return status ? ({ ok: true, json: async () => status } as Response) : ({ ok: false, json: async () => ({}) } as Response);
    }) as unknown as typeof fetch;
  const svc = (s: Record<string, unknown> | null) => new MonoAcquiringService(prismaWith("tok"), box, { fetch: statusFetch(s) });
  const hook = { invoiceId: "inv_7", status: "success", amount: 999_900, reference: "42" };
  const ok = await svc({ invoiceId: "inv_7", status: "success", amount: 20_000, ccy: 980, reference: "42" }).confirmPaid(hook);
  assert.deepEqual(ok, { ok: true, amountUah: 200 }, "сума — з відповіді Mono, не з тіла вебхука");
  assert.equal((await svc(null).confirmPaid(hook)).ok, false, "чужий інвойс (Mono відмовив нашому токену) — не зараховуємо");
  assert.equal((await svc({ status: "processing", amount: 20_000, reference: "42" }).confirmPaid(hook)).ok, false, "не success — ні");
  assert.equal((await svc({ status: "success", amount: 20_000, reference: "43" }).confirmPaid(hook)).ok, false, "інший reference — ні");
  assert.equal((await svc({ status: "success", amount: 20_000, ccy: 840, reference: "42" }).confirmPaid(hook)).ok, false, "не гривні — ні");
  const noTok = new MonoAcquiringService(prismaWith(null), box, { fetch: statusFetch(null) });
  assert.equal((await noTok.confirmPaid(hook)).ok, false, "без токена — ні");
  console.log("✅ mono: оплата зараховується лише після звірки статусу нашим токеном");
}

function testMessage(): void {
  // 18.12.2026 (власник): клієнту — лише посилання на оплату карткою, реквізити ФОП не надсилаються.
  const msg = payLinkMessage(2999, "https://pay.mbnk.biz/inv_1");
  assert.ok(msg.includes("https://pay.mbnk.biz/inv_1"), "є посилання");
  assert.ok(msg.includes("2999"), "є сума");
  assert.ok(msg.includes("Apple Pay"), "згадано Apple Pay");
  assert.ok(!/ФОП|IBAN|реквізит/i.test(msg), "без реквізитів ФОП");
  assert.ok(!/надішліть[^.]*чек/i.test(msg), "чек не просимо — банк повідомляє сам");
  console.log("✅ mono: повідомлення з посиланням на оплату (без реквізитів)");
}

async function main(): Promise<void> {
  await testCreateInvoice();
  await testDisabled();
  await testInvoiceRetry();
  await testWebhookSignature();
  await testConfirmPaid();
  testMessage();
  console.log("mono-acquiring: усі перевірки пройдено");
}

main().catch((e) => {
  console.error("❌ mono-acquiring:", e);
  process.exit(1);
});
