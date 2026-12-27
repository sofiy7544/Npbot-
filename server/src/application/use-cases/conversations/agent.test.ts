/**
 * Етап 2 — ШІ-асистент: цикл інструментів із заглушкою замість Claude API.
 * Потрібен Postgres із міграціями (DATABASE_URL). Run: npm run test:agent
 *
 * Перевіряє: tool_use → search_catalog / НП → create_order → замовлення в БД з цінами
 * з каталогу, сповіщення в Telegram, відповідь клієнту від «ai»; передачу менеджеру;
 * роботу без ключа; блокування від подвійних відповідей; дедуплікацію; відмову моделі.
 */
import "../../../../scripts/_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { Conversation, Order } from "@prisma/client";
import { getPrisma, closePrisma } from "../../../infrastructure/persistence/prisma.js";
import { Catalog, type CatalogItem } from "../../../infrastructure/catalog/Catalog.js";
import { MockChannelSender } from "../../../infrastructure/channels/senders.js";
import { OrderService } from "../orders/OrderService.js";
import { CustomerOrders } from "../bot/CustomerOrders.js";
import { cancelAnswer } from "../../../domain/customer-cancel.js";
import { AI_DISCLOSURE } from "../../../domain/sales-playbook.js";
import { ConversationService } from "./ConversationService.js";
import { SalesAgent, TOOLS, type LlmCreate } from "./SalesAgent.js";
import { HandleIncomingMessageUseCase, type HandleIncomingResult } from "./HandleIncomingMessageUseCase.js";
import type { OrderNotifier, OrderWithItems, ConversationRef } from "../../ports/notifier.js";
import type { NovaPoshtaClient } from "../../ports/nova-poshta.js";
import { ok as okResult } from "../../../shared/result.js";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Block = Anthropic.Beta.Messages.BetaContentBlock;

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

// ── Заглушки ────────────────────────────────────────────────
const CATALOG: CatalogItem[] = [
  { sku: "Q40-ROSE", name: "Stanley Quencher H2.0 1.18 л", model: "Quencher", volume: "1.18 л", color: "Rose Quartz", category: "cups", price: 2200, inStock: true, status: "", desc: "Термокухоль з ручкою" },
  { sku: "PT30-BLACK", name: "Stanley ProTour 30oz", model: "ProTour", volume: "887 мл", color: "Black", category: "cups", price: 2999, inStock: false, status: "", desc: "" },
];

const notified = { orders: [] as OrderWithItems[], alerts: [] as Array<{ conv: ConversationRef; text: string }> };
const notifier: OrderNotifier = {
  async orderCreated(o) { notified.orders.push(o); },
  async orderUpdate() {},
  async conversationAlert(conv, text) { notified.alerts.push({ conv, text }); },
};

const np = {
  async searchCities(q: string) {
    return okResult([{ ref: "CITY-KYIV", description: "Київ", area: "Київська" }].filter(() => q.length > 0));
  },
  async listWarehouses() {
    return okResult([{ ref: "WH-5", number: "5", description: "Відділення №5: вул. Федорова, 32", shortAddress: "Федорова, 32" }]);
  },
} as unknown as NovaPoshtaClient;

let seq = 0;
function msg(content: Block[], stop: Anthropic.Beta.Messages.BetaStopReason): Anthropic.Beta.Messages.BetaMessage {
  return {
    id: `msg_${++seq}`,
    type: "message",
    role: "assistant",
    model: "stub",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  } as unknown as Anthropic.Beta.Messages.BetaMessage;
}
const text = (t: string) => ({ type: "text", text: t, citations: null }) as unknown as Block;
const toolUse = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++seq}`, name, input }) as unknown as Block;

/** Сценарій: кожен виклик повертає наступну відповідь; усі запити зберігаються. */
function scripted(steps: Array<(p: Params) => Anthropic.Beta.Messages.BetaMessage>, delayMs = 0) {
  const calls: Params[] = [];
  const llm: LlmCreate = async (p) => {
    calls.push(structuredClone(p));
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const step = steps[calls.length - 1];
    if (!step) throw new Error(`unexpected LLM call #${calls.length}`);
    return step(p);
  };
  return { llm, calls };
}

const prisma = getPrisma();
const catalog = Catalog.fromItems(CATALOG);
const sender = new MockChannelSender();
const conversations = new ConversationService(prisma, sender);
const orders = new OrderService(prisma, notifier, "TST");

function build(llm: LlmCreate | null) {
  const agent = llm
    ? new SalesAgent({ llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 6, catalog, np, orders, conversations, notifier })
    : null;
  return new HandleIncomingMessageUseCase({ conversations, notifier, agent });
}

