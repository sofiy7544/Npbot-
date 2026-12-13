/**
 * Тексти для сторіс і постів: заголовок на картинку, підзаголовок і підпис з хештегами.
 * Модель (Claude або GPT — той самий провайдер, що й у ІІ-продавця) повертає JSON за схемою
 * (structured outputs); без ключа або при помилці — шаблон.
 */
import { z } from "zod";
import type { LlmClient } from "../../ports/llm.js";
import { AnthropicClient, type LlmCreate } from "../../../infrastructure/ai/AnthropicClient.js";
import { makeLogger } from "../../../shared/logger.js";
import { stripThermoClaims, thermoText } from "../../../domain/product-specs.js";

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
- subline: до 70 символів — вигода або деталь (об'єм, колір, скільки тримає тепло/холод — лише з рядка «Температура», акція).
- caption: 2–5 коротких рядків для підпису. Ціна (стару ціну — лише якщо вона є в картці). Доставка Новою Поштою, відправка з Одеси 1–2 дні; оплата — накладений платіж з передоплатою 200 грн або повна оплата на рахунок ФОП. Закінчи закликом «Пишіть в Direct» і 4–7 доречними хештегами (#stanley #stanleyukraine …). Для сторіс caption коротший (1–2 рядки).

Правила: лише факти з картки товару (ціна, об'єм, колір, опис). Години тепла/холоду — тільки з рядка «Температура» картки, інших цифр не пиши. Не пиши «оплата після огляду без передоплати» і «безкоштовна доставка». Не вигадуй знижок, подарунків, гарантій, термінів доставки. Без канцеляриту, максимум 2 емодзі. Якщо є додаткові вказівки власника — врахуй їх, якщо вони не суперечать правилам.`;

/** client — будь-який провайдер; create — сирий Claude (сумісність і тести). */
export type GeneratorLlm = { client: LlmClient; model: string } | { create: LlmCreate; model: string };

export class ContentGenerator {
  /** memory — етап 8: «Пам'ять Threads» (спільна зі спостерігачем і авто-відповідями) для постів у Threads. */
  constructor(
    private readonly llm: () => GeneratorLlm | null,
    private readonly memory?: () => Promise<string>,
  ) {}

  async generate(input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[] }): Promise<{ text: ContentText; by: "ai" | "template" }> {
    const raw = this.llm();
    if (raw) {
      const ai = "client" in raw ? raw : { client: new AnthropicClient(raw.create), model: raw.model };
      try {
        return { text: await this.viaModel(ai, input), by: "ai" };
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e), sku: input.product.sku }, "content.gen_failed_fallback_template");
      }
    }
    return { text: templateText(input.kind, input.product, input.avoid.length), by: "template" };
  }

  /** Підпис для Threads (≤ 500 символів, розмовний, 0–2 хештеги). */
  async threadsCaption(input: { product: ProductLite; notes: string }): Promise<{ text: string; by: "ai" | "template" }> {
    const raw = this.llm();
    if (raw) {
      const ai = "client" in raw ? raw : { client: new AnthropicClient(raw.create), model: raw.model };
      try {
        const p = input.product;
        const mem = this.memory ? await this.memory().catch(() => "") : "";
        const card = [`Товар: ${p.name}`, p.model && `Модель: ${p.model}`, p.volume && `Об'єм: ${p.volume}`, p.color && `Колір: ${p.color}`, `Ціна: ${p.price} грн${p.oldPrice && p.oldPrice > p.price ? ` (стара ціна ${p.oldPrice} грн)` : ""}`, thermoText(p) && `Температура: ${thermoText(p)}`, p.desc && `Опис: ${stripThermoClaims(p.desc).slice(0, 400)}`]
          .filter(Boolean)
          .join("\n");
        const res = await ai.client.chat({
          model: ai.model,
          maxTokens: 2000,
          effort: "low",
          json: { name: "threads_post", schema: THREADS_JSON as unknown as Record<string, unknown> },
          system: [{ text: THREADS_SYSTEM }, ...(mem ? [{ text: mem }] : [])],
          messages: [{ role: "user", content: [card, input.notes.trim() && `Вказівки власника: ${input.notes.trim()}`].filter(Boolean).join("\n\n") }],
        });
        const text = limitHashtags(ThreadsSchema.parse(JSON.parse(res.text)).text);
        return { text: clip(text, 480), by: "ai" };
      } catch (e) {
        log.warn({ err: e instanceof Error ? e.message : String(e) }, "content.threads_gen_failed_fallback_template");
      }
    }
    return { text: threadsTemplate(input.product), by: "template" };
  }

  private async viaModel(ai: { client: LlmClient; model: string }, input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[] }): Promise<ContentText> {
    const p = input.product;
    const card = [
      `Товар: ${p.name}`,
      p.model && `Модель: ${p.model}`,
      p.volume && `Об'єм: ${p.volume}`,
      p.color && `Колір: ${p.color}`,
      `Ціна: ${p.price} грн${p.oldPrice && p.oldPrice > p.price ? ` (стара ціна ${p.oldPrice} грн — акція)` : ""}`,
      thermoText(p) && `Температура: ${thermoText(p)}`,
      p.desc && `Опис: ${stripThermoClaims(p.desc).slice(0, 600)}`,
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
    const res = await ai.client.chat({
      model: ai.model,
      maxTokens: 4000,
      effort: "low",
      json: { name: "content_text", schema: JSON_SCHEMA as unknown as Record<string, unknown> },
      system: [{ text: SYSTEM }],
      messages: [{ role: "user", content: ask }],
    });
    if (res.stop === "refusal") throw new Error("model refusal");
    const text = res.text;
    const parsed = TextSchema.parse(JSON.parse(text));
    return {
      headline: clip(parsed.headline, 40),
      subline: clip(parsed.subline, 70),
      caption: parsed.caption.trim(),
    };
  }
}

