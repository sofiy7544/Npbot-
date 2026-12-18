/**
 * Схожість текстів і мова — чисті функції для антиповторів (Threads-коментарі, автопілот постів, якість контенту).
 * Перенесено з application/use-cases/threads/observer-rules.ts (18.12.2026), щоб domain/ не залежав від application/.
 */

/** Скільки останніх текстів порівнюємо і з якої схожості (триграми, 0..1) вважаємо повтором. */
export const DUP_WINDOW = 200;
export const DUP_THRESHOLD = 0.6;

/** Нижній регістр, один вид апострофа, одинарні пробіли. */
export const normText = (s: string) => s.toLowerCase().replace(/[’'`]/g, "'").replace(/\s+/g, " ").trim();

export function detectLang(text: string): "uk" | "ru" | "en" {
  if (/[ґєії]/i.test(text)) return "uk";
  if (/[ыэъё]/i.test(text)) return "ru";
  if (/[а-я]/i.test(text)) return "uk";
  return "en";
}

function trigrams(s: string): Set<string> {
  const t = ` ${normText(s).replace(/[^\p{L}\p{N} ]/gu, "")} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

/** Схожість Жаккара за триграмами, 0..1. */
export function similarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Майже повтор (схожість триграм ≥ 0.6) з будь-яким із останніх 200 текстів. */
export function nearDuplicate(text: string, previous: string[], threshold = DUP_THRESHOLD): boolean {
  return previous.slice(0, DUP_WINDOW).some((p) => similarity(text, p) >= threshold);
}
