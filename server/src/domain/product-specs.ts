/**
 * Етап 10: ЄДИНЕ місце, звідки беруться «скільки тримає тепло/холод» і закреслена ціна —
 * для карток автопілота, підписів ІІ, бота, CRM-каталогу й сайту (docs/catalog-data.json,
 * docs/go/config.js мають збігатися — це перевіряє scripts/stage10.test.ts).
 *
 * Обережні цифри (рішення власника): клієнтам магазин пише «тепло 5–7 годин, холод 10–12 годин
 * залежно від моделі»; для конкретних моделей — як на сайті (docs/go/config.js, напр. 40oz —
 * «холод до 11 годин»). Цифри з описів постачальника («холод до 30 год» тощо) прибираємо.
 */

/** Як магазин відповідає на «скільки тримає температуру?», коли модель невідома. */
export const TEMP_SHOP = "тепло 5–7 годин, холод 10–12 годин залежно від моделі";

export type ThermoSpec = { cold: number; warm: number };

type ModelKey = "quencher" | "protour";

/** Години по моделях — ті самі, що в docs/go/config.js («Тримає холод / Тримає тепло»). */
export const THERMO_SPECS: Record<ModelKey, Record<number, ThermoSpec>> = {
  quencher: { 40: { cold: 11, warm: 7 }, 30: { cold: 11, warm: 7 } },
  protour: { 30: { cold: 11, warm: 7 }, 20: { cold: 9, warm: 5 } },
};

type SpecInput = { name?: string | null; model?: string | null; volume?: string | null; category?: string | null };

function ounces(p: SpecInput): number | null {
  const s = `${p.volume ?? ""} ${p.name ?? ""}`.toLowerCase();
  const oz = s.match(/(\d{2})\s*oz/);
  if (oz) return Number(oz[1]);
  if (/1[.,]18\s*л|1180\s*мл/.test(s)) return 40;
  if (/0[.,]887?\s*л|887\s*мл|0[.,]89\s*л/.test(s)) return 30;
  if (/0[.,]59\d?\s*л|591\s*мл/.test(s)) return 20;
  return null;
}

function modelKey(p: SpecInput): ModelKey | null {
  const s = `${p.model ?? ""} ${p.name ?? ""}`.toLowerCase();
  if (/quencher/.test(s)) return "quencher";
  if (/protour|pro\s*tour/.test(s)) return "protour";
  return null;
}

/** Чи це термопосуд (а не аксесуар — трубочки, кришки, сумки). */
export function isThermo(p: SpecInput): boolean {
  const s = `${p.model ?? ""} ${p.name ?? ""} ${p.category ?? ""}`.toLowerCase();
  if (/трубоч|кришк|bootstraw|carryall|сумк|підвіс|прикрас|straw\s*set|набір/.test(s) && !/quencher|protour|pro\s*tour/.test(`${p.model ?? ""}`.toLowerCase())) return false;
  return modelKey(p) !== null || /термо|tumbler|кухл|пляшк|bottle/.test(s);
}

/** Точні години для відомої моделі й об'єму; null — модель/об'єм невідомі. */
export function thermoSpec(p: SpecInput): ThermoSpec | null {
  const m = modelKey(p);
  const oz = ounces(p);
  if (!m || !oz) return null;
  return THERMO_SPECS[m][oz] ?? null;
}

/** Текст для людей: «холод до 11 годин, тепло до 7 годин» або загальне формулювання магазину. */
export function thermoText(p: SpecInput): string | null {
  if (!isThermo(p)) return null;
  const s = thermoSpec(p);
  return s ? `холод до ${s.cold} годин, тепло до ${s.warm} годин` : TEMP_SHOP;
}

const TEMP_WORD = /(тепл|гаряч|холод|лід|льод|температур|cold|hot|warm|ice|iced)/iu;
const HOURS = /\d+\s*(год|h\b|hour|hrs|час)/iu;

/**
 * Прибирає з довільного опису твердження «тримає тепло до N год / холод до N год» (будь-які цифри),
 * щоб у картки й підписи потрапляли лише цифри з thermoText(). Інший текст лишається.
 */
export function stripThermoClaims(text: string): string {
  if (!text) return "";
  const parts = text.split(/(?<=[.!?;\n])\s*|\s*[|•·]\s*/u);
  const kept = parts.filter((s) => !(TEMP_WORD.test(s) && HOURS.test(s)));
  return kept.join(" ").replace(/\s{2,}/g, " ").trim();
}

/** Опис для ІІ і каталогу: без чужих цифр + одна обережна фраза про температуру. */
export function safeDesc(p: SpecInput & { desc?: string | null }): string {
  const base = stripThermoClaims(p.desc ?? "");
  const t = thermoText(p);
  if (!t) return base;
  const line = `Тримає ${t}.`;
  return base ? `${base} ${line}` : line;
}

/** Чи текст містить цифри про температуру, що не збігаються з дозволеними для товару. */
export function thermoClaimIssue(text: string, p: SpecInput | null): string | null {
  const allowed = new Set<number>([5, 7, 10, 12]);
  const specs = p ? [thermoSpec(p)].filter((x): x is ThermoSpec => !!x) : Object.values(THERMO_SPECS).flatMap((m) => Object.values(m));
  for (const s of specs) (allowed.add(s.cold), allowed.add(s.warm));
  for (const sentence of text.split(/(?<=[.!?\n])/u)) {
    if (!TEMP_WORD.test(sentence)) continue;
    for (const m of sentence.matchAll(/(\d+)\s*(год|h\b|hour|час)/giu)) {
      if (!allowed.has(Number(m[1]))) return m[0];
    }
  }
  return null;
}

/** Для промпту ІІ-продавця: дозволені цифри «скільки тримає» по моделях. */
export function thermoPrompt(): string {
  const rows: string[] = [];
  for (const [m, byOz] of Object.entries(THERMO_SPECS)) {
    for (const [oz, s] of Object.entries(byOz)) rows.push(`${m === "quencher" ? "Quencher" : "ProTour"} ${oz}oz — холод до ${s.cold} годин, тепло до ${s.warm} годин`);
  }
  return `Скільки тримає температуру (лише ці цифри, інших не називай): ${rows.join("; ")}; модель невідома або інша — «${TEMP_SHOP}».`;
}

/** Закреслена ціна — лише коли власник підтвердив її в CRM (Товари → «Стара ціна підтверджена»). */
export function shownOldPrice(p: { price: number; oldPrice?: number | null; oldPriceVerified?: boolean | null }): number | null {
  return p.oldPriceVerified === true && p.oldPrice && p.oldPrice > p.price ? p.oldPrice : null;
}

/** Підпис унизу картки автопілота — під канал публікації. */
export function cardFooter(channels: readonly string[] | null | undefined): string {
  const ch = channels ?? [];
  if (ch.length && ch.every((c) => c === "THREADS")) return "stanleybrand.com.ua · @StanSmayBot";
  if (ch.includes("THREADS") && !ch.includes("INSTAGRAM")) return "stanleybrand.com.ua · @StanSmayBot";
  if (ch.includes("THREADS")) return "stanleybrand.com.ua";
  return "Пишіть в Direct →";
}
