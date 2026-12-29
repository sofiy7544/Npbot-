/**
 * Етап 8: «Авто-відповіді під нашими постами» — рейки безпеки. Чисті функції (без бази й мережі).
 *
 * ШІ сам відповідає ЛИШЕ на коментар під нашим власним постом Threads і лише коли:
 *   - коментар не потребує людини (скарга, негатив, проблема із замовленням / доставкою, повернення,
 *     лайка, спам, персональні дані, низька впевненість ШІ) — інакше чернетка «потрібен менеджер»;
 *   - текст ≤ 500 символів, посилання лише https://stanleybrand.com.ua (з utm_source=threads&utm_medium=reply)
 *     або https://t.me/StanSmayBot, ціни — лише з каталогу, без персональних даних, не повтор недавніх;
 *   - ≤ 100 відповідей на добу, ≥ 60 с між ними + випадкова пауза, одна відповідь ШІ на коментар.
 */
import { withoutInvite } from "../../../domain/reply-invite.js";
import { PREPAY_MIN } from "../../../domain/shop-rules.js";
import { similarity } from "./observer-rules.js";

/** Автор повідомлень, які надіслала система сама (CRM показує «ШІ (авто)»). */
export const AUTO_AUTHOR = "ai:auto";
export const AUTO_DAILY_CAP = 100;
export const AUTO_MIN_SPACING_MS = 60_000;
/** Випадкова пауза понад мінімум: 0–90 с. */
export const AUTO_JITTER_MS = 90_000;
export const AUTO_MAX_LEN = 500;
/** Нижче цієї впевненості ШІ — не надсилаємо, а віддаємо менеджеру. */
export const AUTO_MIN_CONFIDENCE = 0.7;
export const AUTO_DUP_THRESHOLD = 0.72;
export const AUTO_DUP_WINDOW = 50;
/** Чернетки, старші за це, автоматично вже не надсилаються (відповідь запізно — краще людина). */
export const AUTO_MAX_DRAFT_AGE_MS = 24 * 3_600_000;

export const SITE_HOST = "stanleybrand.com.ua";
export const BOT_LINK = "https://t.me/StanSmayBot";

/** Типи коментарів, які ШІ ніколи не відповідає сам. */
export const HANDOFF_INTENTS = new Set(["complaint", "order_problem", "refund", "spam", "negative", "profanity"]);

