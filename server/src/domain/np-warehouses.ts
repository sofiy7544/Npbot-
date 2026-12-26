/**
 * Етап 13: пошук відділень / поштоматів Нової Пошти для сайту, /go/, Telegram-магазину та ШІ-продавця.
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

/** Слово вулиці / будинку: «вул. Садова 5», «просп. Миру, буд. 12». */
const STREET =
  /(?:^|[^\p{L}])(?:вул(?:иця|иці)?|ул(?:ица)?|просп(?:ект)?|пр-?т|бульв?(?:ар)?|б-р|пров(?:улок)?|пер(?:еулок)?|площа|пл|шосе|набережна|буд(?:инок)?|дім|дом|кв(?:артира)?|street|st)(?![\p{L}])/iu;
export function looksLikeStreet(text: string): boolean {
  return STREET.test(text);
}

/**
 * 26.12.2026 (аудит): номер відділення / поштомата з тексту покупця. Раніше бралось перше число в рядку, і
 * «вул. Садова 5» ставало відділенням №5. Беремо лише явний номер: «Відділення №5», «№ 5», «5», «5, вул. Садова».
 * Незрозуміло — null: ТТН не створиться, менеджер уточнить. Та сама логіка в docs/order-api.js і docs/go/assets/landing.js.
 */
export function warehouseNumberFromText(text: string | null | undefined): string | null {
  const s = String(text ?? "").trim();
  if (!s) return null;
  // «Відділення №5», «відд. 5», «від 5», «поштомат "Нова Пошта" №12345», «НП 5».
  const word = /(?<!\p{L})(?:відділенн\p{L}*|отделени\p{L}*|відд?|отд|поштомат\p{L}*|почтомат\p{L}*|postomat|branch|пункт\p{L}*|нп|np)(?!\p{L})\.?\s*(?:"[^"]*"|«[^»]*»)?\s*[:#№-]?\s*(?:номер|№)?\s*(\d{1,6})(?![\p{L}\d/])/iu.exec(s);
  if (word) return word[1]!;
  const sign = /[№#]\s*(\d{1,6})(?![\p{L}\d/])/u.exec(s);
  if (sign && !STREET.test(s.slice(0, sign.index))) return sign[1]!;
  // «5 відділення», «5-те відділення».
  const back = /(?<![\p{L}\d/])(\d{1,6})\s*(?:-?(?:те|тє|ше|ге|ме|е|ое))?\s*(?:відділ|отдел|поштом|почтом)/iu.exec(s);
  if (back && !STREET.test(s.slice(0, back.index))) return back[1]!;
  // Лише номер, або номер, а далі адреса через кому / дужку.
  return /^(\d{1,6})(?=$|\s*[,;:(])/.exec(s)?.[1] ?? null;
}
