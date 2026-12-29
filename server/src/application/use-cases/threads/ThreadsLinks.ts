/**
 * Етап 8: «Пости за посиланням» — спостерігач без threads_keyword_search.
 *
 * Чого НЕ робимо (умови Threads, ризик блокування акаунта): не читаємо threads.com, не ходимо в
 * неофіційні / приватні ендпоінти, не автоматизуємо браузер для публікації.
 *
 *   1. Вхід: власник надсилає посилання на пост (threads.com / threads.net) — боту в особисті (лише ADMIN_TG_IDS)
 *      або в CRM «Додати пост».
 *   2. Текст: офіційний oEmbed (graph.threads.com/v1.0/oembed) Meta дозволяє ЛИШЕ для показу поста — не для
 *      витягування, збереження чи аналізу (developers.facebook.com/docs/threads/tools-and-resources/embed-a-threads-post).
 *      Тому oEmbed тут — тільки прев'ю в CRM (не зберігається), а текст для ШІ вставляє власник:
 *      бот просить «надішліть текст поста», у CRM — поле «Текст поста». Якщо oEmbed не відповів — CRM
 *      показує посилання й те саме поле.
 *   3. Навчання: ШІ розбирає пост і «круті коментарі», які вставив власник → прийоми в «Пам'ять Threads»
 *      (схожі зливаються; їх можна вимкнути / виправити).
 *   4. Чернетки: 1–3 коментарі з урахуванням пам'яті й правил пропуску (здоров'я, політика, війна, діти,
 *      негатив, конкуренти), без посилань і продажу.
 *   5. Публікація: «Скопіювати + відкрити пост» — завжди. «Відправити» — лише якщо API справді дозволяє
 *      відповісти на цей пост: потрібен id поста в API (є лише для постів, які знайшов пошук) і дозвіл
 *      (перевіряємо один раз створенням НЕопублікованого контейнера; результат кешуємо на 7 днів).
 *   6. Звіт: що використали, чого навчились — щотижня адмінам у Telegram.
 */
import type { Prisma, PrismaClient, ThreadsComment, ThreadsLink } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { SettingsService } from "../admin/SettingsService.js";
import type { ThreadsLlm, ThreadsService } from "./ThreadsService.js";
import { explainThreadsError } from "./ThreadsService.js";
import type { ThreadsObserver } from "./ThreadsObserver.js";
import { ThreadsApiError, type ThreadsClient } from "../../../infrastructure/threads/ThreadsClient.js";
import { asksForRecommendation, detectLang, draftProblem, kyivDay, skipReason } from "./observer-rules.js";
import { formatInsights, pickInsights } from "./memory.js";
import { AUTO_AUTHOR } from "./auto-reply-rules.js";
import { kyivHour } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";
import { esc } from "../../../shared/html.js";
import { pluralUk } from "../../../shared/plural.js";

const log = makeLogger("threads.links");

export const CAP_KEY = "thlink:cap:reply";
const CAP_TTL = 7 * 86_400;
const AWAIT_TTL = 30 * 60;
const LAST_TTL = 6 * 3600;
const MAX_DRAFTS = 3;

export class LinkError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type LinkDraft = { text: string; why: string; usedInsights: string[] };
export type Capability = { canSend: boolean; reason: string };

// ── Посилання ───────────────────────────────────────────────

const URL_IN_TEXT = /https?:\/\/(?:www\.)?threads\.(?:com|net)\/(?:@[\w.]{1,40}\/post\/[\w-]{5,40}|t\/[\w-]{5,40})[^\s]*/i;

/** Перше посилання на пост Threads у тексті (або null). */
export function findThreadsUrl(text: string): string | null {
  return URL_IN_TEXT.exec(text)?.[0] ?? null;
}

/**
 * https://www.threads.net/@user/post/CODE?xmt=… → { url: https://www.threads.com/@user/post/CODE, username, shortcode }.
 * Короткі /t/CODE — без автора. Інше (профілі, чужі домени) — null.
 */
export function parseThreadsUrl(raw: string): { url: string; username: string | null; shortcode: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!/^(www\.)?threads\.(com|net)$/i.test(u.hostname)) return null;
  const post = /^\/@([\w.]{1,40})\/post\/([\w-]{5,40})\/?$/.exec(u.pathname);
  if (post) return { url: `https://www.threads.com/@${post[1]}/post/${post[2]}`, username: post[1]!.toLowerCase(), shortcode: post[2]! };
  const short = /^\/t\/([\w-]{5,40})\/?$/.exec(u.pathname);
  if (short) return { url: `https://www.threads.com/t/${short[1]}`, username: null, shortcode: short[1]! };
  return null;
}

