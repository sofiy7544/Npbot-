/**
 * 29.12.2026: тема поста в Threads (параметр topic_tag). За темою пост бачать ті, хто на нас не підписаний;
 * із 11 наших постів тему мав лише один. Чиста функція.
 *
 * Правила Threads: одна тема на пост, 1–50 символів, без крапок і «&». Якщо в тексті вже є #тег,
 * Threads сам робить його темою — тоді свою не додаємо.
 */
const DEFAULT_TOPIC = "Stanley";

/** Перше правило, що збіглося, — тема. Лише те, про що справді йдеться в тексті. */
const TOPICS: [string, RegExp][] = [
  ["Подарунки", /(?<!\p{L})(подарун|подару)/iu],
  ["Спорт", /(?<!\p{L})(спорт|тренуван|тренаж|пробіж)/iu],
  ["Подорожі", /(?<!\p{L})(подорож|мандр|похід|поход)/iu],
  ["Кава", /(?<!\p{L})(кав(а|и|у|ою|і)|лате|капучино|еспресо)(?!\p{L})/iu],
  ["Офіс", /(?<!\p{L})офіс/iu],
  // Лише про пиття: «промити холодною водою» — не тема «Вода».
  ["Вода", /(?<!\p{L})(спраг|п(ити|['’ʼ]є\p{L}*|['’ʼ]ю|ийте)\s+(\p{L}+\s+)?вод)/iu],
];
/** Поради про миття: «після кави», «тепла вода» там — не тема. */
const CLEANING = /(?<!\p{L})(по|про|ви)?ми(ти|йте|ття|ється|ють)(?!\p{L})/iu;

const HASHTAG = /(?<![\p{L}\p{N}_&])#(?=[\p{L}\p{N}_]*\p{L})[\p{L}\p{N}_]+/u;

export function validTopic(topic: string): boolean {
  return topic.length >= 1 && topic.length <= 50 && !/[.&]/.test(topic);
}

/** Тема для поста або null, коли в тексті вже є свій #тег. Пости про товар («sell», «compare») — завжди Stanley. */
export function threadsTopic(text: string, format: string | null): string | null {
  if (HASHTAG.test(text)) return null;
  if (!format || format === "sell" || format === "compare" || CLEANING.test(text)) return DEFAULT_TOPIC;
  return TOPICS.find(([, re]) => re.test(text))?.[0] ?? DEFAULT_TOPIC;
}
