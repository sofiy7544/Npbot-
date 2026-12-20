/**
 * MonoStatementService (виписка ФОП monobank) — без БД, без мережі: підроблені Setting, Redis, fetch. Дані вигадані.
 * Запуск: LOG_LEVEL=fatal npx tsx src/application/use-cases/payments/mono-statement.test.ts
 */
import assert from "node:assert/strict";
import { MonoStatementService, MONO_STATEMENT, type MonoStatementDeps } from "./MonoStatementService.js";
import type { CandidateOrder, StatementItem } from "../../../domain/bank-statement.js";

const TOKEN = "uFakeTokenForTests0000";
const NOW0 = Date.UTC(2026, 11, 19, 12, 0, 0);

function fakeEnv() {
  let now = NOW0;
  const settings = new Map<string, { value: unknown; updatedBy: string | null; updatedAt: Date }>();
  const prisma = {
    setting: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const r = settings.get(where.key);
        return r ? { key: where.key, ...r } : null;
      },
      upsert: async ({ where, create, update }: { where: { key: string }; create: { value: unknown; updatedBy?: string }; update: { value: unknown; updatedBy?: string } }) => {
        const v = settings.has(where.key) ? update : create;
        settings.set(where.key, { value: v.value, updatedBy: v.updatedBy ?? null, updatedAt: new Date(now) });
      },
      create: async ({ data }: { data: { key: string; value: unknown; updatedBy?: string } }) => {
        if (settings.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" });
        settings.set(data.key, { value: data.value, updatedBy: data.updatedBy ?? null, updatedAt: new Date(now) });
      },
      update: async ({ where, data }: { where: { key: string }; data: { value: unknown } }) => {
        const r = settings.get(where.key);
        if (!r) throw new Error("not found");
        r.value = data.value;
      },
      delete: async ({ where }: { where: { key: string } }) => {
        if (!settings.delete(where.key)) throw Object.assign(new Error("not found"), { code: "P2025" });
      },
    },
    auditLog: { create: async () => undefined },
  };
  const kv = new Map<string, string>();
  const redis = {
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    del: async (k: string) => (kv.delete(k) ? 1 : 0),
  };
  const box = { keyId: "test", encrypt: (s: string) => `enc:${Buffer.from(s).toString("base64")}`, decrypt: (b: string) => Buffer.from(b.slice(4), "base64").toString() };
  const calls: string[] = [];
  let statement: StatementItem[] = [];
  let status = 200;
  let accounts = [
    { id: "acc-fop", iban: "UA000000000000000000000000001", currencyCode: 980, type: "fop" },
    { id: "acc-black", iban: "UA000000000000000000000000002", currencyCode: 980, type: "black" },
  ];
  let onFetch: (() => Promise<void>) | null = null;
  const fetchFake = (async (url: string, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>)["X-Token"], TOKEN, "токен лише в заголовку");
    if (onFetch) await onFetch();
    calls.push(String(url).replace("https://api.monobank.ua", ""));
    if (status !== 200) return new Response("{}", { status });
    if (String(url).endsWith("/personal/client-info")) return new Response(JSON.stringify({ name: "Власниченко Олена", accounts }), { status: 200 });
    return new Response(JSON.stringify(statement), { status: 200 });
  }) as typeof fetch;
  const notes: string[] = [];
  const recorded: Array<{ id: bigint; amount: number; actor: string; source: Record<string, unknown> }> = [];
  let orders: CandidateOrder[] = [];
  const faults = { candidates: 0, record: 0, recordAfterWrite: 0, notify: 0, recordedTx: false, refuse: "" };
  const slept: number[] = [];
  const deps: MonoStatementDeps = {
    prisma: prisma as never,
    box,
    redis: redis as never,
    candidates: async (from, to) => {
      if (faults.candidates > 0) {
        faults.candidates--;
        throw Object.assign(new Error("db down: ТЕСТОВИЧЕНКО"), { code: "P1001" });
      }
      return orders.filter((o) => o.createdAt >= from && o.createdAt <= to);
    },
    record: async (id, amount, actor, source) => {
      if (faults.record > 0) {
        faults.record--;
        throw Object.assign(new Error("timeout"), { code: "P1008" });
      }
      if (faults.refuse) return { recorded: false, confirmed: false, reason: faults.refuse };
      recorded.push({ id, amount, actor, source });
      if (faults.recordAfterWrite > 0) {
        faults.recordAfterWrite--;
        throw Object.assign(new Error("stock failed"), { code: "P2034" });
      }
      return { recorded: true, confirmed: false, isPaid: false, prepaidAmount: amount };
    },
    recordedTx: async (txId) => {
      if (faults.recordedTx) throw Object.assign(new Error("db down"), { code: "P1001" });
      const r = recorded.find((x) => x.source.txId === txId);
      return r ? { orderId: r.id, number: `SB-${1000 + Number(r.id)}` } : null;
    },
    notify: async (h) => {
      if (faults.notify > 0) {
        faults.notify--;
        throw new Error("telegram down");
      }
      notes.push(h);
    },
    crmUrl: () => "https://hub.example.com/crm",
    fetch: fetchFake,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  };
  return {
    svc: new MonoStatementService(deps),
    settings, kv, calls, notes, recorded, slept, faults,
    setOnFetch: (f: (() => Promise<void>) | null) => (onFetch = f),
    setNow: (n: number) => (now = n),
    advance: (ms: number) => (now += ms),
    setStatement: (s: StatementItem[]) => (statement = s),
    setStatus: (s: number) => (status = s),
    setAccounts: (a: typeof accounts) => (accounts = a),
    setOrders: (o: CandidateOrder[]) => (orders = o),
  };
}

