/**
 * Діалоги з клієнтами: збереження вхідних/вихідних повідомлень, історія для ІІ,
 * операції CRM (список, картка, відповідь менеджера, увімкнути/вимкнути ІІ).
 */
import type { Channel, Conversation, ConversationStatus, Message, Prisma, PrismaClient } from "@prisma/client";
import type { ChannelSender } from "../../ports/channel-sender.js";
import { MAX_MESSAGE_LEN, splitMessage } from "../../ports/channel-sender.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("conversations");

/** Meta дозволяє відповідати лише протягом 24 год після останнього повідомлення клієнта. */
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
const WINDOWED: readonly Channel[] = ["FACEBOOK", "INSTAGRAM"];

export function outsideWindow(channel: Channel, lastIncomingAt: Date | null, now = new Date()): boolean {
  if (!WINDOWED.includes(channel)) return false;
  if (!lastIncomingAt) return true;
  return now.getTime() - lastIncomingAt.getTime() > MESSAGING_WINDOW_MS;
}

export type IncomingInput = {
  channel: Channel;
  externalThreadId: string;
  externalId: string | null;
  text: string;
  at?: Date;
  title?: string | null;
  meta?: Record<string, unknown>;
};

/**
 * Етап 8: вузький виняток із заборони писати в Threads без людини. Перевіряє ВСЕ з бази й налаштувань
 * (а не зі слів того, хто викликає): канал THREADS, автор AUTO_AUTHOR, відповідь на коментар під
 * НАШИМ постом, «Авто-відповіді» увімкнено, рейки (ліміти, посилання, ціни, повтори) пройдено.
 */
export interface ThreadsAutoGate {
  check(conv: Conversation, author: string, text: string, meta: Record<string, unknown>): Promise<{ ok: true } | { ok: false; reason: string; retry?: boolean }>;
}

/** Автор, якому дозволено писати в Threads без людини — лише через ThreadsAutoGate. */
export const THREADS_AUTO_AUTHOR = "ai:auto";

