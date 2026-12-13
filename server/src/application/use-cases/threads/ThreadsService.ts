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
 * Відповіді клієнтів (коментарі під нашими постами) → діалог THREADS «@нік» → ІІ лише пише чернетку
 * (ReplyDraft), надсилає менеджер. ConversationService окремо забороняє автору «ai» писати в Threads.
 */
import { randomBytes } from "node:crypto";
import type { Conversation, PrismaClient, ReplyDraft } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { LlmClient } from "../../ports/llm.js";
import type { ChannelSender, ChannelTarget } from "../../ports/channel-sender.js";
import type { ConversationService } from "../conversations/ConversationService.js";
import type { IntegrationKey, RuntimeConfig } from "../../../infrastructure/config/RuntimeConfig.js";
import { ThreadsApiError, type ThreadsClient, type ThreadsMedia } from "../../../infrastructure/threads/ThreadsClient.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";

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

/** Посилання, які варто додати в профіль Threads (вручну в застосунку — API цього не вміє). */
export const THREADS_PROFILE_LINKS = [
  { label: "Сайт", url: "https://stanleybrand.com.ua" },
  { label: "Лендинг (з міткою Threads)", url: "https://stanleybrand.com.ua/go/?utm_source=threads" },
  { label: "Telegram-бот", url: "https://t.me/StanSmayBot" },
  { label: "Instagram", url: "https://www.instagram.com/krismasdeyson/" },
] as const;

/** Акаунт Threads магазину (той самий нік, що в Instagram). Інший підключений акаунт — попередження в картці. */
export const THREADS_EXPECTED_USERNAME = "krismasdeyson";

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
};

export type ThreadsProfile = {
  username: string | null;
  name: string | null;
  picture: string | null;
  followers: number | null;
  lastPost: { id: string; text: string; permalink: string | null; timestamp: string | null } | null;
  error: string | null;
};

const ReplySchema = z.object({ reply: z.string().max(1200), intent: z.string().max(40) });
const REPLY_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "intent"],
  properties: {
    reply: { type: "string", description: "Публічна відповідь у Threads, до 300 символів" },
    intent: { type: "string", enum: ["price", "order", "question", "praise", "complaint", "other"] },
  },
} as const;

const PRICE_RE = /(ціна|цiна|скільки|скiльки|сколько|почём|почем|вартість|price|how much|cost|купити|куплю|купить|замовити|заказать|замов|order|де купити|где купить|доставк)/i;

/** Шаблон без ІІ: лише для питань про ціну / замовлення (решта — менеджер пише сам). */
export function templateReply(comment: string): string | null {
  if (!PRICE_RE.test(comment)) return null;
  return "Дякуємо за інтерес! 🙌 Ціну й наявність підкажемо в Direct або в Telegram @StanSmayBot. А оформити можна тут: https://stanleybrand.com.ua/go/";
}

