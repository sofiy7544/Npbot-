/**
 * Threads: фонові задачі не стукають у Meta з відхиленим токеном (ThreadsService.guard / pauseIfFatal).
 *
 *  1. токена немає — задачі не викликають API, паузи немає;
 *  2. токен недійсний (code 190) — пауза + рівно ОДНЕ сповіщення адмінам, далі жодного запиту до API;
 *  3. API тимчасово недоступний / 5xx / ліміт (429) — НЕ пауза, помилка прокидається, сповіщень немає;
 *  4. «API access blocked» (обмеження Meta) — пауза;
 *  5. новий токен (manualToken → saveToken) — пауза знята, задачі знову працюють;
 *  6. токен замінено напряму (інший відбиток) — пауза не діє на новий токен;
 *  + сповіщення не вдалося надіслати — пауза все одно стоїть, сервер не падає.
 *
 * Реальний Threads і Telegram НЕ викликаються: fetch і alert — заглушки. Потрібні тестові Postgres + Redis.
 *   npm run test:threads-pause
 */
import "./stage7.env.js"; // має бути першим
import { buildContainer } from "../src/main.container.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { ConversationService } from "../src/application/use-cases/conversations/ConversationService.js";
import { ThreadsClient } from "../src/infrastructure/threads/ThreadsClient.js";
import { THREADS_PAUSE_KEY, ThreadsSender, ThreadsService, isFatalThreadsError } from "../src/application/use-cases/threads/ThreadsService.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}`, detail === undefined ? "" : JSON.stringify(detail).slice(0, 600));
  }
}

const TOKEN_A = "THAA" + "a".repeat(60);
const TOKEN_B = "THBB" + "b".repeat(60);
const TOKEN_C = "THCC" + "c".repeat(60);

type Mode = "ok" | "auth190" | "blocked" | "down" | "http500" | "rate429";
const state = { mode: "ok" as Mode, reqs: 0 };
const fakeFetch = (async (url: string | URL) => {
  state.reqs++;
  const path = new URL(String(url)).pathname.replace(/^\/v1\.0/, "");
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  switch (state.mode) {
    case "auth190":
      return json(400, { error: { message: "Error validating access token: The session has been invalidated", code: 190, type: "OAuthException" } });
    case "blocked":
      return json(403, { error: { message: "API access blocked.", code: 200, type: "OAuthException" } });
    case "down":
      throw new TypeError("fetch failed");
    case "http500":
      return json(500, { error: { message: "An unknown error has occurred.", code: 1 } });
    case "rate429":
      return json(429, { error: { message: "Application request limit reached", code: 4 } });
    default:
      if (path === "/me") return json(200, { id: "17841400000000001", username: "krismasdeyson" });
      if (path === "/me/threads") return json(200, { data: [] });
      return json(200, { data: [] });
  }
}) as unknown as typeof fetch;

