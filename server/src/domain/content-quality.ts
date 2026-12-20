/**
 * Перевірка якості публікації автопілота перед виходом (чисті правила, без бази й мережі).
 *
 * Що ловимо: порожній / задовгий текст (замість мовчазного обрізання), заглушки й відмови ШІ («Lorem», «TODO», «[назва]», «as an AI»,
 * «Вибачте, я не можу»), не українська мова (для текстів ШІ), ціна в тексті ≠ ціні товару, задовгий
 * текст Threads, майже повтор недавнього поста Threads, сума чи акція на картці товару ≠ поточній ціні.
 * Повертає список проблем — порожній = можна публікувати.
 */
import { detectLang, nearDuplicate } from "./text-similarity.js";

export const THREADS_LIMIT = 500;

export type QualityInput = {
  kind: "STORY" | "POST";
  channels: readonly string[];
  caption: string;
  headline?: string;
  /**
   * Текст, НАМАЛЬОВАНИЙ на картці товару поруч із ціною (заголовок + підзаголовок). null — картки немає
   * (фото з медіатеки або пост без товару). Звіряємо суми й знижку з поточною ціною товару.
   */
  card?: { headline: string; subline: string } | null;
  threadsCaption?: string | null;
  /** Ціни товару (поточна й закреслена). null — пост без товару: ціну не звіряємо. */
  product?: { price: number; oldPrice: number | null } | null;
  /** Текст написав ШІ або шаблон (не власниця) — тоді перевіряємо й мову. */
  generated: boolean;
  /** Тексти недавніх постів Threads (30 днів) — проти повторів. */
  recentThreads?: readonly string[];
};

/** Інші суми, які законно бувають у тексті: передоплата 200 грн, комісія НП 20 грн. */
const ALLOWED_AMOUNTS = new Set([200, 20]);

const STUB = [
  /lorem ipsum/i,
  /\bTODO\b|\bFIXME\b|\bTBD\b/,
  /\[(назва|name|товар|product|ціна|price|колір|color|посилання|link)[^\]]*\]/i,
  /\{\{[^}]*\}\}/,
  /\bas an ai\b|\bi'?m (just )?an ai\b|language model/i,
  /\bi (can'?t|cannot|am unable to)\b|\bsorry,? (but )?i\b/i,
  /(вибачте|на жаль),? (але )?я не мож/i,
  /(извините|к сожалению),? (но )?я не мог/i,
  /як (мовна модель|ші|штучний інтелект)/i,
  /как (языковая модель|ии|искусственный интеллект)/i,
];

/** Довжина за правилами Threads: емодзі — за байтами UTF-8, решта — по символу. */
export function threadsLength(text: string): number {
  return [...text.trim()].reduce((n, ch) => n + (/\p{Extended_Pictographic}/u.test(ch) ? Buffer.byteLength(ch) : 1), 0);
}