const HANDOFF_RULES: [string, RegExp][] = [
  // Лайка — до 🔴 негативу (пріоритет: менеджер має знати, що там лайка).
  ["лайка", /((?<!\p{L})(бля|блять|бляд\p{L}*|сук[аиу]|хуй\p{L}*|хуе\p{L}*|хуї\p{L}*|пизд\p{L}*|їбан\p{L}*|ебан\p{L}*|єбан\p{L}*|нахуй|нахер|охуе\p{L}*|мудак\p{L}*|гандон\p{L}*|fuck\p{L}*|shit|bitch|asshole)(?!\p{L}))/iu],
  ["повернення / гроші назад", /(поверн(ути|іть|у|ення)|повернен|верн(ите|уть) (деньги|грош)|возврат|вернуть деньги|обмін|обмен(ять)?|refund|return (it|my)|money back|chargeback)/iu],
  [
    "проблема із замовленням / доставкою",
    /((?<!\p{L})(ттн|номер замовлення|номер заказа|моє замовлення|мое замовлення|мій заказ|мой заказ|моя посилка|моя посылка|my order|my parcel)(?!\p{L})|не прийш(ло|ла|ов)|не пришл[оа]|не приш[её]л|не отрима(в|ла|ли)|не получи(л|ла|ли)|досі (немає|нема|не)|до сих пор (нет|не)|де (моє|мій|моя)|где (мой|моя|мое)|затримк\p{L}* (доставк|посилк)|задержк\p{L}* (доставк|посылк)|never (arrived|came)|where is my|didn'?t (arrive|receive))/iu,
  ],
  [
    "скарга",
    /(скарг|жалоб|брак(ован)?(?!\p{L})|бракован|зламав|зламал|злама(ний|на|не)|слома(л|лся|лась|н)|не працює|не работает|протік|протека|тече(?!\p{L})|теч(е|ё)т|підробк|подделк|фейк|(?<!\p{L})fake(?!\p{L})|обман|обдур|кинул|шахра|мошен|scam|розчарова|разочарова|не рекоменд|не советую|жахлив(ий|а|е|о) (якість|сервіс)|ужасн(ое|ый|ая) (качество|сервис)|broken|leak(s|ing)?(?!\p{L})|disappoint|worst)/iu,
  ],
  ["негатив", /(ненавиджу|ненавижу|бісить|бесит|дратує|раздража|жахлив|ужасн|огидн|отвратит|злюсь|злюся|задовбал|задолбал|відстій|отстой|(?<!\p{L})гівно|(?<!\p{L})говно|\bhate\b|\bangry\b|awful|terrible|disgust|furious|😡|🤬|👎|💩)/iu],
  ["спам", /(заробі?ток|заработ(ок|ай)|пасивн\p{L}* дох|пассивн\p{L}* доход|крипт|crypto|казино|casino|ставк[иа] на спорт|підпиш(ись|іться) на|подпиш(ись|итесь) на|follow (me|back)|check my (profile|page)|dm me for|onlyfans|бонус за реєстрац|промокод на|giveaway|розіграш у мене)/iu],
];

/** Персональні дані: телефон, e-mail, картка, ТТН Нової Пошти. */
const PERSONAL: [string, RegExp][] = [
  ["телефон", /(?<!\d)(\+?3?8[\s(-]*)?0[\s(-]*\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/],
  ["e-mail", /[\w.+-]+@[\w-]+\.[\w.-]{2,}/],
  ["номер картки", /(?<!\d)(\d{4}[\s-]?){3}\d{4}(?!\d)/],
  ["ТТН", /(?<!\d)(20|59)\d{12}(?!\d)/],
];

export function personalData(text: string): string | null {
  for (const [name, re] of PERSONAL) if (re.test(text)) return name;
  return null;
}

/** Причина віддати коментар менеджеру (без ШІ, за словами), або null. */
export function handoffReason(comment: string): string | null {
  const t = comment.trim();
  if (!t) return "порожній коментар";
  for (const [name, re] of HANDOFF_RULES) if (re.test(t)) return name;
  const links = t.match(/(https?:\/\/|www\.)\S+/gi) ?? [];
  if (links.some((l) => !l.toLowerCase().includes(SITE_HOST))) return "спам";
  if ((t.match(/@\w{3,}/g) ?? []).length >= 3) return "спам";
  const pd = personalData(t);
  if (pd) return `персональні дані в коментарі (${pd})`;
  return null;
}

/** Причина за відповіддю ШІ (тип, впевненість, прапорець), або null. */
export function aiHandoffReason(ai: { intent?: string | null; confidence?: number | null; handoff?: boolean | null; reason?: string | null }): string | null {
  const intent = (ai.intent ?? "").toLowerCase();
  const names: Record<string, string> = {
    complaint: "скарга",
    order_problem: "проблема із замовленням / доставкою",
    refund: "повернення / гроші назад",
    spam: "спам",
    negative: "негатив",
    profanity: "лайка",
  };
  if (HANDOFF_INTENTS.has(intent)) return names[intent] ?? intent;
  if (ai.handoff) return `ШІ: ${ai.reason?.trim() || "потрібен менеджер"}`.slice(0, 160);
  if (typeof ai.confidence !== "number" || !Number.isFinite(ai.confidence) || ai.confidence < AUTO_MIN_CONFIDENCE) {
    return `низька впевненість ШІ (${typeof ai.confidence === "number" ? ai.confidence.toFixed(2) : "—"})`;
  }
  return null;
}

// ── Посилання ───────────────────────────────────────────────

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'«»)]+|\b(?:[a-z0-9-]+\.)+(?:com|ua|net|org|shop|store|me|io|ly|link|site|online)(?:\/[^\s<>"'«»)]*)?/gi;

/** Додає utm_source=threads&utm_medium=reply до посилань на сайт (https) і прибирає кінцеві знаки. */
export function withReplyUtm(text: string): string {
  return text.replace(URL_RE, (raw) => {
    const trail = /[.,!?;:]+$/.exec(raw)?.[0] ?? "";
    const core = raw.slice(0, raw.length - trail.length);
    let u: URL;
    try {
      u = new URL(/^https?:\/\//i.test(core) ? core : `https://${core}`);
    } catch {
      return raw;
    }
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== SITE_HOST) return raw;
    u.protocol = "https:";
    u.hostname = SITE_HOST;
    u.searchParams.set("utm_source", "threads");
    u.searchParams.set("utm_medium", "reply");
    return `${u.toString()}${trail}`;
  });
}

/** Посилання, які не можна публікувати (усі, крім сайту з utm і бота). */
export function badLinks(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(URL_RE) ?? []) {
    const core = raw.replace(/[.,!?;:]+$/, "");
    if (core === BOT_LINK || core === `${BOT_LINK}/`) continue;
    let u: URL | null = null;
    try {
      u = new URL(core);
    } catch {
      u = null;
    }
    const ok =
      !!u &&
      u.protocol === "https:" &&
      u.hostname === SITE_HOST &&
      !u.username &&
      !u.port &&
      u.searchParams.get("utm_source") === "threads" &&
      u.searchParams.get("utm_medium") === "reply";
    if (!ok) out.push(core);
  }
  // @згадки — лише наш бот.
  for (const m of text.match(/(?<![\w.])@[\w.]{3,}/g) ?? []) if (m.toLowerCase() !== "@stansmaybot") out.push(m);
  return out;
}

