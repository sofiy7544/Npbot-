/**
 * Етап 2 — Meta: підпис вебхука, розбір подій Messenger / Instagram, HTTP-маршрут, відправка.
 * Без мережі й без БД. Run: npx tsx src/infrastructure/meta/meta.test.ts
 */
import { createHmac } from "node:crypto";
import Fastify from "fastify";
import { verifySignature, parseMetaWebhook } from "./webhook.js";
import { MetaGraphSender } from "./MetaGraphSender.js";
import { registerMetaWebhook } from "../../presentation/http/meta-routes.js";
import { splitMessage, MAX_MESSAGE_LEN } from "../../application/ports/channel-sender.js";
import { outsideWindow } from "../../application/use-cases/conversations/ConversationService.js";
import { shippingCost, codFee } from "../../domain/shop-rules.js";
import type { AppConfig } from "../../shared/config.js";
import type { HandleIncomingMessageUseCase } from "../../application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { IncomingInput } from "../../application/use-cases/conversations/ConversationService.js";

let passed = 0;
let failed = 0;
function ok(cond: boolean, label: string, detail?: unknown) {
  if (cond) passed++;
  else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}

const SECRET = "test-app-secret";
const sign = (body: string, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

// ── Підпис ───────────────────────────────────────────────────
{
  const body = Buffer.from('{"object":"page","entry":[]}');
  ok(verifySignature(body, sign(body.toString()), SECRET), "valid signature accepted");
  ok(verifySignature(body, sign(body.toString()).toUpperCase().replace("SHA256=", "sha256="), SECRET), "hex case-insensitive");
  ok(!verifySignature(Buffer.from('{"object":"page","entry":[1]}'), sign(body.toString()), SECRET), "tampered body rejected");
  ok(!verifySignature(body, sign(body.toString(), "other"), SECRET), "wrong secret rejected");
  ok(!verifySignature(body, undefined, SECRET), "missing header rejected");
  ok(!verifySignature(body, "sha1=" + "a".repeat(40), SECRET), "sha1 header rejected");
  ok(!verifySignature(body, "sha256=abc", SECRET), "short digest rejected");
  ok(!verifySignature(body, sign(body.toString()), ""), "no app secret → reject everything");
}

// ── Розбір: Messenger ────────────────────────────────────────
const messenger = {
  object: "page",
  entry: [
    {
      id: "PAGE_1",
      time: 1765500000000,
      messaging: [
        { sender: { id: "PSID_1" }, recipient: { id: "PAGE_1" }, timestamp: 1765500000000, message: { mid: "m_1", text: "Добрий день! Є Quencher рожевий?" } },
        { sender: { id: "PAGE_1" }, recipient: { id: "PSID_1" }, timestamp: 1765500001000, message: { mid: "m_2", text: "echo", is_echo: true } },
        { sender: { id: "PSID_1" }, recipient: { id: "PAGE_1" }, timestamp: 1765500002000, read: { watermark: 1 } },
        { sender: { id: "PSID_1" }, recipient: { id: "PAGE_1" }, timestamp: 1765500003000, delivery: { mids: ["m_9"] } },
        { sender: { id: "PSID_1" }, recipient: { id: "PAGE_1" }, timestamp: 1765500004000, message: { mid: "m_3", attachments: [{ type: "image" }] } },
        { sender: { id: "PSID_2" }, recipient: { id: "PAGE_1" }, timestamp: 1765500005000, postback: { title: "Почати", payload: "GET_STARTED" } },
      ],
    },
  ],
};
{
  const r = parseMetaWebhook(messenger);
  ok(r.length === 3, "messenger: text + attachment + postback; echo/read/delivery skipped", r.length);
  ok(r[0]?.channel === "FACEBOOK" && r[0].senderId === "PSID_1" && r[0].externalId === "m_1", "messenger: channel, sender, mid");
  ok(r[0]?.text === "Добрий день! Є Quencher рожевий?", "messenger: text kept");
  ok(r[0]?.timestamp.getTime() === 1765500000000, "messenger: timestamp");
  ok(r[1]?.text === "[вкладення: image]" && r[1].hasAttachments, "messenger: attachment placeholder");
  ok(r[2]?.text === "Почати" && r[2].senderId === "PSID_2", "messenger: postback → button title");
}

// ── Розбір: Instagram ────────────────────────────────────────
const instagram = {
  object: "instagram",
  entry: [
    {
      id: "IG_1",
      time: 1765500000000,
      messaging: [
        { sender: { id: "IGSID_1" }, recipient: { id: "IG_1" }, timestamp: 1765500010000, message: { mid: "ig_m_1", text: "Скільки коштує ProTour?" } },
        { sender: { id: "IG_1" }, recipient: { id: "IGSID_1" }, timestamp: 1765500011000, message: { mid: "ig_m_2", text: "наша відповідь", is_echo: true } },
        { sender: { id: "IGSID_1" }, recipient: { id: "IG_1" }, timestamp: 1765500012000, message: { mid: "ig_m_3", is_deleted: true } },
        { sender: { id: "IGSID_1" }, recipient: { id: "IG_1" }, timestamp: 1765500013000, read: { mid: "ig_m_2" } },
      ],
    },
  ],
};
{
  const r = parseMetaWebhook(instagram);
  ok(r.length === 1, "instagram: only the customer text", r.length);
  ok(r[0]?.channel === "INSTAGRAM" && r[0].senderId === "IGSID_1" && r[0].recipientId === "IG_1", "instagram: ids");
  ok(r[0]?.text === "Скільки коштує ProTour?", "instagram: text");
  ok(parseMetaWebhook({ object: "whatsapp_business_account", entry: [] }).length === 0, "unknown object ignored");
  ok(parseMetaWebhook(null).length === 0 && parseMetaWebhook("x").length === 0, "garbage ignored");
}

// ── Дрібні правила ───────────────────────────────────────────
{
  const long = Array.from({ length: 30 }, (_, i) => `Речення номер ${i} про термос Stanley.`).join(" ");
  const parts = splitMessage(long, MAX_MESSAGE_LEN.INSTAGRAM / 4);
  ok(parts.length > 1 && parts.every((p) => p.length <= 250), "splitMessage respects limit", parts.map((p) => p.length));
  ok(parts.join(" ").replace(/\s+/g, " ") === long, "splitMessage keeps all text");
  ok(splitMessage("коротко", 100).length === 1, "short text not split");

  const now = new Date("2026-12-12T12:00:00Z");
  ok(!outsideWindow("INSTAGRAM", new Date("2026-12-11T13:00:00Z"), now), "IG 23h → window open");
  ok(outsideWindow("FACEBOOK", new Date("2026-12-11T11:00:00Z"), now), "FB 25h → window closed");
  ok(!outsideWindow("TELEGRAM", new Date("2026-01-01T00:00:00Z"), now), "Telegram has no window");

  // Етап 10: доставку оплачує покупець за тарифами НП (не в сумі); комісію НП за наложку — теж покупець на пошті.
  ok(shippingCost("NP_BRANCH", 2200) === 0 && shippingCost("NP_COURIER", 2200) === 0, "shipping cost — за тарифами НП, не в сумі");
  ok(shippingCost("NP_POSTOMAT", 5000) === 0, "no 'free from 5000' rule — always 0 in total");
  ok(codFee("COD") === 0 && codFee("PREPAID") === 0, "COD fee — НП бере на пошті, не в сумі замовлення");
}

// ── HTTP: GET verify + POST з підписом ───────────────────────
async function httpTests() {
  const received: IncomingInput[] = [];
  const incoming = {
    execute: async (i: IncomingInput) => {
      received.push(i);
      return { status: "manager", conversationId: 1n };
    },
  } as unknown as HandleIncomingMessageUseCase;
  const cfg = { META_VERIFY_TOKEN: "verify-me", META_APP_SECRET: SECRET, META_PAGE_ID: "PAGE_1", META_IG_USER_ID: "IG_1" } as AppConfig;
  const app = Fastify();
  await registerMetaWebhook(app, { cfg, incoming });
  // Інші маршрути сервера мусять і далі отримувати звичайний JSON.
  app.post("/other", async (req) => ({ got: req.body }));

  const v = await app.inject({ method: "GET", url: "/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345" });
  ok(v.statusCode === 200 && v.body === "12345", "GET verify echoes challenge", v.body);
  const bad = await app.inject({ method: "GET", url: "/webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1" });
  ok(bad.statusCode === 403, "GET verify wrong token → 403");

  const body = JSON.stringify(instagram);
  const unsigned = await app.inject({ method: "POST", url: "/webhooks/meta", payload: body, headers: { "content-type": "application/json" } });
  ok(unsigned.statusCode === 401, "POST without signature → 401");
  const forged = await app.inject({ method: "POST", url: "/webhooks/meta", payload: body, headers: { "content-type": "application/json", "x-hub-signature-256": sign(body, "attacker") } });
  ok(forged.statusCode === 401, "POST forged signature → 401");
  ok(received.length === 0, "nothing processed from unsigned requests");

  const good = await app.inject({ method: "POST", url: "/webhooks/meta", payload: body, headers: { "content-type": "application/json", "x-hub-signature-256": sign(body) } });
  ok(good.statusCode === 200, "POST signed → 200");
  await new Promise((r) => setTimeout(r, 20));
  ok(received.length === 1 && received[0]?.externalThreadId === "IGSID_1" && received[0]?.externalId === "ig_m_1", "signed event processed async", received);

  const other = await app.inject({ method: "POST", url: "/other", payload: { a: 1 } });
  ok(other.statusCode === 200 && other.json().got?.a === 1, "raw-body parser is scoped to the webhook");

  const off = Fastify();
  await registerMetaWebhook(off, { cfg: { ...cfg, META_APP_SECRET: "", META_VERIFY_TOKEN: "" } as AppConfig, incoming });
  const offRes = await off.inject({ method: "POST", url: "/webhooks/meta", payload: body, headers: { "content-type": "application/json" } });
  ok(offRes.statusCode === 503, "no META_APP_SECRET → 503");
  await app.close();
  await off.close();
}

// ── Відправка через Graph API (підмінений fetch) ─────────────
async function senderTests() {
  const reqs: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    reqs.push({ url, init });
    if (JSON.parse(String(init.body)).recipient.id === "blocked") {
      return new Response(JSON.stringify({ error: { message: "outside window", code: 10, error_subcode: 2018278 } }), { status: 400 });
    }
    return new Response(JSON.stringify({ recipient_id: "IGSID_1", message_id: "out_1" }), { status: 200 });
  }) as unknown as typeof fetch;
  const s = new MetaGraphSender({ pageAccessToken: "TOKEN", pageId: "PAGE_1", graphVersion: "v21.0" }, fakeFetch);
  ok(s.isLive("INSTAGRAM") && s.isLive("FACEBOOK") && !s.isLive("TELEGRAM"), "sender live for Meta channels only");
  const r = await s.send({ channel: "INSTAGRAM", externalThreadId: "IGSID_1" }, "Вітаємо!");
  ok(r.ok && r.value.externalId === "out_1", "send ok → message_id", r);
  ok(reqs[0]?.url === "https://graph.facebook.com/v21.0/PAGE_1/messages", "send URL", reqs[0]?.url);
  const sentBody = JSON.parse(String(reqs[0]?.init.body));
  ok(sentBody.recipient.id === "IGSID_1" && sentBody.message.text === "Вітаємо!" && sentBody.messaging_type === "RESPONSE", "send body");
  ok((reqs[0]?.init.headers as Record<string, string>).authorization === "Bearer TOKEN", "token in header, not URL");
  const e = await s.send({ channel: "FACEBOOK", externalThreadId: "blocked" }, "x");
  ok(!e.ok && e.error.code === "channel.send_failed", "Graph error → channel.send_failed");
  ok(!new MetaGraphSender({ pageAccessToken: "", pageId: "", graphVersion: "v21.0" }).isLive("INSTAGRAM"), "no token → not live (mock)");
}

await httpTests();
await senderTests();
console.log(`${failed === 0 ? "✅" : "❌"} meta: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
