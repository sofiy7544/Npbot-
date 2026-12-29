/**
 * Етап 7: Threads — підключення (OAuth або токен вручну), щоденне подовження токена, картка в CRM,
 * публікація постів автопілота, відповіді під нашими постами (у «Діалоги», лише з підтвердженням
 * менеджера) і статистика постів для «Маркетингу».
 *
 * OAuth: власник → start() → одноразовий state у Redis (10 хв) → threads.com/oauth/authorize →
 *   GET /api/integrations/threads/callback?code&state → короткий токен → довгий (60 днів) → /me →
 *   збережено зашифрованим (THREADS_TOKEN, THREADS_USER_ID, THREADS_USERNAME, дата видачі й закінчення).
 * Подовження: refreshIfDue() раз на кілька годин — коли до кінця < 7 днів і токен старший за 24 год.
 *
 * Відповіді клієнтів (коментарі під нашими постами) → діалог THREADS «@нік» → ШІ лише пише чернетку
 * (ReplyDraft), надсилає менеджер. ConversationService окремо забороняє автору «ai» писати в Threads.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Conversation, PrismaClient, ReplyDraft } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { LlmClient } from "../../ports/llm.js";
import type { ChannelSender, ChannelTarget } from "../../ports/channel-sender.js";
import type { ConversationService } from "../conversations/ConversationService.js";
import type { IntegrationKey, RuntimeConfig } from "../../../infrastructure/config/RuntimeConfig.js";
import { THREADS_REVIEW_SCOPES, THREADS_SCOPES, ThreadsApiError, type ThreadsClient, type ThreadsMedia } from "../../../infrastructure/threads/ThreadsClient.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";
import type { SettingsService } from "../admin/SettingsService.js";
import { aiHandoffReason, handoffReason, replyProblem, withReplyUtm } from "./auto-reply-rules.js";
import { shownOldPrice } from "../../../domain/product-specs.js";
import { inviteHint, withInvite } from "../../../domain/reply-invite.js";
import { PREPAY_MIN } from "../../../domain/shop-rules.js";
import { deletionAlertText, deletionScope, maskThreadsId, type DeletionScope } from "./data-deletion.js";

const log = makeLogger("threads");

const DAY = 86_400_000;
/** Подовжувати, коли до кінця менше стількох днів. */
const REFRESH_BEFORE_MS = 7 * DAY;
/** Threads дозволяє подовжувати токен, старший за 24 год. */
const MIN_AGE_MS = DAY;
/** Наші пости, під якими дивимось нові коментарі. */
const WATCH_POSTS = 10;
const WATCH_DAYS = 14;
export const THREADS_MAX_LEN = 500;
/** Redis: id наших постів Threads (з /me/threads). */
export const OWN_MEDIA_KEY = "threads:own-media";

/** Посилання, які варто додати в профіль Threads (вручну в застосунку — API цього не вміє). */
export const THREADS_PROFILE_LINKS = [
  { label: "Сайт", url: "https://stanleybrand.com.ua" },
  { label: "Лендинг (з міткою Threads)", url: "https://stanleybrand.com.ua/go/?utm_source=threads" },
  { label: "Telegram-бот", url: "https://t.me/StanSmayBot" },
  { label: "Instagram", url: "https://www.instagram.com/stansmay.ua/" },
] as const;

/** Акаунт Threads магазину (той самий нік, що в Instagram). Інший підключений акаунт — попередження в картці. */
export const THREADS_EXPECTED_USERNAME = "stansmay.ua";

export class ThreadsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type ThreadsLlm = { client: LlmClient; model: string } | null;

export type ThreadsDeps = {
  client: ThreadsClient;
  redis: Redis;
  runtime: RuntimeConfig;
  prisma: PrismaClient;
  conversations: ConversationService;
  publicUrl: () => string;
  llm: () => ThreadsLlm;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  pollAttempts?: number;
  onEvent?: (kind: string, text: string, ok?: boolean) => void;
  // ── Етап 8 (усе необов'язкове: без них — поведінка етапу 7, лише чернетки) ──
  /** Налаштування: «threadsReplies.auto». */
  settings?: SettingsService;
  /** Каталог: ціни для відповідей (лише звідси) і перевірки рейок. */
  catalog?: { search(q: string, limit?: number): readonly CatalogLite[]; readonly all: readonly CatalogLite[] };
  /** Блок «Пам'яті Threads» для промпту. */
  memory?: (topics: string[]) => Promise<string>;
  /** Сповіщення адмінам (особисті чати Telegram): «потрібен менеджер». */
  handoff?: ThreadsHandoffNotifier | null;
  /** Після опитування — надіслати авто-відповіді, що дозріли (ThreadsAutoReply.processDue). */
  afterPoll?: () => Promise<unknown>;
  /** Одне повідомлення адмінам в особисті Telegram (напр. «Threads призупинено»). */
  alert?: (text: string) => Promise<unknown>;
};

/** Redis: відбиток токена, з яким фонові задачі Threads призупинено (новий токен → знову працюють). */
export const THREADS_PAUSE_KEY = "threads:paused";
/** Redis: id останнього підключеного акаунта магазину — щоб упізнати запит Meta на видалення й після відключення в CRM. */
export const THREADS_SHOP_ID_KEY = "threads:shop-user-id";

/** Помилка, після якої повтори безглузді, доки власник не підключить Threads знову. */
export function isFatalThreadsError(e: unknown): boolean {
  return e instanceof ThreadsApiError && (e.isAuth || /api access blocked/i.test(e.message));
}