function cid(r: HandleIncomingResult): bigint {
  if (r.status === "duplicate") throw new Error("unexpected duplicate");
  return r.conversationId;
}
const thread = () => `test-${randomUUID()}`;
const conv = (id: bigint) => prisma.conversation.findUniqueOrThrow({ where: { id } }) as Promise<Conversation>;
const toolResults = (p: Params) =>
  p.messages.flatMap((m) => (m.role === "user" && Array.isArray(m.content) ? m.content : [])).filter((b) => (b as { type: string }).type === "tool_result") as Array<{
    tool_use_id: string;
    content: string;
    is_error?: boolean;
  }>;

// ── 1. Повний цикл: пошук → НП → create_order → відповідь ────
async function fullOrderFlow() {
  const threadId = thread();
  const orderInput = {
    first_name: "Олена",
    last_name: "Іваненко",
    phone: "+380671234567",
    city_name: "Київ",
    city_ref: "CITY-KYIV",
    delivery_type: "NP_BRANCH",
    warehouse_number: "5",
    warehouse_ref: "WH-5",
    warehouse_text: "Відділення №5: вул. Федорова, 32",
    courier_address: null,
    payment_type: "COD",
    // ціни модель не передає взагалі — сервер бере з каталогу
    items: [{ sku: "Q40-ROSE", qty: 2 }],
    comment: null,
  };
  const { llm, calls } = scripted([
    () => msg([toolUse("search_catalog", { query: "quencher рожевий", only_in_stock: true })], "tool_use"),
    () => msg([toolUse("np_find_city", { query: "Київ" }), toolUse("np_find_warehouses", { city_ref: "CITY-KYIV", kind: "branch", query: "5" })], "tool_use"),
    () => msg([toolUse("create_order", orderInput)], "tool_use"),
    (p) => {
      const last = toolResults(p).at(-1)?.content ?? "";
      const num = /(TST-\d+)/.exec(last)?.[1] ?? "?";
      return msg([text(`Дякуємо! Замовлення ${num} оформлено, до сплати 4500 ₴. Менеджер зв'яжеться з Вами для відправки.`)], "end_turn");
    },
  ]);
  const uc = build(llm);
  const sentBefore = sender.sent.length;
  const ordersBefore = notified.orders.length;

  const r = await uc.execute({
    channel: "INSTAGRAM",
    externalThreadId: threadId,
    externalId: `mid-${randomUUID()}`,
    text: "Добрий день! Хочу 2 рожеві Quencher 1.18, Олена Іваненко, +380671234567, Київ, відділення 5, оплата при отриманні. Підтверджую.",
    title: "olena_ig",
  });
  ok(r.status === "ai", "IN message → AI run scheduled", r);
  if (r.status !== "ai") return;
  await r.done;

  ok(calls.length === 4, "LLM called 4 times (3 tool rounds + final)", calls.length);
  const first = calls[0]!;
  ok(first.model === "claude-opus-5-5" && first.output_config?.effort === "medium", "model + effort from config");
  ok(first.fallbacks === "default" && (first.betas ?? []).includes("server-side-fallback-2026-07-01"), "server-side refusal fallback on");
  const sys = first.system as Array<{ text: string; cache_control?: unknown }>;
  ok(Array.isArray(sys) && !!sys.at(-1)?.cache_control && sys.at(-1)!.text.includes("Q40-ROSE"), "system prompt + catalog cached");
  ok((first.tools ?? []).every((t) => (t as { strict?: boolean }).strict === true) && first.tools?.length === TOOLS.length, "all tools strict");
  ok(!("tool_choice" in first) && !("thinking" in first) && !("temperature" in first), "no forced tool_choice / thinking / sampling params");
  ok(first.messages[0]?.role === "user" && first.messages.at(-1)?.role === "system", "history → user turn, context as trailing system message");

  const r2 = toolResults(calls[1]!);
  ok(r2.length === 1 && r2[0]!.content.includes("Q40-ROSE") && !r2[0]!.content.includes("PT30"), "search_catalog result (in stock only)", r2);
  const r3 = toolResults(calls[2]!);
  ok(r3.length === 3 && r3[1]!.content.includes("CITY-KYIV") && r3[2]!.content.includes("№5"), "parallel NP tools answered in one user turn", r3.length);
  const r4 = toolResults(calls[3]!).at(-1)!;
  ok(!r4.is_error && /Замовлення створено\. Номер для клієнта: №\d+/.test(r4.content) && r4.content.includes("клієнту не пиши") && r4.content.includes("4400") && r4.content.includes("200"), "create_order tool result (етап 10: 4400 до сплати, передоплата 200)", r4);

  const c = await conv(cid(r));
  const created = await prisma.order.findMany({ where: { conversationId: c.id }, include: { items: true } });
  const o = created[0] as (Order & { items: Array<{ sku: string | null; qty: number; unitPrice: number }> }) | undefined;
  ok(created.length === 1, "exactly one order linked to conversation", created.length);
  ok(o?.source === "INSTAGRAM" && o.deliveryType === "NP_BRANCH" && o.paymentType === "COD", "order source / delivery / payment");
  ok(o?.items[0]?.sku === "Q40-ROSE" && o.items[0].qty === 2 && o.items[0].unitPrice === 2200, "item price from catalog", o?.items);
  // Етап 10: доставка — за тарифами НП (оплачує покупець, не в сумі); наложка — передоплата 200 грн.
  ok(o?.subtotal === 4400 && o.shippingCost === 0 && o.codFee === 0 && o.total === 4400 && o.prepayRequired === 200, "totals: 4400, доставка за тарифами НП, передоплата 200", o && { s: o.subtotal, sh: o.shippingCost, c: o.codFee, t: o.total, p: o.prepayRequired });
  ok(notified.orders.length === ordersBefore + 1 && notified.orders.at(-1)?.id === o?.id, "Telegram groups notified about the order");
  ok(!!c.customerId && c.customerId === o?.customerId, "conversation linked to customer");

  const out = await prisma.message.findMany({ where: { conversationId: c.id, direction: "OUT" } });
  ok(out.length === 1 && out[0]!.author === "ai" && out[0]!.text.includes(o?.number ?? "§"), "OUT message stored, author ai, has order number", out);
  ok(sender.sent.length === sentBefore + 1 && sender.sent.at(-1)!.target.externalThreadId === threadId, "reply sent to the customer's thread");
  ok(c.status === "WAITING" && c.unreadCount === 0 && c.aiEnabled, "conversation: waiting for customer, read, AI still on", c);

  // Повтор того самого create_order (модель «забула») — другого замовлення не буде.
  const again = scripted([
    () => msg([toolUse("create_order", orderInput)], "tool_use"),
    () => msg([text("Ваше замовлення вже оформлене.")], "end_turn"),
  ]);
  const r5 = await build(again.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "То що, оформили?" });
  if (r5.status === "ai") await r5.done;
  const res = toolResults(again.calls[1]!).at(-1)!;
  ok(res.content.includes("вже існує") && (await prisma.order.count({ where: { conversationId: c.id } })) === 1, "create_order is idempotent per conversation", res);
}

