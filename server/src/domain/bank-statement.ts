/**
 * 19.12.2026 (власник): клієнти з Instagram платять переказом на рахунок ФОП (monobank). Сервер сам читає виписку
 * (особистий API monobank, опитування — вебхук без підпису, його можна підробити) і шукає, за яке замовлення платіж.
 *
 * ГОЛОВНЕ — гроші: хибний збіг = посилка поїде без наложки = втрачені гроші. Тому:
 *  - ігноруємо все, що не схоже на переказ від людини: розрахунки еквайрингу Mono (вони дублюють оплати за
 *    посиланням, які вже записано), перекази між власними рахунками, кешбек, повернення, витрати, не гривні;
 *  - автоматично записуємо, лише коли ОДНЕ замовлення чекає рівно таку суму І є сильна ознака: номер замовлення
 *    з префіксом (SB / СБ / № / # / «замовлення» / «заказ» / «order») у коментарі / призначенні, або коментар — лише
 *    номер (3–7 цифр), або прізвище клієнта в імені платника / коментарі (і ім'я платника не інше);
 *    голі цифри з опису (маски карток, дати, телефони, відділення) — НІКОЛИ не ознака;
 *  - передоплату в замовленні внесено вручну (не автоматично з відомим переказом / інвойсом) — лише вручну:
 *    можливо, це той самий переказ (інакше гроші врахуємо двічі);
 *  - інакше — одне повідомлення менеджерам «схоже на …, перевірте й позначте в CRM». Мовчки пропускаємо лише
 *    витрати, не гривні, еквайринг, кешбек і перекази між власними рахунками.
 * Чисті функції без бази й мережі.
 */
import { esc } from "../shared/html.js";
import { exactDueAmounts, type IncomingPaymentView } from "./incoming-payment.js";

export const UAH = 980;

/** Рядок виписки monobank (GET /personal/statement/{account}/{from}/{to}). Суми — у копійках. */
export type StatementItem = {
  id: string;
  time: number; // unix, секунди
  description?: string;
  comment?: string;
  amount: number; // копійки; > 0 — надходження
  operationAmount?: number;
  currencyCode?: number;
  mcc?: number;
  hold?: boolean;
  counterName?: string;
  counterIban?: string;
  counterEdrpou?: string;
  cashbackAmount?: number;
};

/** Що відомо про власника рахунку (з client-info) — щоб відкинути перекази самому собі. */
export type OwnAccounts = { ibans: readonly string[]; ownerName?: string | null };

export type IncomingTransfer = {
  txId: string;
  time: number;
  amountUah: number;
  /** Ціла сума в гривнях (без копійок) — інакше «рівно за рахунком» не буває. */
  whole: boolean;
  payer: string; // ім'я платника (з counterName або «Від: …» в описі), може бути ""
  ibanLast4: string; // "" — немає
  text: string; // коментар + призначення — для пошуку номера замовлення й прізвища
  /** Лише коментар платника (без опису банку) — «голий» номер замовлення шукаємо лише тут. */
  comment?: string;
  /** Операція ще не завершена банком («hold») — чекаємо остаточну (той самий id). */
  hold?: boolean;
  /** Лише повідомити менеджеру, автоматично не записувати (юрособа, «hold», без платника, повернення). */
  manualOnly: boolean;
  manualWhy?: ManualWhy | null;
};

export type ManualWhy = "legal" | "hold" | "no_counterpart" | "refund";

export type Classified =
  | { kind: "ignore"; reason: "outgoing" | "currency" | "acquiring" | "own" | "cashback" | "bad" }
  | { kind: "incoming"; transfer: IncomingTransfer };