function tokenPrint(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

export type CatalogLite = { name: string; price: number; oldPrice?: number | null; oldPriceVerified?: boolean; inStock: boolean; volume?: string; color?: string | null };

/** «Потрібен менеджер» — коментар під нашим постом, на який ШІ сам не відповідає. */
export type HandoffInfo = {
  conversationId: bigint;
  username: string;
  comment: string;
  reason: string;
  draft: string | null;
  permalink: string | null;
};
export interface ThreadsHandoffNotifier {
  handoff(info: HandoffInfo): Promise<void>;
}

export type ThreadsProfile = {
  username: string | null;
  name: string | null;
  picture: string | null;
  followers: number | null;
  lastPost: { id: string; text: string; permalink: string | null; timestamp: string | null } | null;
  error: string | null;
};

const ReplySchema = z.object({
  reply: z.string().max(1200),
  intent: z.string().max(40),
  // Етап 8 (необов'язкові для сумісності: без них — «низька впевненість» → менеджер).
  confidence: z.number().min(0).max(1).optional(),
  handoff: z.boolean().optional(),
  reason: z.string().max(300).optional(),
});
const REPLY_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "intent", "confidence", "handoff", "reason"],
  properties: {
    reply: { type: "string", description: "Публічна відповідь у Threads, до 300 символів" },
    intent: { type: "string", enum: ["price", "order", "question", "praise", "complaint", "order_problem", "refund", "spam", "negative", "profanity", "other"] },
    confidence: { type: "number", description: "Наскільки ти впевнений, що відповідь доречна й точна, 0…1" },
    handoff: { type: "boolean", description: "true — тут має відповісти людина (скарга, проблема із замовленням, повернення, конфлікт, незрозуміло)" },
    reason: { type: "string", description: "Коротко, чому handoff (або порожньо)" },
  },
} as const;

const PRICE_RE = /(ціна|цiна|скільки|скiльки|сколько|почём|почем|вартість|price|how much|cost|купити|куплю|купить|замовити|заказать|замов|order|де купити|где купить|доставк)/i;

/** Шаблон без ШІ: лише для питань про ціну / замовлення (решта — менеджер пише сам). */
export function templateReply(comment: string): string | null {
  if (!PRICE_RE.test(comment)) return null;
  return "Дякуємо за інтерес! 🙌 Ціну й наявність підкажемо в Direct або в Telegram @StanSmayBot. А оформити можна тут: https://stanleybrand.com.ua/go/";
}

export const REPLY_SYSTEM = `Ти — SMM-менеджер магазину оригінальних Stanley (stanleybrand.com.ua). Пишеш ПУБЛІЧНУ відповідь на коментар під нашим постом у Threads.

Правила:
- Мова — та сама, що в коментарі (українська, російська або англійська).
- Коротко й по-людськи: 2–3 речення, до 300 символів, максимум 1 емодзі. Без канцеляриту.
- Відповідь читають усі, хто відкрив пост, тож вона має зацікавити й решту: спершу відповідь по суті з однією корисною чи живою деталлю, потім одне м'яке запрошення (куди — сказано нижче). Без «купуйте», «встигніть», капсу й тиску.
- На похвалу чи балачку можна коротко перепитати людину — розмова під постом піднімає його вище.
- Питання про ціну: назви ціну ЛИШЕ якщо модель є в наданому списку каталогу — точно як там (грн). Інакше не називай — запроси в Telegram @StanSmayBot або на сайт.
- Посилання — лише https://stanleybrand.com.ua (можна /go/) або https://t.me/StanSmayBot. Жодних інших посилань і @згадок.
- Похвала — щиро подякуй. Питання — коротко відповідай по суті.
- Про магазин: фізичного магазину немає, працюємо лише онлайн; відправка з Одеси Новою Поштою за 1–2 дні; передоплата ${PREPAY_MIN} грн і решта при отриманні або повна оплата карткою онлайн.
- Скарга, негатив, проблема з ІСНУЮЧИМ замовленням чи доставкою, повернення / обмін / гроші назад, лайка, спам — НЕ відповідай по суті: handoff=true (відповість менеджер), reply — коротка ввічлива чернетка для менеджера, без запрошень.
- Не проси й не пиши персональних даних (телефон, адреса, ТТН, картка) публічно.
- Не вигадуй знижок, подарунків, термінів. Не обіцяй того, чого немає в пості чи каталозі.
- confidence — чесно: < 0.7, якщо сумніваєшся в доречності чи фактах.
Поверни JSON {reply, intent, confidence, handoff, reason}.`;

export class ThreadsService {
  private profileCache: { at: number; token: string; value: ThreadsProfile } | null = null;
  private insightsCache: { at: number; value: unknown } | null = null;

