/**
 * Діалоги з клієнтами: збереження вхідних/вихідних повідомлень, історія для ШІ,
 * операції CRM (список, картка, відповідь менеджера, увімкнути/вимкнути ШІ).
 */
import type { Channel, Conversation, ConversationStatus, Message, Prisma, PrismaClient } from "@prisma/client";
import type { ChannelButton, ChannelSender } from "../../ports/channel-sender.js";
import { MAX_MESSAGE_LEN, splitMessage } from "../../ports/channel-sender.js";
import { type Result, ok, err, AppError } from "../../../shared/result.js";
import { makeLogger } from "../../../shared/logger.js";
import { advanceStage, type FunnelStage } from "../../../domain/sales-playbook.js";
import { isManualThread } from "../../../domain/social.js";
import { amountDueNow } from "../../../domain/miniapp.js";
import { commentRoot, isCommentThread, metaSendMode, phonesInText, HUMAN_AGENT_MS } from "../../../domain/meta-threads.js";
import { channelOn, channelWhere, NO_CHANNEL_FILTER, type DialogChannelsSource } from "../../../domain/dialog-channels.js";

const log = makeLogger("conversations");

/** Meta дозволяє відповідати лише протягом 24 год після останнього повідомлення клієнта. */
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
const WINDOWED: readonly Channel[] = ["FACEBOOK", "INSTAGRAM"];

export function outsideWindow(channel: Channel, lastIncomingAt: Date | null, now = new Date(), externalThreadId = ""): boolean {
  if (!WINDOWED.includes(channel)) return false;
  if (isCommentThread(externalThreadId)) return false; // 18.12.2026: публічна відповідь на коментар — без вікна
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
  /** 18.12.2026: новий діалог одразу без ШІ (гілки коментарів — відповідає лише менеджер). */
  startAi?: boolean;
};

