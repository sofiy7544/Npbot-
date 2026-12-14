/**
 * Незалежне приймальне тестування «чорною скринькою»: лише HTTP, як CRM і сайт. Внутрішній код не викликається.
 * Бізнес-сценарії магазину, склад, гроші, ролі, ідемпотентність, конкурентний продаж останнього товару.
 *
 *   QA_BASE_URL=http://localhost:3902 QA_OWNER_TOKEN=... npx tsx scripts/qa-acceptance.ts
 *
 * Запускати ЛИШЕ на тестовому сервері з порожньою тестовою БД і NP_MOCK_MODE. Production — відмова.
 * Результат: таблиця перевірок + JSON у QA_OUT (якщо задано). Невдачі не ховаються: «❌» і код виходу 1.
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.QA_BASE_URL ?? "").replace(/\/+$/, "");
const OWNER = process.env.QA_OWNER_TOKEN ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) || !OWNER) {
  console.error("Відмова: лише локальний тестовий сервер (QA_BASE_URL=http://localhost:PORT) і QA_OWNER_TOKEN.");
  process.exit(2);
}

type R = { status: number; json: any; ms: number };
async function call(method: string, path: string, token: string | null, body?: unknown, extra: Record<string, string> = {}): Promise<R> {
  const t = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, ms: Math.round(performance.now() - t) };
}

const results: { area: string; check: string; ok: boolean; evidence: string }[] = [];
function check(area: string, name: string, ok: boolean, evidence: unknown): void {
  const ev = typeof evidence === "string" ? evidence : JSON.stringify(evidence);
  results.push({ area, check: name, ok, evidence: ev.slice(0, 300) });
  console.log(`${ok ? "✅" : "❌"} [${area}] ${name}${ok ? "" : `  → ${ev.slice(0, 300)}`}`);
}
/** Фіксує фактичну поведінку без оцінки (для обмежень, які треба показати власнику). */
function note(area: string, name: string, evidence: unknown): void {
  const ev = typeof evidence === "string" ? evidence : JSON.stringify(evidence);
  results.push({ area, check: name, ok: true, evidence: `ФАКТ: ${ev.slice(0, 300)}` });
  console.log(`ℹ️  [${area}] ${name}  → ${ev.slice(0, 300)}`);
}

const RUN = Date.now().toString(36).toUpperCase();
const sku = (s: string) => `QA-${RUN}-${s}`;