/** «крутий коментар: …» (укр./рос., з «ий» чи без). */
const STRONG_RE = /^\s*(?:крут(?:ий|ой|і|ые)\s+комм?ентар(?:ий|і|ии)?|strong\s+reply)\s*[:：—–-]\s*/i;
export function strongReplyText(text: string): string | null {
  const m = STRONG_RE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length).trim();
  return rest.length >= 2 ? rest : null;
}

/** Розбирає повідомлення власника: посилання + (необов'язково) текст поста + рядки «крутий коментар:». */
export function splitLinkMessage(text: string): { url: string | null; postText: string; strong: string[] } {
  const url = findThreadsUrl(text);
  const rest = url ? text.replace(url, " ") : text;
  const strong: string[] = [];
  const post: string[] = [];
  for (const line of rest.split(/\r?\n/)) {
    const s = strongReplyText(line);
    if (s) strong.push(s);
    else post.push(line);
  }
  return { url, postText: post.join("\n").trim(), strong };
}

// ── ШІ ──────────────────────────────────────────────────────

const LinkSchema = z.object({
  relevant: z.boolean(),
  why: z.string().max(600),
  insights: z
    .array(
      z.object({
        pattern: z.string().min(3).max(120),
        why: z.string().min(3).max(600),
        example: z.string().max(160),
        tags: z.array(z.string().max(40)).max(8),
        score: z.number().min(0).max(10),
      }),
    )
    .max(8),
  drafts: z.array(z.object({ text: z.string().max(2000), why: z.string().max(400), usedInsights: z.array(z.string().max(20)).max(10) })).max(5),
});
const INSIGHT_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["pattern", "why", "example", "tags", "score"],
  properties: {
    pattern: { type: "string", description: "Прийом коротко: «жартівливе порівняння з буденністю»" },
    why: { type: "string", description: "Чому працює: гумор, емпатія, порада, питання, довжина, тон, емодзі" },
    example: { type: "string", description: "Короткий переказ своїми словами (не цитата), до 120 символів" },
    tags: { type: "array", items: { type: "string" } },
    score: { type: "number", description: "Сила прийому 1–10" },
  },
} as const;
const LINK_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["relevant", "why", "insights", "drafts"],
  properties: {
    relevant: { type: "boolean", description: "Чи доречно магазину коментувати цей пост" },
    why: { type: "string" },
    insights: { type: "array", items: INSIGHT_ITEM, description: "Прийоми з поста й «крутих коментарів» (0–5)" },
    drafts: {
      type: "array",
      description: "1–3 різні варіанти коментаря (порожньо, якщо relevant=false або лише навчання)",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "why", "usedInsights"],
        properties: { text: { type: "string" }, why: { type: "string" }, usedInsights: { type: "array", items: { type: "string" } } },
      },
    },
  },
} as const;

export const LINK_SYSTEM = `Ти ведеш акаунт магазину Stanley у Threads. Власник надіслав чужий пост (і, можливо, «круті коментарі» під ним, які зібрали найбільше реакцій).

1) Навчання: знайди, ЧОМУ пост і круті коментарі чіпляють (гумор, емпатія, корисна порада, питання до автора, довжина, тон, емодзі). Сформулюй узагальнені прийоми (pattern + why), які можна повторити в інших темах. Приклад — лише переказ своїми словами, не цитата. Схожі прийоми об'єднуй.
2) Чернетки: 1–3 РІЗНІ короткі коментарі від магазину — як жива людина, а не бренд:
- Мова — та сама, що в пості. 1–2 речення, до 250 символів, 0–1 емодзі.
- Жодних посилань, @згадок, хештегів, цін, знижок, «пишіть у Direct», закликів купити.
- Мета — щоб автор відповів, а читачі захотіли відкрити наш профіль: чіпляй користю або дотепом, а не рекламою.
- Товар (Stanley / термокухоль) — лише один раз і м'яко, ЛИШЕ якщо автор сам просить порадити: спершу конкретна порада, а наприкінці можна чесно додати, що ми магазин і живі фото є в профілі. Інакше без товару.
- Не вдавай клієнта чи знайомого автора, не вигадуй особистих історій.
- Пост сумний, чутливий, політичний, про війну, хворобу чи дітей, негативний, від конкурента — relevant=false і drafts=[].
- Використай прийоми з пам'яті (якщо пасують) і перелічи їхні id у usedInsights.
Поверни JSON {relevant, why, insights, drafts}.`;

