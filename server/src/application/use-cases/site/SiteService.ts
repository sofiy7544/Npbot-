/**
 * Етап 5: сайт магазину ↔ сервер.
 *
 *  - публічний каталог для скриптів сайту: ціна, стара ціна, наявність, видимість за id товару
 *    (id = Product.sku = поле "id" у catalog-data.json сайту);
 *  - анонімна аналітика сайту: перегляди, товари, кошик, оформлення, замовлення.
 *    Жодних персональних даних: лише тип події, шлях сторінки, артикул і випадковий id сесії
 *    (sessionStorage). Зберігається в Redis: HyperLogLog на унікальні сесії + лічильники, 40 днів;
 *  - перевірка, що сайт дивиться на цей сервер (window.STANLEY_API_BASE у site-config.js).
 */
import { isSellable } from "../../../domain/stock.js";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import { addDays, kyivDate, kyivMidnight } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";
import { shownOldPrice } from "../../../domain/product-specs.js";
import { googleFeedXml, type FeedProduct } from "../../../domain/google-feed.js";

export const TRACK_EVENTS = ["page_view", "product_view", "add_to_cart", "checkout_start", "order_sent"] as const;
export type TrackEvent = (typeof TRACK_EVENTS)[number];

export const TrackSchema = z
  .object({
    e: z.enum(TRACK_EVENTS),
    sid: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/),
    p: z.string().max(200).regex(/^\/[\w\-./%]*$/).optional(), // шлях без query (там можуть бути дані)
    sku: z.string().max(80).regex(/^[\w.-]+$/).optional(),
  })
  .strict();
export type TrackInput = z.infer<typeof TrackSchema>;

export type PublicCatalogItem = { id: string; slug: string; price: number; oldPrice: number | null; inStock: boolean; visible: boolean };

/** docs/p/products.json — тексти й фото сторінок товарів (зайві поля файлу відкидаємо). */
const FeedFileSchema = z.object({
  products: z
    .array(
      z.object({
        id: z.string().min(1).max(50),
        title: z.string().min(1).max(150),
        description: z.string().min(1).max(5000),
        link: z.string().url(),
        images: z.array(z.string().url()).min(1),
        group: z.string().max(50),
        type: z.string(),
        color: z.string(),
        gtin: z.string().regex(/^\d{8,14}$/).optional(),
      }),
    )
    .min(1),
});

export type Funnel = { day: string; views: number; visitors: number; products: number; carts: number; checkouts: number; orders: number };

const log = makeLogger("site");
const FEED_REFRESH_MS = 3_600_000;
const TTL_S = 40 * 86_400;
const ONLINE_MS = 5 * 60_000;
const SESSION_LIMIT_PER_MIN = 60;

export class SiteService {
  private catalogCache: { at: number; items: PublicCatalogItem[] } | null = null;
  private feedCache: { at: number; products: FeedProduct[] } | null = null;

