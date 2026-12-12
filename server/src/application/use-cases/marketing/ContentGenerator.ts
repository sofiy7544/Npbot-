/**
 * Тексти для сторіс і постів: заголовок на картинку, підзаголовок і підпис з хештегами.
 * Claude повертає JSON за схемою (structured outputs); без ключа або при помилці — шаблон.
 */
import { z } from "zod";
import type { LlmCreate } from "../conversations/SalesAgent.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("content.gen");

export type ContentKindT = "STORY" | "POST";

export type ProductLite = {
  sku: string;
  name: string;
  model: string;
  volume: string;
  color: string | null;
  category: string;
  price: number;
  oldPrice: number | null;
  imageUrl: string | null;
  desc: string;
};

export type ContentText = { headline: string; subline: string; caption: string };

const TextSchema = z.object({
  headline: z.string().min(2).max(80),
  subline: z.string().max(140),
  caption: z.string().min(10).max(2200),
});

const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "subline", "caption"],
  properties: {
    headline: { type: "string", description: "Заголовок на картинку, до 40 символів" },
    subline: { type: "string", description: "Підзаголовок на картинку, до 70 символів" },
    caption: { type: "string", description: "Підпис до публікації з хештегами і закликом «Пишіть в Direct»" },
  },
} as const;

const SYSTEM = `Ти — SMM-менеджер інтернет-магазину оригінальних термокухлів і термосів Stanley (stanleybrand.com.ua). Пишеш українською.

Що потрібно: текст для однієї публікації про конкретний товар.
- headline: коротко й чіпко, до 40 символів, без лапок і хештегів. Це великий текст на картинці.
- subline: до 70 символів — вигода або деталь (об'єм, колір, скільки тримає тепло/холод, акція).
- caption: 2–5 коротких рядків для підпису. Ціна (і стара ціна, якщо є акція). Доставка Новою Поштою, оплата при отриманні (накладений платіж). Закінчи закликом «Пишіть в Direct» і 4–7 доречними хештегами (#stanley #stanleyukraine …). Для сторіс caption коротший (1–2 рядки).

Правила: лише факти з картки товару (ціна, об'єм, колір, опис). Не вигадуй знижок, подарунків, гарантій, термінів доставки. Без канцеляриту, максимум 2 емодзі. Якщо є додаткові вказівки власника — врахуй їх, якщо вони не суперечать правилам.`;

export class ContentGenerator {
  constructor(
    private readonly llm: () => { create: LlmCreate; model: string } | null,
  ) {}

  async generate(input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[] }): Promise<{ text: ContentText; by: "ai" | "template" }> {
    const ai = this.llm();
    if (ai) {
      try {
        return { text: await this.viaClaude(ai, input), by: "ai" };
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e), sku: input.product.sku }, "content.gen_failed_fallback_template");
      }
    }
    return { text: templateText(input.kind, input.product, input.avoid.length), by: "template" };
  }

  private async viaClaude(ai: { create: LlmCreate; model: string }, input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[] }): Promise<ContentText> {
    const p = input.product;
    const card = [
      `Товар: ${p.name}`,
      p.model && `Модель: ${p.model}`,
      p.volume && `Об'єм: ${p.volume}`,
      p.color && `Колір: ${p.color}`,
      `Ціна: ${p.price} грн${p.oldPrice && p.oldPrice > p.price ? ` (стара ціна ${p.oldPrice} грн — акція)` : ""}`,
      p.desc && `Опис: ${p.desc.slice(0, 600)}`,
    ]
      .filter(Boolean)
      .join("\n");
    const ask = [
      `Формат: ${input.kind === "STORY" ? "сторіс (вертикальна картинка 9:16)" : "пост у стрічку (картинка 4:5)"}.`,
      card,
      input.notes.trim() && `Вказівки власника: ${input.notes.trim()}`,
      input.avoid.length ? `Не повторюй ці заголовки: ${input.avoid.slice(0, 10).join(" | ")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const res = await ai.create({
      model: ai.model,
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: JSON_SCHEMA } },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content: ask }],
    });
    if (res.stop_reason === "refusal") throw new Error("model refusal");
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const parsed = TextSchema.parse(JSON.parse(text));
    return {
      headline: clip(parsed.headline, 40),
      subline: clip(parsed.subline, 70),
      caption: parsed.caption.trim(),
    };
  }
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

const HEADLINES = [
  (p: ProductLite) => `${p.model || "Stanley"} ${p.volume}`.trim(),
  (p: ProductLite) => (p.color ? `${p.color} — новий фаворит` : "Новий фаворит"),
  () => "Тримає холод весь день",
  () => "Оригінальний Stanley",
];

/** Запасний текст без ІІ — коректний, хоч і простіший. */
export function templateText(kind: ContentKindT, p: ProductLite, variant = 0): ContentText {
  const sale = p.oldPrice && p.oldPrice > p.price;
  const headline = clip(sale ? `Акція: −${Math.round((1 - p.price / p.oldPrice!) * 100)}%` : HEADLINES[variant % HEADLINES.length]!(p), 40);
  const subline = clip([p.model, p.volume, p.color].filter(Boolean).join(" · ") || p.name, 70);
  const price = sale ? `${p.price} ₴ замість ${p.oldPrice} ₴` : `${p.price} ₴`;
  const tags = "#stanley #stanleyukraine #термокухоль #stanleyquencher #оригінал";
  const caption =
    kind === "STORY"
      ? `${p.name} — ${price}. Пишіть в Direct 💬`
      : [
          `${p.name}`,
          `Ціна: ${price}.`,
          "Доставка Новою Поштою, оплата при отриманні.",
          "Пишіть в Direct — підберемо колір і оформимо замовлення 💬",
          "",
          tags,
        ].join("\n");
  return { headline, subline, caption };
}
