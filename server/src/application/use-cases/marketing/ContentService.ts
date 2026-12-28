/**
 * Автопілот контенту: сам планує сторіс і пости на 2 дні вперед, готує текст (Claude) і картинку,
 * у режимі «з підтвердженням» надсилає в Telegram з кнопками ✅ / 🔄 / ❌, у режимі «повністю сам»
 * одразу ставить у чергу. Публікує в Instagram і Facebook у свій час, з повторами при помилках.
 *
 * Стан — у таблиці ContentPost (переживає перезапуски). tick() викликає планувальник у main.ts.
 */
import { isSellable } from "../../../domain/stock.js";
import { threadsTopic } from "../../../domain/threads-topic.js";
import type { ContentKind, ContentPost, ContentStatus, Prisma, PrismaClient, Product } from "@prisma/client";
import type { SettingsService, Settings } from "../admin/SettingsService.js";
import type { ContentGenerator, ProductLite } from "./ContentGenerator.js";
import type { ContentPublisher, PublishChannel, PublishedRef } from "../../../infrastructure/meta/ContentPublisher.js";
import { MediaStore, photoCard, photoTextCard, renderCard } from "../../../infrastructure/media/ContentRenderer.js";
import { chooseLayoutPhoto, cropOf, sceneKey, sceneOf, type LayoutPost } from "../../../domain/feed-layout.js";
import { hasPhotoText, imagePrefix, photoTextLines, textPlaceOf, wantsText } from "../../../domain/photo-text.js";
import { cardFooter, safeDesc, shownOldPrice } from "../../../domain/product-specs.js";
import { nextThreadsFormat, templateText, type ThreadsFormat } from "./ContentGenerator.js";
import { contentProblems, threadsLength, THREADS_LIMIT } from "../../../domain/content-quality.js";
import { addDays, dayNumber, kyivDate, kyivMidnight, kyivTime } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";
import { esc } from "../../../shared/html.js";

const log = makeLogger("content");

const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 5 * 60_000;
const HORIZON_H = 48;
const MAX_NEW_PER_TICK = 3;
/** Чернетка автопілота, яку не підтвердили через стільки після її часу, — пропускається. */
const DRAFT_EXPIRE_MS = 12 * 3_600_000;
/** «Публікується» довше за це — процес упав посеред публікації: перевіряємо, чи вийшло, і повторюємо. */
const STUCK_MS = 15 * 60_000;
/** Проти повторів у Threads: порівнюємо з постами за стільки днів. */
const THREADS_REPEAT_DAYS = 30;
/** Товар, фото якого не завантажилось, автопілот обходить стільки часу; сповіщення — не частіше. */
const NO_PHOTO_MS = 24 * 3_600_000;
/** Як підписати фото, щоб автопілот його взяв (одне формулювання для всіх підказок). */
const PHOTO_TAG_HINT = "у тегах фото — артикул товару (напр. «q40-cream») або модель, об'єм і колір (напр. «quencher, 40oz, cream»)";
const NO_LIVE_PHOTO = `Немає свіжого живого фото товару для автопілота — додайте фото в медіатеку з позначкою «для автопілота»: ${PHOTO_TAG_HINT}`;
/**
 * 26.12.2026 (власниця): одне фото автопілот не повторює раніше ніж через стільки днів. Свіжих немає — сторіс / пост
 * пропускається, а адмінам іде повідомлення «закінчились фото» (раз на добу).
 */
const PHOTO_REST_DAYS = 14;
const PHOTO_REST_MS = PHOTO_REST_DAYS * 86_400_000;
/** «Повністю сам»: скільки разів автопілот пише текст, доки перевірка якості не знайде проблем. */
const AUTO_TEXT_TRIES = 3;
/** Слот посту Threads без фото (коли для Instagram / Facebook немає живого фото): окремий ключ, основний слот вільний. */
export const threadsSlotKey = (slotKey: string) => `${slotKey}#threads`;
const DRAWN_CARD_DROPPED = "Намальована картка товару — автопілот публікує лише живі фото; пропущено";

export type ApprovalRef = { chatId: number; messageId: number };

export interface ContentApprovalNotifier {
  /** Надіслати картинку (або лише текст — пост Threads без фото) з підписом і кнопками в Telegram-групи. */
  requestApproval(post: ContentPost, imagePath: string | null): Promise<ApprovalRef[]>;
  /** Прибрати кнопки й дописати результат («✅ Підтвердила Олена»). */
  resolve(post: ContentPost, refs: ApprovalRef[], note: string): Promise<void>;
  /** Видалити повідомлення з чату. Повертає ті, що не вдалося через збій зв'язку (спробуємо ще раз). */
  remove(refs: ApprovalRef[]): Promise<ApprovalRef[]>;
}

/** Повідомлення «на ✅», яке приберемо з Telegram, коли скінчиться день (Київ), коли його надіслали. */
type SentApproval = ApprovalRef & { at: number };
const TG_CLEANUP_KEY = "content.tg_cleanup";
/** Старші за 48 год Telegram видаляти боту не дає — далі не пробуємо. */
const TG_DELETE_MS = 48 * 3_600_000;

export type Slot = { kind: ContentKind; at: Date; key: string };

/** Етап 7: канали публікації — Meta (Instagram, Facebook) + Threads (лише пости). */
export type ContentChannel = PublishChannel | "THREADS";