// ── 2. Немає в наявності → is_error, замовлення немає ────────
async function outOfStock() {
  const { llm, calls } = scripted([
    () =>
      msg([toolUse("create_order", {
        first_name: "Іван", last_name: "Петренко", phone: "+380501112233", city_name: "Львів", city_ref: null,
        delivery_type: "NP_POSTOMAT", warehouse_number: "12345", warehouse_ref: null, warehouse_text: null, courier_address: null,
        payment_type: "PREPAID", items: [{ sku: "PT30-BLACK", qty: 1 }], comment: null,
      })], "tool_use"),
    () => msg([text("На жаль, ProTour 30oz чорного зараз немає в наявності. Можу запропонувати інший колір?")], "end_turn"),
  ]);
  const r = await build(llm).execute({ channel: "FACEBOOK", externalThreadId: thread(), externalId: "m-oos", text: "Хочу ProTour чорний" });
  if (r.status === "ai") await r.done;
  const res = toolResults(calls[1]!)[0]!;
  ok(res.is_error === true && res.content.includes("немає в наявності"), "out-of-stock create_order → tool error", res);
  ok(r.status === "ai" && (await prisma.order.count({ where: { conversationId: cid(r) } })) === 0, "no order created for out-of-stock item");
}

// ── 3. Передача менеджеру ────────────────────────────────────
async function handoff() {
  const { llm, calls } = scripted([
    () => msg([toolUse("handoff_to_manager", { reason: "b2b", summary: "ТОВ просить 50 шт. з рахунком, ЄДРПОУ 12345678" })], "tool_use"),
    () => msg([text("Дякуємо! Передаю Ваш запит менеджеру — він відповість найближчим часом.")], "end_turn"),
  ]);
  const uc = build(llm);
  const alertsBefore = notified.alerts.length;
  const r = await uc.execute({ channel: "INSTAGRAM", externalThreadId: thread(), externalId: "m-b2b", text: "Потрібно багато термосів на нашу фірму, хочемо оформити все офіційно" });
  if (r.status === "ai") await r.done;
  const c = await conv(cid(r));
  ok(!c.aiEnabled && c.status === "OPEN", "handoff: AI off, conversation open for manager", c);
  ok(notified.alerts.slice(alertsBefore).some((a) => a.text.includes("Потрібен менеджер") && a.text.includes("ЄДРПОУ")), "handoff: Telegram alert with summary");
  const out = await prisma.message.findMany({ where: { conversationId: c.id, direction: "OUT" } });
  ok(out.length === 1 && out[0]!.author === "ai", "handoff: customer told a manager will reply");

  const next = await uc.execute({ channel: "INSTAGRAM", externalThreadId: c.externalThreadId, externalId: "m-b2b-2", text: "Чекаю" });
  ok(next.status === "manager" && calls.length === 2, "after handoff AI stays silent", { status: next.status, calls: calls.length });
}

