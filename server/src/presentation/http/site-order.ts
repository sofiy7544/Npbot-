/**
 * The order object the storefront builds (docs/app.js → placeOrder, sent by docs/order-api.js;
 * the landing docs/go/assets/landing.js sends the same shape), and its mapping to the
 * channel-agnostic OrderInput.
 *
 * POST /api/orders receives `{ order: <this>, np?, website? }`; `np` carries the refs the
 * customer picked from the NP lists. The legacy POST /api/tg/order accepts the same body
 * (no current site page calls it — kept for old cached pages).
 * Schemas are `.passthrough()` (unknown fields are kept but not used; the raw body is only
 * stored in Order.rawPayload, never read back) — an exception to the `.strict()` rule in server/CLAUDE.md.
 */
import { z } from "zod";
import type { DeliveryType, OrderSource, PaymentType } from "@prisma/client";
import type { OrderInput } from "../../application/use-cases/orders/OrderService.js";
import { warehouseNumberFromText } from "../../domain/np-warehouses.js";
import { codFee, shippingCost } from "../../domain/shop-rules.js";

const money = z.coerce.number().min(0).max(10_000_000);
const str = (max: number) => z.string().trim().max(max);

const SiteItem = z
  .object({
    id: str(80).min(1),
    color: str(80).optional().nullable(),
    // Аудит 18.12.2026: кошик сайту дає максимум 50 шт. на позицію — більше не приймаємо (раніше 500).
    qty: z.coerce.number().int().min(1).max(50),
    name: str(200).optional(),
    volume: str(40).optional(),
    price: money.optional(),
  })
  .passthrough();

export const SiteOrderSchema = z
  .object({
    id: str(64).min(3),
    createdAt: z.string().max(40).optional(),
    items: z.array(SiteItem).min(1).max(50),
    contact: z.object({
      email: str(200).optional().nullable(),
      phone: str(30).min(5),
    }),
    shipping: z.object({
      /** np-branch | np-locker | np-courier | callback (етап 7: лендинг /go/ без доставки). */
      method: str(30).default("np-branch"),
      firstName: str(80).min(1),
      // Обов'язкові для звичайного замовлення (перевірка нижче); для «Передзвонити» — ні.
      lastName: str(80).optional().default(""),
      city: str(120).optional().default(""),
      locker: str(300).optional().default(""),
    }),
    /** Етап 7 (лендинг /go/): "callback" — лише ім'я й телефон, доставку уточнить менеджер. */
    mode: z.enum(["order", "callback"]).optional(),
    /** Назва джерела від сайту: "instagram", "Instagram", "Facebook/Instagram", "TikTok"… */
    source: str(80).optional().nullable(),
    /** utm з адреси сторінки: { utm_source, utm_medium, utm_campaign, … } або { source, medium, campaign }. */
    utm: z.record(z.string().max(40), z.string().max(300)).optional().nullable(),
    /** Сторінка, з якої замовили: "go" або "/go/". */
    landing: str(300).optional().nullable(),
    payment: str(30).default("cod"),
    subtotal: money.optional(),
    discount: money.optional(),
    shippingCost: money.optional(),
    codFee: money.optional(),
    total: money.optional(),
    lang: str(8).optional(),
    comment: str(1000).optional(),
  })
  .passthrough()
  .superRefine((o, ctx) => {
    if (isCallbackOrder(o)) return;
    if (!o.shipping.lastName) ctx.addIssue({ code: "custom", path: ["shipping", "lastName"], message: "Required" });
    if (!o.shipping.city) ctx.addIssue({ code: "custom", path: ["shipping", "city"], message: "Required" });
  });

/** «Передзвонити»: order.mode або shipping.method = "callback". */
export function isCallbackOrder(o: { mode?: string; shipping: { method?: string } }): boolean {
  return o.mode === "callback" || o.shipping.method === "callback";
}

/** Етап 7: звідки прийшов покупець (сайт дописує з адреси сторінки). Усе необов'язкове. */
const Attribution = {
  utm_source: str(100).optional(),
  utm_medium: str(100).optional(),
  utm_campaign: str(200).optional(),
  /** Шлях сторінки, з якої оформили замовлення, напр. "/go/". */
  landing: str(300).optional(),
};