export type LinksDeps = {
  prisma: PrismaClient;
  redis: Redis;
  client: ThreadsClient;
  threads: ThreadsService;
  observer: ThreadsObserver;
  settings: SettingsService;
  llm: () => ThreadsLlm;
  /** App token для oEmbed (TH|app_id|app_secret), якщо Threads вимагатиме токен. */
  appToken?: () => string | null;
  /** Щотижневий звіт адмінам (особисті чати). */
  notifier?: { send(text: string): Promise<number> } | null;
  now?: () => Date;
  onEvent?: (kind: string, text: string, ok?: boolean) => void;
};

export class ThreadsLinks {
  constructor(private readonly d: LinksDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private async get(id: bigint): Promise<ThreadsLink> {
    const l = await this.d.prisma.threadsLink.findUnique({ where: { id } });
    if (!l) throw new LinkError("Пост не знайдено", 404);
    return l;
  }

  static drafts(l: ThreadsLink): LinkDraft[] {
    return Array.isArray(l.drafts) ? (l.drafts as unknown as LinkDraft[]) : [];
  }

  // ── 1. Вхід ───────────────────────────────────────────────

  /** Новий пост за посиланням (той самий пост за 7 днів — оновлюємо наявний). Є текст — одразу аналіз. */
  async add(v: { url: string; text?: string | null; strong?: string[]; source: "telegram" | "crm"; actor: string; chatId?: number | null }): Promise<ThreadsLink> {
    const p = parseThreadsUrl(v.url);
    if (!p) throw new LinkError("Це не посилання на пост Threads (потрібно https://www.threads.com/@нік/post/…)");
    const strong = (v.strong ?? []).map((s) => s.trim().slice(0, 600)).filter((s) => s.length >= 2);
    const prev = await this.d.prisma.threadsLink.findFirst({
      where: { shortcode: p.shortcode, createdAt: { gte: new Date(this.now().getTime() - 7 * 86_400_000) } },
      orderBy: { id: "desc" },
    });
    // id поста в API — лише якщо його вже знайшов пошук (keyword_search) або в пості згадали наш акаунт
    // (mentions, threads_manage_mentions). Інакше API не дає id чужого поста.
    const seen =
      (await this.d.prisma.threadsObserved.findFirst({ where: { kind: "POST", permalink: { contains: `/post/${p.shortcode}` } } })) ??
      (prev?.mediaId ? null : await this.fromMentions(p.shortcode));
    let link: ThreadsLink;
    if (prev) {
      link = await this.d.prisma.threadsLink.update({
        where: { id: prev.id },
        data: {
          strongReplies: [...prev.strongReplies, ...strong].slice(-20),
          ...(v.chatId ? { tgChatId: String(v.chatId) } : {}),
          ...(seen && !prev.mediaId ? { mediaId: seen.mediaId } : {}),
        },
      });
    } else {
      link = await this.d.prisma.threadsLink.create({
        data: {
          url: p.url,
          shortcode: p.shortcode,
          username: p.username ?? seen?.username ?? null,
          mediaId: seen?.mediaId ?? null,
          strongReplies: strong,
          source: v.source,
          createdBy: v.actor,
          tgChatId: v.chatId ? String(v.chatId) : null,
        },
      });
      this.d.onEvent?.("link", `Threads: новий пост за посиланням${p.username ? ` @${p.username}` : ""}`);
    }
    if (v.chatId) await this.d.redis.set(lastKey(v.chatId), String(link.id), "EX", LAST_TTL);
    const text = (v.text ?? "").trim();
    if (text.length >= 3) return this.setText(link.id, text);
    if (prev && strong.length && link.text) {
      await this.learnOnly(link, strong);
      return this.get(link.id);
    }
    return link;
  }

  /** Текст поста від власника → аналіз і чернетки. */
  async setText(id: bigint, text: string): Promise<ThreadsLink> {
    const body = text.trim().slice(0, 3000);
    if (body.length < 3) throw new LinkError("Порожній текст поста");
    await this.get(id);
    await this.d.prisma.threadsLink.update({ where: { id }, data: { text: body, error: null } });
    return this.process(id);
  }

  /** «Крутий коментар:» до поста → навчання (і перерахунок чернеток, якщо їх ще немає). */
  async addStrong(id: bigint, reply: string): Promise<{ link: ThreadsLink; learned: number }> {
    const l = await this.get(id);
    const r = reply.trim().slice(0, 600);
    if (r.length < 2) throw new LinkError("Порожній коментар");
    const link = await this.d.prisma.threadsLink.update({ where: { id }, data: { strongReplies: [...l.strongReplies, r].slice(-20) } });
    if (!link.text) return { link, learned: 0 };
    const learned = await this.learnOnly(link, [r]);
    return { link: await this.get(id), learned };
  }

  // Бот: чекаємо текст поста / останній пост у чаті.
  async awaitText(chatId: number, id: bigint): Promise<void> {
    await this.d.redis.set(awaitKey(chatId), String(id), "EX", AWAIT_TTL);
  }
  async awaiting(chatId: number): Promise<bigint | null> {
    const v = await this.d.redis.get(awaitKey(chatId));
    return v && /^\d+$/.test(v) ? BigInt(v) : null;
  }
  async clearAwait(chatId: number): Promise<void> {
    await this.d.redis.del(awaitKey(chatId));
  }
  async lastFor(chatId: number): Promise<bigint | null> {
    const v = await this.d.redis.get(lastKey(chatId));
    return v && /^\d+$/.test(v) ? BigInt(v) : null;
  }

  // ── 2. Прев'ю (oEmbed — лише показ) ───────────────────────

  /** HTML вбудованого поста для показу в CRM. Не зберігається й не йде в ШІ (умови Meta). */
  async preview(url: string): Promise<{ ok: true; html: string; url: string } | { ok: false; error: string; url: string | null }> {
    const p = parseThreadsUrl(url);
    if (!p) return { ok: false, error: "Це не посилання на пост Threads", url: null };
    try {
      const r = await this.d.client.oembed(p.url, this.d.appToken?.() ?? null);
      return { ok: true, html: r.html, url: p.url };
    } catch (e) {
      log.info({ err: explainThreadsError(e) }, "threads.oembed_failed");
      return { ok: false, error: "Threads не показав пост (приватний, видалений, вікові обмеження або Threads недоступний). Відкрийте його за посиланням і вставте текст.", url: p.url };
    }
  }

  // ── 3–4. Навчання й чернетки ─────────────────────────────

  async process(id: bigint): Promise<ThreadsLink> {
    const l = await this.get(id);
    if (!l.text) return l;
    const s = await this.d.settings.all();
    const own = this.d.threads.profileUsername();
    const reason = skipReason(
      { username: l.username, text: l.text, postedAt: this.now(), isReply: false },
      { now: this.now(), ownUsername: own, competitors: s["threadsObs.competitors"] },
    );
    // Чутливий / негативний / конкурентний пост без «крутих коментарів» — навіть не відправляємо в ШІ.
    if (reason && !l.strongReplies.length) {
      return this.d.prisma.threadsLink.update({ where: { id }, data: { status: "SKIPPED", skipReason: reason, drafts: [], error: null } });
    }
    const ai = this.d.llm();
    if (!ai) {
      return this.d.prisma.threadsLink.update({
        where: { id },
        data: reason ? { status: "SKIPPED", skipReason: reason } : { error: "ШІ не підключено (CRM → Налаштування → ШІ) — чернеток не буде" },
      });
    }
    const out = await this.analyze(l, ai, { drafts: !reason });
    if (!out) return this.d.prisma.threadsLink.update({ where: { id }, data: { error: "ШІ не відповів — спробуйте ще раз" } });
    const learned = await this.merge(out.insights);
    if (reason) {
      return this.d.prisma.threadsLink.update({ where: { id }, data: { status: "SKIPPED", skipReason: reason, drafts: [], learned: { increment: learned }, error: null } });
    }
    const drafts: LinkDraft[] = [];
    const previous = await this.d.observer.recentTexts();
    if (out.relevant) {
      for (const dr of out.drafts) {
        if (drafts.length >= MAX_DRAFTS) break;
        const text = dr.text.trim();
        const problem = draftProblem(text, { text: l.text }, [...drafts.map((x) => x.text), ...previous]);
        if (problem) {
          log.info({ problem }, "threads.link_draft_rejected");
          continue;
        }
        drafts.push({ text, why: dr.why.slice(0, 300), usedInsights: dr.usedInsights.filter((x) => /^\d+$/.test(x)) });
      }
    }
    const status = drafts.length ? "DRAFTED" : "SKIPPED";
    const skip = drafts.length ? null : out.relevant ? "жодна чернетка не пройшла перевірку (посилання, продаж, повтор)" : `ШІ: недоречно${out.why ? ` — ${out.why.slice(0, 160)}` : ""}`;
    const saved = await this.d.prisma.threadsLink.update({
      where: { id },
      data: { status, skipReason: skip, drafts: drafts as unknown as Prisma.InputJsonValue, learned: { increment: learned }, error: null },
    });
    if (drafts.length) this.d.onEvent?.("link_drafts", `Threads: ${drafts.length} варіант(и) коментаря${l.username ? ` для @${l.username}` : ""}`);
    // «Відправити»: один раз перевіряємо, чи API дозволяє відповісти (лише коли знаємо id поста).
    if (drafts.length && saved.mediaId) await this.capability(saved).catch(() => undefined);
    return saved;
  }

  private async learnOnly(l: ThreadsLink, strong: string[]): Promise<number> {
    const ai = this.d.llm();
    if (!ai) return 0;
    const out = await this.analyze({ ...l, strongReplies: strong }, ai, { drafts: false });
    if (!out) return 0;
    const n = await this.merge(out.insights);
    if (n) await this.d.prisma.threadsLink.update({ where: { id: l.id }, data: { learned: { increment: n } } });
    return n;
  }

  private async analyze(l: ThreadsLink, ai: NonNullable<ThreadsLlm>, opts: { drafts: boolean }): Promise<z.infer<typeof LinkSchema> | null> {
    const tags = (l.text.match(/[\p{L}]{4,}/gu) ?? []).slice(0, 12);
    const mem = await pickInsights(this.d.prisma, tags, 8);
    const memory = mem.length ? formatInsights(mem) : "(пам'ять поки порожня)";
    const strong = l.strongReplies.length ? `\n\nКруті коментарі під постом:\n${l.strongReplies.map((r, i) => `${i + 1}. «${r.slice(0, 400)}»`).join("\n")}` : "";
    try {
      const res = await ai.client.chat({
        model: ai.model,
        maxTokens: 3000,
        effort: "low",
        json: { name: "threads_link", schema: LINK_JSON as unknown as Record<string, unknown> },
        system: [{ text: LINK_SYSTEM }, { text: `Пам'ять (прийоми, що працюють):\n${memory}` }],
        messages: [
          {
            role: "user",
            content:
              `${opts.drafts ? "" : "ЛИШЕ НАВЧАННЯ: drafts=[].\n\n"}Пост @${l.username ?? "?"} (мова: ${detectLang(l.text)}${asksForRecommendation(l.text) ? "; автор просить порадити" : ""}):\n«${l.text.slice(0, 2000)}»` +
              strong,
          },
        ],
      });
      const parsed = LinkSchema.parse(JSON.parse(res.text));
      if (!opts.drafts) parsed.drafts = [];
      return parsed;
    } catch (e) {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "threads.link_ai_failed");
      return null;
    }
  }