// ── 4. Без ключа API ─────────────────────────────────────────
async function noKey() {
  const uc = build(null);
  const alertsBefore = notified.alerts.length;
  const threadId = thread();
  const r = await uc.execute({ channel: "FACEBOOK", externalThreadId: threadId, externalId: "m-nokey-1", text: "Добрий вечір, є доставка в Одесу?" });
  const r2 = await uc.execute({ channel: "FACEBOOK", externalThreadId: threadId, externalId: "m-nokey-2", text: "Алло" });
  ok(r.status === "manager" && r2.status === "manager", "no ANTHROPIC_API_KEY → manager handles");
  const alerts = notified.alerts.slice(alertsBefore);
  ok(alerts.length === 1 && alerts[0]!.text.includes("Одесу"), "one Telegram alert per unread streak (no spam)", alerts);
  const c = await conv(cid(r));
  ok(c.status === "OPEN" && c.unreadCount === 2, "conversation open with 2 unread", c);
  const dup = await uc.execute({ channel: "FACEBOOK", externalThreadId: threadId, externalId: "m-nokey-1", text: "Добрий вечір, є доставка в Одесу?" });
  ok(dup.status === "duplicate", "same mid twice → duplicate ignored");
}

// ── 5. Блокування: друге повідомлення під час відповіді ──────
async function lock() {
  let n = 0;
  const { llm, calls } = scripted([() => msg([text(`Відповідь ${++n}`)], "end_turn"), () => msg([text(`Відповідь ${++n}`)], "end_turn")], 150);
  const uc = build(llm);
  const threadId = thread();
  const a = await uc.execute({ channel: "TELEGRAM", externalThreadId: threadId, externalId: "1", text: "Привіт" });
  await new Promise((r) => setTimeout(r, 40)); // агент уже «думає» над першим
  const b = await uc.execute({ channel: "TELEGRAM", externalThreadId: threadId, externalId: "2", text: "А ще питання: яка там кришка?" });
  if (a.status === "ai") await a.done;
  if (b.status === "ai") await b.done;
  ok(calls.length === 2, "two messages → exactly two sequential runs, no parallel double reply", calls.length);
  const second = calls[1]?.messages.filter((m) => m.role !== "system").map((m) => [m.role, String(m.content)]);
  ok(
    JSON.stringify(second) === JSON.stringify([["user", "Привіт"], ["assistant", "Відповідь 1"], ["user", "А ще питання: яка там кришка?"]]),
    "rerun sees: msg1 → reply1 → msg2 (reply anchored to the message it answered)",
    second,
  );
  const out = await prisma.message.findMany({ where: { conversation: { externalThreadId: threadId } , direction: "OUT" }, orderBy: { id: "asc" } });
  ok(out.map((m) => m.text).join("|") === "Відповідь 1|Відповідь 2", "both replies stored in order");

  // Аудит 22.12.2026: правило «до менеджера» (гравіювання) бачить і повідомлення, що прийшло під час відповіді ШІ.
  const h = scripted([() => msg([text("Вітаю!")], "end_turn")], 150);
  const uc2 = build(h.llm);
  const thread2 = thread();
  const a2 = await uc2.execute({ channel: "TELEGRAM", externalThreadId: thread2, externalId: "1", text: "Привіт" });
  await new Promise((r) => setTimeout(r, 40));
  const b2 = await uc2.execute({ channel: "TELEGRAM", externalThreadId: thread2, externalId: "2", text: "А ще питання: є гравіювання?" });
  if (a2.status === "ai") await a2.done;
  if (b2.status === "ai") await b2.done;
  const c2 = await conv(cid(a2));
  ok(h.calls.length === 1 && c2.status === "OPEN" && c2.unreadCount > 0, "mid-run «гравіювання» → manager by rule, no second LLM call, dialog stays unread", { calls: h.calls.length, status: c2.status, unread: c2.unreadCount });
}