const order = (n: number, p: Partial<CandidateOrder> = {}): CandidateOrder => ({
  id: BigInt(n), number: `SB-${1000 + n}`, lastName: "Тестовиченко", firstName: "Іван", createdAt: new Date(NOW0 - 3 * 3_600_000),
  paymentType: "COD", total: 2200, shippingCost: 0, prepaidAmount: 0, prepayRequired: 200, isPaid: false, status: "NEW", ...p,
});
const item = (id: string, p: Partial<StatementItem> = {}): StatementItem => ({
  id, time: Math.floor((NOW0 - 30 * 60_000) / 1000), amount: 20_000, currencyCode: 980, description: "Оплата за товар",
  counterName: "ТЕСТОВИЧЕНКО ІВАН", counterIban: "UA009999990000000000000001234", ...p,
});

// 1) Без токена — нічого (вимикач).
{
  const e = fakeEnv();
  const r = await e.svc.tick();
  assert.equal(r.skipped, "no_token");
  assert.equal(e.calls.length, 0, "без токена — жодного запиту до банку");
}

// 2) Токен: зберігається зашифровано, назад — лише перші 4 символи.
{
  const e = fakeEnv();
  await e.svc.setToken(`  ${TOKEN}  `, "crm:owner");
  const raw = JSON.stringify([...e.settings.entries()]);
  assert.ok(!raw.includes(TOKEN), "у Setting токен лише зашифрований");
  const d = await e.svc.describe();
  assert.ok(d.set && d.hint === "uFak" && !JSON.stringify(d).includes(TOKEN), "CRM бачить лише перші 4 символи");
  await e.svc.setToken("", "crm:owner");
  assert.equal((await e.svc.describe()).set, false, "видалення");
}