// ── Ціни ────────────────────────────────────────────────────

/** Суми в гривнях, названі в тексті (899 грн, 1 490 ₴, 1490грн, ₴899, 1490 uah). */
export function mentionedPrices(text: string): number[] {
  const out: number[] = [];
  const re = /(?:₴\s?(\d[\d\s]{0,7}\d|\d))|(\d[\d\s]{0,7}\d|\d)(?:[.,]\d{1,2})?\s?(?:грн\.?|₴|uah|гривень|гривні|гривен|hrn)/giu;
  for (const m of text.matchAll(re)) {
    const v = Number((m[1] ?? m[2] ?? "").replace(/\s/g, ""));
    if (Number.isFinite(v) && v > 0) out.push(v);
  }
  return out;
}

export type ReplyCheckCtx = {
  /** Усі ціни й старі ціни з каталогу (грн). */
  catalogPrices: readonly number[];
  /** Останні відповіді, надіслані автоматично (новіші першими). */
  recent: readonly string[];
};

/** Довжина за правилом Threads: емодзі — за байтами UTF-8. */
export function threadsLength(s: string): number {
  return [...s].reduce((n, ch) => n + (/\p{Extended_Pictographic}/u.test(ch) ? Buffer.byteLength(ch) : 1), 0);
}

/** «передоплата 200 грн» — умова магазину, а не ціна товару (лише рівно PREPAY_MIN і лише поруч зі словом «передоплата»). */
const PREPAY = new RegExp(`(?:(?:перед|пред)оплат\\p{L}*\\s+(?:[ув]\\s+)?${PREPAY_MIN}\\s?(?:грн|₴)|(?<!\\d\\s?)${PREPAY_MIN}\\s?(?:грн\\.?|₴)\\s+(?:перед|пред)оплат|(?<!\\d\\s?)${PREPAY_MIN}\\s?(?:uah|₴)\\s+prepay)`, "giu");

/** Причина, чому текст НЕ можна надіслати автоматично, або null. */
export function replyProblem(text: string, ctx: ReplyCheckCtx): string | null {
  const t = text.trim();
  if (t.length < 2) return "порожня відповідь";
  if (threadsLength(t) > AUTO_MAX_LEN) return `задовга (${threadsLength(t)} > ${AUTO_MAX_LEN})`;
  const links = badLinks(t);
  if (links.length) return `стороннє посилання або згадка: ${links[0]!.slice(0, 60)}`;
  const prices = mentionedPrices(t.replace(PREPAY, " "));
  const known = new Set(ctx.catalogPrices.map((p) => Math.round(p)));
  const unknown = prices.find((p) => !known.has(Math.round(p)));
  if (unknown !== undefined) return `ціна ${unknown} грн не з каталогу`;
  const pd = personalData(t);
  if (pd) return `персональні дані (${pd})`;
  // Порівнюємо саму відповідь: спільне запрошення й посилання (з utm) — не повтор.
  const core = withoutInvite(t);
  if (ctx.recent.slice(0, AUTO_DUP_WINDOW).some((r) => similarity(core, withoutInvite(r)) >= AUTO_DUP_THRESHOLD)) return "майже повтор недавньої відповіді";
  return null;
}

// ── Ліміти ──────────────────────────────────────────────────

/** Чи можна надіслати зараз: sentToday — скільки авто-відповідей сьогодні (за Києвом), lastAt — остання. */
export function canAutoSend(v: { now: Date; sentToday: number; lastAt: Date | null; nextAllowedAt: Date | null }): { ok: true } | { ok: false; reason: string } {
  if (v.sentToday >= AUTO_DAILY_CAP) return { ok: false, reason: `ліміт ${AUTO_DAILY_CAP} авто-відповідей на добу` };
  if (v.lastAt && v.now.getTime() - v.lastAt.getTime() < AUTO_MIN_SPACING_MS) return { ok: false, reason: "менше 60 с від попередньої відповіді" };
  if (v.nextAllowedAt && v.now < v.nextAllowedAt) return { ok: false, reason: "випадкова пауза між відповідями" };
  return { ok: true };
}

/** Наступна можлива відповідь: ≥ 60 с + випадково до 90 с. */
export function nextAutoSlot(from: Date, random: () => number = Math.random): Date {
  return new Date(from.getTime() + AUTO_MIN_SPACING_MS + Math.floor(random() * AUTO_JITTER_MS));
}
