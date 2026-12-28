/**
 * Етап 5: Telegram-бот, якого можна перепідключити з CRM без перезапуску сервера.
 *
 * Гарантії:
 *   - у будь-який момент працює щонайбільше ОДИН polling (інакше Telegram відповідає 409 Conflict):
 *     усі запуски/зупинки йдуть строго по черзі, старий бот повністю зупиняється до старту нового;
 *   - невірний токен не валить сервер — помилка видна в CRM (lastError);
 *   - 409 Conflict (на мить працюють дві копії під час деплою) або падіння polling — повтор із
 *     наростаючою паузою (5 с → 10 с → … → 5 хв), поки токен той самий;
 *   - 28.12.2026: немає зв'язку з Telegram — так само помилка й повтор, а не вічне «запускається»;
 *     зупинка чи новий токен під час запуску переривають його, а не чекають.
 */
import { makeLogger } from "../../shared/logger.js";
import { BOT_NO_LINK } from "../../domain/bot-health.js";

const log = makeLogger("tg.supervisor");

export interface SupervisedBot {
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly me?: { id: number; username: string } | null;
  /** Відколи запит повідомлень не вдається (мс); null — зв'язок є. */
  readonly waitingSince?: number | null;
  onPollingError?: (e: unknown) => void;
}

export type SupervisorOptions = {
  /** Пауза перед повтором після 409 / падіння: base · 2^n, але не більше max. */
  retryBaseMs?: number;
  retryMaxMs?: number;
};

export type BotState = {
  running: boolean;
  username: string | null;
  error: string | null;
  since: string | null;
  /** Відколи бот не отримує повідомлень: не запущений або запити до Telegram не проходять. */
  silentSince: string | null;
};

export class BotSupervisor<B extends SupervisedBot = SupervisedBot> {
  private current: { token: string; bot: B } | null = null;
  private starting: { token: string; bot: B } | null = null;
  private downSince: number | null = null;
  private chain: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private since: Date | null = null;
  /** Скільки ботів зараз у стані polling — для тесту «ніколи не більше одного». */
  active = 0;
  maxActive = 0;
  private retries = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;

  constructor(
    private readonly factory: (token: string) => B,
    private readonly wantedToken: () => string,
    private readonly onStarted?: (bot: B) => Promise<void> | void,
    opts: SupervisorOptions = {},
  ) {
    this.retryBaseMs = opts.retryBaseMs ?? 5_000;
    this.retryMaxMs = opts.retryMaxMs ?? 5 * 60_000;
  }

  /** Привести стан до потрібного токена (запустити / перезапустити / зупинити). Виклики стають у чергу. */
  sync(): Promise<void> {
    if (this.starting && this.starting.token !== this.wantedToken().trim()) this.abortStarting();
    const run = this.chain.then(() => this.apply());
    this.chain = run.catch(() => undefined);
    return run;
  }

  stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.abortStarting();
    const run = this.chain.then(() => this.halt());
    this.chain = run.catch(() => undefined);
    return run;
  }

  get bot(): B | null {
    return this.current?.bot ?? null;
  }

  private abortStarting(): void {
    void this.starting?.bot.stop().catch((e) => log.warn({ err: String(e) }, "tg.stop_failed"));
  }

  state(): BotState {
    const silent = this.current ? (this.current.bot.waitingSince ?? null) : this.downSince;
    return {
      running: !!this.current,
      username: this.current?.bot.me?.username ?? null,
      error: this.lastError,
      since: this.since?.toISOString() ?? null,
      silentSince: silent == null ? null : new Date(silent).toISOString(),
    };
  }

  private async apply(): Promise<void> {
    if (this.stopped) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const want = this.wantedToken().trim();
    if (this.current?.token === want) return;
    if (this.current?.token !== want) this.retries = this.current ? 0 : this.retries;
    await this.halt();
    if (!want) {
      this.lastError = null;
      this.retries = 0;
      this.downSince = null;
      return;
    }
    this.downSince ??= Date.now();
    const bot = this.factory(want);
    this.starting = { token: want, bot };
    try {
      await bot.start();
    } catch (e) {
      this.lastError = describe(e);
      log.error({ err: this.lastError }, "tg.start_failed");
      await bot.stop().catch(() => undefined);
      if (retryable(e)) this.scheduleRetry(want);
      return;
    } finally {
      this.starting = null;
    }
    bot.onPollingError = (e) => {
      this.lastError = describe(e);
      // Polling помер сам (напр. 409): звільняємо місце й пробуємо знову пізніше.
      const run = this.chain.then(async () => {
        if (this.current?.bot !== bot) return;
        await this.halt();
        this.scheduleRetry(want);
      });
      this.chain = run.catch(() => undefined);
    };
    this.retries = 0;
    this.current = { token: want, bot };
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    this.lastError = null;
    this.downSince = null;
    this.since = new Date();
    log.info({ username: bot.me?.username }, "tg.bot_running");
    await Promise.resolve(this.onStarted?.(bot)).catch((e) => log.warn({ err: String(e) }, "tg.on_started_failed"));
  }

  private scheduleRetry(token: string): void {
    if (this.stopped) return;
    const delay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** this.retries++);
    log.warn({ delayMs: delay, attempt: this.retries }, "tg.retry_scheduled");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.wantedToken().trim() === token) void this.sync();
    }, delay);
    this.retryTimer.unref?.();
  }

  private async halt(): Promise<void> {
    const cur = this.current;
    if (!cur) return;
    this.downSince ??= cur.bot.waitingSince ?? Date.now();
    this.current = null;
    try {
      await cur.bot.stop();
    } catch (e) {
      log.warn({ err: String(e) }, "tg.stop_failed");
    }
    this.active--;
    this.since = null;
    log.info("tg.bot_stopped");
  }
}

function retryable(e: unknown): boolean {
  const s = e instanceof Error ? e.message : String(e);
  return !/401|Unauthorized|404|Not Found/i.test(s); // невірний токен — без повторів
}

function describe(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  if (/401|Unauthorized/i.test(s)) return "Telegram не прийняв токен (401) — перевірте токен у @BotFather";
  if (/409|Conflict/i.test(s)) return "Цей бот уже запущений деінде (409) — зупиніть іншу копію";
  if (/Network request|не відповідає|aborted|ETIMEDOUT|ENETUNREACH|ECONN|EAI_AGAIN/i.test(s)) return BOT_NO_LINK;
  return s.slice(0, 300);
}