// 3) Перший прохід: client-info → пауза 61 с → виписка за 48 год; надійний збіг — запис; решта — повідомлення.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setOrders([order(1), order(2, { lastName: "Петренко", total: 3000, prepayRequired: 0, paymentType: "PREPAID" })]);
  e.setStatement([
    item("tx-auto"), // 200 від Тестовиченка → SB-1001
    item("tx-acq", { amount: 500_000, description: "Зарахування за інтернет-еквайринг", counterName: "", counterIban: "" }), // ігнор
    item("tx-own", { amount: 100_000, counterIban: "UA000000000000000000000000002", counterName: "Власниченко Олена" }), // свій рахунок
    item("tx-unknown", { amount: 3000_00, counterName: "СИДОРЕНКО ОЛЕГ", description: "Оплата" }), // 3000: сума збіглась, ознаки немає
    item("tx-out", { amount: -50_000 }),
  ]);
  const r = await e.svc.tick();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(e.calls.map((c) => c.split("/").slice(0, 4).join("/")), ["/personal/client-info", "/personal/statement/acc-fop"], "лише рахунок ФОП у гривнях");
  const from = Number(e.calls[1]!.split("/")[4]);
  assert.equal(from, Math.floor((NOW0 + e.slept[0]! - MONO_STATEMENT.firstLookbackMs) / 1000), "перший запуск — 48 год назад");
  assert.ok(e.slept.length === 1 && e.slept[0]! >= 60_000, "між client-info і випискою ≥ 60 с");
  assert.equal(e.recorded.length, 1);
  assert.ok(e.recorded[0]!.id === 1n && e.recorded[0]!.amount === 200 && e.recorded[0]!.actor === "mono:statement", JSON.stringify(e.recorded[0], (_k, v) => (typeof v === "bigint" ? String(v) : v)));
  assert.ok(e.recorded[0]!.source.iban === "…1234" && e.recorded[0]!.source.txId === "tx-auto", "у подію — лише останні 4 IBAN");
  assert.equal(e.recorded[0]!.source.payer, "ТЕСТОВИЧЕНКО І.", "у подію — прізвище + ініціал, не повне ім'я");
  assert.ok(e.notes.some((n) => n.startsWith("✅ <b>Оплату переказом записано:</b>") && n.includes("SB-1001")), e.notes.join("\n---\n"));
  assert.ok(e.notes.some((n) => n.includes("Надходження на рахунок ФОП: 3 000 ₴") && n.includes("SB-1002")), "3000 від іншої людини без номера — лише підказка");
  assert.equal(r.recorded, 1);
  assert.equal(r.ignored, 3, "еквайринг, свій рахунок, витрата");
  const tx = JSON.stringify(e.settings.get("bank.tx:tx-auto")?.value);
  assert.ok(tx.includes("recorded") && !tx.includes("ТЕСТОВИЧЕНКО") && !tx.includes("UA00"), "bank.tx: без імен і IBAN");
  const st = await e.svc.describe();
  assert.ok(st.accounts.length === 1 && st.accounts[0]!.iban === "…0001" && st.lastOkAt && !st.lastError, JSON.stringify(st));

  // 4) Повтор (вікно перекривається): ті самі операції — вдруге не обробляються.
  e.advance(5 * 60_000);
  const notes0 = e.notes.length;
  const r2 = await e.svc.tick();
  assert.equal(e.recorded.length, 1, "рівно раз на операцію");
  assert.equal(e.notes.length, notes0, "і без повторних повідомлень");
  assert.ok(r2.ok);
  const from2 = Number(e.calls.at(-1)!.split("/")[4]);
  assert.ok(from2 > from && from2 <= Math.floor((NOW0) / 1000), "курсор пішов уперед (з перекриттям)");
  assert.equal(e.calls.filter((c) => c.endsWith("client-info")).length, 1, "рахунки кешуються");
}

// 5) Ручна перевірка: не чекає, повертає waitSec, якщо банк ще не дозволяє запит.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatement([]);
  const r1 = await e.svc.tick({ manual: true });
  assert.ok(!r1.ok && r1.waitSec && r1.waitSec >= 60 && e.calls.length === 1 && e.slept.length === 0, `після client-info ручна перевірка не спить: ${JSON.stringify(r1)}`);
  e.advance(62_000);
  const r2 = await e.svc.tick({ manual: true });
  assert.ok(r2.ok && e.calls.length as number === 2, JSON.stringify(r2));
}

// 6) Поганий токен: пауза + ОДНЕ повідомлення; таймер далі мовчить; новий токен знімає паузу.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatus(401);
  const r = await e.svc.tick();
  assert.equal(r.error, "bad_token");
  assert.equal(e.notes.length, 1);
  e.advance(10 * 60_000);
  assert.equal((await e.svc.tick()).skipped, "paused", "на паузі таймер не стукає в банк");
  e.advance(10 * 60_000);
  await e.svc.tick({ manual: true });
  assert.equal(e.notes.length, 1, "повторна помилка — без нового повідомлення");
  e.setStatus(200);
  await e.svc.setToken(TOKEN, "crm:owner");
  assert.equal((await e.svc.describe()).paused, false, "новий токен — пауза знята");
}

