/**
 * 26.12.2026: покупець не лишається без менеджера; замовлення з сайту знаходиться за номером і телефоном.
 * Потрібен локальний Postgres. Run: npm run test:manager-wait
 */
import "../../../../scripts/_guard-test-db.js"; // перший: лише локальна тестова БД
import { randomUUID } from "node:crypto";
import { getPrisma, closePrisma } from "../../../infrastructure/persistence/prisma.js";
import { Catalog } from "../../../infrastructure/catalog/Catalog.js";
import { MockChannelSender } from "../../../infrastructure/channels/senders.js";
import type { LlmClient, LlmTurn } from "../../ports/llm.js";
import type { NovaPoshtaClient } from "../../ports/nova-poshta.js";
import type { OrderNotifier } from "../../ports/notifier.js";
import { CustomerOrders } from "../bot/CustomerOrders.js";
import { OrderService } from "../orders/OrderService.js";
import { ConversationService } from "./ConversationService.js";
import { HandleIncomingMessageUseCase } from "./HandleIncomingMessageUseCase.js";
import { ManagerReminderService, WAIT_KEY } from "./ManagerReminderService.js";
import { SalesAgent } from "./SalesAgent.js";
import { isClosingMessage, promisesManager, reminderDue, stepsPassed, waitingText } from "../../../domain/manager-wait.js";

let passed = 0;
let failed = 0;
function ok(cond: boolean, label: string, detail?: unknown) {
  if (cond) passed++;
  else failed++;
  console.log(`${cond ? "✅" : "❌"} ${label}${cond || detail === undefined ? "" : `\n   ${JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 500)}`}`);
}

// ── Правила ──
ok(promisesManager("Передам менеджеру, він підготує фото й відповість найближчим часом 💌"), "обіцянка: «передам менеджеру»");
ok(promisesManager("Будь ласка 🤍\nМенеджер відповість Вам найближчим часом."), "обіцянка: «менеджер відповість»");
ok(!promisesManager("Якщо хочете, надішліть фото штрих-коду — передам менеджеру на перевірку."), "умовне «якщо…» — не обіцянка");
ok(!promisesManager("Оплату підтверджує менеджер. Бажаєте замовити?") && !promisesManager("Ціна 2200 гривень"), "звичайна відповідь — не обіцянка");
ok(["Дякую", "дякую вам!", "Ок 👍", "🤍", "Добре, дякую"].every(isClosingMessage), "«дякую» / «ок» відповіді не чекають");
ok(!["Очікую", "Дякую, а коли відправите?", "Ок?  Коли?", "[голосове повідомлення]"].some(isClosingMessage), "питання й «Очікую» — чекають");
const T0 = new Date("2026-12-25T10:00:00Z"); // 12:00 за Києвом
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
ok(!reminderDue(T0, 0, at(14)) && reminderDue(T0, 0, at(15)) && !reminderDue(T0, 1, at(59)) && reminderDue(T0, 1, at(60)), "нагадування через 15 хв і 1 год");
ok(!reminderDue(T0, 0, at(11 * 60)) && reminderDue(T0, 3, at(21 * 60)) && stepsPassed(10 * 86_400_000) === 7, "о 23:00 — тиша, о 9:00 — нагадує; усього 7 кроків");
ok(waitingText([{ channel: "Telegram", who: "<b>", waitedMs: 75 * 60_000, lastText: "a<i>", url: null }]).includes("&lt;b&gt;</b> — вже 1 год 15 хв"), "текст екрановано, час зрозумілий");

// ── База ──
const prisma = getPrisma();
const sender = new MockChannelSender();
const conversations = new ConversationService(prisma, sender);
const notifier: OrderNotifier = { async orderCreated() {}, async orderUpdate() {}, async conversationAlert() {} };
const orders = new OrderService(prisma, notifier, "TST");
const dms: string[] = [];
let reach = 1;
const admins = { send: async (t: string) => (dms.push(t), reach) };
const co = new CustomerOrders({ prisma, orders, conversations });
const PHONE = "+380670000931";
const tag = randomUUID().slice(0, 8);
const threads: string[] = [];
const newThread = () => (threads.push(`77${Math.floor(Math.random() * 1e9)}`), threads.at(-1)!);
const turn = (v: Partial<LlmTurn>): LlmTurn => ({ text: "", toolCalls: [], stop: "end", ...v }) as LlmTurn;
const tool = (name: string, input: unknown) => turn({ stop: "tool_use", toolCalls: [{ id: `t${Math.random()}`, name, input }] as LlmTurn["toolCalls"] });

