/**
 * Етап 5: меню команд @StanSmayBot і клієнтські команди.
 *
 * Меню (setMyCommands) — за областями видимості Telegram:
 *   - default (+ language_code ru / en / uk): лише клієнтські /start /catalog /order /help;
 *   - chat (особистий чат кожного ADMIN_TG_IDS): клієнтські + службові /test /whoami /stats /register;
 *   - all_group_chats: службові (групи — це операторські чати).
 * Меню лише ховає команди; права все одно перевіряються в обробниках.
 * Назву, опис і фото бота НЕ змінюємо.
 */
import { InlineKeyboard, Keyboard, type Api, type Context } from "grammy";
import type { ShopItem, ShopOrder } from "../../application/use-cases/bot/ShopBotQueries.js";
import { errorText, isChatUnreachable } from "../../infrastructure/telegram/AdminReach.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.commands");

export type Lang = "uk" | "ru" | "en";
export const botLang = (code?: string | null): Lang => (code === "ru" ? "ru" : code?.startsWith("en") ? "en" : "uk");

type Cmd = { command: string; description: string };

export const CUSTOMER_COMMANDS: Record<Lang, Cmd[]> = {
  uk: [
    { command: "start", description: "Почати: про магазин і як замовити" },
    { command: "catalog", description: "Хіти в наявності з цінами" },
    { command: "order", description: "Мої замовлення і ТТН" },
    { command: "help", description: "Доставка, оплата, контакти" },
  ],
  ru: [
    { command: "start", description: "Начать: о магазине и как заказать" },
    { command: "catalog", description: "Хиты в наличии с ценами" },
    { command: "order", description: "Мои заказы и ТТН" },
    { command: "help", description: "Доставка, оплата, контакты" },
  ],
  en: [
    { command: "start", description: "Start: about the shop and how to order" },
    { command: "catalog", description: "Bestsellers in stock with prices" },
    { command: "order", description: "My orders and tracking numbers" },
    { command: "help", description: "Delivery, payment, contacts" },
  ],
};

export const ADMIN_COMMANDS: Cmd[] = [
  { command: "test", description: "Перевірити API Нової Пошти" },
  { command: "whoami", description: "ID цього чату" },
  { command: "stats", description: "Замовлення за сьогодні" },
  { command: "register", description: "Підключити групу до сповіщень" },
];
/** Етап 8: лише в особистому чаті адміна (не в групах). */
export const ADMIN_DM_COMMANDS: Cmd[] = [
  { command: "threads", description: "Пост Threads за посиланням → варіанти коментаря" },
  { command: "inventory", description: "Інвентаризація: залишки й підрахунок" },
  { command: "client", description: "Перевірити бота як клієнт (ІІ-продавець)" },
  { command: "admin", description: "Повернутися в режим адміна" },
];

type CommandsApi = Pick<Api, "setMyCommands">;

export type CommandHooks = {
  /** Адмін ще не натиснув Start у боті («chat not found») — тихо, без помилки старту. */
  onUnreachable?: (chatId: number, reason: string) => unknown;
  onReachable?: (chatId: number) => unknown;
};

/**
 * Виставляє меню команд за областями. Повертає кількість успішних викликів (для логів / тестів).
 * Етап 9: кожна область — окремо; помилка однієї (напр. адмін не натиснув Start → «chat not found»)
 * не зупиняє решту й не валить старт бота.
 */
export async function syncBotCommands(api: CommandsApi, adminIds: readonly number[], hooks: CommandHooks = {}): Promise<number> {
  let n = 0;
  const call = async (...args: Parameters<CommandsApi["setMyCommands"]>): Promise<boolean> => {
    try {
      await api.setMyCommands(...args);
      n++;
      return true;
    } catch (e) {
      const scope = args[1]?.scope;
      const chatId = scope && scope.type === "chat" ? Number(scope.chat_id) : null;
      if (chatId !== null && isChatUnreachable(e)) {
        if (hooks.onUnreachable) await Promise.resolve(hooks.onUnreachable(chatId, errorText(e))).catch(() => undefined);
        else log.info({ chatId, err: errorText(e) }, "tg.commands.admin_not_started");
      } else {
        log.warn({ scope: scope?.type, chatId, err: errorText(e) }, "tg.commands.scope_failed");
      }
      return false;
    }
  };
  await call(CUSTOMER_COMMANDS.uk, { scope: { type: "default" } });
  for (const lang of ["uk", "ru", "en"] as const) await call(CUSTOMER_COMMANDS[lang], { scope: { type: "default" }, language_code: lang });
  await call(ADMIN_COMMANDS, { scope: { type: "all_group_chats" } });
  for (const id of adminIds) {
    if (await call([...CUSTOMER_COMMANDS.uk, ...ADMIN_COMMANDS, ...ADMIN_DM_COMMANDS], { scope: { type: "chat", chat_id: id } })) {
      if (hooks.onReachable) await Promise.resolve(hooks.onReachable(id)).catch(() => undefined);
    }
  }
  return n;
}

