/**
 * Тексти для сторіс і постів: заголовок на картинку, підзаголовок і підпис з хештегами.
 * Модель (Claude або GPT — той самий провайдер, що й у ШІ-продавця) повертає JSON за схемою
 * (structured outputs); без ключа або при помилці — шаблон.
 */
import { z } from "zod";
import type { LlmClient } from "../../ports/llm.js";
import { AnthropicClient, type LlmCreate } from "../../../infrastructure/ai/AnthropicClient.js";
import { makeLogger } from "../../../shared/logger.js";
import { nameInsteadOfHook, timeClaimProblem } from "../../../domain/photo-text.js";
import { colorLabel, colorUk } from "../../../domain/product-labels.js";
import { stripThermoClaims, thermoSpec, thermoText } from "../../../domain/product-specs.js";
import { contentProblems, HEADLINE_LIMIT, mentionedAmounts, threadsLength } from "../../../domain/content-quality.js";
import { nearDuplicate } from "../threads/observer-rules.js";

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

/**
 * Формат поста Threads: «sell» — про товар з ціною; решта — корисні, без ціни й посилань
 * (тримаємо 4–5 корисних на 1 продаючий: суцільний продаж ріже охоплення).
 */
export const THREADS_FORMATS = ["sell", "tip", "question", "story", "compare", "fact"] as const;
export type ThreadsFormat = (typeof THREADS_FORMATS)[number];
export const USEFUL_FORMATS: ThreadsFormat[] = ["tip", "question", "story", "compare", "fact"];

/** Скільки корисних постів Threads між продаючими. */
export const USEFUL_PER_SELL = 4;

/**
 * Наступний формат за історією (новіші — першими). Після USEFUL_PER_SELL корисних — продаючий;
 * інакше корисний, якого не було серед останніх (по колу).
 */
export function nextThreadsFormat(history: readonly (string | null)[]): ThreadsFormat {
  const known = history.filter((f): f is ThreadsFormat => (THREADS_FORMATS as readonly string[]).includes(f ?? ""));
  const sinceSell = known.findIndex((f) => f === "sell");
  const useful = sinceSell === -1 ? known.length : sinceSell;
  if (known.length && useful >= USEFUL_PER_SELL) return "sell";
  const recent = known.slice(0, USEFUL_FORMATS.length - 1);
  return USEFUL_FORMATS.find((f) => !recent.includes(f)) ?? USEFUL_FORMATS[known.length % USEFUL_FORMATS.length]!;
}

/** Корисний пост не повинен продавати: без цін, посилань і закликів купити. */
export function usefulPostProblem(text: string): string | null {
  if (mentionedAmounts(text).length || /(₴|(?<!\p{L})грн(?!\p{L}))/iu.test(text)) return "у корисному пості є ціна";
  if (/(https?:\/\/|www\.|\.com\b|\.ua\b|t\.me\/|@\w{3,})/i.test(text)) return "у корисному пості є посилання";
  if (/(купуй|купуйте|замовля|знижк|акці[яї]|промокод|пишіть в (direct|директ|дірект))/iu.test(text)) return "корисний пост закликає купити";
  return null;
}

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
    headline: { type: "string", description: `Фраза на фото, до ${HEADLINE_LIMIT} символів: ситуація, питання або обіцянка, без назви товару` },
    subline: { type: "string", description: "Підзаголовок на картинку, до 70 символів" },
    caption: { type: "string", description: "Підпис: перший рядок — ситуація або питання; далі товар, ціна, доставка, «Пишіть в Direct» і хештеги" },
  },
} as const;

