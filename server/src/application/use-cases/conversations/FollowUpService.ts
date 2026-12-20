/**
 * Етап 10: одне нагадування тим, хто почав оформлювати замовлення в Telegram і не завершив.
 *
 * Правила (domain/sales-playbook.ts → followUpDue): лише Telegram; ≈24 год після нашого останнього
 * повідомлення (не пізніше 7 днів); лише 10:00–21:00 за Києвом; ніколи двічі (followUpAt ставиться
 * умовним updateMany ДО відправки); не пишемо, якщо клієнт написав «стоп», діалог переданий менеджеру
 * або ШІ вимкнено, або замовлення вже є. Instagram / Facebook — ні (Meta забороняє писати першими після 24 год).
 */
import type { Conversation, Message, PrismaClient } from "@prisma/client";
import { FOLLOW_UP_AFTER_MS, FOLLOW_UP_MAX_AGE_MS, STARTED_STAGES, followUpDue, followUpText, inSendWindow } from "../../../domain/sales-playbook.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("followup");

export const FOLLOW_UP_AUTHOR = "ai:followup";

export type FollowUpDeps = {
  prisma: PrismaClient;
  send: (conv: Conversation, author: string, text: string, meta: Record<string, unknown>) => Promise<{ ok: boolean }>;
  /** Вимикач у налаштуваннях (followup.enabled). */
  enabled?: () => Promise<boolean>;
  /** 18.12.2026: чи увімкнено канал у «Діалогах» (dialogs.channels). Вимкнено — нагадувань туди немає. */
  channelEnabled?: (channel: "TELEGRAM") => Promise<boolean>;
  now?: () => Date;
};

export class FollowUpService {
  constructor(private readonly d: FollowUpDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  async run(limit = 20): Promise<{ sent: number; checked: number }> {
    const now = this.now();
    if (!inSendWindow(now)) return { sent: 0, checked: 0 };
    if (this.d.enabled && !(await this.d.enabled())) return { sent: 0, checked: 0 };
    if (this.d.channelEnabled && !(await this.d.channelEnabled("TELEGRAM"))) return { sent: 0, checked: 0 };
    const convs = await this.d.prisma.conversation.findMany({
      where: {
        channel: "TELEGRAM",
        funnelStage: { in: [...STARTED_STAGES] },
        followUpAt: null,
        optOut: false,
        handoffReason: null,
        aiEnabled: true,
        lastMessageAt: { lte: new Date(now.getTime() - FOLLOW_UP_AFTER_MS), gte: new Date(now.getTime() - FOLLOW_UP_MAX_AGE_MS) },
      },
      orderBy: { lastMessageAt: "asc" },
      take: 100,
    });
    let sent = 0;
    for (const c of convs) {
      if (sent >= limit) break;
      const [last, orders] = await Promise.all([
        this.d.prisma.message.findFirst({ where: { conversationId: c.id }, orderBy: { createdAt: "desc" }, select: { direction: true, createdAt: true } }) as Promise<Pick<Message, "direction" | "createdAt"> | null>,
        this.d.prisma.order.count({ where: { conversationId: c.id } }),
      ]);
      const due = followUpDue(
        {
          channel: c.channel,
          funnelStage: c.funnelStage,
          funnelAt: c.funnelAt,
          followUpAt: c.followUpAt,
          optOut: c.optOut,
          handoffReason: c.handoffReason,
          aiEnabled: c.aiEnabled,
          lastMessageAt: last?.createdAt ?? c.lastMessageAt,
          lastFromUs: last?.direction === "OUT",
          hasOrder: orders > 0,
        },
        now,
      );
      if (!due.due) continue;
      // Спершу позначаємо — повторно не надішлемо навіть при двох процесах одночасно.
      const claimed = await this.d.prisma.conversation.updateMany({ where: { id: c.id, followUpAt: null, optOut: false }, data: { followUpAt: now } });
      if (!claimed.count) continue;
      const r = await this.d.send(c, FOLLOW_UP_AUTHOR, followUpText(c.funnelStage, now), { followUp: true }).catch((e) => {
        log.warn({ conversationId: String(c.id), err: String(e) }, "followup.send_failed");
        return { ok: false };
      });
      if (r.ok) sent++;
    }
    if (sent) log.info({ sent }, "followup.sent");
    return { sent, checked: convs.length };
  }
}
