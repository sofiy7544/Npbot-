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
import { makeLogger } from "../../shared/logger.js";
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
};

const CUSTOMER_GREETING =
  "Вітаємо! Це магазин оригінальних Stanley — stanleybrand.com.ua.\n\n" +
  "Напишіть, будь ласка, що Вас цікавить: модель, об'єм чи колір — допоможемо підібрати й оформити замовлення з доставкою Новою Поштою.";

export function registerHandlers(bot: Bot, deps: Handlers): void {
  /** Клієнт магазину (а не оператор): особистий чат, не адмін, не в списку операторів. */
  const isCustomer = (ctx: Context): boolean => {
    if (!deps.customerChat || ctx.chat?.type !== "private" || !ctx.from) return false;
    const id = ctx.from.id;
    return !deps.adminIds.includes(id) && !(deps.allowedChatIds ?? []).includes(id) && !deps.orderChats.includes(id);
  };

  // ── Commands ──────────────────────────────────────────────
  bot.command("start", async (ctx) => {
    if (isCustomer(ctx)) {
      await ctx.reply(CUSTOMER_GREETING);
      return;
    }
    await ctx.reply(renderStart(), { parse_mode: "HTML" });
  });

  bot.command("help", async (ctx) => {
    await ctx.reply(renderHelp(), { parse_mode: "HTML" });
  });

  bot.command("whoami", async (ctx) => {
    await ctx.reply(`Chat ID: <code>${ctx.chat.id}</code>\nType: ${ctx.chat.type}`, { parse_mode: "HTML" });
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
    if (isCustomer(ctx)) return;
    const m = await ctx.reply("🔄 Перевіряю NP API…");
    const r = await deps.np.testConnection();
    const text = r.ok ? r.value.message : `❌ ${r.error.message}`;
    await ctx.api.editMessageText(ctx.chat.id, m.message_id, text).catch(() => {});
  });

  // ── Main: incoming text → parse → preview ─────────────────
  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;          // commands handled above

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

  bot.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Невідома дія" });
  });
}
