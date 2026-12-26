/**
 * Накладений платіж для ТТН, створеної з тексту замовлення в чаті (доріжка «текст → ✅ Створити ТТН»).
 *
 * Аудит 22.12.2026: така ТТН ішла в Нову пошту БЕЗ накладеного платежу, хоча в тексті було «наложка 2800», а
 * картка показувала «Накладений». Тепер суму визначає це правило, картка показує рівно те, що піде в ТТН,
 * і без суми ТТН з наложкою не створюється.
 *
 * Правила (текст → сума накладеного платежу):
 *  - «без наложки / без післяплати / не наложка» → немає;
 *  - слово про наложку з числом поруч У ТОМУ Ж РЯДКУ («наложка 1600», «накладений платіж 2400», «2800 грн наложкою»,
 *    «оплата при отриманні 2500», «cod 2100») → це число, навіть якщо поруч є передоплата. Число ПЕРЕД словом
 *    рахується лише з «грн / ₴» або на початку рядка чи після коми («2800 наложка»): у «Київ 70 наложка»
 *    70 — номер відділення, а не сума;
 *  - слово про наложку без числа → сума замовлення мінус передоплата з тексту (із позначкою «перевірте»);
 *    суми немає → `missing` (ТТН не створюємо, просимо дописати);
 *  - скорочення «опл 2200» / «нал 1800» (так пишуть у чаті про оплату при отриманні) → це число, якщо в тексті
 *    немає «оплачено / карткою / передоплата»;
 *  - 26.12.2026: «залишок / решта / доплата 1799», «до сплати 1799», «сума 1999, передоплата 200» → теж наложка (решта);
 *    суми, написані з пробілом чи крапкою («2 200», «2.200»), спершу склеює normalizeSums;
 *  - суми немає зовсім і про оплату нічого не сказано → `missing`: ТТН на 1 ₴ не створюємо, питаємо вартість;
 *  - інакше → немає (посилка без оплати при отриманні).
 * Номери телефонів із тексту прибираємо, щоб їхні цифри не стали сумою.
 */

export interface TextCod {
  /** Сума накладеного платежу, грн; null — ТТН без накладеного платежу. */
  amount: number | null;
  /** Суми не вистачає або вона незрозуміла — ТТН створювати не можна (що саме — у note). */
  missing: boolean;
  /** Що показати людині перед «✅ Створити ТТН», коли суму довелось вирахувати або текст суперечливий. */
  note: string | null;
}

const L = "\\p{L}";
const NUM = "(\\d{2,6})";
const CUR = "(?:грн\\.?|гривень|гривні|₴|uah)";
/** Решта після передоплати. */
const REST_WORD = `(?<!${L})(?:залишок|залишк${L}*|решт[аиу](?!${L})|остат(?:ок|к${L}*)|осталось|доплат${L}*)`;
const STRONG_WORD =
  `(?<!${L})(?:на[лд]ожк${L}*|накладк${L}*|наклад[еі]н${L}*(?:\\s+плат[іе]ж${L}*)?|наложен${L}*(?:\\s+плат[іеё]ж${L}*)?` +
  `|п[іи]сляплат${L}*|cod(?!${L})|(?:оплат${L}*\\s+)?при\\s+(?:отриман|получен)${L}*|оплат${L}*\\s+на\\s+(?:пошт|в[іи]дд[іи]л)${L}*` +
  `|(?:до\\s+сплати|к\\s+оплате)(?!${L}))`;
const COD_WORD = `(?:${STRONG_WORD}|${REST_WORD})`;
const WHERE = `(?:\\s+(?:на\\s+(?:нов[іо][йї]\\s+)?(?:пошт|почт|в[іи]дд[іи]л)${L}*|при\\s+(?:отриман|получен)${L}*|на\\s+нп(?!${L})))?`;
const SEP = "\\s*[:=–—-]?\\s*";