const ACQUIRING_RE = /еквайр|эквайр|acquir|plata\s*by\s*mono|плата\s*(?:від|от|by)\s*(?:mono|моно)|monopay|mono\s*pay|моно\s*пей|інтернет[-\s]?еквайр/i;
const BANK_NAME_RE = /^(?:ат|ao|ао|тов|пат)?\s*[«"]?\s*(?:універсал\s*банк|универсал\s*банк|universal\s*bank|monobank|монобанк)(?![\p{L}\d])/iu;
const CASHBACK_RE = /кешбе?к|кэшбэк|кешбэк|cashback|cash\s*back/i;
const REFUND_RE = /повернення|возврат|refund|reversal|скасування\s+операц/i;
const OWN_RE = /між\s+(своїми\s+)?рахунками|между\s+(своими\s+)?счетами|own\s+accounts?|з\s+(білої|чорної|своєї)\s+картки|с\s+(белой|черной|своей)\s+карты|переказ\s+на\s+свою\s+картку/i;
const FROM_RE = /^\s*(від|от|from)\s*:?\s*(.+)$/i;

const clean = (s: unknown, max = 300): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const ibanNorm = (s: unknown): string => String(s ?? "").replace(/\s+/g, "").toUpperCase();

/** «…1234» — останні 4 символи IBAN (для CRM і подій; повний IBAN ніде не зберігаємо). */
export function maskIban(iban: string | null | undefined): string {
  const s = ibanNorm(iban);
  return s.length >= 4 ? `…${s.slice(-4)}` : "";
}

/** Для журналу: «І***» — без імен клієнтів. */
export function maskName(name: string | null | undefined): string {
  const s = clean(name, 80);
  return s ? `${s[0]}***` : "";
}

/** Розібрати рядок виписки: що це і чи варто шукати замовлення. */
export function classifyStatementItem(it: StatementItem, own: OwnAccounts): Classified {
  if (!it || typeof it.id !== "string" || !it.id || !Number.isFinite(it.amount) || !Number.isFinite(it.time)) return { kind: "ignore", reason: "bad" };
  if (!(it.amount > 0)) return { kind: "ignore", reason: "outgoing" };
  if (it.currencyCode != null && it.currencyCode !== UAH) return { kind: "ignore", reason: "currency" };
  const description = clean(it.description);
  const comment = clean(it.comment);
  const counterName = clean(it.counterName, 120);
  const counterIban = ibanNorm(it.counterIban);
  const all = `${description} ${comment} ${counterName}`;
  if (ACQUIRING_RE.test(all) || BANK_NAME_RE.test(counterName) || BANK_NAME_RE.test(description)) return { kind: "ignore", reason: "acquiring" };
  if (CASHBACK_RE.test(`${description} ${counterName}`)) return { kind: "ignore", reason: "cashback" };
  const refund = REFUND_RE.test(`${description} ${counterName}`);
  const ownIbans = new Set(own.ibans.map(ibanNorm).filter(Boolean));
  if (counterIban && ownIbans.has(counterIban)) return { kind: "ignore", reason: "own" };
  if (OWN_RE.test(description)) return { kind: "ignore", reason: "own" };
  const from = FROM_RE.exec(description)?.[2]?.trim() ?? "";
  const payer = counterName || from;
  if (own.ownerName && payer && sameName(payer, own.ownerName)) return { kind: "ignore", reason: "own" };
  // Юрособа (ЄДРПОУ 8 цифр), операція ще в «hold», без платника (немає ні імені, ні IBAN, ні «Від: …»),
  // повернення — лише повідомляємо менеджерам (не мовчки: це може бути переказ клієнта), сам не записує.
  const legal = /^\d{8}$/.test(String(it.counterEdrpou ?? "").trim());
  const hold = it.hold === true;
  const manualWhy: ManualWhy | null = legal ? "legal" : hold ? "hold" : !payer && !counterIban ? "no_counterpart" : refund ? "refund" : null;
  return {
    kind: "incoming",
    transfer: {
      txId: it.id.slice(0, 80),
      time: it.time,
      amountUah: Math.round(it.amount) / 100,
      whole: Math.round(it.amount) % 100 === 0,
      payer,
      ibanLast4: maskIban(counterIban),
      text: [comment, description].filter(Boolean).join(" · "),
      comment,
      hold,
      manualOnly: manualWhy != null,
      manualWhy,
    },
  };
}

// ── Імена: «Іваненко» = «IVANENKO» = «Иваненко» ──
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k",
  л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ь: "", ъ: "", ы: "y", э: "e", ю: "iu", я: "ia", ё: "e",
};

/**
 * Грубий «скелет» слова, однаковий для української, російської та латиниці (регістр і транслітерація не важать):
 * кирилицю транслітеруємо, далі однакові правила для всіх (kh→h, ya/ia→a, y/j→i, g→h, подвоєння → одна літера…).
 */
