import type { PrismaClient } from "@prisma/client";
import { channelWhere, NO_CHANNEL_FILTER, type DialogChannelsSource } from "../../../domain/dialog-channels.js";
import { DAILY_REPORT_HOUR, dailyReportDue, dailyReportKey, dailyReportText, type DailyReportData } from "../../../domain/daily-report.js";
import { addDays, kyivMidnight, kyivTime } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";
import { available, isLow } from "../warehouse/stock-rules.js";
import type { DmSender } from "../warehouse/InventoryService.js";

const log = makeLogger("daily-report");

/**
 * Щоденний звіт власнику: раз на добу після 21:00 за Києвом, лише адмінам в особисті.
 * Один раз: ключ `report.daily:<день>` у таблиці Setting (первинний ключ — друга спроба падає з P2002),
 * тож ні перезапуск, ні дві копії сервера не задублюють. Не доставлено нікому — ключ знімається, спроба
 * повториться при наступному тіку (до кінця доби).
 */
export class DailyReportService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      dm: () => DmSender | null;
      enabled: () => Promise<boolean>;
      publicUrl?: () => string | null | undefined;
      /** 18.12.2026: непрочитані діалоги — лише увімкнені канали «Діалогів». */
      dialogChannels?: DialogChannelsSource;
      now?: () => Date;
    },
  ) {}

  async collect(day: string, now: Date): Promise<DailyReportData> {
    const p = this.d.prisma;
    const from = kyivMidnight(day);
    const onlyOn = channelWhere(await (this.d.dialogChannels ?? NO_CHANNEL_FILTER)().catch(() => ["TELEGRAM"]));
    const [created, delivered, failed, newOrders, confirmedNoTtn, receipts, unreadDialogs, tracked, cPublished, cFailed, cAwaiting, cIssues] = await Promise.all([
      p.order.aggregate({ where: { createdAt: { gte: from, lte: now }, status: { notIn: ["CANCELLED"] } }, _count: { _all: true }, _sum: { total: true } }),
      p.order.aggregate({ where: { closedAt: { gte: from, lte: now }, status: "DELIVERED" }, _count: { _all: true }, _sum: { total: true } }),
      p.order.count({ where: { closedAt: { gte: from, lte: now }, status: { in: ["REFUSED", "RETURNED"] } } }),
      p.order.count({ where: { status: "NEW" } }),
      p.order.count({ where: { status: "CONFIRMED", shipments: { none: { deletedAt: null, status: { not: "CANCELLED" } } } } }),
      p.order.count({ where: { receiptAt: { not: null } } }),
      p.conversation.count({ where: { unreadCount: { gt: 0 }, status: { not: "CLOSED" }, ...(onlyOn ? { channel: onlyOn } : {}) } }),
      p.product.findMany({
        where: { isActive: true, stockQty: { not: null }, lowStockThreshold: { not: null } },
        select: { name: true, stockQty: true, reservedQty: true, lowStockThreshold: true },
      }),
      p.contentPost.count({ where: { status: "PUBLISHED", publishedAt: { gte: from, lte: now } } }),
      p.contentPost.count({ where: { status: "FAILED", updatedAt: { gte: from, lte: now } } }),
      p.contentPost.count({ where: { status: "DRAFT" } }),
      p.contentPost.count({ where: { status: "PUBLISHED", publishedAt: { gte: from, lte: now }, checkNote: { not: null, notIn: ["ok"] } } }),
    ]);
    // Аудит 22.12.2026: вечір учорашнього дня — від моменту вчорашнього звіту (або 21:00, якщо його не було) до півночі.
    const prevDay = addDays(day, -1);
    const prevKey = await p.setting.findUnique({ where: { key: dailyReportKey(prevDay) } }).catch(() => null);
    const prevAtRaw = (prevKey?.value as { at?: unknown } | null)?.at;
    const prevAt = typeof prevAtRaw === "string" && !Number.isNaN(Date.parse(prevAtRaw)) ? new Date(prevAtRaw) : null;
    const lateFrom = prevAt && prevAt >= kyivMidnight(prevDay) && prevAt < from ? prevAt : kyivTime(prevDay, DAILY_REPORT_HOUR);
    const [lCreated, lDelivered, lFailed] = await Promise.all([
      p.order.aggregate({ where: { createdAt: { gt: lateFrom, lt: from }, status: { notIn: ["CANCELLED"] } }, _count: { _all: true }, _sum: { total: true } }),
      p.order.aggregate({ where: { closedAt: { gt: lateFrom, lt: from }, status: "DELIVERED" }, _count: { _all: true }, _sum: { total: true } }),
      p.order.count({ where: { closedAt: { gt: lateFrom, lt: from }, status: { in: ["REFUSED", "RETURNED"] } } }),
    ]);
    const lateYesterday = {
      since: lateFrom.toLocaleTimeString("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }),
      created: { n: lCreated._count._all, sum: lCreated._sum.total ?? 0 },
      delivered: { n: lDelivered._count._all, sum: lDelivered._sum.total ?? 0 },
      failed: lFailed,
    };
    const lowStock = tracked
      .filter((x) => isLow(x.stockQty, x.reservedQty, x.lowStockThreshold))
      .map((x) => ({ name: x.name, free: available(x.stockQty, x.reservedQty) ?? 0 }))
      .sort((a, b) => a.free - b.free);
    return {
      day,
      created: { n: created._count._all, sum: created._sum.total ?? 0 },
      delivered: { n: delivered._count._all, sum: delivered._sum.total ?? 0 },
      failed,
      lateYesterday,
      attention: { newOrders, confirmedNoTtn, receipts, unreadDialogs },
      lowStock,
      content: { published: cPublished, failed: cFailed, awaiting: cAwaiting, checkIssues: cIssues },
    };
  }

  /** Викликається таймером. Повертає, що сталося (для журналу й тестів). */
  async runIfDue(): Promise<{ day: string; sent: number; total: number } | null> {
    const now = this.d.now?.() ?? new Date();
    const day = dailyReportDue(now);
    if (!day) return null;
    if (!(await this.d.enabled().catch(() => false))) return null;
    const dm = this.d.dm();
    if (!dm) return null;
    const key = dailyReportKey(day);
    try {
      await this.d.prisma.setting.create({ data: { key, value: { at: now.toISOString() }, updatedBy: "system:daily-report" } });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return null; // уже надіслано сьогодні
      throw e;
    }
    try {
      const text = dailyReportText(await this.collect(day, now), this.d.publicUrl?.() ?? null);
      const rs = await dm.sendEach(text);
      const sent = rs.filter((r) => r.ok).length;
      if (!sent) {
        await this.d.prisma.setting.delete({ where: { key } }).catch(() => undefined);
        log.warn({ day, total: rs.length }, "daily_report.not_delivered");
      } else {
        log.info({ day, sent, total: rs.length }, "daily_report.sent");
      }
      return { day, sent, total: rs.length };
    } catch (e) {
      await this.d.prisma.setting.delete({ where: { key } }).catch(() => undefined);
      throw e;
    }
  }
}