const SYSTEM = `Ти — SMM-менеджер інтернет-магазину оригінальних термокухлів і термосів Stanley (stanleybrand.com.ua). Пишеш українською.

Що потрібно: текст для однієї публікації про конкретний товар. Людина гортає стрічку й спиняється не на характеристиках, а на собі: на своєму ранку, дорозі, залі, звичці.
- headline: фраза великими літерами на фото, до 40 символів, без лапок і хештегів. Одна думка: ситуація, питання або обіцянка, яку видно з картки товару. НЕ назва товару, НЕ модель, НЕ перелік характеристик. Добре: «О 8:00 налили чай. О 15:00 ще теплий», «Скільки кави сюди влізе?», «Лід зранку, холодно ввечері», «Один на весь день». Погано: «Stanley Quencher 40oz», «40oz · холод до 11 год», «Black для твого ритму».
- subline: до 70 символів — вигода або деталь (об'єм, колір, скільки тримає тепло/холод — лише з рядка «Температура», акція).
- caption: 3–6 коротких рядків.
  1) Перший рядок — гачок до 90 символів: впізнавана ситуація або питання. Його видно в стрічці до «… ще», тому не починай із назви товару, об'єму чи ціни й не повторюй headline дослівно.
  2) Одна вигода простими словами: чому з цим товаром та ситуація краща.
  3) Товар, об'єм, колір і ціна одним рядком (стару ціну — лише якщо вона є в картці).
  4) Доставка Новою Поштою, відправка з Одеси 1–2 дні; оплата — накладений платіж з передоплатою 200 грн або повна оплата, карткою онлайн (не пиши про переказ на рахунок ФОП).
  5) Одна дія: «Пишіть в Direct» і що саме написати (напр. колір). Колір називай українською, як у картці до дужок: «ваніль», а не «Cream». Потім 4–7 доречних хештегів (#stanley #stanleyukraine …).
  Для сторіс caption коротший: 1–2 рядки, гачок і ціна.
Якщо в завданні є рядок «На фото» — фраза має пасувати до цієї сцени (кава — про каву, прогулянка — про дорогу). Чого на фото не видно, не стверджуй. Не пиши про іншу пору року, ніж у рядку «Зараз» (бузок на фото взимку — не «весна»), і про свята, які вже минули. Якщо в тексті є час («о 8:00 … о 15:00»), проміжок не більший за години з рядка «Температура».

Правила: лише факти з картки товару (ціна, об'єм, колір, опис). Години тепла/холоду — тільки з рядка «Температура» картки, інших цифр не пиши. Не пиши «оплата після огляду без передоплати» і «безкоштовна доставка». Не вигадуй знижок, подарунків, гарантій, термінів доставки. Без канцеляриту, без «новий фаворит», «культовий», «твій ритм», «твій стиль»; звертайся на «ви»; максимум 2 емодзі. Якщо є додаткові вказівки власника — врахуй їх, якщо вони не суперечать правилам.`;

/** client — будь-який провайдер; create — сирий Claude (сумісність і тести). */
export type GeneratorLlm = { client: LlmClient; model: string } | { create: LlmCreate; model: string };

export class ContentGenerator {
  /** memory — етап 8: «Пам'ять Threads» (спільна зі спостерігачем і авто-відповідями) для постів у Threads. */
  constructor(
    private readonly llm: () => GeneratorLlm | null,
    private readonly memory?: () => Promise<string>,
  ) {}