/** 18.12.2026: повідомлення, яке наш акаунт надіслав НЕ з CRM (менеджер у Instagram / Meta Business Suite). */
export type EchoInput = {
  channel: Channel;
  externalThreadId: string;
  externalId: string;
  text: string;
  at?: Date;
  /** Хто: «manager:instagram» / «manager:facebook». */
  author: string;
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

export type OpenOrderInfo = {
  id: bigint; number: string; total: number; externalId: string | null; isPaid: boolean; prepaidAmount: number;
  phone: string; name: string;
  /** Скільки клієнт має сплатити зараз, грн. */
  due: number;
};

export class ConversationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sender: ChannelSender,
    private readonly threadsGate: () => ThreadsAutoGate | null = () => null,
    /** 18.12.2026: увімкнені канали «Діалогів» (налаштування dialogs.channels). Не задано — усі. */
    private readonly dialogChannels: DialogChannelsSource = NO_CHANNEL_FILTER,
  ) {}

  /** Увімкнені канали «Діалогів»; null — фільтра немає. Помилка читання налаштувань — без фільтра не лишаємось: лише Telegram. */
  async enabledChannels(): Promise<readonly string[] | null> {
    return this.dialogChannels().catch(() => ["TELEGRAM"]);
  }

  /** Чи працює канал у «Діалогах» (вимкнений — ШІ мовчить, нагадувань і сповіщень немає, у CRM не видно). */
  async channelEnabled(channel: Channel): Promise<boolean> {
    return channelOn(await this.enabledChannels(), channel);
  }

  /** Зберігає вхідне повідомлення. duplicate=true — це повідомлення вже було (повтор вебхука). */
  async recordIncoming(input: IncomingInput): Promise<{ conversation: Conversation; message: Message | null; isNewConversation: boolean; duplicate: boolean }> {
    const at = input.at ?? new Date();
    const existing = await this.prisma.conversation.findUnique({
      where: { channel_externalThreadId: { channel: input.channel, externalThreadId: input.externalThreadId } },
    });
    const conversation =
      existing ??
      (await this.prisma.conversation
        .create({ data: { channel: input.channel, externalThreadId: input.externalThreadId, title: input.title ?? null, lastMessageAt: at, ...(input.startAi === false ? { aiEnabled: false } : {}) } })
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

  /**
   * 18.12.2026: ехо — наш акаунт написав клієнту поза CRM. Якщо це наша ж відправка з CRM (той самий mid або
   * той самий текст за останні 3 хв, ще без mid) — нічого не робимо. Інакше записуємо як відповідь менеджера
   * і вимикаємо ШІ в діалозі: людина вже веде розмову, ШІ не має писати поверх неї.
   * Повертає "recorded" | "own" (наша відправка) | "duplicate".
   */
  async recordEcho(e: EchoInput): Promise<"recorded" | "own" | "duplicate"> {
    const at = e.at ?? new Date();
    const where = { channel_externalThreadId: { channel: e.channel, externalThreadId: e.externalThreadId } };
    let conv = await this.prisma.conversation.findUnique({ where });
    if (conv) {
      const seen = await this.prisma.message.findUnique({ where: { conversationId_externalId: { conversationId: conv.id, externalId: e.externalId } }, select: { id: true } });
      if (seen) return "duplicate";
      const twin = await this.prisma.message.findFirst({
        where: { conversationId: conv.id, direction: "OUT", text: e.text.slice(0, 8000), createdAt: { gte: new Date(at.getTime() - 3 * 60_000) }, author: { notIn: ["manager:instagram", "manager:facebook"] } },
        orderBy: { createdAt: "desc" },
        select: { id: true, externalId: true },
      });
      if (twin) {
        if (!twin.externalId) await this.prisma.message.update({ where: { id: twin.id }, data: { externalId: e.externalId } }).catch(() => {});
        return "own";
      }
    } else {
      conv = await this.prisma.conversation
        .create({ data: { channel: e.channel, externalThreadId: e.externalThreadId, lastMessageAt: at, aiEnabled: false, status: "WAITING" } })
        .catch(() => this.prisma.conversation.findUniqueOrThrow({ where }));
    }
    try {
      await this.prisma.message.create({
        data: { conversationId: conv.id, direction: "OUT", author: e.author, text: e.text.slice(0, 8000), externalId: e.externalId, meta: { ...(e.meta ?? {}), source: "meta_inbox" } as Prisma.InputJsonValue, createdAt: at },
      });
    } catch (x) {
      if ((x as { code?: string }).code === "P2002") return "duplicate";
      throw x;
    }
    await this.prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: at, unreadCount: 0, status: "WAITING", aiEnabled: false } });
    log.info({ conversationId: conv.id, channel: e.channel }, "conversation.echo_recorded");
    return "recorded";
  }

  /**
   * 18.12.2026: клієнт написав номер телефону, а діалог ще не прив'язаний до клієнта — шукаємо клієнта з таким
   * номером і прив'язуємо. Так Instagram і Facebook однієї людини показуються разом. Не кидає.
   */
  async autoLinkCustomer(conv: Conversation, text: string): Promise<bigint | null> {
    if (conv.customerId) return conv.customerId;
    try {
      for (const phone of phonesInText(text)) {
        const c = await this.prisma.customer.findFirst({ where: { OR: [{ phone }, { phones: { has: phone } }] }, select: { id: true } });
        if (c) {
          await this.prisma.conversation.update({ where: { id: conv.id }, data: { customerId: c.id } });
          return c.id;
        }
      }
    } catch (e) {
      log.warn({ conversationId: conv.id, err: String(e) }, "conversation.autolink_failed");
    }
    return null;
  }

  async recordOutgoing(conversationId: bigint, author: string, text: string, externalId: string | null, meta: Record<string, unknown> = {}, at?: Date): Promise<Message> {
    const data = { conversationId, direction: "OUT" as const, author, text, externalId, meta: meta as Prisma.InputJsonValue, ...(at ? { createdAt: at } : {}) };
    // Повідомлення вже надіслане — зберегти треба за будь-яких умов (той самий id каналу двічі — без id).
    const message = await this.prisma.message.create({ data }).catch((e) => {
      if ((e as { code?: string }).code === "P2002" && externalId) return this.prisma.message.create({ data: { ...data, externalId: null } });
      throw e;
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

  /**
   * Етап 12: діалог без вхідного повідомлення (замовлення з Mini App) — щоб підтвердження й статуси
   * були в CRM «Діалоги», а чек від клієнта прив'язався до замовлення.
   */
  async ensure(channel: Channel, externalThreadId: string, title: string | null): Promise<Conversation> {
    const where = { channel_externalThreadId: { channel, externalThreadId } };
    const existing = await this.prisma.conversation.findUnique({ where });
    if (existing) return existing;
    return this.prisma.conversation
      .create({ data: { channel, externalThreadId, title, lastMessageAt: new Date() } })
      .catch(async (e) => {
        if ((e as { code?: string }).code === "P2002") return this.prisma.conversation.findUniqueOrThrow({ where });
        throw e;
      });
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

  // ── Етап 10: воронка, передача менеджеру, чек, «стоп» ──────────────────

  /** Крок воронки — лише вперед (див. advanceStage). */
  async setFunnel(id: bigint, stage: FunnelStage, at = new Date()): Promise<void> {
    const c = await this.prisma.conversation.findUnique({ where: { id }, select: { funnelStage: true } });
    if (!c) return;
    const next = advanceStage(c.funnelStage, stage);
    if (next === c.funnelStage) return;
    await this.prisma.conversation.update({ where: { id }, data: { funnelStage: next, funnelAt: at } }).catch(() => {});
  }

  /** «Потрібен менеджер»: ШІ вимикається, причина видна в CRM; чернетка для менеджера (не надсилається). */
  /**
   * «Потрібен менеджер». keepAi — лише позначка для менеджера (напр. «реквізити не налаштовані»):
   * ШІ далі відповідає клієнту, щоб той не лишився без відповіді.
   */
  async markHandoff(id: bigint, reason: string, draft: string | null, opts: { keepAi?: boolean } = {}): Promise<void> {
    const data: Prisma.ConversationUpdateInput = { status: "OPEN", handoffReason: reason, handoffAt: new Date() };
    if (!opts.keepAi) data.aiEnabled = false;
    await this.prisma.conversation.update({ where: { id }, data }).catch(() => {});
    const replyTo = (await this.lastIncomingExternalId(id)) ?? "";
    await this.prisma.replyDraft
      .create({ data: { conversationId: id, replyToId: replyTo, text: draft?.trim() || "—", createdBy: "ai", handoff: reason, status: "PENDING" } })
      .catch((e) => log.warn({ err: String(e) }, "handoff.draft_failed"));
  }

  /** 26.12.2026: клієнт чекає людину, а позначки ще немає — ставимо (без чернетки). Наявну причину й час не чіпаємо. */
  async markWaiting(id: bigint, reason: string): Promise<void> {
    await this.prisma.conversation
      .updateMany({ where: { id, handoffReason: null }, data: { handoffReason: reason, handoffAt: new Date(), status: "OPEN" } })
      .catch((e) => log.warn({ conversationId: id, err: String(e) }, "conversation.mark_waiting_failed"));
  }

  /** Текст нашого останнього повідомлення (null — ще не писали). */
  async lastOutText(id: bigint): Promise<string | null> {
    const m = await this.prisma.message.findFirst({ where: { conversationId: id, direction: "OUT" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { text: true } });
    return m?.text ?? null;
  }

  /** Чи казав ШІ в цьому діалозі після since, що він автоматичний помічник (meta.disclosed). */
  async disclosedSince(id: bigint, since: Date): Promise<boolean> {
    const m = await this.prisma.message.findFirst({
      where: { conversationId: id, direction: "OUT", createdAt: { gte: since }, meta: { path: ["disclosed"], equals: true } },
      select: { id: true },
    });
    return m !== null;
  }

  /** ШІ знову відповів клієнту — «чекає відповіді» після збою вже неправда. Інші причини («потрібен менеджер») не чіпаємо. */
  async clearWaiting(id: bigint, reason: string): Promise<void> {
    await this.prisma.conversation
      .updateMany({ where: { id, handoffReason: reason }, data: { handoffReason: null } })
      .catch((e) => log.warn({ conversationId: id, err: String(e) }, "conversation.clear_waiting_failed"));
  }

  /**
   * 26.12.2026: «Вирішено» в CRM — питання закрито, далі знову відповідає ШІ. Лише якщо ШІ вимкнула сама передача
   * менеджеру; коли діалог веде менеджер (причина keepOff), не вмикаємо.
   */
  async resumeAi(id: bigint, keepOff: string): Promise<boolean> {
    const r = await this.prisma.conversation.updateMany({
      where: { id, aiEnabled: false, AND: [{ handoffReason: { not: null } }, { handoffReason: { not: keepOff } }] },
      data: { aiEnabled: true },
    });
    return r.count > 0;
  }

  /** Діалоги, де останнє слово за клієнтом, а ШІ не відповів (напр. сервер перезапустили посеред відповіді). */
  async pendingAiReplies(from: Date, to: Date): Promise<Conversation[]> {
    const convs = await this.prisma.conversation.findMany({
      where: { aiEnabled: true, handoffReason: null, optOut: false, unreadCount: { gt: 0 }, status: { not: "CLOSED" }, channel: { not: "THREADS" }, lastMessageAt: { gte: from, lte: to } },
      orderBy: { lastMessageAt: "asc" },
      take: 30,
      include: { messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } },
    });
    return convs.filter((c) => c.messages[0]?.direction === "IN").map(({ messages: _m, ...c }) => c);
  }

  /** Менеджер узяв діалог: знімає «потрібен менеджер» і «чек отримано» (чернетки — відхилено). */
  async resolveFlags(id: bigint, manager: string, opts: { handoff?: boolean; receipt?: boolean } = { handoff: true, receipt: true }): Promise<void> {
    const data: Prisma.ConversationUpdateInput = {};
    if (opts.handoff) data.handoffReason = null;
    if (opts.receipt) data.receiptAt = null;
    await this.prisma.conversation.update({ where: { id }, data }).catch(() => {});
    if (opts.handoff) {
      await this.prisma.replyDraft
        .updateMany({ where: { conversationId: id, status: "PENDING", handoff: { not: null }, conversation: { channel: { not: "THREADS" } } }, data: { status: "REJECTED", approvedBy: manager } })
        .catch(() => {});
    }
  }

  /** Чи чекаємо від клієнта оплату: є неоплачене замовлення, або реквізити вже надіслано, а замовлення ще не завели. */
  async awaitsPayment(conv: Pick<Conversation, "id" | "requisitesSentAt">): Promise<boolean> {
    if (await this.openOrderId(conv.id)) return true;
    return conv.requisitesSentAt !== null && (await this.prisma.order.count({ where: { conversationId: conv.id } })) === 0;
  }

  /** Останнє незакрите й неоплачене замовлення діалогу (для чека). */
  async openOrderId(id: bigint): Promise<bigint | null> {
    const o = await this.prisma.order.findFirst({
      where: { conversationId: id, isPaid: false, status: { in: ["NEW", "CONFIRMED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    return o?.id ?? null;
  }

  /**
   * Аудит 18.12.2026: відкрите замовлення діалогу і сума «сплатити зараз», порахована СЕРВЕРОМ
   * (наложка — передоплата, повна оплата — уся сума). Суму від ШІ для оплати більше не беремо.
   */
  async openOrderDue(id: bigint, prefer?: bigint): Promise<{ id: bigint; due: number } | null> {
    const open = { conversationId: id, isPaid: false, status: { in: ["NEW", "CONFIRMED"] } } satisfies Prisma.OrderWhereInput;
    const mine = prefer ? await this.prisma.order.findFirst({ where: { ...open, id: prefer } }) : null;
    const o = mine ?? await this.prisma.order.findFirst({
      where: open,
      orderBy: { createdAt: "desc" },
    });
    return o ? { id: o.id, due: amountDueNow(o) } : null;
  }

  async orderNumber(orderId: bigint): Promise<string | null> {
    return (await this.prisma.order.findUnique({ where: { id: orderId }, select: { number: true } }))?.number ?? null;
  }

  /** Усі замовлення діалогу в роботі (NEW | CONFIRMED), і оплачені; новіші — першими. */
  async openOrders(id: bigint): Promise<OpenOrderInfo[]> {
    const rows = await this.prisma.order.findMany({ where: { conversationId: id, status: { in: ["NEW", "CONFIRMED"] } }, orderBy: { createdAt: "desc" }, take: 20 });
    return rows.map((o) => ({
      id: o.id, number: o.number, total: Number(o.total), externalId: o.externalId, isPaid: o.isPaid, prepaidAmount: o.prepaidAmount,
      phone: o.phone, name: `${o.lastName} ${o.firstName}`.trim(), due: amountDueNow(o),
    }));
  }

  async markRequisitesSent(id: bigint): Promise<void> {
    await this.prisma.conversation.update({ where: { id }, data: { requisitesSentAt: new Date() } }).catch(() => {});
    await this.setFunnel(id, "requisites");
  }

  async markReceipt(id: bigint): Promise<void> {
    await this.prisma.conversation.update({ where: { id }, data: { receiptAt: new Date(), status: "OPEN" } }).catch(() => {});
  }

  async setOptOut(id: bigint, optOut: boolean): Promise<void> {
    const c = await this.prisma.conversation.update({ where: { id }, data: { optOut } }).catch(() => null);
    if (c?.customerId) await this.prisma.customer.update({ where: { id: c.customerId }, data: { optOut } }).catch(() => {});
  }

  /** Фото клієнту (якщо канал уміє). Зберігається як вихідне повідомлення «[фото] …». Повертає збережене повідомлення або null (не надіслано). */
  async sendImage(conv: Conversation, author: string, imageUrl: string, caption?: string, meta: Record<string, unknown> = {}): Promise<Message | null> {
    if (!this.sender.sendImage || conv.channel === "THREADS" || isManualThread(conv.externalThreadId)) return null;
    if (isCommentThread(conv.externalThreadId) || outsideWindow(conv.channel, await this.lastIncomingAt(conv.id))) return null;
    const r = await this.sender.sendImage({ channel: conv.channel, externalThreadId: conv.externalThreadId }, imageUrl, caption);
    if (!r.ok) {
      log.warn({ conversationId: conv.id, err: r.error.message }, "conversation.image_failed");
      return null;
    }
    return this.recordOutgoing(conv.id, author, `[фото] ${imageUrl}${caption ? `\n${caption}` : ""}`, r.value.externalId, { ...meta, image: imageUrl, live: this.sender.isLive(conv.channel) });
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
    /**
     * at — час відправки за годинником виклику (ThreadsAutoReply рахує ліміти за своїм годинником).
     * buttons — 18.12.2026: кнопки під останньою частиною повідомлення (Telegram; інші канали ігнорують).
     */
    opts: { at?: Date; buttons?: ChannelButton[][] } = {},
  ): Promise<Result<Message[]>> {
    const body = text.trim();
    if (!body) return err(new AppError("validation.missing_field", "Порожнє повідомлення", { field: "text" }));
    // 18.12.2026: канал вимкнено в «Діалогах» — сервер не пише туди ні від ШІ, ні від менеджера, ні від системи.
    if (!(await this.channelEnabled(conv.channel))) {
      return err(new AppError("channel.disabled", "Канал вимкнено в налаштуваннях (CRM → Налаштування → Діалоги)"));
    }
    // Social Engine: діалог, доданий вручну, сервер не надсилає НІКОЛИ (доступу до платформи немає).
    // Менеджер надсилає сам на платформі — тут лише фіксуємо «надіслано вручну». ШІ/бот/система — відмова.
    if (isManualThread(conv.externalThreadId)) {
      if (!requiresNoApproval(author)) return err(new AppError("channel.manual_only", "Діалог додано вручну — відповідає менеджер на самій платформі"));
      return ok([await this.recordOutgoing(conv.id, author, body, null, { ...meta, source: "manual", sentManually: true }, opts.at)]);
    }
    // Етап 7: Threads — публічні відповіді. Надсилає лише людина (менеджер у CRM або «Підтвердити»
    // чернетку ШІ); ШІ, автопілот і система — ніколи.
    // Етап 8: єдиний виняток — авто-відповідь (THREADS_AUTO_AUTHOR) під нашим постом, яку пропустив ThreadsAutoGate.
    if (conv.channel === "THREADS" && !requiresNoApproval(author)) {
      const gate = author === THREADS_AUTO_AUTHOR ? this.threadsGate() : null;
      if (!gate) return err(new AppError("channel.approval_required", "Відповіді в Threads публічні — їх надсилає менеджер після перевірки"));
      const verdict = await gate.check(conv, author, body, meta);
      if (!verdict.ok) {
        return err(new AppError("channel.approval_required", `Авто-відповідь не дозволена: ${verdict.reason}`, { retry: verdict.retry === true, reason: verdict.reason }));
      }
    }
    // 18.12.2026: гілка коментарів Instagram / Facebook — відповідь публічна, тож пише лише людина (як у Threads).
    const root = commentRoot(conv.externalThreadId);
    const privateReply = root !== null && meta.privateReply === true;
    if (root !== null && !requiresNoApproval(author)) {
      return err(new AppError("channel.approval_required", "Відповіді на коментарі публічні — їх надсилає менеджер"));
    }
    let replyTo: string | null = root;
    if (privateReply) {
      // «Відповісти в Direct»: Meta дозволяє ОДНЕ особисте повідомлення на коментар протягом 7 днів.
      const target = typeof meta.commentId === "string" ? meta.commentId : await this.lastIncomingExternalId(conv.id);
      const lastIn = await this.lastIncomingAt(conv.id);
      if (!target || !lastIn || Date.now() - lastIn.getTime() > HUMAN_AGENT_MS) {
        return err(new AppError("channel.window_closed", "Написати в особисті у відповідь на коментар можна лише протягом 7 днів"));
      }
      replyTo = target;
      meta = { ...meta, privateReply: true, commentId: target };
    }
    let humanAgent = false;
    if (conv.channel === "THREADS") {
      replyTo = typeof meta.replyToId === "string" ? meta.replyToId : await this.lastIncomingExternalId(conv.id);
      if (!replyTo) return err(new AppError("channel.send_failed", "Немає коментаря, на який відповідати"));
      meta = { ...meta, replyToId: replyTo };
    }
    if (root === null && outsideWindow(conv.channel, await this.lastIncomingAt(conv.id))) {
      // 18.12.2026: живий менеджер може відповісти до 7 днів (позначка HUMAN_AGENT); ШІ — ні.
      if (metaSendMode(await this.lastIncomingAt(conv.id), requiresNoApproval(author)) === "human_agent") {
        humanAgent = true;
        meta = { ...meta, humanAgent: true };
      } else return err(
        new AppError(
          "channel.window_closed",
          requiresNoApproval(author)
            ? "Минуло понад 7 днів від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише."
            : "Минуло понад 24 години від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише.",
        ),
      );
    }
    // Етап 12: перша відповідь ШІ-продавця в Telegram — з кнопкою «🛍 Відкрити магазин» (лише перша, не кожна).
    let shopButton =
      conv.channel === "TELEGRAM" &&
      author.startsWith("ai") &&
      (await this.prisma.message.count({ where: { conversationId: conv.id, direction: "OUT" } }).catch(() => 1)) === 0;
    const saved: Message[] = [];
    const parts = splitMessage(body, MAX_MESSAGE_LEN[conv.channel]);
    const buttons = conv.channel === "TELEGRAM" && opts.buttons?.length ? opts.buttons : null;
    if (buttons) meta = { ...meta, buttons: buttons.flat().map((b) => b.text) };
    for (const [i, part] of parts.entries()) {
      const last = i === parts.length - 1;
      const r = await this.sender.send({
        channel: conv.channel, externalThreadId: conv.externalThreadId, replyTo,
        ...(shopButton ? { shopButton: true } : {}), ...(humanAgent ? { humanAgent: true } : {}), ...(privateReply ? { privateReply: true } : {}),
        ...(buttons && last ? { buttons } : {}),
      }, part);
      shopButton = false;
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
   * Менеджер перехоплює розмову — ШІ в цьому діалозі вимикається (увімкнути можна в CRM).
   */
  async managerReply(id: bigint, text: string, manager = "manager", opts: { privateReply?: boolean } = {}): Promise<Result<Message[]>> {
    const conv = await this.getConversation(id);
    if (!conv) return err(new AppError("db.not_found", "Діалог не знайдено"));
    const r = await this.sendToCustomer(conv, manager, text, opts.privateReply ? { privateReply: true } : {});
    if (r.ok) await this.prisma.conversation.update({ where: { id }, data: { unreadCount: 0, status: "WAITING", aiEnabled: false } });
    if (r.ok) await this.resolveFlags(id, manager, { handoff: true });
    return r;
  }

  /**
   * Фото клієнту з CRM: як managerReply, але картинка. Менеджер перехоплює розмову — ШІ тут вимикається.
   * imageUrl — абсолютне https-посилання (месенджер забирає фото сам).
   */
  async managerImage(id: bigint, imageUrl: string, manager = "manager", caption?: string): Promise<Result<Message>> {
    const conv = await this.getConversation(id);
    if (!conv) return err(new AppError("db.not_found", "Діалог не знайдено"));
    const msg = await this.sendImage(conv, manager, imageUrl, caption);
    if (!msg) return err(new AppError("channel.send_failed", "Не вдалося надіслати фото в цей канал (можливо, канал не підтримує фото або минув час відповіді)"));
    await this.prisma.conversation.update({ where: { id }, data: { unreadCount: 0, status: "WAITING", aiEnabled: false } });
    await this.resolveFlags(id, manager, { handoff: true });
    return ok(msg);
  }

  async list(opts: { status?: ConversationStatus; channel?: Channel; q?: string; page?: number; pageSize?: number }) {
    const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 1), 200);
    const page = Math.max(opts.page ?? 1, 1);
    const q = opts.q?.trim();
    const enabled = await this.enabledChannels();
    const onlyOn = channelWhere(enabled);
    const where: Prisma.ConversationWhereInput = {
      ...(opts.status ? { status: opts.status } : {}),
      // 18.12.2026: лише увімкнені канали; вимкнений у фільтрі — порожній список.
      ...(opts.channel ? { channel: channelOn(enabled, opts.channel) ? opts.channel : { in: [] } } : onlyOn ? { channel: onlyOn } : {}),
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
      channels: enabled,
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
    const enabled = await this.enabledChannels();
    // 18.12.2026: діалог вимкненого каналу — лише позначка «канал вимкнено» (історія не віддається; у базі вона ціла).
    const head = await this.prisma.conversation.findUnique({ where: { id }, select: { id: true, channel: true, customerId: true } });
    if (!head) return null;
    if (!channelOn(enabled, head.channel)) return { id: head.id, channel: head.channel, customerId: head.customerId, disabled: true as const, unreadCount: 0 };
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
    const manual = isManualThread(conv.externalThreadId);
    const comment = isCommentThread(conv.externalThreadId);
    const mode = comment || !WINDOWED.includes(conv.channel) ? "standard" : metaSendMode(lastIn, true);
    // 18.12.2026: інші діалоги тієї самої людини (Instagram + Facebook + Telegram) — за прив'язаним клієнтом.
    const related = conv.customerId
      ? await this.prisma.conversation.findMany({
          where: { customerId: conv.customerId, id: { not: conv.id }, ...(channelWhere(enabled) ? { channel: channelWhere(enabled) } : {}) },
          orderBy: { lastMessageAt: "desc" },
          take: 10,
          select: { id: true, channel: true, title: true, externalThreadId: true, lastMessageAt: true },
        })
      : [];
    // Ручний діалог: CRM лише фіксує відповідь, надіслану менеджером на платформі, — 24-годинне вікно Meta тут ні до чого.
    return {
      ...conv, disabled: false as const, messages, manual, comment, related,
      windowOpen: manual || mode !== "closed",
      /** Відповідь менеджера піде з позначкою HUMAN_AGENT (минуло 24 год, але не 7 днів). */
      humanAgent: !manual && mode === "human_agent",
      live: manual ? false : this.sender.isLive(conv.channel),
    };
  }

  async unreadTotal(): Promise<number> {
    const onlyOn = channelWhere(await this.enabledChannels());
    const r = await this.prisma.conversation.aggregate({ _sum: { unreadCount: true }, ...(onlyOn ? { where: { channel: onlyOn } } : {}) });
    return r._sum.unreadCount ?? 0;
  }
}

/** Хто може надсилати в канали з обов'язковим підтвердженням (Threads): лише людина. */
export function requiresNoApproval(author: string): boolean {
  return /^manager(:|$)/.test(author);
}
