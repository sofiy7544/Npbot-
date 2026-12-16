/**
 * Тест еквайрингу Mono (tsx-скрипт, без БД): створення інвойсу (форма запиту), перевірка підпису
 * вебхука (ECDSA P-256) і текст реквізитів із посиланням на оплату. Запуск: npx tsx <файл>.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { SecretBox } from "../../../infrastructure/security/SecretBox.js";
import { requisitesMessage } from "../../../domain/sales-playbook.js";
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
  assert.ok(seen, "fetch мав викликатися");
  assert.match(seen!.url, /\/invoice\/create$/);
  assert.equal((seen!.init.headers as Record<string, string>)["X-Token"], "tok_live_1");
  const body = JSON.parse(String(seen!.init.body));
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

function testMessage(): void {
  const req = "ФОП Сміян Павло\nIBAN UA…";
  const withLink = requisitesMessage(req, 2999, "https://pay.mbnk.biz/inv_1");
  assert.ok(withLink.includes("https://pay.mbnk.biz/inv_1"), "є посилання");
  assert.ok(withLink.includes("2999"), "є сума");
  assert.ok(withLink.includes("Apple Pay"), "згадано Apple Pay");
  assert.ok(withLink.includes("IBAN UA…"), "реквізити лишаються запасним способом");
  const noLink = requisitesMessage(req, 2999, null);
  assert.ok(noLink.includes("Сума до сплати: 2999"), "без токена — звичайний текст");
  assert.ok(!noLink.includes("pay.mbnk.biz"), "без токена — без посилання");
  console.log("✅ mono: текст реквізитів із посиланням та без");
}

async function main(): Promise<void> {
  await testCreateInvoice();
  await testDisabled();
  await testWebhookSignature();
  testMessage();
  console.log("mono-acquiring: усі перевірки пройдено");
}

main().catch((e) => {
  console.error("❌ mono-acquiring:", e);
  process.exit(1);
});
