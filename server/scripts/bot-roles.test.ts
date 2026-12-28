/**
 * Бот: клієнт ≠ адмін. Справжні grammY-обробники, фейковий Telegram API (нічого не йде в мережу).
 *   - клієнт /start → привітання магазину, без «ТТН» і службових команд;
 *   - клієнт не може стати адміном (/admin, /client, /register, /stats, /whoami, /test, /inventory — без службових відповідей);
 *   - довгий текст клієнта ніколи не йде в розбір замовлення на ТТН;
 *   - адмін /start → що бот йому надсилатиме.
 * Потрібні Postgres + Redis (як smoke:e2e). Запуск: TG_BOT_TOKEN=123:AAFake npx tsx scripts/bot-roles.test.ts
 */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import type { Message, Update, UserFromGetMe } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { TelegramBot } from "../src/infrastructure/telegram/TelegramBot.js";
import { registerHandlers, ADMIN_WELCOME } from "../src/presentation/bot/handlers.js";
import { Redis } from "ioredis";

let ok = 0, fail = 0;
const check = (name: string, cond: boolean, ev?: unknown) => {
  if (cond) { ok++; console.log("✅", name); } else { fail++; console.error("❌", name, JSON.stringify(ev ?? "").slice(0, 400)); }
};
const ADMIN = 111_000_001, CLIENT = 222_000_002, BUYER = 333_000_003, BUYER2 = 333_000_004, OWNER_OC = 444_000_005;
const GO1 = 555_000_006, GO2 = 555_000_007;
const BOT: UserFromGetMe = { id: 999_000_222, is_bot: true, first_name: "RolesBot", username: "roles_bot", can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false, can_connect_to_business: false, can_manage_bots: false, has_topics_enabled: false, allows_users_to_create_topics: false, has_main_web_app: false };
let n = 1;
const msg = (from: number, text: string): Update => ({
  update_id: n++,
  message: {
    message_id: n, date: Math.floor(Date.now() / 1000),
    chat: { id: from, type: "private", first_name: "T" },
    from: { id: from, is_bot: false, first_name: "T", language_code: "uk" },
    text,
    ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}),
  } as Message,
} as Update);