export const OrderBodySchema = z.object({
  order: SiteOrderSchema,
  ...Attribution,
  np: z
    .object({
      cityRef: str(64).optional(),
      warehouseRef: str(64).optional(),
      warehouseNumber: str(16).optional(),
      warehouseText: str(300).optional(),
    })
    .optional(),
  /** Honeypot: справжній покупець це поле не бачить і не заповнює. */
  website: z.string().max(200).optional(),
});

export type OrderBody = z.infer<typeof OrderBodySchema>;

/** utm_source → джерело замовлення. Невідоме або порожнє — SITE. */
const UTM_SOURCE: Record<string, OrderSource> = {
  instagram: "INSTAGRAM",
  ig: "INSTAGRAM",
  facebook: "FACEBOOK",
  fb: "FACEBOOK",
  threads: "THREADS",
  telegram: "TELEGRAM",
  tg: "TELEGRAM",
  tiktok: "TIKTOK",
};
export function sourceFromUtm(utmSource: string | null | undefined): OrderSource {
  const k = String(utmSource ?? "").trim().toLowerCase();
  return UTM_SOURCE[k] ?? "SITE";
}

/** Назва джерела від сайту ("Instagram", "Facebook/Instagram", "threads.com") → OrderSource або null. */
export function sourceFromLabel(label: string | null | undefined): OrderSource | null {
  const k = String(label ?? "").trim().toLowerCase();
  if (!k) return null;
  if (UTM_SOURCE[k]) return UTM_SOURCE[k]!;
  if (/^facebook\/instagram$/.test(k)) return "FACEBOOK"; // fbclid — реклама Meta
  if (/threads/.test(k)) return "THREADS";
  if (/instagram/.test(k)) return "INSTAGRAM";
  if (/facebook|fb\.me/.test(k)) return "FACEBOOK";
  if (/tiktok/.test(k)) return "TIKTOK";
  if (/telegram|t\.me/.test(k)) return "TELEGRAM";
  return null;
}

type AttributionIn = { utm_source?: string; utm_medium?: string; utm_campaign?: string; landing?: string };
const UTM_KEYS = ["source", "medium", "campaign", "content", "term"] as const;

/**
 * Звідки замовлення. Пріоритет utm: верхній рівень тіла → order.utm ({utm_source} або {source}) →
 * order.utm_source. Джерело: utm_source, а без нього — назва від сайту (order.source), інакше SITE.
 * utm зберігається як { source, medium, campaign, content?, term? } (лише задані).
 */
export function attribution(body: AttributionIn, order: Record<string, unknown>): { source: OrderSource; utm: Record<string, string> | null; landing: string | null } {
  const nested = (order.utm && typeof order.utm === "object" ? order.utm : {}) as Record<string, unknown>;
  const val = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, 300) : "");
  const utm: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const v = val((body as Record<string, unknown>)[`utm_${k}`]) || val(nested[`utm_${k}`]) || val(nested[k]) || val(order[`utm_${k}`]);
    if (v) utm[k] = v;
  }
  for (const k of ["fbclid", "ttclid"]) if (val(nested[k])) utm[k] = val(nested[k]).slice(0, 120);
  const rawLanding = val(body.landing) || val(order.landing);
  const landing = rawLanding ? (rawLanding.startsWith("/") || /^https?:/.test(rawLanding) ? rawLanding : `/${rawLanding.replace(/^\/+|\/+$/g, "")}/`) : null;
  const source = utm.source ? sourceFromUtm(utm.source) : sourceFromLabel(val(order.source)) ?? "SITE";
  return { source, utm: Object.keys(utm).length ? utm : null, landing };
}

/** Позначки «уточнити», які лендинг ставив до появи режиму callback. */
const PLACEHOLDER = /^(—|-|–|уточн|уточнить|уточнити)/i;



const DELIVERY: Record<string, DeliveryType> = {
  "np-branch": "NP_BRANCH",
  "np-locker": "NP_POSTOMAT",
  "np-courier": "NP_COURIER",
};

/** "Quencher 30oz" + "30oz" → без повтору об'єму. */
function itemName(name: string, volume?: string): string {
  if (!volume || name.toLowerCase().includes(volume.toLowerCase())) return name;
  return `${name} ${volume}`;
}