const COD_RE = new RegExp(COD_WORD, "iu");
const REST_RE = new RegExp(REST_WORD, "iu");
const NEG_RE = new RegExp(`(?<!${L})(?:без|не)\\s+${COD_WORD}|${COD_WORD}${WHERE}${SEP}0(?![\\d.,])`, "iu");
const COD_NUM_RE = new RegExp(`${COD_WORD}${WHERE}${SEP}${NUM}(?!\\d)`, "iu");
const NUM_COD_RE = new RegExp(`(?:(?<!\\d)${NUM}\\s*${CUR}\\s*|(?:^|[,;])\\s*${NUM}\\s+)${STRONG_WORD}`, "iu");
const SHORT_RE = new RegExp(`(?<!${L})(?:опл(?!ач)${L}*|нал|нл)\\.?${SEP}${NUM}(?!\\d)`, "iu");
const PREPAY_WORD = `(?<!${L})(?:передоплат|предоплат|аванс|завдат|внесл|внесен|вн[іе]с(?!${L}))${L}*`;
const PREPAY_RE = new RegExp(`${PREPAY_WORD}${SEP}${NUM}(?!\\d)(?:\\s*${CUR})?`, "iu");
const NUM_PREPAY_RE = new RegExp(`(?<!\\d)${NUM}\\s*(?:${CUR}\\s*)?${PREPAY_WORD}`, "iu");
const PAID_PART_RE = new RegExp(`(?<!${L})(?:оплачен|сплачен|сплатил|оплатил)${L}*${SEP}${NUM}(?!\\d)(?:\\s*${CUR})?`, "iu");
const PREPAY_WORD_RE = new RegExp(PREPAY_WORD, "iu");
const PAID_RE = new RegExp(`(?<!${L})(?:оплачен|сплачен|проплачен|paid|карт[каиіоу]|онлайн|liqpay|приват|mono|безгот[іи]в)`, "iu");