  private async merge(list: z.infer<typeof LinkSchema>["insights"]): Promise<number> {
    let n = 0;
    for (const ins of list) {
      await this.d.observer.mergeInsight(ins);
      n++;
    }
    if (n) this.d.onEvent?.("learn", `Пам'ять Threads: +${n} ${pluralUk(n, "прийом", "прийоми", "прийомів")} з поста за посиланням`);
    return n;
  }

  // ── 5. Публікація ────────────────────────────────────────

  /** id поста серед згадок нашого акаунта (без дозволу threads_manage_mentions — тихо null). */
  private async fromMentions(shortcode: string): Promise<{ mediaId: string; username: string | null } | null> {
    if (!this.d.threads.connected) return null;
    try {
      const list = await this.d.client.mentions(this.d.threads.userId(), this.d.threads.token());
      const m = list.find((x) => x.permalink?.includes(`/post/${shortcode}`));
      return m ? { mediaId: m.id, username: m.username ?? null } : null;
    } catch (e) {
      log.info({ err: e instanceof Error ? e.message : String(e) }, "threads.mentions_unavailable");
      return null;
    }
  }

  /**
   * Чи можна відповісти на цей пост через API. Потрібні: підключений Threads, id поста (лише якщо його
   * знайшов пошук) і дозвіл. Дозвіл перевіряємо ОДИН раз — створюємо неопублікований контейнер-відповідь
   * (Threads його не показує, сам видаляє за 24 год) — і кешуємо відповідь на 7 днів.
   */
  async capability(l: ThreadsLink): Promise<Capability> {
    if (!this.d.threads.connected) return { canSend: false, reason: "Threads не підключено" };
    if (!l.mediaId) {
      return { canSend: false, reason: "API не дає id чужого поста без дозволу threads_keyword_search або threads_manage_mentions (App Review) — публікуйте вручну" };
    }
    const cached = await this.d.redis.get(CAP_KEY);
    if (cached === "allowed") return { canSend: true, reason: "" };
    if (cached?.startsWith("denied")) return { canSend: false, reason: cached.slice(7) || "Threads не дозволяє відповідати на чужі пости з поточними дозволами" };
    const text = ThreadsLinks.drafts(l)[0]?.text ?? "👍";
    try {
      await this.d.client.createContainer(this.d.threads.userId(), this.d.threads.token(), { mediaType: "TEXT", text, replyToId: l.mediaId });
      await this.d.redis.set(CAP_KEY, "allowed", "EX", CAP_TTL);
      return { canSend: true, reason: "" };
    } catch (e) {
      if (e instanceof ThreadsApiError && (e.isPermission || (e.status >= 400 && e.status < 500 && !e.isAuth))) {
        const why = `Threads не дозволяє відповідати на чужі пости з поточними дозволами (${e.message.slice(0, 120)})`;
        await this.d.redis.set(CAP_KEY, `denied:${why}`, "EX", CAP_TTL);
        log.info({ err: e.message, code: e.code }, "threads.reply_capability_denied");
        return { canSend: false, reason: why };
      }
      return { canSend: false, reason: `Не вдалося перевірити: ${explainThreadsError(e)}` };
    }
  }

