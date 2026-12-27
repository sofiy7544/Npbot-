/**
 * Етап 12: магазин усередині Telegram (Mini App) — чисті функції без бази й мережі.
 *
 *  - вітрина: товари з каталогу CRM групуються в моделі (модель + об'єм), кольори — варіанти;
 *    ціни й наявність — лише з CRM, характеристики — лише з product-specs.ts (без вигаданих цифр);
 *  - тексти, які бот пише клієнту після замовлення і при зміні статусу (uk / ru / en).
 *
 * Умови оплати й доставки — з shop-rules.ts (як в Instagram).
 */
import { isThermo, safeDesc, shownOldPrice, thermoSpec } from "./product-specs.js";
import { colorLabel, titleLabel } from "./product-labels.js";
import { PREPAY_MIN, SHIP_DAYS, orderTerms, type OrderMoney } from "./shop-rules.js";

export type MiniLang = "uk" | "ru" | "en";

export function miniLang(code: string | null | undefined): MiniLang {
  const c = String(code ?? "").toLowerCase();
  if (c.startsWith("ru")) return "ru";
  if (c.startsWith("en")) return "en";
  return "uk";
}

// ── Вітрина ─────────────────────────────────────────────────

/** Товар каталогу CRM (структурно — CatalogItem з infrastructure/catalog). */
export type CatalogItem = {
  sku: string;
  name: string;
  model: string;
  volume: string;
  color: string | null;
  category: string;
  price: number;
  inStock: boolean;
  status: string;
  desc: string;
  oldPrice?: number | null;
  oldPriceVerified?: boolean;
  imageUrl?: string | null;
};

export type MiniColor = {
  sku: string;
  /** Колір, як у CRM, — іде в замовлення. */
  name: string;
  /** Колір для покупця: «Попелястий (Ash)», як на сайті. */
  label: string;
  price: number;
  oldPrice: number | null;
  inStock: boolean;
  /** Абсолютні https-адреси фото: перше — головне. Неіснуючі Mini App ховає сама. */
  images: string[];
};

export type MiniModel = {
  id: string;
  /** Назва для покупця (аксесуари — як на сайті). */
  title: string;
  /** Назва, як у CRM, — іде в замовлення. */
  orderName: string;
  /** Короткий рядок під назвою: «1180 мл · холод до 11 год». */
  subtitle: string;
  thermo: boolean;
  priceFrom: number;
  inStock: boolean;
  colors: MiniColor[];
  /** Характеристики — лише перевірені: об'єм, «скільки тримає» з product-specs, опис без чужих цифр. */
  specs: Array<{ label: string; value: string }>;
  desc: string;
};

const ML: Record<number, number> = { 40: 1180, 30: 887, 20: 591 };

function oz(volume: string): number | null {
  const m = /(\d{2})\s*oz/i.exec(volume);
  return m ? Number(m[1]) : null;
}

