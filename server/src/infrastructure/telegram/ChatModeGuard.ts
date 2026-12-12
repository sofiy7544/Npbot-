/**
 * Режими Telegram-чатів (OFF | OBSERVE | ACTIVE) на рівні транспорту.
 *
 * 1. installSendGuard — обгортка над Telegram API (і бота, і сповіщень): будь-який метод, що
 *    пише в чат (sendMessage, reply, sendPhoto, editMessageText, sendChatAction, pin, delete…),
 *    до групи/каналу не в режимі ACTIVE відхиляється ще до мережі. Особисті чати (id > 0) — завжди можна.
 *    Тож ні сповіщення про замовлення, ні автопілот, ні кнопка «Тест», ні відповіді на команди
 *    не потраплять у чат «Спостереження», навіть якщо десь у коді забули перевірку.
 * 2. observeGate — middleware першим після кореляції: у чатах OBSERVE зберігає кожне
 *    повідомлення / пост каналу / редагування в ObservedMessage і далі НЕ передає
 *    (жодних команд, розбору замовлень, ТТН). У каналах поза OBSERVE пости ігноруються.
 */
import type { Api, Context, MiddlewareFn, RawApi } from "grammy";
import type { Message } from "grammy/types";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ChatSendPolicy } from "../../application/use-cases/admin/TelegramChatService.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.guard");

/** Методи, що лише читають чат, — дозволені завжди. */
const READ_ONLY = new Set(["getChat", "getChatMember", "getChatAdministrators", "getChatMemberCount", "getChatMenuButton"]);

export class ChatModeRefused extends Error {
  constructor(
    readonly method: string,
    readonly chatId: number | string,
    readonly mode: string,
  ) {
    super(`Telegram: ${method} у чат ${chatId} заблоковано (режим ${mode})`);
    this.name = "ChatModeRefused";
  }
}

const guarded = new WeakSet<object>();

/** Ставить сторожу на Api один раз (повторний виклик нічого не змінює). */
export function installSendGuard(api: Api<RawApi>, policy: ChatSendPolicy, onRefuse?: (e: ChatModeRefused) => void): void {
  if (guarded.has(api)) return;
  guarded.add(api);
  api.config.use(async (prev, method, payload, signal) => {
    const p = payload as Record<string, unknown> | undefined;
    const raw = p && "chat_id" in p ? p.chat_id : undefined;
    if (raw !== undefined && !READ_ONLY.has(method)) {
      const id = typeof raw === "number" ? raw : typeof raw === "string" && /^-?\d+$/.test(raw) ? Number(raw) : NaN;
      // @username каналів не розпізнаємо — такі чати не підтримуються, тож мовчимо.
      const mode = Number.isFinite(id) ? await policy.modeOf(id) : "OFF";
      if (mode !== "ACTIVE") {
        const err = new ChatModeRefused(method, raw as number | string, mode);
        log.warn({ method, chatId: String(raw), mode }, "tg.send_refused");
        onRefuse?.(err);
        throw err;
      }
    }
    return prev(method, payload, signal);
  });
}

export type ObservedKind = "message" | "edited_message" | "channel_post" | "edited_channel_post";

export type ObservedItem = {
  id: string;
  chatId: string;
  messageId: number;
  kind: string;
  date: string;
  editDate: number;
  fromId: string | null;
  fromName: string | null;
  authorSignature: string | null;
  text: string | null;
  caption: string | null;
  hasPhoto: boolean;
};

export class ObservedMessageStore {
  constructor(private readonly prisma: PrismaClient) {}

  /** true — збережено; false — дубль (та сама версія вже є). */
  async save(kind: ObservedKind, m: Message): Promise<boolean> {
    const from = m.from;
    const fromName = from ? [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username || null : m.sender_chat && "title" in m.sender_chat ? m.sender_chat.title : null;
    const r = await this.prisma.observedMessage.createMany({
      data: [
        {
          chatId: BigInt(m.chat.id),
          messageId: m.message_id,
          editDate: m.edit_date ?? 0,
          kind,
          date: new Date(m.date * 1000),
          fromId: from ? BigInt(from.id) : m.sender_chat ? BigInt(m.sender_chat.id) : null,
          fromName,
          authorSignature: m.author_signature ?? null,
          text: m.text ?? null,
          caption: m.caption ?? null,
          hasPhoto: !!m.photo?.length,
          raw: JSON.parse(JSON.stringify(m)) as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
    return r.count > 0;
  }

  /** Найновіші спочатку; before — id останнього показаного (пагінація «Ще»). */
  async list(chatId: number, limit = 50, before?: bigint): Promise<{ items: ObservedItem[]; next: string | null }> {
    const take = Math.min(Math.max(limit, 1), 200);
    const rows = await this.prisma.observedMessage.findMany({
      where: { chatId: BigInt(chatId), ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: "desc" },
      take: take + 1,
    });
    const page = rows.slice(0, take);
    return {
      items: page.map((r) => ({
        id: String(r.id),
        chatId: String(r.chatId),
        messageId: r.messageId,
        kind: r.kind,
        date: r.date.toISOString(),
        editDate: r.editDate,
        fromId: r.fromId === null ? null : String(r.fromId),
        fromName: r.fromName,
        authorSignature: r.authorSignature,
        text: r.text,
        caption: r.caption,
        hasPhoto: r.hasPhoto,
      })),
      next: rows.length > take ? String(page[page.length - 1]!.id) : null,
    };
  }

  async counts(): Promise<Map<string, number>> {
    const g = await this.prisma.observedMessage.groupBy({ by: ["chatId"], _count: { _all: true } });
    return new Map(g.map((x) => [String(x.chatId), x._count._all]));
  }
}

export function observeGate(deps: {
  policy: ChatSendPolicy;
  store: ObservedMessageStore;
  /** Група → супергрупа: перенести режим на новий chat id. */
  onMigrate?: (fromId: number, toId: number) => Promise<void>;
  /** Подія для «Схеми». */
  onObserved?: (chat: { id: number; title: string | null }, kind: ObservedKind) => void;
}): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type === "private") return next();

    const mig = ctx.message?.migrate_to_chat_id;
    if (mig && deps.onMigrate) await deps.onMigrate(chat.id, mig).catch((e) => log.warn({ err: String(e) }, "tg.migrate_failed"));

    const mode = await deps.policy.modeOf(chat.id);
    if (mode === "OBSERVE") {
      const u = ctx.update;
      const pair: [ObservedKind, Message | undefined][] = [
        ["message", u.message],
        ["edited_message", u.edited_message],
        ["channel_post", u.channel_post],
        ["edited_channel_post", u.edited_channel_post],
      ];
      const hit = pair.find(([, m]) => m);
      if (hit) {
        const [kind, m] = hit;
        const saved = await deps.store.save(kind, m!).catch((e) => {
          log.error({ err: String(e), chatId: chat.id }, "tg.observe_save_failed");
          return false;
        });
        if (saved) deps.onObserved?.({ id: chat.id, title: "title" in chat ? (chat.title ?? null) : null }, kind);
      }
      // Членство бота (додали/зробили адміном/видалили) оновлюємо — це лише запис у базу.
      if (u.my_chat_member) return next();
      return; // OBSERVE: жодних команд, розбору замовлень, ТТН і відповідей.
    }
    // Канали поза «Спостереженням» боту не цікаві (обробників для постів немає).
    if (ctx.channelPost || ctx.editedChannelPost) return;
    return next();
  };
}
