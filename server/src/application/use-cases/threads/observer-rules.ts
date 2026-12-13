/**
 * «Threads-спостерігач»: правила безпеки — чисті функції (без бази й мережі), щоб їх легко перевіряти.
 *
 * Meta забороняє спам і неавтентичну автоматизовану активність. Тому:
 *   - коментуємо мало (≤ 20 на день, стеля 50), рідко (≥ 3 хв + випадкова пауза), лише 9:00–22:00 за Києвом;
 *   - одному автору — не частіше 1 разу на 7 днів, в одному треді — ніколи двічі;
 *   - пропускаємо старі (> 48 год), чутливі теми, неповнолітніх, негатив, конкурентів, обмежені відповіді;
 *   - без посилань і «впарювання»; товар — лише якщо людина сама просить порадити;
 *   - не повторюємо себе (схожість з останніми 200 коментарями).
 */

export const DAY_MS = 86_400_000;
export const MAX_POST_AGE_MS = 48 * 3_600_000;
export const ABSOLUTE_DAILY_CAP = 50;
export const DEFAULT_DAILY_CAP = 20;
export const MIN_SPACING_MS = 3 * 60_000;
/** Додаткова випадкова пауза між коментарями (0–7 хв понад мінімум). */
export const SPACING_JITTER_MS = 7 * 60_000;
export const AUTHOR_COOLDOWN_MS = 7 * DAY_MS;
export const HOUR_FROM = 9;
export const HOUR_TO = 22;
export const DUP_WINDOW = 200;
export const DUP_THRESHOLD = 0.6;
export const MAX_COMMENT_LEN = 300;

export const DEFAULT_TOPICS: string[] = [
  // UA
  "термокухоль", "Stanley", "Quencher", "подарунок", "кава з собою", "спортзал", "тренування", "навчання", "мама", "офіс", "термос",
  // RU
  "термокружка", "подарок", "кофе с собой", "тренировка", "учеба", "офис",
  // EN
  "tumbler", "Stanley cup", "gift idea", "coffee to go", "gym", "workout", "study", "mom life", "office", "thermos",
];

export type Candidate = {
  username: string | null;
  text: string;
  postedAt: Date | null;
  isReply?: boolean;
  /** reply_audience: EVERYONE | ACCOUNTS_YOU_FOLLOW | MENTIONED_ONLY | … (якщо API віддав). */
  audience?: string | null;
};

export type SkipContext = { now: Date; ownUsername: string; competitors: string[] };