const PHONE = /(?<!\d)(?:\+?3?8[\s(-]*)?\(?0(?:[\s()-]*\d){9}(?!\d)/g;

/** Прибирає з тексту номери телефонів (10+ цифр поспіль із пробілами, дужками, дефісами). */
export function stripPhones(text: string): string {
  return text.replace(PHONE, " ; ").replace(/[+(]?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 10 ? " " : m));
}

// ── Суми з пробілом: «2 200 ₴», «2.200», «2,200» ──
const SUM_BEFORE = new RegExp(
  `(?:${COD_WORD}${WHERE}|${PREPAY_WORD}|(?<!${L})(?:сум[аиоу]|ц[іе]н[аиоу]|варт[іо]ст${L}*|опл${L}*|сплачен${L}*|нал|cost|price|разом|всього|итого))\\.?${SEP}$`,
  "iu",
);
const BRANCH_BEFORE = new RegExp(`(?:(?<!${L})(?:в[іи]д${L}*|отд${L}*|поштомат${L}*|почтомат${L}*|н\\.?\\s?п|нов${L}*\\s+по[шч]т${L}*|no)\\.?|№|#)\\s*$`, "iu");
const CITY_BEFORE = new RegExp(`(?<!${L})\\p{Lu}[${L}'’ʼ-]*\\s*$`, "u");
const THOUSANDS = /(?<![\d.,])([1-9]\d?)([ \t\u00a0\u202f\u2009.,])(\d{3})(?![\d]|[.,]\d{3})(?!\s*(?:кг|kg|мл|ml|г(?!\p{L})))/gu;
const MONEY_AFTER = new RegExp(`^\\s*(?:${CUR}|${STRONG_WORD})`, "iu");

/**
 * «2 200 ₴» → «2200 ₴». Телефони не чіпаємо. Якщо перше число може бути номером відділення («Київ 5 200 грн»),
 * не вгадуємо: ambiguous — той шматок тексту, який треба переписати без пробілу.
 */
export function normalizeSums(raw: string): { text: string; ambiguous: string | null } {
  const phones: string[] = [];
  let ambiguous: string | null = null;
  const text = raw
    .replace(PHONE, (m) => `\u0001${String.fromCharCode(0xe000 + phones.push(m) - 1)}\u0001`)
    .split(/(\r?\n)/)
    .map((line) =>
      line.replace(THOUSANDS, (m: string, a: string, sep: string, b: string, at: number) => {
        const before = line.slice(0, at);
        const money = MONEY_AFTER.test(line.slice(at + m.length));
        if (SUM_BEFORE.test(before)) return a + b;
        if (BRANCH_BEFORE.test(before) || CITY_BEFORE.test(before)) {
          if (money) ambiguous = m;
          return m;
        }
        // Крапка чи кома між цифрами без грошей поруч — може бути вага, дата чи номер.
        if (/[.,]/.test(sep) && !money) return m;
        const alone = /(?:^|[,;:(\u0001]|[^\p{L}\d\s])\s*$/u.test(before);
        return money || alone ? a + b : m;
      }),
    )
    .join("")
    .replace(/\u0001([\ue000-\uf8ff])\u0001/g, (_m, c: string) => phones[c.charCodeAt(0) - 0xe000] ?? "");
  return { text, ambiguous };
}

/** Текст без сум передоплати: щоб «передоплата 200 грн» не стала вартістю посилки. */
export function stripPrepay(text: string): string {
  return text.replace(new RegExp(PREPAY_RE.source, "giu"), ",");
}

export function codFromOrderText(raw: string, cost: number | null | undefined): TextCod {
  if (!raw.trim()) return { amount: null, missing: false, note: null };
  const norm = normalizeSums(raw);
  // Рядки тримаємо окремо: число з сусіднього рядка («Київ 70» / «наложка») — не сума наложки.
  const lines = stripPhones(norm.text).split(/[\r\n]+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = lines.join(" ");
  const none: TextCod = { amount: null, missing: false, note: null };
  const ask = (note: string): TextCod => ({ amount: null, missing: true, note });
  if (norm.ambiguous) return ask(`Незрозуміла сума «${norm.ambiguous}» — напишіть її без пробілу, напр. «наложка 2800»`);
  if (NEG_RE.test(text)) return none;

  const paid = PAID_RE.test(text);
  const rest = REST_RE.test(text);
  const prepay = Number((text.match(PREPAY_RE) ?? text.match(NUM_PREPAY_RE) ?? (rest ? text.match(PAID_PART_RE) : null))?.[1] ?? 0);
  // Сума передоплати не має стати наложкою: «передоплата 200 грн, решта на пошті».
  const clean = lines.map((l) => (rest ? stripPrepay(l).replace(PAID_PART_RE, ",") : stripPrepay(l)));
  let explicit: RegExpMatchArray | null = null;
  for (const line of clean) if ((explicit = line.match(COD_NUM_RE))) break;
  if (!explicit) for (const line of clean) if ((explicit = line.match(NUM_COD_RE))) break;
  if (explicit) {
    const amount = Number(explicit[1] ?? explicit[2]);
    const whole = prepay > 0 && amount === cost && !rest;
    return {
      amount,
      missing: false,
      note: paid
        ? "У тексті є і накладений платіж, і оплата — перевірте суму накладеного платежу"
        : whole ? `Перевірте накладений платіж: ${amount} ₴ — це вже без передоплати ${prepay} ₴?` : null,
    };
  }

  const left = (sum: number): TextCod => ({ amount: sum - prepay, missing: false, note: `Накладений платіж пораховано: сума ${sum} − передоплата ${prepay}. Перевірте` });
  if (COD_RE.test(text)) {
    if (!cost || cost <= 0) return ask("У тексті накладений платіж, але суми не знайшов — допишіть, напр. «наложка 2800»");
    if (prepay > 0 && prepay < cost) return left(cost);
    if (rest) return ask("Написано про решту, але скільки вже сплачено — незрозуміло. Допишіть суму на пошті, напр. «наложка 1800»");
    return { amount: cost, missing: false, note: paid ? "У тексті є і накладений платіж, і оплата — перевірте суму накладеного платежу" : null };
  }

  if (prepay > 0) {
    if (!cost || cost <= 0) return ask("Є передоплата, а вартості посилки немає — допишіть, напр. «сума 2000, передоплата 200»");
    return prepay < cost ? left(cost) : none;
  }
  if (!paid && !PREPAY_WORD_RE.test(text)) {
    const short = text.match(SHORT_RE);
    if (short) return { amount: Number(short[1]), missing: false, note: null };
    if (!cost || cost <= 0) return ask("Яка вартість посилки? Допишіть суму, напр. «сума 2000» або «наложка 2000»");
  }
  return none;
}