function handler(steps: Array<LlmTurn | Error>) {
  const seen: string[] = [];
  let i = 0;
  const llm = {
    provider: "anthropic",
    async chat(p: { messages: unknown[] }) {
      seen.push(JSON.stringify(p.messages.at(-1)));
      const s = steps[i++];
      if (!s) throw new Error("зайвий виклик ШІ");
      if (s instanceof Error) throw s;
      return s;
    },
  } as unknown as LlmClient;
  const agent = new SalesAgent({ llm, model: "stub", effort: "medium", maxIterations: 6, catalog: Catalog.fromItems([]), np: {} as NovaPoshtaClient, orders, conversations, notifier, admins, customerOrders: co });
  return { h: new HandleIncomingMessageUseCase({ conversations, notifier, agent, admins }), seen };
}
async function say(h: HandleIncomingMessageUseCase, th: string, text: string) {
  const r = await h.execute({ channel: "TELEGRAM", externalThreadId: th, externalId: randomUUID(), text });
  if (r.status === "ai") await r.done;
  return r;
}
const conv = (th: string) => prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "TELEGRAM", externalThreadId: th } } });
const sentTo = (th: string) => sender.sent.filter((s) => s.target.externalThreadId === th).map((s) => s.text);
const savedState = await prisma.setting.findUnique({ where: { key: WAIT_KEY } });

