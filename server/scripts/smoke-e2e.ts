/**
 * End-to-end smoke test — one real order in, one real bot reply out.
 *
 * Drives the ACTUAL grammY handlers (`registerHandlers`) with synthetic Telegram
 * updates, so the path under test is the production one: parser → IngestMessage
 * → draft in Postgres → inline button → CreateTtn → Nova Poshta → reply text.
 *
 * Nothing leaves the machine: an API transformer intercepts every Telegram call
 * and returns a canned response, so `TG_BOT_TOKEN` is never used against
 * api.telegram.org. Nova Poshta runs in MOCK mode (empty NP_API_KEY), so the TTN
 * is a fake `9999…` number and nobody is charged.
 *
 * Requires a reachable Postgres and Redis (DATABASE_URL / REDIS_URL) with
 * migrations applied — see DEPLOY-CLOUD.md. Run:
 *   npm run smoke:e2e
 *
 * Exit code 0 = every step passed; 1 = something broke (details printed).
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import type { Message, Update, UserFromGetMe } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { TelegramBot } from "../src/infrastructure/telegram/TelegramBot.js";
import { registerHandlers } from "../src/presentation/bot/handlers.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { isMockMode } from "../src/infrastructure/nova-poshta/np-mock.js";
import { TelegramOrderNotifier } from "../src/infrastructure/telegram/TelegramOrderNotifier.js";

// ── Tiny assert harness, same ✅/❌ convention as the other test files ──
let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}${detail ? `\n   ${detail}` : ""}`);
  }
}

/** Every Telegram API call the handlers made, in order. */
type ApiCall = { method: string; payload: Record<string, unknown> };
const calls: ApiCall[] = [];

const CHAT_ID = -1001234567890; // a group, like the real order chat
const USER_ID = 7714034244;
const BOT_INFO: UserFromGetMe = {
  id: 999_000_111,
  is_bot: true,
  first_name: "SmokeBot",
  username: "smoke_bot",
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
  can_connect_to_business: false,
  can_manage_bots: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_main_web_app: false,
};

/** A realistic Ukrainian order, in the format the parser is built for. */
const ORDER_TEXT = ["Іванова Олена Петрівна", "+380501234567", "Київ № 5", "Опл 2500"].join("\n");

/** Кожен update — з новим id: бот відкидає повтори (TelegramBot, захист від подвійної обробки). */
let nextUpdateId = 1;

function messageUpdate(text: string, messageId: number): Update {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: CHAT_ID, type: "supergroup", title: "Замовлення" },
      from: { id: USER_ID, is_bot: false, first_name: "Софія", username: "shop_owner", language_code: "uk" },
      text,
    } as Message,
  } as Update;
}

function callbackUpdate(data: string, messageId: number, chatId = CHAT_ID, userId = USER_ID): Update {
  return {
    update_id: nextUpdateId++,
    callback_query: {
      id: "cb-1",
      chat_instance: "ci-1",
      from: { id: userId, is_bot: false, first_name: "Софія", username: "shop_owner", language_code: "uk" },
      message: {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: "supergroup", title: "Замовлення" },
        from: BOT_INFO,
        text: "preview",
      } as Message,
      data,
    },
  } as Update;
}

/** Pulls `create:<id>` out of whatever inline keyboard the preview carried. */
function findCallbackData(payload: Record<string, unknown>, prefix: string): string | null {
  const markup = payload.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] } | undefined;
  for (const row of markup?.inline_keyboard ?? []) {
    for (const btn of row) {
      if (btn.callback_data?.startsWith(prefix)) return btn.callback_data;
    }
  }
  return null;
}

