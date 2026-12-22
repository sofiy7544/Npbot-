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
 *  - інакше → немає (посилка без оплати при отриманні).
 * Номери телефонів із тексту прибираємо, щоб їхні цифри не стали сумою.
 */

export interface TextCod {
  /** Сума накладеного платежу, грн; null — ТТН без накладеного платежу. */
  amount: number | null;
  /** У тексті наложка є, а суми немає — ТТН створювати не можна. */
  missing: boolean;
  /** Що показати людині перед «✅ Створити ТТН», коли суму довелось вирахувати або текст суперечливий. */
  note: string | null;
}

const L = "\\p{L}";
const NUM = "(\\d{2,6})";
const COD_WORD =
  `(?<!${L})(?:на[лд]ожк${L}*|накладк${L}*|наклад[еі]н${L}*(?:\\s+плат[іе]ж${L}*)?|наложен${L}*(?:\\s+плат[іеё]ж${L}*)?` +
  `|п[іи]сляплат${L}*|cod(?!${L})|(?:оплат${L}*\\s+)?при\\s+(?:отриман|получен)${L}*|оплат${L}*\\s+на\\s+(?:пошт|в[іи]дд[іи]л)${L}*)`;
const SEP = "\\s*[:=–—-]?\\s*";

const COD_RE = new RegExp(COD_WORD, "iu");
const NEG_RE = new RegExp(`(?<!${L})(?:без|не)\\s+${COD_WORD}`, "iu");
const COD_NUM_RE = new RegExp(`${COD_WORD}${SEP}${NUM}(?!\\d)`, "iu");
const NUM_COD_RE = new RegExp(`(?:(?<!\\d)${NUM}\\s*(?:грн\\.?|₴|uah)\\s*|(?:^|[,;])\\s*${NUM}\\s+)${COD_WORD}`, "iu");
const SHORT_RE = new RegExp(`(?<!${L})(?:опл(?!ач)${L}*|нал|нл)\\.?${SEP}${NUM}(?!\\d)`, "iu");
const PREPAY_RE = new RegExp(`(?<!${L})(?:передоплат|предоплат|аванс|завдат)${L}*${SEP}${NUM}(?!\\d)`, "iu");
const PREPAY_WORD_RE = new RegExp(`(?<!${L})(?:передоплат|предоплат|аванс|завдат)`, "iu");
const PAID_RE = new RegExp(`(?<!${L})(?:оплачен|сплачен|проплачен|paid|карт[каиіоу]|онлайн|liqpay|приват|mono|безгот[іи]в)`, "iu");

/** Прибирає з тексту номери телефонів (10+ цифр поспіль із пробілами, дужками, дефісами). */
export function stripPhones(text: string): string {
  return text.replace(/[+(]?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 10 ? " " : m));
}

export function codFromOrderText(raw: string, cost: number | null | undefined): TextCod {
  // Рядки тримаємо окремо: число з сусіднього рядка («Київ 70» / «наложка») — не сума наложки.
  const lines = stripPhones(raw).split(/[\r\n]+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = lines.join(" ");
  const none: TextCod = { amount: null, missing: false, note: null };
  if (NEG_RE.test(text)) return none;

  const paid = PAID_RE.test(text);
  let explicit: RegExpMatchArray | null = null;
  for (const line of lines) if ((explicit = line.match(COD_NUM_RE))) break;
  if (!explicit) for (const line of lines) if ((explicit = line.match(NUM_COD_RE))) break;
  if (explicit) {
    const amount = Number(explicit[1] ?? explicit[2]);
    return { amount, missing: false, note: paid ? "У тексті є і накладений платіж, і оплата — перевірте суму накладеного платежу" : null };
  }

  if (COD_RE.test(text)) {
    if (!cost || cost <= 0) return { amount: null, missing: true, note: "У тексті накладений платіж, але суми не знайшов — допишіть, напр. «наложка 2800»" };
    const prepay = Number(text.match(PREPAY_RE)?.[1] ?? 0);
    if (prepay > 0 && prepay < cost) {
      return { amount: cost - prepay, missing: false, note: `Накладений платіж пораховано: сума ${cost} − передоплата ${prepay}. Перевірте` };
    }
    return { amount: cost, missing: false, note: paid ? "У тексті є і накладений платіж, і оплата — перевірте суму накладеного платежу" : null };
  }

  if (!paid && !PREPAY_WORD_RE.test(text)) {
    const short = text.match(SHORT_RE);
    if (short) return { amount: Number(short[1]), missing: false, note: null };
  }
  return none;
}