async function product(s: string, price: number, qty: number) {
  const r = await call("POST", "/api/crm/products", OWNER, { sku: sku(s), name: `QA Stanley ${s}`, price, stockQty: qty, inStock: qty > 0 });
  if (r.status !== 200 && r.status !== 201) throw new Error(`product ${s}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.product ?? r.json.item ?? r.json;
}
async function getProduct(id: string | number) {
  const r = await call("GET", "/api/crm/products", OWNER);
  const items = r.json.items ?? r.json.products ?? [];
  return items.find((p: any) => String(p.id) === String(id));
}
const stock = (p: any) => ({ qty: p.stockQty, reserved: p.reservedQty, free: p.stockQty - p.reservedQty });
function order(phone: string, items: { s: string; qty: number; unitPrice?: number }[], extra: Record<string, unknown> = {}) {
  return call("POST", "/api/crm/orders", extra.token === undefined ? OWNER : (extra.token as string), {
    firstName: "Тест",
    lastName: "Клієнт",
    phone,
    deliveryType: "NP_BRANCH",
    cityName: "Київ",
    warehouseNumber: "1",
    warehouseText: "Відділення №1",
    paymentType: "PREPAID",
    items: items.map((i) => ({ sku: sku(i.s), qty: i.qty, ...(i.unitPrice ? { unitPrice: i.unitPrice } : {}) })),
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "token")),
  });
}
const patch = (id: string, body: unknown, token = OWNER) => call("PATCH", `/api/crm/orders/${id}`, token, body);

async function main(): Promise<void> {
  const h = await call("GET", "/health", null);
  check("Інфраструктура", "/health: Postgres і Redis", h.status === 200 && h.json?.checks?.postgres?.ok && h.json?.checks?.redis?.ok, h.json);

  // ── Товари і склад ─────────────────────────────────────────
  const A = await product("A", 1000, 5);
  const B = await product("B", 500, 1);
  check("Товари", "створення товару з залишком", A?.id != null && A.stockQty === 5, A);
  let pa = await getProduct(A.id);
  check("Склад", "новий товар: фізичний 5, резерв 0, доступно 5", stock(pa).qty === 5 && stock(pa).reserved === 0, stock(pa));

  // ── Повний цикл замовлення ─────────────────────────────────
  const phone1 = `+38067${String(Date.now()).slice(-7)}`;
  const o1 = await order(phone1, [{ s: "A", qty: 2 }]);
  check("Замовлення", "створення замовлення менеджером (2 × 1000)", o1.status === 201 && o1.json.order?.total === 2000, { status: o1.status, total: o1.json.order?.total, err: o1.json.error });
  const id1 = String(o1.json.order?.id);
  pa = await getProduct(A.id);
  check("Склад", "нове замовлення резервує: фізичний 5, резерв 2, доступно 3", stock(pa).qty === 5 && stock(pa).reserved === 2, stock(pa));

  const cust = await call("GET", `/api/crm/customers?q=${encodeURIComponent(phone1.slice(-7))}`, OWNER);
  const c1 = (cust.json.items ?? []).find((c: any) => String(c.phone ?? "").endsWith(phone1.slice(-9)));
  check("Клієнти", "покупець з'явився в базі за телефоном", !!c1, { n: (cust.json.items ?? []).length });

  const conf = await patch(id1, { status: "CONFIRMED" });
  check("Замовлення", "підтвердження", conf.status === 200 && conf.json.order?.status === "CONFIRMED", conf.json.order?.status ?? conf.json);
  const paid = await patch(id1, { isPaid: true });
  check("Оплата", "позначка «оплачено»", paid.status === 200 && paid.json.order?.isPaid === true, { isPaid: paid.json.order?.isPaid });

  const ttn = await call("POST", `/api/crm/orders/${id1}/ttn`, OWNER);
  check("Доставка", "створення ТТН (НП у тестовому режимі)", ttn.status === 200 && !!(ttn.json.order?.ttn ?? ttn.json.ttn), { status: ttn.status, ttn: ttn.json.order?.ttn ?? ttn.json.ttn, err: ttn.json.error });
  const ttn2 = await call("POST", `/api/crm/orders/${id1}/ttn`, OWNER);
  const sameTtn = (ttn2.json.order?.ttn ?? null) === (ttn.json.order?.ttn ?? null);
  check("Доставка", "повторне «Створити ТТН» не створює другу ТТН", ttn2.status !== 200 || sameTtn, { status: ttn2.status, ttn1: ttn.json.order?.ttn, ttn2: ttn2.json.order?.ttn, err: ttn2.json.error });

  const sh = await patch(id1, { status: "SHIPPED" });
  pa = await getProduct(A.id);
  check("Склад", "відправка списує: фізичний 3, резерв 0", sh.status === 200 && stock(pa).qty === 3 && stock(pa).reserved === 0, { status: sh.status, s: stock(pa), orderStatus: sh.json.order?.status });
  await patch(id1, { status: "SHIPPED" });
  pa = await getProduct(A.id);
  check("Склад", "повторне «Відправлено» не списує вдруге", stock(pa).qty === 3 && stock(pa).reserved === 0, stock(pa));
  const dl = await patch(id1, { status: "DELIVERED" });
  pa = await getProduct(A.id);
  check("Замовлення", "доставлено; склад без змін", dl.status === 200 && dl.json.order?.status === "DELIVERED" && stock(pa).qty === 3, { st: dl.json.order?.status, s: stock(pa) });
  const ev = await call("GET", `/api/crm/orders/${id1}`, OWNER);
  check("Замовлення", "історія змін замовлення ведеться", (ev.json.order?.events ?? []).length >= 4, { events: (ev.json.order?.events ?? []).map((e: any) => e.type ?? e.kind).slice(0, 12) });

  // ── Скасування знімає резерв ───────────────────────────────
  const o2 = await order(`+38050${String(Date.now()).slice(-7)}`, [{ s: "A", qty: 1 }]);
  const id2 = String(o2.json.order?.id);
  pa = await getProduct(A.id);
  const beforeCancel = stock(pa);
  await patch(id2, { status: "CANCELLED" });
  pa = await getProduct(A.id);
  check("Склад", "скасування повертає резерв (доступно як до замовлення)", beforeCancel.reserved === 1 && stock(pa).reserved === 0 && stock(pa).qty === 3, { beforeCancel, after: stock(pa) });
  await patch(id2, { status: "CANCELLED" });
  pa = await getProduct(A.id);
  check("Склад", "повторне скасування нічого не змінює", stock(pa).reserved === 0 && stock(pa).qty === 3, stock(pa));

  // ── Повернення ────────────────────────────────────────────
  const rt = await patch(id1, { status: "RETURNED" });
  pa = await getProduct(A.id);
  check("Повернення", "повернення доставленого: товар назад на склад (3 → 5)", rt.status === 200 && stock(pa).qty === 5, { status: rt.status, st: rt.json.order?.status, s: stock(pa), err: rt.json.error });
  await patch(id1, { status: "RETURNED" });
  pa = await getProduct(A.id);
  check("Повернення", "повторне повернення не додає товар вдруге", stock(pa).qty === 5, stock(pa));
  // Синхронізація з НП (у тестовому режимі посилка «прибула у відділення») не повинна відкривати повернене замовлення.
  const rs = await call("POST", `/api/crm/orders/${id1}/refresh-status`, OWNER);
  pa = await getProduct(A.id);
  check("Повернення", "синхронізація НП не відкриває повернене замовлення і не списує склад вдруге", rs.status === 200 && rs.json.order?.status === "RETURNED" && stock(pa).qty === 5, { http: rs.status, st: rs.json.order?.status, s: stock(pa) });
  note("Повернення", "повернення грошей", { isPaidAfterReturn: rt.json.order?.isPaid, fields: "окремого запису повернення коштів немає — лише статус RETURNED" });

  // ── Повторний клієнт ──────────────────────────────────────
  const o3 = await order(phone1, [{ s: "A", qty: 1 }]);
  const cust2 = await call("GET", `/api/crm/customers?q=${encodeURIComponent(phone1.slice(-7))}`, OWNER);
  const matches = (cust2.json.items ?? []).filter((c: any) => String(c.phone ?? "").endsWith(phone1.slice(-9)));
  check("Клієнти", "повторне замовлення того ж телефону — той самий клієнт, без дубля", o3.status === 201 && matches.length === 1, { n: matches.length, totalOrders: matches[0]?.totalOrders });
  const cd = matches[0] ? await call("GET", `/api/crm/customers/${matches[0].id}`, OWNER) : null;
  const custOrders = cd?.json.customer?.orders ?? cd?.json.orders ?? [];
  check("Клієнти", "картка клієнта містить історію покупок (2 замовлення)", custOrders.length === 2, { orders: custOrders.length, keys: Object.keys(cd?.json.customer ?? cd?.json ?? {}).slice(0, 20) });
  await patch(String(o3.json.order?.id), { status: "CANCELLED" });

  // ── Недостатній залишок і останній товар ──────────────────
  const o4 = await order(`+38063${String(Date.now()).slice(-7)}`, [{ s: "B", qty: 3 }]);
  let pb = await getProduct(B.id);
  check("Склад", "замовлення 3 шт при вільних 1 — відхилено (409), склад без змін", o4.status === 409 && o4.json.code === "insufficient_stock" && stock(pb).reserved === 0, { http: o4.status, err: o4.json.error, s: stock(pb) });
  const o4b = await order(`+38063${String(Date.now()).slice(-7)}`, [{ s: "B", qty: 3 }], { allowOversell: true });
  const o4d = o4b.status === 201 ? await call("GET", `/api/crm/orders/${o4b.json.order?.id}`, OWNER) : null;
  const warn4 = (o4d?.json.order?.events ?? []).find((e: any) => e.type === "warning" && e.payload?.kind === "insufficient_stock");
  check("Склад", "з явним підтвердженням менеджера — створено, у картці попередження «недостатньо»", o4b.status === 201 && !!warn4, { http: o4b.status, warning: warn4?.payload });
  if (o4b.status === 201) await patch(String(o4b.json.order?.id), { status: "CANCELLED" });
  pb = await getProduct(B.id);
  const [r1, r2] = await Promise.all([
    order(`+38066${String(Date.now()).slice(-7)}`, [{ s: "B", qty: 1 }]),
    order(`+38068${String(Date.now()).slice(-7)}`, [{ s: "B", qty: 1 }]),
  ]);
  pb = await getProduct(B.id);
  const okRaces = [r1, r2].filter((r) => r.status === 201);
  note("Склад", "два менеджери одночасно продають останній товар", { http: [r1.status, r2.status], stock: stock(pb) });
  check("Склад", "одночасний продаж: резерв порахований точно (без втрати оновлень)", stock(pb).reserved === okRaces.length, stock(pb));
  if (okRaces.length === 2) {
    const ev2 = await Promise.all(okRaces.map((r) => call("GET", `/api/crm/orders/${r.json.order?.id}`, OWNER)));
    const flagged = ev2.filter((e) => (e.json.order?.events ?? []).some((x: any) => x.payload?.kind === "insufficient_stock")).length;
    check("Склад", "якщо обидва пройшли в гонці — друге позначене «недостатньо на складі»", flagged >= 1, { flagged });
  } else {
    check("Склад", "одночасний продаж: другий менеджер отримав відмову", okRaces.length === 1, [r1.status, r2.status]);
  }
  for (const r of okRaces) await patch(String(r.json.order?.id), { status: "CANCELLED" });
  pb = await getProduct(B.id);
  check("Склад", "після скасування — резерв 0", stock(pb).reserved === 0 && stock(pb).qty === 1, stock(pb));

  const neg = await call("POST", `/api/crm/warehouse/products/${B.id}/adjust`, OWNER, { delta: -100, reason: "QA: спроба мінуса" });
  pb = await getProduct(B.id);
  check("Склад", "списання більше залишку відхилено, залишок не від'ємний", neg.status >= 400 && stock(pb).qty === 1, { http: neg.status, err: neg.json.error, s: stock(pb) });
  const inc = await call("POST", `/api/crm/warehouse/products/${B.id}/adjust`, OWNER, { delta: 4, reason: "QA: прихід" });
  pb = await getProduct(B.id);
  check("Склад", "прихід +4 (1 → 5) з причиною в журналі", inc.status === 200 && stock(pb).qty === 5, { http: inc.status, s: stock(pb) });
  const mv = await call("GET", `/api/crm/warehouse/movements?productId=${B.id}`, OWNER);
  const mvB = (mv.json.items ?? []).filter((m: any) => String(m.productId) === String(B.id));
  check("Склад", "журнал рухів: причина й автор у кожному записі", mvB.length > 0 && mvB.every((m: any) => m.reason && m.actor), { n: mvB.length, sample: mvB[0] ? { kind: mvB[0].kind, qty: mvB[0].qty, reason: mvB[0].reason, actor: mvB[0].actor } : null });

  // ── Ідемпотентність замовлення з сайту ─────────────────────
  const siteId = `SSM-QA-${RUN}`;
  const siteBody = {
    order: {
      id: siteId,
      createdAt: new Date().toISOString(),
      items: [{ id: sku("A"), siteId: sku("A"), qty: 1, name: "QA Stanley A", price: 1000 }],
      contact: { email: null, phone: `+38097${String(Date.now()).slice(-7)}` },
      shipping: { method: "np-branch", firstName: "Сайт", lastName: "Тест", city: "Київ", locker: "Відділення №1" },
      payment: "cod",
      subtotal: 1000, discount: 0, shippingCost: 0, codFee: 0, total: 1000,
      lang: "uk",
    },
    website: "",
  };
  const s1 = await call("POST", "/api/orders", null, siteBody, { origin: "https://stanleybrand.com.ua" });
  const s2 = await call("POST", "/api/orders", null, siteBody, { origin: "https://stanleybrand.com.ua" });
  // Пошук CRM не шукає за номером сайту — беремо всі замовлення з сайту й фільтруємо за externalId.
  const siteList = async () => (await call("GET", "/api/crm/orders?source=SITE&pageSize=200", OWNER)).json.items ?? [];
  const siteOrders = (await siteList()).filter((o: any) => o.externalId === `site:${siteId}`);
  check("Замовлення", "одне й те саме замовлення з сайту двічі → одне замовлення", s1.status < 300 && s2.status < 300 && siteOrders.length === 1, { http: [s1.status, s2.status], found: siteOrders.length, err: s1.json?.error ?? s2.json?.error });
  const fake = await call("POST", "/api/orders", null, { ...siteBody, order: { ...siteBody.order, id: `${siteId}-P`, items: [{ ...siteBody.order.items[0], price: 1 }], subtotal: 1, total: 1 } }, { origin: "https://stanleybrand.com.ua" });
  const fo = (await siteList()).find((o: any) => o.externalId === `site:${siteId}-P`);
  check("Гроші", "ціну з сайту підмінити не можна: сервер бере ціну з CRM", fake.status < 300 && fo?.total === 1000, { http: fake.status, total: fo?.total });

  // ── Гроші: контрольний розрахунок ──────────────────────────
  const dash = await call("GET", "/api/crm/dashboard", OWNER);
  note("Гроші", "головна панель: сьогодні / місяць", { today: dash.json.today, month: dash.json.month, outcomes30d: dash.json.outcomes30d, avg: dash.json.avgCheck30d });
  const all = (await call("GET", "/api/crm/orders?pageSize=200", OWNER)).json.items ?? [];
  const mine = all.filter((o: any) => JSON.stringify(o.items ?? o).includes(`QA-${RUN}`) || String(o.externalId ?? "").includes(RUN));
  const manual = {
    allCreated: mine.reduce((s: number, o: any) => s + o.total, 0),
    sale: mine.filter((o: any) => !["CANCELLED", "REFUSED", "RETURNED"].includes(o.status)).reduce((s: number, o: any) => s + o.total, 0),
    saleN: mine.filter((o: any) => !["CANCELLED", "REFUSED", "RETURNED"].includes(o.status)).length,
    delivered: mine.filter((o: any) => o.status === "DELIVERED").reduce((s: number, o: any) => s + o.total, 0),
    paidFlag: mine.filter((o: any) => o.isPaid).reduce((s: number, o: any) => s + o.total, 0),
    statuses: mine.map((o: any) => o.status),
  };
  note("Гроші", "ручний розрахунок по QA-замовленнях", manual);
  // На тестовій БД лише QA-замовлення цього запуску → панель має збігтися з ручним розрахунком до гривні.
  check("Гроші", "«Виручка сьогодні» = ручний розрахунок (без скасувань, відмов і повернень)", dash.json.today?.sum === manual.sale, { panel: dash.json.today?.sum, manual: manual.sale, allCreated: manual.allCreated });
  check("Гроші", "середній чек = виручка / кількість", dash.json.today?.orders > 0 && Math.round(dash.json.today.sum / dash.json.today.orders) === Math.round(manual.sale / manual.saleN), { panel: dash.json.today, manual: [manual.sale, manual.saleN] });

  // ── Ролі й безпека ─────────────────────────────────────────
  const noTok = await call("GET", "/api/crm/orders", null);
  const badTok = await call("GET", "/api/crm/orders", "wrong-token-1234567890");
  check("Безпека", "без токена / з чужим токеном — 401", noTok.status === 401 && badTok.status === 401, [noTok.status, badTok.status]);
  const pw = `Qa-${RUN}-pass-123`;
  const mk = async (login: string, role: string) => (await call("POST", "/api/crm/staff", OWNER, { login, name: `QA ${role}`, role, password: pw })).status;
  const mLogin = `qa.m.${RUN.toLowerCase()}`;
  const vLogin = `qa.v.${RUN.toLowerCase()}`;
  check("Безпека", "власник створює менеджера й глядача", (await mk(mLogin, "MANAGER")) === 201 && (await mk(vLogin, "VIEWER")) === 201, "201");
  const lm = await call("POST", "/api/crm/login", null, { login: mLogin, password: pw });
  const lv = await call("POST", "/api/crm/login", null, { login: vLogin, password: pw });
  const MT = lm.json?.token;
  const VT = lv.json?.token;
  check("Безпека", "вхід менеджера й глядача", !!MT && !!VT, [lm.status, lv.status]);
  const ownerOnly: [string, string, unknown?][] = [
    ["GET", "/api/crm/settings"],
    ["PATCH", "/api/crm/settings", {}],
    ["GET", "/api/crm/staff"],
    ["POST", "/api/crm/staff", { login: "x.hacker", name: "x", role: "OWNER", password: "1234567890ab" }],
    ["POST", "/api/crm/products", { sku: "X-HACK", name: "x", price: 1 }],
    ["GET", "/api/crm/analytics"],
    ["GET", "/api/crm/settings/requisites"],
    ["GET", "/api/crm/integrations"],
  ];
  const mgr: Record<string, number> = {};
  for (const [m, p, b] of ownerOnly) mgr[`${m} ${p}`] = (await call(m, p, MT, b)).status;
  check("Безпека", "менеджер НЕ має доступу до дій власника (налаштування, персонал, реквізити, інтеграції, аналітика, нові товари)", Object.values(mgr).every((s) => s === 403), mgr);
  const priceHack = await call("PATCH", `/api/crm/products/${A.id}`, MT, { price: 1 });
  pa = await getProduct(A.id);
  check("Безпека", "менеджер не може змінити ціну товару", priceHack.status >= 400 && pa.price === 1000, { http: priceHack.status, price: pa.price });
  const mo = await order(`+38099${String(Date.now()).slice(-7)}`, [{ s: "A", qty: 1 }], { token: MT });
  check("Безпека", "менеджер може створити й обробити замовлення", mo.status === 201 && (await patch(String(mo.json.order?.id), { status: "CANCELLED" }, MT)).status === 200, mo.status);
  const vw = await patch(id1, { managerNote: "viewer edit" }, VT);
  const vr = await call("GET", "/api/crm/orders", VT);
  check("Безпека", "глядач лише читає (зміна замовлення — 403)", vw.status === 403 && vr.status === 200, [vw.status, vr.status]);
  let lockStatus = 0;
  for (let i = 0; i < 8; i++) lockStatus = (await call("POST", "/api/crm/login", null, { login: vLogin, password: "wrong-password-xx" })).status;
  const afterLock = await call("POST", "/api/crm/login", null, { login: vLogin, password: pw });
  check("Безпека", "підбір пароля: після серії помилок вхід блокується навіть з правильним паролем", afterLock.status !== 200, { lastWrong: lockStatus, correctAfter: afterLock.status });
  let limited: R | null = null;
  for (let i = 0; i < 30 && !limited; i++) {
    const r = await call("POST", "/api/crm/login", null, { login: vLogin, password: "wrong-password-xx" });
    if (r.status === 429) limited = r;
  }
  check("Безпека", "ліміт спроб входу: 429 і повідомлення українською", !!limited && /Забагато спроб/.test(limited.json?.error ?? ""), limited ? { http: limited.status, error: limited.json?.error } : "429 не отримано за 30 спроб");
  const xss = await order(`+38095${String(Date.now()).slice(-7)}`, [{ s: "A", qty: 1 }], { comment: `<img src=x onerror=alert(1)>` });
  note("Безпека", "HTML у коментарі зберігається як текст (екранування — у CRM, перевірка в браузері)", { http: xss.status });
  if (xss.status === 201) await patch(String(xss.json.order?.id), { status: "CANCELLED" });

  // ── Продуктивність (тестова БД, мало даних) ────────────────
  const timings: Record<string, number[]> = {};
  for (const p of ["/api/crm/dashboard", "/api/crm/orders", "/api/crm/customers", "/api/crm/products", "/api/crm/clients", `/api/crm/orders?q=${phone1.slice(-7)}`]) {
    timings[p] = [];
    for (let i = 0; i < 10; i++) timings[p]!.push((await call("GET", p, OWNER)).ms);
  }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
  note("Продуктивність", "медіана відповіді, мс (10 запитів)", Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, med(v)])));
  const t0 = performance.now();
  const burst = await Promise.all(Array.from({ length: 50 }, () => call("GET", "/api/crm/orders", OWNER)));
  note("Продуктивність", "50 одночасних запитів списку замовлень", { totalMs: Math.round(performance.now() - t0), statuses: [...new Set(burst.map((b) => b.status))] });

  const failedN = results.filter((r) => !r.ok).length;
  console.log(`\n${failedN ? "❌" : "✅"} qa-acceptance: ${results.length - failedN} ok, ${failedN} failed`);
  if (process.env.QA_OUT) writeFileSync(process.env.QA_OUT, JSON.stringify({ at: new Date().toISOString(), run: RUN, results }, null, 1));
  if (failedN) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