async function main(): Promise<void> {
  const c = await buildContainer();
  const prisma = c.prisma;
  await c.redis.del(THREADS_PAUSE_KEY);
  await c.runtime.set({ THREADS_TOKEN: "", THREADS_USER_ID: "", THREADS_USERNAME: "" }, "test", "integration.connect");

  const alerts: string[] = [];
  let alertFails = false;
  let threads!: ThreadsService;
  const conversations = new ConversationService(prisma, new ThreadsSender(() => threads));
  threads = new ThreadsService({
    client: new ThreadsClient({ fetch: fakeFetch, timeoutMs: 2000 }),
    redis: c.redis,
    runtime: c.runtime,
    prisma,
    conversations,
    publicUrl: () => "https://hub.example.com",
    llm: () => null,
    alert: async (text) => {
      if (alertFails) throw new Error("telegram down");
      alerts.push(text);
    },
  });
  const job = () => threads.guard(() => threads.pollReplies());

  // 1. Токена немає
  state.mode = "auth190";
  state.reqs = 0;
  assert((await job()) === "ran" && state.reqs === 0, "1. без токена: задача відпрацьовує без запитів до API");
  assert(!(await threads.isPaused()), "1. без токена: паузи немає");

  // 2. Недійсний токен (190)
  await c.runtime.set({ THREADS_TOKEN: TOKEN_A, THREADS_USER_ID: "17841400000000001", THREADS_USERNAME: "krismasdeyson" }, "test", "integration.connect");
  state.reqs = 0;
  assert((await job()) === "paused", "2. код 190: задача стає на паузу (без винятку назовні)");
  assert(await threads.isPaused(), "2. код 190: пауза збережена в Redis");
  assert(alerts.length === 1 && alerts[0]!.includes("Threads призупинено") && alerts[0]!.includes("Переподключить"), "2. рівно одне сповіщення адмінам з інструкцією", alerts);
  assert(!alerts[0]!.includes(TOKEN_A) && !(await c.redis.get(THREADS_PAUSE_KEY))!.includes("THAA"), "2. токен не потрапляє ні в сповіщення, ні в Redis (лише відбиток)");
  const before = state.reqs;
  for (let i = 0; i < 5; i++) await job();
  assert(state.reqs === before, "2. на паузі 5 запусків поспіль — жодного запиту до Threads", { before, after: state.reqs });
  assert(alerts.length === 1, "2. повторних сповіщень немає");
  assert((await threads.pauseIfFatal(new Error("x"))) === false, "2. звичайна помилка — не фатальна");

  // 5. Новий токен через підключення → пауза знята, задачі працюють
  state.mode = "ok";
  await threads.manualToken(TOKEN_B, "test");
  assert(!(await threads.isPaused()) && (await c.redis.get(THREADS_PAUSE_KEY)) === null, "5. новий токен: пауза знята");
  state.reqs = 0;
  assert((await job()) === "ran" && state.reqs > 0, "5. новий токен: задача знову ходить в API");

  // 3. Тимчасові збої — не пауза, сповіщень немає, помилка прокидається
  for (const mode of ["down", "http500", "rate429"] as const) {
    state.mode = mode;
    let threw = false;
    try {
      await job();
    } catch {
      threw = true;
    }
    assert(threw && !(await threads.isPaused()) && alerts.length === 1, `3. ${mode}: не пауза, без сповіщення, помилка йде в журнал задачі`);
  }

  // 4. Обмеження Meta: «API access blocked»
  state.mode = "blocked";
  assert((await job()) === "paused" && (await threads.isPaused()) && alerts.length === 2, "4. «API access blocked» — пауза + сповіщення", alerts.length);

  // 6. Токен замінено напряму (без saveToken) — пауза стосувалась лише старого токена
  await c.runtime.set({ THREADS_TOKEN: TOKEN_C }, "test", "integration.connect");
  assert(!(await threads.isPaused()), "6. інший токен — пауза старого на нього не діє");

  // + Сповіщення не надіслалось — пауза все одно стоїть, без падіння
  state.mode = "auth190";
  alertFails = true;
  let crashed = false;
  try {
    assert((await job()) === "paused", "+ Telegram недоступний: пауза все одно встановлюється");
  } catch {
    crashed = true;
  }
  assert(!crashed && (await threads.isPaused()), "+ Telegram недоступний: задача не падає");

  // Класифікація помилок
  const { ThreadsApiError } = await import("../src/infrastructure/threads/ThreadsClient.js");
  assert(isFatalThreadsError(new ThreadsApiError("x", 401)) && isFatalThreadsError(new ThreadsApiError("x", 400, 190)), "фатальні: 401 і код 190");
  assert(!isFatalThreadsError(new ThreadsApiError("limit", 429, 4)) && !isFatalThreadsError(new ThreadsApiError("x", 0)), "не фатальні: ліміт і мережа");

  await c.redis.del(THREADS_PAUSE_KEY);
  await c.runtime.set({ THREADS_TOKEN: "", THREADS_USER_ID: "", THREADS_USERNAME: "" }, "test", "integration.connect");
  console.log(`\n${failed ? "❌" : "✅"} threads-pause: ${passed} passed, ${failed} failed`);
  await closeRedis();
  await closePrisma();
  if (failed) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
