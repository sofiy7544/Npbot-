/**
 * Telegram message + callback handlers.
 *
 * Thin layer: pulls Telegram payload → builds use-case input → dispatches.
 * NEVER puts business logic here. NEVER calls Prisma/NP/Redis directly.
 */
import type { Bot, Context } from "grammy";
import { InlineKeyboard } from "grammy";
import type { IngestMessageUseCase } from "../../application/use-cases/IngestMessageUseCase.js";
import type { CreateTtnUseCase } from "../../application/use-cases/CreateTtnUseCase.js";
import type { CreateTtnForOrderUseCase } from "../../application/use-cases/orders/CreateTtnForOrderUseCase.js";
import type { DraftRepository } from "../../application/ports/repositories.js";
import type { NovaPoshtaClient } from "../../application/ports/nova-poshta.js";
import type { HandleIncomingMessageUseCase } from "../../application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import type { TelegramChatService } from "../../application/use-cases/admin/TelegramChatService.js";
import type { ContentService } from "../../application/use-cases/marketing/ContentService.js";
import type { ShopBotQueries } from "../../application/use-cases/bot/ShopBotQueries.js";
import type { ThreadsObserver } from "../../application/use-cases/threads/ThreadsObserver.js";
import { makeLogger } from "../../shared/logger.js";
import { T, langOf, phoneKeyboard, renderCatalog, renderOrders } from "./shop-commands.js";
import { renderPreview, renderSuccess, renderError, renderHelp, renderStart } from "./views.js";

const log = makeLogger("tg.handlers");

export type Handlers = {
  ingest: IngestMessageUseCase;
  createTtn: CreateTtnUseCase;
  draftRepo: DraftRepository;
  np: NovaPoshtaClient;
  createTtnForOrder: CreateTtnForOrderUseCase;
  /** Чати, де кнопка «Створити ТТН» на замовленнях сайту доступна всім учасникам. */
  orderChats: readonly number[];
  /** Адміни — можуть натискати кнопку в будь-якому чаті. */
  adminIds: readonly number[];
  /**
   * Етап 2: особисті повідомлення від клієнтів → ІІ-асистент (TG_CUSTOMER_CHAT=true).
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
  /** Етап 5: клієнтські команди /catalog /order /help і /stats для адмінів. */
  shop?: { queries: ShopBotQueries; siteUrl: () => string } | null;
  /**
   * Етап 7: «Threads-спостерігач» — кнопки ✅ / ✏️ / ❌ під чернетками коментарів.
   * askEdit — ForceReply-повідомлення; editTarget — id коментаря, якщо це відповідь на таке повідомлення.
   */
  threads?: {
    observer: ThreadsObserver;
    askEdit: (chatId: number, id: bigint) => Promise<void>;
    editTarget: (chatId: number, replyToMessageId: number) => Promise<bigint | null>;
  } | null;
};