  /** «Відправити» — лише якщо capability.canSend; далі — звичайні ліміти спостерігача (publishDue). */
  async send(id: bigint, index: number, actor: string): Promise<ThreadsComment> {
    const l = await this.get(id);
    const dr = ThreadsLinks.drafts(l)[index];
    if (!dr) throw new LinkError("Немає такого варіанта", 404);
    const s = await this.d.settings.all();
    if (!s["threadsObs.enabled"]) throw new LinkError("Публікацію зупинено («⛔ Зупинити все») — увімкніть спостерігача або скопіюйте текст", 409);
    const cap = await this.capability(l);
    if (!cap.canSend) throw new LinkError(cap.reason, 409);
    const problem = draftProblem(dr.text, { text: l.text }, await this.d.observer.recentTexts());
    if (problem) throw new LinkError(`Не можна опублікувати: ${problem}`);
    const seen = await this.d.prisma.threadsObserved.findUnique({ where: { mediaId: l.mediaId! } });
    const c = await this.d.prisma.threadsComment.create({
      data: {
        observedId: seen?.id ?? null,
        targetId: l.mediaId!,
        rootId: l.mediaId!,
        targetUsername: l.username ?? "",
        targetText: l.text.slice(0, 2000),
        targetLink: l.url,
        lang: detectLang(l.text),
        text: dr.text,
        status: "APPROVED",
        approvedBy: actor,
        createdBy: "link",
        insightIds: dr.usedInsights,
      },
    });
    await this.markUsed(id, index, "send", actor, c.id);
    const published = await this.d.observer.publishDue().catch(() => null);
    return published && published.id === c.id ? published : ((await this.d.prisma.threadsComment.findUnique({ where: { id: c.id } })) ?? c);
  }

