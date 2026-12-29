/**
 * Етап 7: «Threads-спостерігач». Цілий день дивиться пости за темами, запам'ятовує, чому чужі відповіді
 * «вистрілили» («Пам'ять Threads»), і під схожими свіжими постами пропонує доречний людський коментар.
 *
 * Цикл (tick() з планувальника, кожні threadsObs.everyMin хв):
 *   discover()      — keyword_search по 3 темах за раз (по колу): TOP (для навчання) + RECENT (для коментарів);
 *                     під популярними постами пробує прочитати відповіді (Threads може не дозволити — тоді
 *                     вчимося на тих відповідях, що потрапили у видачу TOP самі).
 *   draftNew()      — свіжі (≤ 48 год) релевантні пости, що пройшли правила безпеки → чернетка від ШІ.
 *   publishDue()    — лише підтверджені (APPROVED) і лише в межах лімітів: ≤ cap/день, ≥ 3 хв + випадкова пауза,
 *                     9:00–22:00, автору ≤ 1 на 7 днів, у треді ≤ 1.
 * Щогодини: learn() (ШІ виділяє, чому відповіді спрацювали → ThreadsInsight) і refreshMetrics()
 * (лайки/відповіді наших коментарів → оцінки інсайтів).
 *
 * Режим «З підтвердженням» (за замовчуванням): чернетка DRAFT → CRM і Telegram (✅ / ✏️ / ❌) → APPROVED.
 * Режим «Авто» вмикає лише власник; навіть тоді діють усі ліміти. Вимикач — threadsObs.enabled.
 */
import type { Prisma, PrismaClient, ThreadsComment, ThreadsInsight, ThreadsObserved } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { SettingsService, Settings } from "../admin/SettingsService.js";
import type { ThreadsLlm, ThreadsService } from "./ThreadsService.js";
import { explainThreadsError } from "./ThreadsService.js";
import { ThreadsApiError, type ThreadsClient, type ThreadsMedia } from "../../../infrastructure/threads/ThreadsClient.js";
import {
  AUTHOR_COOLDOWN_MS,
  DUP_WINDOW,
  MAX_POST_AGE_MS,
  SEARCH_PAUSE_MS,
  asksForRecommendation,
  canPublish,
  detectLang,
  draftProblem,
  kyivDay,
  matchTopics,
  nextSlot,
  searchAllowed,
  similarity,
  skipReason,
  standoutReplies,
  updatedScore,
} from "./observer-rules.js";
import { pickInsights } from "./memory.js";
import { makeLogger } from "../../../shared/logger.js";
import { pluralUk } from "../../../shared/plural.js";

const log = makeLogger("threads.observer");

const TOPICS_PER_TICK = 3;
/** Власний ліміт пошукових запитів на добу (Threads дозволяє 2200 / 24 год на користувача). */
const SEARCH_BUDGET = 1200;
const MAX_DRAFTS_PER_TICK = 3;
const LEARN_BATCH = 30;
const SNIPPET = 280;

export type ApprovalRef = { chatId: number; messageId: number };

export interface ThreadsCommentNotifier {
  requestApproval(c: ThreadsComment): Promise<ApprovalRef[]>;
  resolve(c: ThreadsComment, refs: ApprovalRef[], note: string): Promise<void>;
}

export type ObserverDeps = {
  prisma: PrismaClient;
  redis: Redis;
  client: ThreadsClient;
  threads: ThreadsService;
  settings: SettingsService;
  llm: () => ThreadsLlm;
  notifier?: ThreadsCommentNotifier | null;
  now?: () => Date;
  random?: () => number;
  onEvent?: (kind: string, text: string, ok?: boolean) => void;
};

export class ObserverError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Обмеження API, на які натрапили (показуються в CRM і в звіті). */
export type ApiLimits = { searchOwnOnly: boolean; repliesBlocked: boolean; searchBlocked: boolean; noLikeCounts: true };

const DraftSchema = z.object({
  relevant: z.boolean(),
  reply: z.string().max(2000),
  usedInsights: z.array(z.string().max(20)).max(10),
  why: z.string().max(400),
});
const DRAFT_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["relevant", "reply", "usedInsights", "why"],
  properties: {
    relevant: { type: "boolean", description: "Чи доречно взагалі коментувати цей пост від імені магазину" },
    reply: { type: "string", description: "Коментар, до 250 символів; порожньо, якщо relevant=false" },
    usedInsights: { type: "array", items: { type: "string" }, description: "id використаних інсайтів" },
    why: { type: "string", description: "Коротко, чому такий коментар" },
  },
} as const;

