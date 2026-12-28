/**
 * Картинки для сторіс (1080×1920) і постів (1080×1350): фото товару на фірмовому тлі,
 * заголовок, ціна (закреслена стара — лише підтверджена власником), «Нова Пошта · відправка 1–2 дні».
 * Підпис унизу — під канал (cardFooter з domain/product-specs.ts): Instagram/Facebook — «Пишіть в Direct →»,
 * Threads — «stanleybrand.com.ua · @StanSmayBot».
 *
 * Текст малюється через SVG (librsvg у sharp) шрифтом DejaVu Sans — у Docker-образі він
 * ставиться пакетом font-dejavu (див. Dockerfile), підтримує кирилицю.
 */
import sharp, { type OverlayOptions } from "sharp";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("content.render");

export type CardInput = {
  kind: "STORY" | "POST";
  headline: string;
  subline: string;
  price: number;
  /** Лише підтверджена власником (shownOldPrice), інакше null. */
  oldPrice: number | null;
  photo: Buffer | null;
  /** Заклик унизу картки; за замовчуванням — «Пишіть в Direct →». */
  footer?: string;
};

export const CARD_SIZE = { STORY: { w: 1080, h: 1920 }, POST: { w: 1080, h: 1350 } } as const;

const C = {
  bg1: "#0c1410",
  bg2: "#1c2a21",
  accent: "#7cc576",
  cream: "#f4efe3",
  muted: "#a9b5a8",
  card: "#efe9dc",
};
const FONT = "DejaVu Sans, Arial, sans-serif";

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** Перенесення рядків за приблизною шириною символу (DejaVu Bold ≈ 0.6 em). */
export function wrap(text: string, fontSize: number, maxWidth: number, maxLines: number, charEm = 0.6): string[] {
  const perLine = Math.max(4, Math.floor(maxWidth / (fontSize * charEm)));
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= perLine) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = w.length > perLine ? `${w.slice(0, perLine - 1)}…` : w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1]!.replace(/[.,;:!?…]*$/, "").slice(0, perLine - 1)}…`;
    return kept;
  }
  return lines;
}

const uah = (n: number) => `${n.toLocaleString("uk-UA").replace(/ /g, " ")} ₴`;

export async function renderCard(input: CardInput): Promise<Buffer> {
  const { w, h } = CARD_SIZE[input.kind];
  const story = input.kind === "STORY";
  const pad = 80;

  // Геометрія: зона фото й зона тексту.
  const photoBox = story ? { x: 90, y: 230, w: 900, h: 900 } : { x: 140, y: 140, w: 800, h: 660 };
  const textTop = photoBox.y + photoBox.h + (story ? 110 : 80);

  const hSize = story ? 84 : 66;
  const headline = wrap(input.headline, hSize, w - pad * 2, 2, 0.68);
  const sSize = story ? 42 : 36;
  const subline = input.subline ? wrap(input.subline, sSize, w - pad * 2, story ? 2 : 1, 0.55) : [];
  const priceSize = story ? 96 : 76;

  let y = textTop;
  const lines: string[] = [];
  for (const l of headline) {
    lines.push(`<text x="${pad}" y="${y}" font-family="${FONT}" font-weight="700" font-size="${hSize}" fill="${C.cream}">${xml(l)}</text>`);
    y += Math.round(hSize * 1.15);
  }
  y += 6;
  for (const l of subline) {
    lines.push(`<text x="${pad}" y="${y}" font-family="${FONT}" font-size="${sSize}" fill="${C.muted}">${xml(l)}</text>`);
    y += Math.round(sSize * 1.3);
  }
  y += story ? 70 : 50;
  const price = uah(input.price);
  lines.push(`<text x="${pad}" y="${y}" font-family="${FONT}" font-weight="700" font-size="${priceSize}" fill="${C.accent}">${xml(price)}</text>`);
  if (input.oldPrice && input.oldPrice > input.price) {
    const ox = pad + Math.round(price.length * priceSize * 0.64) + 30;
    const old = uah(input.oldPrice);
    const os = Math.round(priceSize * 0.52);
    const ow = Math.round(old.length * os * 0.58);
    lines.push(
      `<text x="${ox}" y="${y}" font-family="${FONT}" font-size="${os}" fill="${C.muted}">${xml(old)}</text>`,
      `<line x1="${ox - 4}" y1="${y - os * 0.35}" x2="${ox + ow}" y2="${y - os * 0.35}" stroke="${C.muted}" stroke-width="4"/>`,
    );
  }

  const footY = h - (story ? 110 : 60);
  const footer = input.footer || "Пишіть в Direct →";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.bg2}"/><stop offset="1" stop-color="${C.bg1}"/></linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.45" r="0.6"><stop offset="0" stop-color="${C.card}"/><stop offset="1" stop-color="#d8d0bf"/></radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect x="0" y="0" width="${w}" height="12" fill="${C.accent}"/>
  <text x="${pad}" y="${story ? 170 : 100}" font-family="${FONT}" font-weight="700" font-size="${story ? 40 : 32}" letter-spacing="6" fill="${C.cream}">STANLEY</text>
  <text x="${w - pad}" y="${story ? 170 : 100}" text-anchor="end" font-family="${FONT}" font-size="${story ? 30 : 26}" fill="${C.accent}">оригінал · stanleybrand.com.ua</text>
  <rect x="${photoBox.x}" y="${photoBox.y}" width="${photoBox.w}" height="${photoBox.h}" rx="48" fill="url(#glow)"/>
  ${lines.join("\n  ")}
  ${story
    ? `<text x="${w / 2}" y="${footY - 120}" text-anchor="middle" font-family="${FONT}" font-size="34" fill="${C.cream}">Нова Пошта · відправка 1–2 дні</text>
  <rect x="${w / 2 - 300}" y="${footY - 70}" width="600" height="100" rx="50" fill="${C.accent}"/>
  <text x="${w / 2}" y="${footY - 6}" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="40" fill="${C.bg1}">${xml(footer)}</text>`
    : `<rect x="${pad}" y="${footY - 44}" width="${w - pad * 2}" height="2" fill="#2f3d33"/>
  <text x="${pad}" y="${footY}" font-family="${FONT}" font-size="${footer.length > 24 ? 24 : 28}" fill="${C.cream}">${footer.length > 24 ? "Нова Пошта · 1–2 дні" : "Нова Пошта · відправка 1–2 дні"}</text>
  <text x="${w - pad}" y="${footY}" text-anchor="end" font-family="${FONT}" font-weight="700" font-size="${footer.length > 24 ? 24 : 28}" fill="${C.accent}">${xml(footer)}</text>`}
</svg>`;

  const layers: OverlayOptions[] = [];
  if (input.photo) {
    try {
      const inner = { w: photoBox.w - 80, h: photoBox.h - 80 };
      const img = await sharp(input.photo)
        .resize(inner.w, inner.h, { fit: "inside", withoutEnlargement: false })
        .png()
        .toBuffer({ resolveWithObject: true });
      layers.push({
        input: img.data,
        left: photoBox.x + Math.round((photoBox.w - img.info.width) / 2),
        top: photoBox.y + Math.round((photoBox.h - img.info.height) / 2),
      });
    } catch (e) {
      log.warn({ err: String(e) }, "content.photo_unreadable");
    }
  }
  return sharp(Buffer.from(svg)).composite(layers).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
}

