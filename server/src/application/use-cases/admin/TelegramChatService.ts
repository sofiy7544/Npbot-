/**
 * Telegram-групи для сповіщень (CRM → «Налаштування» → «Telegram-групи»).
 *
 * Куди йдуть замовлення = ORDER_NOTIFY_CHAT_IDS із змінних сервера
 *                        + групи з таблиці TelegramChat, де увімкнено «Замовлення».
 * Куди йдуть діалоги     = ORDER_NOTIFY_CHAT_IDS + групи з увімкненим «Діалоги».
 *
 * Група потрапляє в таблицю сама, коли бота додають у неї (подія my_chat_member),
 * або через команду /register у групі, або вручну в CRM за chat id.
 *
 * Режим чату (mode):
 *   ACTIVE  — сповіщення й відповіді бота;
 *   OBSERVE — бот лише читає й зберігає повідомлення (ObservedMessage), нічого не надсилає;
 *   OFF     — бот мовчить (нові групи; увімкнути — CRM або /register від адміна).
 * Групи із ORDER_NOTIFY_CHAT_IDS / ALLOWED_CHAT_IDS без запису в таблиці вважаються ACTIVE,
 * але OBSERVE у таблиці сильніший за змінні сервера.
 */
import type { PrismaClient, TelegramChat, TgChatMode } from "@prisma/client";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("tg.chats");

export type ChatTargets = {
  /** Чати для нових замовлень і подій замовлень. */
  orders(): Promise<number[]>;
  /** Чати для діалогів, що потребують людини. */
  dialogs(): Promise<number[]>;
};

export type SendText = (chatId: number, text: string) => Promise<void>;
export type ChatMode = TgChatMode;

/**
 * Робочі чати магазину, де бот лише вчиться (власник: «поки що не пиши в групи, тільки вивчай»).
 * Типовий режим для них — OBSERVE: міграція 5_tg_observe і ensureDefaults() під час старту
 * створюють записи, якщо їх немає (наявний вибір власника не перезаписують).
 */
export const OBSERVE_BY_DEFAULT: ReadonlyArray<{ chatId: number; title: string; type: string; purpose: string }> = [
  { chatId: -1002422353912, title: "Posta", type: "channel", purpose: "shipping" },
  { chatId: -4855060591, title: "Чеки(контроль оплаты)", type: "group", purpose: "payments" },
  { chatId: -1002611951728, title: "ПОСТАВКИ", type: "supergroup", purpose: "supplies" },
];
const OBSERVE_IDS = new Set(OBSERVE_BY_DEFAULT.map((c) => c.chatId));

/** Чи можна боту писати в цей чат (сторожа на рівні Telegram API). */
export interface ChatSendPolicy {
  canSendTo(chatId: number): Promise<boolean>;
  modeOf(chatId: number): Promise<ChatMode>;
}

const CACHE_MS = 15_000;

