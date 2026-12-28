/**
 * Telegram message + callback handlers.
 *
 * Thin layer: pulls Telegram payload → builds use-case input → dispatches.
 * NEVER puts business logic here. NEVER calls Prisma/NP/Redis directly.
 */
import type { WaitlistService } from "../../application/use-cases/waitlist/WaitlistService.js";
import type { Bot, Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { IngestMessageUseCase } from "../../application/use-cases/IngestMessageUseCase.js";
import { DRAFT_TOO_OLD_TEXT, draftTooOld, type CreateTtnUseCase } from "../../application/use-cases/CreateTtnUseCase.js";
import { codFromOrderText } from "../../domain/text-order-cod.js";
import type { CreateTtnForOrderUseCase } from "../../application/use-cases/orders/CreateTtnForOrderUseCase.js";
import type { DraftRepository } from "../../application/ports/repositories.js";
import type { NovaPoshtaClient } from "../../application/ports/nova-poshta.js";
import type { HandleIncomingMessageUseCase } from "../../application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { TelegramChatService } from "../../application/use-cases/admin/TelegramChatService.js";
import type { ContentService } from "../../application/use-cases/marketing/ContentService.js";
import type { ShopBotQueries } from "../../application/use-cases/bot/ShopBotQueries.js";
import type { DailyTasksService } from "../../application/use-cases/marketing/DailyTasksService.js";
import type { ThreadsObserver } from "../../application/use-cases/threads/ThreadsObserver.js";
import type { InventoryService } from "../../application/use-cases/warehouse/InventoryService.js";
import { splitLinkMessage, strongReplyText, type ThreadsLinks } from "../../application/use-cases/threads/ThreadsLinks.js";
import { ASK_TEXT, LINK_HELP, capNote, draftMessages, linkHeader } from "./threads-links-view.js";
import { makeLogger } from "../../shared/logger.js";
import { T, langOf, phoneKeyboard, renderCatalog, renderOrders, shopKeyboard } from "./shop-commands.js";
import { renderPreview, renderSuccess, renderError, renderHelp, renderStart } from "./views.js";
import type { CustomerOrders } from "../../application/use-cases/bot/CustomerOrders.js";
import { goStartReply, goStartRequest, parseGoStart } from "../../domain/go-start.js";
import { ORDER_FORM } from "../../domain/sales-playbook.js";
import { CANCEL_CB, CANCEL_CB_RE, CANCEL_KEPT_TEXT, cancelButton, cancelConfirmText, cancelledText } from "../../domain/customer-cancel.js";

const log = makeLogger("tg.handlers");

export type Handlers = {
  ingest: IngestMessageUseCase;
  createTtn: CreateTtnUseCase;
  draftRepo: DraftRepository;
  np: NovaPoshtaClient;
  createTtnForOrder: CreateTtnForOrderUseCase;
  /** ТТН через підтвердження в групі Posta (коли ввімкнено й Posta ACTIVE). */
  ttnApproval?: {
    mode(): Promise<"approval" | "direct">;
    request(orderId: bigint, actor: string): Promise<{ ok: true; value: { already: boolean } } | { ok: false; error: { message: string } }>;
    decide(orderId: bigint, approve: boolean, by: string, byName: string, at: { chatId: number; messageId: number }): Promise<string>;
  };
  /** Чати, де кнопка «Створити ТТН» на замовленнях сайту доступна всім учасникам. */
  orderChats: readonly number[];
  /** Адміни — можуть натискати кнопку в будь-якому чаті. */
  adminIds: readonly number[];
  /**
   * Етап 2: особисті повідомлення від клієнтів → ШІ-асистент (TG_CUSTOMER_CHAT=true).
   * null — бот працює як раніше (лише розбір замовлень для операторів).
   */
  customerChat?: HandleIncomingMessageUseCase | null;
  /** ALLOWED_CHAT_IDS — оператори, чиї повідомлення розбираються як замовлення. */
  allowedChatIds?: readonly number[];
  /**
   * Етап 3: групи зі сповіщеннями, якими керують у CRM. Бота додали в групу → група
   * з'являється в CRM (сповіщення вимкнені, доки власник не ввімкне); /register від адміна
   * вмикає їх одразу.
   */
  chats?: TelegramChatService | null;
  /** Етап 4: кнопки автопілота ✅ / 🔄 / ❌ під сторіс і постами. */
  content?: ContentService | null;
  /** 29.12.2026: «Завдання дня» — кнопки під списком і «Відповів» під сповіщенням про коментар (лише адміни). */
  tasks?: Pick<DailyTasksService, "finish" | "answered"> | null;
  /** Етап 5: клієнтські команди /catalog /order /help і /stats для адмінів. */
  shop?: {
    queries: ShopBotQueries;
    siteUrl: () => string;
    /** Етап 12: адреса Mini App (PUBLIC_URL/tg/, https) — кнопка «🛍 Відкрити магазин». "" — лише сайт. */
    shopUrl?: () => string;
  } | null;
  /**
   * Етап 7: «Threads-спостерігач» — кнопки ✅ / ✏️ / ❌ під чернетками коментарів.
   * askEdit — ForceReply-повідомлення; editTarget — id коментаря, якщо це відповідь на таке повідомлення.
   */
  threads?: {
    observer: ThreadsObserver;
    askEdit: (chatId: number, id: bigint) => Promise<void>;
    editTarget: (chatId: number, replyToMessageId: number) => Promise<bigint | null>;
    /** Етап 8: пости Threads за посиланням — лише адміни (ADMIN_TG_IDS) в особистому чаті з ботом. */
    links?: ThreadsLinks | null;
  } | null;
  /**
   * Етап 9: інвентаризація — лише адміни в особистому чаті з ботом: /inventory і відповіді «q40-cream 5».
   * Нічого не надсилає в групи.
   */
  inventory?: InventoryService | null;
  /** Етап 10: «Повідомити, коли з'явиться» — посилання з сайту t.me/<бот>?start=wl_<артикул>. */
  waitlist?: Pick<WaitlistService, "subscribe"> | null;
  /** 18.12.2026: «Мої замовлення» з кнопкою «Скасувати» (лише неоплачені, лише свої, після підтвердження). */
  customerOrders?: (Pick<CustomerOrders, "openForTg" | "ownedLine" | "cancel"> & Partial<Pick<CustomerOrders, "linkByToken">>) | null;
};

/** Привітання адміна магазину в особистому чаті. */
export const ADMIN_WELCOME = [
  "👋 <b>Ви — адміністратор StanSmay.</b>",
  "",
  "Сюди я надсилатиму лише вам:",
  "• 🛒 нові замовлення;",
  "• 💬 коли клієнту потрібен живий менеджер;",
  "• 🧾 чеки оплати на перевірку;",
  "• 📦 товари, що закінчуються;",
  "• 📊 щоденний звіт о 21:00.",
  "",
  "Клієнтам я відповідаю сам: консультую й оформлюю замовлення. Усі діалоги — в CRM «Діалоги».",
  "",
  "🧪 Перевірити, як бачить бота клієнт — /client (повернутися — /admin)",
].join("\n");

/**
 * Аудит 19.12.2026: не-текстові повідомлення клієнта, які раніше губилися. Документи й фото (чеки) сюди не входять —
 * для них окремий обробник; venue (місце на карті) приходить разом із location.
 */
export const NON_TEXT_FILTERS = [
  "message:voice",
  "message:video_note",
  "message:video",
  "message:audio",
  "message:sticker",
  "message:animation",
  "message:location",
] as const;

type NonTextMessage = {
  voice?: unknown;
  video_note?: unknown;
  video?: unknown;
  audio?: unknown;
  sticker?: { emoji?: string };
  animation?: unknown;
  location?: unknown;
  caption?: string;
};

/**
 * Позначка для «Діалогів» замість тексту. Пояснення «бот не може прослухати» бачить і менеджер у CRM,
 * і ШІ-продавець — щоб він попросив написати текстом, а не вигадував зміст. null — не наш тип.
 */
export function nonTextPlaceholder(m: NonTextMessage): { kind: string; text: string } | null {
  const withCaption = (t: string) => (m.caption?.trim() ? `${t}\n${m.caption.trim()}` : t);
  // animation раніше за video/document: GIF у Telegram має кілька полів одночасно.
  if (m.animation) return { kind: "animation", text: withCaption("[GIF-анімація]") };
  if (m.voice) return { kind: "voice", text: withCaption("[голосове повідомлення — бот не може його прослухати]") };
  if (m.video_note) return { kind: "video_note", text: "[відеоповідомлення — бот не може його переглянути]" };
  if (m.video) return { kind: "video", text: withCaption("[відео — бот не може його переглянути]") };
  if (m.audio) return { kind: "audio", text: withCaption("[аудіо — бот не може його прослухати]") };
  if (m.sticker) return { kind: "sticker", text: m.sticker.emoji ? `[стікер ${m.sticker.emoji}]` : "[стікер]" };
  if (m.location) return { kind: "location", text: "[геолокація]" };
  return null;
}

const ADMIN_CLIENT_HINT = "\n\n🧪 Перевірити, як бот спілкується з клієнтами — /client (повернутися — /admin)";

export function registerHandlers(bot: Bot, deps: Handlers): void {
  /** Адмін магазину (ADMIN_TG_IDS). */
  const isAdmin = (ctx: Context): boolean => !!ctx.from && deps.adminIds.includes(ctx.from.id);
  /** Оператор: адмін, ALLOWED_CHAT_IDS або чат замовлень. */
  /** Адміни, які увімкнули «режим клієнта» (/client) — у приватному чаті бот говорить з ними як з покупцем. */
  const clientMode = new Set<number>();
  const inClientMode = (ctx: Context): boolean => ctx.chat?.type === "private" && !!ctx.from && clientMode.has(ctx.from.id);
  const isStaff = (ctx: Context): boolean => {
    if (inClientMode(ctx)) return false;
    if (isAdmin(ctx)) return true;
    const ids = [ctx.from?.id, ctx.chat?.id].filter((x): x is number => typeof x === "number");
    return ids.some((id) => (deps.allowedChatIds ?? []).includes(id) || deps.orderChats.includes(id));
  };
  /**
   * Аудит 18.12.2026: де бот розбирає текст на ТТН — особистий чат оператора або чат замовлень.
   * Одне правило для нових і для ВІДРЕДАГОВАНИХ повідомлень (раніше правки розбиралися від будь-кого).
   */
  const canParseOrders = async (ctx: Context): Promise<boolean> => {
    const chat = ctx.chat;
    if (!chat) return false;
    if (chat.type === "private") return isStaff(ctx);
    return deps.orderChats.includes(chat.id) || (deps.allowedChatIds ?? []).includes(chat.id) ||
      ((await deps.chats?.isOrderChat(chat.id).catch(() => false)) ?? false);
  };
  /** Клієнт магазину: особистий чат і не оператор. */
  const isShopper = (ctx: Context): boolean => ctx.chat?.type === "private" && !isStaff(ctx);
  /** Клієнт, чиї повідомлення обробляє ШІ-асистент (TG_CUSTOMER_CHAT=true). */
  const isCustomer = (ctx: Context): boolean => !!deps.customerChat && isShopper(ctx);
  const site = () => (deps.shop?.siteUrl() || "https://stanleybrand.com.ua").replace(/\/+$/, "");
  /** Етап 12: Mini App (https) або "". */
  const shopUrl = () => deps.shop?.shopUrl?.() ?? "";
  /** Підтверджувати публікації: адмін або будь-хто в групі з увімкненим «Контент». */
  const canApproveContent = async (ctx: Context): Promise<boolean> => {
    if (ctx.from && deps.adminIds.includes(ctx.from.id)) return true;
    const chatId = ctx.chat?.id;
    return chatId !== undefined && ((await deps.chats?.content().catch(() => [] as number[])) ?? []).includes(chatId);
  };

  /**
   * Службова команда від не-адміна. Клієнту в особистому чаті — звичайна підказка магазину (не «це для адмінів»:
   * клієнт не має знати про службові функції). У групі — як було: «команда для адміністраторів».
   */
  const notForClient = async (ctx: Context) => {
    const l = langOf(ctx);
    if (ctx.chat?.type === "private") await ctx.reply(T.shopHint(l), { reply_markup: shopKeyboard(l, shopUrl(), site()) });
    else await ctx.reply(T.noAccess(l));
  };

  // ── Commands ──────────────────────────────────────────────
  bot.command("start", async (ctx) => {
    // Етап 10: /start wl_<артикул> — запис у лист очікування (лише особистий чат клієнта).
    const wl = /^wl_([A-Za-z0-9_-]{1,60})$/.exec(ctx.match?.toString().trim() ?? "");
    if (wl && deps.waitlist && ctx.chat?.type === "private" && ctx.chat.id > 0) {
      try {
        const r = await deps.waitlist.subscribe({ sku: wl[1]!, source: "site", tgChatId: ctx.chat.id, name: [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || null });
        await ctx.reply(
          r.available
            ? `Вітаю💖 Цей товар зараз є в наявності ✨ Оформити можна на сайті ${site()} або напишіть тут — допоможемо.`
            : "Вітаю💖 Записали Вас ✨ Щойно товар з'явиться в наявності — напишемо сюди один раз.\n\nЯкщо маєте питання — пишіть, будь ласка 🤍",
          { link_preview_options: { is_disabled: true } },
        );
      } catch {
        await ctx.reply(`Не знайшли цей товар 🙈 Подивіться каталог: ${site()}`, { link_preview_options: { is_disabled: true } });
      }
      return;
    }
    // 26.12.2026: /start ord_<мітка> — кнопка «Статус замовлення в Telegram» після оформлення на сайті.
    const startArg = ctx.match?.toString().trim() ?? "";
    if (startArg.startsWith("ord_") && deps.customerOrders?.linkByToken && ctx.from && ctx.chat?.type === "private") {
      const title = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
      const r = await deps.customerOrders.linkByToken(ctx.from.id, title, startArg).catch((e) => {
        log.error({ err: e instanceof Error ? e.message : String(e) }, "tg.site_order_link_failed");
        return { text: "Не вдалося відкрити замовлення — напишіть, будь ласка, його номер і телефон, вказаний у замовленні 🤍", sent: false };
      });
      if (!r.sent) await ctx.reply(r.text, { link_preview_options: { is_disabled: true } });
      return;
    }
    // 21.12.2026: /start go_<артикул> — кнопка «Замовити в Telegram» на /go/: бот уже знає модель і колір.
    const goSku = parseGoStart(ctx.match?.toString());
    if (goSku && isShopper(ctx) && ctx.chat && ctx.from && deps.shop) {
      const item = await deps.shop.queries.productForStart(goSku).catch((e) => {
        log.warn({ err: String(e), sku: goSku }, "tg.go_start_lookup_failed");
        return null;
      });
      if (item && deps.customerChat) {
        const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
        try {
          await ctx.api.sendChatAction(ctx.chat.id, "typing").catch(() => {});
          await deps.customerChat.execute({
            channel: "TELEGRAM",
            externalThreadId: String(ctx.chat.id),
            externalId: ctx.message ? String(ctx.message.message_id) : null,
            text: goStartRequest(item),
            at: ctx.message ? new Date(ctx.message.date * 1000) : new Date(),
            title: name,
            meta: { username: ctx.from.username ?? null, languageCode: ctx.from.language_code ?? null, source: "go", sku: item.sku },
          });
          return;
        } catch (e) {
          log.error({ err: e instanceof Error ? e.message : String(e) }, "customer_chat.go_start_failed");
        }
      }
      if (item) {
        await ctx.reply(goStartReply(item, ORDER_FORM), { link_preview_options: { is_disabled: true } });
        return;
      }
      // Товару немає / не в продажу — звичайне привітання з магазином.
    }
    if (isShopper(ctx) || !isStaff(ctx)) {
      await sendWelcome(ctx);
      return;
    }
    // Адмін в особистому чаті: що бот йому надсилатиме (не інструкція з ТТН — вона в /help).
    if (ctx.chat?.type === "private" && isAdmin(ctx)) {
      await ctx.reply(ADMIN_WELCOME, { parse_mode: "HTML" });
      return;
    }
    await ctx.reply(renderStart() + ADMIN_CLIENT_HINT, { parse_mode: "HTML" });
  });

  /** Етап 12: привітання клієнта — фото, короткий підпис і одна кнопка «🛍 Відкрити магазин». */
  const sendWelcome = async (ctx: Context) => {
    const l = langOf(ctx);
    const caption = T.start(l, site(), !!deps.customerChat);
    const kb = ctx.chat?.type === "private" ? shopKeyboard(l, shopUrl(), site()) : undefined;
    const hero = /^https:\/\//.test(shopUrl()) ? `${shopUrl()}hero.jpg` : "";
    if (hero) {
      try {
        await ctx.replyWithPhoto(hero, { caption, parse_mode: "HTML", reply_markup: kb });
        return;
      } catch (e) {
        log.warn({ err: String(e) }, "tg.welcome_photo_failed");
      }
    }
    await ctx.reply(caption, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: kb });
  };

  // Кнопки старого привітання (етап 11, повідомлення ще в чатах) — тепер ведуть у магазин.
  bot.callbackQuery(/^shop:(colors|how|terms|orders)$/, async (ctx) => {
    const l = langOf(ctx);
    await ctx.answerCallbackQuery().catch(() => {});
    if (ctx.match[1] === "terms") {
      await ctx.reply(T.help(l, site()), { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: shopKeyboard(l, shopUrl(), site()) });
      return;
    }
    await ctx.reply(T.shopHint(l), { reply_markup: shopKeyboard(l, shopUrl(), site()) });
  });

  // Адмін перевіряє бота «як клієнт»: /client — увімкнути, /admin — повернутися.
  bot.command("client", async (ctx) => {
    if (!isAdmin(ctx) || ctx.chat.type !== "private") return;
    clientMode.add(ctx.from!.id);
    await ctx.reply("🧪 <b>Режим клієнта увімкнено.</b> Тепер пишіть мені як покупець — відповідатиме ШІ-продавець, діалог з'явиться в CRM «Діалоги».\nПовернутися в режим адміна — /admin", { parse_mode: "HTML" });
    await sendWelcome(ctx);
  });
  bot.command("admin", async (ctx) => {
    if (!ctx.from || !deps.adminIds.includes(ctx.from.id) || ctx.chat.type !== "private") return;
    clientMode.delete(ctx.from.id);
    await ctx.reply("✅ Режим адміна. Перевірити бота як клієнт — /client", { parse_mode: "HTML" });
  });

  bot.command("help", async (ctx) => {
    if (isShopper(ctx) || !isStaff(ctx)) {
      await ctx.reply(T.help(langOf(ctx), site()), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      return;
    }
    await ctx.reply(renderHelp(), { parse_mode: "HTML" });
  });

  bot.command("catalog", async (ctx) => {
    if (!deps.shop) return;
    const l = langOf(ctx);
    const items = await deps.shop.queries.bestsellers(6).catch(() => []);
    const { text, kb } = renderCatalog(items, l, site(), ctx.chat.type === "private" ? shopUrl() : "");
    await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
  });

  bot.command("order", async (ctx) => {
    if (!deps.shop || !ctx.from) return;
    const l = langOf(ctx);
    const orders = await deps.shop.queries.ordersByTgUser(ctx.from.id).catch(() => null);
    if (orders && orders.length) {
      // 18.12.2026: під списком — «❌ Скасувати» для неоплачених замовлень (лише в особистому чаті).
      const open = ctx.chat.type === "private" && deps.customerOrders ? await deps.customerOrders.openForTg(ctx.from.id).catch(() => []) : [];
      const rows = open.filter((o) => o.cancellable).map((o) => [cancelButton(o.id, o.number)]);
      const kb = rows.length ? { inline_keyboard: rows.map((r) => r.map((b) => ({ text: b.text, callback_data: b.data }))) } : undefined;
      await ctx.reply(renderOrders(orders, l), { parse_mode: "HTML", ...(kb ? { reply_markup: kb } : {}) });
      return;
    }
    if (ctx.chat.type !== "private") {
      await ctx.reply(T.noOrders(l, site()));
      return;
    }
    await ctx.reply(T.askPhone(l), { reply_markup: phoneKeyboard(l) });
  });

  // Клієнт поділився номером (кнопка request_contact) — лише власний номер.
  bot.on("message:contact", async (ctx) => {
    if (!deps.shop || ctx.chat.type !== "private") return;
    const l = langOf(ctx);
    const c = ctx.message.contact;
    if (c.user_id !== ctx.from.id) {
      await ctx.reply(T.notOwnContact(l), { reply_markup: { remove_keyboard: true } });
      return;
    }
    const orders = await deps.shop.queries.linkPhone(ctx.from.id, c.phone_number).catch(() => null);
    await ctx.reply(orders && orders.length ? renderOrders(orders, l) : T.noOrders(l, site()), {
      parse_mode: "HTML",
      reply_markup: { remove_keyboard: true },
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command("whoami", async (ctx) => {
    if (!isStaff(ctx)) {
      await notForClient(ctx);
      return;
    }
    await ctx.reply(`Chat ID: <code>${ctx.chat.id}</code>\nType: ${ctx.chat.type}`, { parse_mode: "HTML" });
  });

  bot.command("stats", async (ctx) => {
    if (!isAdmin(ctx) || !deps.shop) {
      await notForClient(ctx);
      return;
    }
    const s = await deps.shop.queries.todayStats();
    await ctx.reply(`📊 Сьогодні: ${s.count} замовл. на ${s.revenue.toLocaleString("uk-UA")} ₴, нових (не підтверджених): ${s.fresh}.`);
  });

  // /register у групі — адмін (ADMIN_TG_IDS) підключає групу до сповіщень про замовлення й діалоги.
  bot.command("register", async (ctx) => {
    if (!deps.chats) return;
    if (!ctx.from || !deps.adminIds.includes(ctx.from.id)) {
      if (ctx.chat?.type === "private") await notForClient(ctx);
      else await ctx.reply("Підключати групи може лише адміністратор магазину (ADMIN_TG_IDS). Або увімкніть групу в CRM → Налаштування.");
      return;
    }
    const chat = ctx.chat;
    const title = "title" in chat ? chat.title : [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ");
    await deps.chats.register({ id: chat.id, title, type: chat.type }, `telegram:${ctx.from.id}`);
    await ctx.reply("✅ Групу підключено: сюди будуть приходити нові замовлення та діалоги, що потребують відповіді. Змінити — CRM → Налаштування → Telegram-групи.");
  });

  // Бота додали / видалили з групи — оновлюємо список у CRM.
  bot.on("my_chat_member", async (ctx) => {
    if (!deps.chats) return;
    const upd = ctx.myChatMember;
    if (upd.chat.type === "private") return;
    const present = ["member", "administrator"].includes(upd.new_chat_member.status);
    const title = "title" in upd.chat ? upd.chat.title : null;
    await deps.chats
      .seen({ id: upd.chat.id, title, type: upd.chat.type }, present, `telegram:${upd.from.id}`)
      .catch((e) => log.warn({ err: String(e) }, "tg.chat_member_failed"));
  });

  // ── Етап 8: пости Threads за посиланням (лише адміни, лише особистий чат) ──
  const links = deps.threads?.links ?? null;
  const adminDm = (ctx: Context): boolean => isAdmin(ctx) && ctx.chat?.type === "private";
  const actorOf = (ctx: Context) => {
    const f = ctx.from!;
    return `telegram:${f.id}:${[f.first_name, f.last_name].filter(Boolean).join(" ") || f.username || f.id}`;
  };
  const sendDrafts = async (ctx: Context, id: bigint) => {
    if (!links) return;
    const l = await links.getOne(id);
    if (l.status === "WAITING_TEXT" && !l.error) {
      await links.awaitText(ctx.chat!.id, l.id);
      await ctx.reply(ASK_TEXT);
      return;
    }
    await ctx.reply(linkHeader(l), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    for (const m of draftMessages(l, l.capability)) await ctx.reply(m.text, { parse_mode: "HTML", reply_markup: m.kb, link_preview_options: { is_disabled: true } });
    const note = l.status === "DRAFTED" ? capNote(l.capability) : "";
    if (note) await ctx.reply(note, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  };
  /** true — повідомлення оброблено як «пост за посиланням». */
  const handleLinkMessage = async (ctx: Context, text: string): Promise<boolean> => {
    if (!links || !adminDm(ctx)) return false;
    const chatId = ctx.chat!.id;
    try {
      const msg = splitLinkMessage(text);
      if (msg.url) {
        await links.clearAwait(chatId);
        const l = await links.add({ url: msg.url, text: msg.postText, strong: msg.strong, source: "telegram", actor: actorOf(ctx), chatId });
        await sendDrafts(ctx, l.id);
        return true;
      }
      const strong = strongReplyText(text);
      if (strong) {
        const last = (await links.awaiting(chatId)) ?? (await links.lastFor(chatId));
        if (!last) {
          await ctx.reply("Спершу надішліть посилання на пост Threads, а потім — «крутий коментар: …».");
          return true;
        }
        const r = await links.addStrong(last, strong);
        await ctx.reply(r.link.text ? `🧠 Запам'ятав. Нових / уточнених прийомів: ${r.learned}.` : "🧠 Запам'ятав коментар — проаналізую разом із текстом поста.");
        return true;
      }
      const waiting = await links.awaiting(chatId);
      if (waiting) {
        await links.clearAwait(chatId);
        await ctx.api.sendChatAction(chatId, "typing").catch(() => {});
        await links.setText(waiting, text);
        await sendDrafts(ctx, waiting);
        return true;
      }
    } catch (e) {
      await ctx.reply(`⚠️ ${e instanceof Error ? e.message : String(e)}`);
      return true;
    }
    return false;
  };

  bot.command("threads", async (ctx) => {
    if (!adminDm(ctx) || !links) {
      await notForClient(ctx);
      return;
    }
    const arg = ctx.match?.toString().trim() ?? "";
    if (!arg || !(await handleLinkMessage(ctx, arg))) await ctx.reply(LINK_HELP, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  });

  bot.callbackQuery(/^thl_(used|send):(\d+):(\d)$/, async (ctx) => {
    const m = ctx.callbackQuery.data!.match(/^thl_(used|send):(\d+):(\d)$/)!;
    if (!links || !ctx.from || !deps.adminIds.includes(ctx.from.id)) {
      await ctx.answerCallbackQuery({ text: "Немає доступу", show_alert: true });
      return;
    }
    const id = BigInt(m[2]!);
    const i = Number(m[3]);
    try {
      if (m[1] === "used") {
        await links.markUsed(id, i, "telegram", actorOf(ctx));
        await ctx.answerCallbackQuery({ text: "Записав: цей варіант використано ✅" });
      } else {
        const c = await links.send(id, i, actorOf(ctx));
        await ctx.answerCallbackQuery({ text: c.status === "PUBLISHED" ? "Опубліковано в Threads ✅" : "У черзі — вийде з урахуванням лімітів", show_alert: true });
      }
    } catch (e) {
      await ctx.answerCallbackQuery({ text: (e instanceof Error ? e.message : String(e)).slice(0, 190), show_alert: true });
    }
  });

  // ── Етап 9: інвентаризація (лише адміни, лише особистий чат) ──
  bot.command("inventory", async (ctx) => {
    if (!adminDm(ctx) || !deps.inventory) {
      await notForClient(ctx);
      return;
    }
    const arg = ctx.match?.toString().trim().toLowerCase() ?? "";
    try {
      const text = /^(new|start|нова|почати|відкрити)$/.test(arg) ? await deps.inventory.openFromBot(actorOf(ctx)) : await deps.inventory.statusText();
      await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    } catch (e) {
      await ctx.reply(`⚠️ ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  bot.command("test", async (ctx) => {
    if (!isStaff(ctx)) {
      await notForClient(ctx);
      return;
    }
    const m = await ctx.reply("🔄 Перевіряю NP API…");
    const r = await deps.np.testConnection();
    const text = r.ok ? r.value.message : `❌ ${r.error.message}`;
    await ctx.api.editMessageText(ctx.chat.id, m.message_id, text).catch(() => {});
  });

  // Етап 10: клієнт надіслав фото / файл (чек оплати) — у діалог; після реквізитів — «чек отримано — перевірити».
  bot.on(["message:photo", "message:document"], async (ctx, next) => {
    // GIF у Telegram приходить і як document — це не чек, його бере обробник нижче («[GIF-анімація]»).
    if (ctx.message.animation) return next();
    if (!isCustomer(ctx) || !deps.customerChat) return;
    const doc = ctx.message.document;
    const kind = ctx.message.photo ? "image" : doc?.mime_type === "application/pdf" ? "pdf" : doc?.mime_type?.startsWith("image/") ? "image" : "file";
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
    try {
      await deps.customerChat.execute({
        channel: "TELEGRAM",
        externalThreadId: String(ctx.chat.id),
        externalId: String(ctx.message.message_id),
        text: ctx.message.caption?.trim() || (kind === "image" ? "[фото]" : `[файл${doc?.file_name ? `: ${doc.file_name}` : ""}]`),
        at: new Date(ctx.message.date * 1000),
        title: name,
        meta: { username: ctx.from.username ?? null, attachments: [kind], hasAttachments: true },
      });
    } catch (e) {
      log.error({ err: e instanceof Error ? e.message : String(e) }, "customer_chat.media_failed");
    }
  });

  // Аудит 19.12.2026: голосові, відеоповідомлення, відео, аудіо, стікери, GIF, геолокація від клієнта раніше
  // мовчки губилися. Тепер — у діалог із позначкою (CRM «Діалоги», сповіщення менеджерам — як для тексту).
  // Лише явний перелік типів (не весь "message"), щоб не ловити службові повідомлення; текст, фото/файли,
  // контакт і команди обробляються вище й сюди не доходять. Співробітників і групи не чіпаємо.
  bot.on([...NON_TEXT_FILTERS], async (ctx) => {
    if (!isCustomer(ctx) || !deps.customerChat) return;
    const p = nonTextPlaceholder(ctx.message);
    if (!p) return;
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
    try {
      await ctx.api.sendChatAction(ctx.chat.id, "typing").catch(() => {});
      await deps.customerChat.execute({
        channel: "TELEGRAM",
        externalThreadId: String(ctx.chat.id),
        externalId: String(ctx.message.message_id),
        text: p.text,
        at: new Date(ctx.message.date * 1000),
        title: name,
        meta: { username: ctx.from.username ?? null, languageCode: ctx.from.language_code ?? null, attachments: [p.kind], hasAttachments: true },
      });
    } catch (e) {
      log.error({ err: e instanceof Error ? e.message : String(e), kind: p.kind }, "customer_chat.non_text_failed");
    }
  });

  // ── Main: incoming text → parse → preview ─────────────────
  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;          // commands handled above

    // Етап 7: ✏️ — новий текст коментаря Threads у відповідь на прохання бота.
    const replyTo = ctx.message.reply_to_message;
    if (deps.threads && replyTo && replyTo.from?.id === ctx.me.id) {
      const target = await deps.threads.editTarget(ctx.chat.id, replyTo.message_id).catch(() => null);
      if (target !== null) {
        if (!(await canApproveContent(ctx))) return;
        const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || String(ctx.from.id);
        try {
          await deps.threads.observer.edit(target, ctx.message.text, `telegram:${ctx.from.id}:${name}`);
          const c = await deps.threads.observer.approve(target, `telegram:${ctx.from.id}:${name}`);
          await ctx.reply(`✅ Текст змінено й підтверджено — коментар вийде з урахуванням лімітів.

${c.text}`, { reply_parameters: { message_id: ctx.message.message_id } });
        } catch (e) {
          await ctx.reply(`⚠️ ${e instanceof Error ? e.message : String(e)}`, { reply_parameters: { message_id: ctx.message.message_id } });
        }
        return;
      }
    }

    // Етап 9: адмін в особистому чаті — підрахунок інвентаризації «q40-cream 5» / «готово».
    if (deps.inventory && adminDm(ctx)) {
      const reply = await deps.inventory.handleAdminText(ctx.message.text, actorOf(ctx)).catch((e) => `⚠️ ${e instanceof Error ? e.message : String(e)}`);
      if (reply) {
        await ctx.reply(reply, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
        return;
      }
    }

    // Етап 8: адмін в особистому чаті — посилання на пост Threads / текст поста / «крутий коментар:».
    if (await handleLinkMessage(ctx, ctx.message.text)) return;

    // Клієнт пише боту в особисті → ШІ-асистент / менеджер у CRM «Діалоги».
    if (isCustomer(ctx) && deps.customerChat) {
      const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
      try {
        await ctx.api.sendChatAction(ctx.chat.id, "typing").catch(() => {});
        await deps.customerChat.execute({
          channel: "TELEGRAM",
          externalThreadId: String(ctx.chat.id),
          externalId: String(ctx.message.message_id),
          text: ctx.message.text,
          at: new Date(ctx.message.date * 1000),
          title: name,
          meta: { username: ctx.from.username ?? null, languageCode: ctx.from.language_code ?? null },
        });
      } catch (e) {
        log.error({ err: e instanceof Error ? e.message : String(e) }, "customer_chat.failed");
      }
      return;
    }

    // Особистий чат: розбір замовлення на ТТН — лише для адміна. Клієнт сюди не потрапляє ніколи
    // (навіть якщо ШІ-продавця вимкнено) — інакше він побачив би службові відповіді про ТТН.
    if (ctx.chat.type === "private" && !isStaff(ctx)) {
      if (!deps.customerChat) await ctx.reply(T.shopHint(langOf(ctx)), { reply_markup: shopKeyboard(langOf(ctx), shopUrl(), site()) }).catch(() => {});
      return;
    }

    // Групи: замовлення на ТТН розбираються лише в чатах замовлень (не в «Чеки», «ПОСТАВКИ» тощо).
    if (ctx.chat.type !== "private") {
      const orderChat = deps.orderChats.includes(ctx.chat.id) || (deps.allowedChatIds ?? []).includes(ctx.chat.id) ||
        ((await deps.chats?.isOrderChat(ctx.chat.id).catch(() => false)) ?? false);
      if (!orderChat) return;
    }

    if (ctx.message.text.length < 10) {                    // ignore short msgs
      // Адмін у приватному чаті написав щось коротке («привіт») — підказуємо, а не мовчимо.
      if (ctx.chat.type === "private" && isAdmin(ctx)) {
        await ctx.reply("Ви адміністратор: сюди приходять сповіщення магазину. Щоб поговорити зі мною як клієнт — /client").catch(() => {});
      }
      return;
    }

    const result = await deps.ingest.execute({
      telegramId: BigInt(ctx.from.id),
      username: ctx.from.username ?? null,
      firstName: ctx.from.first_name ?? null,
      lastName: ctx.from.last_name ?? null,
      languageCode: ctx.from.language_code ?? null,
      chatId: BigInt(ctx.chat.id),
      chatType: ctx.chat.type,
      messageId: BigInt(ctx.message.message_id),
      topicId: ctx.message.message_thread_id ?? null,
      text: ctx.message.text,
      rawUpdate: ctx.update,
    });

    if (!result.ok) {
      log.warn({ err: result.error.message, code: result.error.code }, "ingest.failed");
      return; // silent for auth errors — don't reveal whitelist
    }
    if (!result.value) return; // not an order

    const { draft, parsed, isReady } = result.value;
    const kb = new InlineKeyboard();
    if (isReady) {
      kb.text("✅ Створити ТТН", `create:${draft.id}`).text("❌ Скасувати", `cancel:${draft.id}`);
    } else {
      kb.text("❌ Скасувати", `cancel:${draft.id}`);
    }

    await ctx.reply(renderPreview(parsed, isReady), {
      parse_mode: "HTML",
      reply_markup: kb,
      reply_parameters: { message_id: ctx.message.message_id },
      link_preview_options: { is_disabled: true },
    }).catch((e) => log.error({ err: String(e) }, "tg.reply_failed"));
  });

  // ── Edited messages — re-parse and update preview ─────────
  bot.on("edited_message:text", async (ctx) => {
    if (!ctx.editedMessage) return;
    // Аудит 18.12.2026: ті самі правила, що й для нових повідомлень — клієнт чи сторонній чат не створює чернетку ТТН.
    if (!(await canParseOrders(ctx))) return;
    const result = await deps.ingest.execute({
      telegramId: BigInt(ctx.from!.id),
      username: ctx.from!.username ?? null,
      firstName: ctx.from!.first_name ?? null,
      lastName: ctx.from!.last_name ?? null,
      languageCode: ctx.from!.language_code ?? null,
      chatId: BigInt(ctx.chat.id),
      chatType: ctx.chat.type,
      messageId: BigInt(ctx.editedMessage.message_id),
      text: ctx.editedMessage.text,
      rawUpdate: ctx.update,
    });
    if (!result.ok || !result.value) return;
    // Don't send new preview — would be spammy. Could update in-place if we tracked reply_id.
    log.info({ draftId: result.value.draft.id }, "draft.updated_from_edit");
  });

  // ── Callbacks ─────────────────────────────────────────────
  bot.callbackQuery(/^(create|cancel):(\d+)$/, async (ctx) => {
    const m = ctx.callbackQuery.data!.match(/^(create|cancel):(\d+)$/)!;
    const action = m[1] as "create" | "cancel";
    const draftId = BigInt(m[2]);

    // Аудит 18.12.2026: кнопки чернетки — лише адмін або оператор у тому ж чаті, де чернетку створено
    // (раніше натиснути міг будь-хто, а підроблений callback — і для чужої чернетки).
    if (!(await canParseOrders(ctx))) {
      await ctx.answerCallbackQuery({ text: "Немає доступу до створення ТТН", show_alert: true });
      return;
    }
    const draft = await deps.draftRepo.findById(draftId);
    if (!draft) {
      await ctx.answerCallbackQuery({ text: "Чернетка прострочена. Надішли ще раз.", show_alert: true });
      return;
    }
    if (!isAdmin(ctx) && String(draft.sourceChatId) !== String(ctx.chat?.id)) {
      await ctx.answerCallbackQuery({ text: "Немає доступу до створення ТТН", show_alert: true });
      return;
    }
    if (action === "create" && draft.status === "CANCELLED") {
      await ctx.answerCallbackQuery({ text: "Чернетку скасовано. Надішли замовлення ще раз.", show_alert: true });
      return;
    }
    // Аудит 19.12.2026: чернетка старша за 24 год — ТТН не створюємо, кнопки під старим повідомленням прибираємо.
    if (action === "create" && draft.status !== "TTN_CREATED" && draftTooOld(draft.createdAt)) {
      await ctx.answerCallbackQuery({ text: DRAFT_TOO_OLD_TEXT, show_alert: true });
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      return;
    }

    if (action === "cancel") {
      await deps.draftRepo.markCancelled(draft.id, "user_cancel");
      await ctx.editMessageText("❌ <i>Скасовано</i>", { parse_mode: "HTML" }).catch(() => {});
      await ctx.answerCallbackQuery();
      return;
    }

    // action === "create"
    const draftCod = codFromOrderText(draft.sourceText, draft.cost);
    await ctx.answerCallbackQuery({ text: "Створюю ТТН…" });
    await ctx.editMessageText(renderPreview({
      recipientName: draft.recipientName ?? undefined,
      recipientPhone: draft.recipientPhone ?? undefined,
      cityName: draft.cityName ?? undefined,
      warehouseType: draft.warehouseType === "POSTOMAT" ? "postomat" : draft.warehouseType === "COURIER" ? "courier" : "branch",
      warehouseNumber: draft.warehouseNumber ?? undefined,
      courierAddress: draft.courierAddress ?? undefined,
      cost: draft.cost ?? undefined,
      codAmount: draftCod.amount,
      codMissing: draftCod.missing,
      paymentMethod: draft.paymentMethod === "NON_CASH" ? "NonCash" : "Cash",
      payerType: draft.payerType === "SENDER" ? "Sender" : "Recipient",
      fieldStatus: (draft.fieldStatus as Record<string, "ok" | "missing" | "guessed">) ?? {},
      warnings: draft.warnings,
    }, true) + "\n\n⏳ <i>Створюю ТТН…</i>", { parse_mode: "HTML" }).catch(() => {});

    const result = await deps.createTtn.execute({ draftId: draft.id, actorUserId: BigInt(ctx.from.id) });

    if (!result.ok) {
      await ctx.editMessageText(renderError(result.error.message), { parse_mode: "HTML" }).catch(() => {});
      return;
    }

    const s = result.value;
    const successHtml = renderSuccess({
      ttn: s.ttn,
      cost: s.costOnSite ?? s.cost,
      codAmount: s.codAmount ?? null,
      estimatedDelivery: s.estimatedDelivery ?? null,
      recipientName: s.recipientName,
      city: s.cityName,
      warehouse: s.warehouseType === "COURIER" ? `Кур'єр: ${s.courierAddress ?? "—"}` :
        `${s.warehouseType === "POSTOMAT" ? "Поштомат" : "Відділення"} №${s.warehouseNumber}`,
    });
    await ctx.editMessageText(successHtml, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch(() => {});
    // Правило власника (18.12.2026): кожна ТТН — у Posta (якщо створили не в самій Posta і вона «Активний»).
    const posta = await deps.chats?.purposeChat("shipping").catch(() => null);
    if (posta != null && posta !== ctx.chat?.id) {
      await ctx.api.sendMessage(posta, successHtml, { parse_mode: "HTML", link_preview_options: { is_disabled: true } })
        .catch((e) => log.warn({ err: String(e) }, "ttn.posta_post_failed"));
    }
  });

  // ── Замовлення з сайту/CRM: «📦 Створити ТТН» у групі ─────
  bot.callbackQuery(/^order_ttn:(\d+)$/, async (ctx) => {
    const orderId = BigInt(ctx.match[1]);
    const chatId = ctx.chat?.id;
    const allowed =
      deps.adminIds.includes(ctx.from.id) ||
      (chatId !== undefined &&
        (deps.orderChats.includes(chatId) || ((await deps.chats?.isOrderChat(chatId).catch(() => false)) ?? false)));
    if (!allowed) {
      await ctx.answerCallbackQuery({ text: "Немає доступу до створення ТТН", show_alert: true });
      return;
    }
    // Перший час — лише з підтвердженням у Posta: кнопка в групі замовлень лише надсилає туди запит.
    if (deps.ttnApproval && (await deps.ttnApproval.mode().catch(() => "direct" as const)) === "approval") {
      const q = await deps.ttnApproval.request(orderId, `telegram:${ctx.from.id}`);
      await ctx.answerCallbackQuery({ text: q.ok ? (q.value.already ? "Запит уже чекає в Posta" : "Запит надіслано в Posta — підтвердіть там") : q.error.message.slice(0, 190), show_alert: !q.ok });
      return;
    }
    await ctx.answerCallbackQuery({ text: "Створюю ТТН…" });
    const r = await deps.createTtnForOrder.execute(orderId, `telegram:${ctx.from.id}`);
    if (!r.ok) {
      await ctx.reply(`❌ ${r.error.message}`, {
        reply_parameters: ctx.callbackQuery.message ? { message_id: ctx.callbackQuery.message.message_id } : undefined,
      }).catch(() => {});
      return;
    }
    // Прибираємо кнопку — повідомлення про ТТН надішле нотифікатор у всі групи.
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    log.info({ orderId: String(orderId), ttn: r.value.ttn, by: ctx.from.id }, "order.ttn_from_tg");
  });

  // ── Posta: «✅ Створити ТТН» / «❌ Скасувати» — лише адміни магазину ──
  bot.callbackQuery(/^ttnc_(ok|no):(\d+)$/, async (ctx) => {
    if (!deps.ttnApproval || !isAdmin(ctx)) {
      await ctx.answerCallbackQuery({ text: "Підтверджувати ТТН може лише адміністратор магазину", show_alert: true });
      return;
    }
    const msg = ctx.callbackQuery.message;
    const chatId = ctx.chat?.id;
    if (!msg || chatId === undefined) {
      await ctx.answerCallbackQuery({ text: "Повідомлення недоступне" });
      return;
    }
    const approve = ctx.match[1] === "ok";
    const orderId = BigInt(ctx.match[2]!);
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || String(ctx.from.id);
    // 26.12.2026: справжній результат, а не завжди «Створюю ТТН…» (застарілий запит нічого не створює). НП думає довго —
    // за 4 с відповідаємо «Створюю…», щоб кнопка не «висіла»; підсумок однаково буде на картці.
    let answered = false;
    const answer = async (t: string, alert = false) => {
      if (answered) return;
      answered = true;
      await ctx.answerCallbackQuery({ text: t.slice(0, 190), show_alert: alert }).catch(() => {});
    };
    const slow = approve ? setTimeout(() => void answer("Створюю ТТН…"), 4000) : null;
    const text = await deps.ttnApproval
      .decide(orderId, approve, `telegram:${ctx.from.id}:${name}`, name, { chatId, messageId: msg.message_id })
      .catch((e) => `Помилка: ${e instanceof Error ? e.message : String(e)}`);
    if (slow) clearTimeout(slow);
    await answer(text, approve && !/створено$/.test(text));
    log.info({ approve, orderId: String(orderId), by: ctx.from.id }, "ttn.decision");
  });

  // ── Автопілот: підтвердження сторіс/постів ────────────────
  bot.callbackQuery(/^content_(ok|again|skip):(\d+)$/, async (ctx) => {
    if (!deps.content) {
      await ctx.answerCallbackQuery({ text: "Автопілот вимкнений на сервері", show_alert: true });
      return;
    }
    const action = ctx.match[1] as "ok" | "again" | "skip";
    const id = BigInt(ctx.match[2]!);
    const chatId = ctx.chat?.id;
    const allowed =
      deps.adminIds.includes(ctx.from.id) ||
      (chatId !== undefined && ((await deps.chats?.content().catch(() => [] as number[])) ?? []).includes(chatId));
    if (!allowed) {
      await ctx.answerCallbackQuery({ text: "Немає доступу до публікацій", show_alert: true });
      return;
    }
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || String(ctx.from.id);
    const r = await deps.content.handleTelegramAction(action, id, `telegram:${ctx.from.id}:${name}`);
    await ctx.answerCallbackQuery({ text: r.text.slice(0, 190) }).catch(() => {});
    log.info({ action, id: String(id), by: ctx.from.id }, "content.tg_action");
  });

  // ── «Завдання дня»: ✅ Зроблено / ⏭ Не сьогодні; «Відповів» під новим коментарем Instagram ──
  bot.callbackQuery(/^(dt_ok|dt_skip|igc_ok):([\w-]{1,40})$/, async (ctx) => {
    if (!deps.tasks || !adminDm(ctx)) {
      await ctx.answerCallbackQuery({ text: "Немає доступу", show_alert: true });
      return;
    }
    const arg = ctx.match[2]!;
    if (ctx.match[1] === "igc_ok") {
      await ctx.answerCallbackQuery({ text: await deps.tasks.answered(arg) }).catch(() => {});
      await ctx.deleteMessage().catch(() => {});
      return;
    }
    await ctx.answerCallbackQuery({ text: await deps.tasks.finish(arg, ctx.match[1] === "dt_ok") }).catch(() => {});
  });

  // ── Threads-спостерігач: ✅ / ✏️ / ❌ ───────────────────────
  bot.callbackQuery(/^thc_(ok|edit|skip):(\d+)$/, async (ctx) => {
    if (!deps.threads) {
      await ctx.answerCallbackQuery({ text: "Threads-спостерігач вимкнений на сервері", show_alert: true });
      return;
    }
    if (!(await canApproveContent(ctx))) {
      await ctx.answerCallbackQuery({ text: "Немає доступу до публікацій", show_alert: true });
      return;
    }
    const action = ctx.match[1] as "ok" | "edit" | "skip";
    const id = BigInt(ctx.match[2]!);
    if (action === "edit") {
      const chatId = ctx.chat?.id;
      if (chatId === undefined) return;
      await deps.threads.askEdit(chatId, id).catch((e) => log.warn({ err: String(e) }, "threads.ask_edit_failed"));
      await ctx.answerCallbackQuery({ text: "Надішліть новий текст у відповідь на повідомлення бота" }).catch(() => {});
      return;
    }
    const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || String(ctx.from.id);
    const text = await deps.threads.observer.handleTelegramAction(action, id, `telegram:${ctx.from.id}:${name}`);
    await ctx.answerCallbackQuery({ text: text.slice(0, 190) }).catch(() => {});
    log.info({ action, id: String(id), by: ctx.from.id }, "threads.tg_action");
  });

  // ── 18.12.2026: клієнт скасовує своє неоплачене замовлення (oca — спитати, ocx — так, ocn — ні) ──
  bot.callbackQuery(CANCEL_CB_RE, async (ctx) => {
    const m = ctx.match as RegExpMatchArray;
    const action = m[1] as "a" | "x" | "n";
    const orderId = BigInt(m[2]!);
    if (!deps.customerOrders || ctx.chat?.type !== "private") {
      await ctx.answerCallbackQuery({ text: "Напишіть нам — менеджер допоможе" }).catch(() => {});
      return;
    }
    const svc = deps.customerOrders;
    if (action === "n") {
      await ctx.answerCallbackQuery().catch(() => {});
      await ctx.editMessageText(CANCEL_KEPT_TEXT).catch(() => {});
      return;
    }
    if (action === "a") {
      const line = await svc.ownedLine(ctx.from.id, orderId).catch(() => null);
      if (!line) {
        await ctx.answerCallbackQuery({ text: "Замовлення не знайдено серед Ваших", show_alert: true }).catch(() => {});
        return;
      }
      if (!line.cancellable) {
        const why = line.status === "CANCELLED" ? "Це замовлення вже скасоване." : "Це замовлення вже оплачене або відправлене — скасувати його може менеджер. Напишіть нам.";
        await ctx.answerCallbackQuery({ text: why, show_alert: true }).catch(() => {});
        return;
      }
      await ctx.answerCallbackQuery().catch(() => {});
      await ctx.reply(cancelConfirmText(line), {
        reply_markup: { inline_keyboard: [[
          { text: "✅ Так, скасувати", callback_data: `${CANCEL_CB.yes}:${orderId}` },
          { text: "Ні, залишити", callback_data: `${CANCEL_CB.no}:${orderId}` },
        ]] },
      });
      return;
    }
    // action === "x": скасувати (сервіс ще раз перевіряє власника й правила на свіжих даних).
    const who = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || (ctx.from.username ? `@${ctx.from.username}` : null);
    const r = await svc.cancel(ctx.from.id, orderId, who).catch((e) => {
      log.error({ err: String(e) }, "customer_cancel.crashed");
      return { ok: false as const, reason: "Не вдалося скасувати — напишіть, будь ласка, менеджер допоможе." };
    });
    await ctx.answerCallbackQuery(r.ok ? { text: "Скасовано" } : { text: r.reason.slice(0, 190), show_alert: true }).catch(() => {});
    if (r.ok) {
      // Підтвердження вже пішло в діалог (його бачать ШІ і CRM); кнопки під питанням прибираємо.
      if (r.toldInDialog) await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
      else await ctx.editMessageText(cancelledText(r.number)).catch(() => {});
    } else {
      await ctx.editMessageText(r.reason).catch(() => {});
    }
    log.info({ orderId: String(orderId), by: ctx.from.id, ok: r.ok }, "customer_cancel.button");
  });

  bot.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Невідома дія" });
  });
}