/** img/q40-ash-front.webp → https://сайт/img/q40-ash-front.webp (+ -back, -lid). */
export function imageSet(imageUrl: string | null | undefined, siteBase: string): string[] {
  if (!imageUrl) return [];
  let main: string;
  try {
    main = /^https?:\/\//.test(imageUrl) ? imageUrl : new URL(imageUrl.replace(/^\/+/, ""), siteBase.endsWith("/") ? siteBase : `${siteBase}/`).href;
  } catch {
    return [];
  }
  if (!/^https:\/\//.test(main)) return [];
  const out = [main];
  if (/-front\.(webp|jpe?g|png)$/i.test(main)) {
    out.push(main.replace(/-front\.(webp|jpe?g|png)$/i, "-back.$1"), main.replace(/-front\.(webp|jpe?g|png)$/i, "-lid.$1"));
  }
  return out;
}

const titleOf = (i: CatalogItem) => i.name.split(" · ")[0]!.trim() || i.name;

/** Товари CRM → моделі для Mini App. Приховані (status hidden) не показуються. */
export function groupCatalog(items: readonly CatalogItem[], siteBase: string): MiniModel[] {
  const groups = new Map<string, CatalogItem[]>();
  for (const i of items) {
    if (i.status === "hidden" || !(i.price > 0)) continue;
    const thermo = isThermo(i) && !!i.volume && i.volume !== "—";
    const key = thermo ? `${i.model}|${i.volume}` : `item|${i.sku}`;
    const g = groups.get(key) ?? [];
    g.push(i);
    groups.set(key, g);
  }
  const models: MiniModel[] = [];
  for (const [key, g] of groups) {
    const first = g[0]!;
    const thermo = !key.startsWith("item|");
    const colors = g
      .map((i) => ({
        sku: i.sku,
        name: i.color || titleOf(i),
        label: i.color ? colorLabel(i.color) : titleLabel(titleOf(i)),
        price: i.price,
        oldPrice: shownOldPrice({ price: i.price, oldPrice: i.oldPrice ?? null, oldPriceVerified: i.oldPriceVerified ?? false }),
        inStock: i.inStock,
        images: imageSet(i.imageUrl, siteBase),
      }))
      .sort((a, b) => Number(b.inStock) - Number(a.inStock) || a.name.localeCompare(b.name));
    const o = oz(first.volume);
    const spec = thermoSpec(first);
    const specs: Array<{ label: string; value: string }> = [];
    if (o && ML[o]) specs.push({ label: "Обʼєм", value: `${ML[o]} мл (${o} oz)` });
    if (spec) {
      specs.push({ label: "Тримає холод", value: `до ${spec.cold} годин` });
      specs.push({ label: "Тримає тепло", value: `до ${spec.warm} годин` });
    }
    const sub = [o && ML[o] ? `${ML[o]} мл` : "", spec ? `холод до ${spec.cold} год` : ""].filter(Boolean).join(" · ");
    const prefix = first.sku.split("-")[0] || first.sku;
    models.push({
      id: thermo ? `${prefix}-${o ?? "x"}`.replace(/[^a-z0-9-]/gi, "").toLowerCase() : first.sku,
      title: titleLabel(titleOf(first)),
      orderName: titleOf(first),
      subtitle: sub || first.category || "",
      thermo,
      priceFrom: Math.min(...colors.map((c) => c.price)),
      inStock: colors.some((c) => c.inStock),
      colors,
      specs,
      desc: safeDesc({ ...first, desc: first.desc }),
    });
  }
  // Термопосуд — першим, далі моделі з більшою кількістю кольорів у наявності; аксесуари — в кінці.
  return models.sort(
    (a, b) =>
      Number(b.thermo) - Number(a.thermo) ||
      Number(b.inStock) - Number(a.inStock) ||
      b.colors.filter((c) => c.inStock).length - a.colors.filter((c) => c.inStock).length ||
      a.priceFrom - b.priceFrom,
  );
}

// ── Повідомлення клієнту ────────────────────────────────────

const LOCALE: Record<MiniLang, string> = { uk: "uk-UA", ru: "ru-UA", en: "en-GB" };
const uah = (n: number, l: MiniLang) => `${Math.round(n).toLocaleString(LOCALE[l]).replace(/ /g, " ")} ₴`;

export type ConfirmOrder = OrderMoney & {
  number: string;
  cityName: string;
  warehouseText: string | null;
  warehouseNumber: string | null;
  courierAddress: string | null;
  deliveryType: string;
  items: Array<{ name: string; color: string | null; qty: number; unitPrice: number }>;
};

function itemLine(it: ConfirmOrder["items"][number], l: MiniLang): string {
  const name = it.color && !it.name.includes(it.color) ? `${it.name} · ${it.color}` : it.name;
  return `• ${name} × ${it.qty} — ${uah(it.unitPrice * it.qty, l)}`;
}

function deliveryLine(o: ConfirmOrder, l: MiniLang): string {
  const where =
    o.deliveryType === "NP_COURIER"
      ? o.courierAddress || ""
      : o.warehouseText || (o.warehouseNumber ? `№${o.warehouseNumber}` : "");
  const head = { uk: "🚚 Нова Пошта", ru: "🚚 Новая Почта", en: "🚚 Nova Poshta" }[l];
  return `${head}: ${[o.cityName, where].filter(Boolean).join(", ")}`;
}

/**
 * Номер замовлення для КЛІЄНТА: «№1013» замість службового «SB-1013» (його бачать лише менеджери в CRM).
 * Пошук у CRM за «1013» знаходить те саме замовлення.
 */
export function customerOrderNo(number: string): string {
  const digits = /(\d+)\s*$/.exec(String(number ?? ""))?.[1];
  return digits ? `№${digits}` : String(number ?? "");
}

/** Підтвердження після замовлення в Mini App (без посилання на оплату — воно окремим повідомленням; реквізити ФОП бот не надсилає). */
export function miniAppConfirmation(o: ConfirmOrder, l: MiniLang): string {
  const t = orderTerms(o);
  const lines: string[] = [];
  lines.push(
    { uk: `Дякуємо! Ваше замовлення ${customerOrderNo(o.number)} прийнято 🤍`, ru: `Спасибо! Ваш заказ ${customerOrderNo(o.number)} принят 🤍`, en: `Thank you! Your order ${customerOrderNo(o.number)} is placed 🤍` }[l],
    "",
    ...o.items.map((it) => itemLine(it, l)),
    { uk: `Разом: ${uah(t.toPay, l)}`, ru: `Итого: ${uah(t.toPay, l)}`, en: `Total: ${uah(t.toPay, l)}` }[l],
    "",
    deliveryLine(o, l),
    { uk: "Доставку оплачуєте Новій Пошті за її тарифами.", ru: "Доставку оплачиваете Новой Почте по её тарифам.", en: "Delivery is paid to Nova Poshta at its rates." }[l],
  );
  if (o.paymentType === "COD") {
    lines.push(
      {
        uk: `💳 Накладений платіж: передоплата ${uah(t.prepay || PREPAY_MIN, l)} карткою онлайн, решту ${uah(t.cod, l)} — на пошті (НП бере за наложку ~${uah(t.npFee, l)}).`,
        ru: `💳 Наложенный платёж: предоплата ${uah(t.prepay || PREPAY_MIN, l)} картой онлайн, остаток ${uah(t.cod, l)} — на почте (НП берёт за наложку ~${uah(t.npFee, l)}).`,
        en: `💳 Cash on delivery: ${uah(t.prepay || PREPAY_MIN, l)} prepayment by card online, the remaining ${uah(t.cod, l)} at the post office (Nova Poshta charges ~${uah(t.npFee, l)} for COD).`,
      }[l],
    );
  } else {
    lines.push(
      {
        uk: `💳 Повна оплата ${uah(t.toPay, l)} карткою онлайн — без комісії.`,
        ru: `💳 Полная оплата ${uah(t.toPay, l)} картой онлайн — без комиссии.`,
        en: `💳 Full payment of ${uah(t.toPay, l)} by card online — no fees.`,
      }[l],
    );
  }
  lines.push(
    { uk: `Відправка з Одеси ${SHIP_DAYS} 🇺🇦📦`, ru: "Отправка из Одессы 1–2 дня 🇺🇦📦", en: "Ships from Odesa in 1–2 days 🇺🇦📦" }[l],
  );
  return lines.join("\n");
}

/**
 * Скільки ще сплатити зараз (карткою онлайн): наложка — передоплата, повна оплата — уся сума; мінус те, що вже сплачено.
 * Аудит 19.12.2026: раніше вже внесене (prepaidAmount) не віднімалось — повторне посилання було на всю суму.
 * 0 — нічого не треба (оплачено або передоплату вже внесено).
 */
export function amountDueNow(o: OrderMoney): number {
  if (o.isPaid) return 0;
  const paid = Math.max(0, o.prepaidAmount);
  if (o.paymentType === "COD") {
    // Старі замовлення без prepayRequired — 200 ₴, але не більше суми товарів.
    const goods = Math.max(0, o.total - o.shippingCost);
    const prepay = o.prepayRequired > 0 ? o.prepayRequired : Math.min(PREPAY_MIN, goods);
    return Math.max(0, prepay - paid);
  }
  return Math.max(0, orderTerms(o).toPay - paid);
}

export type StatusKind = "confirmed" | "shipped" | "delivered";

export function statusKind(status: string): StatusKind | null {
  if (status === "CONFIRMED") return "confirmed";
  if (status === "SHIPPED") return "shipped";
  if (status === "DELIVERED") return "delivered";
  return null;
}

/** Повідомлення клієнту при зміні статусу. ttn — лише справжній номер (у тестовому режимі НП — null). */
export function statusMessage(kind: StatusKind, number: string, ttn: string | null, l: MiniLang): string {
  const no = customerOrderNo(number);
  if (kind === "confirmed") {
    return {
      uk: `✅ Ваше замовлення ${no} підтверджено. Відправимо з Одеси протягом 1–2 днів 🇺🇦📦`,
      ru: `✅ Ваш заказ ${no} подтверждён. Отправим из Одессы в течение 1–2 дней 🇺🇦📦`,
      en: `✅ Your order ${no} is confirmed. We will ship it from Odesa within 1–2 days 🇺🇦📦`,
    }[l];
  }
  if (kind === "shipped") {
    const head = { uk: `📦 Ваше замовлення ${no} відправлено Новою Поштою.`, ru: `📦 Ваш заказ ${no} отправлен Новой Почтой.`, en: `📦 Your order ${no} has been shipped with Nova Poshta.` }[l];
    if (!ttn) return head;
    return `${head}\n${{ uk: "ТТН", ru: "ТТН", en: "Tracking number" }[l]}: ${ttn}\n${
      { uk: "Відстежити можна в застосунку Нової Пошти за цим номером.", ru: "Отследить можно в приложении Новой Почты по этому номеру.", en: "You can track it in the Nova Poshta app with this number." }[l]
    }`;
  }
  return {
    uk: `🤍 Ваше замовлення ${no} отримано. Дякуємо, що обрали StanSmay! Якщо будуть питання — просто напишіть сюди.`,
    ru: `🤍 Ваш заказ ${no} получен. Спасибо, что выбрали StanSmay! Если будут вопросы — просто напишите сюда.`,
    en: `🤍 Your order ${no} has been delivered. Thank you for choosing StanSmay! Any questions — just write here.`,
  }[l];
}

/** Підпис кнопки, що відкриває магазин. */
export const SHOP_BUTTON: Record<MiniLang, string> = { uk: "🛍 Відкрити магазин", ru: "🛍 Открыть магазин", en: "🛍 Open the shop" };
/** Кнопка меню бота (поруч із полем вводу). */
export const MENU_BUTTON = "🛍 Магазин";

/** Адреса Mini App: PUBLIC_URL + /tg/ — лише https (Telegram інакше не відкриє). "" — недоступно. */
export function miniAppUrl(publicUrl: string): string {
  const base = String(publicUrl ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[^\s/]+/.test(base) ? `${base}/tg/` : "";
}
