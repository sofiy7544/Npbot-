/**
 * Етап 10: «Повідомити, коли з'явиться».
 *
 *  - запис: бот (ШІ-продавець пропонує, коли товару немає), сайт (сторінка товару: телефон або посилання
 *    t.me/StanSmayBot?start=wl_<артикул>), CRM;
 *  - коли товар знову доступний (склад 0 → >0 або «в наявності» знову увімкнено) — бот ОДИН раз пише
 *    кожному, хто записався через Telegram (особистий чат). Позначка notifiedAt ставиться умовним
 *    updateMany ДО відправки — двічі не напише навіть при двох одночасних перевірках;
 *  - записи лише з телефоном — для менеджера (зателефонувати); SMS не надсилаємо;
 *  - Instagram / Facebook — Meta не дозволяє писати першими через 24 год, тож це теж для менеджера.
 */
import type { Conversation, PrismaClient, WaitlistEntry } from "@prisma/client";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { productToCatalogItem } from "../admin/ProductService.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("waitlist");

export class WaitlistError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type WaitlistDeps = {
  prisma: PrismaClient;
  /** Особисте повідомлення в Telegram (бот). null — бот не підключений. */
  sendTelegram: (chatId: number, text: string) => Promise<void>;
  siteUrl: () => string;
  now?: () => Date;
};

export function restockText(name: string, color: string | null, url: string): string {
  return `Вітаю💖 Гарна новина: ${name}${color ? ` (${color})` : ""} знову в наявності ✨\n\nБажаєте замовити? Напишіть тут або оформіть на сайті: ${url}`;
}