export const REPLY_SYSTEM = `Ти — SMM-менеджер магазину оригінальних Stanley (stanleybrand.com.ua). Пишеш ПУБЛІЧНУ відповідь на коментар під нашим постом у Threads.

Правила:
- Мова — та сама, що в коментарі (українська, російська або англійська).
- Коротко й по-людськи: 1–2 речення, до 300 символів, максимум 1 емодзі. Без канцеляриту.
- Питання про ціну, наявність, доставку або як замовити: не називай ціну публічно — запроси в Direct або в Telegram @StanSmayBot, або дай посилання https://stanleybrand.com.ua/go/.
- Похвала — щиро подякуй. Скарга — перепроси й запроси в Direct, щоб розібратися.
- Не вигадуй знижок, подарунків, термінів. Не обіцяй того, чого немає в пості.
Поверни JSON {reply, intent}.`;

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

  userId(): string {
    return this.rt.get("THREADS_USER_ID") || "me";
  }

  get connected(): boolean {
    return !!this.token();
  }

  redirectUri(): string {
    return `${this.d.publicUrl().replace(/\/+$/, "")}/api/integrations/threads/callback`;
  }

  private emit(kind: string, text: string, ok = true): void {
    this.d.onEvent?.(kind, text, ok);
  }

  // ── Підключення ───────────────────────────────────────────

  async start(actor: string): Promise<{ url: string; redirectUri: string }> {
    const appId = this.rt.get("THREADS_APP_ID");
    if (!appId) throw new ThreadsError("Спершу вкажіть Threads App ID");
    if (!this.rt.get("THREADS_APP_SECRET")) throw new ThreadsError("Спершу вкажіть Threads App Secret");
    if (!/^https:\/\//.test(this.d.publicUrl())) throw new ThreadsError("PUBLIC_URL сервера має бути з https://");
    const state = randomBytes(24).toString("base64url");
    await this.d.redis.set(`threads:oauth:${state}`, actor, "EX", 600);
    return { url: this.d.client.authorizeUrl(appId, this.redirectUri(), state), redirectUri: this.redirectUri() };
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
  async publish(v: { text: string; imageUrl?: string | null; replyToId?: string | null }): Promise<{ id: string; permalink: string | null }> {
    const token = this.requireToken();
    const uid = this.userId();
    const text = clipThreads(v.text);
    const containerId = await this.d.client.createContainer(uid, token, {
      mediaType: v.imageUrl ? "IMAGE" : "TEXT",
      text,
      imageUrl: v.imageUrl ?? undefined,
      replyToId: v.replyToId ?? undefined,
    });
    await this.waitReady(containerId, token, !!v.imageUrl);
    const id = await this.d.client.publishContainer(uid, token, containerId);
    const permalink = await this.d.client.permalink(id, token);
    return { id, permalink };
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
    const own = (this.rt.get("THREADS_USERNAME") || "").toLowerCase();
    const since = this.now().getTime() - WATCH_DAYS * DAY;
    const posts = (await this.d.client.posts(token, WATCH_POSTS)).filter((p) => !p.timestamp || Date.parse(p.timestamp) >= since);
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
          meta: { rootPost: post.id, postText: (post.text ?? "").slice(0, 200), permalink: r.permalink ?? null, postPermalink: post.permalink ?? null },
        });
        if (rec.duplicate) continue;
        fresh++;
        // Threads: ІІ ніколи не відповідає сам — діалог веде менеджер.
        if (rec.conversation.aiEnabled) await this.d.conversations.update(rec.conversation.id, { aiEnabled: false });
        await this.draft(rec.conversation, r.id, r.text, post.text ?? "").catch((e) => log.warn({ err: String(e) }, "threads.draft_failed"));
      }
    }
    if (fresh) this.emit("replies", `Нових коментарів у Threads: ${fresh}`);
    return fresh;
  }

  /** Чернетка відповіді від ІІ (або шаблон для питань про ціну). Нічого не надсилає. */
  async draft(conv: Conversation, replyToId: string, comment: string, postText: string): Promise<ReplyDraft | null> {
    let text: string | null = null;
    let by = "template";
    const ai = this.d.llm();
    if (ai) {
      try {
        const res = await ai.client.chat({
          model: ai.model,
          maxTokens: 1500,
          effort: "low",
          json: { name: "threads_reply", schema: REPLY_JSON as unknown as Record<string, unknown> },
          system: [{ text: REPLY_SYSTEM }],
          messages: [{ role: "user", content: `Наш пост: «${postText.slice(0, 500)}»\n\nКоментар @${conv.title ?? ""}: «${comment.slice(0, 800)}»` }],
        });
        const parsed = ReplySchema.parse(JSON.parse(res.text));
        text = clipThreads(parsed.reply);
        by = "ai";
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e) }, "threads.draft_ai_failed");
      }
    }
    text ??= templateReply(comment);
    if (!text) return null;
    await this.d.prisma.replyDraft.updateMany({ where: { conversationId: conv.id, status: "PENDING" }, data: { status: "REJECTED", error: "замінено новою чернеткою" } });
    return this.d.prisma.replyDraft.create({ data: { conversationId: conv.id, replyToId, text, createdBy: by } });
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
   * Це єдиний шлях, яким текст ІІ потрапляє в Threads.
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