export class ConversationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sender: ChannelSender,
    private readonly threadsGate: () => ThreadsAutoGate | null = () => null,
  ) {}

  /** Зберігає вхідне повідомлення. duplicate=true — це повідомлення вже було (повтор вебхука). */
  async recordIncoming(input: IncomingInput): Promise<{ conversation: Conversation; message: Message | null; isNewConversation: boolean; duplicate: boolean }> {
    const at = input.at ?? new Date();
    const existing = await this.prisma.conversation.findUnique({
      where: { channel_externalThreadId: { channel: input.channel, externalThreadId: input.externalThreadId } },
    });
    const conversation =
      existing ??
      (await this.prisma.conversation
        .create({ data: { channel: input.channel, externalThreadId: input.externalThreadId, title: input.title ?? null, lastMessageAt: at } })
        .catch(async (e) => {
          // два вебхуки одночасно створили той самий діалог
          if ((e as { code?: string }).code === "P2002") {
            return this.prisma.conversation.findUniqueOrThrow({
              where: { channel_externalThreadId: { channel: input.channel, externalThreadId: input.externalThreadId } },
            });
          }
          throw e;
        }));

    if (input.externalId) {
      const seen = await this.prisma.message.findUnique({
        where: { conversationId_externalId: { conversationId: conversation.id, externalId: input.externalId } },
        select: { id: true },
      });
      if (seen) return { conversation, message: null, isNewConversation: false, duplicate: true };
    }

    try {
      const message = await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "IN",
          author: "customer",
          text: input.text.slice(0, 8000),
          externalId: input.externalId,
          meta: (input.meta ?? {}) as Prisma.InputJsonValue,
          createdAt: at,
        },
      });
      const updated = await this.prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          lastMessageAt: at,
          unreadCount: { increment: 1 },
          ...(conversation.status !== "OPEN" ? { status: "OPEN" } : {}),
          ...(!conversation.title && input.title ? { title: input.title } : {}),
        },
      });
      return { conversation: updated, message, isNewConversation: !existing, duplicate: false };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        return { conversation, message: null, isNewConversation: false, duplicate: true };
      }
      throw e;
    }
  }

  async recordOutgoing(conversationId: bigint, author: string, text: string, externalId: string | null, meta: Record<string, unknown> = {}, at?: Date): Promise<Message> {
    const message = await this.prisma.message.create({
      data: { conversationId, direction: "OUT", author, text, externalId, meta: meta as Prisma.InputJsonValue, ...(at ? { createdAt: at } : {}) },
    });
    await this.prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: message.createdAt } });
    return message;
  }

  /** Останні `limit` повідомлень у хронологічному порядку. */
  private async lastIncomingExternalId(conversationId: bigint): Promise<string | null> {
    const m = await this.prisma.message.findFirst({
      where: { conversationId, direction: "IN", externalId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { externalId: true },
    });
    return m?.externalId ?? null;
  }

  async history(conversationId: bigint, limit = 30): Promise<Message[]> {
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return rows.reverse();
  }

  async lastIncomingAt(conversationId: bigint): Promise<Date | null> {
    const m = await this.prisma.message.findFirst({
      where: { conversationId, direction: "IN" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    return m?.createdAt ?? null;
  }

  async getConversation(id: bigint): Promise<Conversation | null> {
    return this.prisma.conversation.findUnique({ where: { id } });
  }

  async setTitle(id: bigint, title: string): Promise<void> {
    await this.prisma.conversation.update({ where: { id }, data: { title } }).catch(() => {});
  }

  async update(id: bigint, patch: { aiEnabled?: boolean; status?: ConversationStatus }): Promise<Conversation | null> {
    return this.prisma.conversation.update({ where: { id }, data: patch }).catch(() => null);
  }

  async linkCustomer(id: bigint, customerId: bigint): Promise<void> {
    await this.prisma.conversation.update({ where: { id }, data: { customerId } }).catch(() => {});
  }

  async markRead(id: bigint): Promise<void> {
    await this.prisma.conversation.update({ where: { id }, data: { unreadCount: 0 } }).catch(() => {});
  }

  /**
   * Відправляє текст клієнту в його канал і зберігає. Для Meta перевіряє 24-годинне вікно.
   * Повертає збережені повідомлення (довгий текст ріжеться на кілька).
   */
  async sendToCustomer(
    conv: Conversation,
    author: string,
    text: string,
    meta: Record<string, unknown> = {},
    /** at — час відправки за годинником виклику (ThreadsAutoReply рахує ліміти за своїм годинником). */
    opts: { at?: Date } = {},
  ): Promise<Result<Message[]>> {
    const body = text.trim();
    if (!body) return err(new AppError("validation.missing_field", "Порожнє повідомлення", { field: "text" }));
    // Етап 7: Threads — публічні відповіді. Надсилає лише людина (менеджер у CRM або «Підтвердити»
    // чернетку ІІ); ІІ, автопілот і система — ніколи.
    // Етап 8: єдиний виняток — авто-відповідь (THREADS_AUTO_AUTHOR) під нашим постом, яку пропустив ThreadsAutoGate.
    if (conv.channel === "THREADS" && !requiresNoApproval(author)) {
      const gate = author === THREADS_AUTO_AUTHOR ? this.threadsGate() : null;
      if (!gate) return err(new AppError("channel.approval_required", "Відповіді в Threads публічні — їх надсилає менеджер після перевірки"));
      const verdict = await gate.check(conv, author, body, meta);
      if (!verdict.ok) {
        return err(new AppError("channel.approval_required", `Авто-відповідь не дозволена: ${verdict.reason}`, { retry: verdict.retry === true, reason: verdict.reason }));
      }
    }
    let replyTo: string | null = null;
    if (conv.channel === "THREADS") {
      replyTo = typeof meta.replyToId === "string" ? meta.replyToId : await this.lastIncomingExternalId(conv.id);
      if (!replyTo) return err(new AppError("channel.send_failed", "Немає коментаря, на який відповідати"));
      meta = { ...meta, replyToId: replyTo };
    }
    if (outsideWindow(conv.channel, await this.lastIncomingAt(conv.id))) {
      return err(
        new AppError(
          "channel.window_closed",
          "Минуло понад 24 години від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише.",
        ),
      );
    }
    const saved: Message[] = [];
    for (const part of splitMessage(body, MAX_MESSAGE_LEN[conv.channel])) {
      const r = await this.sender.send({ channel: conv.channel, externalThreadId: conv.externalThreadId, replyTo }, part);
      if (!r.ok) {
        log.warn({ conversationId: conv.id, err: r.error.message }, "conversation.send_failed");
        return saved.length ? ok(saved) : err(r.error);
      }
      saved.push(await this.recordOutgoing(conv.id, author, part, r.value.externalId, { ...meta, live: this.sender.isLive(conv.channel) }, opts.at));
    }
    return ok(saved);
  }

  /**
   * Відповідь менеджера з CRM: надсилає, обнуляє непрочитані, статус «чекаємо клієнта».
   * Менеджер перехоплює розмову — ІІ в цьому діалозі вимикається (увімкнути можна в CRM).
   */
  async managerReply(id: bigint, text: string, manager = "manager"): Promise<Result<Message[]>> {
    const conv = await this.getConversation(id);
    if (!conv) return err(new AppError("db.not_found", "Діалог не знайдено"));
    const r = await this.sendToCustomer(conv, manager, text);
    if (r.ok) await this.prisma.conversation.update({ where: { id }, data: { unreadCount: 0, status: "WAITING", aiEnabled: false } });
    return r;
  }

  async list(opts: { status?: ConversationStatus; channel?: Channel; q?: string; page?: number; pageSize?: number }) {
    const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const q = opts.q?.trim();
    const where: Prisma.ConversationWhereInput = {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.channel ? { channel: opts.channel } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { externalThreadId: { contains: q } },
              { messages: { some: { text: { contains: q, mode: "insensitive" } } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.conversation.count({ where }),
      this.prisma.conversation.findMany({
        where,
        orderBy: { lastMessageAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          messages: { orderBy: { createdAt: "desc" }, take: 1 },
          _count: { select: { orders: true, drafts: { where: { status: "PENDING", handoff: { not: null } } } } },
        },
      }),
    ]);
    return {
      total,
      page,
      pageSize,
      items: rows.map(({ messages, _count, ...c }) => ({
        ...c,
        lastMessage: messages[0] ? { text: messages[0].text, direction: messages[0].direction, author: messages[0].author, createdAt: messages[0].createdAt } : null,
        ordersCount: _count.orders,
        /** Етап 8: чернетки Threads «потрібен менеджер». */
        handoffs: _count.drafts,
      })),
    };
  }

  async get(id: bigint) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id },
      include: {
        orders: { orderBy: { createdAt: "desc" }, select: { id: true, number: true, status: true, total: true, createdAt: true } },
        customer: true,
      },
    });
    if (!conv) return null;
    const messages = await this.history(id, 300);
    const lastIn = await this.lastIncomingAt(id);
    return { ...conv, messages, windowOpen: !outsideWindow(conv.channel, lastIn), live: this.sender.isLive(conv.channel) };
  }

  async unreadTotal(): Promise<number> {
    const r = await this.prisma.conversation.aggregate({ _sum: { unreadCount: true } });
    return r._sum.unreadCount ?? 0;
  }
}

/** Хто може надсилати в канали з обов'язковим підтвердженням (Threads): лише людина. */
export function requiresNoApproval(author: string): boolean {
  return /^manager(:|$)/.test(author);
}
