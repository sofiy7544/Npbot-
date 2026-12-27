/**
 * Етап 10: як магазин StanSmay говорить із клієнтами — шаблони й правила з архіву Instagram Direct
 * (2293 діалоги, 07.2025–06.2026). Формулювання — магазину; ЦІНИ ТУТ НЕ ЗБЕРІГАЮТЬСЯ (лише з каталогу CRM),
 * РЕКВІЗИТИ ТУТ НЕ ЗБЕРІГАЮТЬСЯ (лише з налаштування власника в CRM, зашифровано).
 *
 * Тут лише чисті функції (без бази й мережі) — їх перевіряють golden-діалоги в scripts/stage10.test.ts.
 */
import { PREPAY_MIN, TERMS_BLOCK } from "./shop-rules.js";
import { kyivHour } from "../shared/kyiv-time.js";

export { kyivHour }; // старий шлях імпорту; реалізація — shared/kyiv-time.ts

/** Фірмові емодзі магазину — помірно, 0–2 на повідомлення. */
export const BRAND_EMOJI = ["🤍", "🫶🏼", "🧋", "💖", "💌", "✨", "🇺🇦📦"] as const;

/** Привітання за часом доби (Київ), як пише магазин. */
export function greeting(now: Date): string {
  const h = kyivHour(now);
  if (h >= 5 && h < 11) return "Добрий ранок";
  if (h >= 11 && h < 17) return "Доброго дня";
  if (h >= 17 && h < 23) return "Добрий вечір";
  return "Вітаю💖";
}

/** Форма замовлення — дослівно. */
export const ORDER_FORM = [
  "✏️Для замовлення напишіть, будь ласка:",
  "👤ПІБ",
  "🏙Місто",
  "📦Відділення Нової пошти #",
  "📞Номер телефону",
  "",
  "Відправка 1–2 дні 🇺🇦📦",
].join("\n");

export const ACCESSORY_UPSELL = "Бажаєте додати аксесуари до замовлення?";

/** «До сплати N гривень» + блок умов (дослівно). N — лише з каталогу / сервера. */
export function totalMessage(total: number): string {
  return `До сплати ${Math.round(total)} гривень\n\n${TERMS_BLOCK}`;
}

/**
 * Повідомлення з посиланням на оплату (еквайринг Mono: Apple Pay / Google Pay / картка).
 * Бот / Mini App / сайт (власник, 18–19.12.2026): лише це посилання, реквізити ФОП бот не надсилає ніколи.
 * Instagram (19.12.2026): клієнти платять переказом на реквізити ФОП — їх надсилають менеджери вручну, не бот.
 * Банк сам повідомляє про оплату, тож чек просити не треба.
 */
export function payLinkMessage(amount: number | null | undefined, payUrl: string): string {
  const sum = amount && amount > 0 ? Math.round(amount) : null;
  return `${sum ? `Оплатити ${sum} грн карткою онлайн 👇` : "Оплатити карткою онлайн 👇"}\n${payUrl}\nApple Pay · Google Pay · картка\n\n${PAID_BY_LINK_NOTE}`;
}

/** Після оплати за посиланням: чек не потрібен — банк повідомляє нам сам. */
export const PAID_BY_LINK_NOTE = "Після оплати ми одразу побачимо платіж — чек надсилати не потрібно 🫶🏼";

/** Подяка після оплати / підтвердження — дослівно. */
export const THANK_YOU = [
  "Відправка 1-2 дні",
  "",
  "Дякуємо за Ваше замовлення! 🤍",
  "Ми щиро раді, що Ви обрали саме нас.",
  "Якщо виникнуть питання чи потрібна допомога — завжди на зв’язку.",
  "Гарного дня та приємних покупок! 🧋🫶🏼",
].join("\n");

/** Якщо клієнт не замовив — дослівно. */
export const NOT_ORDERED =
  "Дякуємо за інтерес до нашого товару. Якщо залишились питання або потрібна допомога з вибором — завжди раді допомогти!";

