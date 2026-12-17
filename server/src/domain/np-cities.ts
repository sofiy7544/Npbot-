/**
 * Пошук міста Нової Пошти для форми замовлення (сайт, /go/, Telegram-магазин) — чисті функції.
 *
 * 18.12.2026: НП шукає міста за алфавітом, тож на «Ки» клієнт бачив «Кибляри, Кивачівка…», а не Київ,
 * на «Од» — не Одесу, на «Жит» Житомир був шостим. Тепер увесь довідник (≈11 тис.) у пам'яті сервера,
 * а порядок такий: точний збіг → початок назви → початок слова («Церква» → Біла Церква) → будь-де;
 * усередині — спершу великі міста, далі міста, смт, селища, села.
 */

export type CityEntry = {
  ref: string;
  description: string;
  descriptionRu: string;
  area: string;
  areaRef: string;
  /** «місто» | «селище міського типу» | «селище» | «село» … (SettlementTypeDescription). */
  type: string;
};

/** Великі міста — першими серед збігів (≈ за кількістю населення). */
const BIG = [
  "Київ", "Харків", "Одеса", "Дніпро", "Львів", "Запоріжжя", "Кривий Ріг", "Миколаїв", "Вінниця", "Полтава",
  "Чернігів", "Черкаси", "Хмельницький", "Житомир", "Суми", "Рівне", "Івано-Франківськ", "Херсон", "Тернопіль",
  "Луцьк", "Біла Церква", "Кременчук", "Кропивницький", "Ужгород", "Чернівці", "Кам'янське", "Бровари",
  "Мукачево", "Ірпінь", "Буча", "Бориспіль", "Умань", "Кам'янець-Подільський", "Дрогобич", "Бердичів", "Ніжин",
  "Олександрія", "Павлоград", "Нікополь", "Коломия", "Ковель", "Стрий", "Вишневе", "Фастів", "Обухів",
  "Краматорськ", "Слов'янськ", "Ізмаїл", "Чорноморськ", "Конотоп", "Шостка", "Охтирка", "Хуст", "Самбір",
  "Новоград-Волинський", "Звягель", "Мелітополь", "Нова Каховка", "Енергодар", "Лубни", "Прилуки",
  "Васильків", "Вишгород", "Боярка", "Українка", "Славутич", "Шептицький", "Червоноград", "Трускавець",
];
const BIG_RANK = new Map(BIG.map((n, i) => [norm(n), i]));

const TYPE_RANK: Record<string, number> = { "місто": 0, "селище міського типу": 1, "селище": 2, "село": 3 };

/** Для порівняння: малі літери, один вид апострофа, без зайвих пробілів. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ʼ’‘`´]/g, "'")
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim();
}

/** Назва без уточнення в дужках: «Кам'янське (Дніпропетровська обл)» → «кам'янське». */
const base = (s: string) => norm(s.replace(/\s*\(.*$/, ""));

type Prepared = { c: CityEntry; names: string[]; bases: string[]; words: string[]; k: number; b: number };
/** Нормалізовані назви рахуємо один раз на довідник (а не на кожне натискання клавіші). */
const PREPARED = new WeakMap<readonly CityEntry[], Prepared[]>();
function prepare(all: readonly CityEntry[]): Prepared[] {
  let p = PREPARED.get(all);
  if (!p) {
    p = all.map((c) => {
      const bases = [base(c.description), base(c.descriptionRu)];
      const k = TYPE_RANK[c.type] ?? 4;
      return {
        c,
        names: [norm(c.description), norm(c.descriptionRu)],
        bases,
        words: bases.flatMap((n) => n.split(/[\s-]+/)),
        k,
        b: k === 0 ? (BIG_RANK.get(bases[0]!) ?? 999) : 999,
      };
    });
    PREPARED.set(all, p);
  }
  return p;
}

/** 0 — точний збіг, 1 — початок назви, 2 — початок слова, 3 — будь-де в назві (без уточнення в дужках). */
function tier(x: Prepared, q: string): number {
  if (x.bases.includes(q) || x.names.includes(q)) return 0;
  if (x.names.some((n) => n.startsWith(q))) return 1;
  if (x.words.some((w) => w.startsWith(q))) return 2;
  if (x.bases.some((n) => n.includes(q))) return 3;
  return -1;
}

export function rankCities(all: readonly CityEntry[], query: string, limit = 10): CityEntry[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const hits: Array<Prepared & { t: number }> = [];
  for (const x of prepare(all)) {
    const t = tier(x, q);
    if (t >= 0) hits.push({ ...x, t });
  }
  // Велике місто, назва якого починається з запиту, — вище за все («Біла» → Біла Церква, а потім село Біла).
  const first = (h: { t: number; b: number }) => (h.b < 999 && h.t <= 1 ? -1 : h.t);
  hits.sort((x, y) => first(x) - first(y) || x.b - y.b || x.k - y.k || x.c.description.localeCompare(y.c.description, "uk"));
  return hits.slice(0, limit).map((h) => h.c);
}
