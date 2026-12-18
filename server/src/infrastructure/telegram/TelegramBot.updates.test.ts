/**
 * TelegramBot — накопичені оновлення не губляться і не обробляються двічі.
 * Без мережі, БД і Redis: оновлення подаються напряму в bot.handleUpdate.
 *
 *   LOG_LEVEL=fatal npx tsx src/infrastructure/telegram/TelegramBot.updates.test.ts
 */
import type { Context, MiddlewareFn } from "grammy";
import { TelegramBot } from "./TelegramBot.js";
import type { RedisRateLimiter } from "../redis/RedisRateLimiter.js";

let passed = 0, failed = 0;
function assert(name: string, cond: boolean, detail?: string) {
  if (cond) { console.log(`✅ ${name}`); passed++; }
  else { console.log(`❌ ${name}${detail ? `: ${detail}` : ""}`); failed++; }
}

// Фейковий токен (не справжній бот) — до Telegram жодних запитів не йде.
const TOKEN_A = "1000000001:TEST-token-not-real";
const TOKEN_B = "1000000002:TEST-token-not-real";
const rateLimiter = { checkUser: async () => ({ allowed: true, retryAfterMs: 0 }) } as unknown as RedisRateLimiter;

/** gate стоїть після захисту від дублів — фіксує, що дійшло до обробки, і далі не пускає. */
function make(token: string, handled: number[]): TelegramBot {
  const gate: MiddlewareFn<Context> = async (ctx) => {
    handled.push(ctx.update.update_id);
  };
  const tb = new TelegramBot(token, rateLimiter, gate);
  tb.bot.botInfo = {
    id: Number(token.split(":")[0]), is_bot: true, first_name: "Test", username: "test_bot",
    can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business: false, has_main_web_app: false,
  } as typeof tb.bot.botInfo;
  return tb;
}

function upd(id: number) {
  return {
    update_id: id,
    message: {
      message_id: id, date: Math.floor(Date.now() / 1000), text: "test",
      chat: { id: 1, type: "private" as const, first_name: "Test" },
      from: { id: 1, is_bot: false, first_name: "Test" },
    },
  };
}

// 1) Звичайна обробка
const h1: number[] = [];
const a1 = make(TOKEN_A, h1);
await a1.bot.handleUpdate(upd(100));
await a1.bot.handleUpdate(upd(101));
assert("нові оновлення обробляються", h1.join(",") === "100,101", h1.join(","));

// 2) Той самий update ще раз (наприклад, пачка не підтверджена до 409) — пропуск
await a1.bot.handleUpdate(upd(101));
assert("повтор у тому ж екземплярі пропущено", h1.join(",") === "100,101", h1.join(","));

// 3) Новий екземпляр з тим самим токеном (супервізор перезапустив після 409) — теж пропуск
const h2: number[] = [];
const a2 = make(TOKEN_A, h2);
await a2.bot.handleUpdate(upd(100));
await a2.bot.handleUpdate(upd(101));
await a2.bot.handleUpdate(upd(102));
assert("після перезапуску вже оброблені не повторюються", h2.join(",") === "102", h2.join(","));

// 4) Під час зупинки решта пачки не обробляється і НЕ запам'ятовується — її отримає наступний запуск
await a2.stop(); // polling не запущений — grammY просто нічого не робить, без мережі
await a2.bot.handleUpdate(upd(103));
assert("після stop() оновлення не обробляється", h2.join(",") === "102", h2.join(","));
const h3: number[] = [];
const a3 = make(TOKEN_A, h3);
await a3.bot.handleUpdate(upd(103));
assert("відкладене під час зупинки обробляє наступний запуск", h3.join(",") === "103", h3.join(","));

// 5) Інший бот (інший токен) — свій облік, ті самі номери не плутаються
const h4: number[] = [];
const b1 = make(TOKEN_B, h4);
await b1.bot.handleUpdate(upd(100));
assert("інший бот: свій облік update_id", h4.join(",") === "100", h4.join(","));

// 6) Пам'ять обмежена: дуже старі номери забуваються (після тижня тиші Telegram може почати з іншого числа)
const h5: number[] = [];
const a4 = make(TOKEN_A, h5);
for (let i = 0; i < 1100; i++) await a4.bot.handleUpdate(upd(10_000 + i));
await a4.bot.handleUpdate(upd(100)); // давно витіснений із пам'яті
assert("пам'ять обмежена (≈1000 останніх)", h5.length === 1101 && h5[1100] === 100, String(h5.length));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