// 7) 429: без повідомлень, наступний запит відкладено.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatus(429);
  const r = await e.svc.tick();
  assert.equal(r.error, "rate_limit");
  assert.equal(e.notes.length, 0);
  assert.ok(Number(e.kv.get("mono:personal:next_call_at")) - NOW0 >= 120_000, "після 429 чекаємо довше");
}

// 8) Немає рахунку ФОП — одне повідомлення.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setAccounts([{ id: "a", iban: "UA000000000000000000000000009", currencyCode: 980, type: "black" }]);
  assert.equal((await e.svc.tick()).error, "no_fop");
  e.advance(7 * 3_600_000);
  await e.svc.tick();
  assert.equal(e.notes.length, 1, "про відсутній ФОП — один раз");
}

// 9) Перший запуск: старі надходження без збігу — одне зведення, а не по повідомленню на кожне.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  const old = Math.floor((NOW0 - 30 * 3_600_000) / 1000);
  e.setStatement([1, 2, 3].map((i) => item(`old-${i}`, { time: old + i, amount: (500 + i) * 100, counterName: "СИДОРЕНКО ОЛЕГ" })));
  await e.svc.tick();
  assert.equal(e.notes.length, 1, e.notes.join("\n"));
  assert.ok(e.notes[0]!.includes("кількість надходжень: 3"));
}

// 10) Повна сторінка (500): наступний прохід дочитує старішу частину вікна, потім продовжує з місця старту.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  const t0 = Math.floor(NOW0 / 1000);
  e.setStatement(Array.from({ length: 500 }, (_, i) => item(`p-${i}`, { amount: -100, time: t0 - 100 - i })));
  await e.svc.tick();
  const cur = e.settings.get("mono.statement.cursor:acc-fop")!.value as { from: number; to?: number; resume?: number };
  const firstTo = Number(e.calls.at(-1)!.split("/").at(-1));
  assert.ok(cur.to === t0 - 599 && cur.resume === firstTo, JSON.stringify(cur));
  e.setStatement([]);
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.ok(e.calls.at(-1)!.endsWith(`/${cur.from}/${t0 - 599}`), e.calls.at(-1));
  const cur2 = e.settings.get("mono.statement.cursor:acc-fop")!.value as { from: number; to?: number };
  assert.ok(cur2.to === undefined && cur2.from === firstTo - MONO_STATEMENT.overlapSec, JSON.stringify(cur2));
}

// Спільне: увімкнений сервіс, рахунки вже прочитані, банк знову дозволяє запит.
async function ready(e: ReturnType<typeof fakeEnv>) {
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatement([]);
  await e.svc.tick();
  e.advance(5 * 60_000);
}
const status = (e: ReturnType<typeof fakeEnv>, id: string) => (e.settings.get(`bank.tx:${id}`)?.value as { status?: string } | undefined)?.status;

// 11) Помилка обробки (база впала) — claim знято, курсор тримаємо, наступний прохід повторює й записує.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  const it = item("tx-err", { time: Math.floor((NOW0 + 60_000) / 1000) });
  e.setStatement([it]);
  e.faults.candidates = 1;
  const r = await e.svc.tick();
  assert.equal(r.retry, 1, JSON.stringify(r));
  assert.equal(e.settings.has("bank.tx:tx-err"), false, "claim знято — повторимо");
  assert.equal(e.notes.length, 0, "перша невдача — ще без повідомлення");
  const cur = e.settings.get("mono.statement.cursor:acc-fop")!.value as { from: number };
  assert.ok(cur.from <= it.time, "курсор не відпускаємо далі невдалої операції");
  assert.equal((await e.svc.describe()).lastError, "item_failed");
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "наступний прохід записав");
  assert.equal(status(e, "tx-err"), "recorded");
}

