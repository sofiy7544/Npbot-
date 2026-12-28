/**
 * Етап 10: медіатека справжніх фото StanSmay (≈268 фото власниці).
 *
 * - Завантажує лише власник (CRM «Медіа» або POST /api/crm/media): тільки картинки, до 8 МБ;
 *   сервер зменшує до 1600 px по довшій стороні (JPEG) + мініатюра 400 px. Байти — у Postgres
 *   (диск Railway тимчасовий). Те саме фото вдруге (sha256) — не дублюється.
 * - Прапорці: «для автопілота» (ContentService бере як картинку публікації замість намальованої картки)
 *   і «показувати на сайті» (лише такі віддає GET /api/public/media). Обидва за замовчуванням вимкнені.
 * - Файли: /media/lib/<id>.jpg і /media/lib/<id>_thumb.jpg. Схвалені (сайт або автопілот) — публічні;
 *   інші — лише з підписом ?k=… (CRM показує мініатюри всіх фото).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { isLayoutTag } from "../../../domain/feed-layout.js";
import type { MediaItem, PrismaClient } from "@prisma/client";
import { COLOR_UK } from "../../../domain/sales-playbook.js";

export const MEDIA_MAX_BYTES = 8 * 1024 * 1024;
export const MEDIA_MAX_SIDE = 1600;
export const MEDIA_THUMB_SIDE = 400;
const FORMATS = new Set(["jpeg", "png", "webp", "avif", "heif", "gif", "tiff"]);

export class MediaError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type MediaView = {
  id: string;
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  bytes: number;
  tags: string[];
  autopilot: boolean;
  site: boolean;
  usedCount: number;
  lastUsedAt: Date | null;
  originalName: string | null;
  createdBy: string;
  createdAt: Date;
};

export type PublicMedia = { id: string; url: string; thumb: string; width: number; height: number; thumbWidth: number; thumbHeight: number; alt: string };

export function normTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;#\n]/) : [];
  const out: string[] = [];
  for (const t of list) {
    const v = String(t ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 40);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= 20) break;
  }
  return out;
}

type MediaDeps = { prisma: PrismaClient; signKey: string; now?: () => Date };

const SELECT = {
  id: true, width: true, height: true, bytes: true, tags: true, autopilot: true, site: true,
  usedCount: true, lastUsedAt: true, originalName: true, createdBy: true, createdAt: true,
} as const;
type Row = Omit<MediaItem, "data" | "thumb" | "hash">;

export class MediaLibrary {
  constructor(private readonly d: MediaDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  /** Підпис для перегляду несхвалених фото в CRM (без токена в URL). */
  sign(id: bigint | string): string {
    return createHmac("sha256", `media:${this.d.signKey}`).update(String(id)).digest("base64url").slice(0, 22);
  }

  verify(id: bigint | string, k: string | undefined): boolean {
    if (!k) return false;
    const a = Buffer.from(this.sign(id));
    const b = Buffer.from(k);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  view(r: Row, signed = true): MediaView {
    const q = signed && !(r.site || r.autopilot) ? `?k=${this.sign(r.id)}` : "";
    return {
      id: String(r.id),
      url: `/media/lib/${r.id}.jpg${q}`,
      thumbUrl: `/media/lib/${r.id}_thumb.jpg${q}`,
      width: r.width,
      height: r.height,
      bytes: r.bytes,
      tags: r.tags,
      autopilot: r.autopilot,
      site: r.site,
      usedCount: r.usedCount,
      lastUsedAt: r.lastUsedAt,
      originalName: r.originalName,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    };
  }

  async upload(input: { data: Buffer; name?: string | null; tags?: unknown; autopilot?: boolean; site?: boolean; by: string }): Promise<{ item: MediaView; duplicate: boolean }> {
    if (!input.data?.length) throw new MediaError("Порожній файл");
    if (input.data.length > MEDIA_MAX_BYTES) throw new MediaError("Фото більше 8 МБ — зменшіть і спробуйте ще раз", 413);
    let meta: Metadata;
    try {
      meta = await sharp(input.data).metadata();
    } catch {
      throw new MediaError("Це не картинка (підходять JPG, PNG, WebP, HEIC)", 415);
    }
    if (!meta.format || !FORMATS.has(meta.format)) throw new MediaError("Це не картинка (підходять JPG, PNG, WebP, HEIC)", 415);
    const hash = createHash("sha256").update(input.data).digest("hex");
    const existing = await this.d.prisma.mediaItem.findUnique({ where: { hash }, select: SELECT });
    if (existing) return { item: this.view(existing), duplicate: true };
    const big = await sharp(input.data, { failOn: "none" })
      .rotate()
      .resize(MEDIA_MAX_SIDE, MEDIA_MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const thumb = await sharp(big.data).resize(MEDIA_THUMB_SIDE, MEDIA_THUMB_SIDE, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
    try {
      const row = await this.d.prisma.mediaItem.create({
        data: {
          data: big.data,
          thumb,
          width: big.info.width,
          height: big.info.height,
          bytes: big.data.length,
          hash,
          originalName: input.name ? String(input.name).slice(0, 200) : null,
          tags: normTags(input.tags),
          autopilot: input.autopilot === true,
          site: input.site === true,
          createdBy: input.by,
        },
        select: SELECT,
      });
      await this.audit("media.upload", row.id, { by: input.by, bytes: row.bytes, tags: row.tags });
      return { item: this.view(row), duplicate: false };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        const again = await this.d.prisma.mediaItem.findUnique({ where: { hash }, select: SELECT });
        if (again) return { item: this.view(again), duplicate: true };
      }
      throw e;
    }
  }

  async list(q: { tag?: string; autopilot?: boolean; site?: boolean; take?: number; before?: bigint } = {}) {
    const where = {
      ...(q.tag ? { tags: { has: q.tag.toLowerCase() } } : {}),
      ...(q.autopilot !== undefined ? { autopilot: q.autopilot } : {}),
      ...(q.site !== undefined ? { site: q.site } : {}),
      ...(q.before ? { id: { lt: q.before } } : {}),
    };
    const take = Math.min(Math.max(q.take ?? 120, 1), 300);
    const [rows, total, site, autopilot, tagRows] = await Promise.all([
      this.d.prisma.mediaItem.findMany({ where, select: SELECT, orderBy: { id: "desc" }, take }),
      this.d.prisma.mediaItem.count(),
      this.d.prisma.mediaItem.count({ where: { site: true } }),
      this.d.prisma.mediaItem.count({ where: { autopilot: true } }),
      this.d.prisma.$queryRaw<Array<{ tag: string; n: bigint }>>`SELECT unnest(tags) AS tag, COUNT(*) AS n FROM "MediaItem" GROUP BY 1 ORDER BY 2 DESC LIMIT 60`,
    ]);
    return {
      items: rows.map((r) => this.view(r)),
      counts: { total, site, autopilot },
      tags: tagRows.map((t) => ({ tag: t.tag, count: Number(t.n) })),
      next: rows.length === take ? String(rows[rows.length - 1]!.id) : null,
    };
  }

  async patch(id: bigint, patch: { tags?: unknown; autopilot?: boolean; site?: boolean }, actor: string): Promise<MediaView> {
    const before = await this.d.prisma.mediaItem.findUnique({ where: { id }, select: SELECT });
    if (!before) throw new MediaError("Фото не знайдено", 404);
    const row = await this.d.prisma.mediaItem.update({
      where: { id },
      data: {
        ...(patch.tags !== undefined ? { tags: normTags(patch.tags) } : {}),
        ...(patch.autopilot !== undefined ? { autopilot: patch.autopilot } : {}),
        ...(patch.site !== undefined ? { site: patch.site } : {}),
      },
      select: SELECT,
    });
    await this.audit("media.update", id, { by: actor, tags: row.tags, autopilot: row.autopilot, site: row.site });
    return this.view(row);
  }

  async remove(id: bigint, actor: string): Promise<void> {
    const r = await this.d.prisma.mediaItem.deleteMany({ where: { id } });
    if (!r.count) throw new MediaError("Фото не знайдено", 404);
    // Публікації, що брали це фото, лишаються (їхня картинка вже окремим файлом) — лише відв'язуємо.
    await this.d.prisma.contentPost.updateMany({ where: { mediaId: id }, data: { mediaId: null } }).catch(() => undefined);
    await this.audit("media.delete", id, { by: actor });
  }

  /** Для сайту: лише «показувати на сайті». tag=site (або порожньо) — усі такі; інший тег — ще й з цим тегом. */
  async publicList(tag?: string | null, limit = 24): Promise<PublicMedia[]> {
    const t = (tag ?? "").trim().toLowerCase();
    const rows = await this.d.prisma.mediaItem.findMany({
      where: { site: true, ...(t && t !== "site" ? { tags: { has: t } } : {}) },
      select: { id: true, width: true, height: true, tags: true },
      orderBy: { id: "desc" },
      take: Math.min(Math.max(limit, 1), 60),
    });
    return rows.map((r) => {
      const ratio = r.height / Math.max(1, r.width);
      return {
        id: String(r.id),
        url: `/media/lib/${r.id}.jpg`,
        thumb: `/media/lib/${r.id}_thumb.jpg`,
        width: r.width,
        height: r.height,
        thumbWidth: ratio >= 1 ? Math.round(MEDIA_THUMB_SIDE / ratio) : MEDIA_THUMB_SIDE,
        thumbHeight: ratio >= 1 ? MEDIA_THUMB_SIDE : Math.round(MEDIA_THUMB_SIDE * ratio),
        alt: altText(r.tags),
      };
    });
  }

  /** Байти для /media/lib/:id(.jpg|_thumb.jpg). null — немає або не схвалене без підпису. */
  async file(id: bigint, thumb: boolean, k?: string): Promise<Buffer | null> {
    const r = await this.d.prisma.mediaItem.findUnique({
      where: { id },
      select: { site: true, autopilot: true, ...(thumb ? { thumb: true } : { data: true }) },
    });
    if (!r) return null;
    if (!r.site && !r.autopilot && !this.verify(id, k)) return null;
    const buf = (thumb ? (r as { thumb?: Uint8Array }).thumb : (r as { data?: Uint8Array }).data) ?? null;
    return buf ? Buffer.from(buf) : null;
  }

  async bytes(id: bigint): Promise<Buffer | null> {
    const r = await this.d.prisma.mediaItem.findUnique({ where: { id }, select: { data: true } });
    return r ? Buffer.from(r.data) : null;
  }

  /**
   * Фото для автопілота: лише те, що точно про цей товар (див. photoMatchesProduct) — серед них те, що ще
   * не виходило або виходило найдавніше (nextPhoto). Немає такого — null. Випадкове фото іншого товару
   * під текстом про цей не беремо ніколи.
   */
  async pickForAutopilot(p: { sku?: string | null; model?: string | null; volume?: string | null; color?: string | null; name?: string | null } | null, random = Math.random): Promise<{ id: bigint; data: Buffer } | null> {
    if (!p) return null;
    const rows = await this.d.prisma.mediaItem.findMany({ where: { autopilot: true }, select: { id: true, tags: true, usedCount: true, lastUsedAt: true }, take: 1000 });
    const best = nextPhoto(rows.filter((r) => photoMatchesProduct(r.tags, p)), random);
    if (!best) return null;
    const data = await this.bytes(best.id);
    return data ? { id: best.id, data } : null;
  }

  /** Артикули товарів, для яких є хоч одне фото «для автопілота», що точно про цей товар. */
  async skusWithPhoto(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<Set<string>> {
    return new Set((await this.photoFreshness(products)).keys());
  }

  /**
   * Для кожного товару, що має фото «для автопілота»: коли востаннє брали те фото, яке автопілот візьме
   * наступним (null — ще жодного разу). ContentService за цим обходить товари, чиє фото щойно виходило.
   */
  async photoFreshness(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<Map<string, Date | null>> {
    const rows = await this.d.prisma.mediaItem.findMany({ where: { autopilot: true }, select: { id: true, tags: true, usedCount: true, lastUsedAt: true }, take: 1000 });
    const out = new Map<string, Date | null>();
    for (const p of products) {
      const next = nextPhoto(rows.filter((r) => photoMatchesProduct(r.tags, p)), () => 0);
      if (next) out.set(p.sku, next.lastUsedAt);
    }
    return out;
  }

  /** Усі фото «для автопілота» і артикули, до яких кожне підходить (розкладка стрічки, domain/feed-layout.ts). */
  async autopilotPhotos(products: readonly { sku: string; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }[]): Promise<{ id: bigint; tags: string[]; lastUsedAt: Date | null; skus: string[] }[]> {
    const rows = await this.d.prisma.mediaItem.findMany({ where: { autopilot: true }, select: { id: true, tags: true, lastUsedAt: true }, take: 1000 });
    return rows.map((r) => ({ ...r, skus: products.filter((p) => photoMatchesProduct(r.tags, p)).map((p) => p.sku) }));
  }

  async tagsOf(ids: readonly bigint[]): Promise<Map<string, string[]>> {
    const rows = ids.length ? await this.d.prisma.mediaItem.findMany({ where: { id: { in: [...ids] } }, select: { id: true, tags: true } }) : [];
    return new Map(rows.map((r) => [String(r.id), r.tags]));
  }

  async markUsed(id: bigint): Promise<void> {
    await this.d.prisma.mediaItem.update({ where: { id }, data: { usedCount: { increment: 1 }, lastUsedAt: this.now() } }).catch(() => undefined);
  }

  private async audit(action: string, id: bigint, after: Record<string, unknown>): Promise<void> {
    await this.d.prisma.auditLog.create({ data: { action, entityType: "MediaItem", entityId: id, after: after as object } }).catch(() => undefined);
  }
}

export function productTags(p: { sku?: string | null; model?: string | null; volume?: string | null; color?: string | null; name?: string | null } | null): Set<string> {
  const out = new Set<string>();
  if (!p) return out;
  const add = (v: string | null | undefined) => {
    const t = (v ?? "").trim().toLowerCase();
    if (t) out.add(t);
  };
  add(p.sku);
  add(p.model);
  add(p.volume);
  add(p.color);
  for (const w of `${p.model ?? ""} ${p.name ?? ""}`.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 4 || /^\d+oz$/.test(w)) add(w);
  // Колір англійською (Rose) → основи українських назв (рожев…), щоб тег «рожевий» теж збігся.
  const color = (p.color ?? "").toLowerCase();
  if (color) for (const [stem, ens] of Object.entries(COLOR_UK)) if (ens.some((e) => color.includes(e))) add(stem.replace("_", "'"));
  return out;
}

/** Слова назви, які є в усіх товарів — за ними товар не впізнати. */
const GENERIC = new Set(["stanley", "стенлі", "original", "оригінал", "оригінальний", "термокухоль", "термос", "кухоль", "tumbler", "cup", "with", "handle"]);
const VOLUME = /^\d+(?:[.,]\d+)?\s*(?:oz|мл|ml|л|l)$/i;
/** Об'єм усередині фрази: «quencher 40oz cream», «протур 0.9 л». Артикул «q40-cream» — не об'єм. */
const VOLUME_IN_PHRASE = /(?<![\p{L}\p{N}.,-])\d+(?:[.,]\d+)?\s*(?:oz|мл|ml|л|l)(?![\p{L}\p{N}-])/giu;

type PhotoRow = { id: bigint; usedCount: number; lastUsedAt: Date | null };

/**
 * Яке з підходящих фото брати наступним: спершу те, що ще не виходило, далі — те, що виходило найдавніше
 * (щоб одне фото не повторювалось, поки є інші). За рівних умов — рідше використане, потім випадково.
 */
export function nextPhoto<T extends PhotoRow>(fit: readonly T[], random: () => number = Math.random): T | null {
  if (!fit.length) return null;
  const at = (r: PhotoRow) => r.lastUsedAt?.getTime() ?? 0;
  const keyed = fit.map((r) => ({ r, tie: random() }));
  keyed.sort((a, b) => at(a.r) - at(b.r) || a.r.usedCount - b.r.usedCount || a.tie - b.tie);
  return keyed[0]!.r;
}

/**
 * Фото точно про цей товар? Так, якщо в тегах є артикул; інакше — збігається модель (слово з назви
 * моделі), і об'єм, і колір (англ. чи укр.), коли вони в товару є. Тег іншого об'єму чи фото без тегу
 * кольору для кольорового товару — не підходить.
 */
export function photoMatchesProduct(tags: readonly string[], p: { sku?: string | null; model?: string | null; volume?: string | null; color?: string | null; name?: string | null }): boolean {
  const whole = tags.map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!whole.length) return false;
  // 22.12.2026: підпис однією фразою без ком («quencher 40oz cream») — це один тег; розбираємо його й на слова.
  const t = [...new Set([...whole, ...whole.flatMap((x) => x.split(/\s+/))])];
  if (p.sku && t.includes(p.sku.trim().toLowerCase())) return true;
  const hit = (w: string) => t.some((x) => x === w || (w.length >= 4 && x.startsWith(w)));
  const words = `${p.model || p.name || ""}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !GENERIC.has(w));
  if (!words.length || !words.some(hit)) return false;
  const vol = (p.volume ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const photoVols = [
    ...whole.map((x) => x.replace(/\s+/g, "")).filter((x) => VOLUME.test(x)),
    ...whole.flatMap((x) => [...x.matchAll(VOLUME_IN_PHRASE)].map((m) => m[0].replace(/\s+/g, ""))),
  ];
  if (vol && photoVols.length && !photoVols.includes(vol)) return false;
  const color = (p.color ?? "").trim().toLowerCase();
  if (color) {
    const want = [...productTags({ color: p.color })];
    if (!want.some(hit)) return false;
  }
  return true;
}

function altText(tags: string[]): string {
  const t = tags.filter((x) => !["site", "сайт", "автопілот", "autopilot"].includes(x) && !isLayoutTag(x)).slice(0, 3).join(", ");
  return t ? `Stanley від StanSmay — ${t}` : "Справжнє фото Stanley від StanSmay";
}