async function main(): Promise<void> {
  console.log("\n=== E2E smoke: order message → bot reply ===\n");

  const container = await buildContainer();
  assert(isMockMode(), "Nova Poshta is in MOCK mode (no real TTN will be billed)");

  const telegramBot = new TelegramBot(process.env.TG_BOT_TOKEN!, container.rateLimiter);

  // Intercept every outbound Telegram call — nothing reaches api.telegram.org.
  telegramBot.bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (method === "sendMessage" || method === "editMessageText") {
      return {
        ok: true,
        result: {
          message_id: 1000 + calls.length,
          date: Math.floor(Date.now() / 1000),
          chat: { id: CHAT_ID, type: "supergroup" },
          text: String((payload as { text?: string }).text ?? ""),
        },
      } as never;
    }
    return { ok: true, result: true } as never;
  });

  // handleUpdate() needs bot info; normally getMe() fills it during start().
  telegramBot.bot.botInfo = BOT_INFO;
  registerHandlers(telegramBot.bot, {
    ingest: container.ingestMessageUseCase,
    createTtn: container.createTtnUseCase,
    draftRepo: container.draftRepo,
    np: container.np,
    createTtnForOrder: container.createTtnForOrder,
    orderChats: [CHAT_ID],
    adminIds: [],
  });

  // ── Signal 1: the order message ──────────────────────────────────
  console.log("--- signal 1: order message ---");
  await telegramBot.bot.handleUpdate(messageUpdate(ORDER_TEXT, 501));

  const preview = calls.find((c) => c.method === "sendMessage");
  assert(!!preview, "bot answered the order with a message");
  if (!preview) return;

  const previewText = String(preview.payload.text ?? "");
  console.log("\n<<< bot replied >>>\n" + previewText + "\n");

  assert(previewText.includes("Іванова Олена Петрівна"), "preview echoes the recipient name");
  assert(previewText.includes("380501234567"), "preview echoes the phone");
  assert(previewText.includes("Київ"), "preview echoes the city");
  assert(previewText.includes("2500"), "preview echoes the cost");

  const createData = findCallbackData(preview.payload, "create:");
  assert(!!createData, "preview offers the «Створити ТТН» button", "no create:<id> in the inline keyboard");
  if (!createData) return;

  // ── Audit 2026-12-18: a forged button press from a foreign chat is refused ──
  console.log("--- signal 1b: forged «Створити ТТН» from another chat ---");
  calls.length = 0;
  const beforeForged = await container.draftRepo.findById(BigInt(createData.split(":")[1]));
  await telegramBot.bot.handleUpdate(callbackUpdate(createData, 1001, -100999000111, 777000111));
  const refused = calls.find((c) => c.method === "answerCallbackQuery");
  assert(
    !calls.some((c) => c.method === "editMessageText") && String(refused?.payload.text ?? "").includes("Немає доступу"),
    "a press from a foreign chat is refused (no TTN, no edit)",
    calls.map((c) => c.method).join(","),
  );
  const stillPending = await container.draftRepo.findById(BigInt(createData.split(":")[1]));
  assert(stillPending?.status === beforeForged?.status, "the draft is untouched after the forged press", `before: ${beforeForged?.status}, after: ${stillPending?.status}`);

  // ── Signal 2: pressing «Створити ТТН» ────────────────────────────
  console.log(`--- signal 2: pressing the button (${createData}) ---`);
  calls.length = 0;
  await telegramBot.bot.handleUpdate(callbackUpdate(createData, 1001));

  const edits = calls.filter((c) => c.method === "editMessageText");
  assert(edits.length > 0, "bot edited the preview after the button press");
  const finalText = String(edits.at(-1)?.payload.text ?? "");
  console.log("\n<<< bot replied >>>\n" + finalText + "\n");

  const ttn = finalText.match(/\b(\d{10,14})\b/)?.[1] ?? "";
  assert(/^9999/.test(ttn), "a mock TTN was issued (starts with 9999)", `got: ${ttn || "no number in reply"}`);
  assert(!finalText.includes("❌"), "the final reply is not an error");

  // ── The draft must have actually moved on in Postgres ────────────
  const draftId = BigInt(createData.split(":")[1]);
  const draft = await container.draftRepo.findById(draftId);
  assert(draft?.status === "TTN_CREATED", "draft is TTN_CREATED in Postgres", `status: ${draft?.status}`);

  const shipment = ttn ? await container.shipmentRepo.findByTtn(ttn) : null;
  assert(!!shipment, "shipment row was persisted", `ttn ${ttn} not found`);

  // ── Idempotency: the same message twice must not double-charge ───
  console.log("--- signal 3: the same order resent (idempotency) ---");
  calls.length = 0;
  await telegramBot.bot.handleUpdate(messageUpdate(ORDER_TEXT, 501));
  const resendCreate = calls
    .filter((c) => c.method === "sendMessage")
    .map((c) => findCallbackData(c.payload, "create:"))
    .find(Boolean);
  assert(
    resendCreate === null || resendCreate === undefined || resendCreate === createData,
    "resending the same message reuses the same draft (no duplicate TTN)",
    `first: ${createData}, second: ${resendCreate}`,
  );

  // ── Signal 4: site order duplicated into two groups ──────────────
  console.log("--- signal 4: site order → Telegram groups → «Створити ТТН» ---");
  calls.length = 0;
  const OTHER_CHAT = -1009876543210;
  const notifier = new TelegramOrderNotifier(telegramBot.bot.api, [CHAT_ID, OTHER_CHAT], "https://hub.example.com");
  const created = await container.orderService.create(
    {
      externalId: `smoke:${Date.now()}`,
      source: "SITE",
      firstName: "Олена",
      lastName: "Коваль",
      phone: "0671234567",
      deliveryType: "NP_BRANCH",
      cityName: "Київ",
      warehouseText: "Відділення №7",
      paymentType: "COD",
      items: [{ sku: "stanley-quencher-40", name: "Quencher 40oz", color: "Ваніль", qty: 1, unitPrice: 2200 }],
      codFee: 20,
    },
    "smoke",
  );
  assert(created.ok, "site order saved", created.ok ? "" : created.error.message);
  if (!created.ok) return;
  const order = created.value.order;
  await notifier.orderCreated(order);
  const sent = calls.filter((c) => c.method === "sendMessage");
  assert(sent.length === 2, "order duplicated into both groups", `sendMessage × ${sent.length}`);
  assert(sent.every((c) => String(c.payload.text).includes(order.number)), "group message carries the order number");
  const ttnBtn = findCallbackData(sent[0]?.payload ?? {}, "order_ttn:");
  assert(ttnBtn === `order_ttn:${order.id}`, "group message has «📦 Створити ТТН»", `got ${ttnBtn}`);

  // a stranger in another chat must not create a TTN
  calls.length = 0;
  await telegramBot.bot.handleUpdate(callbackUpdate(`order_ttn:${order.id}`, 2001, -100111, 42));
  const denied = calls.find((c) => c.method === "answerCallbackQuery");
  assert(String(denied?.payload.text ?? "").includes("Немає доступу"), "button is refused outside the order chats");

  calls.length = 0;
  await telegramBot.bot.handleUpdate(callbackUpdate(`order_ttn:${order.id}`, 2002));
  const after = await container.orderService.get(order.id);
  assert(after?.status === "SHIPPED", "order is SHIPPED after the button", `status: ${after?.status}`);
  const sh = after?.shipments[0];
  assert(!!sh && /^9999/.test(sh.ttn), "mock TTN stored on the order", `ttn: ${sh?.ttn}`);
  assert(sh?.codAmount === 2220, "COD amount = goods + COD fee (2200 + 20)", `codAmount: ${sh?.codAmount}`);
  assert(calls.some((c) => c.method === "editMessageReplyMarkup"), "button removed from the group message");

  // second press must not create a second TTN
  calls.length = 0;
  await telegramBot.bot.handleUpdate(callbackUpdate(`order_ttn:${order.id}`, 2002));
  const again = await container.orderService.get(order.id);
  assert((again?.shipments.length ?? 0) === 1, "second press does not create a second TTN");
  assert(calls.some((c) => c.method === "sendMessage" && String(c.payload.text).includes("вже є ТТН")), "second press explains the TTN exists");
}

main()
  .catch((e) => {
    failed++;
    console.error("\n❌ smoke test crashed:", e instanceof Error ? e.stack : String(e));
  })
  .finally(async () => {
    await closePrisma().catch(() => {});
    await closeRedis().catch(() => {});
    console.log(`\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed\n`);
    process.exit(failed === 0 ? 0 : 1);
  });