// ── 5б. Аудит 22.12.2026: клієнт написав, поки ШІ оформлював замовлення й надсилав посилання на оплату ──
// Раніше посилання (без meta.replyTo) ставало «останнім словом» після нового повідомлення клієнта —
// повторний запуск вирішував «нічого нового», і питання лишалось без відповіді.
async function lockWithPayLink() {
  const PAY = "https://pay.mbnk.biz/test-midrun";
  const { llm, calls } = scripted(
    [
      () => msg([toolUse("create_order", {
        first_name: "Ірина", last_name: "Тестова", phone: "+380670000002", city_name: "Київ", city_ref: "CITY-KYIV", delivery_type: "NP_BRANCH",
        warehouse_ref: "WH-5", warehouse_number: "5", warehouse_text: "Відділення №5: вул. Федорова, 32", courier_address: null, payment_type: "COD",
        items: [{ sku: "Q40-ROSE", qty: 1 }], comment: null,
      })], "tool_use"),
      () => msg([toolUse("send_requisites", { amount: 200 })], "tool_use"),
      () => msg([text("Замовлення оформлено, посилання на оплату надіслала.")], "end_turn"),
      () => msg([text("Так, трубочка в комплекті.")], "end_turn"),
    ],
    120,
  );
  const uc = new HandleIncomingMessageUseCase({
    conversations,
    notifier,
    agent: new SalesAgent({ llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 6, catalog, np, orders, conversations, notifier, requisites: async () => "x", paymentLink: async () => PAY }),
  });
  const threadId = thread();
  const a = await uc.execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "Оформлюю рожевий, відділення 5, наложка." });
  await new Promise((r) => setTimeout(r, 60)); // ШІ ще оформлює замовлення
  const b = await uc.execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "А трубочка йде в комплекті?" });
  if (a.status === "ai") await a.done;
  if (b.status === "ai") await b.done;
  const c = await conv(cid(a));
  const out = await prisma.message.findMany({ where: { conversationId: c.id, direction: "OUT" }, orderBy: { id: "asc" } });
  ok(out.some((m) => m.text.includes(PAY)), "mid-run: pay link was sent in the first run", out.map((m) => m.text.slice(0, 40)));
  ok(calls.length === 4, "mid-run: the message that arrived during the run gets its own run (was skipped as «nothing new»)", calls.length);
  const last = calls[3]?.messages.filter((m) => m.role !== "system").at(-1);
  ok(last?.role === "user" && String(last.content).includes("трубочка"), "mid-run: rerun ends with the customer's new question", last);
  ok(out.at(-1)?.text === "Так, трубочка в комплекті.", "mid-run: the second question is answered", out.at(-1)?.text);
  const link = out.find((m) => m.text.includes(PAY));
  ok(typeof (link?.meta as { replyTo?: unknown } | null)?.replyTo === "string", "mid-run: pay link is anchored to the message it answers (meta.replyTo)", link?.meta);
  ok((await conv(c.id)).unreadCount === 0, "mid-run: both answered → nothing unread", (await conv(c.id)).unreadCount);
}

// ── 6. Відмова моделі → менеджер ─────────────────────────────
async function refusal() {
  const { llm } = scripted([() => msg([], "refusal")]);
  const r = await build(llm).execute({ channel: "INSTAGRAM", externalThreadId: thread(), externalId: "m-ref", text: "…" });
  if (r.status === "ai") await r.done;
  const c = await conv(cid(r));
  ok(!c.aiEnabled && (await prisma.message.count({ where: { conversationId: c.id, direction: "OUT" } })) === 0, "refusal → handoff, nothing sent to customer");
}

// ── 7. Помилка API → менеджер сповіщений, ШІ лишається увімкненим ──
async function apiError() {
  const llm: LlmCreate = async () => { throw new Error("529 overloaded"); };
  const alertsBefore = notified.alerts.length;
  const r = await build(llm).execute({ channel: "INSTAGRAM", externalThreadId: thread(), externalId: "m-err", text: "Добрий день" });
  if (r.status === "ai") await r.done;
  const c = await conv(cid(r));
  ok(c.aiEnabled && notified.alerts.slice(alertsBefore).some((a) => a.text.includes("не зміг відповісти")), "API error → manager alerted, AI stays on");
}

