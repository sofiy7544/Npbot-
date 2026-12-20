/** Українська форма слова за числом: 1, 21 → one; 2–4, 22–24 → few; 0, 5–20, 11–14 → many. */
export function pluralUk(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(Math.trunc(n)) % 100;
  const b = a % 10;
  if (a >= 11 && a <= 14) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}
