/**
 * Social Engine (фаза A+B) — правила і справжня база (лише локальна тестова БД!):
 *   - Capability Engine: «Працює» лише за доказом; підключено без доказу → «Обмежено»; без підключення → «Вручну».
 *   - ручне звернення: діалог manual:<нік>, ІІ вимкнений, дедуплікація, прив'язка клієнта (впевнено / вибір / новий),
 *     уже прив'язаного клієнта не перетирає, «новий» не дублює клієнта;
 *   - сервер НІКОЛИ не надсилає в ручний діалог: ІІ/бот — відмова, менеджер — лише запис «надіслано вручну».
 * Запуск: DATABASE_URL=… npx tsx scripts/social-db.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { PrismaClient } from "@prisma/client";
import { SocialService, SocialError } from "../src/application/use-cases/social/SocialService.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import type { ChannelSender } from "../src/application/ports/channel-sender.js";
import { autoLink, capabilityMatrix, manualMessageKey, normalizeHandle, scoreMatch, type PlatformEvidence } from "../src/domain/social.js";
import { ok as okR } from "../src/shared/result.js";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) { passed++; console.log("✅", name); } else { failed++; console.error("❌", name, JSON.stringify(extra ?? "", (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 400)); }
};

function pure() {
  const now = new Date("2026-12-16T12:00:00Z");
  const base: PlatformEvidence = { platform: "INSTAGRAM", api: "off", apiNote: null, lastAutoIn: null, lastAutoOut: null, lastManual: null, lastImport: null };
  const st = (e: Partial<PlatformEvidence>, f: string) => capabilityMatrix({ ...base, ...e }, now).find((r) => r.feature === f)!;
  check("без підключення: повідомлення — «Вручну»", st({}, "messages").status === "USER_ASSISTED");
  check("підключено без доказу — «Обмежено», не «Працює»", st({ api: "ok" }, "messages").status === "LIMITED");
  const fresh = new Date("2026-12-10T00:00:00Z");
  const r = st({ api: "ok", lastAutoIn: fresh }, "messages");
  check("підключено + свіже повідомлення — «Працює» з датою доказу", r.status === "AVAILABLE" && r.confirmedAt === fresh.toISOString(), r);
  check("старий доказ (> 30 днів) — знову «Обмежено»", st({ api: "ok", lastAutoIn: new Date("2026-10-01T00:00:00Z") }, "messages").status === "LIMITED");
  check("помилка підключення — видно помилку і ручний шлях", (() => { const x = st({ api: "bad", apiNote: "токен прострочено" }, "messages"); return x.status === "USER_ASSISTED" && x.lastError === "токен прострочено"; })());
  check("коментарі Instagram без API — лише вручну", st({ api: "ok", lastAutoIn: fresh }, "comments").status === "USER_ASSISTED");
  check("історія Instagram — імпорт архіву", st({}, "history").status === "IMPORT_ONLY");
  check("аналітика ніколи не «Працює» без API", capabilityMatrix({ ...base, api: "ok", lastAutoIn: fresh }, now).find((x) => x.feature === "analytics")!.status === "IMPORT_ONLY");

  check("нік: @, регістр, посилання", normalizeHandle("INSTAGRAM", " @Stan.Smay_ ") === "stan.smay_" && normalizeHandle("INSTAGRAM", "https://www.instagram.com/olena.k/") === "olena.k" && normalizeHandle("THREADS", "https://www.threads.net/@ivan") === "ivan");
  check("нік з недопустимими символами — відмова", normalizeHandle("INSTAGRAM", "Олена Коваль") === null);
  check("Facebook: ім'я профілю", normalizeHandle("FACEBOOK", "  Олена   Коваль ") === "олена коваль");
  check("ключ дедуплікації стабільний, пробіли не важать", manualMessageKey({ kind: "dm", text: "Привіт  як справи" }) === manualMessageKey({ kind: "dm", text: " Привіт як справи " }) && manualMessageKey({ kind: "dm", text: "a" }) !== manualMessageKey({ kind: "comment", text: "a" }));
  const cand = { id: "1", fullName: "Олена Коваль", phone: "+380501234567", phones: [], igLogin: "olena.k", igName: null };
  check("збіг за телефоном 99%", scoreMatch({ platform: "INSTAGRAM", handle: "x", phone: "+380501234567" }, cand).score === 0.99);
  check("збіг за ніком 95%", scoreMatch({ platform: "INSTAGRAM", handle: "olena.k" }, cand).score === 0.95);
  check("лише ім'я — 60%, автоматично не прив'язує", (() => { const m = scoreMatch({ platform: "INSTAGRAM", handle: "zz", name: "олена коваль" }, cand); return m.score === 0.6 && autoLink([m]) === null; })());
  check("два впевнені збіги — не вгадуємо", autoLink([{ id: "1", score: 0.95, reasons: [] }, { id: "2", score: 0.99, reasons: [] }]) === null);
}

async function db() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/localhost|127\.0\.0\.1/.test(url)) { console.log("social-db: частину з базою пропущено (потрібна локальна тестова база)"); return; }
  const prisma = new PrismaClient();
  const tag = "soctest" + Date.now().toString(36);
  const sent: string[] = [];
  const sender: ChannelSender = { isLive: () => true, send: async (_t, text) => { sent.push(text); return okR({ externalId: "x" + sent.length }); } };
  const conversations = new ConversationService(prisma, sender);
  let cardState: "ok" | "off" = "off";
  const social = new SocialService({ prisma, cards: async () => [{ id: "instagram", state: cardState, summary: "test", hint: null }, { id: "facebook", state: cardState, summary: "test", hint: null }] });
  try {
    const known = await prisma.customer.create({ data: { fullName: "Тест Клієнт " + tag, igLogin: tag + ".known", phone: "+38050" + String(Date.now()).slice(-7) } });
    // впевнений збіг за ніком → auto прив'язує
    const pv = await social.preview({ platform: "INSTAGRAM", kind: "dm", handle: "@" + tag + ".known", text: "Є чорний 1.2?" });
    check("попередній перегляд: знайдено клієнта за ніком, нічого не створено", pv.autoLinkId === String(known.id) && pv.existingConversationId === null, pv);
    const a = await social.intake({ platform: "INSTAGRAM", kind: "dm", handle: "@" + tag + ".known", text: "Є чорний 1.2?", customer: "auto" }, "manager:test");
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: BigInt(a.conversationId) } });
    check("діалог manual:<нік>, ІІ вимкнений, прив'язаний до клієнта", conv.externalThreadId === "manual:" + tag + ".known" && !conv.aiEnabled && conv.customerId === known.id && conv.status === "OPEN" && conv.followUpAt !== null, conv);
    const b = await social.intake({ platform: "INSTAGRAM", kind: "dm", handle: tag + ".known", text: " Є  чорний 1.2? ", customer: "auto" }, "manager:test");
    check("те саме звернення вдруге — дубль, нове повідомлення не створено", b.duplicate && (await prisma.message.count({ where: { conversationId: conv.id } })) === 1);
    const c2 = await social.intake({ platform: "INSTAGRAM", kind: "comment", handle: tag + ".known", text: "Ціна?", url: "https://www.instagram.com/p/abc/", customer: "none" }, "manager:test");
    check("інше звернення — той самий діалог, клієнт не злітає", c2.conversationId === a.conversationId && c2.customerId === String(known.id));

    // новий клієнт — створюється рівно один
    const n1 = await social.intake({ platform: "THREADS", kind: "mention", handle: tag + ".new", name: "Нова Людина", text: "Де купити оригінал?", customer: "new" }, "manager:test");
    const n2 = await social.intake({ platform: "THREADS", kind: "mention", handle: tag + ".new", text: "І ще питання", customer: "new" }, "manager:test");
    check("«новий клієнт» удруге не дублює клієнта", n1.createdCustomer && !n2.createdCustomer && n1.customerId === n2.customerId, { n1, n2 });

    // валідація
    let e1 = ""; try { await social.preview({ platform: "INSTAGRAM", kind: "dm", handle: "x", phone: "123", text: "a" }); } catch (e) { e1 = e instanceof SocialError ? e.message : "other"; }
    check("неправильний телефон — зрозуміла помилка", /український номер/.test(e1), e1);
    let e2 = ""; try { await social.preview({ platform: "INSTAGRAM", kind: "dm", handle: "x", url: "https://evil.example/p", text: "a" }); } catch (e) { e2 = e instanceof SocialError ? e.message : "other"; }
    check("посилання лише на соцмережі", /instagram\.com/.test(e2), e2);

    // сервер не надсилає в ручний діалог
    const ai = await conversations.sendToCustomer(conv, "ai", "Так, є!");
    check("ІІ не може писати в ручний діалог", !ai.ok && !ai.ok && ai.error.code === "channel.manual_only" && sent.length === 0);
    const bot = await conversations.sendToCustomer(conv, "bot", "статус");
    check("бот теж ні", !bot.ok && sent.length === 0);
    const man = await conversations.managerReply(conv.id, "Так, є в наявності", "manager:test");
    const out = await prisma.message.findFirst({ where: { conversationId: conv.id, direction: "OUT" } });
    check("менеджер: відповідь лише записана як «надіслано вручну», в канал нічого не пішло", man.ok && sent.length === 0 && (out?.meta as Record<string, unknown>)?.sentManually === true, out?.meta);
    const view = await conversations.get(conv.id) as unknown as { manual: boolean; windowOpen: boolean; live: boolean } | null;
    check("картка діалогу: manual, поле відповіді відкрите, live=false", !!view && view.manual && view.windowOpen && !view.live, view);
    check("фото в ручний діалог не надсилається", (await conversations.sendImage(conv, "manager:test", "https://x.test/a.jpg")) === false && sent.length === 0);

    // capabilities за доказами
    const caps1 = await social.capabilities();
    const ig1 = caps1.platforms.find((p) => p.platform === "INSTAGRAM")!.rows.find((r) => r.feature === "messages")!;
    check("без підключення: Instagram — «Вручну», з датою останнього ручного звернення", ig1.status === "USER_ASSISTED" && !!ig1.confirmedAt, ig1);
    cardState = "ok";
    const ig2 = (await social.capabilities()).platforms.find((p) => p.platform === "INSTAGRAM")!.rows.find((r) => r.feature === "messages")!;
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId"
      WHERE c.channel = 'INSTAGRAM' AND m.direction = 'IN' AND coalesce(m.meta->>'source','') <> 'manual' AND m."createdAt" > now() - interval '30 days'`);
    const hasAuto = n;
    // Ручні звернення цього тесту свіжі — якби вони рахувались, статус був би «Працює» навіть за hasAuto = 0.
    // Facebook: свіже ручне звернення є, автоматичних (у тестовій БД) — перевіряємо прямо.
    await social.intake({ platform: "FACEBOOK", kind: "dm", handle: "Тест " + tag, text: "Привіт", customer: "none" }, "manager:test");
    const [{ fb }] = await prisma.$queryRawUnsafe<{ fb: number }[]>(`SELECT count(*)::int AS fb FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId"
      WHERE c.channel = 'FACEBOOK' AND m.direction = 'IN' AND coalesce(m.meta->>'source','') <> 'manual' AND m."createdAt" > now() - interval '30 days'`);
    const fbRow = (await social.capabilities()).platforms.find((p) => p.platform === "FACEBOOK")!.rows.find((r) => r.feature === "messages")!;
    check("Facebook: є лише ручні звернення → «Обмежено», а не «Працює»", fb > 0 || fbRow.status === "LIMITED", { fbRow, fb });
    check("ручні звернення НЕ вважаються доказом роботи API", hasAuto > 0 ? ig2.status === "AVAILABLE" : ig2.status === "LIMITED", { ig2, hasAuto });
  } finally {
    const convs = await prisma.conversation.findMany({ where: { OR: [{ externalThreadId: { startsWith: "manual:" + tag } }, { externalThreadId: "manual:тест " + tag }] }, select: { id: true, customerId: true } });
    await prisma.message.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
    await prisma.conversation.deleteMany({ where: { id: { in: convs.map((c) => c.id) } } });
    await prisma.customer.deleteMany({ where: { OR: [{ igLogin: { startsWith: tag } }, { fullName: { contains: tag } }] } });
    await prisma.$disconnect();
  }
}

pure();
db()
  .then(() => {
    console.log(`\n${failed ? "❌" : "✅"} social: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => { console.error(e); process.exit(1); });
