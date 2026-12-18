/**
 * 18.12.2026: які канали показуються й працюють у «Діалогах» (налаштування `dialogs.channels`).
 *
 * Вимкнений канал нічого не видаляє: діалоги й повідомлення лишаються в базі, нові вхідні тихо
 * зберігаються (варіант «А»), але їх не видно в CRM, ІІ не відповідає, нагадування й сповіщення не йдуть,
 * автовідповіді Threads не надсилаються. Повернути — поставити галочку в CRM → «Налаштування».
 */
export const DIALOG_CHANNELS = ["TELEGRAM", "INSTAGRAM", "FACEBOOK", "THREADS"] as const;
export type DialogChannel = (typeof DIALOG_CHANNELS)[number];

/** Типово — лише Telegram-бот. */
export const DEFAULT_DIALOG_CHANNELS: DialogChannel[] = ["TELEGRAM"];

/**
 * Джерело увімкнених каналів. null — фільтра немає (усі канали, як було до налаштування): так поводяться
 * сервіси, яким його не передали (старі тести, інструменти).
 */
export type DialogChannelsSource = () => Promise<readonly string[] | null>;

export const NO_CHANNEL_FILTER: DialogChannelsSource = async () => null;

/** Чи увімкнений канал. null (фільтра немає) — так. */
export function channelOn(enabled: readonly string[] | null, channel: string): boolean {
  return enabled === null || enabled.includes(channel);
}

/** Умова Prisma `channel` для списків і лічильників; undefined — без фільтра. */
export function channelWhere(enabled: readonly string[] | null): { in: DialogChannel[] } | undefined {
  if (enabled === null) return undefined;
  return { in: DIALOG_CHANNELS.filter((c) => enabled.includes(c)) };
}

/** Чи увімкнена хоч одна соцмережа (тоді показуємо розділ «Соцмережі»). */
export function socialOn(enabled: readonly string[] | null): boolean {
  return enabled === null || enabled.some((c) => c !== "TELEGRAM");
}
