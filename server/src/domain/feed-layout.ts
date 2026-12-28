/**
 * Розкладка стрічки (28.12.2026, власник: «щоб усі фото лягли акуратно»): яке живе фото автопілот ставить
 * у наступну публікацію, щоб сусіди в сітці Instagram не були схожі. Чиста логіка, без I/O.
 *
 * Підказки — звичайні теги фото в медіатеці (необов'язкові; без них усе працює, як раніше):
 *   «сцена:крісло»  — кадри однієї зйомки / двійники: у стрічці тримаємо їх якнайдалі одне від одного;
 *   «лише сторіс»   — фото не для стрічки (погано ріжеться до 4:5);
 *   «кадр:низ»      — яку частину вертикального фото лишити в пості (верх | центр | низ);
 *   «текст:верх»    — куди ставити фразу на фото (верх | низ | ні), див. photo-text.ts.
 */
import { textPlaceOf } from "./photo-text.js";

export type Crop = "top" | "center" | "bottom";

const DAY_MS = 86_400_000;
const SCENE = /^(?:сцена|scene)\s*:\s*(.+)$/iu;
const CROP = /^(?:кадр|crop)\s*:\s*(верх|центр|низ|top|center|bottom)$/iu;
const CROP_OF: Record<string, Crop> = { верх: "top", top: "top", центр: "center", center: "center", низ: "bottom", bottom: "bottom" };

const first = (tags: readonly string[], re: RegExp): string | null => {
  for (const t of tags) {
    const m = re.exec(t.trim());
    if (m) return m[1]!.trim().toLowerCase();
  }
  return null;
};

export const sceneOf = (tags: readonly string[]): string | null => first(tags, SCENE);
export const cropOf = (tags: readonly string[]): Crop | null => CROP_OF[first(tags, CROP) ?? ""] ?? null;
export const storiesOnly = (tags: readonly string[]): boolean => tags.some((t) => /^(?:лише|тільки)\s+сторіс$|^stories[ -]only$/iu.test(t.trim()));
/** Службовий тег розкладки — не показуємо в описах фото. */
export const isLayoutTag = (tag: string): boolean => sceneOf([tag]) !== null || cropOf([tag]) !== null || storiesOnly([tag]) || textPlaceOf([tag]) !== null;

export type LayoutPhoto = { id: bigint; tags: readonly string[]; lastUsedAt: Date | null; color: string | null };
/** Вже опублікована або запланована публікація Instagram / Facebook. */
export type LayoutPost = { kind: "STORY" | "POST"; at: Date; scene: string | null; color: string | null };

/** Без тегу сцени кожне фото — сама собі сцена. */
export const sceneKey = (id: bigint, tags: readonly string[]): string => sceneOf(tags) ?? `#${id}`;

/** Скільки сусідніх постів перевіряємо на схожу сцену (≈ 4 ряди сітки по 3). */
const SCENE_WINDOW = 12;
/** Той самий колір: сусід у ряду, через один, рівно над / під (сітка по 3). */
const COLOR_COST = [30, 10, 20];

const same = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Найкраще фото для публікації о `at`. Правила розкладки — побажання, а не заборони: якщо є хоч одне фото, що
 * «відпочило» restDays, публікація буде. null — таких фото немає. Для стрічки «лише сторіс» не беремо ніколи.
 */
export function chooseLayoutPhoto<T extends LayoutPhoto>(
  photos: readonly T[],
  v: { kind: "STORY" | "POST"; at: Date; now: Date; restDays: number; posts: readonly LayoutPost[] },
  random: () => number = Math.random,
): T | null {
  const restFrom = v.now.getTime() - v.restDays * DAY_MS;
  const rested = photos.filter((p) => !p.lastUsedAt || p.lastUsedAt.getTime() <= restFrom);
  const fit = v.kind === "POST" ? rested.filter((p) => !storiesOnly(p.tags)) : rested;
  if (!fit.length) return null;

  const t = v.at.getTime();
  const near = (kind: "STORY" | "POST") => {
    const list = v.posts.filter((p) => p.kind === kind);
    return {
      before: list.filter((p) => p.at.getTime() <= t).sort((a, b) => b.at.getTime() - a.at.getTime()),
      after: list.filter((p) => p.at.getTime() > t).sort((a, b) => a.at.getTime() - b.at.getTime()),
    };
  };
  const feed = near("POST");
  const stories = near("STORY");
  // Скільки ще є фото для стрічки в кожній сцені: єдине фото сцени бережемо для стрічки, не для сторіс.
  const left = new Map<string, number>();
  for (const p of rested) if (!storiesOnly(p.tags)) left.set(sceneKey(p.id, p.tags), (left.get(sceneKey(p.id, p.tags)) ?? 0) + 1);

  const cost = (p: T): number => {
    const scene = sceneKey(p.id, p.tags);
    let c = p.lastUsedAt ? 5 : 0;
    if (v.kind === "POST") {
      for (const side of [feed.before, feed.after]) {
        const i = side.slice(0, SCENE_WINDOW).findIndex((x) => x.scene === scene);
        if (i >= 0) c += 200 - i * 10;
        COLOR_COST.forEach((w, k) => {
          if (same(side[k]?.color ?? null, p.color)) c += w;
        });
      }
      return c;
    }
    if (!storiesOnly(p.tags)) c += (left.get(scene) ?? 0) <= 1 ? 40 : 10;
    for (const side of [stories.before, stories.after]) {
      const i = side.slice(0, 5).findIndex((x) => x.scene === scene);
      if (i >= 0) c += 60 - i * 10;
      if (same(side[0]?.color ?? null, p.color)) c += 15;
    }
    // Сторіс поруч із таким самим постом у стрічці — теж повтор для підписника.
    if ([...feed.before, ...feed.after].some((x) => x.scene === scene && Math.abs(x.at.getTime() - t) < 3 * DAY_MS)) c += 30;
    return c;
  };
  return fit.map((p) => ({ p, c: cost(p), age: p.lastUsedAt?.getTime() ?? 0, tie: random() })).sort((a, b) => a.c - b.c || a.age - b.age || a.tie - b.tie)[0]!.p;
}
