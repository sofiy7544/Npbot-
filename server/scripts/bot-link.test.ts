/**
 * 28.12.2026: зв'язок бота з Telegram. Справжній TelegramBot + BotSupervisor проти підробленого Bot API на 127.0.0.1:
 * сервера немає → він мовчить → працює → обривається → знову працює.
 * npx tsx scripts/bot-link.test.ts
 */
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { BOT_NO_LINK } from "../src/domain/bot-health.js";
import { BotSupervisor } from "../src/infrastructure/telegram/BotSupervisor.js";
import { TelegramBot } from "../src/infrastructure/telegram/TelegramBot.js";
import type { RedisRateLimiter } from "../src/infrastructure/redis/RedisRateLimiter.js";
import { CONNECT_ATTEMPT_MS, patientConnect } from "../src/shared/net-patience.js";

const TOKEN = "123456789:AAFakeTokenForTests";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean, ms = 8_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`не дочекалися: ${what}`);
    await sleep(20);
  }
  console.log(`  ✓ ${what}`);
}

patientConnect();
assert.equal(net.getDefaultAutoSelectFamilyAttemptTimeout(), CONNECT_ATTEMPT_MS);

let mode: "ok" | "silent" | "drop" = "silent";
const calls: Record<string, number> = {};
let polling = 0;
let maxPolling = 0;
const api = http.createServer((req, res) => {
  const method = (req.url ?? "").split("/").pop() ?? "";
  calls[method] = (calls[method] ?? 0) + 1;
  req.resume();
  if (mode === "drop") return void req.socket.destroy();
  if (mode === "silent") return; // з'єднання є, відповіді немає
  const send = (result: unknown) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, result }));
  };
  if (method === "getMe") return send({ id: 123456789, is_bot: true, first_name: "Test", username: "fake_shop_bot" });
  if (method !== "getUpdates") return send(true);
  polling++;
  maxPolling = Math.max(maxPolling, polling);
  // Опитування закінчилось, щойно ми відповіли: «close» під навантаженням приходить уже після наступного запиту.
  let open = true;
  const done = () => {
    if (open) polling--;
    open = false;
  };
  const t = setTimeout(() => {
    done();
    send([]);
  }, 60);
  res.on("close", () => {
    clearTimeout(t);
    done();
  });
});
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
const live = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
// Порт, на якому ніхто не слухає.
const spare = net.createServer();
await new Promise<void>((r) => spare.listen(0, "127.0.0.1", r));
const dead = `http://127.0.0.1:${(spare.address() as AddressInfo).port}`;
await new Promise<void>((r) => spare.close(() => r()));

let root = dead;
let token = TOKEN;
const limiter = { checkUser: async () => ({ allowed: true, retryAfterMs: 0 }) } as unknown as RedisRateLimiter;
const make = () => new BotSupervisor((t) => new TelegramBot(t, limiter, undefined, root), () => token, undefined, { retryBaseMs: 50, retryMaxMs: 100 });

console.log("— Telegram недосяжний під час запуску");
const sup = make();
const t0 = Date.now();
await sup.sync();
assert.ok(Date.now() - t0 < 5_000, "запуск не висить");
assert.equal(sup.state().error, BOT_NO_LINK);
assert.equal(sup.state().running, false);
const downSince = sup.state().silentSince;
assert.ok(downSince, "видно, відколи бот мовчить");
await sleep(250);
assert.equal(sup.state().silentSince, downSince, "повтори не скидають час початку збою");
console.log("  ✓ помилка в CRM, повтори йдуть, час збою зберігається");

console.log("— зв'язок з'явився");
root = live;
mode = "ok";
await until("бот запустився сам", () => sup.state().running);
assert.equal(sup.state().username, "fake_shop_bot");
assert.equal(sup.state().error, null);
await until("getUpdates проходить", () => (calls.getUpdates ?? 0) > 2);

console.log("— обрив під час роботи");
mode = "drop";
await until("обрив видно", () => {
  const s = sup.state().silentSince;
  return !!s && Date.now() - Date.parse(s) > 400;
});
assert.equal(sup.state().running, true);
mode = "ok";
await until("після відновлення попередження зникає", () => {
  const s = sup.state().silentSince;
  return !s || Date.now() - Date.parse(s) < 200;
});
// До stop(): зупиняючись, grammY скасовує опитування й одразу шле останній короткий getUpdates («прочитано») —
// під навантаженням сервер помічає скасування пізніше за нього, хоча polling один.
assert.equal(maxPolling, 1, "ніколи не більше одного polling");
await sup.stop();
await until("старий polling завершено", () => polling === 0);
maxPolling = 0;

console.log("— Telegram прийняв з'єднання й мовчить");
mode = "silent";
const stuck = make();
const before = calls.getMe ?? 0;
void stuck.sync();
await until("запит пішов", () => (calls.getMe ?? 0) > before);
await sleep(100);
const t1 = Date.now();
await stuck.stop();
assert.ok(Date.now() - t1 < 2_000, "зупинка сервера не чекає на завислий запуск");
assert.equal(stuck.state().running, false);
console.log("  ✓ зупинка перериває запуск");

console.log("— новий токен під час завислого запуску");
const swap = make();
void swap.sync();
await sleep(150);
token = "987654321:AAAnotherFakeTokenForTests";
mode = "ok";
const t2 = Date.now();
await swap.sync();
assert.ok(Date.now() - t2 < 3_000 && swap.state().running, "новий токен не чекає на старий запуск");
await until("опитування з новим токеном", () => maxPolling > 0);
await sleep(200);
assert.equal(maxPolling, 1, "старий запуск не лишив другого polling");
await swap.stop();
console.log("  ✓ бот із новим токеном працює");

api.closeAllConnections();
api.close();
console.log("bot-link: ok");
process.exit(0);