  constructor(private readonly d: ThreadsDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private get rt(): RuntimeConfig {
    return this.d.runtime;
  }

  token(): string {
    return this.rt.get("THREADS_TOKEN");
  }

  /** Нік підключеного акаунта (без запиту до API). */
  profileUsername(): string {
    return this.rt.get("THREADS_USERNAME") || "";
  }

  userId(): string {
    return this.rt.get("THREADS_USER_ID") || "me";
  }

  get connected(): boolean {
    return !!this.token();
  }

  publicBase(): string {
    return this.d.publicUrl().replace(/\/+$/, "");
  }

  redirectUri(): string {
    return `${this.d.publicUrl().replace(/\/+$/, "")}/api/integrations/threads/callback`;
  }

  private emit(kind: string, text: string, ok = true): void {
    this.d.onEvent?.(kind, text, ok);
  }

  // ── Пауза фонових задач при недійсному токені ─────────────

  /** true — фонові задачі Threads не ходять в API: поточний токен уже відхилено. */
  async isPaused(): Promise<boolean> {
    const token = this.token();
    if (!token) return false;
    const v = await this.d.redis.get(THREADS_PAUSE_KEY).catch(() => null);
    return v === tokenPrint(token);
  }

  /**
   * Токен недійсний / доступ до API заблоковано → призупинити фонові задачі до нового підключення
   * і один раз повідомити адмінів. Повертає true, якщо помилку оброблено як паузу.
   */
  async pauseIfFatal(e: unknown): Promise<boolean> {
    if (!isFatalThreadsError(e)) return false;
    const token = this.token();
    if (!token) return false;
    const print = tokenPrint(token);
    const prev = await this.d.redis.get(THREADS_PAUSE_KEY).catch(() => null);
    if (prev === print) return true;
    await this.d.redis.set(THREADS_PAUSE_KEY, print).catch(() => null);
    const reason = explainThreadsError(e);
    log.warn({ reason }, "threads.paused");
    this.emit("token", "Threads призупинено: токен недійсний — підключіть знову", false);
    if (this.d.alert) {
      await this.d
        .alert(
          `⚠️ Threads призупинено.\n${reason}\n\nАвтопілот, відповіді й спостерігач Threads не працюють, доки ви не підключите Threads знову: CRM → Налаштування → Інтеграції → Threads → «Перепідключити».`,
        )
        .catch((err) => log.warn({ err: String(err) }, "threads.pause_alert_failed"));
    }
    return true;
  }

  /**
   * Обгортка фонової задачі Threads (main.ts): на паузі — не викликає API; фатальна помилка
   * (токен відхилено / доступ заблоковано) → пауза + одне сповіщення. Тимчасові збої (мережа, 5xx,
   * ліміти) прокидаються далі — задача спробує в наступний свій запуск, без власних повторів.
   */
  async guard(fn: () => Promise<unknown>): Promise<"ran" | "paused"> {
    if (await this.isPaused()) return "paused";
    try {
      await fn();
      return "ran";
    } catch (e) {
      if (await this.pauseIfFatal(e)) return "paused";
      throw e;
    }
  }

  // ── Підключення ───────────────────────────────────────────

  /** review — також запросити threads_keyword_search і threads_manage_mentions (для App Review / після схвалення). */
  async start(actor: string, opts: { review?: boolean } = {}): Promise<{ url: string; redirectUri: string; scopes: string[] }> {
    const appId = this.rt.get("THREADS_APP_ID");
    if (!appId) throw new ThreadsError("Спершу вкажіть Threads App ID");
    if (!this.rt.get("THREADS_APP_SECRET")) throw new ThreadsError("Спершу вкажіть Threads App Secret");
    if (!/^https:\/\//.test(this.d.publicUrl())) throw new ThreadsError("PUBLIC_URL сервера має бути з https://");
    const state = randomBytes(24).toString("base64url");
    await this.d.redis.set(`threads:oauth:${state}`, actor, "EX", 600);
    const scopes = opts.review ? [...THREADS_SCOPES, ...THREADS_REVIEW_SCOPES] : [...THREADS_SCOPES];
    return { url: this.d.client.authorizeUrl(appId, this.redirectUri(), state, scopes), redirectUri: this.redirectUri(), scopes };
  }

  async callback(q: { code?: string; state?: string; error?: string; error_description?: string; error_reason?: string }): Promise<{ actor: string; username: string }> {
    if (!q.state || !/^[\w-]{20,64}$/.test(q.state)) throw new ThreadsError("Невірний запит (state)");
    const actor = await this.d.redis.getdel(`threads:oauth:${q.state}`);
    if (!actor) throw new ThreadsError("Посилання застаріло або вже використане — почніть підключення знову");
    if (q.error) throw new ThreadsError(q.error_reason === "user_denied" ? "Підключення Threads скасовано" : q.error_description || "Threads відхилив вхід");
    if (!q.code) throw new ThreadsError("Threads не передав код авторизації");
    const appId = this.rt.get("THREADS_APP_ID");
    const secret = this.rt.get("THREADS_APP_SECRET");
    const short = await this.d.client.exchangeCode({ appId, secret, redirectUri: this.redirectUri(), code: q.code });
    const long = await this.d.client.longLived(secret, short.token).catch((e) => {
      log.warn({ err: String(e) }, "threads.long_lived_failed");
      return { token: short.token, expiresIn: 3600 };
    });
    const me = await this.d.client.me(long.token);
    await this.saveToken(long.token, long.expiresIn, me, actor);
    this.emit("connect", `Threads підключено: @${me.username}`);
    return { actor, username: me.username };
  }

  /** Токен, вставлений вручну (напр. з Graph API Explorer). Короткий — пробуємо подовжити. */
  async manualToken(raw: string, actor: string): Promise<{ username: string; expiresAt: string | null }> {
    const t = raw.trim();
    if (!/^[\x21-\x7e]{20,2000}$/.test(t)) throw new ThreadsError("Невірний формат токена");
    let me;
    try {
      me = await this.d.client.me(t);
    } catch (e) {
      throw new ThreadsError(e instanceof ThreadsApiError && e.isAuth ? "Threads не прийняв токен — він недійсний або прострочений" : explainThreadsError(e));
    }
    const secret = this.rt.get("THREADS_APP_SECRET");
    let token = t;
    let expiresIn: number | null = null;
    if (secret) {
      const long = await this.d.client.longLived(secret, t).catch(() => null);
      if (long) {
        token = long.token;
        expiresIn = long.expiresIn;
      }
    }
    await this.saveToken(token, expiresIn, me, actor);
    return { username: me.username, expiresAt: this.rt.get("THREADS_TOKEN_EXPIRES") || null };
  }

  private async saveToken(token: string, expiresIn: number | null, me: { id: string; username: string }, actor: string): Promise<void> {
    const now = this.now();
    const values: Partial<Record<IntegrationKey, string>> = {
      THREADS_TOKEN: token,
      THREADS_USER_ID: /^\d+$/.test(me.id) ? me.id : "",
      THREADS_USERNAME: me.username ?? "",
      THREADS_TOKEN_ISSUED: now.toISOString(),
      THREADS_TOKEN_EXPIRES: expiresIn ? new Date(now.getTime() + expiresIn * 1000).toISOString() : "",
    };
    await this.rt.set(values, actor, "integration.connect");
    this.profileCache = null;
    await this.d.redis.del(THREADS_PAUSE_KEY).catch(() => 0);
    if (values.THREADS_USER_ID) await this.d.redis.set(THREADS_SHOP_ID_KEY, values.THREADS_USER_ID).catch(() => null);
  }

  /**
   * Щоденне подовження токена. Невідомий строк (вставлений вручну) — подовжуємо, щойно мине 24 год,
   * і отримуємо справжній строк. Повертає, що зроблено.
   */
  async refreshIfDue(): Promise<"none" | "not_due" | "refreshed" | "expired" | "failed"> {
    const token = this.token();
    if (!token) return "none";
    const now = this.now().getTime();
    const issued = Date.parse(this.rt.get("THREADS_TOKEN_ISSUED")) || 0;
    const expires = Date.parse(this.rt.get("THREADS_TOKEN_EXPIRES")) || 0;
    if (expires && expires <= now) {
      this.emit("token", "Токен Threads прострочено — підключіть знову", false);
      return "expired";
    }
    if (issued && now - issued < MIN_AGE_MS) return "not_due";
    if (expires && expires - now > REFRESH_BEFORE_MS) return "not_due";
    try {
      const r = await this.d.client.refresh(token);
      const me = { id: this.rt.get("THREADS_USER_ID"), username: this.rt.get("THREADS_USERNAME") };
      await this.saveToken(r.token, r.expiresIn, me, "system:threads-refresh");
      log.info({ expiresInDays: Math.round(r.expiresIn / 86400) }, "threads.token_refreshed");
      this.emit("token", "Токен Threads подовжено на 60 днів");
      return "refreshed";
    } catch (e) {
      log.warn({ err: explainThreadsError(e) }, "threads.refresh_failed");
      this.emit("token", "Не вдалося подовжити токен Threads", false);
      return "failed";
    }
  }

  // ── Етап 8: Uninstall / Data deletion callback (Meta) ─────

  /**
   * signed_request від Meta: «<base64url підпис>.<base64url JSON>», HMAC-SHA256 ключем Threads App Secret.
   * Повертає дані (user_id) або null, якщо підпис невірний.
   */
  verifySignedRequest(signed: string): { user_id?: string; algorithm?: string } | null {
    const secret = this.rt.get("THREADS_APP_SECRET");
    const [sig, payload] = signed.split(".", 2);
    if (!secret || !sig || !payload) return null;
    const expected = createHmac("sha256", secret).update(payload).digest();
    const got = Buffer.from(sig, "base64url");
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { user_id?: unknown; algorithm?: unknown };
      if (String(data.algorithm ?? "").toUpperCase() !== "HMAC-SHA256") return null;
      return { user_id: data.user_id == null ? undefined : String(data.user_id), algorithm: "HMAC-SHA256" };
    } catch {
      return null;
    }
  }

  /**
   * Запит Meta на видалення даних (або відключення застосунку).
   * Акаунт магазину (user_id = підключений THREADS_USER_ID) → токен і все, що отримано з Threads: діалоги THREADS
   * (коментарі, чернетки), знайдені пости, наші коментарі, пости за посиланням. «Пам'ять Threads» — узагальнені
   * прийоми без чужих текстів — лишається.
   * Інший користувач (тестовий акаунт, перевіряльник Meta) → токен магазину НЕ чіпаємо. Даних за його id ми не
   * зберігаємо (діалоги й пости — лише за ніком), тож видаляти нічого. В обох випадках — код підтвердження,
   * запис у журнал і одне сповіщення адмінам.
   */
  async deleteUserData(userId: string | undefined, actor = "meta:data-deletion"): Promise<{ code: string; scope: DeletionScope }> {
    const code = randomBytes(9).toString("base64url");
    const lastId = (await this.d.redis.get(THREADS_SHOP_ID_KEY).catch(() => null)) ?? "";
    const scope = deletionScope(userId, { connected: this.connected, connectedId: this.rt.get("THREADS_USER_ID") || "", lastId });
    if (scope === "shop") {
      await this.d.prisma.$transaction([
        this.d.prisma.conversation.deleteMany({ where: { channel: "THREADS" } }),
        this.d.prisma.threadsComment.deleteMany(),
        this.d.prisma.threadsObserved.deleteMany(),
        this.d.prisma.threadsLink.deleteMany(),
      ]);
      await this.rt.disconnect(["THREADS_TOKEN", "THREADS_USER_ID", "THREADS_USERNAME", "THREADS_TOKEN_ISSUED", "THREADS_TOKEN_EXPIRES"], actor);
      await this.d.redis.del(OWN_MEDIA_KEY, THREADS_SHOP_ID_KEY).catch(() => 0);
      this.profileCache = null;
      this.emit("token", "Meta: дані Threads видалено на запит", false);
    }
    await this.d.redis.set(`threads:deletion:${code}`, JSON.stringify({ at: this.now().toISOString(), user: userId ?? null, scope }), "EX", 180 * 86_400);
    log.info({ code, scope, user: maskThreadsId(userId) }, "threads.data_deletion_request");
    if (this.d.alert) {
      await this.d.alert(deletionAlertText(scope, userId)).catch((err) => log.warn({ err: String(err) }, "threads.deletion_alert_failed"));
    }
    return { code, scope };
  }

  async deletionStatus(code: string): Promise<{ at: string } | null> {
    if (!/^[\w-]{6,40}$/.test(code)) return null;
    const v = await this.d.redis.get(`threads:deletion:${code}`);
    if (!v) return null;
    try {
      return { at: String((JSON.parse(v) as { at?: unknown }).at ?? "") };
    } catch {
      return null;
    }
  }

  // ── Картка в CRM ──────────────────────────────────────────

  async profile(opts: { refresh?: boolean } = {}): Promise<ThreadsProfile> {
    const token = this.token();
    const empty: ThreadsProfile = { username: this.rt.get("THREADS_USERNAME") || null, name: null, picture: null, followers: null, lastPost: null, error: null };
    if (!token) return empty;
    if (!opts.refresh && this.profileCache && this.profileCache.token === token && Date.now() - this.profileCache.at < 10 * 60_000) return this.profileCache.value;
    let value: ThreadsProfile;
    try {
      const me = await this.d.client.me(token);
      const [followers, posts] = await Promise.all([
        this.d.client.followers(me.id, token).catch(() => null),
        this.d.client.posts(token, 1).catch(() => [] as ThreadsMedia[]),
      ]);
      const p = posts[0];
      value = {
        username: me.username,
        name: me.name ?? null,
        picture: me.threads_profile_picture_url ?? null,
        followers,
        lastPost: p ? { id: p.id, text: (p.text ?? "").slice(0, 200), permalink: p.permalink ?? null, timestamp: p.timestamp ?? null } : null,
        error: null,
      };
    } catch (e) {
      value = { ...empty, error: explainThreadsError(e) };
    }
    this.profileCache = { at: Date.now(), token, value };
    return value;
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    if (!this.token()) return { ok: false, message: "Threads не підключено" };
    const p = await this.profile({ refresh: true });
    if (p.error) return { ok: false, message: p.error };
    return { ok: true, message: `@${p.username} · підписників: ${p.followers ?? "—"}` };
  }

  tokenExpiresAt(): string | null {
    return this.rt.get("THREADS_TOKEN_EXPIRES") || null;
  }

  // ── Публікація ────────────────────────────────────────────

  private requireToken(): string {
    const t = this.token();
    if (!t) throw new ThreadsError("Threads не підключено (CRM → Налаштування → Threads)");
    return t;
  }

  /** Контейнер → (статус) → threads_publish. TEXT або IMAGE (image_url — публічна адреса /media/…). */
  async publish(v: { text: string; imageUrl?: string | null; replyToId?: string | null; topic?: string | null }): Promise<{ id: string; permalink: string | null }> {
    const token = this.requireToken();
    const uid = this.userId();
    const text = clipThreads(v.text);
    const create = (topic?: string) =>
      this.d.client.createContainer(uid, token, {
        mediaType: v.imageUrl ? "IMAGE" : "TEXT",
        text,
        imageUrl: v.imageUrl ?? undefined,
        replyToId: v.replyToId ?? undefined,
        topic,
      });
    // Контейнер — ще не публікація, тож повтор безпечний: через саму лише тему пост не має зірватися.
    const containerId = await create(v.topic ?? undefined).catch((e: unknown) => {
      if (!v.topic || !(e instanceof ThreadsApiError) || e.status !== 400 || e.isAuth || e.isPermission) throw e;
      log.warn({ topic: v.topic, err: explainThreadsError(e) }, "threads.topic_rejected");
      return create();
    });
    await this.waitReady(containerId, token, !!v.imageUrl);
    const id = await this.d.client.publishContainer(uid, token, containerId);
    const permalink = await this.d.client.permalink(id, token);
    return { id, permalink };
  }

  /**
   * Чи вже є серед наших останніх постів такий текст, опублікований після `since`?
   * Потрібно перед повтором: Threads міг опублікувати, а відповідь до нас не дійшла (таймаут).
   */
  async findRecent(text: string, since: Date): Promise<{ id: string; permalink: string | null } | null> {
    const token = this.requireToken();
    const want = sameText(clipThreads(text));
    const posts = await this.d.client.posts(token, 10);
    const hit = posts.find((p) => p.text && sameText(p.text) === want && (!p.timestamp || new Date(p.timestamp).getTime() >= since.getTime() - 60_000));
    return hit ? { id: hit.id, permalink: hit.permalink ?? null } : null;
  }

  /** Перевірка після публікації: пост є і текст збігається. null — усе гаразд, інакше — що не так. */
  async verifyPost(id: string, text: string): Promise<string | null> {
    const token = this.requireToken();
    const m = await this.d.client.media(id, token).catch(() => null);
    if (!m?.id) return "пост не знайдено після публікації";
    if (m.text !== undefined && sameText(m.text) !== sameText(clipThreads(text))) return "текст поста відрізняється від підготовленого";
    return null;
  }

  private async waitReady(containerId: string, token: string, image: boolean): Promise<void> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const attempts = this.d.pollAttempts ?? (image ? 12 : 6);
    const interval = this.d.pollIntervalMs ?? 5000;
    for (let i = 0; i < attempts; i++) {
      const s = await this.d.client.containerStatus(containerId, token);
      if (s.status === "FINISHED" || s.status === "PUBLISHED") return;
      if (s.status === "ERROR" || s.status === "EXPIRED") {
        throw new ThreadsError(`Threads не прийняв публікацію (${s.status}${s.error ? `: ${s.error}` : ""}). Перевірте, що PUBLIC_URL відкривається з інтернету.`);
      }
      await sleep(interval);
    }
    throw new ThreadsError("Threads надто довго обробляє публікацію — спробуємо пізніше");
  }

