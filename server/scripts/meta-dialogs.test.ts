/**
 * 18.12.2026 — діалоги Meta: ехо (відповіді менеджера в Instagram / Business Suite), коментарі під постами,
 * особисте у відповідь на коментар, відповідь менеджера до 7 днів (HUMAN_AGENT), зв'язок Instagram + Facebook
 * однієї людини за телефоном, прихід з реклами.
 * Потрібна локальна тестова БД (DATABASE_URL). Run: npx tsx scripts/meta-dialogs.test.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { createHmac } from "node:crypto";
import Fastify from "fastify";
import { PrismaClient, type Channel } from "@prisma/client";
import { parseMetaEvents } from "../src/infrastructure/meta/webhook.js";
import { MetaGraphSender } from "../src/infrastructure/meta/MetaGraphSender.js";
import { registerMetaWebhook, ECHO_DELAY_MS } from "../src/presentation/http/meta-routes.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { HandleIncomingMessageUseCase } from "../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { ChannelSender, ChannelTarget } from "../src/application/ports/channel-sender.js";
import { metaSendMode, phonesInText, commentThreadId } from "../src/domain/meta-threads.js";
import { ok as okR } from "../src/shared/result.js";
import type { AppConfig } from "../src/shared/config.js";

let passed = 0;
let failed = 0;
function ok(cond: boolean, label: string, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? ` — ${JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v))}` : ""}`);
  }
}

const RUN = `t${Date.now().toString(36)}`;
const prisma = new PrismaClient();

// ── Розбір вебхука ───────────────────────────────────────────
{
  const ev = parseMetaEvents({
    object: "instagram",
    entry: [{
      id: "IG_1", time: 1765500000,
      messaging: [
        { sender: { id: "IG_1" }, recipient: { id: "IGSID_9" }, timestamp: 1765500001000, message: { mid: "e1", text: "Так, є в наявності", is_echo: true } },
        { sender: { id: "IGSID_9" }, recipient: { id: "IG_1" }, timestamp: 1765500002000, message: { mid: "m1", text: "хочу", referral: { source: "ADS", type: "OPEN_THREAD", ad_id: "120200", ads_context_data: { ad_title: "Quencher" } } } },
      ],
      changes: [
        { field: "comments", value: { id: "c_2", parent_id: "c_1", text: "а ціна?", from: { id: "IGSID_7", username: "olya" }, media: { id: "MEDIA_1" } } },
      ],
    }],
  });
  ok(ev.echoes.length === 1 && ev.echoes[0]!.customerId === "IGSID_9" && ev.echoes[0]!.appId === null, "ехо Instagram: клієнт = recipient", ev.echoes);
  ok(ev.messages.length === 1 && ev.messages[0]!.referral?.adId === "120200" && ev.messages[0]!.referral?.adTitle === "Quencher", "прихід з реклами: id оголошення", ev.messages[0]);
  ok(ev.comments.length === 1 && ev.comments[0]!.rootId === "c_1" && ev.comments[0]!.fromName === "@olya" && ev.comments[0]!.postId === "MEDIA_1", "коментар Instagram: гілка за коментарем верхнього рівня", ev.comments);

  const fb = parseMetaEvents({
    object: "page",
    entry: [{
      id: "PAGE_1", time: 1765500000000,
      messaging: [{ sender: { id: "PAGE_1" }, recipient: { id: "PSID_1" }, timestamp: 1765500001000, message: { mid: "e2", text: "з CRM", is_echo: true, app_id: 555 } }],
      changes: [
        { field: "feed", value: { item: "comment", verb: "add", comment_id: "P_1_c9", post_id: "P_1", parent_id: "P_1", from: { id: "PSID_2", name: "Іра" }, message: "скільки коштує?", created_time: 1765500003 } },
        { field: "feed", value: { item: "reaction", verb: "add", post_id: "P_1", from: { id: "PSID_3" } } },
        { field: "feed", value: { item: "comment", verb: "remove", comment_id: "P_1_c8", post_id: "P_1", from: { id: "PSID_2" } } },
      ],
    }],
  });
  ok(fb.echoes[0]?.appId === "555", "ехо Facebook: app_id (наша відправка з CRM)");
  ok(fb.comments.length === 1 && fb.comments[0]!.rootId === "P_1_c9" && fb.comments[0]!.fromName === "Іра", "коментар Facebook верхнього рівня; лайки й видалення — пропускаємо", fb.comments);
}

// ── Чисті правила ────────────────────────────────────────────
{
  const now = new Date("2026-12-18T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000);
  ok(metaSendMode(ago(2), false, now) === "standard" && metaSendMode(ago(30), false, now) === "closed", "ІІ: лише 24 год");
  ok(metaSendMode(ago(30), true, now) === "human_agent" && metaSendMode(ago(24 * 8), true, now) === "closed", "менеджер: до 7 днів (HUMAN_AGENT)");
  ok(phonesInText("мій номер 067 123 45 67, або +38 (050) 765-43-21").join(",") === "+380671234567,+380507654321", "телефони з тексту", phonesInText("мій номер 067 123 45 67, або +38 (050) 765-43-21"));
  ok(phonesInText("замовлення 12345, сума 2999").length === 0, "числа без телефону — нічого");
}

// ── Відправка (Graph) ────────────────────────────────────────
{
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeFetch = (async (url: string | URL, init?: { body?: string }) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ id: "new_comment", message_id: "mid_x" }), { status: 200 });
  }) as unknown as typeof fetch;
  const s = new MetaGraphSender({ pageAccessToken: "T", pageId: "PAGE_1", graphVersion: "v21.0" }, fakeFetch);
  const r1 = await s.send({ channel: "INSTAGRAM", externalThreadId: commentThreadId("c_1") }, "Дякуємо!");
  ok(r1.ok && calls[0]!.url.endsWith("/c_1/replies") && calls[0]!.body.message === "Дякуємо!" && r1.value.externalId === "new_comment", "Instagram: публічна відповідь на коментар", calls[0]);
  await s.send({ channel: "FACEBOOK", externalThreadId: commentThreadId("P_1_c9") }, "Дякуємо!");
  ok(calls[1]!.url.endsWith("/P_1_c9/comments"), "Facebook: відповідь на коментар", calls[1]!.url);
  await s.send({ channel: "INSTAGRAM", externalThreadId: commentThreadId("c_1"), replyTo: "c_2", privateReply: true }, "Пишу в Direct");
  ok(calls[2]!.url.endsWith("/PAGE_1/messages") && (calls[2]!.body.recipient as { comment_id?: string }).comment_id === "c_2", "особисте у відповідь на коментар (recipient.comment_id)", calls[2]);
  await s.send({ channel: "INSTAGRAM", externalThreadId: "IGSID_9", humanAgent: true }, "Добрий день!");
  ok(calls[3]!.body.messaging_type === "MESSAGE_TAG" && calls[3]!.body.tag === "HUMAN_AGENT", "після 24 год — позначка HUMAN_AGENT", calls[3]!.body);
}

// ── Діалоги з базою ──────────────────────────────────────────
const sent: ChannelTarget[] = [];
let nextMid: string | null = "out_1";
const sender: ChannelSender = {
  isLive: () => true,
  async send(target) {
    sent.push(target);
    return okR({ externalId: nextMid === "auto" ? `mid_${RUN}_${sent.length}` : nextMid });
  },
};
const conversations = new ConversationService(prisma, sender);
const alerts: string[] = [];
const incoming = new HandleIncomingMessageUseCase({
  conversations,
  notifier: { conversationAlert: async (_c: unknown, text: string) => { alerts.push(text); } } as never,
  agent: null,
});

const IG = `IGSID_${RUN}`, FB = `PSID_${RUN}`, ROOT = `c_${RUN}`;
const D7 = String(Date.now() % 10_000_000).padStart(7, "0");
const PHONE = `+38067${D7}`;
const HUMAN = `067 ${D7.slice(0, 3)} ${D7.slice(3, 5)} ${D7.slice(5)}`;
let custId: bigint | null = null;
const ids: bigint[] = [];
try {
  // 1. Клієнт пише в Instagram, ІІ відповідає з CRM — ехо нашої ж відповіді не дублюється.
  await incoming.execute({ channel: "INSTAGRAM", externalThreadId: IG, externalId: `in1_${RUN}`, text: "Добрий день, є Quencher?" });
  let conv = await prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "INSTAGRAM", externalThreadId: IG } } });
  ids.push(conv.id);
  const r = await conversations.sendToCustomer(conv, "ai", "Так, є! Який колір?");
  ok(r.ok, "ІІ відповів");
  ok((await conversations.recordEcho({ channel: "INSTAGRAM", externalThreadId: IG, externalId: "out_1", text: "Так, є! Який колір?", author: "manager:instagram" })) === "duplicate", "ехо нашої відповіді (той самий mid) — не дублюється");
  nextMid = null; // Meta не повернула mid, а ехо прийшло — розпізнаємо за текстом
  await conversations.sendToCustomer(conv, "ai", "Чорний чи білий?");
  ok((await conversations.recordEcho({ channel: "INSTAGRAM", externalThreadId: IG, externalId: `echo_x_${RUN}`, text: "Чорний чи білий?", author: "manager:instagram" })) === "own", "ехо без mid — розпізнано як нашу відправку");
  nextMid = "auto";

  // 2. Менеджер відповів прямо в Instagram — пишемо в історію, ІІ вимикається.
  const rec = await conversations.recordEcho({ channel: "INSTAGRAM", externalThreadId: IG, externalId: `echo_m_${RUN}`, text: "Зараз уточню на складі 🙌", author: "manager:instagram" });
  conv = await prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } });
  const outs = await prisma.message.count({ where: { conversationId: conv.id, direction: "OUT" } });
  ok(rec === "recorded" && !conv.aiEnabled && conv.status === "WAITING" && outs === 3, "відповідь менеджера з Instagram — в історії, ІІ вимкнено", { rec, ai: conv.aiEnabled, outs });

  // 3. Телефон у повідомленні → прив'язка до клієнта; той самий номер у Facebook — «також пише».
  const cust = await prisma.customer.create({ data: { phone: PHONE, fullName: `Тест ${RUN}` } });
  custId = cust.id;
  await incoming.execute({ channel: "INSTAGRAM", externalThreadId: IG, externalId: `in2_${RUN}`, text: `мій номер ${HUMAN}` });
  await incoming.execute({ channel: "FACEBOOK", externalThreadId: FB, externalId: `in3_${RUN}`, text: `Це я з Instagram, ${PHONE}` });
  const fbConv = await prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "FACEBOOK", externalThreadId: FB } } });
  ids.push(fbConv.id);
  const view = (await conversations.get(fbConv.id)) as Extract<Awaited<ReturnType<typeof conversations.get>>, { disabled: false }> | null;
  ok(fbConv.customerId === cust.id && view!.related.some((x: { id: bigint }) => x.id === conv.id), "Instagram і Facebook однієї людини пов'язані за телефоном", { customer: String(fbConv.customerId), related: view?.related });

  // 4. Відповідь менеджера після 24 год — HUMAN_AGENT; ІІ — ні; після 7 днів — ніхто.
  await prisma.message.updateMany({ where: { conversationId: fbConv.id, direction: "IN" }, data: { createdAt: new Date(Date.now() - 30 * 3600_000) } });
  const aiLate = await conversations.sendToCustomer(fbConv, "ai", "нагадування");
  const mLate = await conversations.managerReply(fbConv.id, "Вибачте за паузу — відправили сьогодні", "manager:owner");
  ok(!aiLate.ok && mLate.ok && sent[sent.length - 1]!.humanAgent === true, "після 24 год: ІІ не пише, менеджер — з HUMAN_AGENT", { ai: !aiLate.ok, m: mLate.ok, last: sent[sent.length - 1] });
  ok(((await conversations.get(fbConv.id)) as { humanAgent?: boolean } | null)?.humanAgent === true, "CRM показує «живий менеджер»");
  await prisma.message.updateMany({ where: { conversationId: fbConv.id, direction: "IN" }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
  const m8 = await conversations.managerReply(fbConv.id, "ще раз", "manager:owner");
  ok(!m8.ok && m8.error.code === "channel.window_closed", "після 7 днів — Meta не дозволяє", m8.ok ? null : m8.error.message);

  // 5. Коментар під постом → гілка без ІІ, сповіщення; ІІ не відповідає публічно; менеджер — так.
  const r5 = await incoming.comment({ channel: "INSTAGRAM", externalThreadId: commentThreadId(ROOT), externalId: ROOT, text: "А ціна яка?", title: "💬 @olya", meta: { comment: true, commentId: ROOT } });
  const cc = await prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "INSTAGRAM", externalThreadId: commentThreadId(ROOT) } } });
  ids.push(cc.id);
  ok(r5 === "recorded" && !cc.aiEnabled && alerts.some((a) => /Новий коментар/.test(a)), "коментар — у «Діалогах», ІІ вимкнено, менеджерам сповіщення");
  ok((await incoming.comment({ channel: "INSTAGRAM", externalThreadId: commentThreadId(ROOT), externalId: ROOT, text: "А ціна яка?" })) === "duplicate", "повтор вебхука коментаря — не дублюється");
  const aiPub = await conversations.sendToCustomer(cc, "ai", "1500 грн");
  ok(!aiPub.ok && aiPub.error.code === "channel.approval_required", "ІІ публічно на коментар не відповідає");
  const pub = await conversations.managerReply(cc.id, "Дякуємо! Написали вам у Direct 💛", "manager:owner");
  const t5 = sent[sent.length - 1]!;
  ok(pub.ok && t5.externalThreadId === commentThreadId(ROOT) && t5.replyTo === ROOT && !t5.privateReply, "менеджер відповідає під коментарем", t5);
  const priv = await conversations.managerReply(cc.id, "Ціна 1500 грн, оформимо?", "manager:owner", { privateReply: true });
  const t6 = sent[sent.length - 1]!;
  ok(priv.ok && t6.privateReply === true && t6.replyTo === ROOT, "«Відповісти в особисті» на коментар", t6);
  // Наша ж відповідь повернулася вебхуком як коментар від нашого акаунта — не дублюється.
  const cmId = pub.ok ? pub.value[0]!.externalId! : "";
  ok((await conversations.recordEcho({ channel: "INSTAGRAM", externalThreadId: commentThreadId(ROOT), externalId: cmId, text: "Дякуємо! Написали вам у Direct 💛", author: "manager:instagram" })) === "duplicate", "наша відповідь на коментар (вебхук) — не дублюється");

  // 6. HTTP: ехо від нашого застосунку відсіюється, від менеджера — записується (із затримкою); коментар — у гілку.
  const SECRET = "s3cret";
  const cfg = { META_APP_SECRET: SECRET, META_VERIFY_TOKEN: "v", META_PAGE_ID: "PAGE_1", META_IG_USER_ID: "IG_1", META_APP_ID: "555" } as unknown as AppConfig;
  const got: { echo: string[]; comment: string[]; msg: string[] } = { echo: [], comment: [], msg: [] };
  const fakeIncoming = {
    execute: async (i: { text: string }) => { got.msg.push(i.text); return { status: "duplicate" }; },
    echo: async (i: { text: string }) => { got.echo.push(i.text); return "recorded"; },
    comment: async (i: { text: string }) => { got.comment.push(i.text); return "recorded"; },
  };
  const app = Fastify();
  await registerMetaWebhook(app, { cfg, incoming: fakeIncoming as never });
  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    return app.inject({ method: "POST", url: "/webhooks/meta", payload: body, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex") } });
  };
  await post({ object: "page", entry: [{ id: "PAGE_1", time: Date.now(), messaging: [
    { sender: { id: "PAGE_1" }, recipient: { id: "PSID_1" }, timestamp: Date.now(), message: { mid: "a", text: "з CRM", is_echo: true, app_id: 555 } },
    { sender: { id: "PAGE_1" }, recipient: { id: "PSID_1" }, timestamp: Date.now(), message: { mid: "b", text: "з Business Suite", is_echo: true, app_id: 263902037430900 } },
  ], changes: [{ field: "feed", value: { item: "comment", verb: "add", comment_id: "P_c1", post_id: "P", parent_id: "P", from: { id: "PSID_5", name: "Іра" }, message: "ціна?" } }] }] });
  await new Promise((res) => setTimeout(res, ECHO_DELAY_MS + 500));
  ok(got.echo.join("|") === "з Business Suite", "вебхук: ехо нашого застосунку відсіяно, відповідь з Business Suite — записано", got.echo);
  ok(got.comment.join("|") === "ціна?" && got.msg.length === 0, "вебхук: коментар — у гілку коментарів", got);
  await app.close();
} finally {
  await prisma.message.deleteMany({ where: { conversationId: { in: ids } } });
  await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
  if (custId) await prisma.customer.deleteMany({ where: { id: custId } });
  await prisma.$disconnect();
}

const channelOk: Channel = "INSTAGRAM";
void channelOk;
console.log(`${failed === 0 ? "✅" : "❌"} meta-dialogs: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