try {
  const order = await prisma.order.create({
    data: { number: `W${tag}-990051`, externalId: `site:${tag}`, source: "SITE", status: "NEW", firstName: "Тест", lastName: "Тестовий", phone: PHONE, cityName: "Львів", paymentType: "COD", subtotal: 2200, total: 2200, items: { create: [{ sku: "X", name: "Quencher", qty: 1, unitPrice: 2200 }] } },
  });

  // Замовив на сайті → бот не каже «немає», а просить дані й знаходить.
  const th = newThread();
  const a = handler([tool("my_orders", {}), turn({ text: "Так, лише оригінал 🤍" })]);
  await say(a.h, th, "Добрий день, зробив замовлення, це оригінал?");
  ok(sentTo(th).some((t) => t.includes("номер і телефон")) && !sentTo(th).some((t) => /немає активних/.test(t)), "порожній список → просимо номер і телефон, а не «замовлень немає»", sentTo(th));
  ok(a.seen[1]!.includes("НЕ кажи, що замовлення немає"), "ШІ знає, що замовлення може бути з сайту");

  const c = await conv(th);
  ok((await co.attachByNumber(c, null, PHONE)).kind === "need_number", "лише телефон — просимо номер, деталей не показуємо");
  ok((await co.attachByNumber(c, "990051", "+380670000932")).kind === "not_found", "чужий телефон — не знайдено");
  ok((await co.attachByNumber(c, "990052", PHONE)).kind === "not_found", "інший номер — не знайдено");
  ok((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).conversationId === null, "невдалі спроби нічого не прив'язали");
  const b = handler([tool("find_site_order", { order_number: "№990051", phone: "0670000931" }), turn({ text: "Знайшла Ваше замовлення 🤍" })]);
  await say(b.h, th, "990051, 0670000931");
  ok((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).conversationId === c.id, "номер + телефон → замовлення прив'язано до чату");
  ok(sentTo(th).some((t) => t.includes("№990051") && t.includes("Quencher")), "клієнт бачить своє замовлення", sentTo(th));
  const th2 = newThread();
  await conversations.recordIncoming({ channel: "TELEGRAM", externalThreadId: th2, externalId: randomUUID(), text: "x" });
  const c2 = await conv(th2);
  ok((await co.attachByNumber(c2, "990051", PHONE)).kind === "manager", "замовлення іншого діалогу не забираємо");
  for (let i = 0; i < 5; i++) await co.attachByNumber(c2, "1", PHONE);
  ok((await co.attachByNumber(c2, "1", PHONE)).kind === "manager", "після 5 невдалих спроб — лише менеджер");

  // Пообіцяв менеджера без інструмента → кличе сервер.
  const th3 = newThread();
  let n = dms.length;
  await say(handler([turn({ text: "Передам менеджеру, він підготує фото 💌" })]).h, th3, "Можна фото штрих-коду?");
  let c3 = await conv(th3);
  ok(c3.handoffReason !== null && c3.aiEnabled && dms.length === n + 1, "обіцянка без інструмента → позначка й одне повідомлення адмінам", { r: c3.handoffReason, dms: dms.slice(n) });
  await say(handler([turn({ text: "Менеджер відповість найближчим часом." })]).h, th3, "А коли?");
  ok(dms.length === n + 1, "друга обіцянка не дублює виклик");
  const wasAt = c3.handoffAt!;

  // Нагадування
  let clock = new Date("2030-01-15T10:00:00Z");
  await prisma.conversation.updateMany({ where: { externalThreadId: { in: threads }, NOT: { id: c3.id } }, data: { handoffReason: null } });
  await prisma.conversation.update({ where: { id: c3.id }, data: { handoffAt: clock } });
  const svc = new ManagerReminderService({ prisma, admins: () => admins, channelEnabled: async () => true, publicUrl: () => "https://crm.example", now: () => clock });
  const run = async (min: number) => {
    clock = new Date(Date.parse("2030-01-15T10:00:00Z") + min * 60_000);
    const before = dms.length;
    await svc.run();
    return dms.slice(before);
  };
  ok((await run(10)).length === 0, "10 хв — ще не нагадуємо");
  reach = 0;
  await run(16);
  reach = 1;
  const first = await run(17);
  ok(first.length === 1 && first[0]!.includes(`https://crm.example/crm#dialog-${c3.id}`) && first[0]!.includes("А коли?"), "нагадування з останнім повідомленням і посиланням; недоставлене — повторено", first);
  ok((await run(30)).length === 0 && (await run(61)).length === 1, "далі — лише на новому кроці (1 год)");
  await prisma.conversation.update({ where: { id: c3.id }, data: { handoffAt: clock } });
  ok((await run(181)).length === 1, "клієнт перепитав — рахуємо від першої передачі");
  ok((await run(11 * 60)).length === 0 && (await run(23 * 60 + 10)).length === 1, "вночі тиша, вранці — одне нагадування");
  await prisma.message.create({ data: { conversationId: c3.id, direction: "OUT", author: "manager:owner", text: "Ось фото", createdAt: new Date(clock.getTime() + 1000) } });
  ok((await run(24 * 60 + 5)).length === 0, "менеджер відповів — нагадування зупинились");
  void wasAt;

  // Діалог веде менеджер: «Очікую» доходить до адмінів, «Дякую» — ні.
  await prisma.conversation.update({ where: { id: c3.id }, data: { handoffReason: null, handoffAt: null, aiEnabled: false } });
  const m = handler([]);
  n = dms.length;
  await say(m.h, th3, "Дякую!");
  ok(dms.length === n && (await conv(th3)).handoffReason === null, "«Дякую» — не турбуємо");
  await say(m.h, th3, "Очікую");
  await say(m.h, th3, "Ви тут?");
  c3 = await conv(th3);
  ok(dms.length === n + 1 && dms.at(-1)!.includes("Очікую") && c3.handoffReason !== null, "«Очікую» → адмінам одразу й позначка; друге поспіль — без спаму", dms.slice(n));

  // ШІ впав → не тиша.
  const th4 = newThread();
  n = dms.length;
  await say(handler([new Error("overloaded")]).h, th4, "Є чорний?");
  ok(dms.length === n + 1 && (await conv(th4)).handoffReason !== null, "ШІ не відповів → адмінам і нагадування", dms.slice(n));
} catch (e) {
  failed++;
  console.log("❌ crashed:", e instanceof Error ? e.stack : e);
} finally {
  const ids = (await prisma.conversation.findMany({ where: { externalThreadId: { in: threads } }, select: { id: true } })).map((x) => x.id);
  const os = (await prisma.order.findMany({ where: { externalId: `site:${tag}` }, select: { id: true } })).map((x) => x.id);
  await prisma.orderItem.deleteMany({ where: { orderId: { in: os } } });
  await prisma.orderEvent.deleteMany({ where: { orderId: { in: os } } });
  await prisma.order.deleteMany({ where: { id: { in: os } } });
  await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
  if (savedState) await prisma.setting.update({ where: { key: WAIT_KEY }, data: { value: savedState.value as object } });
  else await prisma.setting.deleteMany({ where: { key: WAIT_KEY } });
  await closePrisma();
}
console.log(`${failed === 0 ? "✅" : "❌"} manager-wait: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