// ── 8. Захист від дублів замовлення та спаму реквізитів ──────
async function duplicateAndRequisitesGuards() {
  const REQ = "ФОП Тест, IBAN UA000000000000TEST";
  // 18.12.2026: клієнту — лише посилання на оплату карткою (monobank), реквізити ФОП не надсилаються.
  const PAY = "https://pay.mbnk.biz/test-inv";
  const linkAmounts: number[] = [];
  const paymentLink = async (o: { amountUah: number }) => { linkAmounts.push(o.amountUah); return PAY; };
  const reqCount = (id: bigint) => prisma.message.count({ where: { conversationId: id, direction: "OUT", text: { contains: PAY } } });
  const buildReq = (llm: LlmCreate) =>
    new HandleIncomingMessageUseCase({
      conversations,
      notifier,
      agent: new SalesAgent({ llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 6, catalog, np, orders, conversations, notifier, requisites: async () => REQ, paymentLink }),
    });
  const threadId = thread();
  const base = {
    first_name: "Марія", last_name: "Коваль", phone: "+380931112233",
    city_name: "Київ", city_ref: "CITY-KYIV", delivery_type: "NP_BRANCH",
    warehouse_ref: "WH-5", warehouse_text: "Відділення №5: вул. Федорова, 32",
    courier_address: null, payment_type: "COD", items: [{ sku: "Q40-ROSE", qty: 1 }], comment: null,
  };

  // Хід 1: створення замовлення + реквізити
  const t1 = scripted([
    () => msg([toolUse("create_order", { ...base, warehouse_number: "5" })], "tool_use"),
    // Аудит 18.12.2026: клієнт «попросив» 1 грн — сума все одно з замовлення (передоплата 200).
    () => msg([toolUse("send_requisites", { amount: 1 })], "tool_use"),
    () => msg([text("Готово, чекаємо чек.")], "end_turn"),
  ]);
  const r1 = await buildReq(t1.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "Оформлюю, відділення 5, наложка." });
  if (r1.status === "ai") await r1.done;
  const c = await conv(cid(r1));
  ok((await prisma.order.count({ where: { conversationId: c.id } })) === 1, "guard: first order created");
  ok(!!(await conv(c.id)).requisitesSentAt, "guard: requisitesSentAt set after send_requisites");
  ok((await reqCount(c.id)) === 1, "guard: requisites sent exactly once");
  const reqMsg = await prisma.message.findFirst({ where: { conversationId: c.id, direction: "OUT", text: { contains: PAY } } });
  ok(!!reqMsg?.text?.includes("200 грн") && linkAmounts.join() === "200", "amount: server uses order prepay (200), not the AI's number (1)", { text: reqMsg?.text?.slice(0, 80), linkAmounts });
  ok(!!reqMsg && !reqMsg.text.includes("IBAN") && !reqMsg.text.includes("ФОП") && !(await prisma.message.count({ where: { conversationId: c.id, text: { contains: "IBAN UA000000000000TEST" } } })), "pay: only the card link, FOP requisites are never sent");

  // Хід 2: той самий товар, інше відділення — замовлення ОНОВЛЮЄТЬСЯ на місці, без дубля
  const t2 = scripted([
    () => msg([toolUse("create_order", { ...base, warehouse_number: "7", warehouse_ref: "WH-7" })], "tool_use"),
    () => msg([text("Оновив відділення на 7.")], "end_turn"),
  ]);
  const r2 = await buildReq(t2.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "Ой, краще на відділення 7." });
  if (r2.status === "ai") await r2.done;
  const res2 = toolResults(t2.calls[1]!).at(-1)!;
  ok(res2.content.includes("оновлено") && !res2.content.includes("Замовлення створено"), "revise: same items + new warehouse → order updated in place", res2.content.slice(0, 120));
  ok((await prisma.order.count({ where: { conversationId: c.id } })) === 1, "revise: still exactly one order after warehouse change");
  const upd = await prisma.order.findFirstOrThrow({ where: { conversationId: c.id } });
  ok(upd.warehouseNumber === "7", "revise: warehouse actually updated on the order", upd.warehouseNumber);

  // Хід 2b: змінився товар (кількість) — автоматично НЕ оновлюємо, передаємо менеджеру
  const t2b = scripted([
    () => msg([toolUse("create_order", { ...base, warehouse_number: "7", warehouse_ref: "WH-7", items: [{ sku: "Q40-ROSE", qty: 2 }] })], "tool_use"),
    () => msg([text("Передаю менеджеру — зміна товару.")], "end_turn"),
  ]);
  const r2b = await buildReq(t2b.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "Давайте дві штуки." });
  if (r2b.status === "ai") await r2b.done;
  const res2b = toolResults(t2b.calls[1]!).at(-1)!;
  ok(res2b.content.includes("Автоматично змінити не можна") && !res2b.content.includes("Замовлення створено"), "revise: item change → handoff, no duplicate", res2b.content.slice(0, 140));
  ok((await prisma.order.count({ where: { conversationId: c.id } })) === 1, "revise: still one order after item-change attempt");
  const stillOne = await prisma.order.findFirstOrThrow({ where: { conversationId: c.id }, include: { items: true } });
  ok(stillOne.items.length === 1 && stillOne.items[0]!.qty === 1, "revise: items untouched when change needs a manager", stillOne.items.map((i) => i.qty));

  // 26.12.2026: змінились місто, ПІБ, оплата — раніше це губилось як «вже існує».
  const once = async (input: Record<string, unknown>, more: Array<() => ReturnType<typeof msg>> = []) => {
    const t = scripted([() => msg([toolUse("create_order", input)], "tool_use"), ...more, () => msg([text("Готово.")], "end_turn")]);
    const r = await buildReq(t.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "Змініть, будь ласка." });
    if (r.status === "ai") await r.done;
    return toolResults(t.calls[1]!).at(-1)!.content;
  };
  const wh7 = { ...base, warehouse_number: "7", warehouse_ref: "WH-7" };
  const rc = await once({ ...wh7, city_name: "Львів", last_name: "Ковальчук", intent: "change" });
  const moved = await prisma.order.findFirstOrThrow({ where: { conversationId: c.id }, include: { events: { orderBy: { id: "desc" }, take: 1 } } });
  ok(rc.includes("оновлено") && moved.cityName === "Львів" && moved.lastName === "Ковальчук", "change: city and name are saved", { rc, city: moved.cityName });
  ok(JSON.stringify(moved.events[0]!.payload).includes("місто: Київ→Львів"), "change: the group note names the city", moved.events[0]);
  const links0 = await reqCount(c.id);
  const lviv = { ...wh7, city_name: "Львів", last_name: "Ковальчук" };
  const rp = await once({ ...lviv, payment_type: "PREPAID", intent: "change" }, [() => msg([toolUse("send_requisites", { amount: 1 })], "tool_use")]);
  const full = await prisma.order.findFirstOrThrow({ where: { conversationId: c.id } });
  ok(rp.includes("send_requisites") && full.paymentType === "PREPAID" && linkAmounts.at(-1) === full.total && (await reqCount(c.id)) === links0 + 1, "change: COD → full payment sends a new link for the full sum", { linkAmounts });

  // Те саме подрузі: перше замовлення не переписуємо.
  const friend = { ...wh7, first_name: "Ірина", last_name: "Бойко", phone: "+380670000977" };
  const ask = await once(friend);
  ok(ask.includes("Запитай клієнта") && (await prisma.order.count({ where: { conversationId: c.id } })) === 1, "friend: no intent → the bot asks, nothing is overwritten", ask);
  const mk = await once({ ...friend, intent: "new" });
  const two = await prisma.order.findMany({ where: { conversationId: c.id }, orderBy: { id: "asc" } });
  ok(mk.includes("Замовлення створено") && two.length === 2 && two[0]!.lastName === "Ковальчук" && two[1]!.lastName === "Бойко", "friend: intent new → a separate order, the first one is intact", mk);
  const again = await once({ ...lviv, payment_type: "PREPAID", intent: "new" });
  ok(again.includes("вже існує") && (await prisma.order.count({ where: { conversationId: c.id } })) === 2, "friend: repeating the first order does not touch the second", again);
  await prisma.order.update({ where: { id: two[0]!.id }, data: { prepaidAmount: 200 } });
  await prisma.order.update({ where: { id: two[1]!.id }, data: { status: "CANCELLED" } });
  const paidMove = await once({ ...friend, last_name: "Шевчук", phone: "+380670000978", intent: "change" });
  ok(paidMove.includes("handoff_to_manager") && (await prisma.order.findUniqueOrThrow({ where: { id: two[0]!.id } })).lastName === "Ковальчук", "paid-in order is not rewritten to another person", paidMove);

  // Хід 3: повторне send_requisites — не спамимо
  const before = await reqCount(c.id);
  const t3 = scripted([
    () => msg([toolUse("send_requisites", { amount: 200 })], "tool_use"),
    () => msg([text("Реквізити вже надсилав вище.")], "end_turn"),
  ]);
  const r3 = await buildReq(t3.llm).execute({ channel: "INSTAGRAM", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: "А куди платити?" });
  if (r3.status === "ai") await r3.done;
  const res3 = toolResults(t3.calls[1]!).at(-1)!;
  ok(res3.content.includes("надсилалося в цьому діалозі раніше"), "guard: repeat send_requisites blocked", res3.content.slice(0, 120));
  ok((await reqCount(c.id)) === before, "guard: no second requisites message sent");
}

