// Знеособлено: телефони клієнтів замінено вигаданими — той самий код оператора, абонентський номер
// 000-00-01, 000-00-02 … (таких номерів немає); імена й прізвища — вигадані тієї ж довжини з тим самим закінченням.
/**
 * Тіла POST /api/orders у тому вигляді, як їх будує сайт (зняті з коду, етап 7):
 *  - docs/app.js placeOrder() → docs/order-api.js buildBody(): оформлення в магазині, звичайне й «Передзвонити»;
 *  - docs/go/assets/landing.js buildBody(): лендинг /go/, звичайне й «Передзвонити».
 * Якщо сайт змінить формат — оновіть ці зразки (і подивіться, чи сервер їх приймає: npm run test:stage7).
 */
const now = "2026-12-13T09:00:00.000Z";

/** docs/order-api.js: «Передзвонити» з кошика (mode + shipping.method = callback, порожні прізвище й місто). */
export const checkoutCallback = () => ({
  order: {
    id: `SSM-${Date.now().toString(36).toUpperCase()}-CB01`,
    createdAt: now,
    items: [{ id: "q40-rose", siteId: "quencher-40", colorKey: "rose", qty: 1, color: "Rose", name: "Stanley Quencher H2.0 FlowState", price: 1890, volume: "1.18 л" }],
    contact: { email: null, phone: "+380671112233" },
    shipping: { method: "callback", firstName: "Годія", lastName: "", city: "", locker: "" },
    payment: "cod",
    subtotal: 1890, discount: 0, shippingCost: 0, codFee: 0, total: 1890,
    lang: "uk",
    mode: "callback",
    utm: { utm_source: "instagram", utm_medium: "bio", utm_campaign: "winter" },
    source: "l.instagram.com",
    landing: "/shop.html",
  },
  website: "",
});

/** docs/order-api.js: звичайне замовлення з кошика (оплата карткою, НП з довідника), без utm — за реферером. */
export const checkoutOrder = () => ({
  order: {
    id: `SSM-${Date.now().toString(36).toUpperCase()}-OR01`,
    createdAt: now,
    items: [{ id: "q40-rose", siteId: "quencher-40", colorKey: "rose", qty: 2, color: "Rose", name: "Stanley Quencher H2.0 FlowState", price: 1890 }],
    contact: { email: null, phone: "+380670000059" },
    shipping: { method: "np-branch", firstName: "Амбрій", lastName: "Вутхник", city: "Київ", locker: "Відділення №12: вул. Хрещатик, 1" },
    payment: "card",
    subtotal: 3780, discount: 0, shippingCost: 0, codFee: 0, total: 3780,
    lang: "uk",
    source: "Facebook",
    landing: "/",
  },
  np: { cityRef: "8d5a980d-391c-11dd-90d9-001a92567626", warehouseRef: "1ec09d88-e1c2-11e3-8c4a-0050568002cf", warehouseNumber: "12", warehouseText: "Відділення №12: вул. Хрещатик, 1" },
  website: "",
});

/** docs/go/assets/landing.js: «Передзвонити» (без міста) — заглушки прізвища й міста, utm з fbclid. */
export const landingCallback = () => ({
  order: {
    id: `GO-${Date.now().toString(36)}-cb`,
    createdAt: now,
    mode: "callback",
    items: [{ id: "stanley-quencher-30", siteId: "quencher-30", colorKey: "cream", color: "Cream", name: "Quencher 30oz", qty: 1, price: 1490 }],
    contact: { phone: "+380500000057" },
    shipping: { method: "callback", firstName: "Олена", lastName: "—", city: "Уточнити під час дзвінка", locker: "" },
    payment: "cod",
    subtotal: 1490, shippingCost: 80, codFee: 20, total: 1590,
    lang: "uk",
    comment: "Лендинг /go/ (?model=quencher-30) · Джерело: Facebook/Instagram · Зворотний дзвінок: доставку уточнити",
    source: "Facebook/Instagram",
    utm: { fbclid: "IwAR0test" },
    landing: "go",
  },
  website: "",
});

/** docs/go/assets/landing.js: з доставкою (np-branch), utm_source=tiktok. */
export const landingOrder = () => ({
  order: {
    id: `GO-${Date.now().toString(36)}-or`,
    createdAt: now,
    mode: "order",
    items: [{ id: "q40-rose", siteId: "quencher-40", colorKey: "rose", color: "Rose", name: "Quencher 40oz", qty: 1, price: 1890 }],
    contact: { phone: "+380500000058" },
    shipping: { method: "np-branch", firstName: "Хабас", lastName: "Хехко", city: "Львів", locker: "Відділення №3" },
    payment: "cod",
    subtotal: 1890, shippingCost: 80, codFee: 20, total: 1990,
    lang: "uk",
    comment: "Лендинг /go/ (?model=quencher-40) · Джерело: TikTok · utm_source=tiktok, utm_campaign=promo · Доставку вказано покупцем",
    source: "TikTok",
    utm: { utm_source: "tiktok", utm_campaign: "promo" },
    landing: "go",
  },
  website: "",
});