// 12) Три невдачі поспіль — одне повідомлення «⚠️ помилка обробки», status error, більше не повторюємо.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  e.setStatement([item("tx-err3", { time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.candidates = 3;
  for (let i = 0; i < 3; i++) {
    await e.svc.tick();
    e.advance(5 * 60_000);
  }
  assert.equal(e.notes.length, 1, e.notes.join("\n"));
  assert.ok(e.notes[0]!.includes("⚠️ помилка обробки") && e.notes[0]!.includes("Надходження на рахунок ФОП: 200 ₴"), e.notes[0]);
  assert.equal(status(e, "tx-err3"), "error");
  await e.svc.tick();
  assert.equal(e.notes.length, 1, "після здачі — без повторів");
  assert.equal(e.recorded.length, 0);
}

// 13) Збій ПІСЛЯ запису (подія payment_recorded є) — не записуємо вдруге, повідомляємо «записано».
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  e.setStatement([item("tx-mid", { time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.recordAfterWrite = 1;
  await e.svc.tick();
  assert.equal(e.recorded.length, 1);
  assert.equal(status(e, "tx-mid"), "recorded");
  assert.ok(e.notes.some((n) => n.startsWith("✅") && n.includes("SB-1001") && n.includes("перевірте")), e.notes.join("\n"));
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "рівно раз");
}

// 14) Збій посеред запису, а перевірити подію неможливо — НЕ повторюємо (щоб не записати двічі), одразу людям.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  e.setStatement([item("tx-unk", { time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.record = 1;
  e.faults.recordedTx = true;
  await e.svc.tick();
  assert.equal(status(e, "tx-unk"), "error");
  assert.ok(e.notes.length === 1 && e.notes[0]!.includes("⚠️ помилка обробки"), e.notes.join("\n"));
  e.faults.recordedTx = false;
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 0, "без автоматичного повтору");
}

// 15) Збій запису ДО запису (подія відсутня) — повтор безпечний.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  e.setStatement([item("tx-rec", { time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.record = 1;
  await e.svc.tick();
  assert.equal(e.settings.has("bank.tx:tx-rec"), false);
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1);
  assert.equal(status(e, "tx-rec"), "recorded");
}

// 16) Telegram не прийняв повідомлення — notify_failed, лічильник у стані, наступний прохід надсилає ще раз.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(2, { lastName: "Петренко", total: 3000, prepayRequired: 0, paymentType: "PREPAID" })]);
  e.setStatement([item("tx-nf", { amount: 3000_00, counterName: "СИДОРЕНКО ОЛЕГ", description: "Оплата", time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.notify = 1;
  const r = await e.svc.tick();
  assert.equal(r.notifyFailed, 1);
  assert.equal(status(e, "tx-nf"), "notify_failed");
  const d = await e.svc.describe();
  assert.ok(d.lastError === "notify_failed" && d.stats.notifyFailed === 1, JSON.stringify(d));
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.ok(e.notes.length === 1 && e.notes[0]!.includes("3 000 ₴") && e.notes[0]!.includes("SB-1002"), e.notes.join("\n"));
  assert.equal(status(e, "tx-nf"), "notified");
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.notes.length, 1, "після успіху — без повторів");
}

// 17) «hold»: не займаємо й не повідомляємо; коли операція остаточна (той самий id) — записуємо.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  const t = Math.floor((NOW0 + 60_000) / 1000);
  e.setStatement([item("tx-hold", { time: t, hold: true })]);
  await e.svc.tick();
  assert.equal(e.settings.has("bank.tx:tx-hold"), false, "hold — не claim");
  assert.equal(e.notes.length, 0);
  const cur = e.settings.get("mono.statement.cursor:acc-fop")!.value as { from: number };
  assert.ok(cur.from <= t, "курсор тримаємо до остаточної операції");
  e.advance(60 * 60_000);
  e.setStatement([item("tx-hold", { time: t, hold: false })]);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "остаточна операція — записано");
}