/** Відповідь на чек: дякуємо, менеджер перевірить. Оплату НЕ підтверджуємо автоматично. */
export const RECEIPT_THANKS = "Дякуємо, отримали 🫶🏼 Якщо це чек — менеджер перевірить оплату й підтвердить відправку найближчим часом. Якщо фото про інше — напишіть, будь ласка, кілька слів.";

/** Реквізитів ще немає в CRM — менеджер надішле сам. */
export const REQUISITES_BY_MANAGER = "Посилання на оплату карткою надішле менеджер найближчим часом 🤍";

/** Відповідь на «стоп». */
export const OPT_OUT_REPLY = "Добре, більше не турбуватимемо 🤍 Якщо знадобиться допомога — просто напишіть.";

/** Заперечення — як відповідав магазин (для промпту ШІ). */
export const OBJECTIONS = [
  "«Це оригінал?» → «Так, у нас тільки оригінальна продукція. Замовляємо напряму з офіційного сайту Stanley USA. На товарі є штрих-код, який підтверджує оригінальність. Який саме термокухоль вас цікавить?» За потреби — можемо показати інвойс з офіційного сайту; «Також можемо привезти під замовлення будь-яку модель чи колір з США».",
  "«Чому в іншому магазині дешевше?» → ціна на офіційному сайті Stanley ~45$, нижча ціна — ознака підробки; можемо надіслати відеоогляд-порівняння з підробкою.",
  "«Трубочка не упакована окремо» → Stanley не пакує трубочки окремо в пластик (екологічна політика бренду); якщо є пошкодження — обмін.",
  "«Для гарячих підходить?» → підходять для гарячих і холодних напоїв; для гарячого є моделі без трубочки. Тепло 5–7 год, холод 10–12 год залежно від моделі. Покриття не злазить від окропу.",
  "«Чи влазить в автопідстаканник?» → так, сумісні з автомобільним підстаканником (1.18 л теж).",
  "«Коли буде в наявності?» → чесно: точну дату не вигадуємо («на офіційному сайті зараз немає — не можемо сказати»); пропонуємо «Повідомити, коли з'явиться» (waitlist_subscribe) або привезти під замовлення зі США (це рахує менеджер).",
  "Клієнт за кордоном / не може забрати зараз → «Ви можете зараз замовити, поки є в наявності, та ми відправимо вам тоді, коли зможете забрати».",
];

// ── Що бот НЕ робить сам: передача менеджеру ─────────────────────────────

export type HandoffReason =
  | "b2b"
  | "engraving"
  | "collab"
  | "us_order"
  | "return"
  | "payment_failed"
  | "discount"
  | "complaint"
  | "human_requested"
  | "stock_unknown"
  | "requisites_missing"
  | "uncertain"
  | "other";

export const HANDOFF_LABEL: Record<HandoffReason, string> = {
  b2b: "опт / корпоратив",
  engraving: "гравіювання",
  collab: "бартер / співпраця",
  us_order: "замовлення зі США",
  return: "повернення / брак / обмін",
  payment_failed: "платіж не пройшов",
  discount: "знижка",
  complaint: "скарга",
  human_requested: "клієнт просить менеджера",
  stock_unknown: "уточнити наявність",
  requisites_missing: "посилання на оплату не створилось",
  uncertain: "ШІ не впевнений",
  other: "інше",
};

/** Умови замовлення зі США (бот може пояснити, розрахунок — менеджер). */
export const US_ORDER_TERMS =
  "Під замовлення зі США 🇺🇸: передоплата 50% карткою онлайн, доставка ~14 робочих днів (рідко до 30 через митницю). Передоплата не повертається при відмові, бо товар замовляється індивідуально для Вас.";

type HandoffRule = {
  reason: HandoffReason;
  /** Перевіряється для кожного речення окремо. */
  test: (sentence: string) => boolean;
  reply: string;
  draft: string;
  /** Лише покликати менеджера: ШІ лишається в розмові. */
  keepAi?: boolean;
};

