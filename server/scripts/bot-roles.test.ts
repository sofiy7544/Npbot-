/**
 * Бот: клієнт ≠ адмін. Справжні grammY-обробники, фейковий Telegram API (нічого не йде в мережу).
 *   - клієнт /start → привітання магазину, без «ТТН» і службових команд;
 *   - клієнт не може стати адміном (/admin, /client, /register, /stats, /whoami, /test, /inventory — без службових відповідей);
 *   - довгий текст клієнта ніколи не йде в розбір замовлення на ТТН;
 *   - адмін /start → що бот йому надсилатиме.
 * Потрібні Postgres + Redis (як smoke:e2e). Запуск: TG_BOT_TOKEN=123:AAFake npx tsx scripts/bot-roles.test.ts
 */
import type { Message, Update, UserFromGetMe } from "grammy/types";
import { buildContainer } from "../src/main.container.js";
import { TelegramBot } from "../src/infrastructure/telegram/TelegramBot.js";
import { registerHandlers, ADMIN_WELCOME } from "../src/presentation/bot/handlers.js";
import { Redis } from "ioredis";

let ok = 0, fail = 0;
const check = (name: string, cond: boolean, ev?: unknown) => {
  if (cond) { ok++; console.log("✅", name); } else { fail++; console.error("❌", name, JSON.stringify(ev ?? "").slice(0, 400)); }
};
const ADMIN = 111_000_001, CLIENT = 222_000_002, BUYER = 333_000_003, BUYER2 = 333_000_004;
const BOT: UserFromGetMe = { id: 999_000_222, is_bot: true, first_name: "RolesBot", username: "roles_bot", can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false, can_connect_to_business_account: false, has_main_web_app: false };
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
  await r.connect().then(() => r.del(...[ADMIN, CLIENT, BUYER, BUYER2].map((id) => `rl:user:${id}`))).catch(() => undefined).finally(() => r.disconnect());
  const c = await buildContainer();
  const calls: Array<{ method: string; text: string; chat: unknown }> = [];
  const make = (customerChat: boolean) => {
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
      ...(customerChat ? { customerChat: { execute: async () => { seen.push("ai"); } } as never } : {}),
    });
    return { bot: tg.bot, seen };
  };

  const STAFF = /ТТН|\/whoami|\/test|Chat ID|Підтримувані формати|адміністратор|Режим адміна|Режим клієнта|Підключати групи|Інвентаризац/i;
  for (const ai of [true, false]) {
    const { bot, seen } = make(ai);
    const label = ai ? "(ІІ увімкнено)" : "(ІІ вимкнено)";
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
    check(`текст клієнта → ${ai ? "ІІ-продавець" : "підказка магазину"} ${label}`, ai ? seen.includes("ai") : calls.length > 0 && !STAFF.test(calls.map((x) => x.text).join("\n")), { seen, calls });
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