export function registerHandlers(bot: Bot, deps: Handlers): void {
  /** Адмін магазину (ADMIN_TG_IDS). */
  const isAdmin = (ctx: Context): boolean => !!ctx.from && deps.adminIds.includes(ctx.from.id);
  /** Оператор: адмін, ALLOWED_CHAT_IDS або чат замовлень. */
  const isStaff = (ctx: Context): boolean => {
    if (isAdmin(ctx)) return true;
    const ids = [ctx.from?.id, ctx.chat?.id].filter((x): x is number => typeof x === "number");
    return ids.some((id) => (deps.allowedChatIds ?? []).includes(id) || deps.orderChats.includes(id));
  };
  /** Клієнт магазину: особистий чат і не оператор. */
  const isShopper = (ctx: Context): boolean => ctx.chat?.type === "private" && !isStaff(ctx);
  /** Клієнт, чиї повідомлення обробляє ІІ-асистент (TG_CUSTOMER_CHAT=true). */
  const isCustomer = (ctx: Context): boolean => !!deps.customerChat && isShopper(ctx);
  const site = () => (deps.shop?.siteUrl() || "https://stanleybrand.com.ua").replace(/\/+$/, "");
  /** Підтверджувати публікації: адмін або будь-хто в групі з увімкненим «Контент». */
  const canApproveContent = async (ctx: Context): Promise<boolean> => {
    if (ctx.from && deps.adminIds.includes(ctx.from.id)) return true;
    const chatId = ctx.chat?.id;
    return chatId !== undefined && ((await deps.chats?.content().catch(() => [] as number[])) ?? []).includes(chatId);
  };

  // ── Commands ──────────────────────────────────────────────
  bot.command("start", async (ctx) => {
    if (isShopper(ctx) || !isStaff(ctx)) {
      await ctx.reply(T.start(langOf(ctx), site(), !!deps.customerChat), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      return;
    }
    await ctx.reply(renderStart(), { parse_mode: "HTML" });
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
    const { text, kb } = renderCatalog(items, l, site());
    await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
  });

  bot.command("order", async (ctx) => {
    if (!deps.shop || !ctx.from) return;
    const l = langOf(ctx);
    const orders = await deps.shop.queries.ordersByTgUser(ctx.from.id).catch(() => null);
    if (orders && orders.length) {
      await ctx.reply(renderOrders(orders, l), { parse_mode: "HTML" });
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
      await ctx.reply(T.noAccess(langOf(ctx)));
      return;
    }
    await ctx.reply(`Chat ID: <code>${ctx.chat.id}</code>\nType: ${ctx.chat.type}`, { parse_mode: "HTML" });
  });

  bot.command("stats", async (ctx) => {
    if (!isAdmin(ctx) || !deps.shop) {
      await ctx.reply(T.noAccess(langOf(ctx)));
      return;
    }
    const s = await deps.shop.queries.todayStats();
    await ctx.reply(`📊 Сьогодні: ${s.count} замовл. на ${s.revenue.toLocaleString("uk-UA")} ₴, нових (не підтверджених): ${s.fresh}.`);
  });

  // /register у групі — адмін (ADMIN_TG_IDS) підключає групу до сповіщень про замовлення й діалоги.
  bot.command("register", async (ctx) => {
    if (!deps.chats) return;
    if (!ctx.from || !deps.adminIds.includes(ctx.from.id)) {
      await ctx.reply("Підключати групи може лише адміністратор магазину (ADMIN_TG_IDS). Або увімкніть групу в CRM → Налаштування.");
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

  bot.command("test", async (ctx) => {
    if (!isStaff(ctx)) {
      await ctx.reply(T.noAccess(langOf(ctx)));
      return;
    }
    const m = await ctx.reply("🔄 Перевіряю NP API…");
    const r = await deps.np.testConnection();
    const text = r.ok ? r.value.message : `❌ ${r.error.message}`;
    await ctx.api.editMessageText(ctx.chat.id, m.message_id, text).catch(() => {});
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

    // Клієнт пише боту в особисті → ІІ-асистент / менеджер у CRM «Діалоги».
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

    if (ctx.message.text.length < 10) return;              // ignore short msgs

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

    const draft = await deps.draftRepo.findById(draftId);
    if (!draft) {
      await ctx.answerCallbackQuery({ text: "Чернетка прострочена. Надішли ще раз.", show_alert: true });
      return;
    }

    if (action === "cancel") {
      await deps.draftRepo.markCancelled(draft.id, "user_cancel");
      await ctx.editMessageText("❌ <i>Скасовано</i>", { parse_mode: "HTML" }).catch(() => {});
      await ctx.answerCallbackQuery();
      return;
    }

    // action === "create"
    await ctx.answerCallbackQuery({ text: "Створюю ТТН…" });
    await ctx.editMessageText(renderPreview({
      recipientName: draft.recipientName ?? undefined,
      recipientPhone: draft.recipientPhone ?? undefined,
      cityName: draft.cityName ?? undefined,
      warehouseType: draft.warehouseType === "POSTOMAT" ? "postomat" : draft.warehouseType === "COURIER" ? "courier" : "branch",
      warehouseNumber: draft.warehouseNumber ?? undefined,
      courierAddress: draft.courierAddress ?? undefined,
      cost: draft.cost ?? undefined,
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
    await ctx.editMessageText(renderSuccess({
      ttn: s.ttn,
      cost: s.costOnSite ?? s.cost,
      estimatedDelivery: s.estimatedDelivery ?? null,
      recipientName: s.recipientName,
      city: s.cityName,
      warehouse: s.warehouseType === "COURIER" ? `Кур'єр: ${s.courierAddress ?? "—"}` :
        `${s.warehouseType === "POSTOMAT" ? "Поштомат" : "Відділення"} №${s.warehouseNumber}`,
    }), { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch(() => {});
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

  bot.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Невідома дія" });
  });
}