const has = (re: RegExp) => (s: string) => re.test(s);
/** Питання «на майбутнє», а не скарга: «Чи можна обміняти, якщо не підійде?», «Кришка не протікає?». */
const QUESTION = /\?|^[^\p{L}]*(?:а\s+|і\s+|и\s+|та\s+)?(?:чи|якщо|як|яка|який|яке|які|скільки|хто|раптом|если|можно ли|как|какие)(?!\p{L})/iu;
/** Ознаки, що товар уже в клієнта або він просить конкретної дії. */
const HAS_ITEM = /прийшо?[вл]|приїха|отрима(?:в|ла|ли|но)|привезли|(?<!\p{L})(?:купи(?:в|ла|ли)|замовля(?:в|ла|ли)|замови(?:в|ла|ли))(?!\p{L})|(?<!\p{L})(?:мій|моя|мою|моє|моєї|вже|уже|вчора|сьогодні|хочу|хотіл|хотів|потрібно|треба)(?!\p{L})|зламал|тріс|пришл[аио]|пришел|получил/iu;
const real = (s: string) => !QUESTION.test(s) || (HAS_ITEM.test(s) && !/(?<!\p{L})(?:якщо|раптом|если)(?!\p{L})/iu.test(s));
const RETURN_ASK = /(?<!\p{L})(?:поверн(?:ення|ути|у|іть)|вернуть|возврат\p{L}*|обмін(?!\s+на\s+контент)|обміну|обміня\p{L}*|обменя\p{L}*)(?!\p{L})/iu;
const DEFECT = /(?<!\p{L})(?:брак(?:ом|у|и)?(?!\p{L})|бракован)|пошкодж|подряпин|(?<!(?:не|без)\s+)(?:п(?:р|і)о?тіка|протека)|не\s+(?:працює|работает)|зламал|тріснут|(?<!\p{L})тріщин/iu;

/**
 * Явні випадки «до менеджера» — перевіряються ДО виклику ШІ (детерміновано): бот коротко відповідає
 * клієнту, ставить «потрібен менеджер», пише чернетку для менеджера й повідомляє адмінів.
 * Порядок важливий: перше правило, що спрацювало.
 */