  // ── 6. Зворотний зв'язок ─────────────────────────────────

  /** Який варіант використали (copy — «Скопіювати + відкрити», telegram — «✅ Використав», send — через API). */
  async markUsed(id: bigint, index: number, via: "copy" | "telegram" | "send", actor: string, commentId?: bigint): Promise<ThreadsLink> {
    const l = await this.get(id);
    const dr = ThreadsLinks.drafts(l)[index];
    if (!dr) throw new LinkError("Немає такого варіанта", 404);
    const first = l.usedDraft === null;
    const out = await this.d.prisma.threadsLink.update({
      where: { id },
      data: { status: "USED", usedDraft: index, usedVia: via, usedAt: this.now(), usedBy: actor, ...(commentId ? { commentId } : {}) },
    });
    // Через API лічильник «використано» збільшить спостерігач під час публікації (insightIds коментаря).
    if (first && via !== "send" && dr.usedInsights.length) {
      await this.d.prisma.threadsInsight.updateMany({ where: { id: { in: dr.usedInsights.filter((x) => /^\d+$/.test(x)).map(BigInt) } }, data: { uses: { increment: 1 } } });
    }
    this.d.onEvent?.("link_used", `Threads: використано варіант ${index + 1}${l.username ? ` для @${l.username}` : ""}`);
    return out;
  }