  constructor(
    private readonly d: {
      prisma: PrismaClient;
      redis: Redis;
      siteUrl: () => string;
      publicUrl: () => string;
      fetchImpl?: typeof fetch;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  async publicCatalog(): Promise<PublicCatalogItem[]> {
    if (this.catalogCache && this.now().getTime() - this.catalogCache.at < 60_000) return this.catalogCache.items;
    const rows = await this.d.prisma.product.findMany({
      select: { sku: true, price: true, oldPrice: true, oldPriceVerified: true, inStock: true, isActive: true, stockQty: true, reservedQty: true },
      orderBy: { sku: "asc" },
    });
    const items = rows.map((r) => ({
      id: r.sku,
      slug: r.sku,
      price: r.price,
      oldPrice: shownOldPrice(r), // лише підтверджена власником (етап 10)
      inStock: isSellable(r), // етап 13: те саме правило, що в CRM, боті й Telegram-магазині
      visible: r.isActive,
    }));
    this.catalogCache = { at: this.now().getTime(), items };
    return items;
  }

  invalidateCatalog(): void {
    this.catalogCache = null;
  }

  /** Товарний файл Google: сторінки сайту + ціни й наявність із CRM. Сайт не відповів — беремо попередню копію, без неї — помилка. */
  async googleFeed(): Promise<string> {
    const site = this.d.siteUrl().replace(/\/+$/, "");
    if (!this.feedCache || this.now().getTime() - this.feedCache.at > FEED_REFRESH_MS) {
      try {
        const res = await (this.d.fetchImpl ?? fetch)(`${site}/p/products.json`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.feedCache = { at: this.now().getTime(), products: FeedFileSchema.parse(await res.json()).products };
      } catch (e) {
        log.warn({ err: String(e) }, "site.google_feed_products_failed");
        if (!this.feedCache) throw e;
      }
    }
    return googleFeedXml(this.feedCache.products, await this.publicCatalog(), `${site}/`);
  }

  /** Повертає false, якщо сесія шле забагато подій (тоді подія ігнорується). */
  async track(t: TrackInput): Promise<boolean> {
    const r = this.d.redis;
    const minute = Math.floor(this.now().getTime() / 60_000);
    const rl = `site:rl:${t.sid}:${minute}`;
    const n = await r.incr(rl);
    if (n === 1) await r.expire(rl, 120);
    if (n > SESSION_LIMIT_PER_MIN) return false;
    const day = kyivDate(this.now());
    const m = r.multi();
    m.zadd("site:online", this.now().getTime(), t.sid);
    m.zremrangebyscore("site:online", 0, this.now().getTime() - ONLINE_MS);
    m.pfadd(`site:${day}:u:${t.e}`, t.sid);
    m.expire(`site:${day}:u:${t.e}`, TTL_S);
    if (t.e === "page_view") {
      m.incr(`site:${day}:views`);
      m.expire(`site:${day}:views`, TTL_S);
    }
    await m.exec();
    return true;
  }

  async online(): Promise<number> {
    return this.d.redis.zcount("site:online", this.now().getTime() - ONLINE_MS, "+inf");
  }

  async funnel(day = kyivDate(this.now())): Promise<Funnel> {
    const r = this.d.redis;
    const [views, visitors, products, carts, checkouts, orders] = await Promise.all([
      r.get(`site:${day}:views`).then((v) => Number(v ?? 0)),
      r.pfcount(`site:${day}:u:page_view`),
      r.pfcount(`site:${day}:u:product_view`),
      r.pfcount(`site:${day}:u:add_to_cart`),
      r.pfcount(`site:${day}:u:checkout_start`),
      r.pfcount(`site:${day}:u:order_sent`),
    ]);
    return { day, views, visitors, products, carts, checkouts, orders };
  }

  /**
   * Етап 9: воронка за період (до 40 днів — стільки живуть дані). Унікальні сесії — об'єднання HyperLogLog
   * за всі дні (PFCOUNT кількох ключів), перегляди — сума; days[] — по днях для графіка.
   */
  async funnelRange(days: number): Promise<{ from: string; to: string; total: Omit<Funnel, "day">; days: Funnel[] }> {
    const n = Math.min(Math.max(Math.round(days) || 1, 1), 40);
    const to = kyivDate(this.now());
    const list = Array.from({ length: n }, (_, i) => addDays(to, i - n + 1));
    const r = this.d.redis;
    const union = (e: TrackEvent) => r.pfcount(...(list.map((d) => `site:${d}:u:${e}`) as [string, ...string[]]));
    const [perDay, visitors, products, carts, checkouts, orders] = await Promise.all([
      Promise.all(list.map((d) => this.funnel(d))),
      union("page_view"),
      union("product_view"),
      union("add_to_cart"),
      union("checkout_start"),
      union("order_sent"),
    ]);
    const views = perDay.reduce((s, f) => s + f.views, 0);
    return { from: list[0]!, to, total: { views, visitors, products, carts, checkouts, orders }, days: perDay };
  }

  /** Замовлення з сайту за сьогодні (з бази — точніше за аналітику). */
  async ordersToday(): Promise<{ count: number; lastAt: string | null }> {
    const since = kyivMidnight(kyivDate(this.now()));
    const [count, last] = await Promise.all([
      this.d.prisma.order.count({ where: { source: "SITE", createdAt: { gte: since } } }),
      this.d.prisma.order.findFirst({ where: { source: "SITE" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    ]);
    return { count, lastAt: last?.createdAt.toISOString() ?? null };
  }

  /**
   * Чи сайт надсилає замовлення саме сюди: читає <сайт>/site-config.js і порівнює
   * window.STANLEY_API_BASE з PUBLIC_URL.
   */
  async checkConfig(): Promise<{ ok: boolean; site: string; found: string | null; expected: string; message: string }> {
    const site = this.d.siteUrl().replace(/\/+$/, "");
    const expected = this.d.publicUrl().replace(/\/+$/, "");
    const f = this.d.fetchImpl ?? fetch;
    let body: string;
    try {
      const res = await f(`${site}/site-config.js?check=${this.now().getTime()}`, { signal: AbortSignal.timeout(10_000), redirect: "follow" });
      if (!res.ok) return { ok: false, site, found: null, expected, message: `Сайт відповів ${res.status} на site-config.js` };
      body = await res.text();
    } catch (e) {
      return { ok: false, site, found: null, expected, message: `Сайт недоступний: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) };
    }
    const m = /STANLEY_API_BASE\s*=\s*["'`]([^"'`]*)["'`]/.exec(body);
    const found = m ? m[1]!.replace(/\/+$/, "") : null;
    if (found === null) return { ok: false, site, found, expected, message: "У site-config.js немає window.STANLEY_API_BASE" };
    if (!found) return { ok: false, site, found, expected, message: "На сайті STANLEY_API_BASE порожній — замовлення не йдуть на сервер" };
    if (!expected) return { ok: false, site, found, expected, message: "На сервері не задано PUBLIC_URL" };
    if (found !== expected) return { ok: false, site, found, expected, message: `Сайт надсилає замовлення на ${found}, а цей сервер — ${expected}` };
    return { ok: true, site, found, expected, message: "Сайт надсилає замовлення на цей сервер" };
  }
}
