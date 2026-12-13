/**
 * Етап 9: «Аналітика» — чисті агрегації (тестуються в test:stage9). Лише наші дані: замовлення, воронка
 * сайту (Redis), витрати на рекламу (AdSpendDaily), ціни конкурентів, які власник вносить вручну.
 */
import { KYIV_TZ } from "../../../shared/kyiv-time.js";

export type OrderLite = {
  id: bigint | number;
  createdAt: Date;
  status: string;
  source: string;
  paymentType: string;
  total: number;
  utm: Record<string, unknown> | null;
  items: Array<{ sku: string; name: string; color: string | null; qty: number; unitPrice: number }>;
};

export type ProductLite = { sku: string; name: string; model: string; color: string | null; price: number; stockQty: number | null; reservedQty: number; isActive: boolean };

/** Статуси, що рахуються продажем (скасовані — ні). */
export const SOLD = (status: string) => status !== "CANCELLED";
/** Посилка поїхала й результат відомий: викуп / відмова / повернення. */
const OUTCOME = new Set(["DELIVERED", "REFUSED", "RETURNED"]);

const WD = new Intl.DateTimeFormat("en-US", { timeZone: KYIV_TZ, weekday: "short", hour: "numeric", hourCycle: "h23" });
const WD_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** День тижня (0 = понеділок) і година за Києвом. */
export function kyivWeekdayHour(d: Date): { wd: number; h: number } {
  const parts = WD.formatToParts(d);
  const wd = WD_INDEX[parts.find((p) => p.type === "weekday")?.value ?? "Mon"] ?? 0;
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  return { wd, h };
}

/** Теплова карта 7×24: кількість замовлень за днем тижня й годиною (Київ). */
export function heatmap(dates: readonly Date[]): number[][] {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const d of dates) {
    const { wd, h } = kyivWeekdayHour(d);
    grid[wd]![h]!++;
  }
  return grid;
}

export type SalesRow = { key: string; label: string; orders: number; units: number; revenue: number };

/** Продажі за моделлю / кольором / артикулом. Модель і колір — з «Товарів», інакше з рядка замовлення. */
export function salesBy(orders: readonly OrderLite[], products: ReadonlyMap<string, ProductLite>, by: "model" | "color" | "sku"): SalesRow[] {
  const map = new Map<string, SalesRow & { _orders: Set<string> }>();
  for (const o of orders) {
    if (!SOLD(o.status)) continue;
    for (const it of o.items) {
      const p = products.get(it.sku);
      const key =
        by === "sku" ? it.sku : by === "model" ? (p?.model || it.sku.split("-")[0] || it.sku) : ((p?.color ?? it.color ?? "").trim() || "—");
      const label = by === "sku" ? (p?.name ?? it.name) : key;
      const row = map.get(key) ?? { key, label, orders: 0, units: 0, revenue: 0, _orders: new Set<string>() };
      row._orders.add(String(o.id));
      row.units += it.qty;
      row.revenue += it.qty * it.unitPrice;
      map.set(key, row);
    }
  }
  return [...map.values()]
    .map(({ _orders, ...r }) => ({ ...r, orders: _orders.size }))
    .sort((a, b) => b.revenue - a.revenue || b.units - a.units);
}

