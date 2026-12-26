/**
 * 26.12.2026 (власниця): покупець не має чекати менеджера годинами. Чисті правила нагадувань адмінам:
 * коли нагадувати, що вважати обіцянкою «менеджер відповість», яке повідомлення відповіді не потребує.
 */
import { esc } from "../shared/html.js";
import { kyivHour } from "../shared/kyiv-time.js";

/** Причина в CRM, коли в діалозі, який веде менеджер, клієнт написав ще раз. */
export const WAITING_REASON = "клієнт чекає відповіді";

/** Через скільки хвилин очікування нагадувати. Після останнього — більше не турбуємо. */
export const WAIT_STEPS_MIN: readonly number[] = [15, 60, 180, 360, 720, 1440, 2880];
/** Уночі не нагадуємо: лише 9:00–22:00 за Києвом. */
export const REMIND_FROM = 9;
export const REMIND_TO = 22;

/** Скільки нагадувань уже мало вийти за цей час очікування. */
export function stepsPassed(waitedMs: number): number {
  return WAIT_STEPS_MIN.filter((m) => waitedMs >= m * 60_000).length;
}

/** Чи пора нагадати: пройдено новий крок і зараз не ніч. Пропущені вночі кроки — одним повідомленням. */
export function reminderDue(since: Date, sent: number, now: Date): boolean {
  const h = kyivHour(now);
  return h >= REMIND_FROM && h < REMIND_TO && stepsPassed(now.getTime() - since.getTime()) > sent;
}

/** «Дякую», «ок», смайлик — відповіді менеджера не чекають. */
export function isClosingMessage(text: string): boolean {
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}\s?[\]]/gu, " ").replace(/\s+/g, " ").trim();
  if (!t) return true;
  return /^((щиро |дуже |велике |большое )?(дякую|дякуємо|спасибі|спасибо|дяки|ок|окей|ok|okay|добре|хорошо|зрозуміло|понятно|супер|чудово|гарного дня|thanks|thank you)( вам| вам дуже| дуже| большое)? ?)+$/u.test(t);
}

/**
 * ШІ написав клієнту, що менеджер відповість / що передає менеджеру. Умовне («якщо надішлете — передам») не рахуємо.
 * Так сервер сам покличе менеджера, навіть коли ШІ забув викликати handoff_to_manager.
 */
export function promisesManager(text: string): boolean {
  const give = /(?<!\p{L})(?:переда(м|ю|мо|ємо|ла|в|ли)|покличу|кличу|передаю|передам)(?!\p{L})[^.!?\n]{0,40}менеджер/iu;
  const act =
    "(?:відповість|відпише|зв['’ʼ]яжеться|підготує|надішле|напише|уточнить|підкаже|перевірить|зателефонує|подзвонить|передзвонить|повідомить|розрахує|допоможе|ответит|напишет|свяжется|позвонит|перезвонит|подскажет|уточнит|поможет|рассчитает|пришлет|пришлёт|сообщит)";
  const will = new RegExp(`менеджер[^.!?\\n]{0,40}${act}|${act}[^.!?\\n]{0,20}менеджер`, "iu");
  // «Якщо надішлете…», «Після оплати менеджер надішле ТТН» — звичайний порядок, а не обіцянка відповісти зараз.
  const conditional = /^[^\p{L}]*(?:якщо|коли|если|когда|після|после|щойно|як тільки)(?!\p{L})|(?<!\p{L})(?:якщо|если)(?!\p{L})|(?:після|после)\s+(?:оплати|оплаты|передоплати|предоплаты|відправки|отправки)/iu;
  return text.split(/(?<=[.!?])\s|\n/).some((s) => (give.test(s) || will.test(s)) && !conditional.test(s));
}

/** «+», «👍», «Добре» на запитання менеджера — це відповідь «так», на неї чекають далі. «Дякую» — ні. */
export function answersQuestion(text: string, lastOut: string | null | undefined): boolean {
  if (!lastOut || !/\?[\s\p{Extended_Pictographic}\uFE0F)]*$/u.test(lastOut.trim())) return false;
  return !/дяку|спасиб|дяки|thank/iu.test(text);
}

export function waitText(ms: number): string {
  const min = Math.max(1, Math.floor(ms / 60_000));
  if (min < 60) return `${min} хв`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 && h < 24 ? `${h} год ${min % 60} хв` : `${h} год`;
  return `${Math.floor(h / 24)} дн`;
}

export type WaitingLine = { channel: string; who: string; waitedMs: number; lastText: string; url: string | null };

/** Одне повідомлення адмінам про всіх, хто чекає (HTML). */
export function waitingText(rows: readonly WaitingLine[]): string {
  return [
    `⏰ <b>${rows.length === 1 ? "Покупець чекає на відповідь" : `Чекають на відповідь: ${rows.length}`}</b>`,
    ...rows.map((r) => {
      const t = r.lastText.replace(/\s+/g, " ").trim();
      return [
        `\n${esc(r.channel)} · <b>${esc(r.who)}</b> — вже ${waitText(r.waitedMs)}`,
        ...(t ? [`«${esc(t.length > 200 ? `${t.slice(0, 200)}…` : t)}»`] : []),
        ...(r.url ? [`<a href="${esc(r.url)}">Відкрити діалог у CRM</a>`] : []),
      ].join("\n");
    }),
    "\nНагадування зупиняться, щойно Ви відповісте в CRM.",
  ].join("\n");
}
