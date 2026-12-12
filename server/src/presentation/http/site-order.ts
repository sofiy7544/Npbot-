/**
 * The order object the storefront (docs/shop.html → placeOrder) builds, and its
 * mapping to the channel-agnostic OrderInput.
 *
 * Both POST /api/orders (docs/order-api.js) and the legacy POST /api/tg/order
 * (docs/premium-patch.js → sendOrderToBackend) send `{ order: <this> }`;
 * order-api.js adds `np` with the refs the customer picked from the NP lists.
 */
import { z } from "zod";
import type { DeliveryType, PaymentType } from "@prisma/client";
import type { OrderInput } from "../../application/use-cases/orders/OrderService.js";

const money = z.coerce.number().min(0).max(10_000_000);
const str = (max: number) => z.string().trim().max(max);

const SiteItem = z
  .object({
    id: str(80).min(1),
    color: str(80).optional().nullable(),
    qty: z.coerce.number().int().min(1).max(500),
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
      method: str(30).default("np-branch"),
      firstName: str(80).min(1),
      lastName: str(80).min(1),
      city: str(120).min(1),
      locker: str(300).optional().default(""),
    }),
    payment: str(30).default("cod"),
    subtotal: money.optional(),
    discount: money.optional(),
    shippingCost: money.optional(),
    codFee: money.optional(),
    total: money.optional(),
    lang: str(8).optional(),
    comment: str(1000).optional(),
  })
  .passthrough();

export const OrderBodySchema = z.object({
  order: SiteOrderSchema,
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
  const deliveryType = DELIVERY[o.shipping.method] ?? "NP_BRANCH";
  const isCourier = deliveryType === "NP_COURIER";
  const locker = o.shipping.locker ?? "";
  const paymentType: PaymentType = o.payment === "cod" ? "COD" : "PREPAID";

  return {
    externalId: `site:${o.id}`,
    source: "SITE",
    firstName: o.shipping.firstName,
    lastName: o.shipping.lastName,
    phone: o.contact.phone,
    email: o.contact.email || null,
    deliveryType,
    cityName: o.shipping.city,
    cityRef: np.cityRef || null,
    warehouseRef: isCourier ? null : np.warehouseRef || null,
    warehouseNumber: isCourier ? null : np.warehouseNumber || locker.match(/\d+/)?.[0] || null,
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
    discount: o.discount,
    shippingCost: o.shippingCost,
    codFee: o.codFee,
    declaredSubtotal: o.subtotal ?? null,
    declaredTotal: o.total ?? null,
    comment: o.comment ?? null,
    lang: o.lang ?? null,
    raw: body,
  };
}