// ── Тексти ───────────────────────────────────────────────────
const STATUS: Record<Lang, Record<string, string>> = {
  uk: { NEW: "нове", CONFIRMED: "підтверджене", SHIPPED: "відправлене", DELIVERED: "отримане", REFUSED: "відмова", RETURNED: "повернення", CANCELLED: "скасоване" },
  ru: { NEW: "новый", CONFIRMED: "подтверждён", SHIPPED: "отправлен", DELIVERED: "получен", REFUSED: "отказ", RETURNED: "возврат", CANCELLED: "отменён" },
  en: { NEW: "new", CONFIRMED: "confirmed", SHIPPED: "shipped", DELIVERED: "delivered", REFUSED: "refused", RETURNED: "returned", CANCELLED: "cancelled" },
};
const LOCALE: Record<Lang, string> = { uk: "uk-UA", ru: "ru-UA", en: "en-GB" };
const uah = (n: number, l: Lang) => `${n.toLocaleString(LOCALE[l])} ₴`;
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

export const T = {
  start: (l: Lang, site: string, aiChat: boolean) =>
    ({
      uk:
        `Вітаю💖 Це <b>StanSmay</b> — оригінальні Stanley з офіційного сайту Stanley USA.\n` +
        `Відправка з Одеси Новою Поштою 1–2 дні 🇺🇦📦\n\n` +
        (aiChat
          ? `<b>Як замовити:</b> просто напишіть сюди, що шукаєте — наприклад <i>«рожевий 40 oz»</i> або <i>«які кольори є?»</i>. Підкажу ціну й наявність і оформимо замовлення прямо тут 🤍\n\n`
          : `<b>Як замовити:</b> на сайті ${site} або в Direct Instagram.\n\n`) +
        `Або оберіть кнопку нижче 👇`,
      ru:
        `Здравствуйте💖 Это <b>StanSmay</b> — оригинальные Stanley с официального сайта Stanley USA.\n` +
        `Отправка из Одессы Новой Почтой 1–2 дня 🇺🇦📦\n\n` +
        (aiChat
          ? `<b>Как заказать:</b> просто напишите сюда, что ищете — например <i>«розовый 40 oz»</i> или <i>«какие цвета есть?»</i>. Подскажу цену и наличие и оформим заказ прямо здесь 🤍\n\n`
          : `<b>Как заказать:</b> на сайте ${site} или в Direct Instagram.\n\n`) +
        `Или выберите кнопку ниже 👇`,
      en:
        `Hi💖 This is <b>StanSmay</b> — original Stanley from the official Stanley USA store.\n` +
        `Shipped from Odesa by Nova Poshta in 1–2 days 🇺🇦📦\n\n` +
        (aiChat
          ? `<b>How to order:</b> just type what you are looking for — e.g. <i>“pink 40 oz”</i> or <i>“which colours are in stock?”</i>. I will tell you the price and availability and we will place the order right here 🤍\n\n`
          : `<b>How to order:</b> on ${site} or via Instagram Direct.\n\n`) +
        `Or pick a button below 👇`,
    })[l],
  startButtons: (l: Lang) =>
    ({
      uk: { colors: "🎨 Кольори і ціни", how: "🛒 Як замовити", terms: "🚚 Доставка й оплата", orders: "🧾 Мої замовлення", site: "🌐 Сайт" },
      ru: { colors: "🎨 Цвета и цены", how: "🛒 Как заказать", terms: "🚚 Доставка и оплата", orders: "🧾 Мои заказы", site: "🌐 Сайт" },
      en: { colors: "🎨 Colours & prices", how: "🛒 How to order", terms: "🚚 Delivery & payment", orders: "🧾 My orders", site: "🌐 Website" },
    })[l],
  howToOrder: (l: Lang, site: string) =>
    ({
      uk:
        `🛒 <b>Як замовити</b>\n\n1️⃣ Напишіть модель і колір (або «які кольори є?» — надішлю наявність).\n` +
        `2️⃣ Надішліть одним повідомленням:\n   👤ПІБ\n   🏙Місто\n   📦Відділення Нової пошти #\n   📞Номер телефону\n` +
        `3️⃣ Оберіть оплату: накладений платіж з передоплатою 200 грн або повна оплата на рахунок ФОП.\n\n` +
        `«Відправка 1-2дні» 🇺🇦📦\nАбо оформіть на сайті: ${site}`,
      ru:
        `🛒 <b>Как заказать</b>\n\n1️⃣ Напишите модель и цвет (или «какие цвета есть?» — пришлю наличие).\n` +
        `2️⃣ Пришлите одним сообщением:\n   👤ФИО\n   🏙Город\n   📦Отделение Новой почты #\n   📞Номер телефона\n` +
        `3️⃣ Выберите оплату: наложенный платёж с предоплатой 200 грн или полная оплата на счёт ФОП.\n\n` +
        `«Отправка 1-2 дня» 🇺🇦📦\nИли оформите на сайте: ${site}`,
      en:
        `🛒 <b>How to order</b>\n\n1️⃣ Tell me the model and colour (or ask “which colours are in stock?”).\n` +
        `2️⃣ Send in one message:\n   👤Full name\n   🏙City\n   📦Nova Poshta branch #\n   📞Phone number\n` +
        `3️⃣ Choose payment: cash on delivery with a 200 UAH prepayment, or full payment to our FOP account.\n\n` +
        `Dispatch in 1–2 days 🇺🇦📦\nOr order on the website: ${site}`,
    })[l],
  // Етап 10: умови — як в Instagram (domain/shop-rules.ts): наложка з передоплатою 200 грн або повна оплата на ФОП.
  help: (l: Lang, site: string) =>
    ({
      uk:
        "🚚 <b>Доставка</b> — Новою Поштою з Одеси по всій Україні: відділення, поштомат або курʼєр. Відправка 1–2 дні; доставку оплачує покупець за тарифами НП.\n" +
        "💳 <b>Оплата</b> — накладений платіж з мінімальною передоплатою 200 грн на рахунок ФОП (НП бере за наложку 20 грн + 2%) або повна оплата на рахунок ФОП (без комісії). Реквізити надсилає менеджер.\n" +
        "🔁 <b>Обмін</b> — протягом 14 днів, якщо товар не був у використанні; брак чи пошкодження — обмін.\n" +
        `📞 <b>Контакти</b> — ${site}/contacts.html · Instagram Direct · або напишіть сюди.`,
      ru:
        "🚚 <b>Доставка</b> — Новой Почтой из Одессы по всей Украине: отделение, почтомат или курьер. Отправка 1–2 дня; доставку оплачивает покупатель по тарифам НП.\n" +
        "💳 <b>Оплата</b> — наложенный платёж с минимальной предоплатой 200 грн на счёт ФОП (НП берёт за наложку 20 грн + 2%) или полная оплата на счёт ФОП (без комиссии). Реквизиты присылает менеджер.\n" +
        "🔁 <b>Обмен</b> — в течение 14 дней, если товар не был в использовании; брак или повреждение — обмен.\n" +
        `📞 <b>Контакты</b> — ${site}/contacts.html · Instagram Direct · или напишите сюда.`,
      en:
        "🚚 <b>Delivery</b> — Nova Poshta from Odesa across Ukraine: branch, parcel locker or courier. Dispatch in 1–2 days; the buyer pays Nova Poshta delivery rates.\n" +
        "💳 <b>Payment</b> — cash on delivery with a 200 UAH prepayment to our FOP account (Nova Poshta charges 20 UAH + 2% for COD) or full payment to the FOP account (no fee). A manager sends the account details.\n" +
        "🔁 <b>Exchange</b> — within 14 days if the item was not used; defects or damage — exchange.\n" +
        `📞 <b>Contacts</b> — ${site}/contacts.html · Instagram Direct · or write here.`,
    })[l],
  catalogTitle: (l: Lang) => ({ uk: "🔥 <b>Хіти в наявності</b>", ru: "🔥 <b>Хиты в наличии</b>", en: "🔥 <b>Bestsellers in stock</b>" })[l],
  catalogEmpty: (l: Lang, site: string) =>
    ({ uk: `Каталог оновлюється — дивіться на сайті: ${site}`, ru: `Каталог обновляется — смотрите на сайте: ${site}`, en: `The catalogue is being updated — see ${site}` })[l],
  catalogAll: (l: Lang) => ({ uk: "🛍 Увесь каталог", ru: "🛍 Весь каталог", en: "🛍 Full catalogue" })[l],
  askPhone: (l: Lang) =>
    ({
      uk: "Щоб показати ваші замовлення, поділіться, будь ласка, номером телефону, на який оформлювали замовлення — кнопкою нижче.",
      ru: "Чтобы показать ваши заказы, поделитесь, пожалуйста, номером телефона, на который оформляли заказ, — кнопкой ниже.",
      en: "To show your orders, please share the phone number you used for ordering — tap the button below.",
    })[l],
  sharePhone: (l: Lang) => ({ uk: "📱 Поділитися номером", ru: "📱 Поделиться номером", en: "📱 Share my number" })[l],
  notOwnContact: (l: Lang) =>
    ({ uk: "Будь ласка, поділіться саме своїм номером кнопкою «Поділитися номером».", ru: "Пожалуйста, поделитесь именно своим номером кнопкой «Поделиться номером».", en: "Please share your own number with the “Share my number” button." })[l],
  noOrders: (l: Lang, site: string) =>
    ({ uk: `Замовлень на цей номер не знайшли. Оформити: ${site} або напишіть сюди.`, ru: `Заказов на этот номер не нашли. Оформить: ${site} или напишите сюда.`, en: `No orders found for this number. Order at ${site} or write here.` })[l],
  ordersTitle: (l: Lang) => ({ uk: "🧾 <b>Ваші замовлення</b>", ru: "🧾 <b>Ваши заказы</b>", en: "🧾 <b>Your orders</b>" })[l],
  noAccess: (l: Lang) => ({ uk: "Ця команда — для адміністраторів магазину.", ru: "Эта команда — для администраторов магазина.", en: "This command is for shop administrators." })[l],
};

