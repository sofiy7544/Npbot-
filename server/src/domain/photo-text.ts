/**
 * Текст на живому фото (28.12.2026, власник: «як чіпляє оформлення і контент» → «Так, роби»): фраза, ціна й дія
 * на кожній сторіс, у стрічці — на кожному третьому пості. Чиста логіка, без I/O; малює infrastructure/media/ContentRenderer.
 *
 * Підказка — необов'язковий тег фото: «текст:верх», «текст:низ» (куди ставити фразу) або «текст:ні» (фото без тексту).
 */
import { colorUk } from "./product-labels.js";
import { thermoSpec } from "./product-specs.js";

export type TextPlace = "top" | "bottom";

const TAG = /^(?:текст|text)\s*:\s*(верх|низ|ні|top|bottom|no)$/iu;
const PLACE: Record<string, TextPlace | "none"> = { верх: "top", top: "top", низ: "bottom", bottom: "bottom", ні: "none", no: "none" };

/** Тег «текст:…»; null — тегу немає, місце обираємо самі. */
export function textPlaceOf(tags: readonly string[]): TextPlace | "none" | null {
  for (const t of tags) {
    const m = TAG.exec(t.trim());
    if (m) return PLACE[m[1]!.toLowerCase()] ?? null;
  }
  return null;
}

/** Скільки постів стрічки поспіль лишаємо чистими між постами з текстом (разом — кожен третій). */
const CLEAN_BETWEEN = 2;

/** Чи ставити текст: сторіс — завжди, пост — коли двоє сусідів з кожного боку без тексту. «текст:ні» — ніколи. */
export function wantsText(kind: "STORY" | "POST", at: Date, posts: readonly { at: Date; text: boolean }[], tags: readonly string[]): boolean {
  if (textPlaceOf(tags) === "none") return false;
  if (kind === "STORY") return true;
  const t = at.getTime();
  const before = posts.filter((p) => p.at.getTime() <= t).sort((a, b) => b.at.getTime() - a.at.getTime());
  const after = posts.filter((p) => p.at.getTime() > t).sort((a, b) => a.at.getTime() - b.at.getTime());
  return ![before, after].some((side) => side.slice(0, CLEAN_BETWEEN).some((p) => p.text));
}

/** Назва файлу картинки пам'ятає, чи є на ній текст: після перезапуску сервера її малюють знову такою самою. */
export const imagePrefix = (kind: "STORY" | "POST", text: boolean): string => `${text ? "t" : "c"}-${kind.toLowerCase()}`;
export const hasPhotoText = (imageFile: string | null | undefined): boolean => /^t-(?:story|post)-/.test(imageFile ?? "");

type TextProduct = { name: string; model: string; volume: string; color: string | null };

/**
 * Рядки поруч із ціною: що це і що зробити. Сторіс виходить і в Instagram, і у Facebook, тому «напишіть нам», а не «в Direct».
 */
export function photoTextLines(kind: "STORY" | "POST", p: TextProduct): string[] {
  const what = [p.model.replace(/\s+(?:H2\.0|FlowState)\b/giu, "").trim() || p.name, p.volume.trim()].filter(Boolean).join(" ");
  if (kind === "POST") return [what];
  const color = p.color ? colorUk(p.color) : null;
  return [what, color ? `Напишіть нам «${color.toLowerCase()}»` : "Напишіть нам, оформимо"];
}

const WARM = /(тепл|гаряч)/iu;
const COLD = /(холод|лід|льод|льоду|крижан)/iu;

/**
 * Обіцянка про час на картинці чи в підписі більша, ніж тримає ця модель? Ловимо і «15 годин», і «О 8:00 налили… о 20:00 ще теплий».
 * Без відомих годин моделі будь-який такий проміжок — проблема: перевірити його нічим.
 */
export function timeClaimProblem(text: string, p: Parameters<typeof thermoSpec>[0]): string | null {
  const warm = WARM.test(text);
  const cold = COLD.test(text);
  const spec = thermoSpec(p);
  const clock = [...text.matchAll(/(?<!\d)([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d)/gu)].map((m) => Number(m[1]) + Number(m[2]) / 60);
  if (clock.length >= 2) {
    const span = (clock.at(-1)! - clock[0]! + 24) % 24;
    const limit = !spec ? 0 : cold && !warm ? spec.cold : spec.warm;
    if (span > limit) return `проміжок ${span} год більший, ніж тримає модель (${limit} год)`;
  }
  if (!spec) return null;
  for (const part of text.split(/[.!?\n,;·]/u)) {
    const limit = WARM.test(part) ? spec.warm : COLD.test(part) ? spec.cold : null;
    if (limit === null) continue;
    for (const m of part.matchAll(/(\d+)\s*(?:год|h\b)/giu)) if (Number(m[1]) > limit) return `«${m[0]}» більше, ніж тримає модель (${limit} год)`;
  }
  return null;
}

/** Фраза чи перший рядок підпису — це назва товару, а не гачок («Stanley Quencher 40oz у кольорі…»). */
export function nameInsteadOfHook(text: string): boolean {
  const first = text.trim().split("\n")[0]!.replace(/^[^\p{L}\p{N}]+/u, "");
  return /^(?:(?:оригінальн\p{L}*|новинка|культов\p{L}*|легендарн\p{L}*)[\s:!—–-]+)*(?:термо\p{L}+\s+)?(?:stanley|quencher|protour|pro\s*tour)(?![\p{L}\p{N}])/iu.test(first) || /^\d+\s*(?:oz|мл|л)(?!\p{L})/iu.test(first);
}