export class WaitlistService {
  constructor(private readonly d: WaitlistDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private async product(sku: string) {
    const p = await this.d.prisma.product.findUnique({ where: { sku } });
    if (!p || !p.isActive) throw new WaitlistError("Товар не знайдено", 404);
    return p;
  }

  /** Товар зараз доступний (вільний залишок > 0 і «в наявності»)? */
  private available(p: Parameters<typeof productToCatalogItem>[0]): boolean {
    return productToCatalogItem(p).inStock;
  }

  /**
   * Запис. Один активний запис на (товар, Telegram-чат) або (товар, телефон) — повтор повертає той самий.
   * Товар уже в наявності — нічого не записуємо (available: true).
   */
  async subscribe(v: {
    sku: string;
    source: "bot" | "site" | "crm" | "instagram" | "facebook";
    tgChatId?: number | bigint | null;
    phone?: string | null;
    name?: string | null;
    conversationId?: bigint | null;
  }): Promise<{ entry: WaitlistEntry | null; available: boolean; duplicate: boolean }> {
    const p = await this.product(v.sku);
    if (this.available(p)) return { entry: null, available: true, duplicate: false };
    const tg = v.tgChatId != null ? BigInt(v.tgChatId) : null;
    if (tg !== null && tg <= 0n) throw new WaitlistError("Лише особистий чат Telegram");
    let phone: string | null = null;
    if (v.phone) {
      const ph = Phone.tryParse(v.phone);
      if (!ph) throw new WaitlistError("Невірний номер телефону");
      phone = ph.value;
    }
    if (tg === null && !phone && !v.conversationId) throw new WaitlistError("Потрібен телефон або Telegram");
    const existing = await this.d.prisma.waitlistEntry.findFirst({
      where: {
        sku: p.sku,
        notifiedAt: null,
        OR: [...(tg !== null ? [{ tgChatId: tg }] : []), ...(phone ? [{ phone }] : []), ...(v.conversationId && tg === null && !phone ? [{ conversationId: v.conversationId }] : [])],
      },
    });
    if (existing) return { entry: existing, available: false, duplicate: true };
    const entry = await this.d.prisma.waitlistEntry.create({
      data: {
        sku: p.sku,
        productName: p.name,
        color: p.color,
        tgChatId: tg,
        phone,
        name: v.name?.trim().slice(0, 120) || null,
        source: v.source,
        conversationId: v.conversationId ?? null,
      },
    });
    log.info({ sku: p.sku, source: v.source, tg: tg !== null }, "waitlist.subscribed");
    return { entry, available: false, duplicate: false };
  }

  /** Для ШІ-продавця: запис із діалогу (Telegram — бот напише сам; Instagram / Facebook — менеджер). */
  async subscribeConversation(v: { sku: string; conversation: Conversation }): Promise<{ notifyByBot: boolean }> {
    const c = v.conversation;
    const isTg = c.channel === "TELEGRAM" && /^\d+$/.test(c.externalThreadId);
    await this.subscribe({
      sku: v.sku,
      source: c.channel === "INSTAGRAM" ? "instagram" : c.channel === "FACEBOOK" ? "facebook" : "bot",
      tgChatId: isTg ? BigInt(c.externalThreadId) : null,
      name: c.title,
      conversationId: c.id,
    });
    return { notifyByBot: isTg };
  }

  /**
   * Після будь-якої зміни товарів / залишків: товари, що знову доступні, → повідомити Telegram-записи один раз.
   * Повертає, скільком написали.
   */
  async checkRestock(): Promise<{ notified: number; failed: number }> {
    const pending = await this.d.prisma.waitlistEntry.groupBy({ by: ["sku"], where: { notifiedAt: null, tgChatId: { not: null } } });
    if (!pending.length) return { notified: 0, failed: 0 };
    const products = await this.d.prisma.product.findMany({ where: { sku: { in: pending.map((r) => r.sku) }, isActive: true } });
    let notified = 0;
    let failed = 0;
    const site = this.d.siteUrl().replace(/\/+$/, "") || "https://stanleybrand.com.ua";
    for (const p of products) {
      if (!this.available(p)) continue;
      const entries = await this.d.prisma.waitlistEntry.findMany({ where: { sku: p.sku, notifiedAt: null, tgChatId: { not: null } }, orderBy: { id: "asc" } });
      for (const e of entries) {
        // Спершу позначаємо (умовно) — двічі не напишемо, навіть якщо перевірка йде паралельно.
        const claimed = await this.d.prisma.waitlistEntry.updateMany({ where: { id: e.id, notifiedAt: null }, data: { notifiedAt: this.now(), notifiedBy: "bot" } });
        if (!claimed.count) continue;
        const url = `${site}/product.html?id=${encodeURIComponent(p.sku)}&utm_source=telegram&utm_medium=waitlist`;
        try {
          await this.d.sendTelegram(Number(e.tgChatId), restockText(p.name, p.color, url));
          notified++;
        } catch (err) {
          failed++;
          // Не повторюємо (клієнт міг заблокувати бота) — лише запис для менеджера.
          await this.d.prisma.waitlistEntry.update({ where: { id: e.id }, data: { error: String(err instanceof Error ? err.message : err).slice(0, 300) } }).catch(() => undefined);
        }
      }
    }
    if (notified || failed) log.info({ notified, failed }, "waitlist.restock_notified");
    return { notified, failed };
  }

  /** CRM: лист очікування по товарах (хто чекає, хто вже отримав повідомлення). */
  async overview() {
    const rows = await this.d.prisma.waitlistEntry.findMany({ orderBy: { createdAt: "desc" }, take: 2000 });
    const products = await this.d.prisma.product.findMany({ where: { sku: { in: [...new Set(rows.map((r) => r.sku))] } } });
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const groups = new Map<string, { sku: string; name: string; color: string | null; available: boolean; waiting: number; telegram: number; toCall: number; entries: WaitlistEntry[] }>();
    for (const r of rows) {
      const p = bySku.get(r.sku);
      const g = groups.get(r.sku) ?? { sku: r.sku, name: p?.name ?? r.productName, color: p?.color ?? r.color, available: p ? this.available(p) : false, waiting: 0, telegram: 0, toCall: 0, entries: [] };
      if (!r.notifiedAt) {
        g.waiting++;
        if (r.tgChatId) g.telegram++;
        else g.toCall++;
      }
      g.entries.push(r);
      groups.set(r.sku, g);
    }
    return [...groups.values()].sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  }

  /** Менеджер зателефонував / повідомив сам — позначити (один раз). */
  async markDone(id: bigint, actor: string): Promise<boolean> {
    const r = await this.d.prisma.waitlistEntry.updateMany({ where: { id, notifiedAt: null }, data: { notifiedAt: this.now(), notifiedBy: actor } });
    return r.count > 0;
  }
}
