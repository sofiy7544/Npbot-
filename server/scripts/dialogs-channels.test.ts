/**
 * 18.12.2026: «Діалоги» — лише увімкнені канали (налаштування dialogs.channels, типово ["TELEGRAM"]).
 * Усі дані вигадані (імена «Тест …», id з префіксом run-id). Потрібні Postgres (DATABASE_URL) і Redis (REDIS_URL).
 * Запуск: npm run test:dialogs
 *
 * Перевіряє (варіант «А» — тихо зберігати):
 *  - типово лише Telegram; зміна каналів пишеться в журнал (AuditLog);
 *  - список і лічильники (значок, «Потрібна дія», щоденний звіт) — лише Telegram;
 *  - вхідне з Instagram: збережено, ШІ не викликано, сповіщень немає, нічого не надіслано;
 *  - діалог вимкненого каналу: «канал вимкнено», без історії; відправка туди (ШІ, менеджер) — відмова;
 *  - коментар під постом вимкненого каналу — без сповіщення; нове ручне звернення — відмова;
 *  - Threads вимкнено: авто-відповідь не йде, threadsReplies.auto не змінюється;
 *  - Telegram: ШІ відповідає, нагадування йде; з вимкненим Telegram нагадування немає;
 *  - канал увімкнули назад: усе видно, дані цілі, ШІ знову відповідає, авто-відповідь Threads іде.
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import type { Conversation } from "@prisma/client";
import { getPrisma, closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { MockChannelSender } from "../src/infrastructure/channels/senders.js";
import { ConversationService, THREADS_AUTO_AUTHOR } from "../src/application/use-cases/conversations/ConversationService.js";
import { HandleIncomingMessageUseCase } from "../src/application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { FollowUpService, FOLLOW_UP_AUTHOR } from "../src/application/use-cases/conversations/FollowUpService.js";
import type { SalesAgent } from "../src/application/use-cases/conversations/SalesAgent.js";
import { SettingsService, SETTINGS_DEFAULTS } from "../src/application/use-cases/admin/SettingsService.js";
import { DashboardService } from "../src/application/use-cases/admin/DashboardService.js";
import { DailyReportService } from "../src/application/use-cases/admin/DailyReportService.js";
import { SocialService, SocialError } from "../src/application/use-cases/social/SocialService.js";
import { ThreadsAutoReply, AUTO_NEXT_KEY } from "../src/application/use-cases/threads/ThreadsAutoReply.js";
import type { ThreadsService } from "../src/application/use-cases/threads/ThreadsService.js";
import type { OrderNotifier, ConversationRef } from "../src/application/ports/notifier.js";
import { kyivDate } from "../src/shared/kyiv-time.js";

let passed = 0;
let failed = 0;
function ok(cond: boolean, label: string, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? `\n   ${JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 600)}` : ""}`);
  }
}

const prisma = getPrisma();
const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", { maxRetriesPerRequest: 2, lazyConnect: false });
const run = `dlgch-${randomUUID().slice(0, 8)}`;
const settings = new SettingsService(prisma);
const channels = () => settings.get("dialogs.channels");
const sender = new MockChannelSender();
const alerts: Array<{ conv: ConversationRef; text: string }> = [];
const notifier: OrderNotifier = { async orderCreated() {}, async orderUpdate() {}, async conversationAlert(conv, text) { alerts.push({ conv, text }); } };

// Заглушка ШІ-продавця: рахує виклики й відповідає через ConversationService (як справжній).
const agentCalls: bigint[] = [];
// eslint-disable-next-line prefer-const
let auto: ThreadsAutoReply;
const conversations = new ConversationService(prisma, sender, () => auto, channels);
const agent = {
  async reply(id: bigint) {
    agentCalls.push(id);
    const conv = (await conversations.getConversation(id))!;
    const r = await conversations.sendToCustomer(conv, "ai", "Вітаємо! Чим допомогти? 🤍");
    return { kind: r.ok ? "replied" : "failed", handedOff: false };
  },
} as unknown as SalesAgent;

// Заглушка Threads для авто-відповідей: «наш пост», підключено.
const threadsStub = {
  connected: true,
  isOwnMedia: async (id: string) => id === `${run}-post`,
  profileUsername: () => "stansmay_test_shop",
  catalogPrices: () => [],
} as unknown as ThreadsService;
auto = new ThreadsAutoReply({ prisma, redis, settings, threads: threadsStub, conversations: () => conversations });
const incoming = new HandleIncomingMessageUseCase({ conversations, notifier, agent: () => agent, aiEnabled: async () => true, notifyEveryMessage: async () => true });

async function setChannels(list: string[]) {
  await settings.update({ "dialogs.channels": list as never }, "test:owner");
}

async function main() {
  const savedRow = await prisma.setting.findUnique({ where: { key: "dialogs.channels" } });
  const savedAuto = await prisma.setting.findUnique({ where: { key: "threadsReplies.auto" } });
  await prisma.setting.deleteMany({ where: { key: "dialogs.channels" } });
  await settings.update({ "threadsReplies.auto": true }, "test:owner");

  try {
    console.log("\n— Налаштування");
    ok(JSON.stringify(SETTINGS_DEFAULTS["dialogs.channels"]) === '["TELEGRAM"]', "типово увімкнено лише Telegram");
    ok((await channels()).join() === "TELEGRAM", "без запису в базі — лише Telegram");

    // ── Дані: Telegram і Instagram (вигадані), обидва з непрочитаними ──
    const tg = await conversations.ensure("TELEGRAM", `${run}-tg`, "Тест Телеграм");
    const ig = await conversations.ensure("INSTAGRAM", `${run}-ig`, "Тест Інстаграм");
    await prisma.conversation.update({ where: { id: ig.id }, data: { unreadCount: 2 } });
    await prisma.message.create({ data: { conversationId: ig.id, direction: "IN", author: "customer", text: "Тест: старе повідомлення в Instagram" } });

    console.log("\n— Вхідне з Instagram, канал вимкнено");
    const sentBefore = sender.sent.length;
    const r1 = await incoming.execute({ channel: "INSTAGRAM", externalThreadId: `${run}-ig`, externalId: `${run}-ig-m1`, text: "Тест: скільки коштує 40oz?" });
    ok(r1.status === "disabled", "результат — «канал вимкнено»", r1);
    ok(agentCalls.length === 0, "ШІ не викликано");
    ok(alerts.length === 0, "сповіщень менеджерам немає", alerts);
    ok(sender.sent.length === sentBefore, "клієнту нічого не надіслано (навіть «передали менеджеру»)");
    const igMsgs = await prisma.message.count({ where: { conversationId: ig.id } });
    ok(igMsgs === 2, "повідомлення тихо збережено (історія на місці)", igMsgs);

    console.log("\n— Коментар під постом Instagram і ручне звернення");
    const cr = await incoming.comment({ channel: "INSTAGRAM", externalThreadId: `comment:${run}-c1`, externalId: `${run}-c1`, text: "Тест: гарний колір" });
    ok(cr === "recorded" && alerts.length === 0, "коментар збережено без сповіщення", { cr, alerts: alerts.length });
    const social = new SocialService({ prisma, cards: async () => [], channels });
    const si = await social.intake({ platform: "INSTAGRAM", kind: "dm", handle: `${run}_user`, text: "Тест", customer: "none" }, "test").then(() => null, (e: unknown) => e);
    ok(si instanceof SocialError && si.code === "disabled", "нове ручне звернення в Instagram — відмова «канал вимкнено»", String(si));

    console.log("\n— Список і лічильники — лише Telegram");
    const list = await conversations.list({ pageSize: 200 });
    ok(list.items.every((c) => c.channel === "TELEGRAM"), "у списку лише Telegram", list.items.map((c) => c.channel));
    ok(list.items.some((c) => c.id === tg.id) && !list.items.some((c) => c.id === ig.id), "наш Telegram видно, Instagram — ні");
    ok((await conversations.list({ channel: "INSTAGRAM" })).items.length === 0, "фільтр «Instagram» — порожньо");
    const tgUnread = (await prisma.conversation.aggregate({ _sum: { unreadCount: true }, where: { channel: "TELEGRAM" } }))._sum.unreadCount ?? 0;
    ok((await conversations.unreadTotal()) === tgUnread, "значок непрочитаних = лише Telegram", { badge: await conversations.unreadTotal(), tgUnread });
    const tgUnreadDialogs = await prisma.conversation.count({ where: { channel: "TELEGRAM", unreadCount: { gt: 0 }, status: { not: "CLOSED" } } });
    const dash = await new DashboardService(prisma, channels).overview();
    ok(dash.attention.unreadDialogs === tgUnreadDialogs, "«Потрібна дія» → непрочитані діалоги лише Telegram", { got: dash.attention.unreadDialogs, tgUnreadDialogs });
    ok((dash.recentDialogs as Array<{ channel: string }>).every((d) => d.channel === "TELEGRAM"), "«Нові повідомлення» на головній — лише Telegram");
    const report = await new DailyReportService({ prisma, dm: () => null, enabled: async () => true, dialogChannels: channels }).collect(kyivDate(new Date()), new Date());
    ok(report.attention.unreadDialogs === tgUnreadDialogs, "щоденний звіт — непрочитані лише Telegram", { got: report.attention.unreadDialogs, tgUnreadDialogs });

    console.log("\n— Діалог вимкненого каналу за прямим посиланням");
    const g = await conversations.get(ig.id);
    ok(!!g && g.disabled === true && !("messages" in g), "«канал вимкнено», історія не віддається", g);
    const sendAi = await conversations.sendToCustomer(ig, "ai", "Тест");
    const sendMgr = await conversations.managerReply(ig.id, "Тест від менеджера", "manager:owner");
    ok(!sendAi.ok && sendAi.error.code === "channel.disabled", "ШІ не може писати у вимкнений канал");
    ok(!sendMgr.ok && sendMgr.error.code === "channel.disabled", "менеджер з CRM теж (канал вимкнено)");

    console.log("\n— Telegram працює як раніше");
    const r2 = await incoming.execute({ channel: "TELEGRAM", externalThreadId: `${run}-tg`, externalId: `${run}-tg-m1`, text: "Тест: хочу Quencher" });
    if (r2.status === "ai") await r2.done;
    ok(r2.status === "ai" && agentCalls.length === 1, "ШІ відповідає в Telegram", r2.status);
    ok(sender.sent.some((s) => s.target.channel === "TELEGRAM" && s.target.externalThreadId === `${run}-tg`), "відповідь пішла в Telegram");

    console.log("\n— Фото від менеджера в діалозі (Telegram)");
    const imgUrl = "https://hub.example.com/media/lib/1.jpg?k=testsig";
    const imgN = sender.images.length;
    const sendImg = await conversations.managerImage(tg.id, imgUrl, "manager:owner", "Дивіться колір");
    ok(sendImg.ok, "фото надіслано менеджером", sendImg.ok ? "" : sendImg.error);
    ok(
      sender.images.length === imgN + 1 &&
        sender.images.some((i) => i.target.channel === "TELEGRAM" && i.target.externalThreadId === `${run}-tg` && i.url === imgUrl),
      "фото пішло в Telegram з тим самим URL",
      sender.images,
    );
    const savedImg = sendImg.ok ? await prisma.message.findUnique({ where: { id: sendImg.value.id } }) : null;
    ok(
      !!savedImg && savedImg.direction === "OUT" && !!(savedImg.meta as { image?: string } | null)?.image,
      "фото збережено як вихідне повідомлення з meta.image",
      savedImg?.meta,
    );

    // Нагадування: окремий Telegram-діалог, ми писали останніми 25 год тому, 12:00 за Києвом.
    const now = new Date("2026-12-18T10:00:00Z");
    const fu = await prisma.conversation.create({
      data: { channel: "TELEGRAM", externalThreadId: `${run}-fu`, title: "Тест Нагадування", funnelStage: "form", lastMessageAt: new Date(now.getTime() - 25 * 3_600_000) },
    });
    await prisma.message.create({ data: { conversationId: fu.id, direction: "OUT", author: "ai", text: "Тест: напишіть ПІБ і місто", createdAt: new Date(now.getTime() - 25 * 3_600_000) } });
    const fuSent: bigint[] = [];
    const follow = new FollowUpService({
      prisma,
      now: () => now,
      send: async (c: Conversation, author, text, meta) => {
        const r = await conversations.sendToCustomer(c, author, text, meta);
        if (r.ok) fuSent.push(c.id);
        return { ok: r.ok };
      },
      channelEnabled: (ch) => conversations.channelEnabled(ch),
    });
    await setChannels(["INSTAGRAM"]);
    await follow.run(100);
    ok(!fuSent.includes(fu.id), "Telegram вимкнено — нагадування не йде");
    ok((await prisma.conversation.findUniqueOrThrow({ where: { id: fu.id } })).followUpAt === null, "…і не позначене як надіслане (піде, коли увімкнуть)");
    await setChannels(["TELEGRAM"]);
    await follow.run(100);
    ok(fuSent.includes(fu.id), "Telegram увімкнено — нагадування пішло");
    ok((await prisma.message.count({ where: { conversationId: fu.id, author: FOLLOW_UP_AUTHOR } })) === 1, "нагадування збережене в історії");

    console.log("\n— Threads вимкнено: авто-відповідь не йде");
    const th = await conversations.ensure("THREADS", `${run}-post:tester`, "@tester");
    await prisma.conversation.update({ where: { id: th.id }, data: { aiEnabled: false } });
    await prisma.message.create({
      data: { conversationId: th.id, direction: "IN", author: "customer", text: "Тест: а є чорний?", externalId: `${run}-reply1`, meta: { rootPost: `${run}-post`, username: "tester" } },
    });
    const draft = await prisma.replyDraft.create({ data: { conversationId: th.id, replyToId: `${run}-reply1`, text: "Дякуємо за питання! Напишіть нам, підкажемо 🤍", createdBy: "ai", auto: true } });
    await redis.del(AUTO_NEXT_KEY);
    const sentTh0 = sender.sent.filter((s) => s.target.channel === "THREADS").length;
    ok((await auto.processDue(5)) === 0, "processDue нічого не надсилає");
    const dr0 = await prisma.replyDraft.findUniqueOrThrow({ where: { id: draft.id } });
    ok(dr0.status === "PENDING" && dr0.auto === true, "чернетка лишилась у черзі (піде, коли Threads увімкнуть)", dr0);
    const verdict = await auto.check(th, THREADS_AUTO_AUTHOR, draft.text, { replyToId: `${run}-reply1` });
    ok(!verdict.ok, "ворота авто-відповіді: відмова", verdict);
    ok((await settings.get("threadsReplies.auto")) === true, "threadsReplies.auto не змінено");
    ok(sender.sent.filter((s) => s.target.channel === "THREADS").length === sentTh0, "у Threads нічого не надіслано");

    console.log("\n— Канали увімкнули назад");
    const auditBefore = await prisma.auditLog.count({ where: { action: "settings.dialogs_channels" } });
    await setChannels(["TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS"]);
    const audit = await prisma.auditLog.findFirst({ where: { action: "settings.dialogs_channels" }, orderBy: { id: "desc" } });
    ok((await prisma.auditLog.count({ where: { action: "settings.dialogs_channels" } })) === auditBefore + 1, "зміна каналів записана в журнал", audit);
    ok(JSON.stringify(audit?.before) === '{"channels":["TELEGRAM"]}', "у журналі видно «було»", audit?.before);
    const list2 = await conversations.list({ pageSize: 200 });
    ok(list2.items.some((c) => c.id === ig.id), "Instagram-діалог знову в списку");
    const g2 = await conversations.get(ig.id);
    ok(!!g2 && g2.disabled === false && g2.messages.length === 2, "історія Instagram ціла (2 повідомлення)", g2 && !g2.disabled ? g2.messages.length : g2);
    ok((await conversations.unreadTotal()) >= tgUnread + 3, "непрочитані Instagram знову в значку");
    const r3 = await incoming.execute({ channel: "INSTAGRAM", externalThreadId: `${run}-ig`, externalId: `${run}-ig-m2`, text: "Тест: ще питання" });
    if (r3.status === "ai") await r3.done;
    ok(r3.status === "ai" && agentCalls.includes(ig.id), "ШІ знову відповідає в Instagram", r3.status);
    await redis.del(AUTO_NEXT_KEY);
    const sentAuto = await auto.processDue(5);
    const dr1 = await prisma.replyDraft.findUniqueOrThrow({ where: { id: draft.id } });
    ok(sentAuto >= 1 && dr1.status === "SENT", "Threads увімкнено — авто-відповідь пішла", { sentAuto, status: dr1.status, handoff: dr1.handoff });
  } finally {
    // Прибираємо лише свої вигадані записи й повертаємо налаштування як було.
    const mine = await prisma.conversation.findMany({ where: { OR: [{ externalThreadId: { startsWith: run } }, { externalThreadId: `comment:${run}-c1` }] }, select: { id: true } });
    const ids = mine.map((c) => c.id);
    await prisma.replyDraft.deleteMany({ where: { conversationId: { in: ids } } });
    await prisma.message.deleteMany({ where: { conversationId: { in: ids } } });
    await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    await prisma.setting.deleteMany({ where: { key: "dialogs.channels" } });
    if (savedRow) await prisma.setting.create({ data: savedRow as never });
    if (savedAuto) await prisma.setting.upsert({ where: { key: "threadsReplies.auto" }, create: savedAuto as never, update: { value: savedAuto.value as never } });
    else await prisma.setting.deleteMany({ where: { key: "threadsReplies.auto" } });
    await redis.del(AUTO_NEXT_KEY);
  }
}

main()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    console.log(`\n${passed} ✅  ${failed} ❌`);
    await closePrisma();
    redis.disconnect();
    process.exit(failed ? 1 : 0);
  });