// ── 27.12.2026: Instagram / Facebook — скасування текстом, попередження про помічника, одна відповідь на кілька повідомлень ──
async function cancelByText() {
  for (const t of ["Так", "так, скасуйте", "Да, пожалуйста", "Отмените.", "ок 👍"]) ok(cancelAnswer(t) === "yes", `cancelAnswer yes: ${t}`);
  for (const t of ["Ні", "нет, оставьте", "Не скасовуйте"]) ok(cancelAnswer(t) === "no", `cancelAnswer no: ${t}`);
  for (const t of ["Так, але спершу скажіть ціну", "не треба", "Дякую", "Так, хочу червону", ""]) ok(cancelAnswer(t) === null, `cancelAnswer unclear: ${t}`);

  const admin: string[] = [];
  const customerOrders = new CustomerOrders({ prisma, orders, conversations, admins: () => ({ send: async (t: string) => { admin.push(t); return 1; } }) });
  const run = async (threadId: string, textIn: string, steps: Parameters<typeof scripted>[0]) => {
    const s = scripted(steps);
    const agent = new SalesAgent({ llm: s.llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 6, catalog, np, orders, conversations, notifier, customerOrders, disclose: (c) => c === "FACEBOOK" });
    const r = await new HandleIncomingMessageUseCase({ conversations, notifier, agent }).execute({ channel: "FACEBOOK", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: textIn });
    if (r.status === "ai") await r.done;
    return { calls: s.calls, id: cid(r) };
  };
  const outs = (id: bigint) => prisma.message.findMany({ where: { conversationId: id, direction: "OUT" }, orderBy: { id: "asc" } });
  const mkOrder = async (id: bigint, n: number, extra: Record<string, unknown> = {}) =>
    prisma.order.create({ data: { number: `TST-${Date.now()}${n}`, conversationId: id, source: "FACEBOOK", firstName: "Тест", lastName: "Тестова", phone: "+380670000000", cityName: "Київ", paymentType: "COD", subtotal: 2200, total: 2200, prepayRequired: 200, items: { create: [{ sku: "Q40-ROSE", name: "Quencher", qty: 1, unitPrice: 2200 }] }, ...extra } });
  const cancelCall = () => msg([toolUse("cancel_order", { order_number: null })], "tool_use");

  const th = thread();
  const hi = await run(th, "Доброго дня", [() => msg([text("Вітаю💖 Яка модель Вас цікавить?")], "end_turn")]);
  ok((await outs(hi.id))[0]!.text.startsWith(AI_DISCLOSURE), "first AI message discloses the assistant");
  const o = await mkOrder(hi.id, 1);
  const ask = await run(th, "Все я передумала, денег нет", [cancelCall]);
  let last = (await outs(hi.id)).at(-1)!;
  ok(ask.calls.length === 1 && /Скасувати замовлення/.test(last.text) && !last.text.includes(AI_DISCLOSURE), "refusal → server asks once, no second disclosure", last.text);
  ok(!JSON.stringify(ask.calls[0]!.messages).includes("автоматичний помічник StanSmay"), "disclosure is not in the model history");
  ok((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status === "NEW", "not cancelled before «так»");
  ok((await conv(hi.id)).aiEnabled, "AI stays on");
  const yes = await run(th, "Так", []);
  last = (await outs(hi.id)).at(-1)!;
  ok(yes.calls.length === 0 && (await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status === "CANCELLED" && /скасовано/.test(last.text), "«так» → cancelled by the server, no model call", last.text);
  ok(admin.length === 1 && /у Facebook/.test(admin[0]!), "admins told once", admin);

  // «ні» — лишається; оплачене — лише менеджер; оплата між питанням і «так» — не скасовуємо
  const o2 = await mkOrder(hi.id, 2);
  await run(th, "Скасуйте", [cancelCall]);
  await run(th, "Ні", []);
  ok((await prisma.order.findUniqueOrThrow({ where: { id: o2.id } })).status === "NEW", "«ні» keeps the order");
  await run(th, "Все ж скасуйте", [cancelCall]);
  await prisma.order.update({ where: { id: o2.id }, data: { prepaidAmount: 200 } });
  const late = await run(th, "Так", [() => msg([toolUse("cancel_order", { order_number: null })], "tool_use"), () => msg([text("Уточню.")], "end_turn")]);
  ok(late.calls.length === 2 && toolResults(late.calls[1]!).at(-1)!.content.includes("лише менеджер") && (await prisma.order.findUniqueOrThrow({ where: { id: o2.id } })).status === "NEW", "paid meanwhile → not cancelled, goes to the model");
}

async function quietWindow() {
  const s = scripted([() => msg([text("Червона ProTour — 2999 грн.")], "end_turn")]);
  const agent = new SalesAgent({ llm: s.llm, model: "claude-opus-5-5", effort: "medium", maxIterations: 6, catalog, np, orders, conversations, notifier });
  const uc = new HandleIncomingMessageUseCase({ conversations, notifier, agent, quietMs: () => 300 });
  const threadId = thread();
  const done: Promise<void>[] = [];
  let id = 0n;
  for (const t of ["Доброго дня", "Хочу чашку", "Червону", "Можна фото"]) {
    const r = await uc.execute({ channel: "FACEBOOK", externalThreadId: threadId, externalId: `mid-${randomUUID()}`, text: t });
    if (r.status === "ai") done.push(r.done);
    id = cid(r);
    await new Promise((r2) => setTimeout(r2, 100));
  }
  await Promise.all(done);
  ok(s.calls.length === 1 && (await prisma.message.count({ where: { conversationId: id, direction: "OUT" } })) === 1, "4 quick messages → one reply", s.calls.length);
  ok(JSON.stringify(s.calls[0]!.messages).includes("Можна фото"), "the reply sees all of them");
}

try {
  await fullOrderFlow();
  await outOfStock();
  await handoff();
  await noKey();
  await lock();
  await lockWithPayLink();
  await refusal();
  await apiError();
  await duplicateAndRequisitesGuards();
  await cancelByText();
  await quietWindow();
} catch (e) {
  failed++;
  console.log("❌ crashed:", e instanceof Error ? e.stack : e);
} finally {
  // прибираємо тестові дані
  const convs = await prisma.conversation.findMany({ where: { externalThreadId: { startsWith: "test-" } }, select: { id: true } });
  const ids = convs.map((c) => c.id);
  const testOrders = await prisma.order.findMany({ where: { conversationId: { in: ids } }, select: { id: true, customerId: true } });
  await prisma.orderItem.deleteMany({ where: { orderId: { in: testOrders.map((o) => o.id) } } }).catch(() => {});
  await prisma.orderEvent.deleteMany({ where: { orderId: { in: testOrders.map((o) => o.id) } } }).catch(() => {});
  await prisma.order.deleteMany({ where: { id: { in: testOrders.map((o) => o.id) } } }).catch(() => {});
  await prisma.conversation.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  await closePrisma();
}

console.log(`${failed === 0 ? "✅" : "❌"} agent: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