const InsightsSchema = z.object({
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
    .max(15),
});
const INSIGHTS_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["insights"],
  properties: {
    insights: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["pattern", "why", "example", "tags", "score"],
        properties: {
          pattern: { type: "string", description: "Прийом коротко: «жартівливе порівняння з буденністю»" },
          why: { type: "string", description: "Чому спрацювало: гумор, емпатія, корисна порада, питання, довжина, тон, емодзі, час" },
          example: { type: "string", description: "Короткий переказ своїми словами (не цитата), до 120 символів" },
          tags: { type: "array", items: { type: "string" }, description: "Теми/ситуації: кава, спортзал, подарунок, мама…" },
          score: { type: "number", description: "Наскільки сильний прийом, 1–10" },
        },
      },
    },
  },
} as const;

export const DRAFT_SYSTEM = `Ти ведеш акаунт магазину Stanley у Threads і пишеш КОРОТКИЙ коментар під чужим постом — як жива людина, а не бренд.

Обов'язково:
- Мова — та сама, що в пості.
- Доречно до змісту поста: підтримай, пожартуй м'яко, дай корисну дрібну пораду або постав щире питання. 1–2 речення, до 250 символів, 0–1 емодзі.
- Мета — щоб автор відповів, а читачі захотіли відкрити наш профіль: чіпляй користю або дотепом, а не рекламою. Загальні «клас!», «гарно!» не годяться.
- Жодних посилань, @згадок, хештегів, цін, знижок, «пишіть у Direct», закликів купити.
- Товар (Stanley / термокухоль) можна згадати ОДИН раз і м'яко ЛИШЕ якщо автор сам просить порадити термокухоль чи подарунок: тоді спершу конкретна порада (об'єм, для чого), а наприкінці можна чесно додати, що ми магазин і живі фото є в профілі. Інакше — без товару взагалі.
- Не вдавай, що ти клієнт чи знайомий автора; не вигадуй особистих історій.
- Якщо пост сумний, чутливий, політичний, про хворобу чи дітей, або коментар магазину там недоречний — relevant=false.
- Використай прийоми з «пам'яті» (якщо пасують) і перелічи їхні id у usedInsights.
Поверни JSON {relevant, reply, usedInsights, why}.`;

export const LEARN_SYSTEM = `Ти аналізуєш відповіді в Threads, які зібрали значно більше реакцій, ніж сусідні. Для кожної знайди, ЧОМУ вона спрацювала: гумор, емпатія, корисна порада, питання до автора, довжина, тон, емодзі, швидкість відповіді.
Сформулюй узагальнені прийоми (pattern + why), які можна повторити в інших темах. Приклад — лише короткий переказ своїми словами, не цитата. Схожі прийоми об'єднуй. Поверни JSON {insights: [...]}.`;

export class ThreadsObserver {
  constructor(private readonly d: ObserverDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }
  private emit(kind: string, text: string, ok = true): void {
    this.d.onEvent?.(kind, text, ok);
  }
  private settings(): Promise<Settings> {
    return this.d.settings.all();
  }

  async limits(): Promise<ApiLimits> {
    const [own, rep, blocked] = await Promise.all([
      this.d.redis.get("thobs:limit:searchOwnOnly"),
      this.d.redis.get("thobs:limit:repliesBlocked"),
      this.d.redis.get("thobs:limit:searchBlocked"),
    ]);
    // searchBlocked: до 19.12.2026 — «1», тепер — до якого моменту (мс) пошук на паузі; ключ живе стільки ж.
    return { searchOwnOnly: own === "1", repliesBlocked: rep === "1", searchBlocked: !!blocked, noLikeCounts: true };
  }

  // ── 1. Пошук ─────────────────────────────────────────────

  /** Наступні теми по колу. */
  private async nextTopics(topics: string[]): Promise<string[]> {
    if (!topics.length) return [];
    const i = Number(await this.d.redis.incrby("thobs:topicIdx", TOPICS_PER_TICK)) - TOPICS_PER_TICK;
    return Array.from({ length: Math.min(TOPICS_PER_TICK, topics.length) }, (_, k) => topics[(i + k) % topics.length]!);
  }

  private async spendSearch(n: number): Promise<boolean> {
    const key = `thobs:q:${kyivDay(this.now())}`;
    const used = await this.d.redis.incrby(key, n);
    await this.d.redis.expire(key, 2 * 86_400);
    return used <= SEARCH_BUDGET;
  }