  async list(limit = 30): Promise<(ThreadsLink & { capability: Capability })[]> {
    const rows = await this.d.prisma.threadsLink.findMany({ orderBy: { id: "desc" }, take: Math.min(Math.max(limit, 1), 100) });
    const out = [];
    for (const r of rows) {
      const capability = r.status === "DRAFTED" || r.status === "USED" ? await this.capability(r).catch(() => ({ canSend: false, reason: "—" })) : { canSend: false, reason: "" };
      out.push({ ...r, capability });
    }
    return out;
  }

  async getOne(id: bigint): Promise<ThreadsLink & { capability: Capability }> {
    const l = await this.get(id);
    return { ...l, capability: await this.capability(l) };
  }

  // ── Щотижневий звіт ──────────────────────────────────────

  async digest(): Promise<string> {
    const since = new Date(this.now().getTime() - 7 * 86_400_000);
    const [insights, links, used, auto, handoffs] = await Promise.all([
      this.d.prisma.threadsInsight.findMany({ where: { createdAt: { gte: since } }, orderBy: { score: "desc" }, take: 5 }),
      this.d.prisma.threadsLink.count({ where: { createdAt: { gte: since } } }),
      this.d.prisma.threadsLink.findMany({ where: { usedAt: { gte: since } }, orderBy: { usedAt: "desc" }, take: 5 }),
      this.d.prisma.message.count({ where: { author: AUTO_AUTHOR, direction: "OUT", createdAt: { gte: since }, conversation: { channel: "THREADS" } } }),
      this.d.prisma.replyDraft.count({ where: { handoff: { not: null }, createdAt: { gte: since }, conversation: { channel: "THREADS" } } }),
    ]);
    const usedCount = await this.d.prisma.threadsLink.count({ where: { usedAt: { gte: since } } });
    const via: Record<string, string> = { copy: "скопійовано", send: "через API", telegram: "з Telegram" };
    const lines = [
      "🧵 <b>Threads за тиждень</b>",
      `Пости за посиланням: ${links}, використано чернеток: ${usedCount}`,
      `Авто-відповіді під нашими постами: ${auto}, передано менеджеру: ${handoffs}`,
      "",
      insights.length ? "🧠 <b>Нове в пам'яті:</b>" : "🧠 Нових прийомів цього тижня немає.",
      ...insights.map((i) => `• ${esc(i.pattern)} — ${esc(i.why.slice(0, 120))}`),
    ];
    if (used.length) {
      lines.push("", "✅ <b>Використані чернетки:</b>");
      for (const l of used) {
        const dr = ThreadsLinks.drafts(l)[l.usedDraft ?? 0];
        if (dr) lines.push(`• ${l.username ? `@${esc(l.username)}: ` : ""}«${esc(dr.text.slice(0, 140))}» (${via[l.usedVia ?? ""] ?? l.usedVia ?? "—"})`);
      }
    }
    return lines.join("\n");
  }

  /** Понеділок ≥ 10:00 за Києвом, один раз на тиждень (замок у Redis). */
  async weeklyIfDue(): Promise<boolean> {
    if (!this.d.notifier) return false;
    const now = this.now();
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", weekday: "short" }).format(now);
    if (weekday !== "Mon" || kyivHour(now) < 10) return false;
    const key = `thlink:digest:${kyivDay(now)}`;
    const fresh = await this.d.redis.set(key, "1", "EX", 8 * 86_400, "NX");
    if (!fresh) return false;
    const sent = await this.d.notifier.send(await this.digest());
    return sent > 0;
  }
}

const awaitKey = (chatId: number) => `thlink:await:${chatId}`;
const lastKey = (chatId: number) => `thlink:last:${chatId}`;