async function main() {
  // Ізоляція: ліміт частоти зберігається в Redis хвилину — повторний запуск поспіль не має «втикатися» в попередній.
  const r = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { lazyConnect: true, maxRetriesPerRequest: 1 });
  await r.connect().then(() => r.del(...[ADMIN, CLIENT, BUYER, BUYER2, OWNER_OC, GO1, GO2].map((id) => `rl:user:${id}`))).catch(() => undefined).finally(() => r.disconnect());
  const c = await buildContainer();
  const calls: Array<{ method: string; text: string; chat: unknown }> = [];
  const make = (customerChat: boolean, customerOrders?: unknown, extra?: Record<string, unknown>) => {
    const tg = new TelegramBot(process.env.TG_BOT_TOKEN!, c.rateLimiter);
    tg.bot.api.config.use(async (_p, method, payload) => {
      const p = payload as { text?: string; caption?: string; chat_id?: unknown };
      calls.push({ method, text: String(p.text ?? p.caption ?? ""), chat: p.chat_id });
      return { ok: true, result: method.startsWith("send") ? { message_id: 1, date: 0, chat: { id: p.chat_id, type: "private" }, text: "" } : true } as never;
    });
    tg.bot.botInfo = BOT;
    const seen: string[] = [];
    registerHandlers(tg.bot, {
      ingest: { execute: async () => { seen.push("ingest"); return { ok: false, error: new Error("x") } as never; } } as never,
      createTtn: c.createTtnUseCase, draftRepo: c.draftRepo, np: c.np, createTtnForOrder: c.createTtnForOrder,
      orderChats: [], adminIds: [ADMIN],
      ttnApproval: { mode: async () => "approval", request: async () => ({ ok: true, value: { already: false } }), decide: async () => { seen.push("decide"); return "ok"; } },
      ...(customerChat ? { customerChat: { execute: async (i: { text: string }) => { seen.push("ai"); seen.push("ai:" + i.text); } } as never } : {}),
      ...(customerOrders ? { customerOrders: customerOrders as never } : {}),
      ...(extra ?? {}),
    });
    return { bot: tg.bot, seen };
  };

  const STAFF = /ТТН|\/whoami|\/test|Chat ID|Підтримувані формати|адміністратор|Режим адміна|Режим клієнта|Підключати групи|Інвентаризац/i;
  for (const ai of [true, false]) {
    const { bot, seen } = make(ai);
    const label = ai ? "(ШІ увімкнено)" : "(ШІ вимкнено)";
    calls.length = 0;
    await bot.handleUpdate(msg(CLIENT, "/start"));
    const start = calls.map((x) => x.text).join("\n");
    check(`клієнт /start → привітання магазину ${label}`, calls.length > 0 && !STAFF.test(start), start);
    for (const cmd of ["/admin", "/client", "/register", "/stats", "/whoami", "/test", "/inventory"]) {
      calls.length = 0;
      await bot.handleUpdate(msg(CLIENT, cmd));
      const t = calls.map((x) => x.text).join("\n");
      check(`клієнт ${cmd} → без службових відповідей ${label}`, !STAFF.test(t) || /лише адміністратор/i.test(t) === false && !STAFF.test(t), t);
    }
    calls.length = 0;
    await bot.handleUpdate(msg(ai ? BUYER : BUYER2, "Іванова Олена Петрівна\n+380501234567\nКиїв № 5\nОпл 2500"));
    check(`текст клієнта не йде в розбір ТТН ${label}`, !seen.includes("ingest"), seen);
    check(`текст клієнта → ${ai ? "ШІ-продавець" : "підказка магазину"} ${label}`, ai ? seen.includes("ai") : calls.length > 0 && !STAFF.test(calls.map((x) => x.text).join("\n")), { seen, calls });
  }

  {
    // Робочі групи (Чеки, ПОСТАВКИ): навіть повідомлення адміна не розбирається як замовлення.
    const { bot, seen } = make(true);
    calls.length = 0;
    const g = msg(ADMIN, "Іванова Олена Петрівна\n+380501234567\nКиїв № 5\nОпл 2500") as { message: { chat: unknown } };
    g.message.chat = { id: -100777, type: "supergroup", title: "ПОСТАВКИ" };
    await bot.handleUpdate(g as Update);
    check("група не для замовлень: текст не йде в розбір ТТН і бот мовчить", !seen.includes("ingest") && calls.length === 0, { seen, calls });
    // Кнопки Posta: клієнт — відмова, адмін — рішення.
    const cb = (from: number, data: string): Update => ({
      update_id: n++,
      callback_query: { id: "cb" + n, chat_instance: "ci", from: { id: from, is_bot: false, first_name: "T" }, data,
        message: { message_id: 55, date: 0, chat: { id: -100555, type: "channel", title: "Posta" }, text: "card" } },
    } as unknown as Update);
    calls.length = 0;
    await bot.handleUpdate(cb(CLIENT, "ttnc_ok:1"));
    check("кнопка Posta від не-адміна → відмова, без рішення", !seen.includes("decide") && calls.some((c) => c.method === "answerCallbackQuery"), calls);
    await bot.handleUpdate(cb(ADMIN, "ttnc_ok:1"));
    check("кнопка Posta від адміна → рішення", seen.includes("decide"), seen);
  }

  {
    // 29.12.2026: «Завдання дня» — кнопки лише для адміна і лише в особистому чаті.
    const did: string[] = [];
    const tasks = { finish: async (d: string, done: boolean) => (did.push(`${d}:${done}`), "ok"), answered: async (id: string) => (did.push(id), "ok") };
    const { bot } = make(true, undefined, { tasks });
    const press = (from: number, data: string, chat: { id: number; type: string } = { id: from, type: "private" }): Update => ({
      update_id: n++,
      callback_query: { id: "cb" + n, chat_instance: "ci", from: { id: from, is_bot: false, first_name: "T" }, data, message: { message_id: 78, date: 0, chat, text: "tasks" } },
    } as unknown as Update);
    await bot.handleUpdate(press(CLIENT, "dt_ok:2026-12-29"));
    await bot.handleUpdate(press(ADMIN, "igc_ok:17900000000000001", { id: -100555, type: "supergroup" }));
    check("«Завдання дня»: клієнт або група → нічого", did.length === 0, did);
    calls.length = 0;
    await bot.handleUpdate(press(ADMIN, "dt_ok:2026-12-29"));
    await bot.handleUpdate(press(ADMIN, "dt_skip:2026-12-30"));
    await bot.handleUpdate(press(ADMIN, "igc_ok:17900000000000001"));
    check("«Завдання дня»: адмін → зроблено / пропущено / відповів", did.join() === "2026-12-29:true,2026-12-30:false,17900000000000001" && calls.some((c) => c.method === "deleteMessage"), { did, calls });
  }

  {
    // 18.12.2026: клієнт скасовує своє неоплачене замовлення кнопкою — лише з підтвердженням, лише своє, лише в особистих.
    const cancelled: string[] = [];
    const line = (id: bigint, cancellable: boolean) => ({ id, number: `SB-${id}`, status: "CONFIRMED", total: 2999, items: ["ProTour 30oz × 1"], ttn: null, paid: !cancellable, cancellable });
    const fake = {
      openForTg: async () => [line(5n, true)],
      ownedLine: async (tg: number, id: bigint) => (tg === OWNER_OC && id === 5n ? line(5n, true) : tg === OWNER_OC && id === 7n ? line(7n, false) : null),
      cancel: async (tg: number, id: bigint) => { cancelled.push(`${tg}:${id}`); return { ok: true as const, number: `SB-${id}`, toldInDialog: true }; },
    };
    const { bot } = make(true, fake);
    const cbq = (from: number, data: string, chat: { id: number; type: string } = { id: from, type: "private" }): Update => ({
      update_id: n++,
      callback_query: { id: "cb" + n, chat_instance: "ci", from: { id: from, is_bot: false, first_name: "Олена" }, data,
        message: { message_id: 77, date: 0, chat, text: "list" } },
    } as unknown as Update);
    calls.length = 0;
    await bot.handleUpdate(cbq(OWNER_OC, "oca:5"));
    const ask = calls.find((x) => x.method === "sendMessage");
    check("«Скасувати» → спершу питання з підтвердженням (нічого не скасовано)", !!ask && /Скасувати замовлення №5/.test(ask.text) && cancelled.length === 0, calls);
    calls.length = 0;
    await bot.handleUpdate(cbq(OWNER_OC, "oca:6"));
    check("чуже замовлення → відмова, без питання", !calls.some((x) => x.method === "sendMessage") && cancelled.length === 0, calls);
    calls.length = 0;
    await bot.handleUpdate(cbq(OWNER_OC, "oca:7"));
    check("оплачене → «скасовує менеджер», без питання", !calls.some((x) => x.method === "sendMessage") && cancelled.length === 0, calls);
    calls.length = 0;
    await bot.handleUpdate(cbq(OWNER_OC, "ocn:5"));
    check("«Ні, залишити» → нічого не скасовано", cancelled.length === 0 && calls.some((x) => x.method === "editMessageText" && /залишається/.test(x.text)), calls);
    await bot.handleUpdate(cbq(OWNER_OC, "ocx:5", { id: -100555, type: "supergroup" }));
    check("у групі кнопка не скасовує", cancelled.length === 0);
    calls.length = 0;
    await bot.handleUpdate(cbq(OWNER_OC, "ocx:5"));
    check("«Так, скасувати» → скасовано саме це замовлення цього клієнта", cancelled.join() === `${OWNER_OC}:5`, cancelled);
    calls.length = 0;
    await bot.handleUpdate(msg(OWNER_OC, "/order"));
    check("/order без замовлень у старому списку — кнопок не вигадує", !calls.some((x) => /Скасувати/.test(x.text)), calls);
  }

  // 26.12.2026: кнопка «Статус замовлення в Telegram» на сайті → /start ord_<мітка>.
  {
    const tokens: string[] = [];
    const linkBot = make(true, { openForTg: async () => [], ownedLine: async () => null, cancel: async () => null, linkByToken: async (_id: number, _t: string, tk: string) => (tokens.push(tk), { text: "LINK-REPLY", sent: tokens.length > 1 }) });
    calls.length = 0;
    await linkBot.bot.handleUpdate(msg(GO1, "/start ord_12_AbCdEfGhIjKlMnOpQrStUvWx"));
    check("/start ord_<мітка> → прив'язка, відповідь один раз, без ШІ", tokens[0] === "ord_12_AbCdEfGhIjKlMnOpQrStUvWx" && calls.filter((x) => x.text === "LINK-REPLY").length === 1 && !linkBot.seen.includes("ai"), { tokens, calls });
    calls.length = 0;
    await linkBot.bot.handleUpdate(msg(GO1, "/start ord_12_AbCdEfGhIjKlMnOpQrStUvWx"));
    check("статус уже надіслано діалогом → бот не дублює", !calls.some((x) => x.text === "LINK-REPLY"), calls);
  }

  // 21.12.2026: кнопка «Замовити в Telegram» на /go/ → /start go_<артикул>: бот знає модель і колір.
  {
    const shop = {
      siteUrl: () => "https://stanleybrand.com.ua",
      queries: { productForStart: async (sku: string) => (sku === "q40-cream" ? { sku, name: "Stanley Quencher 40oz", color: "Ваніль (Cream)", price: 2200 } : null) },
    };
    const withAi = make(true, undefined, { shop });
    calls.length = 0;
    await withAi.bot.handleUpdate(msg(GO1, "/start go_q40-cream"));
    check("/start go_<артикул> → запит ШІ-продавцю з моделлю, кольором і ціною",
      withAi.seen.includes("ai:🛒 З сайту: хочу замовити Stanley Quencher 40oz, колір Ваніль (Cream) (2200 грн)."), withAi.seen);
    const noAi = make(false, undefined, { shop });
    calls.length = 0;
    await noAi.bot.handleUpdate(msg(GO2, "/start go_q40-cream"));
    const t = calls.map((x) => x.text).join("\n");
    check("… без ШІ → товар, ціна і форма замовлення", /Ви обрали Stanley Quencher 40oz, колір Ваніль \(Cream\) — 2200 грн/.test(t) && /Для замовлення напишіть/.test(t), t);
    calls.length = 0;
    await noAi.bot.handleUpdate(msg(GO2, "/start go_unknown-sku"));
    const t2 = calls.map((x) => x.text).join("\n");
    check("… невідомий артикул → звичайне привітання, без вигаданого товару", calls.length > 0 && !/Ви обрали/.test(t2), t2);
  }

  const { bot, seen } = make(true);
  calls.length = 0;
  await bot.handleUpdate(msg(ADMIN, "/start"));
  check("адмін /start → що бот надсилатиме", calls.some((x) => x.text === ADMIN_WELCOME) && !/Приклад|Сума: 2500/.test(calls.map((x) => x.text).join("\n")), calls);
  await bot.handleUpdate(msg(ADMIN, "Іванова Олена Петрівна\n+380501234567\nКиїв № 5\nОпл 2500"));
  check("адмін може надіслати замовлення на ТТН", seen.includes("ingest"), seen);
}

main().catch((e) => { fail++; console.error(e); }).finally(() => {
  console.log(`bot-roles: ${ok} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