/** Продажі по днях (YYYY-MM-DD за Києвом). */
export function salesByDay(orders: readonly OrderLite[], dayOf: (d: Date) => string): Array<{ day: string; orders: number; units: number; revenue: number }> {
  const map = new Map<string, { day: string; orders: number; units: number; revenue: number }>();
  for (const o of orders) {
    if (!SOLD(o.status)) continue;
    const day = dayOf(o.createdAt);
    const r = map.get(day) ?? { day, orders: 0, units: 0, revenue: 0 };
    r.orders++;
    r.units += o.items.reduce((s, i) => s + i.qty, 0);
    r.revenue += o.total;
    map.set(day, r);
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Викуп накладеного платежу: отримали / (отримали + відмова + повернення). null — ще немає результатів. */
export function codBuyout(orders: readonly Pick<OrderLite, "status" | "paymentType">[]): { delivered: number; refused: number; rate: number | null } {
  let delivered = 0;
  let refused = 0;
  for (const o of orders) {
    if (o.paymentType !== "COD" || !OUTCOME.has(o.status)) continue;
    if (o.status === "DELIVERED") delivered++;
    else refused++;
  }
  const n = delivered + refused;
  return { delivered, refused, rate: n ? Math.round((delivered / n) * 1000) / 10 : null };
}

/** ROAS: виручка / витрати на рекламу. null — витрат немає. */
export function roas(revenue: number, spend: number): number | null {
  return spend > 0 ? Math.round((revenue / spend) * 100) / 100 : null;
}

const META_UTM = /facebook|instagram|^fb$|^ig$|meta/i;
export function utmSource(utm: Record<string, unknown> | null): string | null {
  const v = utm?.source ?? utm?.utm_source;
  return typeof v === "string" && v.trim() ? v.trim().toLowerCase() : null;
}
export function utmCampaign(utm: Record<string, unknown> | null): string | null {
  const v = utm?.campaign ?? utm?.utm_campaign;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
/** Замовлення з реклами Meta (Instagram / Facebook): за джерелом або utm_source. */
export function isMetaOrder(o: Pick<OrderLite, "source" | "utm">): boolean {
  return o.source === "INSTAGRAM" || o.source === "FACEBOOK" || META_UTM.test(utmSource(o.utm) ?? "");
}

export type SourceRow = { source: string; orders: number; sum: number; delivered: number; revenue: number; buyout: number | null };

/** Замовлення й виручка за джерелом (sum — усі, крім скасованих; revenue — викуплені). */
export function bySource(orders: readonly OrderLite[], keyOf: (o: OrderLite) => string): SourceRow[] {
  const map = new Map<string, OrderLite[]>();
  for (const o of orders) {
    const k = keyOf(o);
    map.set(k, [...(map.get(k) ?? []), o]);
  }
  return [...map]
    .map(([source, list]) => {
      const sold = list.filter((o) => SOLD(o.status));
      const done = list.filter((o) => o.status === "DELIVERED");
      return {
        source,
        orders: sold.length,
        sum: sold.reduce((s, o) => s + o.total, 0),
        delivered: done.length,
        revenue: done.reduce((s, o) => s + o.total, 0),
        buyout: codBuyout(list).rate,
      };
    })
    .filter((r) => r.orders > 0)
    .sort((a, b) => b.sum - a.sum);
}

/** Повернення / відмови: скільки замовлень і штук, частка від відправлених. */
export function returnsSummary(orders: readonly OrderLite[]): { returned: number; refused: number; units: number; shipped: number; rate: number | null; bySku: Array<{ sku: string; units: number }> } {
  let returned = 0;
  let refused = 0;
  let units = 0;
  let shipped = 0;
  const bySku = new Map<string, number>();
  for (const o of orders) {
    if (["SHIPPED", "DELIVERED", "REFUSED", "RETURNED"].includes(o.status)) shipped++;
    if (o.status !== "RETURNED" && o.status !== "REFUSED") continue;
    if (o.status === "RETURNED") returned++;
    else refused++;
    for (const it of o.items) {
      units += it.qty;
      bySku.set(it.sku, (bySku.get(it.sku) ?? 0) + it.qty);
    }
  }
  const bad = returned + refused;
  return {
    returned,
    refused,
    units,
    shipped,
    rate: shipped ? Math.round((bad / shipped) * 1000) / 10 : null,
    bySku: [...bySku].map(([sku, u]) => ({ sku, units: u })).sort((a, b) => b.units - a.units).slice(0, 10),
  };
}

/**
 * Товари, що «застоялись»: активні, є вільний залишок, продано мало (≤ maxSold за період).
 * Сортування — найбільше заморожених грошей (вільно × ціна) зверху.
 */
export function slowMovers(products: readonly ProductLite[], sold: ReadonlyMap<string, number>, maxSold = 1): Array<ProductLite & { sold: number; available: number; frozen: number }> {
  return products
    .filter((p) => p.isActive && p.stockQty != null && p.stockQty - p.reservedQty > 0 && (sold.get(p.sku) ?? 0) <= maxSold)
    .map((p) => {
      const available = p.stockQty! - p.reservedQty;
      return { ...p, sold: sold.get(p.sku) ?? 0, available, frozen: available * p.price };
    })
    .sort((a, b) => b.frozen - a.frozen)
    .slice(0, 15);
}

/** Воронка сайту: кроки й конверсія від попереднього / від першого кроку. */
export function funnelSteps(t: { visitors: number; products: number; carts: number; checkouts: number; orders: number }) {
  const steps = [
    { key: "page_view", value: t.visitors },
    { key: "product_view", value: t.products },
    { key: "add_to_cart", value: t.carts },
    { key: "checkout_start", value: t.checkouts },
    { key: "order_sent", value: t.orders },
  ];
  const first = steps[0]!.value;
  return steps.map((s, i) => {
    const prev = i ? steps[i - 1]!.value : s.value;
    return { ...s, fromPrev: prev ? Math.round((s.value / prev) * 1000) / 10 : null, fromStart: first ? Math.round((s.value / first) * 1000) / 10 : null };
  });
}

/** Порівняння ціни: наша − їхня (₴ і %). Додатне — ми дорожчі. */
export function priceGap(ours: number | null, theirs: number): { diff: number | null; pct: number | null; verdict: "cheaper" | "same" | "pricier" | null } {
  if (ours == null || !theirs) return { diff: null, pct: null, verdict: null };
  const diff = ours - theirs;
  return { diff, pct: Math.round((diff / theirs) * 1000) / 10, verdict: diff < 0 ? "cheaper" : diff > 0 ? "pricier" : "same" };
}

/** Перевірка адреси конкурента: лише http(s), без пробілів; ми її ніколи не відкриваємо. */
export function validOfferUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname && !/\s/.test(url.trim());
  } catch {
    return false;
  }
}
