/**
 * Етап 7 — «чорна скринька» через HTTP: захист від подвійного створення, масові дії зі складом,
 * відповідальні менеджери, масові теги й безпечне видалення клієнтів, ролі.
 *
 *   QA_BASE_URL=http://localhost:3902 QA_OWNER_TOKEN=... npx tsx scripts/stage7-api.ts
 * Лише локальний тестовий сервер (NP_MOCK_MODE, тестова БД). Production — відмова.
 */
const BASE = (process.env.QA_BASE_URL ?? "").replace(/\/+$/, "");
const OWNER = process.env.QA_OWNER_TOKEN ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) || !OWNER) {
  console.error("Відмова: лише локальний тестовий сервер (QA_BASE_URL=http://localhost:PORT) і QA_OWNER_TOKEN.");
  process.exit(2);
}
type R = { status: number; json: any };
async function call(method: string, path: string, token: string | null, body?: unknown): Promise<R> {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  let json: any = null;
  try { json = t ? JSON.parse(t) : null; } catch { json = t; }
  return { status: res.status, json };
}
let passed = 0, failed = 0;
function check(name: string, ok: boolean, ev: unknown) {
  if (ok) { passed++; console.log(`✅ ${name}`); }
  else { failed++; console.error(`❌ ${name} → ${JSON.stringify(ev).slice(0, 400)}`); }
}
const RUN = Date.now().toString(36).toUpperCase();
const sku = (s: string) => `S7-${RUN}-${s}`;
let phoneN = 0;
const phone = () => `+38067${String(Date.now() % 100000).padStart(5, "0")}${String(++phoneN).padStart(2, "0")}`;
async function product(s: string, qty: number) {
  const r = await call("POST", "/api/crm/products", OWNER, { sku: sku(s), name: `S7 Stanley ${s}`, price: 1000, stockQty: qty, inStock: qty > 0 });
  if (r.status >= 300) throw new Error(`product ${s}: ${r.status}`);
  return r.json.product ?? r.json.item ?? r.json;
}
async function stockOf(id: string) {
  const r = await call("GET", "/api/crm/products", OWNER);
  const p = (r.json.items ?? []).find((x: any) => String(x.id) === String(id));
  return { qty: p.stockQty, reserved: p.reservedQty };
}
const order = (s: string, qty: number, extra: Record<string, unknown> = {}, token = OWNER, ph = phone()) =>
  call("POST", "/api/crm/orders", token, {
    firstName: "Етап", lastName: "Сім", phone: ph, deliveryType: "NP_BRANCH", cityName: "Київ", warehouseNumber: "1",
    paymentType: "PREPAID", items: [{ sku: sku(s), qty }], ...extra,
  });