const SENSITIVE: [string, RegExp][] = [
  ["здоров'я", /(хвороб|болію|лікар|діагноз|онкол|(?<!\p{L})рак(?!\p{L})|хіміотерап|депрес|суїцид|самогубст|болезн|диагноз|онкол|химиотерап|самоубий|cancer|diagnos|chemo|suicid|depress|hospital|лікарн|больниц)/iu],
  ["політика", /(політик|вибор|зеленськ|путін|порошенк|депутат|верховн[аої] рад|политик|выбор|путин|зеленск|election|politic|trump|biden|\bvote\b)/i],
  ["війна / трагедія", /(війн|обстріл|ракет|сирен|тривог|загибл|помер|похорон|окупант|фронт|(?<!\p{L})зсу(?!\p{L})|войн|обстрел|погиб|умер|похорон|\bwar\b|missile|killed|funeral|died|tragedy|трагеді|трагеди|теракт|вибух|взрыв)/iu],
  ["релігія", /(церкв|молитв|religio|церков)/i],
];
const MINORS = /(мені\s?1[0-7]\b|мне\s?1[0-7]\b|i'?m\s?1[0-7]\b|\b1[0-7]\s?(років|лет|y\.?o\.?)\b|школяр|школьни|в\s?\d{1,2}\s?клас|підліт|подрост|teen(ager)?\b|дитин[аиу]|дітей|ребен|детей|малюк|малыш|\bkids?\b|\bchild)/i;
const NEGATIVE = /(ненавиджу|ненавижу|бісить|бесит|дратує|раздража|жахлив|ужасн|огидн|отвратит|злюсь|злюся|задолбал|задовбал|\bhate\b|\bangry\b|awful|terrible|disgust|furious|😡|🤬|💔|😭)/i;
/** Пост, схожий на продаж (конкурент / магазин): ціни, «в наявності», замовлення в Direct. */
const COMMERCIAL = /(в\s?наявност|в\s?наличи|(?<!\p{L})грн(?!\p{L})|₴|\$\d|ціна\s?\d|цена\s?\d|наложк|наложен|оптом|(?<!\p{L})опт(?!\p{L})|замовля(й|йте) в|пиши(те)? в (дірект|директ|direct)|дропшип|in stock|shop now|discount code|промокод)/iu;

/** Причина пропуску поста або null — можна коментувати. */
export function skipReason(p: Candidate, ctx: SkipContext): string | null {
  const user = (p.username ?? "").toLowerCase();
  if (!p.text.trim()) return "порожній пост";
  if (user && user === ctx.ownUsername.toLowerCase()) return "наш пост";
  if (p.isReply) return "це відповідь, а не пост";
  if (!p.postedAt) return "невідомий час публікації";
  if (ctx.now.getTime() - p.postedAt.getTime() > MAX_POST_AGE_MS) return "старший за 48 год";
  if (p.audience && p.audience.toUpperCase() !== "EVERYONE") return "автор обмежив відповіді";
  if (ctx.competitors.some((c) => c && user === c.toLowerCase().replace(/^@/, ""))) return "конкурент";
  if (/stanley|стенлі|стэнли|quencher/i.test(user) || COMMERCIAL.test(p.text)) return "конкурент / продаж";
  for (const [name, re] of SENSITIVE) if (re.test(p.text)) return `чутлива тема: ${name}`;
  if (MINORS.test(p.text)) return "неповнолітні";
  if (NEGATIVE.test(p.text) || shouting(p.text)) return "негатив";
  return null;
}

function shouting(text: string): boolean {
  const letters = text.replace(/[^A-Za-zА-Яа-яЇїІіЄєҐґ]/g, "");
  if (letters.length < 25) return /!{3,}/.test(text);
  const upper = letters.replace(/[^A-ZА-ЯЇІЄҐ]/g, "").length;
  return upper / letters.length > 0.6 || /!{3,}/.test(text);
}

// ── Тематика ────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/[’'`]/g, "'").replace(/\s+/g, " ").trim();

/**
 * Теми, які згадує пост (дешево: збіг основи слова — «кава» ≈ «кави», «кавою»; «офіс» ≈ «офісі»).
 * Прийменники (до 2 літер) не враховуються. Порожньо — нерелевантний.
 */
export function matchTopics(text: string, topics: string[]): string[] {
  const t = norm(text);
  const words = t.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  const out: string[] = [];
  for (const topic of topics) {
    const parts = norm(topic).split(" ").filter((x) => x.length >= 3);
    if (!parts.length) continue;
    const hit = parts.every((part) => {
      const stem = part.length >= 7 ? part.slice(0, part.length - 3) : part.length >= 4 ? part.slice(0, part.length - 1) : part;
      return words.some((w) => w.startsWith(stem));
    });
    if (hit) out.push(topic);
  }
  return out;
}

/** Людина сама просить порадити термокухоль / подарунок — лише тоді можна згадати товар. */
export function asksForRecommendation(text: string): boolean {
  return /(порадьте|посоветуйте|підкажіть|подскажите|recommend|suggestions?|що подарувати|что подарить|what (should i|to) (buy|get|gift)|який (термо|кухоль|термос)|какой (термо|термос|стакан)|best (tumbler|thermos|cup)|де купити|где купить)/i.test(text);
}

export function detectLang(text: string): "uk" | "ru" | "en" {
  if (/[ґєії]/i.test(text)) return "uk";
  if (/[ыэъё]/i.test(text)) return "ru";
  if (/[а-я]/i.test(text)) return "uk";
  return "en";
}

// ── Перевірка нашого коментаря ─────────────────────────────

const LINK = /(https?:\/\/|www\.|\b[\w-]+\.(com|ua|net|org|shop|store|me|io|ly)\b|t\.me\/|@\w{3,})/i;
const HARD_SELL = /(купуй|купуйте|покупай|замовля|заказыва|знижк|скидк|акці[яї]|(?<!\p{L})акция|(?<!\p{L})ціна(?!\p{L})|(?<!\p{L})цена(?!\p{L})|(?<!\p{L})грн(?!\p{L})|₴|промокод|в наявност|в наличи|\bbuy now\b|\bdiscount\b|\bsale\b|\border now\b|\bprice\b|пиши(те)? в (дірект|директ|direct)|в директ)/iu;
const PRODUCT = /(stanley|стенлі|стэнли|quencher|квенчер|наш(ий|і|его|их)? (магазин|кухл|термос)|у нас є|у нас есть)/i;

/** Причина, чому чернетку не можна публікувати, або null. */
export function draftProblem(text: string, post: { text: string }, previous: string[]): string | null {
  const t = text.trim();
  if (t.length < 2) return "порожня чернетка";
  if (t.length > MAX_COMMENT_LEN) return `задовга (${t.length} > ${MAX_COMMENT_LEN})`;
  if (LINK.test(t)) return "містить посилання або згадку акаунта";
  if (HARD_SELL.test(t)) return "схоже на продаж";
  if (PRODUCT.test(t) && !asksForRecommendation(post.text)) return "згадує товар без запиту";
  if ((t.match(PRODUCT_GLOBAL) ?? []).length > 1) return "товар згадано більше одного разу";
  const dup = nearDuplicate(t, previous);
  if (dup) return "майже повтор попереднього коментаря";
  return null;
}
const PRODUCT_GLOBAL = new RegExp(PRODUCT.source, "gi");

function trigrams(s: string): Set<string> {
  const t = ` ${norm(s).replace(/[^\p{L}\p{N} ]/gu, "")} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

export function similarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Майже повтор (схожість триграм ≥ 0.6) з будь-яким із останніх 200 коментарів. */
export function nearDuplicate(text: string, previous: string[], threshold = DUP_THRESHOLD): boolean {
  return previous.slice(0, DUP_WINDOW).some((p) => similarity(text, p) >= threshold);
}

// ── Ліміти й інтервали ──────────────────────────────────────

export type PublishedLite = { targetUsername: string; rootId: string; publishedAt: Date };

/** Година за Києвом. */
export function kyivHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", hourCycle: "h23" }).format(d));
}
export function kyivDay(d: Date): string {
  return d.toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
}

export function effectiveCap(cap: number): number {
  return Math.max(0, Math.min(ABSOLUTE_DAILY_CAP, Math.floor(cap)));
}

/**
 * Чи можна зараз опублікувати коментар автору `author` у треді `rootId`.
 * published — наші опубліковані коментарі (за останні ≥ 7 днів). nextAllowedAt — випадкова пауза після попереднього.
 */
export function canPublish(
  v: { now: Date; author: string; rootId: string; dailyCap: number; nextAllowedAt: Date | null },
  published: PublishedLite[],
): { ok: true } | { ok: false; reason: string; retry: boolean } {
  const h = kyivHour(v.now);
  if (h < HOUR_FROM || h >= HOUR_TO) return { ok: false, reason: `поза вікном ${HOUR_FROM}:00–${HOUR_TO}:00`, retry: true };
  const today = kyivDay(v.now);
  const cap = effectiveCap(v.dailyCap);
  const todayCount = published.filter((p) => kyivDay(p.publishedAt) === today).length;
  if (todayCount >= cap) return { ok: false, reason: `ліміт ${cap} коментарів на день`, retry: true };
  const last = published.reduce<number>((m, p) => Math.max(m, p.publishedAt.getTime()), 0);
  if (last && v.now.getTime() - last < MIN_SPACING_MS) return { ok: false, reason: "менше 3 хв від попереднього", retry: true };
  if (v.nextAllowedAt && v.now < v.nextAllowedAt) return { ok: false, reason: "випадкова пауза між коментарями", retry: true };
  if (published.some((p) => p.rootId === v.rootId)) return { ok: false, reason: "у цьому треді вже коментували", retry: false };
  const author = v.author.toLowerCase();
  if (published.some((p) => p.targetUsername.toLowerCase() === author && v.now.getTime() - p.publishedAt.getTime() < AUTHOR_COOLDOWN_MS)) {
    return { ok: false, reason: "цьому автору вже коментували за 7 днів", retry: false };
  }
  return { ok: true };
}

/** Коли можна наступний: ≥ 3 хв + випадково до 7 хв. */
export function nextSlot(from: Date, random: () => number = Math.random): Date {
  return new Date(from.getTime() + MIN_SPACING_MS + Math.floor(random() * SPACING_JITTER_MS));
}

// ── Навчання: які відповіді «вистрілили» ────────────────────

export type ReplyStat = { id: string; rootId: string | null; likes: number | null; rank: number | null; hasReplies: boolean };

/**
 * Відповіді, що зібрали значно більше реакцій, ніж сусідні під тим самим постом.
 * Є лайки — ≥ 3× медіани сусідів і ≥ 5. Лайків немає (API не віддає для чужих постів) — замінник:
 * топ-3 у видачі TOP і викликала обговорення (has_replies).
 */
export function standoutReplies(rows: ReplyStat[]): string[] {
  const byRoot = new Map<string, ReplyStat[]>();
  for (const r of rows) {
    const k = r.rootId ?? r.id;
    byRoot.set(k, [...(byRoot.get(k) ?? []), r]);
  }
  const out: string[] = [];
  for (const group of byRoot.values()) {
    const withLikes = group.filter((r) => typeof r.likes === "number");
    if (withLikes.length >= 2) {
      const sorted = withLikes.map((r) => r.likes!).sort((a, b) => a - b);
      for (const r of withLikes) {
        const others = sorted.filter((x, i) => i !== sorted.indexOf(r.likes!));
        const med = others.length ? others[Math.floor(others.length / 2)]! : 0;
        if (r.likes! >= 5 && r.likes! >= 3 * Math.max(1, med)) out.push(r.id);
      }
      continue;
    }
    for (const r of group) if (r.rank !== null && r.rank <= 3 && r.hasReplies) out.push(r.id);
  }
  return out;
}

/** Нова оцінка інсайту після того, як наш коментар зібрав реакції (навчання на власних результатах). */
export function updatedScore(score: number, likes: number, replies: number): number {
  // Реакції → 0…10 (як оцінка ІІ): 0 → 0, ~14 → 6.8, 50+ → 10. Відповідь важить як два лайки.
  const signal = Math.min(10, 2.5 * Math.log1p(Math.max(0, likes) + 2 * Math.max(0, replies)));
  return Math.round((score * 0.8 + signal * 0.2) * 1000) / 1000;
}
