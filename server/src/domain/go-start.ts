/**
 * 21.12.2026, власник: кнопка «Замовити в Telegram» на лендингу /go/ відкриває бота з товаром:
 * https://t.me/<bot>?start=go_<артикул>  (напр. go_q40-cream). Telegram пропускає в /start лише
 * A–Z a–z 0–9 _ - і до 64 символів. Бот знаходить товар у каталозі й передає ШІ-продавцю запит
 * від імені покупця — тож і продавець, і CRM «Діалоги» одразу знають модель і колір.
 */
export function parseGoStart(payload: string | null | undefined): string | null {
  const m = /^go_([A-Za-z0-9][A-Za-z0-9-]{1,48})$/.exec(String(payload ?? "").trim());
  return m ? m[1]!.toLowerCase() : null;
}

export type GoStartItem = { name: string; color: string | null; price: number };

/** Повідомлення від імені покупця для ШІ-продавця і CRM «Діалоги». */
export function goStartRequest(item: GoStartItem): string {
  const color = item.color && !item.name.toLowerCase().includes(item.color.toLowerCase()) ? `, колір ${item.color}` : "";
  return `🛒 З сайту: хочу замовити ${item.name}${color} (${Math.round(item.price)} грн).`;
}

/** Відповідь, коли ШІ-продавця вимкнено: товар, ціна і форма замовлення. */
export function goStartReply(item: GoStartItem, orderForm: string): string {
  const color = item.color && !item.name.toLowerCase().includes(item.color.toLowerCase()) ? `, колір ${item.color}` : "";
  return `Вітаю💖 Ви обрали ${item.name}${color} — ${Math.round(item.price)} грн.\n\n${orderForm}`;
}
