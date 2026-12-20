/**
 * Social Engine — сервіс поверх наявних сутностей CRM (Conversation / Message / Customer).
 *
 * capabilities(): матриця можливостей за РЕАЛЬНИМИ доказами з бази (див. domain/social.ts).
 * preview() / intake(): звернення з Instagram / Facebook / Threads, додане менеджером вручну.
 *   — діалог `manual:<нік>`: сервер у нього ніколи не надсилає (ConversationService), ШІ вимкнений;
 *   — повідомлення дедуплікується ключем (той самий текст + посилання → один раз);
 *   — клієнт: прив'язка лише за впевненого єдиного збігу або за вибором менеджера; новий — лише за явним запитом.
 */
import type { Channel, PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { Phone } from "../../../domain/value-objects/Phone.js";
import {
  type ApiState,
  type CapabilityRow,
  type MatchResult,
  type SocialKind,
  type SocialPlatform,
  SOCIAL_PLATFORMS,
  autoLink,
  capabilityMatrix,
  manualMessageKey,
  manualThreadId,
  normalizeHandle,
  platformSummary,
  scoreMatch,
} from "../../../domain/social.js";
import { makeLogger } from "../../../shared/logger.js";

import { channelOn, NO_CHANNEL_FILTER, type DialogChannelsSource } from "../../../domain/dialog-channels.js";
const log = makeLogger("social");

export type CardLike = { id: string; state: ApiState; summary: string; hint: string | null };

export class SocialError extends Error {
  constructor(
    public readonly code: "validation" | "not_found" | "disabled",
    message: string,
  ) {
    super(message);
  }
}

export type IntakeInput = {
  platform: SocialPlatform;
  kind: SocialKind;
  handle: string;
  name?: string | null;
  phone?: string | null;
  text: string;
  url?: string | null;
  occurredAt?: Date | null;
};

export type PreviewCandidate = MatchResult & { fullName: string | null; phone: string | null; igLogin: string | null; totalOrders: number };

const CARD_OF: Record<SocialPlatform, string> = { INSTAGRAM: "instagram", FACEBOOK: "facebook", THREADS: "threads" };

export class SocialService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      /** Картки «Інтеграцій» — стан офіційних підключень (без секретів). */
      cards: () => Promise<CardLike[]>;
      /** 18.12.2026: увімкнені канали «Діалогів»; вимкнена платформа — нові звернення не додаються. */
      channels?: DialogChannelsSource;
      now?: () => Date;
    },
  ) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }

  async capabilities(): Promise<{ platforms: { platform: SocialPlatform; summary: string; connection: string; rows: CapabilityRow[] }[]; checkedAt: string }> {
    const now = this.now();
    const cards = await this.d.cards().catch((e) => {
      log.warn({ err: (e as Error).message }, "social.cards_failed");
      return [] as CardLike[];
    });
    const ev = await this.d.prisma.$queryRaw<{ channel: Channel; auto_in: Date | null; auto_out: Date | null; manual: Date | null }[]>(Prisma.sql`
      SELECT c.channel,
        max(m."createdAt") FILTER (WHERE m.direction = 'IN'  AND coalesce(m.meta->>'source','') <> 'manual') AS auto_in,
        max(m."createdAt") FILTER (WHERE m.direction = 'OUT' AND coalesce(m.meta->>'source','') <> 'manual'
                                    AND coalesce(m.meta->>'live','true') <> 'false') AS auto_out,
        max(m."createdAt") FILTER (WHERE coalesce(m.meta->>'source','') = 'manual') AS manual
      FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId"
      WHERE c.channel IN ('INSTAGRAM','FACEBOOK','THREADS')
      GROUP BY c.channel`);
    const imp = await this.d.prisma.customer.aggregate({ _max: { importedAt: true }, where: { importedAt: { not: null } } });
    const platforms = SOCIAL_PLATFORMS.map((platform) => {
      const card = cards.find((c) => c.id === CARD_OF[platform]);
      const e = ev.find((r) => r.channel === platform);
      const rows = capabilityMatrix(
        {
          platform,
          api: card?.state ?? "off",
          apiNote: card?.hint ?? null,
          lastAutoIn: e?.auto_in ?? null,
          lastAutoOut: e?.auto_out ?? null,
          lastManual: e?.manual ?? null,
          lastImport: platform === "INSTAGRAM" ? (imp._max.importedAt ?? null) : null,
        },
        now,
      );
      return { platform, summary: platformSummary(rows), connection: card ? `${card.state}: ${card.summary}` : "off", rows };
    });
    return { platforms, checkedAt: now.toISOString() };
  }

  private parse(i: IntakeInput): { handle: string; phone: string | null; text: string; url: string | null } {
    const handle = normalizeHandle(i.platform, i.handle);
    if (!handle) throw new SocialError("validation", i.platform === "FACEBOOK" ? "Вкажіть ім'я або посилання на профіль" : "Вкажіть нік (латиниця, цифри, крапка, _) або посилання на профіль");
    let phone: string | null = null;
    if (i.phone?.trim()) {
      try {
        phone = Phone.parse(i.phone).value;
      } catch {
        throw new SocialError("validation", "Телефон не схожий на український номер");
      }
    }
    const text = i.text.trim();
    if (!text) throw new SocialError("validation", "Порожній текст звернення");
    const url = i.url?.trim() || null;
    if (url && !/^https:\/\/([a-z0-9-]+\.)*(instagram\.com|facebook\.com|fb\.com|m\.me|threads\.net|threads\.com)\//i.test(url)) {
      throw new SocialError("validation", "Посилання має вести на instagram.com, facebook.com або threads.net");
    }
    return { handle, phone, text, url };
  }

  /** Кандидати-клієнти з імовірністю збігу. Нічого не змінює. */
  async preview(i: IntakeInput): Promise<{ handle: string; candidates: PreviewCandidate[]; autoLinkId: string | null; existingConversationId: string | null }> {
    const p = this.parse(i);
    const ors: Prisma.CustomerWhereInput[] = [];
    if (p.phone) ors.push({ phone: p.phone }, { phones: { has: p.phone } });
    if (i.platform !== "FACEBOOK") ors.push({ igLogin: { equals: p.handle, mode: "insensitive" } });
    const name = (i.name ?? (i.platform === "FACEBOOK" ? i.handle : "")).trim();
    if (name.length >= 3) ors.push({ fullName: { equals: name, mode: "insensitive" } }, { igName: { equals: name, mode: "insensitive" } });
    const rows = ors.length
      ? await this.d.prisma.customer.findMany({
          where: { OR: ors },
          take: 10,
          select: { id: true, fullName: true, phone: true, phones: true, igLogin: true, igName: true, totalOrders: true },
        })
      : [];
    const candidates = rows
      .map((c) => {
        const m = scoreMatch({ platform: i.platform, handle: p.handle, name: i.name, phone: p.phone }, { ...c, id: String(c.id) });
        return { ...m, fullName: c.fullName, phone: c.phone, igLogin: c.igLogin, totalOrders: c.totalOrders };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score);
    const conv = await this.d.prisma.conversation.findUnique({
      where: { channel_externalThreadId: { channel: i.platform, externalThreadId: manualThreadId(p.handle) } },
      select: { id: true, customerId: true },
    });
    // Діалог уже прив'язаний до клієнта — це і є відповідь, не вгадуємо заново.
    const autoLinkId = conv?.customerId ? String(conv.customerId) : autoLink(candidates);
    return { handle: p.handle, candidates, autoLinkId, existingConversationId: conv ? String(conv.id) : null };
  }

  /**
   * Додає звернення. customer: { id } — обраний менеджером, "auto" — лише впевнений єдиний збіг,
   * "new" — створити клієнта, "none" — без клієнта.
   */
  async intake(
    i: IntakeInput & { customer: { id: string } | "auto" | "new" | "none" },
    actor: string,
  ): Promise<{ conversationId: string; messageId: string | null; duplicate: boolean; customerId: string | null; createdCustomer: boolean }> {
    const on = await (this.d.channels ?? NO_CHANNEL_FILTER)().catch(() => ["TELEGRAM"]);
    if (!channelOn(on, i.platform)) throw new SocialError("disabled", "Канал вимкнено в налаштуваннях (CRM → Налаштування → Діалоги)");
    const p = this.parse(i);
    const pv = await this.preview(i);
    let customerId: bigint | null = null;
    let createdCustomer = false;
    if (typeof i.customer === "object") {
      const c = await this.d.prisma.customer.findUnique({ where: { id: BigInt(i.customer.id) }, select: { id: true } });
      if (!c) throw new SocialError("not_found", "Клієнта не знайдено");
      customerId = c.id;
    } else if (i.customer === "auto") {
      customerId = pv.autoLinkId ? BigInt(pv.autoLinkId) : null;
    } else if (i.customer === "new" && pv.autoLinkId) {
      // Уже є впевнений збіг або діалог прив'язаний — дубль клієнта не створюємо.
      customerId = BigInt(pv.autoLinkId);
    } else if (i.customer === "new") {
      const name = i.name?.trim() || null;
      try {
        const c = await this.d.prisma.customer.create({
          data: {
            phone: p.phone,
            fullName: name,
            igLogin: i.platform !== "FACEBOOK" ? p.handle : null,
            igName: i.platform === "INSTAGRAM" ? name : null,
            source: `${i.platform.toLowerCase()} (додано вручну)`,
            firstContactAt: i.occurredAt ?? this.now(),
          },
        });
        customerId = c.id;
        createdCustomer = true;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          throw new SocialError("validation", "Клієнт з таким телефоном уже є — оберіть його у списку");
        }
        throw e;
      }
    }

    const at = i.occurredAt ?? this.now();
    const title = i.name?.trim() || (i.platform === "FACEBOOK" ? i.handle.trim() : `@${p.handle}`);
    const conv = await this.d.prisma.conversation.upsert({
      where: { channel_externalThreadId: { channel: i.platform, externalThreadId: manualThreadId(p.handle) } },
      // followUpAt заповнений одразу: автоматичне нагадування в ручний діалог неможливе (сервер туди не пише).
      create: { channel: i.platform, externalThreadId: manualThreadId(p.handle), title, customerId, aiEnabled: false, status: "OPEN", followUpAt: at, lastMessageAt: at },
      update: {},
    });
    // Уже прив'язаного клієнта не перетираємо: зміну клієнта робить менеджер у картці діалогу.
    if (conv.customerId) customerId = conv.customerId;
    else if (customerId) await this.d.prisma.conversation.update({ where: { id: conv.id }, data: { customerId } });
    const externalId = manualMessageKey({ kind: i.kind, text: p.text, url: p.url });
    try {
      const m = await this.d.prisma.message.create({
        data: {
          conversationId: conv.id,
          direction: "IN",
          author: "customer",
          text: p.text,
          externalId,
          createdAt: at,
          meta: { source: "manual", kind: i.kind, url: p.url, addedBy: actor } as Prisma.InputJsonValue,
        },
      });
      await this.d.prisma.conversation.update({
        where: { id: conv.id },
        data: { status: "OPEN", unreadCount: { increment: 1 }, ...(at > conv.lastMessageAt ? { lastMessageAt: at } : {}) },
      });
      if (customerId) await this.d.prisma.customer.update({ where: { id: customerId }, data: { lastContactAt: at } }).catch(() => undefined);
      log.info({ conversationId: String(conv.id), platform: i.platform, kind: i.kind, actor }, "social.intake");
      return { conversationId: String(conv.id), messageId: String(m.id), duplicate: false, customerId: customerId ? String(customerId) : null, createdCustomer };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return { conversationId: String(conv.id), messageId: null, duplicate: true, customerId: customerId ? String(customerId) : null, createdCustomer };
      }
      throw e;
    }
  }
}
