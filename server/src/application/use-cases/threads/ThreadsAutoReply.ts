/**
 * Етап 8: «Авто-відповіді під нашими постами» Threads.
 *
 * 1. ThreadsService.pollReplies() робить чернетку (ReplyDraft). Якщо коментар безпечний, ІІ впевнений і
 *    «threadsReplies.auto» увімкнено — чернетка auto=true; інакше handoff («потрібен менеджер»).
 * 2. processDue() (кожну хвилину й одразу після опитування) бере найстарішу auto-чернетку й надсилає
 *    її через ConversationService.sendToCustomer(…, AUTO_AUTHOR) — там спрацьовує check() нижче.
 * 3. check() — ЄДИНИЙ виняток із заборони писати в Threads без людини. Перевіряє все з бази:
 *    канал THREADS, автор AUTO_AUTHOR, перемикач увімкнено, коментар — у цьому діалозі й під НАШИМ постом
 *    (id з /me/threads), не наш акаунт, на коментар ще ніхто не відповідав, рейки (500 символів,
 *    посилання, ціни з каталогу, персональні дані, повтори) і ліміти (100/добу, ≥ 60 с + пауза).
 * «⛔ Зупинити все» вимикає перемикач — check() одразу відмовляє.
 */
import { randomBytes } from "node:crypto";
import type { Conversation, PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type { SettingsService } from "../admin/SettingsService.js";
import type { ConversationService, ThreadsAutoGate } from "../conversations/ConversationService.js";
import type { ThreadsService } from "./ThreadsService.js";
import { AUTO_AUTHOR, AUTO_DAILY_CAP, AUTO_DUP_WINDOW, AUTO_MAX_DRAFT_AGE_MS, canAutoSend, nextAutoSlot, replyProblem } from "./auto-reply-rules.js";
import { kyivMidnight, kyivDate } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("threads.auto");

export const AUTO_NEXT_KEY = "threads:auto:nextAt";
/** Redis: замок processDue — таймер (щохвилини) і опитування (afterPoll) не надсилають одночасно. */
export const AUTO_LOCK_KEY = "threads:auto:lock";
const AUTO_LOCK_SEC = 300;

export type AutoReplyDeps = {
  prisma: PrismaClient;
  redis: Redis;
  settings: SettingsService;
  threads: ThreadsService;
  conversations: () => ConversationService;
  now?: () => Date;
  random?: () => number;
  onEvent?: (kind: string, text: string, ok?: boolean) => void;
};

type Verdict = { ok: true } | { ok: false; reason: string; retry?: boolean };

export class ThreadsAutoReply implements ThreadsAutoGate {
  constructor(private readonly d: AutoReplyDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private dayStart(): Date {
    return kyivMidnight(kyivDate(this.now()));
  }

  /** Авто-відповіді (надіслані), новіші першими. */
  private sentSince(since: Date, take = AUTO_DUP_WINDOW) {
    return this.d.prisma.message.findMany({
      where: { author: AUTO_AUTHOR, direction: "OUT", createdAt: { gte: since }, conversation: { channel: "THREADS" } },
      orderBy: { createdAt: "desc" },
      take,
      select: { text: true, createdAt: true },
    });
  }

  async check(conv: Conversation, author: string, text: string, meta: Record<string, unknown>): Promise<Verdict> {
    if (conv.channel !== "THREADS") return { ok: false, reason: "лише для Threads" };
    if (author !== AUTO_AUTHOR) return { ok: false, reason: "не авто-відповідь" };
    const s = await this.d.settings.all();
    if (!s["threadsReplies.auto"]) return { ok: false, reason: "авто-відповіді вимкнено" };
    // 18.12.2026: Threads вимкнено в «Діалогах» — авто-відповіді не йдуть (сам threadsReplies.auto не змінюємо).
    if (!s["dialogs.channels"].includes("THREADS")) return { ok: false, reason: "Threads вимкнено в «Діалогах»", retry: true };
    if (!this.d.threads.connected) return { ok: false, reason: "Threads не підключено" };
    const replyTo = typeof meta.replyToId === "string" ? meta.replyToId : "";
    if (!replyTo) return { ok: false, reason: "немає коментаря, на який відповідати" };
    const comment = await this.d.prisma.message.findFirst({ where: { conversationId: conv.id, direction: "IN", externalId: replyTo } });
    if (!comment) return { ok: false, reason: "коментар не з цього діалогу" };
    const cm = (comment.meta ?? {}) as { rootPost?: unknown; username?: unknown };
    const root = typeof cm.rootPost === "string" ? cm.rootPost : "";
    if (!root || !(await this.d.threads.isOwnMedia(root))) return { ok: false, reason: "коментар не під нашим постом" };
    const own = (this.d.threads.profileUsername() || "").toLowerCase();
    const who = String(cm.username ?? conv.title ?? "").replace(/^@/, "").toLowerCase();
    if (!who || (own && who === own)) return { ok: false, reason: "це наш власний акаунт" };
    const answered = await this.d.prisma.message.findFirst({
      where: { conversationId: conv.id, direction: "OUT", meta: { path: ["replyToId"], equals: replyTo } },
      select: { id: true },
    });
    if (answered) return { ok: false, reason: "на цей коментар уже відповіли" };
    const recent = await this.sentSince(new Date(this.now().getTime() - 7 * 86_400_000));
    const problem = replyProblem(text, { catalogPrices: this.d.threads.catalogPrices(), recent: recent.map((r) => r.text) });
    if (problem) return { ok: false, reason: problem };
    const today = await this.sentSince(this.dayStart(), AUTO_DAILY_CAP + 1);
    const nextAt = Number((await this.d.redis.get(AUTO_NEXT_KEY)) ?? 0);
    const gate = canAutoSend({ now: this.now(), sentToday: today.length, lastAt: today[0]?.createdAt ?? null, nextAllowedAt: nextAt ? new Date(nextAt) : null });
    if (!gate.ok) return { ok: false, reason: gate.reason, retry: true };
    return { ok: true };
  }

  /**
   * Надіслати дозрілі авто-чернетки (за замовчуванням — одну за прохід; наступна — після паузи).
   * Повертає, скільки надіслано.
   */
  async processDue(max = 1): Promise<number> {
    // Два одночасні проходи прочитали б ту саму паузу (≥ 60 с) і надіслали б дві відповіді за секунду.
    // Замок зайнятий — цей прохід пропускаємо: наступний буде за хвилину.
    const lock = randomBytes(8).toString("hex");
    const locked = await this.d.redis.set(AUTO_LOCK_KEY, lock, "EX", AUTO_LOCK_SEC, "NX").catch(() => null);
    if (!locked) return 0;
    try {
      return await this.sendDue(max);
    } finally {
      if ((await this.d.redis.get(AUTO_LOCK_KEY).catch(() => null)) === lock) await this.d.redis.del(AUTO_LOCK_KEY).catch(() => 0);
    }
  }

  private async sendDue(max: number): Promise<number> {
    const s = await this.d.settings.all();
    if (!s["threadsReplies.auto"] || !this.d.threads.connected) return 0;
    if (!s["dialogs.channels"].includes("THREADS")) return 0;
    const due = await this.d.prisma.replyDraft.findMany({
      where: { auto: true, status: "PENDING", handoff: null, conversation: { channel: "THREADS" } },
      orderBy: { createdAt: "asc" },
      take: 20,
      include: { conversation: true },
    });
    let sent = 0;
    for (const dr of due) {
      if (sent >= max) break;
      if (this.now().getTime() - dr.createdAt.getTime() > AUTO_MAX_DRAFT_AGE_MS) {
        await this.d.prisma.replyDraft.update({ where: { id: dr.id }, data: { auto: false, handoff: "не надіслано вчасно — відповідайте вручну" } });
        continue;
      }
      const claimed = await this.d.prisma.replyDraft.updateMany({ where: { id: dr.id, status: "PENDING", auto: true }, data: { status: "SENDING" } });
      if (!claimed.count) continue;
      const r = await this.d.conversations().sendToCustomer(dr.conversation, AUTO_AUTHOR, dr.text, {
        replyToId: dr.replyToId,
        draftId: String(dr.id),
        draftBy: dr.createdBy,
        auto: true,
      }, { at: this.now() });
      if (r.ok) {
        await this.d.prisma.replyDraft.update({ where: { id: dr.id }, data: { status: "SENT", approvedBy: "auto", sentId: r.value[0]?.externalId ?? null, error: null } });
        await this.d.prisma.conversation.update({ where: { id: dr.conversationId }, data: { unreadCount: 0, status: "WAITING" } });
        await this.d.redis.set(AUTO_NEXT_KEY, String(nextAutoSlot(this.now(), this.d.random).getTime()), "EX", 3600);
        this.d.onEvent?.("auto_reply", `ШІ (авто) відповів ${dr.conversation.title ?? ""} у Threads`.trim());
        sent++;
        continue;
      }
      const retry = r.error.context?.retry === true;
      if (retry) {
        await this.d.prisma.replyDraft.update({ where: { id: dr.id }, data: { status: "PENDING" } });
        break; // ліміт / пауза — спробуємо наступного проходу
      }
      log.info({ draft: String(dr.id), reason: r.error.message }, "threads.auto_refused");
      await this.d.prisma.replyDraft.update({
        where: { id: dr.id },
        data: { status: "PENDING", auto: false, handoff: `не надіслано автоматично: ${String(r.error.context?.reason ?? r.error.message).slice(0, 200)}` },
      });
    }
    return sent;
  }

  /** Для CRM і «Схеми». */
  async overview() {
    const s = await this.d.settings.all();
    const [today, handoffs, recent] = await Promise.all([
      this.d.prisma.message.count({ where: { author: AUTO_AUTHOR, direction: "OUT", createdAt: { gte: this.dayStart() }, conversation: { channel: "THREADS" } } }),
      this.d.prisma.replyDraft.count({ where: { status: "PENDING", handoff: { not: null }, conversation: { channel: "THREADS" } } }),
      this.d.prisma.message.findMany({
        where: { author: AUTO_AUTHOR, direction: "OUT", conversation: { channel: "THREADS" } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, text: true, createdAt: true, conversationId: true, conversation: { select: { title: true } } },
      }),
    ]);
    return {
      enabled: s["threadsReplies.auto"],
      /** 18.12.2026: Threads у «Діалогах» вимкнено — авто-відповіді стоять, хоч enabled і true. */
      dialogsOn: s["dialogs.channels"].includes("THREADS"),
      connected: this.d.threads.connected,
      today,
      cap: AUTO_DAILY_CAP,
      handoffs,
      recent: recent.map((m) => ({ id: m.id, text: m.text, createdAt: m.createdAt, conversationId: m.conversationId, title: m.conversation.title })),
    };
  }
}
