/**
 * 26.12.2026 (власниця): покупцеві пообіцяли менеджера, а він мовчить — нагадуємо адмінам в особисті Telegram
 * (15 хв, 1, 3, 6, 12, 24 і 48 год; уночі ні), доки менеджер не відповість або не зніме позначку в CRM.
 *
 * «Чекає» = Conversation.handoffReason і після handoffAt менеджер ще не писав. Клієнту нічого не надсилаємо.
 * Стан (з якого часу чекає, скільки нагадувань вийшло) — один рядок Setting, щоб рестарт не дублював нагадувань.
 */
import type { Channel, Prisma, PrismaClient } from "@prisma/client";
import { reminderDue, stepsPassed, waitingText, type WaitingLine } from "../../../domain/manager-wait.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("dialogs.wait");

export const WAIT_KEY = "dialogs.wait_reminders";
const MAX_AGE_MS = 7 * 86_400_000;
const CHANNEL: Record<string, string> = { TELEGRAM: "Telegram", INSTAGRAM: "Instagram", FACEBOOK: "Facebook" };

type State = Record<string, { since: string; n: number }>;

export type ManagerReminderDeps = {
  prisma: PrismaClient;
  admins: () => { send(text: string): Promise<number> } | null;
  channelEnabled: (channel: Channel) => Promise<boolean>;
  publicUrl: () => string;
  now?: () => Date;
};

export class ManagerReminderService {
  constructor(private readonly d: ManagerReminderDeps) {}

  async run(): Promise<{ waiting: number; reminded: number }> {
    const now = this.d.now?.() ?? new Date();
    const row = await this.d.prisma.setting.findUnique({ where: { key: WAIT_KEY } });
    const prev = (row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? row.value : {}) as State;
    const convs = await this.d.prisma.conversation.findMany({
      where: { handoffReason: { not: null }, handoffAt: { gte: new Date(now.getTime() - MAX_AGE_MS) }, status: { not: "CLOSED" }, channel: { not: "THREADS" } },
      orderBy: { handoffAt: "asc" },
      take: 50,
    });
    const next: State = {};
    const due: { id: string; steps: number; line: WaitingLine }[] = [];
    const base = this.d.publicUrl().replace(/\/+$/, "");
    for (const c of convs) {
      if (!(await this.d.channelEnabled(c.channel))) continue;
      const [answer, lastIn] = await Promise.all([
        this.d.prisma.message.findFirst({ where: { conversationId: c.id, direction: "OUT", author: { startsWith: "manager" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
        this.d.prisma.message.findFirst({ where: { conversationId: c.id, direction: "IN" }, orderBy: { createdAt: "desc" }, select: { text: true } }),
      ]);
      if (answer && answer.createdAt >= c.handoffAt!) continue;
      const id = String(c.id);
      // Клієнт перепитав і ШІ передав ще раз — рахуємо від першої передачі, а не спочатку.
      const old = prev[id] && (!answer || new Date(prev[id].since) > answer.createdAt) ? prev[id] : null;
      const st = old ? { ...old } : { since: c.handoffAt!.toISOString(), n: 0 }; // копія: prev порівнюємо нижче
      next[id] = st;
      const since = new Date(st.since);
      if (!reminderDue(since, st.n, now)) continue;
      const waitedMs = now.getTime() - since.getTime();
      due.push({
        id,
        steps: stepsPassed(waitedMs),
        line: { channel: CHANNEL[c.channel] ?? c.channel, who: c.title ?? `діалог #${id}`, waitedMs, lastText: lastIn?.text ?? "", url: /^https:\/\//.test(base) ? `${base}/crm#dialog-${id}` : null },
      });
    }
    let reminded = 0;
    const admins = this.d.admins();
    if (due.length && admins) {
      const delivered = await admins.send(waitingText(due.map((x) => x.line))).catch((e) => (log.warn({ err: String(e) }, "wait.send_failed"), 0));
      // Нікому не доставлено — крок не зараховуємо, спробуємо наступного разу.
      if (delivered > 0) {
        for (const x of due) next[x.id]!.n = x.steps;
        reminded = due.length;
        log.info({ reminded }, "wait.reminded");
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(prev)) {
      const value = next as unknown as Prisma.InputJsonValue;
      await this.d.prisma.setting.upsert({ where: { key: WAIT_KEY }, create: { key: WAIT_KEY, value, updatedBy: "dialogs" }, update: { value, updatedBy: "dialogs" } });
    }
    return { waiting: Object.keys(next).length, reminded };
  }
}
