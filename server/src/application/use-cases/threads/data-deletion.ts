/**
 * Запит Meta «Видалення даних / Uninstall» для Threads — чисті правила (без бази й мережі).
 *
 * Meta надсилає підписаний signed_request з user_id того, хто відключив застосунок або попросив видалити дані.
 * Це може бути акаунт магазину, а може — тестовий акаунт чи акаунт перевіряльника Meta (App Review).
 * Стерти все й відключити Threads можна ЛИШЕ для акаунта магазину; для іншого id — токен магазину не чіпаємо.
 */

export type DeletionScope = "shop" | "other";

/**
 * Чий це запит.
 * connected — зараз підключено токен; connectedId — THREADS_USER_ID підключеного акаунта;
 * lastId — id останнього підключеного акаунта магазину (лишається після відключення в CRM).
 * Поки Threads підключено, порівнюємо лише з поточним акаунтом — щоб запит про старий акаунт не відключив новий.
 */
export function deletionScope(userId: string | null | undefined, shop: { connected: boolean; connectedId: string; lastId: string }): DeletionScope {
  const id = String(userId ?? "").trim();
  if (!/^\d+$/.test(id)) return "other";
  const ids = shop.connected ? [shop.connectedId] : [shop.connectedId, shop.lastId];
  return ids.some((x) => !!x && x === id) ? "shop" : "other";
}

/** id для журналу й сповіщень: лише початок і кінець, без повного номера. */
export function maskThreadsId(userId: string | null | undefined): string {
  const id = String(userId ?? "").replace(/\D/g, "");
  if (!id) return "—";
  return id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : "…";
}

/** Текст адмінам (Telegram, HTML) — один на кожен запит Meta. Без спецсимволів HTML. */
export function deletionAlertText(scope: DeletionScope, userId: string | null | undefined): string {
  const who = maskThreadsId(userId);
  if (scope === "shop") {
    return (
      `🗑 Meta надіслала запит на видалення даних Threads від акаунта магазину (id ${who}).\n\n` +
      `Виконано: діалоги Threads, знайдені пости, наші коментарі й пости за посиланням видалено, Threads відключено.\n` +
      `Щоб знову працювати з Threads: CRM → Налаштування → Інтеграції → Threads → «Підключити Threads».`
    );
  }
  return (
    `ℹ️ Meta надіслала запит на видалення даних Threads від іншого користувача (id ${who}), не від акаунта магазину.\n\n` +
    `Даних, прив'язаних до цього id, у CRM немає — нічого не видалено. Threads магазину працює як і раніше.\n` +
    `Якщо це тестовий акаунт або перевірка Meta — нічого робити не треба.`
  );
}