  // ── Коментарі під нашими постами → «Діалоги» ─────────────

  /** Кожні 15 хв: нові коментарі під нашими постами за 14 днів. Повертає кількість нових. */
  async pollReplies(): Promise<number> {
    const token = this.token();
    if (!token) return 0;
    // Пам'ятаємо id акаунта магазину й поки підключено: запит Meta на видалення даних після відключення в CRM
    // має впізнати, що це саме магазин (див. deletionScope).
    const shopId = this.rt.get("THREADS_USER_ID");
    if (shopId) await this.d.redis.set(THREADS_SHOP_ID_KEY, shopId).catch(() => null);
    const own = (this.rt.get("THREADS_USERNAME") || "").toLowerCase();
    const since = this.now().getTime() - WATCH_DAYS * DAY;
    const all = await this.d.client.posts(token, WATCH_POSTS);
    // Етап 8: id НАШИХ постів (з /me/threads) — лише під ними можлива авто-відповідь.
    await this.rememberOwnMedia(all.map((p) => p.id));
    const posts = all.filter((p) => !p.timestamp || Date.parse(p.timestamp) >= since);
    let fresh = 0;
    for (const post of posts) {
      let replies: ThreadsMedia[];
      try {
        replies = await this.d.client.replies(post.id, token);
      } catch (e) {
        log.warn({ post: post.id, err: explainThreadsError(e) }, "threads.replies_failed");
        continue;
      }
      for (const r of replies) {
        if (r.is_reply_owned_by_me || (r.username && r.username.toLowerCase() === own)) continue;
        if (r.hide_status && !["NOT_HUSHED", "UNHUSHED"].includes(r.hide_status)) continue;
        if (!r.text?.trim()) continue;
        const user = r.username || "user";
        const rec = await this.d.conversations.recordIncoming({
          channel: "THREADS",
          externalThreadId: `${post.id}:${user}`,
          externalId: r.id,
          text: r.text,
          at: r.timestamp ? new Date(r.timestamp) : this.now(),
          title: `@${user}`,
          meta: { rootPost: post.id, postText: (post.text ?? "").slice(0, 200), permalink: r.permalink ?? null, postPermalink: post.permalink ?? null, username: user },
        });
        if (rec.duplicate) continue;
        fresh++;
        // 18.12.2026 (варіант «А»): Threads вимкнено в «Діалогах» — коментар лише збережено: без чернетки ШІ,
        // без авто-відповіді, без сповіщень. Увімкнуть канал — історія на місці.
        if (!(await this.d.conversations.channelEnabled("THREADS"))) {
          if (rec.conversation.aiEnabled) await this.d.conversations.update(rec.conversation.id, { aiEnabled: false });
          continue;
        }
        // Threads: SalesAgent тут не працює — відповідь іде через чернетку (менеджер або авто-відповідь з рейками).
        if (rec.conversation.aiEnabled) await this.d.conversations.update(rec.conversation.id, { aiEnabled: false });
        await this.draft(rec.conversation, r.id, r.text, post.text ?? "", { fresh: true, username: user, permalink: r.permalink ?? post.permalink ?? null }).catch((e) =>
          log.warn({ err: String(e) }, "threads.draft_failed"),
        );
      }
    }
    if (fresh) this.emit("replies", `Нових коментарів у Threads: ${fresh}`);
    if (this.d.afterPoll) await this.d.afterPoll().catch((e) => log.warn({ err: String(e) }, "threads.after_poll_failed"));
    return fresh;
  }

