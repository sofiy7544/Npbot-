/**
 * Автопілот контенту: сам планує сторіс і пости на 2 дні вперед, готує текст (Claude) і картинку,
 * у режимі «з підтвердженням» надсилає в Telegram з кнопками ✅ / 🔄 / ❌, у режимі «повністю сам»
 * одразу ставить у чергу. Публікує в Instagram і Facebook у свій час, з повторами при помилках.
 *
 * Стан — у таблиці ContentPost (переживає перезапуски). tick() викликає планувальник у main.ts.
 */
import { isSellable } from "../../../domain/stock.js";
import type { ContentKind, ContentPost, ContentStatus, Prisma, PrismaClient, Product } from "@prisma/client";
import type { SettingsService, Settings } from "../admin/SettingsService.js";
import type { ContentGenerator, ProductLite } from "./ContentGenerator.js";
import type { ContentPublisher, PublishChannel, PublishedRef } from "../../../infrastructure/meta/ContentPublisher.js";
import type { MediaStore } from "../../../infrastructure/media/ContentRenderer.js";
import { photoCard, renderCard } from "../../../infrastructure/media/ContentRenderer.js";
import { cardFooter, safeDesc, shownOldPrice } from "../../../domain/product-specs.js";
import { templateText } from "./ContentGenerator.js";
import { clipThreads } from "../threads/ThreadsService.js";
import { addDays, dayNumber, kyivDate, kyivMidnight, kyivTime } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("content");

const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 5 * 60_000;
const HORIZON_H = 48;
const MAX_NEW_PER_TICK = 3;
/** Чернетка автопілота, яку не підтвердили через стільки після її часу, — пропускається. */
const DRAFT_EXPIRE_MS = 12 * 3_600_000;

export type ApprovalRef = { chatId: number; messageId: number };

export interface ContentApprovalNotifier {
  /** Надіслати картинку (або лише текст — пост Threads без фото) з підписом і кнопками в Telegram-групи. */
  requestApproval(post: ContentPost, imagePath: string | null): Promise<ApprovalRef[]>;
  /** Прибрати кнопки й дописати результат («✅ Підтвердила Олена»). */
  resolve(post: ContentPost, refs: ApprovalRef[], note: string): Promise<void>;
}

export type Slot = { kind: ContentKind; at: Date; key: string };

/** Етап 7: канали публікації — Meta (Instagram, Facebook) + Threads (лише пости). */
export type ContentChannel = PublishChannel | "THREADS";

/** Публікація в Threads (ThreadsService). connected=false — mock, як і Meta без токена. */
export type ThreadsPublisherPort = {
  readonly connected: boolean;
  publish(v: { text: string; imageUrl?: string | null }): Promise<{ id: string; permalink: string | null }>;
};

type AutopilotSettings = Pick<
  Settings,
  "autopilot.storiesPerDay" | "autopilot.postsPerWeek" | "autopilot.hourFrom" | "autopilot.hourTo"
>;

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Слоти на найближчі `horizonH` годин. Сторіс — рівномірно у вікні публікацій кожного дня;
 * пости — рівномірно по тижню (напр. 3 на тиждень → приблизно через день), зі зсувом від сторіс.
 */
