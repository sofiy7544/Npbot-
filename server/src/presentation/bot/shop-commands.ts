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
import { MENU_BUTTON, customerOrderNo } from "../../domain/miniapp.js";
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
/** Адмінам: лише довідка (без команд покупця). */
export const ADMIN_HELP: Cmd[] = [{ command: "help", description: "Команди адміна" }];
/** Етап 8: лише в особистому чаті адміна (не в групах). */
export const ADMIN_DM_COMMANDS: Cmd[] = [
  { command: "threads", description: "Пост Threads за посиланням → варіанти коментаря" },
  { command: "inventory", description: "Інвентаризація: залишки й підрахунок" },
  { command: "client", description: "Перевірити бота як клієнт (ІІ-продавець)" },
  { command: "admin", description: "Повернутися в режим адміна" },
];

type CommandsApi = Pick<Api, "setMyCommands"> & Partial<Pick<Api, "setChatMenuButton">>;

export type CommandHooks = {
  /** Етап 12: адреса Mini App (https) для кнопки меню «🛍 Магазин». "" / не задано — кнопку не чіпаємо. */
  menuUrl?: string;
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
    // 18.12.2026 (власник): адмінам магазин у боті не потрібен — без /start, /catalog, /order покупця.
    if (await call([...ADMIN_HELP, ...ADMIN_COMMANDS, ...ADMIN_DM_COMMANDS], { scope: { type: "chat", chat_id: id } })) {
      if (hooks.onReachable) await Promise.resolve(hooks.onReachable(id)).catch(() => undefined);
    }
  }
  if (hooks.menuUrl && /^https:\/\//.test(hooks.menuUrl) && api.setChatMenuButton) {
    // Кнопка меню за замовчуванням (усі особисті чати): «🛍 Магазин» → Mini App. Помилка не зупиняє старт.
    try {
      await api.setChatMenuButton({ menu_button: { type: "web_app", text: MENU_BUTTON, web_app: { url: hooks.menuUrl } } });
      n++;
      log.info({ url: hooks.menuUrl }, "tg.menu_button_synced");
    } catch (e) {
      log.warn({ err: errorText(e) }, "tg.menu_button_failed");
    }
  }
  // У приватних чатах адмінів замість «🛍 Магазин» — звичайне меню команд.
  if (api.setChatMenuButton) {
    for (const id of adminIds) {
      try {
        await api.setChatMenuButton({ chat_id: id, menu_button: { type: "commands" } });
        n++;
      } catch (e) {
        if (!isChatUnreachable(e)) log.warn({ chatId: id, err: errorText(e) }, "tg.admin_menu_button_failed");
      }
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
  // Етап 12: коротке привітання (підпис до фото) + одна кнопка «🛍 Відкрити магазин» (Mini App).
  start: (l: Lang, site: string, aiChat: boolean) =>
    ({
      uk:
        `<b>Оригінальні Stanley</b> 🤍 Відправка з Одеси 1–2 дні 🇺🇦📦\n\n` +
        `Оберіть модель і колір та оформіть замовлення в магазині — кнопка нижче 👇\n\n` +
        (aiChat ? `Є питання? Просто напишіть — відповімо.` : `Є питання? Контакти: ${site}/contacts.html`),
      ru:
        `<b>Оригинальные Stanley</b> 🤍 Отправка из Одессы 1–2 дня 🇺🇦📦\n\n` +
        `Выберите модель и цвет и оформите заказ в магазине — кнопка ниже 👇\n\n` +
        (aiChat ? `Есть вопросы? Просто напишите — ответим.` : `Есть вопросы? Контакты: ${site}/contacts.html`),
      en:
        `<b>Original Stanley</b> 🤍 Shipped from Odesa in 1–2 days 🇺🇦📦\n\n` +
        `Pick a model and colour and place your order in the shop — button below 👇\n\n` +
        (aiChat ? `Questions? Just write here — we will answer.` : `Questions? Contacts: ${site}/contacts.html`),
    })[l],
  /** Кнопка Mini App і короткий рядок до неї (старі кнопки привітання, /catalog). */
  openShop: (l: Lang) => ({ uk: "🛍 Відкрити магазин", ru: "🛍 Открыть магазин", en: "🛍 Open the shop" })[l],
  shopHint: (l: Lang) =>
    ({
      uk: "Усі моделі, кольори й ціни — у магазині. Оформлення займає хвилину 🤍",
      ru: "Все модели, цвета и цены — в магазине. Оформление занимает минуту 🤍",
      en: "All models, colours and prices are in the shop. Ordering takes a minute 🤍",
    })[l],
  // Етап 10: умови — як в Instagram (domain/shop-rules.ts): наложка з передоплатою 200 грн або повна оплата — карткою онлайн (з 18.12.2026 без переказу на ФОП).
  help: (l: Lang, site: string) =>
    ({
      uk:
        "🚚 <b>Доставка</b> — Новою Поштою з Одеси по всій Україні: відділення, поштомат або курʼєр. Відправка 1–2 дні; доставку оплачує покупець за тарифами НП.\n" +
        "💳 <b>Оплата</b> — накладений платіж з мінімальною передоплатою 200 грн (НП бере за наложку 20 грн + 2%) або повна оплата (без комісії). Оплата карткою онлайн: Apple Pay, Google Pay або картка — посилання надішлемо в чат.\n" +
        "🔁 <b>Обмін</b> — протягом 14 днів, якщо товар не був у використанні; брак чи пошкодження — обмін.\n" +
        `📞 <b>Контакти</b> — ${site}/contacts.html · Instagram Direct · або напишіть сюди.`,
      ru:
        "🚚 <b>Доставка</b> — Новой Почтой из Одессы по всей Украине: отделение, почтомат или курьер. Отправка 1–2 дня; доставку оплачивает покупатель по тарифам НП.\n" +
        "💳 <b>Оплата</b> — наложенный платёж с минимальной предоплатой 200 грн (НП берёт за наложку 20 грн + 2%) или полная оплата (без комиссии). Оплата картой онлайн: Apple Pay, Google Pay или карта — ссылку пришлём в чат.\n" +
        "🔁 <b>Обмен</b> — в течение 14 дней, если товар не был в использовании; брак или повреждение — обмен.\n" +
        `📞 <b>Контакты</b> — ${site}/contacts.html · Instagram Direct · или напишите сюда.`,
      en:
        "🚚 <b>Delivery</b> — Nova Poshta from Odesa across Ukraine: branch, parcel locker or courier. Dispatch in 1–2 days; the buyer pays Nova Poshta delivery rates.\n" +
        "💳 <b>Payment</b> — cash on delivery with a 200 UAH prepayment (Nova Poshta charges 20 UAH + 2% for COD) or full payment (no fee). Pay by card online: Apple Pay, Google Pay or card — we send the link in the chat.\n" +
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
  noOrders: (l: Lang, _site: string) =>
    ({
      uk: "Дякуємо, номер отримали 🤍 Замовлень на нього поки немає — оформити можна в магазині (кнопка «🛍 Магазин») або просто напишіть сюди.",
      ru: "Спасибо, номер получили 🤍 Заказов на него пока нет — оформить можно в магазине (кнопка «🛍 Магазин») или просто напишите сюда.",
      en: "Thanks, we got your number 🤍 No orders on it yet — order in the shop (the “🛍 Shop” button) or just write here.",
    })[l],
  ordersTitle: (l: Lang) => ({ uk: "🧾 <b>Ваші замовлення</b>", ru: "🧾 <b>Ваши заказы</b>", en: "🧾 <b>Your orders</b>" })[l],
  noAccess: (l: Lang) => ({ uk: "Ця команда — для адміністраторів магазину.", ru: "Эта команда — для администраторов магазина.", en: "This command is for shop administrators." })[l],
};

/** Етап 12: кнопка «🛍 Відкрити магазин» — Mini App (https), інакше — посилання на сайт. */
export function shopKeyboard(l: Lang, shopUrl: string, site: string): InlineKeyboard {
  return /^https:\/\//.test(shopUrl) ? new InlineKeyboard().webApp(T.openShop(l), shopUrl) : new InlineKeyboard().url(T.openShop(l), site);
}

export function renderCatalog(items: ShopItem[], l: Lang, site: string, shopUrl = ""): { text: string; kb: InlineKeyboard } {
  const kb = /^https:\/\//.test(shopUrl) ? new InlineKeyboard().webApp(T.openShop(l), shopUrl).row() : new InlineKeyboard();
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
    return `• <b>${esc(customerOrderNo(o.number))}</b> · ${d} · ${STATUS[l][o.status] ?? o.status} · ${uah(o.total, l)}${ttn}`;
  });
  return `${T.ordersTitle(l)}\n\n${lines.join("\n")}`;
}

export const phoneKeyboard = (l: Lang) => new Keyboard().requestContact(T.sharePhone(l)).resized().oneTime();

/**
 * Етап 13: бот говорить із клієнтами українською (як магазин в Instagram; 95% клієнтів пишуть українською),
 * незалежно від мови інтерфейсу Telegram — інакше привітання російською, а товари й умови з CRM українською.
 * Описи команд у меню (syncBotCommands) й далі за language_code — вони повні для uk/ru/en.
 */
export const langOf = (_ctx: Context): Lang => "uk";