  private async rememberOwnMedia(ids: string[]): Promise<void> {
    const clean = ids.filter((x) => /^[\w-]{1,64}$/.test(x));
    if (!clean.length) return;
    await this.d.redis.sadd(OWN_MEDIA_KEY, ...clean).catch(() => 0);
    await this.d.redis.expire(OWN_MEDIA_KEY, 60 * 86_400).catch(() => 0);
  }

  /** Чи це наш власний пост (id з /me/threads). Кеш у Redis; немає в кеші — перевіряємо в API. */
  async isOwnMedia(id: string): Promise<boolean> {
    if (!id) return false;
    if (await this.d.redis.sismember(OWN_MEDIA_KEY, id).catch(() => 0)) return true;
    const token = this.token();
    if (!token) return false;
    const posts = await this.d.client.posts(token, 50).catch(() => [] as ThreadsMedia[]);
    await this.rememberOwnMedia(posts.map((p) => p.id));
    return posts.some((p) => p.id === id);
  }

  /**
   * Чернетка відповіді від ШІ (або шаблон для питань про ціну). Сама нічого не надсилає.
   * Етап 8: fresh — новий коментар із опитування; тоді чернетка може бути позначена auto (надішле
   * ThreadsAutoReply у межах рейок), або handoff — «потрібен менеджер» (+ сповіщення адмінам).
   */
  async draft(
    conv: Conversation,
    replyToId: string,
    comment: string,
    postText: string,
    ctx: { fresh?: boolean; username?: string; permalink?: string | null } = {},
  ): Promise<ReplyDraft | null> {
    let text: string | null = null;
    let by = "template";
    let intent: string | null = null;
    let confidence: number | null = null;
    let aiFlag: { handoff?: boolean; reason?: string } = {};
    const ruleReason = handoffReason(comment);
    // Недавні відповіді: запрошення й формулювання не повторюються.
    const recent = await this.recentReplies();
    const ai = this.d.llm();
    if (ai) {
      try {
        const extra: { text: string }[] = [];
        const items = this.d.catalog?.search(`${comment} ${postText}`, 5) ?? [];
        if (items.length) {
          extra.push({
            text: `Каталог (лише ці ціни можна називати):\n${items
              .map((i) => `- ${i.name}${i.volume ? ` ${i.volume}` : ""}${i.color ? `, ${i.color}` : ""}: ${i.price} грн${i.inStock ? "" : " (немає в наявності)"}`)
              .join("\n")}`,
          });
        }
        const mem = this.d.memory ? await this.d.memory(["відповідь", "коментар"]).catch(() => "") : "";
        if (mem) extra.push({ text: mem });
        if (!ruleReason) extra.push({ text: inviteHint(comment) });
        if (recent.length) extra.push({ text: `Наші недавні відповіді (не повторюй формулювань):\n${recent.map((r) => `- ${r.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}` });
        const res = await ai.client.chat({
          model: ai.model,
          maxTokens: 1500,
          effort: "low",
          json: { name: "threads_reply", schema: REPLY_JSON as unknown as Record<string, unknown> },
          system: [{ text: REPLY_SYSTEM }, ...extra],
          messages: [{ role: "user", content: `Наш пост: «${postText.slice(0, 500)}»\n\nКоментар @${(ctx.username ?? conv.title ?? "").replace(/^@/, "")}: «${comment.slice(0, 800)}»` }],
        });
        const parsed = ReplySchema.parse(JSON.parse(res.text));
        const calm = !ruleReason && !aiHandoffReason({ intent: parsed.intent, confidence: 1, handoff: parsed.handoff, reason: parsed.reason });
        text = clipThreads(withReplyUtm(calm ? withInvite(parsed.reply, comment, recent) : parsed.reply));
        by = "ai";
        intent = parsed.intent;
        confidence = parsed.confidence ?? null;
        aiFlag = { handoff: parsed.handoff, reason: parsed.reason };
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e) }, "threads.draft_ai_failed");
      }
    }
    if (!text) {
      const tpl = templateReply(comment);
      text = tpl ? withReplyUtm(tpl) : null;
    }
    // «Потрібен менеджер»: правила за словами важать більше за ШІ.
    const contentHandoff = ruleReason ?? (by === "ai" ? aiHandoffReason({ intent, confidence, ...aiFlag }) : null);
    const autoOn = !!ctx.fresh && !!this.d.settings && (await this.d.settings.get("threadsReplies.auto").catch(() => false));
    let handoff: string | null = null;
    let auto = false;
    if (autoOn) {
      if (contentHandoff) handoff = contentHandoff;
      else if (by !== "ai" || !text) handoff = "ШІ не підключено — відповідь пише менеджер";
      else {
        const problem = replyProblem(text, { catalogPrices: this.catalogPrices(), recent: [] });
        if (problem) handoff = `не надіслано автоматично: ${problem}`;
        else auto = true;
      }
    } else if (contentHandoff && ruleReason) {
      handoff = contentHandoff;
    }
    if (!text && !handoff) return null;
    await this.d.prisma.replyDraft.updateMany({ where: { conversationId: conv.id, status: "PENDING" }, data: { status: "REJECTED", error: "замінено новою чернеткою" } });
    const draft = await this.d.prisma.replyDraft.create({
      data: { conversationId: conv.id, replyToId, text: text ?? "", createdBy: by, auto, handoff, intent, confidence },
    });
    // Сповіщаємо адмінів лише про те, що справді потребує людини (скарга, повернення, негатив…).
    if (handoff && contentHandoff && ctx.fresh && this.d.handoff) {
      await this.d.handoff
        .handoff({ conversationId: conv.id, username: (ctx.username ?? conv.title ?? "").replace(/^@/, ""), comment, reason: handoff, draft: text, permalink: ctx.permalink ?? null })
        .catch((e) => log.warn({ err: String(e) }, "threads.handoff_notify_failed"));
      this.emit("handoff", `Threads: потрібен менеджер (${handoff})`, false);
    }
    return draft;
  }

  /** Наші останні відповіді в Threads, новіші першими. */
  private async recentReplies(): Promise<string[]> {
    const rows = await this.d.prisma.message.findMany({
      where: { direction: "OUT", conversation: { channel: "THREADS" } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { text: true },
    });
    return rows.map((r) => r.text);
  }

  /** Ціни й старі ціни каталогу — дозволені в публічних відповідях. */
  catalogPrices(): number[] {
    const out: number[] = [];
    for (const i of this.d.catalog?.all ?? []) {
      out.push(i.price);
      const old = shownOldPrice(i);
      if (old) out.push(old);
    }
    return out;
  }

  /** Нова чернетка для діалогу на останній коментар клієнта (кнопка «Запропонувати відповідь»). */
  async redraft(conversationId: bigint): Promise<ReplyDraft | null> {
    const conv = await this.d.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conv || conv.channel !== "THREADS") throw new ThreadsError("Це не діалог Threads", 404);
    const last = await this.d.prisma.message.findFirst({ where: { conversationId, direction: "IN", externalId: { not: null } }, orderBy: { createdAt: "desc" } });
    if (!last?.externalId) throw new ThreadsError("Немає коментаря клієнта", 404);
    const postText = String((last.meta as { postText?: unknown } | null)?.postText ?? "");
    return this.draft(conv, last.externalId, last.text, postText);
  }

  drafts(conversationId: bigint) {
    return this.d.prisma.replyDraft.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 10 });
  }

  /**
   * Менеджер підтверджує чернетку (можна з правками) → відповідь іде в Threads від імені менеджера.
   * Це єдиний шлях, яким текст ШІ потрапляє в Threads.
   */
  async approveDraft(draftId: bigint, manager: string, editedText?: string): Promise<Result<ReplyDraft>> {
    if (!/^manager:/.test(manager)) return err(new AppError("channel.approval_required", "Підтвердити може лише менеджер"));
    const draft = await this.d.prisma.replyDraft.findUnique({ where: { id: draftId }, include: { conversation: true } });
    if (!draft) return err(new AppError("db.not_found", "Чернетку не знайдено"));
    if (draft.status !== "PENDING") return err(new AppError("validation.invalid_input", "Чернетку вже оброблено"));
    const claimed = await this.d.prisma.replyDraft.updateMany({ where: { id: draftId, status: "PENDING" }, data: { status: "SENDING", approvedBy: manager } });
    if (!claimed.count) return err(new AppError("validation.invalid_input", "Чернетку вже оброблено"));
    const text = clipThreads(editedText?.trim() || draft.text);
    const r = await this.d.conversations.sendToCustomer(draft.conversation, manager, text, { replyToId: draft.replyToId, draftId: String(draftId), draftBy: draft.createdBy });
    if (!r.ok) {
      await this.d.prisma.replyDraft.update({ where: { id: draftId }, data: { status: "PENDING", error: r.error.message } });
      return err(r.error);
    }
    await this.d.prisma.conversation.update({ where: { id: draft.conversationId }, data: { unreadCount: 0, status: "WAITING" } });
    const sent = await this.d.prisma.replyDraft.update({ where: { id: draftId }, data: { status: "SENT", text, sentId: r.value[0]?.externalId ?? null, error: null } });
    this.emit("reply", "Відповідь у Threads надіслано");
    return ok(sent);
  }

  async rejectDraft(draftId: bigint, manager: string): Promise<ReplyDraft> {
    const d = await this.d.prisma.replyDraft.findUnique({ where: { id: draftId } });
    if (!d) throw new ThreadsError("Чернетку не знайдено", 404);
    if (d.status !== "PENDING") throw new ThreadsError("Чернетку вже оброблено", 409);
    return this.d.prisma.replyDraft.update({ where: { id: draftId }, data: { status: "REJECTED", approvedBy: manager } });
  }

  // ── Статистика постів ─────────────────────────────────────

  async postInsights(opts: { refresh?: boolean; limit?: number } = {}): Promise<{
    connected: boolean;
    posts: { id: string; text: string; permalink: string | null; timestamp: string | null; views: number; likes: number; replies: number; reposts: number; quotes: number }[];
    error: string | null;
  }> {
    const token = this.token();
    if (!token) return { connected: false, posts: [], error: null };
    if (!opts.refresh && this.insightsCache && Date.now() - this.insightsCache.at < 15 * 60_000) return this.insightsCache.value as never;
    try {
      const posts = await this.d.client.posts(token, opts.limit ?? 12);
      const rows = await Promise.all(
        posts.map(async (p) => {
          const m = await this.d.client.insights(p.id, token).catch(() => ({}) as Record<string, number>);
          return {
            id: p.id,
            text: (p.text ?? "").slice(0, 160),
            permalink: p.permalink ?? null,
            timestamp: p.timestamp ?? null,
            views: m.views ?? 0,
            likes: m.likes ?? 0,
            replies: m.replies ?? 0,
            reposts: m.reposts ?? 0,
            quotes: m.quotes ?? 0,
          };
        }),
      );
      const value = { connected: true, posts: rows, error: null };
      this.insightsCache = { at: Date.now(), value };
      return value;
    } catch (e) {
      return { connected: true, posts: [], error: explainThreadsError(e) };
    }
  }
}

/** Порівняння текстів без різниці в пробілах і регістрі. */
export function sameText(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Threads рахує до 500 символів (емодзі — за байтами UTF-8). Обрізаємо із запасом. */
export function clipThreads(text: string, max = THREADS_MAX_LEN): string {
  const t = text.trim();
  const bytes = (s: string) => [...s].reduce((n, ch) => n + (/\p{Extended_Pictographic}/u.test(ch) ? Buffer.byteLength(ch) : 1), 0);
  if (bytes(t) <= max) return t;
  let out = "";
  for (const ch of t) {
    if (bytes(out + ch) > max - 1) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

export function explainThreadsError(e: unknown): string {
  if (e instanceof ThreadsApiError) {
    if (e.isAuth) return "Токен Threads недійсний або прострочений — підключіть знову";
    if (e.isPermission) return `Немає дозволу Threads: ${e.message}`;
    return `Threads: ${e.message}`;
  }
  if (e instanceof ThreadsError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

/** Відправка в канал THREADS: відповідь на коментар (reply_to_id). Для RoutingChannelSender. */
export class ThreadsSender implements ChannelSender {
  constructor(private readonly threads: () => ThreadsService | null) {}

  isLive(channel: string): boolean {
    return channel === "THREADS" && !!this.threads()?.connected;
  }

  async send(target: ChannelTarget, text: string): Promise<Result<{ externalId: string | null }>> {
    const t = this.threads();
    if (!t?.connected) return err(new AppError("channel.send_failed", "Threads не підключено"));
    if (!target.replyTo) return err(new AppError("channel.send_failed", "Немає коментаря, на який відповідати"));
    try {
      const r = await t.publish({ text, replyToId: target.replyTo });
      return ok({ externalId: r.id });
    } catch (e) {
      return err(new AppError("channel.send_failed", explainThreadsError(e)));
    }
  }
}