export function siteOrderToInput(body: OrderBody): OrderInput {
  const o = body.order;
  const np = body.np ?? {};
  const callback = isCallbackOrder(o);
  const deliveryType = DELIVERY[o.shipping.method] ?? "NP_BRANCH";
  const isCourier = deliveryType === "NP_COURIER";
  const locker = callback ? "" : o.shipping.locker ?? "";
  const paymentType: PaymentType = o.payment === "cod" ? "COD" : "PREPAID";
  const a = attribution(body, o as Record<string, unknown>);
  const clean = (v: string | undefined) => (v && !PLACEHOLDER.test(v.trim()) ? v.trim() : "");

  if (callback) {
    // «Передзвонити»: без НП-доставки, менеджер уточнює місто й відділення по телефону.
    return {
      externalId: `site:${o.id}`,
      source: a.source,
      utm: a.utm,
      landing: a.landing,
      callback: true,
      firstName: o.shipping.firstName,
      lastName: clean(o.shipping.lastName),
      phone: o.contact.phone,
      email: o.contact.email || null,
      deliveryType: "NP_BRANCH",
      cityName: clean(o.shipping.city),
      cityRef: null,
      warehouseRef: null,
      warehouseNumber: null,
      warehouseText: "уточнить менеджер",
      courierAddress: null,
      paymentType,
      paymentMethod: o.payment,
      items: o.items.map((it) => ({
        sku: it.id,
        name: itemName(it.name ?? it.id, it.volume),
        color: it.color ?? null,
        qty: it.qty,
        unitPrice: Math.round(it.price ?? 0),
      })),
      discount: 0, // аудит 18.12.2026: знижку від клієнта не беремо (див. нижче)
      // Доставка ще невідома — сума без неї; менеджер допише після дзвінка.
      shippingCost: 0,
      codFee: 0,
      declaredSubtotal: o.subtotal ?? null,
      declaredTotal: null,
      comment: o.comment ?? null,
      lang: o.lang ?? null,
      raw: body,
    };
  }

  return {
    externalId: `site:${o.id}`,
    source: a.source,
    utm: a.utm,
    landing: a.landing,
    firstName: o.shipping.firstName,
    lastName: o.shipping.lastName,
    phone: o.contact.phone,
    email: o.contact.email || null,
    deliveryType,
    cityName: o.shipping.city,
    cityRef: np.cityRef || null,
    warehouseRef: isCourier ? null : np.warehouseRef || null,
    warehouseNumber: isCourier ? null : np.warehouseNumber || warehouseNumberFromText(locker),
    warehouseText: isCourier ? null : np.warehouseText || locker || null,
    courierAddress: isCourier ? locker || null : null,
    paymentType,
    paymentMethod: o.payment,
    items: o.items.map((it) => ({
      sku: it.id,
      name: itemName(it.name ?? it.id, it.volume),
      color: it.color ?? null,
      qty: it.qty,
      unitPrice: Math.round(it.price ?? 0),
    })),
    // Аудит 18.12.2026: знижку з тіла запиту НЕ беремо — сайт і Mini App завжди шлють 0, а підставлена
    // «знижка» давала замовлення за 1 грн (і посилання Mono / наложку на цю суму). Якщо колись з'являться
    // промокоди — рахувати їх на сервері. Розбіжність із «Разом» клієнта ловить total_mismatch.
    discount: 0,
    // Етап 10 (умови як в Instagram): доставка — за тарифами НП, комісію наложки бере НП з отримувача;
    // у суму замовлення вони не входять. Старі версії сайту ще шлють 80 / 20 — не беремо їх у суму,
    // а для перевірки розбіжності віднімаємо від їхнього «Разом».
    shippingCost: shippingCost(deliveryType, 0),
    codFee: codFee(paymentType),
    declaredSubtotal: o.subtotal ?? null,
    declaredTotal: o.total == null ? null : Math.max(0, o.total - (o.shippingCost ?? 0) - (o.codFee ?? 0)),
    comment: o.comment ?? null,
    lang: o.lang ?? null,
    raw: body,
  };
}