export function planSlots(s: AutopilotSettings, now: Date, horizonH = HORIZON_H): Slot[] {
  const from = s["autopilot.hourFrom"];
  const to = Math.max(from + 1, s["autopilot.hourTo"]);
  const windowMin = (to - from) * 60;
  const end = now.getTime() + horizonH * 3_600_000;
  const slots: Slot[] = [];
  const today = kyivDate(now);
  const add = (kind: ContentKind, day: string, minuteOfDay: number) => {
    const m = Math.min(Math.round(minuteOfDay / 5) * 5, to * 60 - 5);
    const at = kyivTime(day, Math.floor(m / 60), m % 60);
    if (at.getTime() > now.getTime() && at.getTime() <= end) {
      slots.push({ kind, at, key: `${kind}:${day}T${pad2(Math.floor(m / 60))}:${pad2(m % 60)}` });
    }
  };
  for (let i = 0; i <= Math.ceil(horizonH / 24); i++) {
    const day = addDays(today, i);
    const n = s["autopilot.storiesPerDay"];
    for (let k = 0; k < n; k++) add("STORY", day, from * 60 + ((k + 0.5) * windowMin) / n);
    const ppw = s["autopilot.postsPerWeek"];
    const dn = dayNumber(day);
    const posts = Math.floor(((dn + 1) * ppw) / 7) - Math.floor((dn * ppw) / 7);
    for (let k = 0; k < posts; k++) add("POST", day, from * 60 + ((k + 0.5) * windowMin) / posts + 25);
  }
  return slots.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export type ContentDeps = {
  prisma: PrismaClient;
  settings: SettingsService;
  generator: ContentGenerator;
  publisher: ContentPublisher;
  media: MediaStore;
  loadPhoto: (imageUrl: string | null) => Promise<Buffer | null>;
  /** Публічна адреса сервера (Meta забирає картинку за посиланням). */
  publicUrl: () => string;
  notifier: ContentApprovalNotifier | null;
  now?: () => Date;
  /** Етап 7: Threads (null — не налаштовано). */
  threads?: ThreadsPublisherPort | null;
  /** Подія для живої схеми CRM (етап 5). */
  onEvent?: (type: string, data: Record<string, unknown>) => void;
  /** Етап 10: медіатека справжніх фото (фото «для автопілота» замість намальованої картки). */
  library?: ContentLibraryPort | null;
};

/** Етап 10: що ContentService бере з медіатеки. */
export type ContentLibraryPort = {
  pickForAutopilot(p: { sku?: string | null; model?: string | null; volume?: string | null; color?: string | null; name?: string | null } | null): Promise<{ id: bigint; data: Buffer } | null>;
  bytes(id: bigint): Promise<Buffer | null>;
  markUsed(id: bigint): Promise<void>;
};

export class ContentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const ACTIVE: ContentStatus[] = ["DRAFT", "SCHEDULED", "PUBLISHING", "FAILED"];

export class ContentService {
  constructor(private readonly d: ContentDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  // ── Вибір товару ──────────────────────────────────────────

  /** Акції й хіти продажів з наявних; нещодавно показані — нижче в черзі. */
  async pickProduct(opts: { sku?: string | null; avoid?: string[] } = {}): Promise<Product> {
    if (opts.sku) {
      const p = await this.d.prisma.product.findUnique({ where: { sku: opts.sku } });
      if (!p) throw new ContentError(`Товар ${opts.sku} не знайдено`, 404);
      return p;
    }
    const chosen = await this.d.settings.get("autopilot.skus");
    const candidates = (
      await this.d.prisma.product.findMany({
        where: { isActive: true, inStock: true, ...(chosen.length ? { sku: { in: chosen } } : {}) },
      })
    ).filter((p) => isSellable(p));
    if (!candidates.length) throw new ContentError("Немає товарів у наявності для публікації — перевірте «Товари»", 422);
    const since = new Date(this.now().getTime() - 30 * 86_400_000);
    const [sold, recent] = await Promise.all([
      this.d.prisma.orderItem.groupBy({ by: ["sku"], where: { order: { createdAt: { gte: since } } }, _sum: { qty: true } }),
      this.d.prisma.contentPost.findMany({
        where: { createdAt: { gte: new Date(this.now().getTime() - 7 * 86_400_000) }, productSku: { not: null } },
        select: { productSku: true },
      }),
    ]);
    const soldBy = new Map(sold.map((r) => [r.sku, r._sum.qty ?? 0]));
    const recentCount = new Map<string, number>();
    for (const r of recent) recentCount.set(r.productSku!, (recentCount.get(r.productSku!) ?? 0) + 1);
    const avoid = new Set(opts.avoid ?? []);
    const scored = candidates
      .map((p) => ({
        p,
        score:
          (shownOldPrice(p) ? 3 : 0) +
          Math.min(5, soldBy.get(p.sku) ?? 0) -
          4 * (recentCount.get(p.sku) ?? 0) -
          (avoid.has(p.sku) ? 10 : 0) +
          Math.random() * 2,
      }))
      .sort((a, b) => b.score - a.score);
    return scored[0]!.p;
  }

  // ── Створення ─────────────────────────────────────────────

  async create(input: {
    kind: ContentKind;
    sku?: string | null;
    by: string;
    status?: "DRAFT" | "SCHEDULED";
    scheduledAt?: Date | null;
    slotKey?: string | null;
    channels?: ContentChannel[];
    /** Етап 10: власний підпис власниці — ІІ не викликається. */
    text?: string | null;
    /** Етап 10: фото з медіатеки (id MediaItem) замість намальованої картки. */
    mediaId?: bigint | null;
  }): Promise<ContentPost> {
    const s = await this.d.settings.all();
    const ownText = input.text?.replace(/\r\n/g, "\n").trim() || null;
    const channels = contentChannels(input.kind, input.channels ?? [...s["autopilot.channels"], ...(s["autopilot.threads"] ? (["THREADS"] as const) : [])]);
    if (!channels.length) throw new ContentError("Оберіть хоча б один канал (Threads — лише для постів)");
    // Товар: обраний, або (без власного тексту) — автоматично. Власний текст без товару — пост без товару.
    const product = input.sku || !ownText ? await this.pickProduct({ sku: input.sku }) : null;
    // Фото: обране з медіатеки → інакше «для автопілота» з медіатеки (лише коли текст пише ІІ) → картка товару.
    let photo: { id: bigint; data: Buffer } | null = null;
    if (input.mediaId) {
      const data = this.d.library ? await this.d.library.bytes(input.mediaId) : null;
      if (!data) throw new ContentError("Фото з медіатеки не знайдено", 404);
      photo = { id: input.mediaId, data };
    } else if (!ownText && this.d.library) {
      photo = await this.d.library.pickForAutopilot(product).catch((e) => (log.warn({ err: String(e) }, "content.library_pick_failed"), null));
    }
    const meta = channels.filter((c) => c !== "THREADS");
    if (!photo && !product && meta.length) throw new ContentError("Для Instagram і Facebook потрібне фото — оберіть фото з медіатеки або товар", 422);

    let text: { headline: string; subline: string; caption: string };
    let by: string = input.by;
    let threadsCaption: string | null = null;
    if (ownText) {
      const t = product ? templateText(input.kind, lite(product)) : null;
      text = { headline: clipLine(ownText.split("\n")[0] ?? "", 40) || t?.headline || "", subline: t?.subline ?? "", caption: ownText };
      if (product && !photo) text = { ...text, headline: t!.headline };
      if (channels.includes("THREADS")) threadsCaption = clipThreads(ownText);
    } else {
      const avoid = await this.recentHeadlines();
      const g = await this.d.generator.generate({ kind: input.kind, product: lite(product!), notes: s["autopilot.notes"], avoid });
      text = g.text;
      by = input.by.startsWith("manager:") ? input.by : g.by;
      if (channels.includes("THREADS")) threadsCaption = (await this.d.generator.threadsCaption({ product: lite(product!), notes: s["autopilot.notes"] })).text;
    }
    const imageFile = photo
      ? await this.d.media.save(`c-${input.kind.toLowerCase()}`, await photoCard(input.kind, photo.data))
      : product
        ? await this.renderImage(input.kind, product, text.headline, text.subline, `c-${input.kind.toLowerCase()}`, channels)
        : null; // Threads без фото — лише текст
    const post = await this.d.prisma.contentPost.create({
      data: {
        kind: input.kind,
        channels,
        threadsCaption,
        productSku: product?.sku ?? null,
        mediaId: photo?.id ?? null,
        headline: text.headline,
        subline: text.subline,
        caption: text.caption,
        imageFile,
        status: input.status ?? "DRAFT",
        scheduledAt: input.scheduledAt ?? null,
        slotKey: input.slotKey ?? null,
        createdBy: ownText ? input.by : by,
      },
    });
    if (photo) await this.d.library?.markUsed(photo.id);
    this.d.onEvent?.("content.created", { id: String(post.id), kind: post.kind, status: post.status, mediaId: photo ? String(photo.id) : null });
    return post;
  }

  private async recentHeadlines(): Promise<string[]> {
    const rows = await this.d.prisma.contentPost.findMany({ orderBy: { createdAt: "desc" }, take: 10, select: { headline: true } });
    return rows.map((r) => r.headline).filter(Boolean);
  }

  private async renderImage(kind: ContentKind, product: Product, headline: string, subline: string, prefix: string, channels: readonly string[]): Promise<string> {
    const photo = await this.d.loadPhoto(product.imageUrl);
    const jpg = await renderCard({ kind, headline, subline, price: product.price, oldPrice: shownOldPrice(product), photo, footer: cardFooter(channels) });
    return this.d.media.save(prefix, jpg);
  }

  /** Картинка є на диску? Якщо ні (Railway перезапустився) — малюємо знову з тих самих даних. */
  private async ensureImage(post: ContentPost): Promise<ContentPost> {
    if (!post.imageFile && !post.mediaId) return post; // Threads-пост лише з текстом
    if (await this.d.media.exists(post.imageFile)) return post;
    if (post.mediaId) {
      const data = this.d.library ? await this.d.library.bytes(post.mediaId) : null;
      if (!data) throw new ContentError("Фото цієї публікації видалено з медіатеки — оберіть інше", 422);
      const imageFile = await this.d.media.save(`c-${post.kind.toLowerCase()}`, await photoCard(post.kind, data));
      return this.d.prisma.contentPost.update({ where: { id: post.id }, data: { imageFile } });
    }
    const product = post.productSku ? await this.d.prisma.product.findUnique({ where: { sku: post.productSku } }) : null;
    if (!product) throw new ContentError("Товар цієї публікації видалено — створіть нову", 422);
    const imageFile = await this.renderImage(post.kind, product, post.headline, post.subline, `c-${post.kind.toLowerCase()}`, post.channels);
    return this.d.prisma.contentPost.update({ where: { id: post.id }, data: { imageFile } });
  }

  // ── Дії з CRM / Telegram ──────────────────────────────────

  private async get(id: bigint): Promise<ContentPost> {
    const p = await this.d.prisma.contentPost.findUnique({ where: { id } });
    if (!p) throw new ContentError("Публікацію не знайдено", 404);
    return p;
  }

  async approve(id: bigint, actor: string): Promise<ContentPost> {
    const p = await this.get(id);
    if (!["DRAFT", "FAILED", "REJECTED"].includes(p.status)) throw new ContentError("Цю публікацію вже підтверджено або опубліковано", 409);
    const now = this.now();
    const at = p.scheduledAt && p.scheduledAt > now ? p.scheduledAt : now;
    const post = await this.d.prisma.contentPost.update({
      where: { id },
      data: { status: "SCHEDULED", scheduledAt: at, attempts: 0, nextAttemptAt: null, error: null },
    });
    await this.resolveApproval(post, `✅ Підтверджено (${who(actor)}) — вийде ${fmtWhen(at, now)}`);
    return post;
  }

  async reject(id: bigint, actor: string): Promise<ContentPost> {
    const p = await this.get(id);
    if (p.status === "PUBLISHED" || p.status === "PUBLISHING") throw new ContentError("Публікація вже вийшла", 409);
    const post = await this.d.prisma.contentPost.update({ where: { id }, data: { status: "REJECTED" } });
    await this.resolveApproval(post, `❌ Пропущено (${who(actor)})`);
    return post;
  }

  /** «Інший варіант»: новий текст і (можливо) інший товар; знову на підтвердження. */
  async regenerate(id: bigint, actor: string): Promise<ContentPost> {
    const p = await this.get(id);
    if (p.status === "PUBLISHED" || p.status === "PUBLISHING") throw new ContentError("Публікація вже вийшла", 409);
    if (!p.productSku) throw new ContentError("Це пост з вашим текстом — змініть текст вручну", 409);
    await this.resolveApproval(p, `🔄 Замінено іншим варіантом (${who(actor)})`);
    const s = await this.d.settings.all();
    const product = await this.pickProduct({ avoid: p.productSku ? [p.productSku] : [] });
    const avoid = [p.headline, ...(await this.recentHeadlines())];
    const { text, by } = await this.d.generator.generate({ kind: p.kind, product: lite(product), notes: s["autopilot.notes"], avoid });
    const threadsCaption = p.channels.includes("THREADS") ? (await this.d.generator.threadsCaption({ product: lite(product), notes: s["autopilot.notes"] })).text : null;
    const photo = this.d.library ? await this.d.library.pickForAutopilot(product).catch(() => null) : null;
    const imageFile = photo
      ? await this.d.media.save(`c-${p.kind.toLowerCase()}`, await photoCard(p.kind, photo.data))
      : await this.renderImage(p.kind, product, text.headline, text.subline, `c-${p.kind.toLowerCase()}`, p.channels);
    if (photo) await this.d.library?.markUsed(photo.id);
    await this.d.media.remove(p.imageFile);
    let post = await this.d.prisma.contentPost.update({
      where: { id },
      data: {
        productSku: product.sku,
        mediaId: photo?.id ?? null,
        headline: text.headline,
        subline: text.subline,
        caption: text.caption,
        threadsCaption,
        imageFile,
        status: "DRAFT",
        error: null,
        attempts: 0,
        nextAttemptAt: null,
        createdBy: by,
        tgMessages: [],
      },
    });
    if (actor.startsWith("telegram:")) post = await this.askApproval(post);
    return post;
  }

  async update(id: bigint, patch: { caption?: string; threadsCaption?: string | null; scheduledAt?: Date | null; channels?: ContentChannel[] }): Promise<ContentPost> {
    const p = await this.get(id);
    if (p.status === "PUBLISHED" || p.status === "PUBLISHING") throw new ContentError("Публікація вже вийшла — змінити не можна", 409);
    const data: Prisma.ContentPostUpdateInput = { ...patch };
    if (patch.channels) {
      data.channels = contentChannels(p.kind, patch.channels);
      if (!data.channels.length) throw new ContentError("Оберіть хоча б один канал (Threads — лише для постів)");
      // Додали Threads — підпис для нього з основного, якщо ще немає.
      if (data.channels.includes("THREADS") && !p.threadsCaption && patch.threadsCaption === undefined) data.threadsCaption = clipThreads(p.caption);
    }
    if (typeof patch.threadsCaption === "string") data.threadsCaption = clipThreads(patch.threadsCaption);
    // Пост лише для Threads: змінили основний текст — у Threads піде він же.
    else if (typeof patch.caption === "string" && patch.threadsCaption === undefined && (patch.channels ?? p.channels).every((c) => c === "THREADS")) data.threadsCaption = clipThreads(patch.caption);
    const ch = (data.channels as ContentChannel[] | undefined) ?? (p.channels as ContentChannel[]);
    if (!p.imageFile && !p.mediaId && ch.some((c) => c !== "THREADS")) throw new ContentError("Пост без фото — лише для Threads", 422);
    return this.d.prisma.contentPost.update({ where: { id }, data });
  }

  async remove(id: bigint): Promise<void> {
    const p = await this.get(id);
    if (p.status === "PUBLISHING") throw new ContentError("Зараз публікується — зачекайте хвилину", 409);
    await this.resolveApproval(p, "🗑 Видалено в CRM");
    await this.d.prisma.contentPost.delete({ where: { id } });
    await this.d.media.remove(p.imageFile);
  }

  async publishNow(id: bigint, actor: string): Promise<ContentPost> {
    const p = await this.get(id);
    if (p.status === "PUBLISHED") throw new ContentError("Вже опубліковано", 409);
    if (p.status === "PUBLISHING") throw new ContentError("Вже публікується", 409);
    await this.d.prisma.contentPost.update({
      where: { id },
      data: { status: "SCHEDULED", scheduledAt: this.now(), attempts: 0, nextAttemptAt: null, error: null },
    });
    await this.resolveApproval(p, `🚀 Опубліковано вручну (${who(actor)})`);
    return this.publishOne(id);
  }

  /** Кнопки в Telegram: ✅ / 🔄 / ❌. */
  async handleTelegramAction(action: "ok" | "again" | "skip", id: bigint, actor: string): Promise<{ text: string }> {
    try {
      if (action === "ok") {
        const p = await this.approve(id, actor);
        return { text: `Підтверджено — вийде ${fmtWhen(p.scheduledAt!, this.now())}` };
      }
      if (action === "skip") {
        await this.reject(id, actor);
        return { text: "Пропущено" };
      }
      await this.regenerate(id, actor);
      return { text: "Готую інший варіант…" };
    } catch (e) {
      return { text: e instanceof Error ? e.message : String(e) };
    }
  }

  private async askApproval(post: ContentPost): Promise<ContentPost> {
    if (!this.d.notifier) return post;
    try {
      const refs = await this.d.notifier.requestApproval(post, post.imageFile ? this.d.media.path(post.imageFile) : null);
      if (!refs.length) return post;
      return await this.d.prisma.contentPost.update({ where: { id: post.id }, data: { tgMessages: refs as unknown as Prisma.InputJsonValue } });
    } catch (e) {
      log.warn({ id: String(post.id), err: String(e) }, "content.approval_send_failed");
      return post;
    }
  }

  private async resolveApproval(post: ContentPost, note: string): Promise<void> {
    const refs = (Array.isArray(post.tgMessages) ? post.tgMessages : []) as unknown as ApprovalRef[];
    if (!this.d.notifier || !refs.length) return;
    await this.d.notifier.resolve(post, refs, note).catch((e) => log.warn({ err: String(e) }, "content.approval_resolve_failed"));
    await this.d.prisma.contentPost.update({ where: { id: post.id }, data: { tgMessages: [] } }).catch(() => undefined);
  }

  // ── Планувальник ──────────────────────────────────────────

  /** Заповнити чергу на 2 дні вперед. Повертає кількість нових публікацій. */
  async plan(): Promise<number> {
    const s = await this.d.settings.all();
    if (!s["autopilot.enabled"]) return 0;
    const slots = planSlots(s, this.now());
    if (!slots.length) return 0;
    const taken = new Set(
      (await this.d.prisma.contentPost.findMany({ where: { slotKey: { in: slots.map((x) => x.key) } }, select: { slotKey: true } })).map((r) => r.slotKey),
    );
    let created = 0;
    for (const slot of slots) {
      if (taken.has(slot.key) || created >= MAX_NEW_PER_TICK) continue;
      try {
        const auto = s["autopilot.mode"] === "auto";
        let post = await this.create({
          kind: slot.kind,
          by: "autopilot",
          status: auto ? "SCHEDULED" : "DRAFT",
          scheduledAt: slot.at,
          slotKey: slot.key,
        });
        if (!auto) post = await this.askApproval(post);
        created++;
      } catch (e) {
        // P2002 — слот уже зайняв паралельний процес; інше — логуємо й пробуємо наступного разу.
        if ((e as { code?: string }).code !== "P2002") log.warn({ slot: slot.key, err: String(e) }, "content.plan_failed");
        if (e instanceof ContentError) break;
      }
    }
    if (created) log.info({ created }, "content.planned");
    return created;
  }

  /** Опублікувати все, чому настав час. */
  async publishDue(): Promise<number> {
    const now = this.now();
    const due = await this.d.prisma.contentPost.findMany({
      where: { status: "SCHEDULED", scheduledAt: { lte: now }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      orderBy: { scheduledAt: "asc" },
      take: 5,
    });
    for (const p of due) await this.publishOne(p.id).catch((e) => log.error({ id: String(p.id), err: String(e) }, "content.publish_crash"));
    return due.length;
  }

  /** Непідтверджені вчасно чернетки автопілота — пропускаємо, щоб не висіли вічно. */
  async expireDrafts(): Promise<number> {
    const cutoff = new Date(this.now().getTime() - DRAFT_EXPIRE_MS);
    const stale = await this.d.prisma.contentPost.findMany({ where: { status: "DRAFT", slotKey: { not: null }, scheduledAt: { lt: cutoff } } });
    for (const p of stale) {
      await this.d.prisma.contentPost.update({ where: { id: p.id }, data: { status: "REJECTED", error: "Не підтверджено вчасно — пропущено" } });
      await this.resolveApproval(p, "⌛ Не підтверджено вчасно — пропущено");
    }
    return stale.length;
  }

  async tick(): Promise<void> {
    await this.expireDrafts().catch((e) => log.warn({ err: String(e) }, "content.expire_failed"));
    await this.plan().catch((e) => log.warn({ err: String(e) }, "content.plan_tick_failed"));
    await this.publishDue().catch((e) => log.warn({ err: String(e) }, "content.publish_tick_failed"));
  }

  async publishOne(id: bigint): Promise<ContentPost> {
    const claimed = await this.d.prisma.contentPost.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "PUBLISHING" } });
    if (claimed.count === 0) return this.get(id); // уже публікує інший процес
    let post = await this.get(id);
    const done = (post.externalIds ?? {}) as Partial<Record<PublishChannel, PublishedRef>>;
    let errors: string[] = [];
    let results: Partial<Record<PublishChannel, PublishedRef>> = {};
    try {
      post = await this.ensureImage(post);
      const base = this.d.publicUrl().replace(/\/$/, "");
      const meta = post.channels.filter((c): c is PublishChannel => c === "INSTAGRAM" || c === "FACEBOOK");
      if (meta.length && !this.d.publisher.isMock && !/^https:\/\//.test(base)) {
        throw new ContentError("Задайте PUBLIC_URL (https-адреса сервера) — Meta забирає картинку за посиланням");
      }
      const imageUrl = post.imageFile ? `${base}/media/${post.imageFile}` : null;
      if (meta.length && !imageUrl) throw new ContentError("Для Instagram і Facebook потрібне фото");
      if (meta.length && imageUrl) {
        const r = await this.d.publisher.publish({ kind: post.kind, caption: post.caption, imageUrl, channels: meta, done });
        results = r.results;
        errors = Object.entries(r.errors).map(([ch, m]) => `${ch === "INSTAGRAM" ? "Instagram" : "Facebook"}: ${m}`);
      }
      // Етап 7: Threads — лише пости; картинка за тим самим публічним посиланням.
      if (post.kind === "POST" && post.channels.includes("THREADS") && !(done as Record<string, unknown>).THREADS) {
        const th = this.d.threads;
        try {
          if (!th?.connected) {
            (results as Record<string, PublishedRef>).THREADS = { id: `mock-th-${Date.now().toString(36)}`, permalink: null, mock: true };
          } else {
            if (imageUrl && !/^https:\/\//.test(base)) throw new ContentError("Задайте PUBLIC_URL (https) — Threads забирає картинку за посиланням");
            const r = await th.publish({ text: post.threadsCaption || clipThreads(post.caption), imageUrl });
            (results as Record<string, PublishedRef>).THREADS = { id: r.id, permalink: r.permalink };
          }
        } catch (e) {
          errors.push(`Threads: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      errors = [e instanceof Error ? e.message : String(e)];
    }
    const externalIds = { ...done, ...results };
    const now = this.now();
    if (!errors.length) {
      post = await this.d.prisma.contentPost.update({
        where: { id },
        data: { status: "PUBLISHED", publishedAt: now, externalIds: externalIds as Prisma.InputJsonValue, error: null, nextAttemptAt: null },
      });
      this.d.onEvent?.("content.published", { id: String(id), kind: post.kind, channels: Object.keys(externalIds) });
      return post;
    }
    const attempts = post.attempts + 1;
    const final = attempts >= MAX_ATTEMPTS;
    post = await this.d.prisma.contentPost.update({
      where: { id },
      data: {
        status: final ? "FAILED" : "SCHEDULED",
        attempts,
        nextAttemptAt: final ? null : new Date(now.getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)),
        externalIds: externalIds as Prisma.InputJsonValue,
        error: errors.join("\n"),
      },
    });
    this.d.onEvent?.("content.failed", { id: String(id), kind: post.kind, final, error: errors[0] });
    return post;
  }

  // ── Для CRM ───────────────────────────────────────────────

  async list() {
    const [queue, history] = await Promise.all([
      this.d.prisma.contentPost.findMany({ where: { status: { in: ACTIVE } }, orderBy: [{ scheduledAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 100 }),
      this.d.prisma.contentPost.findMany({
        where: { status: { in: ["PUBLISHED", "REJECTED"] } },
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
        take: 30,
      }),
    ]);
    return { queue, history };
  }

  async overview() {
    const start = kyivMidnight(kyivDate(this.now()));
    const [scheduled, awaiting, failed, publishedToday] = await Promise.all([
      this.d.prisma.contentPost.count({ where: { status: "SCHEDULED" } }),
      this.d.prisma.contentPost.count({ where: { status: "DRAFT" } }),
      this.d.prisma.contentPost.count({ where: { status: "FAILED" } }),
      this.d.prisma.contentPost.count({ where: { status: "PUBLISHED", publishedAt: { gte: start } } }),
    ]);
    return { scheduled, awaiting, failed, publishedToday };
  }
}

/** Threads — лише для постів (сторіс у Threads немає). Без дублів. */
export function contentChannels(kind: ContentKind, channels: readonly string[]): ContentChannel[] {
  const ok: ContentChannel[] = [];
  for (const c of channels) {
    if (c !== "INSTAGRAM" && c !== "FACEBOOK" && c !== "THREADS") continue;
    if (c === "THREADS" && kind !== "POST") continue;
    if (!ok.includes(c)) ok.push(c);
  }
  return ok;
}

export function lite(p: Product): ProductLite {
  // Етап 10: закреслена ціна — лише підтверджена; опис — без чужих «тримає холод до 30 год».
  return { sku: p.sku, name: p.name, model: p.model, volume: p.volume, color: p.color, category: p.category, price: p.price, oldPrice: shownOldPrice(p), imageUrl: p.imageUrl, desc: safeDesc(p) };
}

function clipLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function who(actor: string): string {
  if (actor.startsWith("telegram:")) return actor.split(":").slice(2).join(":") || "Telegram";
  return actor.replace(/^crm:/, "").replace(/^manager:/, "");
}

export function fmtWhen(at: Date, now: Date): string {
  if (at.getTime() - now.getTime() < 60_000) return "зараз";
  const day = kyivDate(at) === kyivDate(now) ? "сьогодні" : kyivDate(at) === addDays(kyivDate(now), 1) ? "завтра" : kyivDate(at).slice(8, 10) + "." + kyivDate(at).slice(5, 7);
  return `${day} о ${at.toLocaleTimeString("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" })}`;
}