export function nameKey(word: string): string {
  let s = String(word ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = [...s].map((ch) => (ch in CYR ? CYR[ch] : ch)).join("");
  s = s.replace(/[^a-z]/g, "");
  return s
    .replace(/shch|sch/g, "s")
    .replace(/kh/g, "h")
    .replace(/zh/g, "z")
    .replace(/ch/g, "c")
    .replace(/sh/g, "s")
    .replace(/ts|tz/g, "c")
    .replace(/[yj]/g, "i")
    .replace(/i+a/g, "a")
    .replace(/i+u/g, "u")
    .replace(/i+e/g, "e")
    .replace(/g/g, "h")
    .replace(/w/g, "v")
    .replace(/x/g, "ks")
    .replace(/q/g, "k")
    .replace(/(.)\1+/g, "$1");
}

const words = (s: string): string[] => String(s ?? "").split(/[^\p{L}'’ʼ-]+/u).flatMap((w) => w.split("-")).filter(Boolean);

/** Чи є прізвище (≥ 3 літери у «скелеті») серед слів тексту. */
export function textHasLastName(text: string, lastName: string): boolean {
  const key = nameKey(lastName);
  if (key.length < 3) return false;
  return words(text).some((w) => nameKey(w) === key);
}

/** Однакові ПІБ (порядок слів не важить; збіг ≥ 2 слів або одне слово в обох). */
function sameName(a: string, b: string): boolean {
  const ka = new Set(words(a).map(nameKey).filter((x) => x.length >= 2));
  const kb = words(b).map(nameKey).filter((x) => x.length >= 2);
  if (!ka.size || !kb.length) return false;
  const common = kb.filter((x) => ka.has(x)).length;
  return common >= 2 || (common === 1 && ka.size === 1 && kb.length === 1);
}

/** Цифри номера замовлення: «SB-1234» → "1234". */
export function orderDigits(number: string): string {
  return /(\d{2,})\s*$/.exec(String(number ?? ""))?.[1] ?? "";
}

/**
 * Номери замовлень, згадані в тексті: лише з префіксом — «SB-1234», «sb1234», «СБ 1234», «№1234», «#1234»,
 * «замовлення 1234», «заказ 1234», «order 1234». «Голий» номер (bare) — лише коли ВЕСЬ коментар платника — це 3–7 цифр:
 * цифри серед іншого тексту (маски карток «*1234», дати, телефони, «відділення 125») — не номер замовлення.
 */
export function mentionedNumbers(text: string, comment = ""): { prefixed: Set<string>; bare: Set<string> } {
  const prefixed = new Set<string>();
  const bare = new Set<string>();
  const s = String(text ?? "");
  for (const m of s.matchAll(/(?:(?<![\p{L}\d])(?:sb|сб)\s*[-–—№#]?\s*|№\s*|#\s*|(?<![\p{L}])(?:замовлення|замовленя|заказ|order)\s*[№#:]?\s*)(\d{3,7})(?!\d)/giu)) prefixed.add(m[1]!);
  const only = /^\s*(\d{3,7})\s*$/.exec(String(comment ?? ""));
  if (only) bare.add(only[1]!);
  return { prefixed, bare };
}

/** Для події в замовленні: «Прізвище І.» (прізвище клієнта повністю, решта — ініціали). */
export function shortPayer(payer: string, lastName?: string | null): string {
  const ws = clean(payer, 120).split(" ").filter(Boolean);
  if (!ws.length) return "";
  const lk = lastName ? nameKey(lastName) : "";
  let i = lk.length >= 3 ? ws.findIndex((w) => words(w).some((x) => nameKey(x) === lk)) : -1;
  if (i < 0) i = 0;
  const first = ws.find((_, j) => j !== i);
  const initial = first ? (words(first)[0] ?? "").slice(0, 1) : "";
  return `${ws[i]!.slice(0, 40)}${initial ? ` ${initial.toUpperCase()}.` : ""}`;
}

export type CandidateOrder = IncomingPaymentView & {
  id: bigint;
  number: string;
  lastName: string;
  firstName: string;
  createdAt: Date;
  /**
   * Скільки з prepaidAmount записано АВТОМАТИЧНО з відомим переказом / інвойсом (події payment_recorded з txId /
   * invoiceId). Решту внесли вручну — тоді сам не записую (можливо, це той самий переказ).
   */
  autoPrepaid?: number;
};

export const MATCH_WINDOW = {
  /** Замовлення не старші 14 днів до переказу. */
  maxAgeMs: 14 * 24 * 3_600_000,
  /** Замовлення, створене трохи ПІСЛЯ переказу (менеджер вносить його вже після оплати), — до 30 хв. */
  slackMs: 30 * 60_000,
};

export type MatchSignal = "number" | "last_name";

export type ManualReason =
  | "manual_only"
  | "kopecks"
  | "no_candidate"
  | "several"
  | "no_signal"
  | "other_number"
  | "prepaid_manual"
  | "name_mismatch"
  | "record_refused"
  | "error";

export type MatchResult =
  | { kind: "auto"; order: CandidateOrder; signal: MatchSignal; due: number }
  | { kind: "manual"; reason: ManualReason; suggestions: Array<{ order: CandidateOrder; due: number | null }>; detail?: string | null };

/** Яку суму з exactDueAmounts збігається з переказом (або null). */
function dueMatch(o: CandidateOrder, amountUah: number): number | null {
  return exactDueAmounts(o).find((d) => d === amountUah) ?? null;
}

/**
 * Знайти замовлення для переказу. Кандидати — не скасовані, не оплачені NEW/CONFIRMED, створені за 14 днів до
 * переказу (і не пізніше ніж за 30 хв після), сума до сплати = сума переказу (рівно).
 * Авто — лише один кандидат + сильна ознака, і текст не згадує іншого номера замовлення.
 */
export function matchTransfer(t: IncomingTransfer, orders: readonly CandidateOrder[], win = MATCH_WINDOW): MatchResult {
  const at = t.time * 1000;
  const pool = orders.filter((o) => {
    const created = o.createdAt.getTime();
    return !o.isPaid && (o.status === "NEW" || o.status === "CONFIRMED") && created >= at - win.maxAgeMs && created <= at + win.slackMs;
  });
  const nums = mentionedNumbers(t.text, t.comment ?? "");
  const payerKeys = words(t.payer).map(nameKey).filter(Boolean);
  const textKeys = new Set([...payerKeys, ...words(t.text).map(nameKey)]);
  /** Ім'я платника інше, ніж у замовленні (прізвище збіглось): «Петренко Андрій» ≠ «Петренко Олена». */
  const otherFirstName = (o: CandidateOrder): boolean => {
    const fk = nameKey(o.firstName);
    if (fk.length < 2 || payerKeys.length < 2) return false; // ім'я невідоме / у платника одне слово — не порівняти
    if (textKeys.has(fk)) return false;
    // «ПЕТРЕНКО О.» — ініціал збігається.
    const lk = nameKey(o.lastName);
    return !payerKeys.some((k) => k !== lk && k.length === 1 && fk.startsWith(k));
  };
  const signalOf = (o: CandidateOrder): MatchSignal | "name_mismatch" | null => {
    const d = orderDigits(o.number);
    if (d && (nums.prefixed.has(d) || (nums.bare.has(d) && Number(d) !== t.amountUah))) return "number";
    if (textHasLastName(`${t.payer} ${t.text}`, o.lastName)) return otherFirstName(o) ? "name_mismatch" : "last_name";
    return null;
  };
  const byAmount = t.whole ? pool.filter((o) => dueMatch(o, t.amountUah) != null) : [];
  // Підказки менеджеру: спершу збіг суми, потім збіг номера / прізвища (з будь-якою сумою до сплати).
  const hinted = pool.filter((o) => !byAmount.includes(o) && signalOf(o) != null);
  const suggestions = [...byAmount, ...hinted].slice(0, 3).map((o) => ({ order: o, due: dueMatch(o, t.amountUah) ?? (exactDueAmounts(o)[0] ?? null) }));
  if (t.manualOnly) return { kind: "manual", reason: "manual_only", suggestions };
  if (!t.whole) return { kind: "manual", reason: "kopecks", suggestions };
  if (!byAmount.length) return { kind: "manual", reason: "no_candidate", suggestions };
  if (byAmount.length > 1) return { kind: "manual", reason: "several", suggestions };
  const order = byAmount[0]!;
  // Передоплату внесено вручну (не автоматично з відомим переказом) — можливо, це той самий переказ: не рахуємо двічі.
  const paid = Math.max(0, Math.round(order.prepaidAmount));
  if (paid > 0 && paid !== Math.round(order.autoPrepaid ?? 0)) return { kind: "manual", reason: "prepaid_manual", suggestions };
  const signal = signalOf(order);
  if (!signal) return { kind: "manual", reason: "no_signal", suggestions };
  if (signal === "name_mismatch") return { kind: "manual", reason: "name_mismatch", suggestions };
  // У призначенні прямо названо ІНШЕ замовлення — не вгадуємо.
  const mine = orderDigits(order.number);
  if ([...nums.prefixed].some((n) => n !== mine)) return { kind: "manual", reason: "other_number", suggestions };
  return { kind: "auto", order, signal, due: dueMatch(order, t.amountUah)! };
}

// ── Тексти для Telegram (HTML, усе від людей екрановано) ──
const MANUAL_WHY_TEXT: Record<ManualWhy, string> = {
  legal: "Платник — організація",
  hold: "Платіж ще не завершено банком",
  no_counterpart: "У виписці немає ні імені, ні рахунку платника",
  refund: "Схоже на повернення коштів",
};

/** Чому OrderService.recordBankPayment відмовився записати — людською мовою. */
export function refusedText(code: string | null | undefined): string {
  switch (code) {
    case "cancelled": return "замовлення скасоване";
    case "already_paid": return "замовлення вже оплачене";
    case "nothing_due": return "за замовленням уже нічого не винні";
    case "short": return "сума менша, ніж треба";
    case "amount": return "неправильна сума";
    case "not_found": return "замовлення не знайдено";
    case "db.conflict": return "замовлення саме змінювали";
    case "validation.cod_paid_partial": return "наложку не можна позначити оплаченою частково";
    default: return code ? `код ${String(code).slice(0, 40)}` : "невідома причина";
  }
}
const money = (n: number) => `${(Math.round(n * 100) / 100).toLocaleString("uk-UA", { maximumFractionDigits: 2 }).replace(/[\u00a0\u202f]/g, " ")} ₴`;

/** «💳 Надходження на рахунок ФОП … — перевірте й позначте в CRM». */
export function transferNoticeText(t: IncomingTransfer, m: Extract<MatchResult, { kind: "manual" }>, crmUrl?: string | null): string {
  const who = t.payer ? ` від ${esc(t.payer)}` : "";
  const iban = t.ibanLast4 ? ` (рахунок ${esc(t.ibanLast4)})` : "";
  const note = t.text ? `\nКоментар: «${esc(t.text.slice(0, 200))}»` : "";
  const link = (o: CandidateOrder) => (crmUrl ? `<a href="${esc(`${crmUrl}#order-${o.id}`)}">${esc(o.number)}</a>` : esc(o.number));
  const list = m.suggestions.length
    ? `\nСхоже на: ${m.suggestions.map((s) => `${link(s.order)} · ${esc(`${s.order.lastName} ${s.order.firstName}`.trim())}${s.due != null ? ` (до сплати ${money(s.due)})` : ""}`).join("; ")}`
    : "\nЗамовлення з такою сумою не знайшли.";
  const why =
    m.reason === "several" ? "\nКілька замовлень чекають цю суму — сам не обираю."
    : m.reason === "kopecks" ? "\nСума з копійками — сам не записую."
    : m.reason === "manual_only" ? `\n${MANUAL_WHY_TEXT[t.manualWhy ?? "legal"]} — сам не записую.`
    : m.reason === "other_number" ? "\nУ коментарі інший номер замовлення — сам не записую."
    : m.reason === "no_signal" ? "\nСума збігається, але в платежі немає ні номера замовлення, ні прізвища клієнта — сам не записую."
    : m.reason === "prepaid_manual" ? "\nПередоплату вже внесено вручну — можливо, це той самий переказ. Сам не записую."
    : m.reason === "name_mismatch" ? "\nПрізвище збігається, але ім'я платника інше — сам не записую."
    : m.reason === "record_refused" ? `\nСума й ознака збігаються, але записати автоматично не вдалося (${esc(refusedText(m.detail))}) — сам не записую.`
    : m.reason === "error" ? "\n⚠️ помилка обробки — сам не записую."
    : "";
  return `💳 <b>Надходження на рахунок ФОП: ${money(t.amountUah)}</b>${who}${iban}${note}${list}${why}\nПеревірте й позначте оплату в CRM.`;
}

/** «✅ Оплату переказом записано: SB-… · N ₴ · ім'я». */
export function transferRecordedText(t: IncomingTransfer, o: { number: string; id: bigint }, extra: string, crmUrl?: string | null): string {
  const no = crmUrl ? `<a href="${esc(`${crmUrl}#order-${o.id}`)}">${esc(o.number)}</a>` : esc(o.number);
  return `✅ <b>Оплату переказом записано:</b> ${no} · ${money(t.amountUah)}${t.payer ? ` · ${esc(t.payer)}` : ""}\nПереказ на рахунок ФОП (виписка monobank).${extra ? ` ${extra}` : ""}`;
}
