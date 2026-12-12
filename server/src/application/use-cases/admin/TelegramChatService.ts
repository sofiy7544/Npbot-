/**
 * Telegram-групи для сповіщень (CRM → «Налаштування» → «Telegram-групи»).
 *
 * Куди йдуть замовлення = ORDER_NOTIFY_CHAT_IDS із змінних сервера
 *                        + групи з таблиці TelegramChat, де увімкнено «Замовлення».
 * Куди йдуть діалоги     = ORDER_NOTIFY_CHAT_IDS + групи з увімкненим «Діалоги».
 *
 * Група потрапляє в таблицю сама, коли бота додають у неї (подія my_chat_member),
 * або через команду /register у групі, або вручну в CRM за chat id.
 */
import type { PrismaClient, TelegramChat } from "@prisma/client";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("tg.chats");

export type ChatTargets = {
  /** Чати для нових замовлень і подій замовлень. */
  orders(): Promise<number[]>;
  /** Чати для діалогів, що потребують людини. */
  dialogs(): Promise<number[]>;
};

export type SendText = (chatId: number, text: string) => Promise<void>;

const CACHE_MS = 15_000;

export class TelegramChatService implements ChatTargets {
  private cache: { at: number; rows: TelegramChat[] } | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    /** ORDER_NOTIFY_CHAT_IDS — завжди отримують усе, керуються лише змінними сервера. */
    private readonly envChatIds: readonly number[],
    /** null — немає TG_BOT_TOKEN, надіслати тест неможливо. */
    private readonly sendText: SendText | null,
    /** Чи підключений бот зараз (токен можна змінити в CRM без перезапуску). */
    private readonly available: () => boolean = () => true,
  ) {}

  get canSend(): boolean {
    return this.sendText !== null && this.available();
  }

  get envChats(): readonly number[] {
    return this.envChatIds;
  }

  private async active(): Promise<TelegramChat[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.rows;
    const rows = await this.prisma.telegramChat.findMany({ where: { isActive: true } }).catch((e) => {
      log.warn({ err: String(e) }, "tg.chats.load_failed");
      return [] as TelegramChat[];
    });
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  private invalidate(): void {
    this.cache = null;
  }

  async orders(): Promise<number[]> {
    const db = (await this.active()).filter((c) => c.notifyOrders).map((c) => Number(c.chatId));
    return [...new Set([...this.envChatIds, ...db])];
  }

  async dialogs(): Promise<number[]> {
    const db = (await this.active()).filter((c) => c.notifyDialogs).map((c) => Number(c.chatId));
    return [...new Set([...this.envChatIds, ...db])];
  }

  /**
   * Куди слати сторіс/пости автопілота на підтвердження: групи з галочкою «Контент»;
   * якщо таких немає — групи замовлень (щоб підтвердження не губились).
   */
  async content(): Promise<number[]> {
    const db = (await this.active()).filter((c) => c.notifyContent).map((c) => Number(c.chatId));
    return db.length ? db : this.orders();
  }

  /** Чи можна в цьому чаті натискати «Створити ТТН» (кнопка на картці замовлення). */
  async isOrderChat(chatId: number): Promise<boolean> {
    return (await this.orders()).includes(chatId);
  }

  list() {
    return this.prisma.telegramChat.findMany({ orderBy: [{ isActive: "desc" }, { createdAt: "desc" }] });
  }

  /** Бота додали в групу / змінили права / видалили (my_chat_member). */
  async seen(chat: { id: number; title?: string | null; type: string }, present: boolean, by: string | null): Promise<TelegramChat> {
    const row = await this.prisma.telegramChat.upsert({
      where: { chatId: BigInt(chat.id) },
      create: { chatId: BigInt(chat.id), title: chat.title ?? null, type: chat.type, isActive: present, addedBy: by },
      update: { title: chat.title ?? undefined, type: chat.type, isActive: present },
    });
    this.invalidate();
    log.info({ chatId: chat.id, present }, "tg.chat.seen");
    return row;
  }

  /** /register у групі або «Додати групу» в CRM — одразу вмикає сповіщення. */
  async register(
    chat: { id: number; title?: string | null; type?: string },
    by: string,
    flags: { notifyOrders?: boolean; notifyDialogs?: boolean; notifyContent?: boolean } = {},
  ): Promise<TelegramChat> {
    const notifyOrders = flags.notifyOrders ?? true;
    const notifyDialogs = flags.notifyDialogs ?? true;
    const row = await this.prisma.telegramChat.upsert({
      where: { chatId: BigInt(chat.id) },
      create: {
        chatId: BigInt(chat.id),
        title: chat.title ?? null,
        type: chat.type ?? (chat.id < 0 ? "supergroup" : "private"),
        notifyOrders,
        notifyDialogs,
        notifyContent: flags.notifyContent ?? false,
        isActive: true,
        addedBy: by,
      },
      update: { title: chat.title ?? undefined, isActive: true, notifyOrders, notifyDialogs },
    });
    this.invalidate();
    return row;
  }

  async update(id: bigint, patch: Partial<Pick<TelegramChat, "title" | "notifyOrders" | "notifyDialogs" | "notifyContent" | "isActive">>) {
    const exists = await this.prisma.telegramChat.findUnique({ where: { id } });
    if (!exists) return null;
    const row = await this.prisma.telegramChat.update({ where: { id }, data: patch });
    this.invalidate();
    return row;
  }

  async sendTest(id: bigint, actor: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const chat = await this.prisma.telegramChat.findUnique({ where: { id } });
    if (!chat) return { ok: false, error: "Групу не знайдено" };
    if (!this.sendText || !this.available()) return { ok: false, error: "Telegram-бот не підключений (TG_BOT_TOKEN): CRM → Налаштування → Telegram-бот" };
    try {
      await this.sendText(Number(chat.chatId), `✅ Тест зі Stanley CRM (${actor}). Сповіщення в цю групу працюють.`);
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `Telegram не прийняв повідомлення: ${msg}. Перевірте, що бот є в групі.` };
    }
  }
}