/** Суми в гривнях, згадані в тексті: «2 200 ₴», «2200 грн», «1199₴». */
export function mentionedAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(\d[\d   ]*\d|\d)\s*(?:₴|грн|uah)/giu;
  for (const m of text.matchAll(re)) {
    const n = Number(m[1]!.replace(/[   ]/g, ""));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Знижка у відсотках, згадана в тексті: «−20%», «-15 %», «знижка 20%», «знижка до 25%», «20% знижки». */
export function mentionedDiscounts(text: string): number[] {
  const out: number[] = [];
  const re = /[−–-]\s*(\d{1,2})\s*%|знижк\p{L}*\s+(?:до\s+)?(\d{1,2})\s*%|(\d{1,2})\s*%\s*знижк/giu;
  for (const m of text.matchAll(re)) out.push(Number(m[1] ?? m[2] ?? m[3]));
  return out;
}

/** Слова про акцію: «акція», «знижка», «розпродаж», «sale» (будь-яка форма слова). */
const SALE_WORDS = /(?<!\p{L})(акці\p{L}*|знижк\p{L}*|розпродаж\p{L}*|sale)(?!\p{L})/iu;

/** Поточна знижка товару у відсотках (як у шаблоні «Акція: −N%»); null — акції немає. */
export function currentDiscount(product: { price: number; oldPrice: number | null }): number | null {
  return product.oldPrice && product.oldPrice > product.price ? Math.round((1 - product.price / product.oldPrice) * 100) : null;
}

/**
 * Акція на картці збігається з поточною ціною? Картку малюють заздалегідь (до 48 год), а ціну чи акцію могли
 * змінити: «Акція: −20%» поруч із ціною без знижки — проблема. Допуск ±1% — на округлення.
 */
export function saleProblem(text: string, label: string, product: { price: number; oldPrice: number | null }): string | null {
  const actual = currentDiscount(product);
  const pcts = mentionedDiscounts(text);
  if (actual === null && (pcts.length || SALE_WORDS.test(text))) return `${label}: згадано акцію або знижку, але зараз товар без знижки`;
  const wrong = actual === null ? [] : pcts.filter((n) => Math.abs(n - actual) > 1);
  return wrong.length ? `${label}: знижка ${wrong.join(", ")}% не збігається з поточною (${actual}%)` : null;
}

export const HEADLINE_LIMIT = 40;

/**
 * Текст не українською? Рахуємо слова: кириличні проти латинських з малої літери. Назви брендів і
 * моделей (Stanley, Quencher, Direct — з великої), хештеги й посилання не рахуються, тож
 * «Stanley Quencher 40oz — 2200 ₴. Пишіть в Direct» — українською, а «Stay hydrated all day» — ні.
 */
function notUkrainian(text: string): boolean {
  const t = text.replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/https?:\/\/\S+|\S+\.(com|ua)\S*/gi, " ").replace(/@\w+/g, " ");
  const words = t.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  const cyr = words.filter((w) => /[\u0400-\u04ff]/.test(w)).length;
  const latinLower = words.filter((w) => /^[a-z][a-z'’-]*$/.test(w) && w.length >= 2).length;
  return cyr === 0 || latinLower > cyr;
}

function languageProblem(text: string, label: string): string | null {
  if (!text.trim()) return null;
  if (notUkrainian(text)) return `${label}: текст не українською`;
  if (detectLang(text) === "ru") return `${label}: схоже на російську мову`;
  return null;
}

function textProblems(text: string, label: string, min: number): string[] {
  const t = text.trim();
  const out: string[] = [];
  if (t.length < min) out.push(`${label}: порожній або закороткий текст`);
  for (const re of STUB) {
    if (re.test(t)) {
      out.push(`${label}: схоже на заглушку або відмову ШІ`);
      break;
    }
  }
  return out;
}

function priceProblem(text: string, label: string, product: { price: number; oldPrice: number | null }): string | null {
  const saving = product.oldPrice && product.oldPrice > product.price ? [product.oldPrice, product.oldPrice - product.price] : [];
  const ok = new Set([product.price, ...saving, ...ALLOWED_AMOUNTS]);
  const wrong = mentionedAmounts(text).filter((n) => !ok.has(n));
  return wrong.length ? `${label}: ціна ${wrong.join(", ")} ₴ не збігається з ціною товару ${product.price} ₴` : null;
}

export function contentProblems(p: QualityInput): string[] {
  const out: string[] = [];
  const meta = p.channels.some((c) => c === "INSTAGRAM" || c === "FACEBOOK");
  const threads = p.kind === "POST" && p.channels.includes("THREADS");
  if (meta) {
    out.push(...textProblems(p.caption, "Підпис", p.kind === "STORY" ? 5 : 10));
    if (p.headline && p.headline.trim().length > HEADLINE_LIMIT) out.push(`Заголовок на картинці задовгий (${p.headline.trim().length} > ${HEADLINE_LIMIT}) — його б обрізало`);
    if (p.generated) {
      const lang = languageProblem(p.caption, "Підпис");
      if (lang) out.push(lang);
    }
    if (p.product) {
      const price = priceProblem(p.caption, "Підпис", p.product);
      if (price) out.push(price);
    }
  }
  // Текст на картці (його бачать і в сторіс, де підпису немає) — ціни й акція мають бути поточними.
  if (p.card && p.product) {
    const text = [p.card.headline, p.card.subline].filter((x) => x?.trim()).join(" · ");
    const price = priceProblem(text, "Картинка", p.product);
    if (price) out.push(price);
    const sale = saleProblem(text, "Картинка", p.product);
    if (sale) out.push(sale);
  }
  if (threads) {
    const t = (p.threadsCaption ?? "").trim();
    out.push(...textProblems(t, "Threads", 5));
    if (threadsLength(t) > THREADS_LIMIT) out.push(`Threads: задовгий текст (${threadsLength(t)} > ${THREADS_LIMIT})`);
    if (p.generated) {
      const lang = languageProblem(t, "Threads");
      if (lang) out.push(lang);
    }
    if (p.product) {
      const price = priceProblem(t, "Threads", p.product);
      if (price) out.push(price);
    }
    if (t && p.recentThreads?.length && nearDuplicate(t, [...p.recentThreads])) out.push("Threads: майже повтор недавнього поста");
  }
  return [...new Set(out)];
}