const HANDOFF_RULES: HandoffRule[] = [
  {
    reason: "payment_failed",
    test: has(/(платіж|оплата|переказ|платеж)[^.!?\n]{0,40}(не пройш|не пройд|повернул|забракова|відхил|не зарах)|забракован\p{L}*\s+(?:платіж|оплат|банк)|(?:посилання|ссылка|лінк)[^.!?\n]{0,30}не\s+(?:працю|відкрива|вантаж|работа|откры)/iu),
    reply: "Дякуємо, що повідомили 🤍 Передаю менеджеру — він перевірить і надішле нове посилання на оплату.",
    draft: "Перепрошуємо за незручність 🤍 Надсилаємо нове посилання на оплату карткою — спробуйте, будь ласка, ще раз (Apple Pay, Google Pay або картка).",
  },
  {
    reason: "return",
    test: (s) => (RETURN_ASK.test(s) || DEFECT.test(s)) && !/(?<!\p{L})(?:сайт|посилання|ссылка)/iu.test(s) && real(s),
    reply: "Дуже шкода, що так сталося 🤍 Передаю менеджеру — він допоможе з обміном найближчим часом.",
    draft: "Таке, на жаль, буває. Надішліть, будь ласка, фото/відео — зробимо обмін. Якщо товар не був у використанні, обміняти можна й на інший (з доплатою різниці).",
  },
  {
    reason: "complaint",
    test: (s) => /верніть гроші|поверніть гроші/iu.test(s) || (/скарг|жахлив|обман|ошукал|шахра|розчарован/iu.test(s) && !/інш(?:ому|ий|их|ого)|друг(?:ом|ой|их)\s+магазин/iu.test(s) && real(s)),
    reply: "Перепрошуємо за незручності 🤍 Передаю менеджеру — він зв'яжеться з Вами найближчим часом.",
    draft: "Перепрошуємо за ситуацію. Розкажіть, будь ласка, що сталося — ми все владнаємо.",
  },
  {
    reason: "engraving",
    test: has(/гравіюв|гравір|гравюр|engrav|іменн(ий|у)\s+напис|нанести\s+(ім|напис|логотип)/i),
    reply: "Так, гравіювання робимо ✨ Передаю менеджеру — він уточнить деталі й надішле макет на перевірку.",
    draft: "Так, робимо гравіювання ✨ Оберіть, будь ласка, шрифт і текст — перед виконанням надішлемо макет на перевірку.",
  },
  {
    reason: "collab",
    test: has(/бартер|співпрац|колаборац|блогер|рекламу\s+у\s+(мене|нас)|обмін\s+на\s+контент/i),
    reply: "Дякуємо за інтерес 💌 Передаю менеджеру — він відповість щодо співпраці.",
    draft: "Ми відкриті до співпраці у форматі бартеру: від нас – товар, від вас – якісний контент. Надішліть, будь ласка, посилання на профіль і статистику.",
  },
  {
    reason: "b2b",
    test: has(/(?<!\p{L})опт(?:ом|у|і|ов\p{L}*)?(?!\p{L})|корпоратив|для\s+(?:компанії|колективу|працівників|співробітників)|юр\.?\s*особ|єдрпоу|рахунок\s+на\s+(?:фоп|тов|компан)|(?<!\d)([1-9]\d{1,3})\s*(?:шт|штук|одиниц)/iu),
    reply: "Так, приймаємо оптові та корпоративні замовлення ✨ Передаю менеджеру — він розрахує умови.",
    draft: "Приймаємо оптові та роздрібні замовлення. Від 10 шт — знижка 200 грн/шт. Оплата буде від фізичної чи юридичної особи? Для індивідуальних замовлень — передоплата 50%.",
  },
  {
    reason: "us_order",
    test: has(/(?:привез|замовити|замовля|викуп|везете|доставите|хочу|можна|можете)[^.!?\n]{0,60}(?:(?<!\p{L})(?:з|із)\s+(?:сша|америки|usa)|під\s+замовлення)|(?:під\s+замовлення)[^.!?\n]{0,40}(?:привез|можна|(?:з|із)\s+(?:сша|америки))|передзамов(?:ити|лення\s+зроб)/iu),
    reply: `${US_ORDER_TERMS}\n\nПередаю менеджеру — він розрахує вартість саме для Вас 🤍`,
    draft: `${US_ORDER_TERMS} Розрахунок вартості: …`,
  },
  {
    reason: "discount",
    test: has(/знижк|скидк|дешевше\s+(можна|буде|зробите)|промокод|акці(я|ї)\s+є/iu),
    keepAi: true,
    reply: "Передаю менеджеру — він підкаже щодо умов 🤍",
    draft: "Знижок зараз немає 🤍 Від 10 шт діє оптова ціна (−200 грн/шт).",
  },
  {
    reason: "human_requested",
    test: has(/(покличте|покликати|дайте|з'єднайте|хочу\s+поговорити\s+з)\s+(менеджер|людин|оператор)|живу\s+людин|(?<!\p{L})менеджер(а|ом|у)?\s*(будь ласка|please)?\s*[.!?]*\s*$/iu),
    reply: "Звісно, передаю менеджеру — він відповість найближчим часом 🤍",
    draft: "",
  },  {
    // Голосове / відео від клієнта (позначка nonTextPlaceholder у presentation/bot/handlers.ts): бот їх не чує — одразу менеджер.
    reason: "other",
    test: has(/\[(голосове повідомлення|відеоповідомлення|відео|аудіо) — бот не може/u),
    keepAi: true,
    reply: "Дякуємо 🤍 Голосові бот не прослуховує — передаю менеджеру. Або напишіть, будь ласка, текстом — відповімо швидше.",
    draft: "",
  },
];

/**
 * Явний випадок «до менеджера» за текстом клієнта (останні повідомлення). null — веде ШІ.
 * 26.12.2026: по реченнях — питання до покупки («Кришка не протікає?», «Чи можна обміняти, якщо не підійде?») веде ШІ.
 */
export function detectHandoff(text: string): { reason: HandoffReason; reply: string; draft: string; keepAi: boolean } | null {
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const r of HANDOFF_RULES) if (sentences.some((x) => r.test(x))) return { reason: r.reason, reply: r.reply, draft: r.draft, keepAi: r.keepAi === true };
  return null;
}

/**
 * 27.12.2026 (власник): в Instagram / Facebook перше повідомлення ШІ каже, що це автоматичний помічник.
 * Додає сервер (не модель), перед текстом — щоб відповідь закінчувалась своїм питанням.
 */
export const AI_DISCLOSURE = "🤖 Вам відповідає автоматичний помічник StanSmay. Потрібна людина — напишіть «менеджер».";
/** Повторюємо, якщо розмова поновилась через стільки часу. */
export const AI_DISCLOSURE_EVERY_MS = 7 * 86_400_000;

/** «Стоп» / відписка: більше жодних нагадувань і розсилок. */
export function isOptOut(text: string): boolean {
  return /^\s*(\/?stop|стоп|stop|відпишіть|відписатись|відписатися|не пишіть( мені)?|отпишите|не пишите)\s*[.!]*\s*$/i.test(text);
}

/** Вкладення, схоже на чек: фото чи файл (PDF). Текст без вкладення чеком не вважаємо. */
export function isReceiptAttachment(meta: Record<string, unknown> | null | undefined): boolean {
  if (!meta) return false;
  const kinds = Array.isArray(meta.attachments) ? (meta.attachments as unknown[]).map((x) => String(x).toLowerCase()) : [];
  if (kinds.some((k) => k === "image" || k === "photo" || k === "file" || k === "document" || k === "pdf")) return true;
  return meta.hasAttachments === true && !kinds.length;
}

/**
 * Чи вважати вкладення чеком. 26.12.2026: фото з підписом читаємо за підписом («Є такий колір?» — не чек);
 * без підпису — чек лише коли є неоплачене замовлення (це перевіряє HandleIncomingMessageUseCase).
 */
export function looksLikeReceipt(text: string, meta: Record<string, unknown> | null | undefined): boolean {
  if (!isReceiptAttachment(meta)) return false;
  const caption = text.replace(/\[(?:фото|файл|вкладення)[^\]]*\]/giu, "").trim();
  if (!/\p{L}|\d/u.test(caption)) return true;
  if (/\?/.test(caption) || /не\s+(?:оплач|сплач|можу\s+оплат|проход)/iu.test(caption)) return false;
  return /(?<!\p{L})(?:чек|квитанц|оплатил|оплати(?:в|ла|ли)|оплачен|оплата|сплати(?:в|ла|ли)|сплачен|переказа|перевел|скинул|скину(?:в|ла)|готово)/iu.test(caption);
}

// ── Воронка (для нагадування через 24 год) ───────────────────────────────

export type FunnelStage = "asked" | "form" | "total" | "requisites" | "ordered";
const STAGE_RANK: Record<FunnelStage, number> = { asked: 0, form: 1, total: 2, requisites: 3, ordered: 4 };

/** Новий крок воронки — лише вперед (ordered — кінцевий). */
export function advanceStage(cur: string | null | undefined, next: FunnelStage): FunnelStage {
  const c = (cur ?? null) as FunnelStage | null;
  if (c && STAGE_RANK[c] !== undefined && STAGE_RANK[c] >= STAGE_RANK[next]) return c;
  return next;
}

/** Що бот щойно зробив у відповіді: попросив форму / назвав суму. */
export function stageFromReply(text: string): FunnelStage | null {
  if (/До сплати\s+\d/i.test(text)) return "total";
  if (/ПІБ/.test(text) && /(Відділення|відділення)/.test(text) && /(Номер телефону|телефон)/i.test(text)) return "form";
  return null;
}

/** Етапи, після яких клієнт «почав замовлення» (просили форму / отримав суму / реквізити). */
export const STARTED_STAGES: readonly FunnelStage[] = ["form", "total", "requisites"];

export type FollowUpConv = {
  channel: string;
  funnelStage: string | null;
  funnelAt: Date | null;
  followUpAt: Date | null;
  optOut: boolean;
  handoffReason: string | null;
  aiEnabled: boolean;
  lastMessageAt: Date;
  /** Останнє повідомлення в діалозі — від нас (клієнт не відповів). */
  lastFromUs: boolean;
  /** У діалозі вже є замовлення. */
  hasOrder: boolean;
};

export const FOLLOW_UP_AFTER_MS = 24 * 3_600_000;
/** Нагадуємо лише в межах тижня — старі розмови не чіпаємо. */
export const FOLLOW_UP_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const QUIET_FROM = 21;
export const QUIET_TO = 10;

/** Чи можна зараз писати (10:00–21:00 за Києвом). */
export function inSendWindow(now: Date): boolean {
  const h = kyivHour(now);
  return h >= QUIET_TO && h < QUIET_FROM;
}

/** Нагадування: один раз, ~24 год після останньої відповіді, лише Telegram, не після «стоп» і не в передачі менеджеру. */
export function followUpDue(c: FollowUpConv, now: Date): { due: boolean; why: string } {
  if (c.channel !== "TELEGRAM") return { due: false, why: "channel" };
  if (c.followUpAt) return { due: false, why: "already_sent" };
  if (c.optOut) return { due: false, why: "opt_out" };
  if (c.handoffReason || !c.aiEnabled) return { due: false, why: "handoff" };
  if (c.hasOrder || c.funnelStage === "ordered") return { due: false, why: "ordered" };
  if (!c.funnelStage || !STARTED_STAGES.includes(c.funnelStage as FunnelStage)) return { due: false, why: "not_started" };
  if (!c.lastFromUs) return { due: false, why: "customer_wrote_last" };
  const age = now.getTime() - c.lastMessageAt.getTime();
  if (age < FOLLOW_UP_AFTER_MS) return { due: false, why: "too_early" };
  if (age > FOLLOW_UP_MAX_AGE_MS) return { due: false, why: "too_old" };
  if (!inSendWindow(now)) return { due: false, why: "quiet_hours" };
  return { due: true, why: "ok" };
}

/** Текст нагадування — коротко, тепло, голосом магазину. */
export function followUpText(stage: string | null, now: Date): string {
  const hi = greeting(now);
  const body =
    stage === "requisites"
      ? "Нагадуємо про Ваше замовлення 🤍 Якщо вже оплатили — надішліть, будь ласка, чек, і ми підготуємо відправку."
      : stage === "total"
        ? "Нагадуємо про Ваше замовлення 🤍 Ваш колір ще чекає на Вас."
        : "Ви цікавились нашими термокухлями 🧋 Якщо зручно — напишіть ПІБ, місто, відділення НП і телефон, і ми все оформимо.";
  return `${hi}! ${body}\n\nЯкщо залишились питання — завжди раді допомогти. Як вам буде зручніше?\n(Щоб більше не отримувати нагадувань, напишіть «стоп».)`;
}

// ── Запобіжники відповіді ШІ ─────────────────────────────────────────────

const IBAN_RE = /\bUA\s?\d{2}(?:\s?\d){25}\b/gi;
const CARD_RE = /\b(?:\d[ -]?){15}\d\b/g;

/**
 * 19.12.2026 (власник): бот / ШІ реквізити не надсилає НІКОЛИ — оплата в боті, Mini App і на сайті лише за
 * посиланням Mono; реквізити ФОП для Instagram надсилають менеджери вручну. Тому будь-який IBAN або номер картки
 * у відповіді ШІ (і вигаданий, і збережений у налаштуваннях) — порушення: відповідь не надсилаємо.
 * `_requisites` лишився в сигнатурі для сумісності з викликами; на результат не впливає.
 */
export function paymentDetailsLeak(text: string, _requisites?: string | null): string | null {
  for (const re of [IBAN_RE, CARD_RE]) {
    const m = text.match(re)?.[0];
    if (m) return m.replace(/[\s-]/g, "");
  }
  return null;
}

/** Українські назви кольорів → англійські (як у каталозі). Для перевірки «є в наявності». */
export const COLOR_UK: Record<string, string[]> = {
  рожев: ["rose", "pink", "blossom", "chantilly"],
  пудров: ["rose", "pink", "blossom"],
  чорн: ["black"],
  кремов: ["cream"],
  ваніл: ["cream"],
  молочн: ["cream", "milky"],
  біл: ["white", "frost"],
  бузков: ["lilac"],
  лавандов: ["lilac", "lavender"],
  блакитн: ["blue", "ice", "frost"],
  оливков: ["pine", "spring", "green", "olive"],
  м_ятн: ["seaglass", "mint", "spring"],
  попеляст: ["ash"],
  персиков: ["peach"],
  сір: ["ash", "stone", "mist"],
};

/**
 * ШІ стверджує «є в наявності» про колір, якого в каталозі CRM немає в наявності (або немає взагалі)?
 * Повертає назву кольору-порушника або null. Речення з «немає / нема / закінчив» не рахуються.
 */
export function stockClaimIssue(text: string, catalog: ReadonlyArray<{ color: string | null; inStock: boolean }>): string | null {
  const sentences = text.split(/(?<=[.!?\n])\s*/);
  const byColor = (en: string) => catalog.filter((c) => (c.color ?? "").toLowerCase().includes(en));
  for (const s of sentences) {
    const low = s.toLowerCase();
    if (!/(є|маємо)\s+(в|у)\s+наявност|(в|у)\s+наявності\s+(є|зараз)/.test(low)) continue;
    if (/(немає|нема|не\s+має|закінчи|відсутн)/.test(low)) continue;
    for (const [uk, ens] of Object.entries(COLOR_UK)) {
      const stem = uk.replace("_", "'");
      if (!low.includes(stem) && !low.includes(uk.replace("_", "’")) && !low.includes(uk.replace("_", ""))) continue;
      const items = ens.flatMap(byColor);
      if (!items.some((i) => i.inStock)) return stem;
    }
    for (const c of catalog) {
      const en = (c.color ?? "").toLowerCase();
      if (en.length < 3 || !low.includes(en)) continue;
      if (!catalog.some((x) => (x.color ?? "").toLowerCase() === en && x.inStock)) return c.color!;
    }
  }
  return null;
}

// ── Причина втрати клієнта (для «Клієнти» → аналітика) ───────────────────

export type LossReason = "no_stock" | "originality" | "price" | "prepayment" | "think";
export const LOSS_LABEL: Record<LossReason, string> = {
  no_stock: "немає в наявності",
  originality: "сумнів в оригінальності",
  price: "ціна",
  prepayment: "передоплата",
  think: "«подумаю»",
};

/** Остання за часом причина з повідомлень клієнта (правила; без ШІ). */
export function lossReasonFromTexts(customerTexts: string[]): LossReason | null {
  let found: LossReason | null = null;
  for (const raw of customerTexts) {
    const t = raw.toLowerCase();
    if (/подума(ю|єм)|трохи\s+згодом|трошки\s+згодом|пізніше\s+напишу|ще\s+не\s+вирішил/.test(t)) found = "think";
    else if (/передоплат|без\s+передоплати|наперед\s+не/.test(t)) found = "prepayment";
    else if (/оригінал|підробк|паль|фейк|копія/.test(t)) found = "originality";
    else if (/дорого|дешевше|знижк|задорого/.test(t)) found = "price";
    else if (/коли\s+(буде|з'явиться|з’явиться)|немає\s+в\s+наявност|чи\s+буде\s+ще|шукаю\s+саме/.test(t)) found = "no_stock";
  }
  return found;
}

export { PREPAY_MIN };
