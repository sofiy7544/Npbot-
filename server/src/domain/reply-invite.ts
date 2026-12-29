/**
 * 29.12.2026 (рішення магазину): кожна наша публічна відповідь — ще й маленька реклама. Чисті правила:
 * спершу відповідь по суті, наприкінці — ОДНЕ м'яке запрошення, яке пасує до коментаря:
 *   site    — питають ціну, наявність, доставку, де купити → посилання на сайт;
 *   bot     — питають, що обрати → порада в Telegram;
 *   profile — решта (похвала, балачка) → профіль, без посилання: посилання в кожній відповіді Threads вважає спамом.
 * Лише під НАШИМИ постами. Під чужими — без реклами (observer-rules.ts).
 */
import { detectLang } from "./text-similarity.js";

export type InviteKind = "site" | "bot" | "profile";

const SITE = "https://stanleybrand.com.ua/go/";
const BOT = "https://t.me/StanSmayBot";
/** Без utm-міток (їх додає withReplyUtm); запас до ліміту Threads 500. */
export const INVITE_MAX_LEN = 440;

const BUY =
  /(цін[аиуі]|цiна|цен[аыу]|скільки|сколько|поч[её]м|вартість|стоимость|купити|купить|куплю|придбати|замовити|замовлення|заказать|наявн|налич|доставк|відправ|отправ|оплат|магазин|де взяти|где взять|price|how much|\bcost|\bbuy\b|\border\b|\bship|\bstore\b|in stock|(?<!\p{L})(є|есть)(?!\p{L})[^?]{0,30}\?)/iu;
const CHOOSE = /(як(ий|а|у|е|і)(?!\p{L})|как(ой|ая|ую|ое|ие)(?!\p{L})|порад|посовет|підкаж|подскаж|об['’ʼ]?[єе]м|объ[её]м|розмір|размер|колір|кольор|цвет|подарун|подарок|which|what size|colou?r|recommend|\bgift)/iu;

export function inviteKind(comment: string): InviteKind {
  if (BUY.test(comment)) return "site";
  if (comment.includes("?") && CHOOSE.test(comment)) return "bot";
  return "profile";
}

export const INVITES: Record<InviteKind, Record<"uk" | "ru" | "en", string[]>> = {
  site: {
    uk: [`Усі кольори й ціни тут: ${SITE}`, `Глянути моделі й обрати свій колір: ${SITE}`, `Що є в наявності просто зараз: ${SITE}`],
    ru: [`Все цвета и цены здесь: ${SITE}`, `Посмотреть модели и выбрать свой цвет: ${SITE}`, `Что есть в наличии прямо сейчас: ${SITE}`],
    en: [`All colours and prices: ${SITE}`, `See the models and pick your colour: ${SITE}`, `What's in stock right now: ${SITE}`],
  },
  bot: {
    uk: [`Допоможемо обрати об'єм і колір у Telegram: ${BOT}`, `Напишіть, для чого берете, і підберемо разом: ${BOT}`, `Можемо порівняти моделі саме під вас: ${BOT}`],
    ru: [`Поможем выбрать объём и цвет в Telegram: ${BOT}`, `Напишите, для чего берёте, и подберём вместе: ${BOT}`, `Можем сравнить модели именно под вас: ${BOT}`],
    en: [`We'll help you pick a size and colour on Telegram: ${BOT}`, `Tell us what you need it for and we'll choose together: ${BOT}`, `Happy to compare the models for you: ${BOT}`],
  },
  profile: {
    uk: ["Більше живих фото — у нашому профілі 👀", "Інші кольори показуємо в профілі, зазирайте", "У профілі є ще такі фото, цікаво, який колір сподобається вам", "Зазирніть у профіль: там і посилання на всі кольори"],
    ru: ["Больше живых фото — в нашем профиле 👀", "Другие цвета показываем в профиле, заглядывайте", "В профиле есть ещё такие фото, интересно, какой цвет понравится вам", "Загляните в профиль: там и ссылка на все цвета"],
    en: ["More real-life photos on our profile 👀", "We show the other colours on our profile, take a look", "There are more photos on our profile, curious which colour you'd pick", "Have a look at our profile: the link to all colours is there"],
  },
};

const HAS_INVITE = /(stanleybrand\.com\.ua|stansmaybot|профіл|профил|\bprofile\b)/iu;
export const hasInvite = (text: string): boolean => HAS_INVITE.test(text);

/** Слова запрошення без посилання: у надісланому тексті до посилання вже додано utm. */
const lead = (line: string): string => line.replace(/https?:\/\/\S+/g, "").trim();

/** Рядок, якого немає в недавніх відповідях (recent — новіші першими); були всі — той, що найдавніше. */
export function inviteLine(kind: InviteKind, lang: "uk" | "ru" | "en", recent: readonly string[] = []): string {
  const age = (line: string) => {
    const i = recent.findIndex((r) => r.includes(lead(line)));
    return i < 0 ? Number.POSITIVE_INFINITY : i;
  };
  return INVITES[kind][lang].reduce((best, line) => (age(line) > age(best) ? line : best));
}

/** Російські слова без літер «ыэъё»: коротке «Красота!» чи «Спасибо!» detectLang вважає українським. */
const RU_WORDS = /(?<!\p{L})(спасибо|очень|красота|красиво|как|какой|какая|что|где|есть|нет|да|цвет|цвета)(?!\p{L})/iu;

/** Мова запрошення — за коментарем і відповіддю разом (ШІ вже відповів мовою людини). */
export function inviteLang(comment: string, reply: string): "uk" | "ru" | "en" {
  const both = `${comment} ${reply}`;
  const lang = detectLang(both);
  return lang === "uk" && !/[ґєії]/i.test(both) && RU_WORDS.test(both) ? "ru" : lang;
}

/** Відповідь + запрошення, якщо ШІ його не написав. Задовге — лишаємо як є. */
export function withInvite(reply: string, comment: string, recent: readonly string[] = []): string {
  const text = reply.trim();
  if (!text || hasInvite(text)) return text;
  const joined = `${text}\n\n${inviteLine(inviteKind(comment), inviteLang(comment, text), recent)}`;
  return [...joined].length > INVITE_MAX_LEN ? text : joined;
}

const LEADS = Object.values(INVITES).flatMap((x) => Object.values(x).flat().map(lead));

/** Сама відповідь без посилань і наших готових рядків — щоб однакове запрошення не вважалось «повтором». */
export function withoutInvite(text: string): string {
  let t = text.replace(/https?:\/\/\S+/g, " ");
  for (const l of LEADS) t = t.replace(l, " ");
  return t.trim() || text.trim();
}

/** Підказка ШІ, куди запросити саме в цій відповіді. */
export function inviteHint(comment: string): string {
  const where: Record<InviteKind, string> = {
    site: `на сайт, з посиланням ${SITE}`,
    bot: `у Telegram за порадою, з посиланням ${BOT}`,
    profile: "у наш профіль (там живі фото й посилання на всі кольори), саме посилання тут НЕ пиши",
  };
  return `Запрошення в цій відповіді: ${where[inviteKind(comment)]}. Своїми словами, одне коротке речення наприкінці.`;
}
