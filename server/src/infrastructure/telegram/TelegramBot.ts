/**
 * Telegram bot wrapper — thin layer around grammY that adapts to our domain.
 *
 * Responsibilities:
 *   - Long-polling (webhook mode is not implemented — setting TG_WEBHOOK_URL aborts startup)
 *   - Global error handler (logs to pino, never crashes)
 *   - Flood control (catch FloodWaitError, requeue with delay)
 *   - Per-update correlation ID propagation
 *   - Graceful shutdown (drain in-flight handlers)
 *   - Оновлення, що накопичились, поки бот був вимкнений (деплой, перезапуск, повтор після 409),
 *     НЕ викидаються: Telegram тримає їх до 24 год і віддає після старту. Захист від дублів — див. нижче.
 */
import { Bot, GrammyError, HttpError, type Context, type MiddlewareFn } from "grammy";
import { randomUUID } from "node:crypto";
import { withContext, makeLogger } from "../../shared/logger.js";
import { loadConfig } from "../../shared/config.js";
import type { RedisRateLimiter } from "../redis/RedisRateLimiter.js";

const log = makeLogger("tg");

/** Скільки останніх update_id пам'ятати на кожного бота (захист від повторної обробки). */
const SEEN_UPDATES_LIMIT = 1000;

/** Одна відповідь Telegram під час запуску; увесь запуск; прощальний запит під час зупинки. */
const GET_ME_MS = 15_000;
const START_LIMIT_MS = 60_000;
const STOP_LIMIT_MS = 10_000;
const STOPPED_WHILE_STARTING = "Бота зупинено під час запуску";

export class TelegramBot {
  /**
   * Уже оброблені update_id — спільні для всіх екземплярів у процесі (ключ — id бота з токена).
   * Супервізор після 409 / падіння polling створює НОВИЙ TelegramBot; остання пачка могла бути
   * оброблена, але ще не підтверджена в Telegram, — тоді вона прийде вдруге, і тут її пропускаємо.
   * Саме множина, а не «найбільший id»: після тижня тиші Telegram може почати нумерацію з випадкового числа.
   */
  private static readonly seenUpdates = new Map<string, Set<number>>();

  public readonly bot: Bot;
  private isShuttingDown = false;
  private readonly startAbort = new AbortController();
  private pollSince: number | null = null;

  constructor(
    token: string,
    private readonly rateLimiter: RedisRateLimiter,
    /** Етап 5: режими чатів — «Спостереження» перехоплює оновлення ще до ліміту запитів і команд. */
    gate?: MiddlewareFn<Context>,
    /** Лише для тестів: адреса підробленого Bot API. */
    apiRoot?: string,
  ) {
    this.bot = new Bot(token, apiRoot ? { client: { apiRoot } } : undefined);

    // 28.12.2026: відколи чекаємо на вдалий getUpdates. Звичайне очікування — до 30 с; якщо запити падають
    // або зависли, час росте, і CRM показує попередження (domain/bot-health.ts).
    this.bot.api.config.use(async (prev, method, payload, signal) => {
      if (method !== "getUpdates") return prev(method, payload, signal);
      this.pollSince ??= Date.now();
      const r = await prev(method, payload, signal);
      if (r.ok) this.pollSince = null;
      return r;
    });

    // Захист від дублів — ПЕРШИЙ middleware і без await до перевірки: grammY запам'ятовує
    // update_id і синхронно доходить сюди, тож stop() підтверджує рівно те, що ми вже взяли в роботу.
    const botKey = token.split(":")[0] ?? "";
    this.bot.use((ctx, next) => {
      const updateId = ctx.update.update_id;
      if (this.isShuttingDown) {
        // stop() уже підтвердив Telegram лише оновлення до поточного; решту пачки Telegram
        // віддасть наступному запуску — тут не обробляємо, інакше буде двічі.
        log.info({ updateId }, "tg.update_deferred_shutdown");
        return;
      }
      let seen = TelegramBot.seenUpdates.get(botKey);
      if (!seen) TelegramBot.seenUpdates.set(botKey, (seen = new Set()));
      if (seen.has(updateId)) {
        log.info({ updateId }, "tg.update_duplicate_skipped");
        return;
      }
      seen.add(updateId);
      if (seen.size > SEEN_UPDATES_LIMIT) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      return next();
    });

    // Correlation ID + structured logging per update
    this.bot.use(async (ctx, next) => {
      const requestId = randomUUID();
      await withContext(
        { requestId, chatId: ctx.chat?.id, userId: ctx.from?.id },
        async () => {
          const start = Date.now();
          try {
            await next();
          } finally {
            log.debug({ duration: Date.now() - start, updateType: ctx.update }, "tg.update_handled");
          }
        },
      );
    });

    if (gate) this.bot.use(gate);

    // Per-user rate limiter
    this.bot.use(async (ctx, next) => {
      if (!ctx.from?.id) return next();
      const cfg = loadConfig();
      try {
        const r = await this.rateLimiter.checkUser(ctx.from.id, cfg.RATE_LIMIT_PER_USER_PER_MIN);
        if (!r.allowed) {
          log.warn({ userId: ctx.from.id, retryAfterMs: r.retryAfterMs }, "tg.rate_limited");
          await ctx.reply(`⏳ Трохи зачекайте (${Math.ceil(r.retryAfterMs / 1000)} с) і напишіть ще раз, будь ласка 🙏`).catch(() => {});
          return;
        }
      } catch (e) {
        log.error({ err: String(e) }, "tg.rate_limit_redis_failure");
        // Fail-open: allow request through if Redis is down
      }
      await next();
    });

    this.bot.catch((err) => {
      const ctx = err.ctx;
      const e = err.error;
      if (e instanceof Error && e.name === "ChatModeRefused") {
        // Чат не в режимі «Активний» — бот свідомо мовчить (див. ChatModeGuard).
        log.info({ updateId: ctx.update.update_id, msg: e.message }, "tg.silent_chat");
        return;
      }
      if (e instanceof GrammyError) {
        // Flood wait — Telegram throttling
        if (e.error_code === 429) {
          log.warn({ updateId: ctx.update.update_id, retryAfter: e.parameters?.retry_after }, "tg.flood_wait");
        } else if (e.error_code === 403) {
          log.info({ updateId: ctx.update.update_id, desc: e.description }, "tg.user_blocked_bot");
        } else {
          log.error({ updateId: ctx.update.update_id, code: e.error_code, desc: e.description }, "tg.api_error");
        }
      } else if (e instanceof HttpError) {
        log.error({ updateId: ctx.update.update_id, err: String(e) }, "tg.http_error");
      } else {
        log.error({ updateId: ctx.update.update_id, err: e instanceof Error ? e.stack : String(e) }, "tg.unknown_error");
      }
    });
  }