/** Публікація в Threads (ThreadsService). connected=false — mock, як і Meta без токена. */
export type ThreadsPublisherPort = {
  readonly connected: boolean;
  publish(v: { text: string; imageUrl?: string | null; topic?: string | null }): Promise<{ id: string; permalink: string | null }>;
  /** Перед повтором: чи вже вийшов такий пост (таймаут — Threads міг опублікувати). */
  findRecent?(text: string, since: Date): Promise<{ id: string; permalink: string | null } | null>;
  /** Перевірка після публікації: null — гаразд, інакше — що не так. */
  verifyPost?(id: string, text: string): Promise<string | null>;
  /** Threads на паузі (токен відхилено) — не публікуємо. */
  isPaused?(): Promise<boolean>;
  /** Фатальна помилка (токен / блокування) → пауза всіх задач Threads + одне сповіщення. */
  pauseIfFatal?(e: unknown): Promise<boolean>;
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

/** Стан автопілота, від якого залежить черга. */
export type AutopilotState = { enabled: boolean; mode: "approve" | "auto" };

export const autopilotState = (s: Pick<Settings, "autopilot.enabled" | "autopilot.mode">): AutopilotState => ({ enabled: s["autopilot.enabled"], mode: s["autopilot.mode"] });

/**
 * Що зробити з уже запланованими публікаціями автопілота, коли змінились налаштування:
 * «off» — автопілот вимкнули: усе з черги назад у чернетки; «approve» — перейшли з «повністю сам» на
 * «з підтвердженням»: назад у чернетки й на ✅ у Telegram; null — нічого.
 */
export function autopilotHold(before: AutopilotState | null, after: AutopilotState): "off" | "approve" | null {
  if (!before?.enabled) return null;
  if (!after.enabled) return "off";
  return before.mode === "auto" && after.mode === "approve" ? "approve" : null;
}

/**
 * Які заплановані пости publishDue публікує сам: автопілот вимкнено — лише ручні (без slotKey) і ті, що вже
 * пробували публікувати (натиснули «Опублікувати» / ✅ і був тимчасовий збій — повтори мають іти далі).
 * Ручні («Згенерувати зараз», власний текст) виходять завжди.
 */
export function dueFilter(autopilotEnabled: boolean): Prisma.ContentPostWhereInput {
  return autopilotEnabled ? {} : { AND: [{ OR: [{ slotKey: null }, { attempts: { gt: 0 } }] }] };
}

/** Картка товару справді показується: Instagram / Facebook або Threads-пост «продаж» (корисні Threads-пости — лише текст). */
export function usesProductCard(post: Pick<ContentPost, "channels" | "threadsFormat" | "mediaId">): boolean {
  if (post.mediaId) return false;
  return post.channels.some((c) => c !== "THREADS") || !post.threadsFormat || post.threadsFormat === "sell";
}

/**
 * «Опублікувати» / ✅ ще раз (після помилки): якщо спроба вже була (attempts > 0), пост міг вийти, хоча відповідь
 * не дійшла. Тоді attempts = 1 — publishOne спершу шукає його в Instagram / Facebook / Threads і публікує лише
 * туди, де його ще немає, — і час слоту лишається (з нього шукаємо). Без спроб — як раніше (attempts = 0).
 * approve: майбутній слот зберігається; publishNow: публікуємо зараз.
 */
export function republishFields(p: { attempts: number; scheduledAt: Date | null }, now: Date, mode: "approve" | "now"): { attempts: number; scheduledAt: Date } {
  const attempted = p.attempts > 0;
  if (attempted && p.scheduledAt && p.scheduledAt <= now) return { attempts: 1, scheduledAt: p.scheduledAt };
  const keep = mode === "approve" && p.scheduledAt && p.scheduledAt > now;
  return { attempts: attempted ? 1 : 0, scheduledAt: keep ? p.scheduledAt! : now };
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
  /** Сповіщення власниці в Telegram (особисті адмінів): пост не вийшов, заблоковано перевіркою тощо. HTML. */
  alert?: (html: string) => Promise<unknown>;
  /** Фото товару не завантажилось — не малюємо картку з порожньою рамкою (у продакшені — true). */
  requireProductPhoto?: boolean;
  /**
   * 20.12.2026, власник: автопілот публікує в Instagram / Facebook лише ЖИВІ фото з медіатеки. Намальованих карток
   * товару (фото з сайту + ціна + адреса — «як скриншот сайту») автопілот не робить і не публікує.
   * Немає підписаного фото — поста немає, адмінам одне нагадування на добу.
   */
  livePhotoOnly?: boolean;
};

/** Етап 10: що ContentService бере з медіатеки. */
export type ContentLibraryPort = {
  pickForAutopilot(p: { sku?: string | null; model?: string | null; volume?: string | null; color?: string | null; name?: string | null } | null): Promise<{ id: bigint; data: Buffer } | null>;
  bytes(id: bigint): Promise<Buffer | null>;
  markUsed(id: bigint): Promise<void>;
  /** Артикули, для яких у медіатеці є підписане живе фото «для автопілота». */
  skusWithPhoto?(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<Set<string>>;
  /** Те саме + коли востаннє виходило фото, яке автопілот візьме для товару наступним (null — ще ні разу). */
  photoFreshness?(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<Map<string, Date | null>>;
  /** 28.12.2026: усі фото «для автопілота» з товарами, до яких вони підходять — для розкладки стрічки (domain/feed-layout.ts). */
  autopilotPhotos?(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<{ id: bigint; tags: string[]; lastUsedAt: Date | null; skus: string[] }[]>;
  /** Теги фото за id (сцена, кадрування). */
  tagsOf?(ids: readonly bigint[]): Promise<Map<string, string[]>>;
};

export class ContentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const ACTIVE: ContentStatus[] = ["DRAFT", "SCHEDULED", "PUBLISHING", "FAILED"];

/** Текст писав ШІ або шаблон автопілота (не людина). */
const isGenerated = (createdBy: string) => createdBy === "ai" || createdBy === "template";
const KIND_UK = { STORY: "сторіс", POST: "пост" } as const;
const CH_UK: Record<string, string> = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", THREADS: "Threads" };
/** Позначка проблем перевірки якості в полі error чернетки. */
const QUALITY_MARK = "⚠️ Перевірка якості: ";

export class ContentService {
  constructor(private readonly d: ContentDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private async alert(html: string): Promise<void> {
    if (!this.d.alert) return;
    await this.d.alert(html).catch((e) => log.warn({ err: String(e) }, "content.alert_failed"));
  }

  /** Тексти недавніх постів Threads (30 днів) — проти повторів тем і формулювань. */
  private async recentThreads(excludeId?: bigint): Promise<string[]> {
    const rows = await this.d.prisma.contentPost.findMany({
      where: {
        channels: { has: "THREADS" },
        status: { notIn: ["REJECTED"] },
        createdAt: { gte: new Date(this.now().getTime() - THREADS_REPEAT_DAYS * 86_400_000) },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { threadsCaption: true, caption: true },
    });
    return rows.map((r) => r.threadsCaption ?? r.caption).filter(Boolean);
  }

  /** Формати останніх постів Threads (новіші — першими): тримаємо 4 корисні на 1 продаючий. */
  private async threadsHistory(): Promise<(string | null)[]> {
    const rows = await this.d.prisma.contentPost.findMany({
      where: { channels: { has: "THREADS" }, threadsFormat: { not: null }, status: { notIn: ["REJECTED"] } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { threadsFormat: true },
    });
    return rows.map((r) => r.threadsFormat);
  }

  /** Текст Threads від ШІ у потрібному форматі (корисний / продаючий). */
  private async makeThreadsText(product: Product, notes: string): Promise<{ text: string; format: ThreadsFormat; by: "ai" | "template" }> {
    const [history, recent] = await Promise.all([this.threadsHistory(), this.recentThreads()]);
    const t = await this.d.generator.threadsCaption({ product: lite(product), notes, format: nextThreadsFormat(history), recent });
    return { text: t.text, format: t.format, by: t.by };
  }

  /** Проблеми якості публікації (порожньо — можна публікувати). */
  private async qualityProblems(
    post: Pick<ContentPost, "id" | "kind" | "channels" | "caption" | "headline" | "subline" | "threadsCaption" | "threadsFormat" | "mediaId" | "createdBy"> & { imageFile?: string | null },
    product: Product | null,
  ): Promise<string[]> {
    const generated = isGenerated(post.createdBy);
    const onPhoto = hasPhotoText(post.imageFile);
    const threads = post.kind === "POST" && post.channels.includes("THREADS");
    return contentProblems({
      kind: post.kind,
      channels: post.channels,
      caption: post.caption,
      headline: onPhoto || (generated && !post.mediaId) ? post.headline : undefined,
      // Картка товару (не фото з медіатеки): заголовок і підзаголовок намальовані поруч із ціною.
      // imageFile === null — пост Threads лише з текстом: картки немає, звіряти нічого.
      // Фото з фразою: намальовано лише заголовок і ціну.
      card: product && onPhoto ? { headline: post.headline, subline: "" } : product && post.imageFile !== null && usesProductCard(post) ? { headline: post.headline, subline: post.subline } : null,
      threadsCaption: threads ? (post.threadsCaption ?? post.caption) : null,
      product: product ? { price: product.price, oldPrice: shownOldPrice(product) } : null,
      generated,
      recentThreads: generated && threads ? await this.recentThreads(post.id) : [],
    });
  }

  // ── Вибір товару ──────────────────────────────────────────

  /** Акції й хіти продажів з наявних; нещодавно показані — нижче в черзі. */
  async pickProduct(opts: { sku?: string | null; avoid?: string[]; livePhoto?: boolean } = {}): Promise<Product> {
    if (opts.sku) {
      const p = await this.d.prisma.product.findUnique({ where: { sku: opts.sku } });
      if (!p) throw new ContentError(`Товар ${opts.sku} не знайдено`, 404);
      return p;
    }
    let candidates = await this.candidates();
    if (opts.livePhoto) {
      const lib = this.d.library;
      const fresh = lib?.photoFreshness ? await lib.photoFreshness(candidates) : null;
      const withPhoto = fresh ? new Set(fresh.keys()) : lib?.skusWithPhoto ? await lib.skusWithPhoto(candidates) : new Set<string>();
      const restFrom = this.now().getTime() - PHOTO_REST_MS;
      // Чергове фото товару виходило нещодавно (а воно — найдавніше з його фото) — свіжих фото цього товару немає.
      for (const [sku, at] of fresh ?? []) if (at && at.getTime() > restFrom) withPhoto.delete(sku);
      candidates = candidates.filter((p) => withPhoto.has(p.sku));
      if (!candidates.length) {
        await this.remindLivePhotos();
        throw new ContentError(NO_LIVE_PHOTO, 422);
      }
    }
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

  /** Товари в наявності, які автопілот може показати зараз. */
  private async candidates(): Promise<Product[]> {
    const chosen = await this.d.settings.get("autopilot.skus");
    const sellable = (
      await this.d.prisma.product.findMany({
        where: { isActive: true, inStock: true, ...(chosen.length ? { sku: { in: chosen } } : {}) },
      })
    ).filter((p) => isSellable(p));
    if (!sellable.length) throw new ContentError("Немає товарів у наявності для публікації — перевірте «Товари»", 422);
    // Товари, фото яких нещодавно не завантажилось, — пропускаємо добу (не витрачаємо ШІ кожні 5 хв).
    const candidates = sellable.filter((p) => !this.photoFailedRecently(p.sku));
    if (!candidates.length) throw new ContentError("Немає товарів у наявності з фото для публікації — додайте фото в «Товари» або в медіатеку", 422);
    return candidates;
  }

  /**
   * 28.12.2026, власник: «щоб усі фото лягли акуратно». Фото й товар для слота автопілота обираємо разом —
   * так, щоб сусіди в сітці Instagram не були однієї сцени чи одного кольору (domain/feed-layout.ts).
   * undefined — медіатека цього не вміє (старі заглушки): працює pickProduct + pickForAutopilot.
   */
  private async pickLayout(kind: ContentKind, at: Date, exclude?: { postId: bigint; mediaId: bigint | null }): Promise<{ product: Product; photo: { id: bigint; data: Buffer } } | undefined> {
    const lib = this.d.library;
    if (!lib?.autopilotPhotos || !lib.tagsOf) return undefined;
    const products = new Map((await this.candidates()).map((p) => [p.sku, p]));
    const photos = (await lib.autopilotPhotos([...products.values()]))
      .filter((x) => x.skus.length && x.id !== exclude?.mediaId)
      .map((x) => ({ ...x, product: products.get(x.skus[Math.floor(Math.random() * x.skus.length)]!)! }))
      .map((x) => ({ ...x, color: x.product.color }));
    const rows = await this.d.prisma.contentPost.findMany({
      where: {
        status: { notIn: ["REJECTED"] },
        mediaId: { not: null },
        createdAt: { gte: new Date(this.now().getTime() - 45 * 86_400_000) },
        ...(exclude ? { id: { not: exclude.postId } } : {}),
      },
      select: { kind: true, mediaId: true, productSku: true, scheduledAt: true, publishedAt: true, createdAt: true, channels: true },
    });
    const shown = rows.filter((r) => r.mediaId && r.channels.some((c) => c !== "THREADS"));
    const tags = await lib.tagsOf([...new Set(shown.map((r) => r.mediaId!))]);
    const skus = [...new Set(shown.map((r) => r.productSku).filter((x): x is string => !!x))];
    const colors = new Map((skus.length ? await this.d.prisma.product.findMany({ where: { sku: { in: skus } }, select: { sku: true, color: true } }) : []).map((p) => [p.sku, p.color]));
    const posts: LayoutPost[] = shown.map((r) => ({
      kind: r.kind,
      at: r.publishedAt ?? r.scheduledAt ?? r.createdAt,
      scene: sceneKey(r.mediaId!, tags.get(String(r.mediaId)) ?? []),
      color: r.productSku ? (colors.get(r.productSku) ?? null) : null,
    }));
    const best = chooseLayoutPhoto(photos, { kind, at, now: this.now(), restDays: PHOTO_REST_DAYS, posts });
    const data = best ? await lib.bytes(best.id) : null;
    if (!best || !data) {
      await this.remindLivePhotos();
      throw new ContentError(NO_LIVE_PHOTO, 422);
    }
    return { product: best.product, photo: { id: best.id, data } };
  }

  /** Фото з медіатеки → картинка публікації; тег «кадр:низ» каже, яку частину лишити. */
  private async libraryCard(kind: ContentKind, photo: { id: bigint; data: Buffer }, text: { headline: string; product: Product } | null = null): Promise<Buffer> {
    const tags = await this.photoTags(photo.id);
    if (!text) return photoCard(kind, photo.data, cropOf(tags));
    const place = textPlaceOf(tags);
    return photoTextCard(kind, photo.data, cropOf(tags), {
      headline: text.headline,
      price: text.product.price,
      lines: photoTextLines(kind, text.product),
      place: place === "none" ? null : place,
    });
  }

  private async photoTags(id: bigint): Promise<string[]> {
    return (await this.d.library?.tagsOf?.([id]).catch(() => null))?.get(String(id)) ?? [];
  }

  /** Фраза й ціна на живому фото: кожна сторіс і кожен третій пост стрічки (domain/photo-text.ts). */
  private async textTurn(kind: ContentKind, at: Date, tags: readonly string[], exclude?: bigint): Promise<boolean> {
    const rows =
      kind === "POST"
        ? await this.d.prisma.contentPost.findMany({
            where: { kind, status: { not: "REJECTED" }, imageFile: { not: null }, createdAt: { gte: new Date(this.now().getTime() - 45 * 86_400_000) }, ...(exclude ? { id: { not: exclude } } : {}) },
            select: { imageFile: true, channels: true, scheduledAt: true, publishedAt: true, createdAt: true },
          })
        : [];
    const feed = rows.filter((x) => x.channels.some((c) => c !== "THREADS")).map((x) => ({ at: x.publishedAt ?? x.scheduledAt ?? x.createdAt, text: hasPhotoText(x.imageFile) }));
    return wantsText(kind, at, feed, tags);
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
    /** Етап 10: власний підпис власниці — ШІ не викликається. */
    text?: string | null;
    /** Етап 10: фото з медіатеки (id MediaItem) замість намальованої картки. */
    mediaId?: bigint | null;
  }): Promise<ContentPost> {
    const s = await this.d.settings.all();
    const ownText = input.text?.replace(/\r\n/g, "\n").trim() || null;
    const channels = contentChannels(input.kind, input.channels ?? [...s["autopilot.channels"], ...(s["autopilot.threads"] ? (["THREADS"] as const) : [])]);
    if (!channels.length) throw new ContentError("Оберіть хоча б один канал (Threads — лише для постів)");
    // Товар: обраний, або (без власного тексту) — автоматично. Власний текст без товару — пост без товару.
    const meta0 = channels.filter((c) => c !== "THREADS");
    const autoLive = !!this.d.livePhotoOnly && input.by === "autopilot" && !ownText && !input.mediaId;
    const liveOnly = autoLive && meta0.length > 0;
    // 22.12.2026: пост автопілота лише для Threads — тільки текст (без намальованої картки й без фото):
    // так Threads не чекає на живі фото для Instagram / Facebook.
    const textOnly = autoLive && meta0.length === 0;
    const layout = liveOnly && !input.sku ? await this.pickLayout(input.kind, input.scheduledAt ?? this.now()) : undefined;
    const product = layout?.product ?? (input.sku || !ownText ? await this.pickProduct({ sku: input.sku, livePhoto: liveOnly && !input.sku }) : null);
    // Фото: обране з медіатеки → інакше «для автопілота» з медіатеки (лише коли текст пише ШІ) → картка товару.
    let photo: { id: bigint; data: Buffer } | null = null;
    if (input.mediaId) {
      const data = this.d.library ? await this.d.library.bytes(input.mediaId) : null;
      if (!data) throw new ContentError("Фото з медіатеки не знайдено", 404);
      photo = { id: input.mediaId, data };
    } else if (layout) {
      photo = layout.photo;
    } else if (!ownText && !textOnly && this.d.library) {
      photo = await this.d.library.pickForAutopilot(product).catch((e) => (log.warn({ err: String(e) }, "content.library_pick_failed"), null));
    }
    const meta = meta0;
    if (liveOnly && !photo) {
      await this.remindLivePhotos();
      throw new ContentError(NO_LIVE_PHOTO, 422);
    }
    if (!photo && !product && meta.length) throw new ContentError("Для Instagram і Facebook потрібне фото — оберіть фото з медіатеки або товар", 422);
    // Картка товару: фото товару завантажуємо ДО виклику ШІ — без фото не витрачаємо платні запити.
    const cardPhoto = !photo && product && !textOnly ? await this.productPhoto(product) : null;

    let text!: { headline: string; subline: string; caption: string };
    let by: string = input.by;
    let threadsCaption: string | null = null;
    let threadsFormat: ThreadsFormat | null = null;
    let createdBy: string = input.by;
    let problems: string[] = [];
    // «Повністю сам» нікого не питає: текст із проблемою автопілот пише ще раз, а не шле людині на ✅.
    const tries = input.by === "autopilot" && input.status === "SCHEDULED" && !ownText ? AUTO_TEXT_TRIES : 1;
    const hasImage = !!photo || (!!product && !textOnly);
    const tags = photo ? await this.photoTags(photo.id) : [];
    const onPhoto = !!photo && !!product && !ownText && (await this.textTurn(input.kind, input.scheduledAt ?? this.now(), tags));
    const prefix = imagePrefix(input.kind, onPhoto);
    for (let i = 0; i < tries; i++) {
      if (ownText) {
        const t = product ? templateText(input.kind, lite(product)) : null;
        text = { headline: clipLine(ownText.split("\n")[0] ?? "", 40) || t?.headline || "", subline: t?.subline ?? "", caption: ownText };
        if (product && !photo) text = { ...text, headline: t!.headline };
        if (channels.includes("THREADS")) {
          if (threadsLength(ownText) > THREADS_LIMIT) throw new ContentError(`Текст задовгий для Threads: ${threadsLength(ownText)} з ${THREADS_LIMIT} символів — скоротіть або приберіть Threads`, 422);
          threadsCaption = ownText;
        }
      } else if (textOnly) {
        const th = await this.makeThreadsText(product!, s["autopilot.notes"]);
        ({ text: threadsCaption, format: threadsFormat, by } = th);
        text = { headline: clipLine(th.text.split("\n")[0] ?? "", 40), subline: "", caption: th.text };
      } else {
        const avoid = await this.recentHeadlines();
        const g = await this.d.generator.generate({ kind: input.kind, product: lite(product!), notes: s["autopilot.notes"], avoid, scene: sceneOf(tags) });
        text = g.text;
        by = input.by.startsWith("manager:") ? input.by : g.by;
        if (channels.includes("THREADS")) ({ text: threadsCaption, format: threadsFormat } = await this.makeThreadsText(product!, s["autopilot.notes"]));
      }
      createdBy = ownText ? input.by : by;
      problems = await this.qualityProblems({ id: 0n, kind: input.kind, channels, caption: text.caption, headline: text.headline, subline: text.subline, threadsCaption, threadsFormat, mediaId: photo?.id ?? null, createdBy, imageFile: hasImage ? `${prefix}-pending` : null }, product);
      if (!problems.length) break;
    }
    const imageFile = photo
      ? await this.d.media.save(prefix, await this.libraryCard(input.kind, photo, onPhoto ? { headline: text.headline, product: product! } : null))
      : product && !textOnly
        ? await this.renderImage(input.kind, product, text.headline, text.subline, prefix, channels, cardPhoto)
        : null; // Threads без фото — лише текст
    // Усі спроби з проблемою — не публікуємо: чернетка лишається в CRM (без запиту в Telegram).
    let status = input.status ?? "DRAFT";
    if (problems.length && status === "SCHEDULED" && input.by === "autopilot") status = "DRAFT";
    const post = await this.d.prisma.contentPost.create({
      data: {
        kind: input.kind,
        channels,
        threadsCaption,
        threadsFormat,
        productSku: product?.sku ?? null,
        mediaId: photo?.id ?? null,
        headline: text.headline,
        subline: text.subline,
        caption: text.caption,
        imageFile,
        status,
        scheduledAt: input.scheduledAt ?? null,
        slotKey: input.slotKey ?? null,
        createdBy,
        error: problems.length ? QUALITY_MARK + problems.join("; ") : null,
      },
    });
    if (problems.length) log.warn({ id: String(post.id), problems }, "content.quality_flagged");
    if (photo) await this.d.library?.markUsed(photo.id);
    this.d.onEvent?.("content.created", { id: String(post.id), kind: post.kind, status: post.status, mediaId: photo ? String(photo.id) : null });
    return post;
  }

  private async recentHeadlines(): Promise<string[]> {
    const rows = await this.d.prisma.contentPost.findMany({ orderBy: { createdAt: "desc" }, take: 10, select: { headline: true, caption: true } });
    // Перший рядок підпису теж не повторюємо: саме його видно в стрічці до «… ще».
    return [...rows.map((r) => r.headline), ...rows.map((r) => clipLine(r.caption?.split("\n")[0] ?? "", 90))].filter(Boolean);
  }

  private async renderImage(kind: ContentKind, product: Product, headline: string, subline: string, prefix: string, channels: readonly string[], photo?: Buffer | null): Promise<string> {
    return this.d.media.save(prefix, await this.renderJpg(kind, product, headline, subline, channels, photo));
  }

  /** photo — уже завантажене фото товару (undefined — завантажити тут). */
  private async renderJpg(kind: ContentKind, product: Product, headline: string, subline: string, channels: readonly string[], preloaded?: Buffer | null): Promise<Buffer> {
    const photo = preloaded !== undefined ? preloaded : await this.d.loadPhoto(product.imageUrl);
    if (!photo && this.d.requireProductPhoto) {
      throw new ContentError(`Не вдалося завантажити фото товару «${product.name}» — картку з порожньою рамкою не робимо`, 422);
    }
    return renderCard({ kind, headline, subline, price: product.price, oldPrice: shownOldPrice(product), photo, footer: cardFooter(channels) });
  }

  private livePhotoReminderAt = 0;

  /**
   * Одне нагадування на добу: автопілоту бракує підписаних живих фото. Час останнього нагадування — і в пам'яті,
   * і в Setting `content.live_photo_reminder_at` (20.12.2026: раніше кожен перезапуск/викладка слали його знову).
   */
  private async remindLivePhotos(): Promise<void> {
    const now = this.now().getTime();
    if (now - this.livePhotoReminderAt < NO_PHOTO_MS) return;
    const key = "content.live_photo_reminder_at";
    let saved = 0;
    try {
      const row = await this.d.prisma.setting.findUnique({ where: { key } });
      if (typeof row?.value === "number") saved = row.value;
    } catch (e) {
      log.warn({ err: String(e) }, "content.reminder_read_failed");
    }
    if (now - saved < NO_PHOTO_MS) {
      this.livePhotoReminderAt = saved;
      return;
    }
    this.livePhotoReminderAt = now;
    try {
      await this.d.prisma.setting.upsert({ where: { key }, create: { key, value: now, updatedBy: "content" }, update: { value: now, updatedBy: "content" } });
    } catch (e) {
      log.warn({ err: String(e) }, "content.reminder_save_failed");
    }
    log.warn("content.no_live_photo");
    await this.alert(
      "🖼 <b>Закінчились фото для сторіс і постів</b>\n\n" +
        `Підписаних фото, які не виходили останні ${PHOTO_REST_DAYS} днів, більше немає, тож Instagram і Facebook автопілот пропускає, доки не з'являться нові. ` +
        `Додайте фото: CRM → Маркетинг → Медіа → увімкніть «Автопілот», ${PHOTO_TAG_HINT}. Далі автопілот усе опублікує сам.`,
    );
  }

  /** Артикул → коли не вдалося завантажити фото товару (у пам'яті процесу; сервер один). */
  private readonly noPhoto = new Map<string, number>();

  private photoFailedRecently(sku: string): boolean {
    const at = this.noPhoto.get(sku);
    return at !== undefined && this.now().getTime() - at < NO_PHOTO_MS;
  }

  /**
   * Фото товару для картки — ДО виклику ШІ. Не завантажилось (у продакшені): товар на добу випадає з
   * автопілота, адмінам — одне повідомлення на добу про цей товар, і ContentError (запитів до ШІ не було).
   */
  private async productPhoto(product: Product): Promise<Buffer | null> {
    const photo = await this.d.loadPhoto(product.imageUrl).catch((e) => (log.warn({ sku: product.sku, err: String(e) }, "content.photo_load_failed"), null));
    if (photo) {
      this.noPhoto.delete(product.sku);
      return photo;
    }
    if (!this.d.requireProductPhoto) return null;
    if (!this.photoFailedRecently(product.sku)) {
      this.noPhoto.set(product.sku, this.now().getTime());
      log.warn({ sku: product.sku }, "content.product_photo_missing");
      await this.alert(
        `🖼 Автопілот пропускає товар «${esc(product.name)}» (${esc(product.sku)}) — не вдалося завантажити його фото.\n\nДодайте фото в CRM → «Товари» або в медіатеку з позначкою цього товару. Автопілот спробує його знову через добу.`,
      );
    }
    throw new ContentError(`Не вдалося завантажити фото товару «${product.name}» — картку з порожньою рамкою не робимо`, 422);
  }

  /**
   * Картинка є на диску? Якщо ні (диск Railway очищується при кожному перезапуску) — малюємо знову з тих самих
   * даних і кладемо під ТИМ САМИМ ім'ям: посилання в CRM, Telegram і Meta лишаються робочими.
   */
  private async ensureImage(post: ContentPost, fresh?: Product | null): Promise<ContentPost> {
    if (!post.imageFile && !post.mediaId) return post; // Threads-пост лише з текстом
    // Перед публікацією картку товару малюємо знову з ПОТОЧНОЮ ціною й акцією: її готували заздалегідь
    // (до 48 год), а ціну могли змінити. Те саме — живе фото з фразою й ціною; чисте фото не чіпаємо.
    const onPhoto = hasPhotoText(post.imageFile);
    const redraw = (usesProductCard(post) || onPhoto) && !!fresh && fresh.sku === post.productSku;
    if (!redraw && (await this.d.media.exists(post.imageFile))) return post;
    const product = redraw ? fresh : post.productSku ? await this.d.prisma.product.findUnique({ where: { sku: post.productSku } }) : null;
    let jpg: Buffer;
    if (post.mediaId) {
      if (onPhoto && !product) throw new ContentError("Товар цієї публікації видалено — створіть нову", 422);
      const data = this.d.library ? await this.d.library.bytes(post.mediaId) : null;
      if (!data) throw new ContentError("Фото цієї публікації видалено з медіатеки — оберіть інше", 422);
      jpg = await this.libraryCard(post.kind, { id: post.mediaId, data }, onPhoto ? { headline: post.headline, product: product! } : null);
    } else {
      if (!product) throw new ContentError("Товар цієї публікації видалено — створіть нову", 422);
      jpg = await this.renderJpg(post.kind, product, post.headline, post.subline, post.channels);
    }
    if (redraw && post.imageFile) {
      // Ціна змінилась → нова картинка під НОВИМ ім'ям: старе посилання могли закешувати (Meta, браузер, /media
      // віддається з кешем на добу), і писати поверх файлу, який саме зараз віддають, небезпечно.
      const oldFile = post.imageFile;
      const old = await this.d.media.read(oldFile);
      if (old && old.equals(jpg)) return post;
      if (old) {
        const imageFile = await this.d.media.save(imagePrefix(post.kind, onPhoto), jpg);
        const updated = await this.d.prisma.contentPost.update({ where: { id: post.id }, data: { imageFile } });
        await this.d.media.remove(oldFile);
        log.info({ id: String(post.id), file: imageFile }, "content.image_redrawn");
        return updated;
      }
    }
    if (post.imageFile && MediaStore.isSafeName(post.imageFile)) {
      await this.d.media.saveAs(post.imageFile, jpg);
      log.info({ id: String(post.id), file: post.imageFile }, redraw ? "content.image_redrawn" : "content.image_restored");
      return post;
    }
    const imageFile = await this.d.media.save(imagePrefix(post.kind, onPhoto), jpg);
    return this.d.prisma.contentPost.update({ where: { id: post.id }, data: { imageFile } });
  }

  private restoring = new Map<string, Promise<Buffer | null>>();

  /**
   * GET /media/<файл>, а файлу немає (сервер перезапустився): якщо це картинка нашої публікації — малюємо її знову.
   * Одночасні запити того самого файлу чекають один рендер. Будь-яка помилка → null (404), без винятків назовні.
   */
  async restoreImage(file: string): Promise<Buffer | null> {
    if (!MediaStore.isSafeName(file)) return null;
    const running = this.restoring.get(file);
    if (running) return running;
    const job = (async () => {
      const post = await this.d.prisma.contentPost.findFirst({ where: { imageFile: file } });
      if (!post) return null;
      await this.ensureImage(post);
      return this.d.media.read(file);
    })()
      .catch((e) => {
        log.warn({ file, err: e instanceof Error ? e.message : String(e) }, "content.image_restore_failed");
        return null;
      })
      .finally(() => this.restoring.delete(file));
    this.restoring.set(file, job);
    return job;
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
    // Після помилки — з пошуком, чи пост уже вийшов (не задвоюємо), див. republishFields.
    const { attempts, scheduledAt: at } = republishFields(p, now, "approve");
    const post = await this.d.prisma.contentPost.update({
      where: { id },
      data: { status: "SCHEDULED", scheduledAt: at, attempts, nextAttemptAt: null, error: null },
    });
    // Пост автопілота при вимкненому автопілоті сам не вийде (publishDue його пропускає).
    const held = post.slotKey && !(await this.d.settings.get("autopilot.enabled"));
    await this.resolveApproval(post, `✅ Підтверджено (${who(actor)}) — ${held ? "вийде, коли автопілот знову увімкнуть (або «Опублікувати» в CRM)" : `вийде ${fmtWhen(at, now)}`}`);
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
    // Пост Threads лише з текстом (автопілот без живого фото): новий текст, картинку не додаємо.
    if (!p.imageFile && !p.mediaId && p.channels.every((c) => c === "THREADS")) {
      const product = await this.pickProduct({ avoid: [p.productSku] });
      const th = await this.makeThreadsText(product, s["autopilot.notes"]);
      const headline = clipLine(th.text.split("\n")[0] ?? "", 40);
      const problems = await this.qualityProblems({ id: p.id, kind: p.kind, channels: p.channels, caption: th.text, headline, subline: "", threadsCaption: th.text, threadsFormat: th.format, mediaId: null, createdBy: th.by, imageFile: null }, product);
      let post = await this.d.prisma.contentPost.update({
        where: { id },
        data: {
          productSku: product.sku,
          headline,
          subline: "",
          caption: th.text,
          threadsCaption: th.text,
          threadsFormat: th.format,
          status: "DRAFT",
          error: problems.length ? QUALITY_MARK + problems.join("; ") : null,
          attempts: 0,
          nextAttemptAt: null,
          createdBy: th.by,
          tgMessages: [],
        },
      });
      if (actor.startsWith("telegram:")) post = await this.askApproval(post);
      return post;
    }
    const liveOnly = !!this.d.livePhotoOnly && !!p.slotKey && p.channels.some((c) => c !== "THREADS");
    const layout = liveOnly ? await this.pickLayout(p.kind, p.scheduledAt ?? this.now(), { postId: p.id, mediaId: p.mediaId }) : undefined;
    const product = layout?.product ?? (await this.pickProduct({ avoid: p.productSku ? [p.productSku] : [], livePhoto: liveOnly }));
    // Фото — ДО виклику ШІ: немає ні фото з медіатеки, ні фото товару → не витрачаємо запити.
    const photo = layout ? layout.photo : this.d.library ? await this.d.library.pickForAutopilot(product).catch(() => null) : null;
    if (liveOnly && !photo) throw new ContentError(NO_LIVE_PHOTO, 422);
    const cardPhoto = photo ? null : await this.productPhoto(product);
    const avoid = [p.headline, ...(await this.recentHeadlines())];
    const tags = photo ? await this.photoTags(photo.id) : [];
    const onPhoto = !!photo && (await this.textTurn(p.kind, p.scheduledAt ?? this.now(), tags, p.id));
    const prefix = imagePrefix(p.kind, onPhoto);
    const { text, by } = await this.d.generator.generate({ kind: p.kind, product: lite(product), notes: s["autopilot.notes"], avoid, scene: sceneOf(tags) });
    const th = p.channels.includes("THREADS") ? await this.makeThreadsText(product, s["autopilot.notes"]) : null;
    const problems = await this.qualityProblems({ id: p.id, kind: p.kind, channels: p.channels, caption: text.caption, headline: text.headline, subline: text.subline, threadsCaption: th?.text ?? null, threadsFormat: th?.format ?? null, mediaId: photo?.id ?? null, createdBy: by, imageFile: `${prefix}-pending` }, product);
    const imageFile = photo
      ? await this.d.media.save(prefix, await this.libraryCard(p.kind, photo, onPhoto ? { headline: text.headline, product } : null))
      : await this.renderImage(p.kind, product, text.headline, text.subline, prefix, p.channels, cardPhoto);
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
        threadsCaption: th?.text ?? null,
        threadsFormat: th?.format ?? null,
        imageFile,
        status: "DRAFT",
        error: problems.length ? QUALITY_MARK + problems.join("; ") : null,
        attempts: 0,
        nextAttemptAt: null,
        // Пост менеджера лишається постом менеджера (як у create): інакше після «Інший варіант» його
        // блокувало б правило автопілота «лише живі фото».
        createdBy: p.createdBy.startsWith("manager:") ? p.createdBy : by,
        tgMessages: [],
      },
    });
    if (actor.startsWith("telegram:")) post = await this.askApproval(post);
    return post;
  }

  async update(id: bigint, patch: { caption?: string; threadsCaption?: string | null; scheduledAt?: Date | null; channels?: ContentChannel[] }): Promise<ContentPost> {
    const p = await this.get(id);
    if (p.status === "PUBLISHED" || p.status === "PUBLISHING") throw new ContentError("Публікація вже вийшла — змінити не можна", 409);
    // 26.12.2026: підтверджений пост без часу не вийшов би ніколи (планувальник шукає scheduledAt ≤ зараз).
    if (patch.scheduledAt === null && p.status === "SCHEDULED") throw new ContentError("Публікацію вже підтверджено — вкажіть дату й час, або натисніть «Зараз»", 422);
    const data: Prisma.ContentPostUpdateInput = { ...patch };
    if (patch.channels) {
      data.channels = contentChannels(p.kind, patch.channels);
      if (!data.channels.length) throw new ContentError("Оберіть хоча б один канал (Threads — лише для постів)");
      // Додали Threads — підпис для нього з основного, якщо ще немає.
      if (data.channels.includes("THREADS") && !p.threadsCaption && patch.threadsCaption === undefined) data.threadsCaption = fitThreads(patch.caption ?? p.caption);
    }
    if (typeof patch.threadsCaption === "string") data.threadsCaption = fitThreads(patch.threadsCaption);
    // Пост лише для Threads: змінили основний текст — у Threads піде він же.
    else if (typeof patch.caption === "string" && patch.threadsCaption === undefined && (patch.channels ?? p.channels).every((c) => c === "THREADS")) data.threadsCaption = fitThreads(patch.caption);
    // Людина відредагувала текст — стара позначка перевірки більше не актуальна (перевіримо перед виходом).
    if ((patch.caption !== undefined || patch.threadsCaption !== undefined) && p.error?.startsWith(QUALITY_MARK)) data.error = null;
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
    // Після помилки — з пошуком, чи пост уже вийшов (не задвоюємо), див. republishFields.
    const { attempts, scheduledAt } = republishFields(p, this.now(), "now");
    await this.d.prisma.contentPost.update({
      where: { id },
      data: { status: "SCHEDULED", scheduledAt, attempts, nextAttemptAt: null, error: null },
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
      const at = this.now().getTime();
      await this.updateCleanup((list) => [...list, ...refs.map((r) => ({ ...r, at }))]);
      return await this.d.prisma.contentPost.update({ where: { id: post.id }, data: { tgMessages: refs as unknown as Prisma.InputJsonValue } });
    } catch (e) {
      log.warn({ id: String(post.id), err: String(e) }, "content.approval_send_failed");
      return post;
    }
  }

  private cleanupQueue: Promise<unknown> = Promise.resolve();

  /** Змінити збережений список повідомлень — по черзі, щоб одночасні зміни не загубили записів. */
  private updateCleanup(change: (list: SentApproval[]) => SentApproval[]): Promise<void> {
    const job = this.cleanupQueue.then(async () => {
      const list = await this.sentApprovals();
      const value = change(list) as unknown as Prisma.InputJsonValue;
      await this.d.prisma.setting.upsert({ where: { key: TG_CLEANUP_KEY }, create: { key: TG_CLEANUP_KEY, value, updatedBy: "content" }, update: { value, updatedBy: "content" } });
    });
    this.cleanupQueue = job.catch((e) => log.warn({ err: String(e) }, "content.cleanup_save_failed"));
    return this.cleanupQueue as Promise<void>;
  }

  private async sentApprovals(): Promise<SentApproval[]> {
    const row = await this.d.prisma.setting.findUnique({ where: { key: TG_CLEANUP_KEY } });
    return Array.isArray(row?.value) ? (row.value as unknown as SentApproval[]) : [];
  }

  /**
   * 26.12.2026 (власниця): коли день скінчився, усі повідомлення про підтвердження публікацій зникають із Telegram —
   * і з відповіддю, і без. Самі пости лишаються в CRM. Інших повідомлень бота не чіпаємо.
   */
  async cleanupApprovals(): Promise<number> {
    if (!this.d.notifier) return 0;
    const now = this.now();
    const today = kyivDate(now);
    const old = (await this.sentApprovals()).filter((r) => kyivDate(new Date(r.at)) !== today);
    if (!old.length) return 0;
    const failed = await this.d.notifier.remove(old.map(({ chatId, messageId }) => ({ chatId, messageId })));
    const id = (r: ApprovalRef) => `${r.chatId}:${r.messageId}`;
    const retry = new Set(failed.map(id));
    const drop = new Set(old.filter((r) => !retry.has(id(r)) || now.getTime() - r.at > TG_DELETE_MS).map(id));
    if (drop.size) await this.updateCleanup((list) => list.filter((r) => !drop.has(id(r))));
    return old.length - failed.length;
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
    const keys = slots.map((x) => x.key);
    const taken = new Set(
      (await this.d.prisma.contentPost.findMany({ where: { slotKey: { in: [...keys, ...keys.map(threadsSlotKey)] } }, select: { slotKey: true } })).map((r) => r.slotKey),
    );
    const auto = s["autopilot.mode"] === "auto";
    let created = 0;
    /** Нова публікація автопілота: чернетка — на ✅ у Telegram. «Повністю сам» нічого не питає (чернетка з проблемою — лише в CRM). */
    const queued = async (made: ContentPost): Promise<void> => {
      if (made.status === "DRAFT" && !auto) await this.askApproval(made);
      created++;
    };
    for (const slot of slots) {
      if (taken.has(slot.key) || created >= MAX_NEW_PER_TICK) continue;
      // Threads цього слоту вже є окремим постом без фото — в основний пост його не додаємо (не дублюємо).
      const threadsDone = taken.has(threadsSlotKey(slot.key));
      const base = { by: "autopilot", status: auto ? ("SCHEDULED" as const) : ("DRAFT" as const), scheduledAt: slot.at };
      try {
        await queued(await this.create({ ...base, kind: slot.kind, slotKey: slot.key, ...(threadsDone ? { channels: [...s["autopilot.channels"]] } : {}) }));
      } catch (e) {
        // P2002 — слот уже зайняв паралельний процес; немає живого фото — нагадування вже пішло (раз на добу);
        // інше — логуємо й пробуємо наступного разу.
        const noPhoto = e instanceof ContentError && e.message === NO_LIVE_PHOTO;
        if ((e as { code?: string }).code !== "P2002" && !noPhoto) log.warn({ slot: slot.key, err: String(e) }, "content.plan_failed");
        if (!(e instanceof ContentError)) continue;
        if (!noPhoto) break;
        // Немає живого фото для Instagram / Facebook: пост Threads (текст без картинки) не чекає — виходить сам.
        if (slot.kind !== "POST" || !s["autopilot.threads"] || threadsDone) continue;
        try {
          await queued(await this.create({ ...base, kind: "POST", slotKey: threadsSlotKey(slot.key), channels: ["THREADS"] }));
        } catch (e2) {
          if ((e2 as { code?: string }).code !== "P2002") log.warn({ slot: threadsSlotKey(slot.key), err: String(e2) }, "content.plan_failed");
        }
      }
    }
    if (created) log.info({ created }, "content.planned");
    return created;
  }

  /** Опублікувати все, чому настав час. Автопілот вимкнено — його пости (slotKey) не виходять. */
  async publishDue(): Promise<number> {
    const now = this.now();
    const enabled = await this.d.settings.get("autopilot.enabled");
    const due = await this.d.prisma.contentPost.findMany({
      where: { status: "SCHEDULED", scheduledAt: { lte: now }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }], ...dueFilter(enabled) },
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

  /**
   * 22.12.2026: пости автопілота з намальованою карткою товару (створені до правила «лише живі фото») вийти не
   * можуть — publishOne їх блокує. Щоб вони не висіли на ✅ і в черзі, пропускаємо їх і прибираємо кнопки в
   * Telegram. Нічого не видаляємо: пост лишається в історії як пропущений.
   */
  async dropDrawnCards(): Promise<number> {
    if (!this.d.livePhotoOnly) return 0;
    const rows = await this.d.prisma.contentPost.findMany({ where: { status: { in: ["DRAFT", "SCHEDULED", "FAILED"] }, slotKey: { not: null } } });
    let n = 0;
    for (const p of rows) {
      if (!isGenerated(p.createdBy) || p.mediaId || !p.imageFile || !p.channels.some((c) => c !== "THREADS")) continue;
      // Частково вже вийшов (один канал опубліковано до помилки) — лишаємо як є, власниця бачить це в CRM.
      if (Object.keys((p.externalIds ?? {}) as Record<string, unknown>).length) continue;
      const r = await this.d.prisma.contentPost.updateMany({ where: { id: p.id, status: p.status }, data: { status: "REJECTED", nextAttemptAt: null, error: DRAWN_CARD_DROPPED } });
      if (!r.count) continue;
      n++;
      await this.resolveApproval(p, "🖼 Пропущено: автопілот публікує лише живі фото з медіатеки");
    }
    if (n) log.warn({ count: n }, "content.drawn_cards_dropped");
    return n;
  }

  /**
   * Сервер перезапустився посеред публікації — пост завис у «публікується». Повертаємо в чергу як
   * повтор: перед ним перевіримо, чи публікація насправді вже вийшла (щоб не задвоїти).
   */
  async recoverStuck(): Promise<number> {
    const r = await this.d.prisma.contentPost.updateMany({
      where: { status: "PUBLISHING", updatedAt: { lt: new Date(this.now().getTime() - STUCK_MS) } },
      data: { status: "SCHEDULED", attempts: { increment: 1 }, nextAttemptAt: null, error: "Публікацію перервано (перезапуск сервера) — перевіримо, чи вона вийшла, і повторимо" },
    });
    if (r.count) log.warn({ count: r.count }, "content.recovered_stuck");
    return r.count;
  }

  /**
   * «⛔ Зупинити все» в Threads: прибрати Threads з усіх ще не опублікованих постів. Пости лише для
   * Threads — пропускаються. Повертає, скільки постів змінено.
   */
  async stopThreads(): Promise<number> {
    const posts = await this.d.prisma.contentPost.findMany({ where: { status: { in: ["DRAFT", "SCHEDULED", "FAILED"] }, channels: { has: "THREADS" } } });
    for (const p of posts) {
      const rest = p.channels.filter((c) => c !== "THREADS");
      if (rest.length) await this.d.prisma.contentPost.update({ where: { id: p.id }, data: { channels: rest } });
      else {
        await this.d.prisma.contentPost.update({ where: { id: p.id }, data: { status: "REJECTED", error: "Зупинено кнопкою «⛔ Зупинити все» (Threads)" } });
        await this.resolveApproval(p, "⛔ Threads зупинено — пропущено");
      }
    }
    if (posts.length) log.warn({ count: posts.length }, "content.threads_stopped");
    return posts.length;
  }

  /** Останній відомий стан автопілота (null — ще не читали після запуску). */
  private lastAutopilot: AutopilotState | null = null;

  /**
   * Налаштування автопілота змінились (CRM або помічено в tick): вимкнули → його заплановані пости назад у
   * чернетки; «повністю сам» → «з підтвердженням» → назад у чернетки й на ✅ у Telegram. Повертає, скільки повернуто.
   */
  async autopilotChanged(before: AutopilotState | null, after: AutopilotState): Promise<number> {
    const hold = autopilotHold(before, after);
    const n = hold
      ? await this.holdScheduled(
          { slotKey: { not: null } },
          hold === "off" ? "⏸ Автопілот вимкнено — публікацію знято з черги; щоб вона вийшла, підтвердіть її ще раз" : "⏸ Автопілот переведено в режим «з підтвердженням» — підтвердіть публікацію",
          hold === "approve",
        )
      : 0;
    // Запам'ятовуємо лише після успіху: збій — tick спробує ще раз.
    this.lastAutopilot = after;
    if (n) log.warn({ count: n, hold }, "content.autopilot_queue_held");
    return n;
  }

  /**
   * «⛔ Зупинити всі публікації» (Instagram, Facebook, Threads): усі заплановані пости — і автопілота, і ручні —
   * назад у чернетки. Ті, що вже публікуються цієї хвилини, зупинити не можна. Повертає, скільки знято.
   */
  async stopAll(): Promise<number> {
    const n = await this.holdScheduled({}, "⛔ Зупинено кнопкою «Зупинити всі публікації» — щоб пост вийшов, підтвердіть його ще раз", false);
    log.warn({ count: n }, "content.all_stopped");
    return n;
  }

  /** Заплановані пости → чернетки (умовно: лише ті, що досі SCHEDULED). ask — знову на ✅ у Telegram. */
  private async holdScheduled(where: Prisma.ContentPostWhereInput, note: string, ask: boolean): Promise<number> {
    const posts = await this.d.prisma.contentPost.findMany({ where: { status: "SCHEDULED", ...where }, select: { id: true } });
    let n = 0;
    for (const { id } of posts) {
      const r = await this.d.prisma.contentPost.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "DRAFT", nextAttemptAt: null, error: note } });
      if (!r.count) continue;
      n++;
      if (ask) await this.askApproval(await this.get(id));
    }
    return n;
  }

  async tick(): Promise<void> {
    // Налаштування автопілота могли змінити не через «Маркетинг» (напр. CRM → Налаштування) — ловимо зміну тут.
    await this.d.settings
      .all()
      .then((s) => this.autopilotChanged(this.lastAutopilot, autopilotState(s)))
      .catch((e) => log.warn({ err: String(e) }, "content.autopilot_sync_failed"));
    await this.recoverStuck().catch((e) => log.warn({ err: String(e) }, "content.recover_failed"));
    await this.expireDrafts().catch((e) => log.warn({ err: String(e) }, "content.expire_failed"));
    await this.cleanupApprovals().catch((e) => log.warn({ err: String(e) }, "content.cleanup_failed"));
    await this.dropDrawnCards().catch((e) => log.warn({ err: String(e) }, "content.drop_cards_failed"));
    await this.plan().catch((e) => log.warn({ err: String(e) }, "content.plan_tick_failed"));
    await this.publishDue().catch((e) => log.warn({ err: String(e) }, "content.publish_tick_failed"));
  }

  async publishOne(id: bigint): Promise<ContentPost> {
    const claimed = await this.d.prisma.contentPost.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "PUBLISHING" } });
    if (claimed.count === 0) return this.get(id); // уже публікує інший процес
    let post = await this.get(id);
    const done = { ...((post.externalIds ?? {}) as Record<string, PublishedRef>) };
    let errors: string[] = [];
    const results: Record<string, PublishedRef> = {};
    /** Помилка, яку повтор не виправить (перевірка якості, товар закінчився) — одразу FAILED. */
    let blocked: string | null = null;
    // Повтор після збою: публікація могла вийти, хоча відповідь не дійшла. Шукаємо її з часу слоту.
    const retry = post.attempts > 0;
    const since = new Date((post.scheduledAt ?? post.createdAt).getTime() - 5 * 60_000);
    const threadsText = post.threadsCaption ?? post.caption;
    try {
      // 1) Перевірка перед виходом: товар у наявності, текст і ціна в порядку.
      const product = post.productSku ? await this.d.prisma.product.findUnique({ where: { sku: post.productSku } }) : null;
      if (isGenerated(post.createdBy) && post.productSku && (!product || !isSellable(product))) blocked = "товар закінчився або вимкнений — пост про нього не публікуємо";
      else if (this.d.livePhotoOnly && isGenerated(post.createdBy) && !post.mediaId && post.imageFile && post.channels.some((c) => c !== "THREADS"))
        blocked = "автопілот без живого фото — намальовану картку товару не публікуємо (додайте фото в медіатеку й створіть пост знову)";
      else {
        const problems = await this.qualityProblems(post, product);
        if (problems.length) blocked = problems.join("; ");
      }
      if (blocked) throw new ContentError(blocked);

      // Картка товару — з поточною ціною (перемальовуємо під тим самим ім'ям).
      post = await this.ensureImage(post, product);
      const base = this.d.publicUrl().replace(/\/$/, "");
      const meta = post.channels.filter((c): c is PublishChannel => c === "INSTAGRAM" || c === "FACEBOOK");
      if (meta.length && !this.d.publisher.isMock && !/^https:\/\//.test(base)) {
        throw new ContentError("Задайте PUBLIC_URL (https-адреса сервера) — Meta забирає картинку за посиланням");
      }
      const imageUrl = post.imageFile ? `${base}/media/${post.imageFile}` : null;
      if (meta.length && !imageUrl) throw new ContentError("Для Instagram і Facebook потрібне фото");
      if (meta.length && imageUrl) {
        const todo: PublishChannel[] = [];
        for (const ch of meta) {
          if (done[ch]) continue;
          if (retry && typeof this.d.publisher.findRecent === "function") {
            try {
              let found = await this.d.publisher.findRecent(ch, post.kind, post.caption, since);
              // Сторіс шукаються без порівняння тексту: знайдена може належати іншому нашому посту — тоді вона не наша.
              if (found && post.kind === "STORY") {
                const owner = await this.d.prisma.contentPost.findFirst({ where: { id: { not: post.id }, externalIds: { path: [ch, "id"], equals: found.id } }, select: { id: true } });
                if (owner) found = null;
              }
              if (found) {
                done[ch] = results[ch] = { ...found, recovered: true } as PublishedRef;
                log.warn({ id: String(id), channel: ch }, "content.already_published_found");
                continue;
              }
            } catch (e) {
              // Не змогли перевірити — не публікуємо наосліп (можна задвоїти); спробуємо пізніше.
              errors.push(`${CH_UK[ch]}: не вдалося перевірити, чи пост уже вийшов (${e instanceof Error ? e.message : String(e)}) — спробуємо пізніше`);
              continue;
            }
          }
          todo.push(ch);
        }
        if (todo.length) {
          const r = await this.d.publisher.publish({ kind: post.kind, caption: post.caption, imageUrl, channels: todo, done: done as Partial<Record<PublishChannel, PublishedRef>> });
          Object.assign(results, r.results);
          errors.push(...Object.entries(r.errors).map(([ch, m]) => `${CH_UK[ch]}: ${m}`));
        }
      }
      // Етап 7: Threads — лише пости. Корисні пости (не «sell») — лише текст, без картки з ціною.
      if (post.kind === "POST" && post.channels.includes("THREADS") && !done.THREADS) {
        const th = this.d.threads;
        try {
          if (!th?.connected) {
            results.THREADS = { id: `mock-th-${Date.now().toString(36)}`, permalink: null, mock: true };
          } else if (th.isPaused && (await th.isPaused())) {
            errors.push("Threads: призупинено (токен відхилено) — підключіть Threads знову в CRM → Налаштування");
          } else {
            const found = retry && th.findRecent ? await th.findRecent(threadsText, since) : null;
            if (found) {
              results.THREADS = { ...found, recovered: true } as PublishedRef;
              log.warn({ id: String(id) }, "content.threads_already_published_found");
            } else {
              const withImage = !post.threadsFormat || post.threadsFormat === "sell";
              if (withImage && imageUrl && !/^https:\/\//.test(base)) throw new ContentError("Задайте PUBLIC_URL (https) — Threads забирає картинку за посиланням");
              const r = await th.publish({ text: threadsText, imageUrl: withImage ? imageUrl : null, topic: threadsTopic(threadsText, post.threadsFormat) });
              results.THREADS = { id: r.id, permalink: r.permalink };
            }
          }
        } catch (e) {
          await th?.pauseIfFatal?.(e).catch(() => false);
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
      return this.verifyPublished(post, results);
    }
    // Блок перевірки — не спроба публікації (у Meta нічого не надсилали): інакше повторне «Опублікувати» шукало б
    // «вже опублікований» пост і могло прийняти за нього чужу сторіс.
    const attempts = blocked ? post.attempts : post.attempts + 1;
    const final = !!blocked || attempts >= MAX_ATTEMPTS;
    post = await this.d.prisma.contentPost.update({
      where: { id },
      data: {
        status: final ? "FAILED" : "SCHEDULED",
        attempts,
        nextAttemptAt: final ? null : new Date(now.getTime() + RETRY_BASE_MS * 2 ** (attempts - 1)),
        externalIds: externalIds as Prisma.InputJsonValue,
        error: blocked ? QUALITY_MARK + blocked : errors.join("\n"),
      },
    });
    this.d.onEvent?.("content.failed", { id: String(id), kind: post.kind, final, error: errors[0] });
    if (blocked) {
      // Текст на картинці в CRM не редагується — лише «Інший варіант» (нова картка з поточною ціною).
      const fix = blocked.includes("живого фото")
        ? `Додайте фото в CRM → Медіатека (позначка «для автопілота»; ${PHOTO_TAG_HINT}) — автопілот зробить новий пост сам.`
        : blocked.includes("Картинка:")
        ? "Натисніть «Інший варіант» у CRM → Маркетинг → Автопілот (нова картинка з поточною ціною) або пропустіть."
        : "Виправте текст у CRM → Маркетинг → Автопілот і натисніть «Опублікувати», або пропустіть.";
      await this.alert(`⛔ Автопілот не опублікував ${KIND_UK[post.kind]} #${id} — не пройшла перевірка перед виходом:\n${esc(blocked)}\n\n${fix}`);
    } else if (final) {
      const went = Object.keys(externalIds).filter((k) => CH_UK[k]).map((k) => CH_UK[k]);
      await this.alert(
        `⚠️ Не вдалося опублікувати ${KIND_UK[post.kind]} #${id} після ${attempts} спроб.\n${esc(errors.join("\n"))}${went.length ? `\n\nВже вийшло: ${went.join(", ")}.` : ""}\n\nCRM → Маркетинг → Автопілот: «Опублікувати» ще раз або пропустити.`,
      );
    }
    return post;
  }

  /**
   * Перевірка після публікації: перечитуємо кожну нову публікацію й звіряємо текст. Нічого не видаляємо
   * автоматично — розбіжність записуємо в checkNote і пишемо власниці в Telegram з посиланням.
   */
  private async verifyPublished(post: ContentPost, fresh: Record<string, PublishedRef>): Promise<ContentPost> {
    const notes: string[] = [];
    const links: string[] = [];
    let checked = 0;
    for (const [ch, ref] of Object.entries(fresh)) {
      if (ref.mock) continue;
      let note: string | null = null;
      try {
        if (ch === "THREADS") {
          if (!this.d.threads?.verifyPost) continue;
          note = await this.d.threads.verifyPost(ref.id, post.threadsCaption ?? post.caption);
        } else {
          if (typeof this.d.publisher.verify !== "function") continue;
          note = await this.d.publisher.verify(ch as PublishChannel, post.kind, ref, post.caption);
        }
      } catch (e) {
        note = `не вдалося перевірити (${e instanceof Error ? e.message : String(e)})`;
      }
      checked++;
      if (note) {
        notes.push(`${CH_UK[ch] ?? ch}: ${note}`);
        if (ref.permalink) links.push(ref.permalink);
      }
    }
    if (!checked) return post;
    const updated = await this.d.prisma.contentPost.update({ where: { id: post.id }, data: { checkNote: notes.length ? notes.join("\n") : "ok" } });
    if (notes.length) {
      log.warn({ id: String(post.id), notes }, "content.verify_mismatch");
      await this.alert(`🔎 Перевірка після публікації ${KIND_UK[post.kind]} #${post.id}:\n${esc(notes.join("\n"))}${links.length ? `\n\n${links.map(esc).join("\n")}` : ""}\n\nПодивіться пост і, якщо треба, виправте або видаліть його вручну.`);
    }
    return updated;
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

/** Текст для Threads без мовчазного обрізання: задовгий — помилка з поясненням. */
function fitThreads(text: string): string {
  const t = text.trim();
  if (threadsLength(t) > THREADS_LIMIT) throw new ContentError(`Текст для Threads задовгий: ${threadsLength(t)} з ${THREADS_LIMIT} символів — скоротіть`, 422);
  return t;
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