// 18) Поганий токен + «Перевірити зараз», коли банк ще не дозволяє запит, — пауза НЕ знімається, друге повідомлення не йде.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatement([]);
  await e.svc.tick();
  e.advance(5 * 60_000);
  e.setStatus(401);
  await e.svc.tick();
  assert.equal(e.notes.length, 1);
  e.setStatus(200);
  const m = await e.svc.tick({ manual: true }); // < 61 с після запиту — лише waitSec
  assert.ok(m.waitSec, JSON.stringify(m));
  assert.equal((await e.svc.describe()).paused, true, "без справжньої відповіді 2xx пауза лишається");
  e.advance(5 * 60_000);
  e.setStatus(401);
  assert.equal((await e.svc.tick()).skipped, "paused");
  assert.equal(e.notes.length, 1, "одне повідомлення");
  // Справжня відповідь 2xx (новий токен у банку дійсний) знімає паузу.
  e.setStatus(200);
  e.advance(2 * 60_000);
  const ok = await e.svc.tick({ manual: true }); // client-info відповів 200 (далі — «зачекайте» перед випискою)
  assert.ok(e.calls.at(-1)!.endsWith("/personal/client-info"), JSON.stringify(ok));
  assert.equal((await e.svc.describe()).paused, false, "справжня відповідь 2xx — пауза знята");
}

// 19) Власник зберіг новий токен, поки йшов запит зі старим (401), — новий токен на паузу не ставимо.
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  e.setStatus(401);
  e.setOnFetch(async () => {
    e.setOnFetch(null);
    e.settings.set("secret.mono_personal_token", { value: { box: `enc:${Buffer.from("uNewTokenForTests0000").toString("base64")}`, keyId: "test" }, updatedBy: "crm:owner", updatedAt: new Date(NOW0) });
  });
  const r = await e.svc.tick();
  assert.equal(r.error, "token_changed");
  assert.equal((await e.svc.describe()).paused, false);
  assert.equal(e.notes.length, 0);
}

// 20) Сервер не читав виписку понад 31 добу — одне повідомлення адмінам про пропущений період.
{
  const e = fakeEnv();
  await ready(e);
  e.advance(40 * 86_400_000);
  await e.svc.tick();
  assert.equal(e.notes.length, 1, e.notes.join("\n"));
  assert.ok(e.notes[0]!.includes("НЕ перевірено") && e.notes[0]!.includes("31 добу"), e.notes[0]);
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.notes.length, 1, "один раз");
}

// 21) Перший запуск із повною сторінкою: «тихо» й на другій сторінці (одне зведення на сторінку, не поштучно).
{
  const e = fakeEnv();
  await e.svc.setToken(TOKEN, "crm:owner");
  const t0 = Math.floor((NOW0 - 20 * 3_600_000) / 1000);
  e.setStatement(Array.from({ length: 500 }, (_, i) => item(`q-${i}`, { amount: (700 + i) * 100, time: t0 - i, counterName: "СИДОРЕНКО ОЛЕГ" })));
  await e.svc.tick();
  assert.equal(e.notes.length, 1, "одне зведення");
  const cur = e.settings.get("mono.statement.cursor:acc-fop")!.value as { first?: boolean; to?: number };
  assert.ok(cur.first === true && cur.to === t0 - 499, JSON.stringify(cur));
  e.setStatement([1, 2, 3].map((i) => item(`q2-${i}`, { amount: (300 + i) * 100, time: t0 - 600 - i, counterName: "СИДОРЕНКО ОЛЕГ" })));
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.notes.length, 2, e.notes.join("\n"));
  assert.ok(e.notes[1]!.includes("кількість надходжень: 3"), "друга сторінка першого запуску — теж зведення");
  const cur2 = e.settings.get("mono.statement.cursor:acc-fop")!.value as { first?: boolean; to?: number };
  assert.ok(cur2.first === undefined && cur2.to === undefined, JSON.stringify(cur2));
}

