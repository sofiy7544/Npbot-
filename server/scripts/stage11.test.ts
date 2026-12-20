/**
 * Етап 11 — CRM у стилі iOS (Apple HIG): нижня панель вкладок на телефоні, бічна панель на комп'ютері,
 * «Ще», аркуші (bottom sheet / права панель), сегментовані перемикачі, авто / світла / темна тема, мови uk/ru/en,
 * і головне — демо-цифри реклами ніколи не видаються за справжні.
 *
 *  1. Розмітка й стилі (без браузера): панель вкладок із бейджами й safe-area, «Ще», бічна панель з ролями,
 *     мова на екрані входу, темна тема за системою, prefers-reduced-motion, видимий фокус, 44 px.
 *  2. i18n.js у vm: лише теми light/dark, «Stanley» → «Темна» (локально й з сервера), перемикачі синхронізуються,
 *     кожен напис index.html і нові фрази етапу 11 мають переклад ru/en.
 *  3. Сервер: без рекламного акаунта — adsConnected=false, adsToday=null, ROAS/ціна замовлення = null,
 *     демо-рядки витрат не потрапляють в «Огляд» / «Аналітику» і прибираються знімком; у продакшені демо немає взагалі;
 *     фільтр «Чек отримано — перевірити» і лічильник у «Потрібна дія».
 *  4. Браузер (Playwright, якщо встановлений): iPhone 14 і 1440×900 — панель вкладок, «Ще», аркуші, тема, мова,
 *     «Реклама не підключена», без помилок у консолі.
 *
 * Реальні Telegram / Нова Пошта / Meta НЕ викликаються.
 * УВАГА: очищає тестові записи (S11-*, рядки AdSpendDaily) у тестовій базі.
 *   npm run test:stage11
 */