const THREADS_SYSTEM = `Ти ведеш Threads магазину оригінальних Stanley (stanleybrand.com.ua). Пишеш українською.

Пост для Threads про конкретний товар — у стилі Threads: як людина пише другу, а не реклама.
- 1–3 короткі речення, до 400 символів. Можна легке питання до читачів, щоб почати розмову.
- 0–2 хештеги максимум (краще 0–1), без стіни тегів. Максимум 1 емодзі.
- Ціну можна згадати один раз. Без «купуй зараз», без капслоку.
- Лише факти з картки товару. Години тепла/холоду — тільки з рядка «Температура». Не вигадуй знижок, подарунків, термінів доставки.
- Не пиши «пишіть в Direct» — у Threads кличемо на stanleybrand.com.ua або в Telegram @StanSmayBot.
Поверни JSON {text}.`;

const ThreadsSchema = z.object({ text: z.string().min(5).max(1500) });
const THREADS_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: { type: "string", description: "Текст поста для Threads, до 400 символів" } },
} as const;

/** Етап 7: Threads — до 500 символів, розмовно, 0–2 хештеги. */
export function threadsTemplate(p: ProductLite): string {
  const sale = p.oldPrice && p.oldPrice > p.price;
  const what = [p.model || p.name, p.volume, p.color].filter(Boolean).join(", ");
  return [
    thermoText(p) ? `${what} — ${thermoText(p)}.` : `${what} — оригінальний Stanley.`,
    sale ? `Зараз ${p.price} ₴ замість ${p.oldPrice} ₴.` : `${p.price} ₴, доставка Новою Поштою.`,
    "Який колір обрали б ви? stanleybrand.com.ua #stanley",
  ].join(" ");
}

export function limitHashtags(text: string, max = 2): string {
  let n = 0;
  return text
    .replace(/#[\p{L}\p{N}_]+/gu, (tag) => (++n <= max ? tag : ""))
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

const HEADLINES = [
  (p: ProductLite) => `${p.model || "Stanley"} ${p.volume}`.trim(),
  (p: ProductLite) => (p.color ? `${p.color} — новий фаворит` : "Новий фаворит"),
  () => "Тримає температуру годинами",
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
          ...(thermoText(p) ? [`Тримає ${thermoText(p)}.`] : []),
          "Доставка Новою Поштою з Одеси за 1–2 дні. Наложка з передоплатою 200 грн або повна оплата на рахунок ФОП.",
          "Пишіть в Direct — підберемо колір і оформимо замовлення 💬",
          "",
          tags,
        ].join("\n");
  return { headline, subline, caption };
}