export class TelegramChatService implements ChatTargets, ChatSendPolicy {
  private cache: { at: number; rows: TelegramChat[] } | null = null;
  private modes: { at: number; map: Map<number, ChatMode> } | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    /** ORDER_NOTIFY_CHAT_IDS — завжди отримують усе, керуються лише змінними сервера. */
    private readonly envChatIds: readonly number[],
    /** null — немає TG_BOT_TOKEN, надіслати тест неможливо. */
    private readonly sendText: SendText | null,
    /** Чи підключений бот зараз (токен можна змінити в CRM без перезапуску). */
    private readonly available: () => boolean = () => true,
    /** Інші чати, яким бот уже відповідав до появи режимів (ALLOWED_CHAT_IDS). */
    private readonly legacyChatIds: readonly number[] = [],
    /** ADMIN_TG_IDS — особисті чати адмінів: сюди йдуть пости на підтвердження, якщо немає групи «Контент». */
    private readonly adminIds: readonly number[] = [],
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
    this.modes = null;
  }

  private async modeMap(): Promise<Map<number, ChatMode>> {
    if (this.modes && Date.now() - this.modes.at < CACHE_MS) return this.modes.map;
    const rows = await this.prisma.telegramChat.findMany({ select: { chatId: true, mode: true } }).catch((e) => {
      log.warn({ err: String(e) }, "tg.chats.modes_failed");
      return null;
    });
    // База недоступна → нікуди, крім особистих, не пишемо (безпечніше мовчати).
    if (!rows) return new Map();
    const map = new Map(rows.map((r) => [Number(r.chatId), r.mode] as const));
    this.modes = { at: Date.now(), map };
    return map;
  }

  /** Режим чату. Особисті — завжди ACTIVE; групи зі змінних сервера без запису — ACTIVE. */
  async modeOf(chatId: number): Promise<ChatMode> {
    if (chatId > 0) return "ACTIVE";
    const m = (await this.modeMap()).get(chatId);
    if (m) return m;
    if (OBSERVE_IDS.has(chatId)) return "OBSERVE";
    if (this.envChatIds.includes(chatId) || this.legacyChatIds.includes(chatId)) return "ACTIVE";
    return "OFF";
  }

  async canSendTo(chatId: number): Promise<boolean> {
    return (await this.modeOf(chatId)) === "ACTIVE";
  }

  /** Лише чати, куди можна писати: ACTIVE у таблиці або зі змінних сервера (не OBSERVE/OFF). */
  private async sendable(ids: number[]): Promise<number[]> {
    const out: number[] = [];
    for (const id of new Set(ids)) if (await this.canSendTo(id)) out.push(id);
    return out;
  }

  async orders(): Promise<number[]> {
    const db = (await this.active()).filter((c) => c.notifyOrders && c.mode === "ACTIVE").map((c) => Number(c.chatId));
    return this.sendable([...this.envChatIds, ...db]);
  }

  async dialogs(): Promise<number[]> {
    const db = (await this.active()).filter((c) => c.notifyDialogs && c.mode === "ACTIVE").map((c) => Number(c.chatId));
    return this.sendable([...this.envChatIds, ...db]);
  }

  /**
   * Куди слати сторіс/пости автопілота на підтвердження: групи з галочкою «Контент»;
   * якщо таких немає — адмінам в особисті (НЕ в групи замовлень).
   * Група Posta (purpose "shipping") — лише ТТН (власник, 20.12.2026): контент туди ніколи не йде.
   */
  async content(): Promise<number[]> {
    const db = (await this.active())
      .filter((c) => c.notifyContent && c.mode === "ACTIVE" && c.purpose !== "shipping")
      .map((c) => Number(c.chatId));
    const groups = db.length ? await this.sendable(db) : [];
    return groups.length ? groups : [...new Set(this.adminIds)];
  }

  /**
   * Робоча група за призначенням (Posta → "shipping", Чеки → "payments", ПОСТАВКИ → "supplies"),
   * лише якщо власник перевів її в ACTIVE. null — писати туди не можна.
   */
  /** Усі ACTIVE-чати з цим призначенням, куди бот може писати (напр. кілька груп «Оплати»). */
  async purposeChats(purpose: string): Promise<number[]> {
    const rows = (await this.active()).filter((c) => c.purpose === purpose && c.mode === "ACTIVE");
    const out: number[] = [];
    for (const r of rows) if (await this.canSendTo(Number(r.chatId))) out.push(Number(r.chatId));
    return out;
  }

  async purposeChat(purpose: string): Promise<number | null> {
    const row = (await this.active()).find((c) => c.purpose === purpose && c.mode === "ACTIVE");
    if (!row) return null;
    const id = Number(row.chatId);
    return (await this.canSendTo(id)) ? id : null;
  }

  /** Під час старту: робочі чати магазину існують у таблиці в режимі OBSERVE (лише якщо запису ще немає). */
  async ensureDefaults(): Promise<number> {
    let created = 0;
    for (const c of OBSERVE_BY_DEFAULT) {
      const r = await this.prisma.telegramChat
        .createMany({
          data: [{ chatId: BigInt(c.chatId), title: c.title, type: c.type, mode: "OBSERVE", purpose: c.purpose, addedBy: "system:observe-default" }],
          skipDuplicates: true,
        })
        .catch((e) => {
          log.warn({ err: String(e) }, "tg.chats.ensure_failed");
          return { count: 0 };
        });
      created += r.count;
    }
    if (created) this.invalidate();
    return created;
  }

  /** Група стала супергрупою (новий chat id) — переносимо режим і налаштування. */
  async migrated(fromId: number, toId: number): Promise<void> {
    const old = await this.prisma.telegramChat.findUnique({ where: { chatId: BigInt(fromId) } });
    if (!old) return;
    const { id: _id, chatId: _c, createdAt: _a, updatedAt: _u, ...rest } = old;
    await this.prisma.telegramChat.upsert({
      where: { chatId: BigInt(toId) },
      create: { ...rest, chatId: BigInt(toId), type: "supergroup" },
      update: { mode: old.mode, purpose: old.purpose, notifyOrders: old.notifyOrders, notifyDialogs: old.notifyDialogs, notifyContent: old.notifyContent },
    });
    this.invalidate();
    log.info({ fromId, toId, mode: old.mode }, "tg.chat.migrated");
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
      create: {
        chatId: BigInt(chat.id),
        title: chat.title ?? null,
        type: chat.type,
        isActive: present,
        addedBy: by,
        mode: OBSERVE_IDS.has(chat.id) ? "OBSERVE" : "OFF",
      },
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
    flags: { notifyOrders?: boolean; notifyDialogs?: boolean; notifyContent?: boolean; mode?: ChatMode } = {},
  ): Promise<TelegramChat> {
    // Чат у «Спостереженні» не вмикається випадково: лише явним вибором режиму.
    const existing = flags.mode ? null : await this.prisma.telegramChat.findUnique({ where: { chatId: BigInt(chat.id) } });
    const mode: ChatMode = flags.mode ?? (existing?.mode === "OBSERVE" || (!existing && OBSERVE_IDS.has(chat.id)) ? "OBSERVE" : "ACTIVE");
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
        mode,
      },
      update: { title: chat.title ?? undefined, isActive: true, notifyOrders, notifyDialogs, mode },
    });
    this.invalidate();
    return row;
  }

  async update(id: bigint, patch: Partial<Pick<TelegramChat, "title" | "notifyOrders" | "notifyDialogs" | "notifyContent" | "isActive" | "mode">> & { paymentsLog?: boolean }) {
    const exists = await this.prisma.telegramChat.findUnique({ where: { id } });
    if (!exists) return null;
    // 18.12.2026: галочка «Оплати» = призначення "payments_log" (лише для групи без іншого призначення: Posta / Чеки / ПОСТАВКИ не чіпаємо).
    if (patch.paymentsLog !== undefined) {
      const { paymentsLog, ...rest } = patch;
      if (exists.purpose && exists.purpose !== "payments_log") return exists;
      const data = { ...rest, purpose: paymentsLog ? "payments_log" : null, ...(paymentsLog && exists.mode === "OFF" && !rest.mode ? { mode: "ACTIVE" as const } : {}) };
      const row = await this.prisma.telegramChat.update({ where: { id }, data });
      this.invalidate();
      return row;
    }
    // Галочка сповіщень у вимкненому чаті вмикає його (як і раніше); «Спостереження» — лише явним вибором режиму.
    const wantsNotify = patch.notifyOrders === true || patch.notifyDialogs === true || patch.notifyContent === true;
    const data = !patch.mode && wantsNotify && exists.mode === "OFF" ? { ...patch, mode: "ACTIVE" as const } : patch;
    const row = await this.prisma.telegramChat.update({ where: { id }, data });
    this.invalidate();
    return row;
  }

  async sendTest(id: bigint, actor: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const chat = await this.prisma.telegramChat.findUnique({ where: { id } });
    if (!chat) return { ok: false, error: "Групу не знайдено" };
    const mode = await this.modeOf(Number(chat.chatId));
    if (mode !== "ACTIVE")
      return { ok: false, error: mode === "OBSERVE" ? "Чат у режимі «Спостереження»: бот сюди нічого не пише." : "Чат вимкнено (режим «Вимкнено»): увімкніть «Активний», щоб надсилати." };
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