  /** opts.manual — кнопка в CRM: пробує шукати й під час паузи після 403. */
  async discover(opts: { manual?: boolean } = {}): Promise<{ found: number; topics: string[] }> {
    const s = await this.settings();
    const token = this.d.threads.token();
    if (!s["threadsObs.enabled"] || !token) return { found: 0, topics: [] };
    // Meta відмовила в дозволі threads_keyword_search → пошук на паузі (добу), а не 48 марних запитів на день.
    // Решта спостерігача (пости за посиланням, чернетки, публікація) працює далі.
    const blocked = Number((await this.d.redis.get("thobs:limit:searchBlocked")) ?? 0) || null;
    if (!searchAllowed(blocked, this.now(), opts.manual)) return { found: 0, topics: [] };
    const topics = await this.nextTopics(s["threadsObs.topics"]);
    const own = (await this.ownUsername()).toLowerCase();
    let found = 0;
    for (const topic of topics) {
      if (!(await this.spendSearch(2))) {
        log.warn("threads.search_budget_exhausted");
        break;
      }
      for (const type of ["TOP", "RECENT"] as const) {
        let rows: ThreadsMedia[];
        try {
          rows = await this.d.client.search(token, topic, { type, limit: 25 });
        } catch (e) {
          if (e instanceof ThreadsApiError && e.isPermission) {
            // Один запис у журнал і одна червона подія на паузу; наступна спроба — після паузи.
            const until = this.now().getTime() + SEARCH_PAUSE_MS;
            await this.d.redis.set("thobs:limit:searchBlocked", String(until), "PX", SEARCH_PAUSE_MS);
            log.warn({ until: new Date(until).toISOString(), err: explainThreadsError(e) }, "threads.search_paused");
            this.emit("search", "Пошук Threads недоступний: немає дозволу threads_keyword_search — наступна спроба через добу", false);
            return { found, topics };
          }
          log.warn({ topic, err: explainThreadsError(e) }, "threads.search_failed");
          continue;
        }
        // Без схваленого threads_keyword_search Threads шукає лише серед наших постів.
        if (rows.length && rows.every((r) => (r.username ?? "").toLowerCase() === own)) {
          await this.d.redis.set("thobs:limit:searchOwnOnly", "1", "EX", 86_400);
        } else if (rows.length) {
          await this.d.redis.del("thobs:limit:searchOwnOnly", "thobs:limit:searchBlocked");
        }
        for (const [i, r] of rows.entries()) {
          if ((r.username ?? "").toLowerCase() === own) continue;
          if (await this.save(r, topic, type === "TOP" ? i + 1 : null)) found++;
        }
        if (type === "TOP") await this.collectReplies(rows.filter((r) => !r.is_reply && r.has_replies).slice(0, 3), topic, token);
      }
    }
    if (found) this.emit("discover", `Threads: знайдено ${found} ${pluralUk(found, "новий пост", "нові пости", "нових постів")} (${topics.join(", ")})`);
    return { found, topics };
  }

  private async save(r: ThreadsMedia, topic: string, rank: number | null): Promise<boolean> {
    const data = {
      kind: r.is_reply ? "REPLY" : "POST",
      rootId: r.root_post?.id ?? (r.is_reply ? null : r.id),
      parentId: r.replied_to?.id ?? null,
      username: r.username ?? null,
      text: (r.text ?? "").slice(0, SNIPPET),
      permalink: r.permalink ?? null,
      postedAt: r.timestamp ? new Date(r.timestamp) : null,
      topic,
      rank,
      hasReplies: !!r.has_replies,
      audience: r.reply_audience ?? null,
    };
    const created = await this.d.prisma.threadsObserved.createMany({ data: [{ mediaId: r.id, ...data }], skipDuplicates: true });
    if (created.count) return true;
    // уже бачили — оновлюємо місце у видачі (краще з двох)
    if (rank !== null) {
      await this.d.prisma.threadsObserved.updateMany({ where: { mediaId: r.id, OR: [{ rank: null }, { rank: { gt: rank } }] }, data: { rank } });
    }
    return false;
  }

  /** Відповіді під популярними чужими постами — якщо Threads дозволяє (документовано лише для власних постів). */
  private async collectReplies(posts: ThreadsMedia[], topic: string, token: string): Promise<void> {
    if (await this.d.redis.get("thobs:limit:repliesBlocked")) return;
    for (const p of posts) {
      try {
        const replies = await this.d.client.replies(p.id, token);
        for (const [i, r] of replies.entries()) await this.save({ ...r, is_reply: true, root_post: r.root_post ?? { id: p.id } }, topic, i + 1);
      } catch (e) {
        if (e instanceof ThreadsApiError && (e.isPermission || e.status === 400)) {
          await this.d.redis.set("thobs:limit:repliesBlocked", "1", "EX", 86_400);
          log.info({ err: e.message }, "threads.replies_of_others_blocked");
          return;
        }
        log.warn({ err: explainThreadsError(e) }, "threads.collect_replies_failed");
      }
    }
  }