// 22) Уся повна сторінка — одна секунда: не читаємо ту саму сторінку вічно, крок назад + повідомлення.
{
  const e = fakeEnv();
  await ready(e);
  const t = Math.floor(NOW0 / 1000);
  e.setStatement(Array.from({ length: 500 }, (_, i) => item(`s-${i}`, { amount: -100, time: t })));
  await e.svc.tick();
  const to1 = Number(e.calls.at(-1)!.split("/").at(-1));
  const cur = e.settings.get("mono.statement.cursor:acc-fop")!.value as { to?: number };
  assert.ok(cur.to === undefined || cur.to < to1, JSON.stringify(cur));
  // Другий прохід читає [from, t] — і знову 500 операцій з часом t (= to): крок на 1 с назад + повідомлення.
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.ok(e.calls.at(-1)!.endsWith(`/${t}`), e.calls.at(-1));
  assert.ok(e.notes.some((n) => n.includes("за одну секунду")), e.notes.join("\n"));
  const cur2 = e.settings.get("mono.statement.cursor:acc-fop")!.value as { to?: number };
  assert.equal(cur2.to, t - 1, JSON.stringify(cur2));
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.ok(e.calls.at(-1)!.endsWith(`/${t - 1}`), "не та сама сторінка вдруге: " + e.calls.at(-1));
}

// 23) Журнал: текст помилки бази (з ім'ям платника) не потрапляє — лише код.
{
  const { errCode } = await import("./MonoStatementService.js");
  assert.equal(errCode(Object.assign(new Error("Argument payer: ТЕСТОВИЧЕНКО ІВАН"), { code: "P2009" })), "P2009");
  assert.equal(errCode(new TypeError("fetch failed ТЕСТОВИЧЕНКО")), "TypeError");
}

// 24) OrderService відмовився записати (замовлення саме оплатили / скасували) — повідомлення з правильною причиною.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  e.setStatement([item("tx-ref", { time: Math.floor((NOW0 + 60_000) / 1000) })]);
  e.faults.refuse = "already_paid";
  const r = await e.svc.tick();
  assert.equal(r.recorded, 0);
  assert.equal(e.recorded.length, 0);
  assert.equal(e.notes.length, 1, e.notes.join("\n"));
  assert.ok(e.notes[0]!.includes("записати автоматично не вдалося") && e.notes[0]!.includes("замовлення вже оплачене"), e.notes[0]);
  assert.ok(!e.notes[0]!.includes("немає ні номера"), "не «немає ні номера, ні прізвища»");
  const v = e.settings.get("bank.tx:tx-ref")!.value as { status?: string; reason?: string };
  assert.ok(v.status === "notified" && v.reason === "record_refused", JSON.stringify(v));
}

// 25) Сервер упав посеред обробки (claim "pending" лишився): за 15 хв — дообробляємо, а не губимо мовчки.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  const it = item("tx-crash", { time: Math.floor((NOW0 + 60_000) / 1000) });
  e.settings.set("bank.tx:tx-crash", { value: { amount: 200, time: it.time, status: "pending", at: NOW0 }, updatedBy: "mono:statement", updatedAt: new Date(NOW0) });
  e.setStatement([it]);
  e.setNow(NOW0 + 5 * 60_000);
  const n0 = e.calls.length;
  await e.svc.tick();
  assert.ok(e.calls.length > n0 && e.calls.at(-1)!.includes("/personal/statement/"), "виписку прочитано");
  assert.equal(e.recorded.length, 0, "свіжий pending — це живий прохід, не чіпаємо");
  e.advance(15 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "завислий claim дообробили");
  assert.equal(status(e, "tx-crash"), "recorded");
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "рівно раз");
}
// 25b) Завислий claim, а оплату вже записано (подія є) — не записуємо вдруге, лише повідомляємо.
{
  const e = fakeEnv();
  await ready(e);
  e.setOrders([order(1)]);
  const it = item("tx-crash2", { time: Math.floor((NOW0 + 60_000) / 1000) });
  e.recorded.push({ id: 1n, amount: 200, actor: "mono:statement", source: { txId: "tx-crash2" } });
  e.settings.set("bank.tx:tx-crash2", { value: { amount: 200, time: it.time, status: "pending", at: NOW0 - 3_600_000 }, updatedBy: "mono:statement", updatedAt: new Date(NOW0) });
  e.setStatement([it]);
  e.advance(5 * 60_000);
  await e.svc.tick();
  assert.equal(e.recorded.length, 1, "не вдруге");
  assert.ok(e.notes.some((n) => n.startsWith("✅") && n.includes("SB-1001")), e.notes.join("\n"));
  assert.equal(status(e, "tx-crash2"), "recorded");
}

console.log("mono-statement: OK");