import "./stage11.env.js"; // має бути першим
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { buildContainer } from "../src/main.container.js";
import { buildHttpServer } from "../src/presentation/http/server.js";
import { LiveTokens } from "../src/presentation/http/live-routes.js";
import { closePrisma } from "../src/infrastructure/persistence/prisma.js";
import { closeRedis } from "../src/infrastructure/redis/redis.js";
import { AdsService, DEMO_ACCOUNT } from "../src/application/use-cases/marketing/AdsService.js";
import { MetaGraphClient } from "../src/infrastructure/meta/MetaGraphClient.js";
import { kyivDate } from "../src/shared/kyiv-time.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`✅ ${label}`);
  } else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? `\n   ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

const ROOT = resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(resolve(ROOT, "public/crm", p), "utf8");
const OWNER = process.env.ADMIN_API_TOKEN!;

// ── 1. Розмітка й стилі ───────────────────────────────────────
function staticChecks() {
  console.log("\n— Розмітка й стилі");
  const html = read("index.html");
  const css = read("app.css");
  const js = read("app.js");

  const tabbar = /<nav[^>]*id="tabbar"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
  const tabs = [...tabbar.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]);
  assert(tabs.join(",") === "overview,orders,dialogs,customers,more", "панель вкладок: Огляд, Замовлення, Діалоги, Клієнти, Ще", tabs);
  assert(/data-badge="orders"/.test(tabbar) && /data-badge="dialogs"/.test(tabbar), "бейджі на «Замовленнях» і «Діалогах»");
  assert(/<svg class="ico"><use href="#i-/.test(tabbar) && /<symbol id="i-overview"/.test(html), "лінійні SVG-іконки в навігації");
  assert(/viewport-fit=cover/.test(html) && /env\(safe-area-inset-bottom/.test(css), "safe-area: viewport-fit=cover + env(safe-area-inset-bottom)");

  const sidebar = /<nav[^>]*id="sidebar"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
  for (const [tab, label] of [["overview", "Огляд"], ["orders", "Замовлення"], ["dialogs", "Діалоги"], ["customers", "Клієнти"], ["products", "Товари"], ["marketing", "Маркетинг"], ["schema", "Схема"]]) {
    assert(new RegExp(`data-tab="${tab}"`).test(sidebar) && sidebar.includes(label), `бічна панель: ${label}`);
  }
  assert(/data-tab="products" data-sub="stock"/.test(sidebar), "бічна панель: Склад");
  for (const tab of ["analytics", "settings"]) {
    assert(new RegExp(`<button[^>]*data-tab="${tab}"[^>]*data-owner`).test(sidebar), `«${tab}» — лише власник (data-owner)`);
  }
  assert(/data-sub="media"[^>]*data-owner|data-owner[^>]*data-sub="media"/.test(sidebar), "«Медіа» — лише власник");
  assert(/@media \(min-width: 768px\)[\s\S]*?\.tabbar \{ display: none; \}/.test(css), "≥ 768 px: бічна панель замість панелі вкладок");

  const login = /<section[^>]*id="login"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert(/StanSmay CRM/.test(login.replace(/<[^>]+>/g, "")) && /data-pref-seg="lang"/.test(login), "вхід: великий заголовок StanSmay CRM і вибір мови");
  assert(["uk", "ru", "en"].every((l) => login.includes(`data-pref-val="${l}"`)), "мова на екрані входу: UA / RU / EN");
  assert(!/<select[^>]*data-pref=/.test(html), "старі списки мови/теми в шапці прибрано");

  assert(/prefers-color-scheme: dark/.test(css) && /:root\[data-theme="dark"\]/.test(css), "темна тема: за системою (Авто) і вручну");
  assert(!/data-theme="stanley"|stanley/i.test(css.replace(/stansmay/gi, "")), "тема «Stanley» прибрана зі стилів");
  assert(/--primary:\s*#1B6B4A/i.test(css) && /--accent:\s*var\(--primary\)/.test(css), "один фірмовий колір StanSmay #1B6B4A (--accent = --primary)");
  assert(/prefers-reduced-motion: reduce/.test(css), "prefers-reduced-motion");
  assert(/:focus-visible/.test(css), "видимий фокус клавіатури");
  assert(/min-height: 44px/.test(css), "цілі дотику ≥ 44 px");
  assert(/font-size: 34px/.test(css) && /font-size: 17px/.test(css), "34 px великі заголовки, 17 px текст");
  assert(/-apple-system/.test(css), "системний шрифт");

  for (const item of ["Товари", "Склад", "Маркетинг", "Аналітика", "Медіа", "Схема", "Налаштування", "Вийти"]) {
    assert(new RegExp(`function renderMore\\(\\)[\\s\\S]*?${item}`).test(js), `«Ще»: ${item}`);
  }
  assert(/data-pref-val="">Авто<\/button><button type="button" data-pref-val="light">Світла<\/button><button type="button" data-pref-val="dark">Темна/.test(js), "Оформлення: Авто / Світла / Темна");
  for (const g of ["Команда", "Інтеграції", "Реквізити ФОП", "Автопілот", "Threads", "Мова", "Оформлення"]) {
    assert(js.includes(`"${g}"`), `Налаштування: група «${g}»`);
  }
  assert(/data-qa="' \+ na\.act/.test(js) && /data-qa="cancel"/.test(js) && /srow__acts--lead/.test(js) && /srow__acts--trail/.test(js), "жести рядка замовлення: праворуч — наступна дія, ліворуч — «Скасувати»");
  assert(/srow__qa/.test(js) && /data-act="shipped"/.test(js), "кнопки замість жестів + «Позначити відправленим»");
  assert(["Товари", "Оплата", "Доставка", "Клієнт", "Історія"].every((g) => js.includes(`group("${g}"`)), "картка замовлення: Товари, Оплата, Доставка, Клієнт, Історія");
  assert(/sheet__foot" data-write><button class="btn btn--primary btn--lg" data-act="' \+ na\.act/.test(js), "головна дія закріплена внизу аркуша");
  assert(/suggest suggest--handoff/.test(js) && /data-hdraft-send>Надіслати/.test(js) && /data-hdraft-use>Змінити/.test(js), "чернетка ШІ — пропозиція над полем: Надіслати / Змінити");
  assert(/IntersectionObserver/.test(js) && /Показати ще/.test(js), "клієнти: догрузка сторінками (≈580 клієнтів)");
  assert(/stepper\("stockQty"/.test(js) && /"Стара ціна перевірена"/.test(js), "товар: крокомір залишку й перемикачі");
  assert(!/!ads\.demo/.test(js) && !/\(демо\)/.test(js), "жодних демо-цифр реклами в інтерфейсі");
  assert((js.match(/Реклама не підключена/g) || []).length >= 3, "«Реклама не підключена» — Огляд, Маркетинг, Аналітика");
  assert(/demoAllowed: config\.NODE_ENV !== "production"/.test(readFileSync(resolve(ROOT, "src/main.container.ts"), "utf8")), "у продакшені демо-реклама вимкнена (demoAllowed)");
}

// ── 2. i18n.js ───────────────────────────────────────────────
type I18n = {
  themes: string[];
  dict: Record<string, Record<string, string>>;
  tr: (s: string) => string | null;
  applyPrefs: (p: Record<string, unknown>, persist?: boolean) => void;
  theme: () => string | null;
  lang: () => string;
  sync: () => void;
};
function loadI18n(stored: Record<string, string>) {
  const store = { ...stored };
  const ctx: Record<string, unknown> = {
    localStorage: { getItem: (k: string) => (k in store ? store[k] : null), setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
  };
  ctx.window = ctx;
  vm.runInNewContext(read("i18n.js"), vm.createContext(ctx));
  return { I: ctx.CRM_I18N as I18n, store, ctx };
}
function i18nChecks() {
  console.log("\n— Мови й оформлення");
  const { I } = loadI18n({});
  assert(I.themes.join(",") === "light,dark", "лише дві теми + «Авто» (null)", I.themes);

  const old = loadI18n({ stanley_crm_theme: "stanley" });
  assert(old.I.theme() === "dark" && old.store.stanley_crm_theme === "dark", "збережена «Stanley» → «Темна» (міграція в localStorage)", old.store);
  old.I.applyPrefs({ theme: "stanley" });
  assert(old.I.theme() === "dark", "з сервера prefs.theme=stanley → «Темна»");
  old.I.applyPrefs({ theme: null }, true);
  assert(old.I.theme() === null && !("stanley_crm_theme" in old.store), "«Авто» — без примусової теми");

  // Перемикачі [data-pref-seg] синхронізуються з вибором.
  const mkBtn = (v: string) => { const cls = new Set<string>(); const attrs: Record<string, string> = { "data-pref-val": v }; return { cls, attrs, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, x: string) => { attrs[k] = x; }, classList: { toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c)) } }; };
  const segs = [["lang", ["uk", "ru", "en"]], ["theme", ["", "light", "dark"]]].map(([kind, vals]) => {
    const btns = (vals as string[]).map(mkBtn);
    return { kind, btns, getAttribute: () => kind, querySelectorAll: () => btns };
  });
  old.ctx.document = { documentElement: { lang: "", setAttribute: () => {}, removeAttribute: () => {} }, body: null, querySelectorAll: (sel: string) => (sel === "[data-pref-seg]" ? segs : []) };
  old.I.applyPrefs({ lang: "ru", theme: "light" }, true);
  old.I.sync();
  const on = (k: string) => segs.find((s) => s.kind === k)!.btns.filter((b) => b.cls.has("is-active")).map((b) => b.attrs["data-pref-val"]);
  assert(on("lang").join() === "ru" && on("theme").join() === "light", "сегменти «Мова» й «Тема» показують вибір", { lang: on("lang"), theme: on("theme") });
  assert(segs[0]!.btns[1]!.attrs["aria-pressed"] === "true" && segs[0]!.btns[0]!.attrs["aria-pressed"] === "false", "aria-pressed для екранних читалок");

  // Кожен напис index.html має переклад ru/en.
  const html = read("index.html").replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  const texts = new Set<string>();
  for (const m of html.matchAll(/>([^<>]+)</g)) { const s = m[1]!.trim(); if (/[А-ЯЄІЇҐа-яєіїґ]/.test(s)) texts.add(s); }
  for (const m of html.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)) { const s = m[1]!.trim(); if (/[А-ЯЄІЇҐа-яєіїґ]/.test(s)) texts.add(s); }
  const NEW_PHRASES = [
    "Потрібна дія", "Нові замовлення", "Без ТТН", "Чекають у відділенні", "Непрочитані діалоги", "Чек отримано — перевірити", "Передзвонити",
    "Сьогодні", "Виручка", "Середній чек", "Реклама / ROAS", "Реклама не підключена", "Підключити", "Підключити в Налаштуваннях",
    "В роботі", "Відправлені", "Фільтри", "Статус", "Звідки", "Показати лише", "Готово", "Скинути", "Позначити відправленим", "Підтвердити", "Створити ТТН",
    "Товари", "Оплата", "Доставка", "Клієнт", "Історія", "Нотатка менеджера", "Отримувач", "Телефон", "Спосіб", "Місто", "Куди", "Посилка",
    "Чернетка ШІ · потрібен менеджер", "Змінити", "Надіслати", "Пропозиція ШІ", "Повідомлення", "Покупці", "Показати ще", "Контакти", "Покупки", "Теги",
    "Не писати клієнту", "Склад", "Показ", "Ціна", "Опис", "Залишок, шт", "В наявності", "Показувати", "Стара ціна перевірена", "Причина", "Зараз",
    "Змінити залишок", "Поріг «мало»", "Зберегти залишок", "Вільно", "У резерві", "Медіа", "Додати фото", "Вибрати фото…", "Автопілот", "На сайті",
    "Команда", "Інтеграції", "Реквізити ФОП", "Підключення", "Продажі й контент", "Мова", "Оформлення", "Тема", "Авто", "Світла", "Темна", "Ще", "Магазин",
    "Маркетинг і дані", "Вийти", "Власник", "Інвентаризація", "Лист очікування", "Каталог", "Маркетинг", "Реклама", "Джерела", "Сторінки",
    // 18.12.2026: «Діалоги: канали»
    "Діалоги: канали", "Telegram-бот (@StanSmayBot)", "Threads (коментарі під нашими постами)", "Канал вимкнено в налаштуваннях.",
    "Відкрити налаштування каналів", "Оберіть хоча б один канал", "Канали «Діалогів» збережено",
    "Діалогів поки немає. Тут з’явиться листування з Telegram-ботом.", "Публікації автопілота й реклама від цього не залежать.",
  ];
  NEW_PHRASES.forEach((s) => texts.add(s));
  for (const lang of ["ru", "en"]) {
    I.applyPrefs({ lang });
    const missing = [...texts].filter((s) => I.tr(s) == null);
    assert(missing.length === 0, `усі написи етапу 11 мають переклад (${lang}, ${texts.size} фраз)`, missing.slice(0, 30));
  }
  I.applyPrefs({ lang: "en" });
  assert(I.tr("Реклама не підключена") === "Ads not connected" && I.tr("Ще") === "More", "en: «Ads not connected», «More»");
}

// ── 3. Сервер: реклама без акаунта ───────────────────────────
async function serverChecks() {
  console.log("\n— Реклама без підключеного акаунта: жодних демо-цифр");
  const c = await buildContainer();
  const { prisma, redis } = c;
  await c.bootstrapCatalog();
  await prisma.adSpendDaily.deleteMany();
  await redis.del("ads:summary:demo:today", "ads:summary:demo:7d", "ads:summary:demo:30d").catch(() => 0);
  await prisma.order.deleteMany({ where: { number: { startsWith: "S11-" } } });

  const today = kyivDate(new Date());
  // Старий демо-рядок (як записували до етапу 11) — не має потрапити нікуди.
  await prisma.adSpendDaily.create({ data: { accountId: DEMO_ACCOUNT, day: today, spend: 4321, currency: "UAH", impressions: 9999, clicks: 99, results: 9 } });

  const http = await buildHttpServer({
    cfg: c.config, prisma, redis: c.redis, np: c.np, orders: c.orderService, createTtn: c.createTtnForOrder, sync: c.syncOrderStatuses,
    conversations: c.conversationService, incoming: c.handleIncoming,
    admin: { products: c.products, settings: c.settings, staff: c.staff, dashboard: c.dashboard, telegramChats: c.telegramChats, catalog: c.catalog, fetchSiteCatalog: async () => [] },
    marketing: { ads: c.ads, pages: c.pages, content: c.content, settings: c.settings, media: c.media, publishLive: () => false, aiLive: () => false, threadsLive: () => false },
    analytics: c.analytics,
    stage10: { prisma, requisites: c.requisites, clients: c.clients, media: c.mediaLibrary, waitlist: c.waitlist, conversations: c.conversationService },
    stage5: {
      integration: { prisma, runtime: c.runtime, integrations: c.integrations, meta: c.metaConnect, site: c.site, bus: c.bus, graph: c.graph, threads: c.threads },
      live: { bus: c.bus, status: c.liveStatus, heartbeatMs: 50 },
      tokens: new LiveTokens(),
    },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Res = { status: number; json: any; body: string };
  const call = async (method: string, url: string, token: string | null, body?: unknown): Promise<Res> => {
    const r = await http.inject({
      method: method as "GET", url,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: unknown = null;
    try { json = r.json(); } catch { json = null; }
    return { status: r.statusCode, json, body: r.body };
  };

  const dash = await call("GET", "/api/crm/dashboard", OWNER);
  assert(dash.status === 200 && dash.json.marketing?.adsConnected === false, "Огляд: adsConnected=false", dash.json.marketing);
  assert(dash.json.marketing?.adsToday === null, "Огляд: витрати сьогодні = null (демо-рядок не показується)", dash.json.marketing?.adsToday);

  const ads = await call("GET", "/api/crm/marketing/ads?period=7d&refresh=1", OWNER);
  assert(ads.status === 200 && ads.json.connected === false, "Маркетинг → Реклама: connected=false", ads.json.connected);
  assert(ads.json.roas === null && ads.json.costPerOrder === null, "ROAS і ціна замовлення не рахуються з демо-витрат", { roas: ads.json.roas, cpo: ads.json.costPerOrder });
  assert(ads.json.demo === true && ads.json.campaigns.length === 3, "поза продакшеном демо лишається лише як позначений приклад (demo=true)");

  const an = await call("GET", "/api/crm/analytics?days=30", OWNER);
  assert(an.status === 200 && an.json.marketing?.spend === 0 && an.json.marketing?.roas === null, "Аналітика: демо-витрати не входять у суму й ROAS", an.json.marketing && { spend: an.json.marketing.spend, roas: an.json.marketing.roas });
  assert(an.json.marketing?.adsConnected === false, "Аналітика: adsConnected=false");

  await c.ads.snapshot();
  assert((await prisma.adSpendDaily.count({ where: { accountId: DEMO_ACCOUNT } })) === 0, "знімок без акаунта прибирає старі демо-рядки й нових не пише");
  assert((await c.ads.today()) === null, "today() без акаунта — null");

  const prodAds = new AdsService({
    prisma, redis,
    graph: new MetaGraphClient(() => "v21.0", (async () => { throw new Error("Meta не має викликатись"); }) as unknown as typeof fetch),
    creds: () => null,
    demoAllowed: false,
  });
  const ps = await prodAds.summary("7d", { refresh: true });
  assert(ps.connected === false && ps.demo === false && ps.campaigns.length === 0 && ps.totals.spend === 0 && ps.roas === null, "продакшен без акаунта: жодних демо-кампаній і витрат", { demo: ps.demo, n: ps.campaigns.length, spend: ps.totals.spend });
  await prodAds.invalidate();

  console.log("\n— «Потрібна дія» і фільтр чеків");
  const p = await prisma.product.findFirst({ where: { isActive: true } });
  const mk = (n: string, receipt: boolean) => prisma.order.create({ data: {
    number: n, source: "INSTAGRAM", status: "NEW", firstName: "Тест", lastName: "Етап11", phone: "+380507770011", cityName: "Київ", warehouseNumber: "1",
    subtotal: p!.price, total: p!.price, receiptAt: receipt ? new Date() : null, items: { create: [{ sku: p!.sku, name: p!.name, qty: 1, unitPrice: p!.price }] },
  } });
  const withReceipt = await mk("S11-1", true);
  await mk("S11-2", false);
  const list = await call("GET", "/api/crm/orders?receipt=1&pageSize=100", OWNER);
  assert(list.status === 200 && list.json.items.some((o: { id: string }) => String(o.id) === String(withReceipt.id)) && list.json.items.every((o: { receiptAt: string | null }) => o.receiptAt), "?receipt=1 — лише замовлення з чеком на перевірку", list.json.items?.length);
  const dash2 = await call("GET", "/api/crm/dashboard", OWNER);
  assert(dash2.json.attention?.receipts >= 1, "«Потрібна дія»: лічильник «Чек отримано — перевірити»", dash2.json.attention);

  const prefs = await call("PATCH", "/api/crm/me/prefs", OWNER, { theme: "dark" });
  assert(prefs.status === 200, "тема «Темна» зберігається на сервері (міграція «Stanley»)");
  await call("PATCH", "/api/crm/me/prefs", OWNER, { theme: null, lang: "uk" });

  const page = await http.inject({ method: "GET", url: "/crm" });
  assert(page.statusCode === 200 && page.body.includes('id="tabbar"') && page.body.includes('id="sidebar"'), "/crm віддає нову розмітку");

  await browserChecks(http);

  await prisma.order.deleteMany({ where: { number: { startsWith: "S11-" } } });
  await http.close();
}

// ── 4. Браузер ────────────────────────────────────────────────
function findPlaywright(): string | null {
  const req = createRequire(import.meta.url);
  const paths = [ROOT, process.env.PLAYWRIGHT_MODULE_PATH, "/opt/node-tools/node_modules", "/usr/local/lib/node_modules", "/usr/lib/node_modules"].filter(Boolean) as string[];
  try { return req.resolve("playwright", { paths }); } catch { return null; }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function browserChecks(http: any) {
  console.log("\n— Браузер: телефон (iPhone 14) і комп'ютер");
  const pw = findPlaywright();
  if (!pw) {
    console.log("⚠️  Playwright не встановлено — браузерну частину пропущено (розмітка й логіка перевірені вище).");
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = createRequire(import.meta.url)(pw) as any;
  await http.listen({ host: "127.0.0.1", port: 0 });
  const base = `http://127.0.0.1:${http.server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    assert(false, "Chromium для Playwright запускається", String(e).slice(0, 300));
    return;
  }
  const errors: string[] = [];
  try {
    // Телефон
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: "light" });
    const page = await ctx.newPage();
    page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e: Error) => errors.push(e.message));
    page.on("response", (r: { status(): number; url(): string }) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
    await page.goto(base + "/crm");
    await page.evaluate(() => localStorage.clear());
    await page.goto(base + "/crm");
    assert(await page.isVisible("#login [data-pref-seg=lang]"), "телефон: вибір мови на екрані входу");
    await page.fill("#loginToken", OWNER);
    await page.click("#loginForm button[type=submit]");
    await page.waitForSelector("#app:not([hidden])");
    await page.waitForTimeout(600);
    assert(await page.isVisible("#tabbar") && !(await page.isVisible("#sidebar")), "телефон: нижня панель вкладок, без бічної");
    const items = await page.$$eval("#tabbar .tabbar__item", (els: Element[]) => els.map((e) => (e as HTMLElement).offsetHeight));
    assert(items.length === 5 && items.every((h: number) => h >= 44), "5 вкладок, кожна ≥ 44 px", items);
    assert(((await page.textContent("#ovBody")) || "").includes("Реклама не підключена"), "Огляд: «Реклама не підключена»");
    assert(await page.isVisible("#ovBody >> text=Потрібна дія"), "Огляд: «Потрібна дія»");

    await page.click('#tabbar [data-tab="more"]');
    await page.waitForTimeout(300);
    const more = (await page.textContent("#moreBody")) || "";
    assert(["Товари", "Склад", "Маркетинг", "Аналітика", "Медіа", "Схема", "Налаштування", "Вийти"].every((x) => more.includes(x)), "«Ще»: усі розділи + Вийти");

    await page.click('#tabbar [data-tab="orders"]');
    await page.waitForSelector("#ordersList .srow");
    await page.click("#ordersList .srow .srow__open");
    await page.waitForSelector("#drawer:not([hidden]) .sheet__foot");
    const box = await page.$eval("#drawer", (d: Element) => { const r = d.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width }; });
    assert(box.w === 390 && box.bottom >= 843 && box.top > 0, "картка замовлення — аркуш знизу на всю ширину", box);
    assert(((await page.textContent("#drawer .sheet__foot")) || "").includes("Підтвердити"), "головна дія «Підтвердити» внизу аркуша");
    await page.keyboard.press("Escape");
    assert(await page.isHidden("#drawer"), "Escape закриває аркуш");
    await page.click("#ordersFilters");
    assert(await page.isVisible("#drawer >> text=Показати лише"), "аркуш «Фільтри»");
    await page.keyboard.press("Escape");

    await page.click('#tabbar [data-tab="more"]');
    await page.click('#moreBody [data-pref-seg="theme"] [data-pref-val="dark"]');
    assert((await page.getAttribute("html", "data-theme")) === "dark", "тема «Темна» вмикається з «Ще»");
    const bg = await page.$eval("body", (b: Element) => getComputedStyle(b).backgroundColor);
    assert(bg === "rgb(0, 0, 0)", "темний фон", bg);
    await page.click('#moreBody [data-pref-seg="theme"] [data-pref-val=""]');
    assert((await page.getAttribute("html", "data-theme")) === null, "«Авто» — за системою");
    await page.click('#moreBody [data-pref-seg="lang"] [data-pref-val="en"]');
    await page.waitForTimeout(400);
    assert(((await page.textContent("#tabbar")) || "").includes("Orders") && ((await page.textContent("#moreBody")) || "").includes("Settings"), "англійська: панель вкладок і «Ще»");
    await page.click('#moreBody [data-pref-seg="lang"] [data-pref-val="uk"]');
    await page.waitForTimeout(300);

    await page.click('#tabbar [data-tab="dialogs"]');
    await page.waitForTimeout(500);
    assert(await page.isVisible("#dialogPills"), "Діалоги: сегментований перемикач статусів");
    await ctx.close();

    // Комп'ютер
    const dctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const d = await dctx.newPage();
    d.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error") errors.push(m.text()); });
    d.on("pageerror", (e: Error) => errors.push(e.message));
    d.on("response", (r: { status(): number; url(): string }) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
    await d.goto(base + "/crm");
    await d.evaluate((t: string) => localStorage.setItem("stanley_crm_token", t), OWNER);
    await d.goto(base + "/crm");
    await d.waitForSelector("#app:not([hidden])");
    assert(await d.isVisible("#sidebar") && !(await d.isVisible("#tabbar")), "комп'ютер: бічна панель, без нижньої панелі");
    await d.click('#sidebar .tab[data-tab="orders"]');
    await d.waitForSelector("#ordersList .srow");
    await d.click("#ordersList .srow .srow__open");
    await d.waitForSelector("#drawer:not([hidden])");
    await d.waitForFunction(() => { const r = document.querySelector("#drawer")!.getBoundingClientRect(); return Math.abs(r.right - window.innerWidth) <= 1; }, null, { timeout: 3000 }).catch(() => undefined);
    const dbox = await d.$eval("#drawer", (x: Element) => { const r = x.getBoundingClientRect(); return { left: r.left, right: r.right, w: r.width }; });
    assert(Math.abs(dbox.right - 1440) <= 1 && dbox.w < 600, "комп'ютер: деталі — панель справа", dbox);
    await d.keyboard.press("Escape");
    await d.click('#sidebar .tab[data-tab="marketing"]');
    await d.waitForTimeout(800);
    assert(((await d.textContent("#mkBody")) || "").includes("Реклама не підключена"), "Маркетинг → Реклама: «Реклама не підключена»");
    await d.click('#sidebar .tab[data-tab="settings"]');
    await d.waitForTimeout(600);
    assert(await d.isVisible('#setBody [data-set-open="team"]') && await d.isVisible('#setBody [data-pref-seg="lang"]'), "Налаштування: згруповано, з мовою й оформленням");
    await d.click('#setBody [data-set-open="integrations"]');
    await d.waitForTimeout(600);
    assert(await d.isVisible("[data-set-back]") && ((await d.textContent("#setTitle")) || "") === "Інтеграції", "Налаштування → Інтеграції з кнопкою «назад»");
    await dctx.close();
  } finally {
    await browser.close();
  }
  assert(errors.length === 0, "без помилок у консолі браузера", errors.slice(0, 5));
}

async function main() {
  staticChecks();
  i18nChecks();
  await serverChecks();
}

main()
  .catch((e) => {
    failed++;
    console.error("💥", e);
  })
  .finally(async () => {
    await closePrisma().catch(() => {});
    await closeRedis().catch(() => {});
    console.log(`\n${failed ? "❌" : "✅"} stage11: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