export function renderCatalog(items: ShopItem[], l: Lang, site: string): { text: string; kb: InlineKeyboard } {
  const kb = new InlineKeyboard();
  if (!items.length) return { text: T.catalogEmpty(l, site), kb: kb.url(T.catalogAll(l), site) };
  const lines = items.map((p) => {
    // oldPrice тут уже лише підтверджена власником (ShopBotQueries → shownOldPrice).
    const old = p.oldPrice && p.oldPrice > p.price ? ` <s>${uah(p.oldPrice, l)}</s>` : "";
    return `• ${esc(p.name)} — <b>${uah(p.price, l)}</b>${old}`;
  });
  for (const p of items) kb.url(`${p.name.slice(0, 40)} · ${uah(p.price, l)}`, `${site}/product.html?id=${encodeURIComponent(p.sku)}`).row();
  kb.url(T.catalogAll(l), `${site}/catalog.html`);
  return { text: `${T.catalogTitle(l)}\n\n${lines.join("\n")}`, kb };
}

export function renderOrders(orders: ShopOrder[], l: Lang): string {
  const lines = orders.map((o) => {
    const d = o.createdAt.toLocaleDateString(LOCALE[l], { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Kyiv" });
    const ttn = o.ttn ? `\n   ТТН <code>${esc(o.ttn)}</code>` : "";
    return `• <b>${esc(o.number)}</b> · ${d} · ${STATUS[l][o.status] ?? o.status} · ${uah(o.total, l)}${ttn}`;
  });
  return `${T.ordersTitle(l)}\n\n${lines.join("\n")}`;
}

export const phoneKeyboard = (l: Lang) => new Keyboard().requestContact(T.sharePhone(l)).resized().oneTime();

export const langOf = (ctx: Context): Lang => botLang(ctx.from?.language_code);
