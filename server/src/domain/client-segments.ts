/**
 * Етап 10: сегменти клієнтів за правилами (без ШІ — дешево й передбачувано).
 *
 *   подарунок            — пише, що це подарунок (кому / привід), або тег «подарунок»;
 *   для себе             — «для себе», «собі», зал / офіс / кава щодня; і не подарунок;
 *   чоловік-дарувальник  — подарунок + пише в чоловічому роді («хотів», «замовив») або дарує дружині / дівчині;
 *   повторний            — 2+ замовлення (CRM + архів);
 *   опт                  — 10+ шт в одному замовленні, «опт», «корпоратив», тег «опт».
 * Плюс улюблені кольори (із замовлень і тегів) і причина втрати (для тих, хто так і не купив).
 */
import { COLOR_UK, lossReasonFromTexts, type LossReason } from "./sales-playbook.js";

export const SEGMENTS = ["подарунок", "для себе", "чоловік-дарувальник", "повторний", "опт"] as const;
export type Segment = (typeof SEGMENTS)[number];

export type SegmentInput = {
  tags: readonly string[];
  /** Повідомлення клієнта (останні) і коментарі до замовлень. */
  texts: readonly string[];
  /** Кількість у кожному рядку замовлень. */
  qtys: readonly number[];
  /** Усього замовлень: CRM + архів. */
  orders: number;
  /** Кольори куплених товарів (як у каталозі, англ.). */
  colors: readonly (string | null)[];
  /** Причина, яку вже поставив менеджер / діалог (має пріоритет). */
  lossReason?: string | null;
};

export type SegmentResult = { segments: Segment[]; favColors: string[]; lossReason: LossReason | null };

const GIFT = /подар|подарун|сюрприз|на\s+(день\s+народження|др|миколая|новий\s+рік|8\s+березня|випускн|день\s+вчител)|(?<!\p{L})(для|кохан\w*)\s+(дружин|дівчин|мам|донь|доч|сина|сестр|чоловік|хлопц|подруг|колег|вчител|бабус|коханої)|дружині|дівчині|мамі|доньці|дочці|сестрі|подрузі|колегам/iu;
const SELF = /для\s+себе|(?<!\p{L})собі(?!\p{L})|для\s+(залу|спорту|тренуван|роботи|офісу)|в\s+(зал|офіс)|на\s+кожен\s+день|щодня/iu;
const MALE = /(?<!\p{L})(я\s+)?(хотів|замовив|купив|вирішив|подумав|забув|оплатив|отримав|відправив|бачив|знайшов|обрав)(?!\p{L})|дружині|дружина\s+хоче|моїй\s+(дівчині|коханій|жінці|дружині)|для\s+(дружини|дівчини|коханої)/iu;
const B2B = /(?<!\p{L})опт|оптов|корпоратив|для\s+(компанії|колективу|офісу|працівників|співробітників)/iu;

function norm(t: string): string {
  return t.trim().toLowerCase();
}

/** Англійська назва кольору з каталогу → коротка українська (для аналітики «Клієнти»). */
export function colorLabel(color: string): string {
  const c = color.toLowerCase();
  for (const [stem, ens] of Object.entries(COLOR_UK)) if (ens.some((e) => c.includes(e))) return stem.replace("_", "'") + "ий";
  return color.trim();
}

export function computeSegments(i: SegmentInput): SegmentResult {
  const tags = i.tags.map(norm);
  const text = i.texts.join("\n");
  const seg = new Set<Segment>();
  for (const s of SEGMENTS) if (tags.includes(s)) seg.add(s);
  if (GIFT.test(text)) seg.add("подарунок");
  if (!seg.has("подарунок") && SELF.test(text)) seg.add("для себе");
  if (seg.has("подарунок") && MALE.test(text)) seg.add("чоловік-дарувальник");
  if (tags.some((t) => /чолов/.test(t)) && seg.has("подарунок")) seg.add("чоловік-дарувальник");
  if (i.orders >= 2 || tags.includes("повторний")) seg.add("повторний");
  if (i.qtys.some((q) => q >= 10) || B2B.test(text) || tags.some((t) => /^опт|корпоратив/.test(t))) seg.add("опт");

  // Кольори: куплені (за частотою) + теги-кольори.
  const count = new Map<string, number>();
  for (const c of i.colors) if (c) count.set(colorLabel(c), (count.get(colorLabel(c)) ?? 0) + 1);
  for (const t of tags) {
    if (Object.keys(COLOR_UK).some((stem) => t.startsWith(stem.replace("_", "'")) || t.startsWith(stem.replace("_", "")))) count.set(t, (count.get(t) ?? 0) + 1);
  }
  const favColors = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c);

  const known: LossReason[] = ["no_stock", "originality", "price", "prepayment", "think"];
  const loss = i.orders > 0 ? null : known.includes(i.lossReason as LossReason) ? (i.lossReason as LossReason) : lossReasonFromTexts([...i.texts]);
  return { segments: SEGMENTS.filter((s) => seg.has(s)), favColors, lossReason: loss };
}

/** Meta Custom Audience: телефон 380XXXXXXXXX, ім'я / прізвище / місто малими літерами. */
export function audienceRow(c: { phone: string | null; fullName: string | null; cityName: string | null }): { phone: string; fn: string; ln: string; ct: string; country: string } | null {
  const phone = (c.phone ?? "").replace(/\D/g, "");
  if (!/^380\d{9}$/.test(phone)) return null;
  // ПІБ у формі замовлення — «Прізвище Ім'я (По батькові)».
  const words = (c.fullName ?? "").trim().toLowerCase().replace(/[^\p{L}'’\s-]/gu, " ").split(/\s+/).filter(Boolean);
  const ln = words.length >= 2 ? words[0]! : "";
  const fn = words.length >= 2 ? words[1]! : (words[0] ?? "");
  const ct = (c.cityName ?? "").toLowerCase().replace(/^(м\.|місто|смт\.?|с\.)\s*/u, "").replace(/\(.*\)/, "").replace(/[^\p{L}'’-]/gu, "").trim();
  return { phone, fn, ln, ct, country: "UA" };
}

export function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
