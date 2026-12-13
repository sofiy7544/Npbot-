/**
 * Етап 13: пошук відділень / поштоматів Нової Пошти для сайту, /go/, Telegram-магазину та ІІ-продавця.
 *
 * • Порядок за запитом «1»: спершу точний номер (№1), далі номери, що починаються з «1» (10, 11, 100…),
 *   і лише потім збіги в адресі. Усередині групи — за номером.
 * • Відділення/поштомати з обмеженим доступом («ТІЛЬКИ ДЛЯ МЕШКАНЦІВ», «для співробітників» тощо)
 *   не показуємо першими: вони йдуть у кінець списку з позначкою restricted.
 */
const RESTRICTED =
  /(тільки|лише|виключно|только|исключительно)\s+для\b|для\s+(мешканц|жител|співробітник|сотрудник|працівник|работник|персонал|студент|клієнт|резидент|відвідувач)/i;

export function isRestrictedWarehouse(description: string): boolean {
  return RESTRICTED.test(description);
}

export function rankWarehouses<T extends { number: string; description: string }>(all: readonly T[], query: string | undefined, limit: number): T[] {
  const q = (query ?? "").toLowerCase().trim().replace(/^№\s*/, "");
  const num = (w: T) => Number(w.number) || Number.MAX_SAFE_INTEGER;
  const tier = (w: T): number => {
    if (!q) return 2;
    if (w.number === q) return 0;
    if (w.number.startsWith(q)) return 1;
    if (w.description.toLowerCase().includes(q)) return 2;
    return -1;
  };
  return all
    .map((w) => ({ w, t: tier(w), r: isRestrictedWarehouse(w.description) ? 1 : 0 }))
    .filter((x) => x.t >= 0)
    .sort((a, b) => a.r - b.r || a.t - b.t || num(a.w) - num(b.w))
    .slice(0, limit)
    .map((x) => x.w);
}