  /**
   * Текст від ШІ з перевіркою якості (мова, заглушки, ціна, довжина). Не пройшов — ще одна спроба,
   * потім шаблон. Нічого не обрізаємо мовчки: задовгий заголовок — це теж «не пройшов».
   */
  async generate(input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[]; scene?: string | null }): Promise<{ text: ContentText; by: "ai" | "template" }> {
    const raw = this.llm();
    if (raw) {
      const ai = "client" in raw ? raw : { client: new AnthropicClient(raw.create), model: raw.model };
      let fix: string[] = [];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const text = await this.viaModel(ai, input, fix);
          const problems = contentProblems({
            kind: input.kind,
            channels: ["INSTAGRAM"],
            caption: text.caption,
            headline: text.headline,
            // Заголовок і підзаголовок малюються на картці поруч із ціною — суми й акція мають збігатися.
            card: { headline: text.headline, subline: text.subline },
            product: { price: input.product.price, oldPrice: input.product.oldPrice },
            generated: true,
          });
          for (const [label, t] of [["Фраза на фото", text.headline], ["Підпис", text.caption]] as const) {
            if (nameInsteadOfHook(t)) problems.push(`${label}: починається з назви товару — почни із ситуації або питання`);
            const claim = timeClaimProblem(t, input.product);
            if (claim) problems.push(`${label}: ${claim}`);
          }
          if (text.subline.length > 70) problems.push(`Підзаголовок задовгий (${text.subline.length} > 70)`);
          if (!problems.length) return { text, by: "ai" };
          fix = problems;
          log.warn({ attempt, problems, sku: input.product.sku }, "content.gen_quality_failed");
        } catch (e) {
          log.warn({ attempt, err: e instanceof Error ? e.message : String(e), sku: input.product.sku }, "content.gen_failed");
        }
      }
      log.warn({ sku: input.product.sku }, "content.gen_fallback_template");
    }
    return { text: templateText(input.kind, input.product, input.avoid.length, input.avoid), by: "template" };
  }

  /**
   * Текст для Threads (≤ 500 символів, розмовний, 0–2 хештеги). format «sell» — про товар з ціною,
   * інші — корисні (порада, питання, історія, як обрати, факт) без ціни й посилань.
   * recent — недавні пости Threads: не повторюємо теми й формулювання.
   */
  async threadsCaption(input: { product: ProductLite; notes: string; format?: ThreadsFormat; recent?: readonly string[] }): Promise<{ text: string; by: "ai" | "template"; format: ThreadsFormat }> {
    const format = input.format ?? "sell";
    const recent = input.recent ?? [];
    const raw = this.llm();
    if (raw) {
      const ai = "client" in raw ? raw : { client: new AnthropicClient(raw.create), model: raw.model };
      let fix: string[] = [];
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const p = input.product;
          const mem = this.memory ? await this.memory().catch(() => "") : "";
          const card = [`Товар: ${p.name}`, p.model && `Модель: ${p.model}`, p.volume && `Об'єм: ${p.volume}`, p.color && `Колір: ${p.color}`, format === "sell" && `Ціна: ${p.price} грн${p.oldPrice && p.oldPrice > p.price ? ` (стара ціна ${p.oldPrice} грн)` : ""}`, thermoText(p) && `Температура: ${thermoText(p)}`, p.desc && `Опис: ${stripThermoClaims(p.desc).slice(0, 400)}`]
            .filter(Boolean)
            .join("\n");
          const ask = [
            `Формат: ${FORMAT_ASK[format]}`,
            format === "sell" ? card : `Довідка (товар можна згадати максимум раз і лише якщо доречно):\n${card}`,
            input.notes.trim() && `Вказівки власника: ${input.notes.trim()}`,
            recent.length ? `Не повторюй теми й формулювання цих недавніх постів:\n${recent.slice(0, 12).map((t) => `— ${t.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}` : "",
            fix.length ? `Минулий варіант не пройшов перевірку: ${fix.join("; ")}. Виправ.` : "",
          ]
            .filter(Boolean)
            .join("\n\n");
          const res = await ai.client.chat({
            model: ai.model,
            maxTokens: 2000,
            effort: "low",
            json: { name: "threads_post", schema: THREADS_JSON as unknown as Record<string, unknown> },
            system: [{ text: format === "sell" ? THREADS_SYSTEM : THREADS_USEFUL_SYSTEM }, ...(mem ? [{ text: mem }] : [])],
            messages: [{ role: "user", content: ask }],
          });
          if (res.stop === "refusal") throw new Error("model refusal");
          const text = limitHashtags(ThreadsSchema.parse(JSON.parse(res.text)).text.trim(), format === "sell" ? 2 : 1);
          const problems = contentProblems({
            kind: "POST",
            channels: ["THREADS"],
            caption: text,
            threadsCaption: text,
            product: format === "sell" ? { price: p.price, oldPrice: p.oldPrice } : null,
            generated: true,
            recentThreads: recent,
          });
          if (threadsLength(text) > THREADS_SOFT_LIMIT) problems.push(`задовгий (${threadsLength(text)} > ${THREADS_SOFT_LIMIT})`);
          const useful = format === "sell" ? null : usefulPostProblem(text);
          if (useful) problems.push(useful);
          if (!problems.length) return { text, by: "ai", format };
          fix = problems;
          log.warn({ attempt, problems, format }, "content.threads_quality_failed");
        } catch (e) {
          log.warn({ attempt, err: e instanceof Error ? e.message : String(e), format }, "content.threads_gen_failed");
        }
      }
    }
    return { text: format === "sell" ? threadsTemplate(input.product) : usefulTemplate(format, recent), by: "template", format };
  }

  private async viaModel(ai: { client: LlmClient; model: string }, input: { kind: ContentKindT; product: ProductLite; notes: string; avoid: string[]; scene?: string | null }, fix: string[] = []): Promise<ContentText> {
    const p = input.product;
    const card = [
      `Товар: ${p.name}`,
      p.model && `Модель: ${p.model}`,
      p.volume && `Об'єм: ${p.volume}`,
      p.color && `Колір: ${colorLabel(p.color)}`,
      `Ціна: ${p.price} грн${p.oldPrice && p.oldPrice > p.price ? ` (стара ціна ${p.oldPrice} грн — акція)` : ""}`,
      thermoText(p) && `Температура: ${thermoText(p)}`,
      p.desc && `Опис: ${stripThermoClaims(p.desc).slice(0, 600)}`,
    ]
      .filter(Boolean)
      .join("\n");
    const ask = [
      `Формат: ${input.kind === "STORY" ? "сторіс (вертикальна картинка 9:16)" : "пост у стрічку (картинка 4:5)"}.`,
      card,
      input.scene && `На фото: ${input.scene}`,
      `Зараз: ${new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "numeric", month: "long" }).format(new Date())}`,
      input.notes.trim() && `Вказівки власника: ${input.notes.trim()}`,
      input.avoid.length ? `Не повторюй ці фрази й початки: ${input.avoid.slice(0, 20).join(" | ")}` : "",
      fix.length ? `Минулий варіант не пройшов перевірку: ${fix.join("; ")}. Виправ.` : "",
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
    // Без мовчазного обрізання: задовгий заголовок / підзаголовок ловить перевірка якості в generate().
    return {
      headline: parsed.headline.replace(/\s+/g, " ").trim(),
      subline: parsed.subline.replace(/\s+/g, " ").trim(),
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

const THREADS_USEFUL_SYSTEM = `Ти ведеш Threads магазину оригінальних Stanley. Пишеш українською.

Зараз потрібен КОРИСНИЙ пост, не реклама: людям має бути цікаво чи корисно навіть без покупки.
- 1–3 короткі речення, до 400 символів. Як людина пише друзям. Можна закінчити легким питанням.
- БЕЗ цін, гривень, знижок, посилань, згадок акаунтів і закликів купити чи писати в Direct.
- Товар можна згадати максимум раз і лише якщо це природно. Краще — взагалі про досвід, звички, догляд.
- Лише правдиві загальновідомі речі. Години тепла/холоду — тільки з рядка «Температура», інших цифр не вигадуй.
- 0–1 хештег, максимум 1 емодзі, без капслоку.
Поверни JSON {text}.`;

const FORMAT_ASK: Record<ThreadsFormat, string> = {
  sell: "пост про товар (можна з ціною один раз).",
  tip: "корисна порада: догляд, миття, як довше тримати холод чи тепло, маленький лайфхак.",
  question: "питання до читачів, щоб почати розмову (звички пити воду, кава з собою, улюблені кольори тощо).",
  story: "коротка життєва ситуація або спостереження (ранок, дорога, спортзал, офіс), у якій впізнають себе.",
  compare: "як обрати: об'єм чи модель під різні сценарії (для кого 20oz, 30oz, 40oz), без цін.",
  fact: "цікавий правдивий факт про термоси, воду чи матеріали — без вигаданих цифр.",
};

/** Запас до ліміту Threads (500): емодзі рахуються за байтами. */
const THREADS_SOFT_LIMIT = 480;

/** Запасні корисні пости без ШІ — по кілька на формат; беремо той, що не повторює недавні. */
const USEFUL_TEMPLATES: Record<Exclude<ThreadsFormat, "sell">, string[]> = {
  tip: [
    "Щоб напій довше лишався холодним, наповніть кухоль льодом на кілька хвилин перед тим, як наливати. З гарячим так само: спершу ополосніть окропом. Ви так робите?",
    "Кришку термокухля краще розбирати й мити окремо — саме там збирається наліт. Тепла вода з содою раз на тиждень творить дива. Як ви миєте свій?",
    "Газовані напої в закритому термокухлі краще не трусити — тиск шукає вихід. А що ви найчастіше наливаєте: воду, каву чи чай?",
  ],
  question: [
    "Скільки води ви реально випиваєте за день — чесно, без прикрас?",
    "Кава з собою в дорогу чи вдома за столом — як ви любите зранку?",
    "Який колір термокухля ніколи не набридне: класичний чорний чи щось яскраве?",
  ],
  story: [
    "Найкращий момент після спортзалу — ковток холодної води, коли лід ще не розтанув. Знайомо?",
    "Ранок, дорога, затор — і тепла кава поруч. Дрібниця, а настрій зовсім інший. У кого так само?",
    "Коли пляшка з водою стоїть на столі перед очима, п'єш помітно більше. Перевіряли на собі?",
  ],
  compare: [
    "Як обрати об'єм: 20oz (~0,6 л) — у сумку й на каву, 30oz (~0,9 л) — на день у місті, 40oz (~1,2 л) — якщо п'єте багато води й кухоль стоїть на столі. Ви який берете?",
    "Соломинка чи відкритий носик? Соломинка — щоб пити більше води за день, носик — для кави й чаю в дорозі. Що вам ближче?",
  ],
  fact: [
    "Термокухоль тримає температуру завдяки вакууму між двома стінками: теплу майже нема через що проходити. Тому зовні він не пітніє навіть з льодом.",
    "1 унція (oz) — це приблизно 30 мл. Тож 40oz — близько 1,2 л, а 20oz — майже 0,6 л. Тепер маркування на кухлях читається легше 🙂",
  ],
};

export function usefulTemplate(format: ThreadsFormat, recent: readonly string[] = []): string {
  const list = USEFUL_TEMPLATES[format === "sell" ? "tip" : format];
  return list.find((t) => !nearDuplicate(t, [...recent])) ?? list[0]!;
}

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

/** Запасні фрази на фото — лише те, що правда для цього товару (години — з product-specs). */
function hooks(p: ProductLite): { headline: string; opening: string }[] {
  const t = thermoSpec(p);
  if (!t) return thermoText(p) ? [{ headline: "Скільки кави сюди влізе?", opening: "Скільки кави ви п'єте за день насправді?" }] : [{ headline: "Дрібниця до вашого Stanley", opening: "Є дрібниці, з якими термокухоль зручніший щодня." }];
  const uk = p.color ? colorUk(p.color) : null;
  return [
    { headline: `О 8:00 налили чай. О ${8 + t.warm}:00 ще теплий`, opening: "Знайомо: налили чай, відволіклися, а він уже холодний?" },
    { headline: "Скільки кави сюди влізе?", opening: "Скільки кави ви п'єте за день насправді?" },
    { headline: t.cold >= 10 ? "Лід зранку, холодно ввечері" : "Лід зранку. В обід ще холодно", opening: "Дорога, зал, справи — а вода у вас досі холодна." },
    ...(uk ? [{ headline: `${uk} чи інший колір?`, opening: "Який колір пасує саме вам?" }] : []),
  ];
}

/** Запасний текст без ШІ — коректний, хоч і простіший. avoid — недавні фрази: беремо ту, якої ще не було. */
export function templateText(kind: ContentKindT, p: ProductLite, variant = 0, avoid: readonly string[] = []): ContentText {
  const sale = p.oldPrice && p.oldPrice > p.price;
  const all = hooks(p);
  const hook = all.find((h) => avoid.length > 0 && !avoid.includes(h.headline)) ?? all[variant % all.length]!;
  const headline = clip(sale ? `Акція: −${Math.round((1 - p.price / p.oldPrice!) * 100)}%` : hook.headline, 40);
  const subline = clip([p.model, p.volume, p.color].filter(Boolean).join(" · ") || p.name, 70);
  const price = sale ? `${p.price} ₴ замість ${p.oldPrice} ₴` : `${p.price} ₴`;
  const tags = "#stanley #stanleyukraine #термокухоль #stanleyquencher #оригінал";
  const caption =
    kind === "STORY"
      ? `${hook.opening} ${p.name} — ${price}. Пишіть в Direct 💬`
      : [
          hook.opening,
          ...(thermoText(p) ? [`Тримає ${thermoText(p)}.`] : []),
          `${p.name} — ${price}.`,
          "Доставка Новою Поштою з Одеси за 1–2 дні. Наложка з передоплатою 200 грн або повна оплата — карткою онлайн.",
          "Пишіть в Direct — підберемо колір і оформимо замовлення 💬",
          "",
          tags,
        ].join("\n");
  return { headline, subline, caption };
}