  async start(): Promise<void> {
    const cfg = loadConfig();
    if (cfg.TG_WEBHOOK_URL) {
      // There is no HTTP receiver for webhook updates in this codebase yet, so
      // registering the webhook would silence the bot: Telegram stops delivering
      // updates to getUpdates and nothing would ever call bot.handleUpdate().
      // Fail loudly at startup instead of running a bot that answers nobody.
      log.fatal({ url: cfg.TG_WEBHOOK_URL }, "tg.webhook_mode_unsupported");
      throw new Error(
        "TG_WEBHOOK_URL is set, but webhook mode is not implemented (no HTTP receiver). " +
          "Unset TG_WEBHOOK_URL to use long-polling, which is what the cloud deploy expects.",
      );
    }
    log.info("tg.polling_mode");
    // 28.12.2026: getMe — самі й один раз. grammY повторює його мовчки, з паузами до 20 хв і без можливості
    // зупинити: коли зв'язку з Telegram не було, запуск «висів» годинами без жодної помилки в CRM.
    // Тепер помилка йде супервізору, а він пробує знову (5 с → … → 5 хв).
    const call = new AbortController();
    const abort = () => call.abort();
    const timer = setTimeout(abort, GET_ME_MS);
    this.startAbort.signal.addEventListener("abort", abort, { once: true });
    try {
      if (this.isShuttingDown) throw new Error(STOPPED_WHILE_STARTING);
      this.bot.botInfo = await this.bot.api.getMe(call.signal as Parameters<typeof this.bot.api.getMe>[0]);
    } finally {
      clearTimeout(timer);
      this.startAbort.signal.removeEventListener("abort", abort);
    }
    if (this.isShuttingDown) throw new Error(STOPPED_WHILE_STARTING);
    // Чекаємо, доки polling справді стартує (або впаде на невірному токені), — щоб зупинка під час
    // перепідключення з CRM не залишила другий polling (409 Conflict від Telegram).
    await new Promise<void>((resolveStart, rejectStart) => {
      let started = false;
      // Після відмови супервізор викликає stop() — цей екземпляр polling уже не почне.
      const limit = setTimeout(() => rejectStart(new Error("Telegram не відповідає")), START_LIMIT_MS);
      this.bot
        .start({
          // false: повідомлення клієнтів, надіслані під час деплою / перезапуску / паузи після 409,
          // не губляться. Подвійної обробки немає: stop() підтверджує оброблене, а дублі
          // всередині процесу відсікає перший middleware (див. конструктор).
          drop_pending_updates: false,
          allowed_updates: ["message", "edited_message", "channel_post", "edited_channel_post", "callback_query", "my_chat_member"],
          onStart: (me) => {
            clearTimeout(limit);
            if (this.isShuttingDown) return rejectStart(new Error(STOPPED_WHILE_STARTING));
            started = true;
            this.me = { id: me.id, username: me.username };
            log.info({ username: me.username, id: me.id }, "tg.started");
            resolveStart();
          },
        })
        .then(() => {
          clearTimeout(limit);
          if (!started) rejectStart(new Error(STOPPED_WHILE_STARTING));
        })
        .catch((e) => {
          clearTimeout(limit);
          if (!started) rejectStart(e);
          else {
            log.error({ err: String(e) }, "tg.polling_crashed");
            this.onPollingError?.(e);
          }
        });
    });
  }

  /** Polling упав уже після старту (напр. 409 під час накладання деплоїв) — супервізор перезапустить. */
  onPollingError?: (e: unknown) => void;

  /** Бот, під яким працює polling (після start). */
  me: { id: number; username: string } | null = null;

  /** Відколи триває запит повідомлень, що ще не вдався; null — останній вдався. */
  get waitingSince(): number | null {
    return this.pollSince;
  }

  async stop(): Promise<void> {
    this.isShuttingDown = true;
    this.startAbort.abort();
    log.info("tg.stopping");
    // grammY наостанок підтверджує прочитане ще одним запитом; без зв'язку він може висіти хвилинами.
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((done) => {
      timer = setTimeout(done, STOP_LIMIT_MS);
    });
    await Promise.race([this.bot.stop(), limit]).finally(() => clearTimeout(timer));
  }
}