  private async ownUsername(): Promise<string> {
    return this.d.threads.profile().then((p) => p.username ?? "").catch(() => "");
  }

  // ── 2. Пам'ять ───────────────────────────────────────────

  /** Щогодини: «вистрілені» відповіді → прийоми (ThreadsInsight), схожі об'єднуються. */
  async learn(): Promise<{ analyzed: number; created: number; merged: number }> {
    const rows = await this.d.prisma.threadsObserved.findMany({
      where: { kind: "REPLY", analyzedAt: null },
      orderBy: { id: "asc" },
      take: 300,
    });
    if (!rows.length) return { analyzed: 0, created: 0, merged: 0 };
    const ids = standoutReplies(rows.map((r) => ({ id: r.mediaId, rootId: r.rootId, likes: r.likes, rank: r.rank, hasReplies: r.hasReplies })));
    const picked = rows.filter((r) => ids.includes(r.mediaId)).slice(0, LEARN_BATCH);
    const ai = this.d.llm();
    let created = 0;
    let merged = 0;
    if (picked.length && ai) {
      const parents = await this.d.prisma.threadsObserved.findMany({ where: { mediaId: { in: picked.map((p) => p.rootId).filter((x): x is string => !!x) } } });
      const parentText = new Map(parents.map((p) => [p.mediaId, p.text]));
      const list = picked
        .map((r, i) => `${i + 1}. Тема: ${r.topic ?? "—"}. Пост: «${(parentText.get(r.rootId ?? "") ?? "").slice(0, 160)}»\n   Відповідь: «${r.text.slice(0, 200)}»${r.likes != null ? ` (лайків: ${r.likes})` : r.rank ? ` (місце у TOP: ${r.rank})` : ""}`)
        .join("\n");
      try {
        const res = await ai.client.chat({
          model: ai.model,
          maxTokens: 4000,
          effort: "low",
          json: { name: "threads_insights", schema: INSIGHTS_JSON as unknown as Record<string, unknown> },
          system: [{ text: LEARN_SYSTEM }],
          messages: [{ role: "user", content: list }],
        });
        const parsed = InsightsSchema.parse(JSON.parse(res.text));
        for (const ins of parsed.insights) {
          const r = await this.mergeInsight(ins);
          if (r === "created") created++;
          else merged++;
        }
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e) }, "threads.learn_failed");
        return { analyzed: 0, created, merged }; // спробуємо наступного разу
      }
    }
    await this.d.prisma.threadsObserved.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { analyzedAt: this.now() } });
    if (created || merged) this.emit("learn", `Пам'ять Threads: +${created} ${pluralUk(created, "новий прийом", "нові прийоми", "нових прийомів")}, ${merged} уточнено`);
    return { analyzed: rows.length, created, merged };
  }

  /** Новий прийом або злиття зі схожим (схожість назви/пояснення ≥ 0.45). */
  async mergeInsight(ins: { pattern: string; why: string; example: string; tags: string[]; score: number }): Promise<"created" | "merged"> {
    const example = ins.example.slice(0, 160);
    const tags = [...new Set(ins.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 8);
    const all = await this.d.prisma.threadsInsight.findMany({ take: 500 });
    const twin = all
      .map((x) => ({ x, sim: Math.max(similarity(x.pattern, ins.pattern), similarity(`${x.pattern} ${x.why}`, `${ins.pattern} ${ins.why}`)) }))
      .filter((r) => r.sim >= 0.45)
      .sort((a, b) => b.sim - a.sim)[0];
    if (twin) {
      const x = twin.x;
      await this.d.prisma.threadsInsight.update({
        where: { id: x.id },
        data: {
          sources: { increment: 1 },
          score: Math.round(((x.score * x.sources + ins.score) / (x.sources + 1)) * 1000) / 1000,
          tags: [...new Set([...x.tags, ...tags])].slice(0, 12),
          why: x.why.length >= ins.why.length ? x.why : ins.why,
        },
      });
      return "merged";
    }
    await this.d.prisma.threadsInsight.create({ data: { pattern: ins.pattern.trim(), why: ins.why.trim(), example, tags, score: ins.score } });
    return "created";
  }

  // ── 3. Чернетки ──────────────────────────────────────────

  async draftNew(): Promise<number> {
    const s = await this.settings();
    if (!s["threadsObs.enabled"]) return 0;
    const now = this.now();
    const fresh = await this.d.prisma.threadsObserved.findMany({
      where: { kind: "POST", status: "NEW", postedAt: { gte: new Date(now.getTime() - MAX_POST_AGE_MS) } },
      orderBy: [{ postedAt: "desc" }],
      take: 40,
    });
    const own = await this.ownUsername();
    let made = 0;
    for (const p of fresh) {
      if (made >= MAX_DRAFTS_PER_TICK) break;
      const r = await this.consider(p, s, own);
      if (r) made++;
    }
    // Застарілі необроблені — позначаємо, щоб не висіли.
    await this.d.prisma.threadsObserved.updateMany({
      where: { kind: "POST", status: "NEW", postedAt: { lt: new Date(now.getTime() - MAX_POST_AGE_MS) } },
      data: { status: "SKIPPED", skipReason: "старший за 48 год" },
    });
    return made;
  }

  private async skip(p: ThreadsObserved, reason: string): Promise<null> {
    await this.d.prisma.threadsObserved.update({ where: { id: p.id }, data: { status: "SKIPPED", skipReason: reason } });
    return null;
  }

  /** Перевірити пост і (якщо можна) зробити чернетку. */
  async consider(p: ThreadsObserved, s: Settings, own: string): Promise<ThreadsComment | null> {
    const reason = skipReason(
      { username: p.username, text: p.text, postedAt: p.postedAt, isReply: p.kind === "REPLY", audience: p.audience },
      { now: this.now(), ownUsername: own, competitors: s["threadsObs.competitors"] },
    );
    if (reason) return this.skip(p, reason);
    // Тема, за якою Threads знайшов пост, + ті, що згадані в тексті.
    const topics = [...new Set([...(p.topic && s["threadsObs.topics"].includes(p.topic) ? [p.topic] : []), ...matchTopics(p.text, s["threadsObs.topics"])])];
    if (!topics.length) return this.skip(p, "не за темою");
    // Ще до ШІ: автор / тред, де ми вже були.
    const rootId = p.rootId ?? p.mediaId;
    const prior = await this.d.prisma.threadsComment.findFirst({
      where: {
        status: { in: ["DRAFT", "APPROVED", "PUBLISHED"] },
        OR: [{ rootId }, { targetUsername: p.username ?? "", createdAt: { gte: new Date(this.now().getTime() - AUTHOR_COOLDOWN_MS) } }],
      },
    });
    if (prior) return this.skip(p, prior.rootId === rootId ? "у цьому треді вже є наш коментар" : "цьому автору вже писали за 7 днів");
    const ai = this.d.llm();
    if (!ai) return null; // без ШІ коментарів не пишемо; пост лишається NEW
    const insights = await this.pickInsights(topics);
    let draft: z.infer<typeof DraftSchema>;
    try {
      const memory = insights.length
        ? insights.map((i) => `[${i.id}] ${i.pattern} — ${i.why}${i.example ? ` (напр.: ${i.example})` : ""}`).join("\n")
        : "(пам'ять поки порожня)";
      const res = await ai.client.chat({
        model: ai.model,
        maxTokens: 2000,
        effort: "low",
        json: { name: "threads_comment", schema: DRAFT_JSON as unknown as Record<string, unknown> },
        system: [{ text: DRAFT_SYSTEM }, { text: `Пам'ять (прийоми, що працюють):\n${memory}` }],
        messages: [
          {
            role: "user",
            content: `Пост @${p.username ?? "?"} (тема: ${topics.join(", ")}; мова: ${detectLang(p.text)}${asksForRecommendation(p.text) ? "; автор просить порадити" : ""}):\n«${p.text}»`,
          },
        ],
      });
      draft = DraftSchema.parse(JSON.parse(res.text));
    } catch (e) {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "threads.observer_draft_failed");
      return null;
    }
    if (!draft.relevant || !draft.reply.trim()) return this.skip(p, `ШІ: недоречно${draft.why ? ` — ${draft.why.slice(0, 120)}` : ""}`);
    const previous = await this.recentTexts();
    const problem = draftProblem(draft.reply, p, previous);
    if (problem) return this.skip(p, `чернетка відхилена: ${problem}`);
    const known = new Set(insights.map((i) => String(i.id)));
    const auto = s["threadsObs.mode"] === "auto";
    const c = await this.d.prisma.threadsComment.create({
      data: {
        observedId: p.id,
        targetId: p.mediaId,
        rootId,
        targetUsername: p.username ?? "",
        targetText: p.text,
        targetLink: p.permalink,
        lang: detectLang(p.text),
        text: draft.reply.trim(),
        status: auto ? "APPROVED" : "DRAFT",
        approvedBy: auto ? "auto" : null,
        insightIds: draft.usedInsights.filter((id) => known.has(id)),
        createdBy: "ai",
      },
    });
    await this.d.prisma.threadsObserved.update({ where: { id: p.id }, data: { status: "DRAFTED" } });
    if (!auto) await this.askApproval(c);
    this.emit("draft", `Чернетка коментаря для @${c.targetUsername}${auto ? " (авто)" : " — чекає підтвердження"}`);
    return c;
  }

  private async pickInsights(topics: string[]): Promise<ThreadsInsight[]> {
    return pickInsights(this.d.prisma, topics, 8);
  }

  /** Наші останні 200 коментарів (будь-якого статусу, крім відхилених) — для перевірки на повтор. */
  async recentTexts(excludeId?: bigint): Promise<string[]> {
    const rows = await this.d.prisma.threadsComment.findMany({
      where: { status: { in: ["DRAFT", "APPROVED", "PUBLISHED"] }, ...(excludeId ? { id: { not: excludeId } } : {}) },
      orderBy: { createdAt: "desc" },
      take: DUP_WINDOW,
      select: { text: true },
    });
    return rows.map((r) => r.text);
  }

  private async askApproval(c: ThreadsComment): Promise<void> {
    if (!this.d.notifier) return;
    try {
      const refs = await this.d.notifier.requestApproval(c);
      if (refs.length) await this.d.prisma.threadsComment.update({ where: { id: c.id }, data: { tgMessages: refs as unknown as Prisma.InputJsonValue } });
    } catch (e) {
      log.warn({ err: String(e) }, "threads.approval_send_failed");
    }
  }

  private async resolveApproval(c: ThreadsComment, note: string): Promise<void> {
    const refs = (Array.isArray(c.tgMessages) ? c.tgMessages : []) as unknown as ApprovalRef[];
    if (!this.d.notifier || !refs.length) return;
    await this.d.notifier.resolve(c, refs, note).catch(() => undefined);
    await this.d.prisma.threadsComment.update({ where: { id: c.id }, data: { tgMessages: [] } }).catch(() => undefined);
  }

  // ── Дії людини (CRM / Telegram) ──────────────────────────

  private async get(id: bigint): Promise<ThreadsComment> {
    const c = await this.d.prisma.threadsComment.findUnique({ where: { id } });
    if (!c) throw new ObserverError("Коментар не знайдено", 404);
    return c;
  }

  async approve(id: bigint, actor: string, text?: string): Promise<ThreadsComment> {
    const c = await this.get(id);
    if (!["DRAFT", "FAILED"].includes(c.status)) throw new ObserverError("Цей коментар уже оброблено", 409);
    const body = (text ?? c.text).trim();
    const problem = draftProblem(body, { text: c.targetText }, await this.recentTexts(c.id));
    if (problem) throw new ObserverError(`Не можна опублікувати: ${problem}`);
    const out = await this.d.prisma.threadsComment.update({ where: { id }, data: { status: "APPROVED", text: body, approvedBy: actor, error: null } });
    await this.resolveApproval(c, `✅ Підтверджено (${who(actor)}) — вийде з урахуванням лімітів`);
    return out;
  }

  async edit(id: bigint, text: string, actor: string): Promise<ThreadsComment> {
    const c = await this.get(id);
    if (!["DRAFT", "FAILED"].includes(c.status)) throw new ObserverError("Редагувати можна лише чернетку", 409);
    const body = text.trim();
    const problem = draftProblem(body, { text: c.targetText }, await this.recentTexts(c.id));
    if (problem) throw new ObserverError(`Не підходить: ${problem}`);
    const out = await this.d.prisma.threadsComment.update({ where: { id }, data: { text: body, createdBy: c.createdBy === "ai" ? `ai+${actor}` : c.createdBy } });
    return out;
  }

  async reject(id: bigint, actor: string): Promise<ThreadsComment> {
    const c = await this.get(id);
    if (c.status === "PUBLISHED") throw new ObserverError("Вже опубліковано", 409);
    const out = await this.d.prisma.threadsComment.update({ where: { id }, data: { status: "REJECTED", approvedBy: actor } });
    await this.resolveApproval(c, `❌ Пропущено (${who(actor)})`);
    return out;
  }

  /** Кнопки в Telegram ✅ / ❌ (✏️ — окремо, через відповідь на повідомлення бота). */
  async handleTelegramAction(action: "ok" | "skip", id: bigint, actor: string): Promise<string> {
    try {
      if (action === "ok") {
        await this.approve(id, actor);
        return "Підтверджено — вийде з урахуванням лімітів";
      }
      await this.reject(id, actor);
      return "Пропущено";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  // ── 4. Публікація з лімітами ─────────────────────────────

  private async publishedSince(ms: number) {
    return this.d.prisma.threadsComment.findMany({
      where: { status: "PUBLISHED", publishedAt: { gte: new Date(this.now().getTime() - ms) } },
      select: { targetUsername: true, rootId: true, publishedAt: true },
    });
  }

  /** Одна публікація за прохід, лише APPROVED і лише якщо дозволяють усі ліміти. */
  async publishDue(): Promise<ThreadsComment | null> {
    const s = await this.settings();
    if (!s["threadsObs.enabled"] || !this.d.threads.connected) return null;
    const next = await this.d.prisma.threadsComment.findFirst({ where: { status: "APPROVED" }, orderBy: { updatedAt: "asc" } });
    if (!next) return null;
    const now = this.now();
    const target = next.observedId ? await this.d.prisma.threadsObserved.findUnique({ where: { id: next.observedId } }) : null;
    if (target?.postedAt && now.getTime() - target.postedAt.getTime() > MAX_POST_AGE_MS) {
      await this.d.prisma.threadsComment.update({ where: { id: next.id }, data: { status: "REJECTED", error: "пост старший за 48 год — не коментуємо" } });
      return null;
    }
    const published = (await this.publishedSince(AUTHOR_COOLDOWN_MS + 86_400_000)).map((p) => ({ ...p, publishedAt: p.publishedAt! }));
    // Тред — за весь час, не лише за 8 днів.
    const threadSeen = await this.d.prisma.threadsComment.count({ where: { status: "PUBLISHED", rootId: next.rootId } });
    if (threadSeen) published.push({ targetUsername: "", rootId: next.rootId, publishedAt: new Date(0) });
    const nextAt = await this.d.redis.get("thobs:nextAt");
    const gate = canPublish(
      { now, author: next.targetUsername, rootId: next.rootId, dailyCap: s["threadsObs.dailyCap"], nextAllowedAt: nextAt ? new Date(Number(nextAt)) : null },
      published,
    );
    if (!gate.ok) {
      if (!gate.retry) await this.d.prisma.threadsComment.update({ where: { id: next.id }, data: { status: "REJECTED", error: gate.reason } });
      return null;
    }
    const claimed = await this.d.prisma.threadsComment.updateMany({ where: { id: next.id, status: "APPROVED" }, data: { status: "PUBLISHING" } });
    if (!claimed.count) return null;
    try {
      const r = await this.d.threads.publish({ text: next.text, replyToId: next.targetId });
      const out = await this.d.prisma.threadsComment.update({
        where: { id: next.id },
        data: { status: "PUBLISHED", mediaId: r.id, permalink: r.permalink, publishedAt: now, error: null },
      });
      await this.d.redis.set("thobs:nextAt", String(nextSlot(now, this.d.random).getTime()), "EX", 3600);
      if (next.insightIds.length) {
        await this.d.prisma.threadsInsight.updateMany({ where: { id: { in: next.insightIds.filter((x) => /^\d+$/.test(x)).map(BigInt) } }, data: { uses: { increment: 1 } } });
      }
      if (next.observedId) await this.d.prisma.threadsObserved.update({ where: { id: next.observedId }, data: { status: "COMMENTED" } }).catch(() => undefined);
      this.emit("comment", `Коментар у Threads під постом @${next.targetUsername}`);
      return out;
    } catch (e) {
      const msg = explainThreadsError(e);
      await this.d.prisma.threadsComment.update({ where: { id: next.id }, data: { status: "FAILED", error: msg } });
      this.emit("comment", `Не вдалося опублікувати коментар: ${msg}`, false);
      return null;
    }
  }

  /** Лайки й відповіді наших коментарів (за 7 днів) → оцінки використаних прийомів. */
  async refreshMetrics(): Promise<number> {
    const token = this.d.threads.token();
    if (!token) return 0;
    const rows = await this.d.prisma.threadsComment.findMany({
      where: { status: "PUBLISHED", mediaId: { not: null }, publishedAt: { gte: new Date(this.now().getTime() - 7 * 86_400_000) } },
      take: 50,
    });
    let n = 0;
    for (const c of rows) {
      const m = await this.d.client.insights(c.mediaId!, token).catch(() => null);
      if (!m) continue;
      const likes = m.likes ?? 0;
      const replies = m.replies ?? 0;
      await this.d.prisma.threadsComment.update({ where: { id: c.id }, data: { likes, replies, metricsAt: this.now() } });
      if ((likes !== c.likes || replies !== c.replies) && c.insightIds.length) {
        const ins = await this.d.prisma.threadsInsight.findMany({ where: { id: { in: c.insightIds.filter((x) => /^\d+$/.test(x)).map(BigInt) } } });
        for (const i of ins) await this.d.prisma.threadsInsight.update({ where: { id: i.id }, data: { score: updatedScore(i.score, likes, replies) } });
      }
      n++;
    }
    return n;
  }

  async tick(): Promise<void> {
    const s = await this.settings();
    if (!s["threadsObs.enabled"] || !this.d.threads.connected) return;
    const last = Number((await this.d.redis.get("thobs:lastDiscover")) ?? 0);
    if (Date.now() - last >= s["threadsObs.everyMin"] * 60_000) {
      await this.d.redis.set("thobs:lastDiscover", String(Date.now()), "EX", 86_400);
      await this.discover().catch((e) => log.warn({ err: String(e) }, "threads.discover_failed"));
      await this.draftNew().catch((e) => log.warn({ err: String(e) }, "threads.draft_tick_failed"));
    }
    await this.publishDue().catch((e) => log.warn({ err: String(e) }, "threads.publish_tick_failed"));
  }

  async hourly(): Promise<void> {
    const s = await this.settings();
    if (!s["threadsObs.enabled"]) return;
    await this.learn().catch((e) => log.warn({ err: String(e) }, "threads.learn_tick_failed"));
    await this.refreshMetrics().catch((e) => log.warn({ err: String(e) }, "threads.metrics_tick_failed"));
  }

  // ── Для CRM ───────────────────────────────────────────────

  async overview() {
    const s = await this.settings();
    const now = this.now();
    const [drafts, approved, published, today, insights, observedToday, limits, skipped] = await Promise.all([
      this.d.prisma.threadsComment.findMany({ where: { status: { in: ["DRAFT", "FAILED"] } }, orderBy: { createdAt: "desc" }, take: 50 }),
      this.d.prisma.threadsComment.findMany({ where: { status: { in: ["APPROVED", "PUBLISHING"] } }, orderBy: { updatedAt: "asc" }, take: 50 }),
      this.d.prisma.threadsComment.findMany({ where: { status: "PUBLISHED" }, orderBy: { publishedAt: "desc" }, take: 50 }),
      this.publishedSince(86_400_000).then((r) => r.filter((x) => kyivDay(x.publishedAt!) === kyivDay(now)).length),
      this.d.prisma.threadsInsight.count({ where: { enabled: true } }),
      this.d.prisma.threadsObserved.count({ where: { createdAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
      this.limits(),
      this.d.prisma.threadsObserved.groupBy({ by: ["skipReason"], where: { status: "SKIPPED", createdAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } }, _count: { _all: true } }),
    ]);
    return {
      settings: {
        enabled: s["threadsObs.enabled"],
        mode: s["threadsObs.mode"],
        topics: s["threadsObs.topics"],
        dailyCap: s["threadsObs.dailyCap"],
        everyMin: s["threadsObs.everyMin"],
        competitors: s["threadsObs.competitors"],
      },
      connected: this.d.threads.connected,
      ai: !!this.d.llm(),
      today: { published: today, cap: Math.min(50, s["threadsObs.dailyCap"]), observed: observedToday },
      insightsEnabled: insights,
      limits,
      skipped: skipped.map((r) => ({ reason: r.skipReason ?? "—", count: r._count._all })).sort((a, b) => b.count - a.count).slice(0, 10),
      drafts,
      approved,
      published,
    };
  }

  insights() {
    return this.d.prisma.threadsInsight.findMany({ orderBy: [{ enabled: "desc" }, { score: "desc" }], take: 300 });
  }

  async updateInsight(id: bigint, patch: { enabled?: boolean; pattern?: string; why?: string; example?: string; tags?: string[] }): Promise<ThreadsInsight> {
    const x = await this.d.prisma.threadsInsight.findUnique({ where: { id } });
    if (!x) throw new ObserverError("Запис пам'яті не знайдено", 404);
    return this.d.prisma.threadsInsight.update({ where: { id }, data: patch });
  }

  async deleteInsight(id: bigint): Promise<void> {
    await this.d.prisma.threadsInsight.delete({ where: { id } }).catch(() => {
      throw new ObserverError("Запис пам'яті не знайдено", 404);
    });
  }

  observed(limit = 50) {
    return this.d.prisma.threadsObserved.findMany({ where: { kind: "POST" }, orderBy: { createdAt: "desc" }, take: Math.min(limit, 200) });
  }
}

function who(actor: string): string {
  if (actor.startsWith("telegram:")) return actor.split(":").slice(2).join(":") || "Telegram";
  return actor.replace(/^crm:/, "").replace(/^manager:/, "");
}