/**
 * Етап 10: справжнє фото з медіатеки як картинка публікації — без тексту поверх (нічого не стверджуємо),
 * лише обрізка під формат (сторіс 9:16, пост 4:5).
 */
const CROP_POSITION = { top: "north", center: "centre", bottom: "south" } as const;

export async function photoCard(kind: "STORY" | "POST", photo: Buffer, crop: "top" | "center" | "bottom" | null = null): Promise<Buffer> {
  const { w, h } = CARD_SIZE[kind];
  return sharp(photo).rotate().resize(w, h, { fit: "cover", position: crop && kind === "POST" ? CROP_POSITION[crop] : "attention" }).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
}

// ── Файли картинок ──────────────────────────────────────────

/** server/ — однаково з src/ (tsx) і dist/ (node). */
const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export class MediaStore {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = resolve(SERVER_ROOT, dir);
  }

  static isSafeName(name: string): boolean {
    return /^[a-z0-9-]{4,80}\.jpg$/.test(name);
  }

  async save(prefix: string, data: Buffer): Promise<string> {
    await mkdir(this.dir, { recursive: true });
    const name = `${prefix}-${randomBytes(6).toString("hex")}.jpg`;
    await writeFile(join(this.dir, name), data);
    return name;
  }

  /** Записати під наперед відомим ім'ям — щоб відновлена картинка жила за тим самим посиланням. */
  async saveAs(name: string, data: Buffer): Promise<string> {
    if (!MediaStore.isSafeName(name)) throw new Error("unsafe media name");
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, name), data);
    return name;
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  async exists(name: string | null | undefined): Promise<boolean> {
    if (!name || !MediaStore.isSafeName(name)) return false;
    return stat(this.path(name)).then((s) => s.isFile(), () => false);
  }

  async read(name: string): Promise<Buffer | null> {
    if (!MediaStore.isSafeName(name)) return null;
    return readFile(this.path(name)).catch(() => null);
  }

  async remove(name: string | null | undefined): Promise<void> {
    if (name && MediaStore.isSafeName(name)) await unlink(this.path(name)).catch(() => undefined);
  }
}

/**
 * Фото товару: абсолютний URL — завантажуємо; відносний (img/…) — спершу з локальної копії сайту
 * (docs/, якщо сервер запущено з репозиторію), інакше з адреси сайту.
 */
export function makePhotoLoader(siteBase: () => string, fetchImpl: typeof fetch = fetch) {
  const localRoots = [resolve(SERVER_ROOT, "../docs"), resolve(SERVER_ROOT, "public")];
  return async (imageUrl: string | null): Promise<Buffer | null> => {
    if (!imageUrl) return null;
    try {
      if (/^https?:\/\//i.test(imageUrl)) return await download(imageUrl, fetchImpl);
      const rel = imageUrl.replace(/^\/+/, "");
      if (rel.includes("..")) return null;
      for (const root of localRoots) {
        const buf = await readFile(join(root, rel)).catch(() => null);
        if (buf) return buf;
      }
      const base = siteBase();
      return base ? await download(new URL(rel, base).href, fetchImpl) : null;
    } catch (e) {
      log.warn({ imageUrl, err: String(e) }, "content.photo_download_failed");
      return null;
    }
  };
}

async function download(url: string, fetchImpl: typeof fetch): Promise<Buffer | null> {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}