async function main() {
  // ── 1. Подвійне створення ───────────────────────────────
  const p1 = await product("A", 5);
  const req = `req-${RUN}-0001`;
  const a = await order("A", 1, { requestId: req });
  const b = await order("A", 1, { requestId: req });
  check("повтор з тим самим requestId повертає те саме замовлення", a.status === 201 && b.status === 200 && b.json.duplicate === true && String(b.json.order.id) === String(a.json.order.id), [a.status, b.status, b.json?.duplicate]);
  const req2 = `req-${RUN}-0002`;
  const par = await Promise.all([1, 2, 3, 4].map(() => order("A", 1, { requestId: req2 })));
  const ids = new Set(par.map((r) => String(r.json?.order?.id)));
  check("4 одночасні кліки з одним requestId → одне замовлення", ids.size === 1 && par.filter((r) => r.status === 201).length === 1, par.map((r) => r.status));
  check("склад зарезервовано один раз на кожне замовлення (2 шт)", (await stockOf(p1.id)).reserved === 2, await stockOf(p1.id));

  const last = await product("LAST", 1);
  const req3 = `req-${RUN}-0003`;
  const l1 = await order("LAST", 1, { requestId: req3 });
  const l2 = await order("LAST", 1, { requestId: req3 });
  check("останній товар: повтор того самого створення — не «Недостатньо», а те саме замовлення", l1.status === 201 && l2.status === 200 && l2.json.duplicate === true, [l1.status, l2.status]);
  check("без requestId старий клієнт CRM працює як раніше", (await order("A", 1)).status === 201, "201");

  // ── 2. Масова зміна статусу ─────────────────────────────
  const p2 = await product("B", 10);
  const os = [];
  for (let i = 0; i < 3; i++) os.push((await order("B", 2)).json.order);
  const cancelled = (await order("B", 1)).json.order;
  await call("PATCH", `/api/crm/orders/${cancelled.id}`, OWNER, { status: "CANCELLED" });
  check("резерв після 3 замовлень по 2 шт (і скасованого) = 6", (await stockOf(p2.id)).reserved === 6, await stockOf(p2.id));
  const conf = await call("POST", "/api/crm/orders/bulk", OWNER, { ids: [...os.map((o) => String(o.id)), String(cancelled.id)], action: "status", status: "CONFIRMED" });
  check("масове підтвердження: 3 виконано, скасоване пропущено з причиною", conf.json.done === 3 && conf.json.skipped["підтвердити можна лише нове замовлення"] === 1, conf.json);
  check("підтвердження не змінює склад (резерв 6)", (await stockOf(p2.id)).reserved === 6, await stockOf(p2.id));
  const can = await call("POST", "/api/crm/orders/bulk", OWNER, { ids: os.map((o) => String(o.id)), action: "status", status: "CANCELLED" });
  const s2 = await stockOf(p2.id);
  check("масове скасування повертає резерв (6 → 0), фізичний залишок 10", can.json.done === 3 && s2.reserved === 0 && s2.qty === 10, [can.json.done, s2]);
  const again = await call("POST", "/api/crm/orders/bulk", OWNER, { ids: os.map((o) => String(o.id)), action: "status", status: "CANCELLED" });
  const s3 = await stockOf(p2.id);
  check("повторне масове скасування нічого не робить і не «повертає» склад удруге", again.json.done === 0 && s3.reserved === 0 && s3.qty === 10, [again.json, s3]);
  const bad = await call("POST", "/api/crm/orders/bulk", OWNER, { ids: [String(os[0].id)], action: "status", status: "DELIVERED" });
  check("масово «Отримано» поставити не можна (400)", bad.status === 400, bad.status);
  const notFound = await call("POST", "/api/crm/orders/bulk", OWNER, { ids: ["999999999"], action: "status", status: "CONFIRMED" });
  check("неіснуюче замовлення — пропущено «не знайдено»", notFound.json.skipped?.["не знайдено"] === 1, notFound.json);

  // ── 3. Відповідальні менеджери й ролі ───────────────────
  const pw = `S7-${RUN}-pass-123`;
  const mk = (login: string, role: string) => call("POST", "/api/crm/staff", OWNER, { login, name: `S7 ${role} ${RUN}`, role, password: pw });
  const m = await mk(`s7.m.${RUN.toLowerCase()}`, "MANAGER");
  const v = await mk(`s7.v.${RUN.toLowerCase()}`, "VIEWER");
  const MT = (await call("POST", "/api/crm/login", null, { login: `s7.m.${RUN.toLowerCase()}`, password: pw })).json?.token;
  const VT = (await call("POST", "/api/crm/login", null, { login: `s7.v.${RUN.toLowerCase()}`, password: pw })).json?.token;
  const mid = String(m.json.user.id);
  const team = await call("GET", "/api/crm/team", MT);
  check("менеджер бачить список команди (без глядачів)", team.status === 200 && team.json.items.some((x: any) => String(x.id) === mid) && !team.json.items.some((x: any) => String(x.id) === String(v.json.user.id)), team.json);
  const p3 = await product("C", 10);
  const mine = [(await order("C", 1)).json.order, (await order("C", 1)).json.order];
  const as = await call("POST", "/api/crm/orders/bulk", MT, { ids: mine.map((o) => String(o.id)), action: "assign", assigneeId: mid });
  check("менеджер масово призначає відповідального", as.json.done === 2, as.json);
  const my = await call("GET", "/api/crm/orders?assignee=me", MT);
  check("фільтр «мої замовлення» показує призначені", my.json.items.length === 2 && my.json.items.every((o: any) => o.assignee?.name?.startsWith("S7 MANAGER")), my.json.items?.map((o: any) => o.assignee));
  const ev = await call("GET", `/api/crm/orders/${mine[0].id}`, OWNER);
  check("в історії замовлення є подія «assigned»", ev.json.order.events.some((e: any) => e.type === "assigned"), ev.json.order.events.map((e: any) => e.type));
  const toViewer = await call("PATCH", `/api/crm/orders/${mine[0].id}`, OWNER, { assigneeId: String(v.json.user.id) });
  check("призначити можна лише активного менеджера (глядач — ні)", toViewer.status === 400, toViewer.status);
  const ghost = await call("PATCH", `/api/crm/orders/${mine[0].id}`, OWNER, { assigneeId: "987654321" });
  check("неіснуючого працівника призначити не можна (400)", ghost.status === 400, ghost.status);
  const unassign = await call("PATCH", `/api/crm/orders/${mine[1].id}`, OWNER, { assigneeId: null });
  check("зняти відповідального", unassign.status === 200 && unassign.json.order.assigneeId == null, unassign.json?.order?.assigneeId);
  const vb = await call("POST", "/api/crm/orders/bulk", VT, { ids: [String(mine[0].id)], action: "status", status: "CANCELLED" });
  check("глядач не може масово змінювати (403)", vb.status === 403, vb.status);
  void p3;

  // ── 4. Клієнти: теги, менеджер, безпечне видалення ──────
  const buyerPhone = phone();
  await order("C", 1, {}, OWNER, buyerPhone);
  const buyer = (await call("GET", `/api/crm/clients?q=${encodeURIComponent(buyerPhone.slice(-9))}`, OWNER)).json.items[0];
  const emptyPhones = [phone(), phone()];
  const imp = await call("POST", "/api/crm/clients/import", OWNER, emptyPhones.map((p, i) => ({ phone: p, name: `Порожній ${RUN} ${i}` })));
  check("тестові «порожні» клієнти імпортовані", imp.status === 200, imp.json);
  const empties = (await call("GET", `/api/crm/clients?q=${encodeURIComponent("Порожній " + RUN)}`, OWNER)).json.items;
  const allIds = [String(buyer.id), ...empties.map((c: any) => String(c.id))];
  const tag = await call("POST", "/api/crm/clients/bulk", MT, { ids: allIds, action: "tags", addTags: ["опт"] });
  const buyerAfter = (await call("GET", `/api/crm/clients?q=${encodeURIComponent(buyerPhone.slice(-9))}`, OWNER)).json.items[0];
  check("масово додати тег → сегмент «опт» перераховано", tag.json.done === 3 && buyerAfter.tags.includes("опт") && buyerAfter.segments.includes("опт"), [tag.json.done, buyerAfter.tags, buyerAfter.segments]);
  const untag = await call("POST", "/api/crm/clients/bulk", MT, { ids: allIds, action: "tags", removeTags: ["опт"] });
  const buyer2 = (await call("GET", `/api/crm/clients?q=${encodeURIComponent(buyerPhone.slice(-9))}`, OWNER)).json.items[0];
  check("масово прибрати тег → сегмент зник", untag.json.done === 3 && !buyer2.segments.includes("опт"), buyer2.segments);
  const cas = await call("POST", "/api/crm/clients/bulk", OWNER, { ids: allIds, action: "assign", assigneeId: mid });
  const mineC = await call("GET", "/api/crm/clients?assignee=me", MT);
  check("масово призначити менеджера клієнтам; фільтр «мої»", cas.json.done === 3 && mineC.json.total === 3, [cas.json.done, mineC.json.total]);
  const mdel = await call("POST", "/api/crm/clients/bulk", MT, { ids: allIds, action: "delete" });
  check("менеджер не може видаляти клієнтів (403)", mdel.status === 403, mdel.status);
  const del = await call("POST", "/api/crm/clients/bulk", OWNER, { ids: allIds, action: "delete" });
  check("власник: видалено лише 2 порожніх, клієнт із замовленням збережений", del.json.done === 2 && del.json.skipped["є замовлення"] === 1, del.json);
  const stillBuyer = (await call("GET", `/api/crm/clients?q=${encodeURIComponent(buyerPhone.slice(-9))}`, OWNER)).json.items.length;
  const goneEmpty = (await call("GET", `/api/crm/clients?q=${encodeURIComponent("Порожній " + RUN)}`, OWNER)).json.items.length;
  check("перевірка в базі: покупець є, порожніх немає", stillBuyer === 1 && goneEmpty === 0, [stillBuyer, goneEmpty]);

  console.log(`\nstage7-api: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
