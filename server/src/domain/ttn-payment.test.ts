/**
 * 19.12.2026 (аудит): ТТН і оплата — без БД.
 *   1) shop-rules prepaidUnpaid: повна оплата без грошей → сума до сплати (ТТН не створюємо); наложку не чіпає.
 *   2) Картка Posta (group-posts): «Оплачено» — лише коли справді оплачено; інакше «НЕ ОПЛАЧЕНО — до сплати N ₴».
 *   3) НП: InternetDocument.save не повторюється після тайм-ауту / мережі / 5xx (дубль ТТН), довідники — повторюються;
 *      картка «Не вдалося» тоді просить перевірити кабінет НП.
 * Run: npx tsx src/domain/ttn-payment.test.ts
 */
import { prepaidUnpaid, prepaidUnpaidMessage, codPaidShortfall } from "./shop-rules.js";
import { codOf, moneyLine, ttnDoneText, ttnFailedText, ttnRequestText, type TtnOrderView } from "./group-posts.js";
import { NovaPoshtaHttpClient, npMaybeCreated, npRetrySafe } from "../infrastructure/nova-poshta/NovaPoshtaHttpClient.js";
import type { AppConfig } from "../shared/config.js";
import type { FailedRequestRepository, NpCacheRepository } from "../application/ports/repositories.js";
import { AppError } from "../shared/result.js";

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean, extra?: unknown) {
  if (cond) passed++;
  else {
    failed++;
    console.log(`❌ ${label}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 400));
  }
}

// ── 1) prepaidUnpaid ─────────────────────────────────────────
const m = { paymentType: "PREPAID", isPaid: false, total: 2400, shippingCost: 0, prepaidAmount: 0 };
check("повна оплата, не оплачено → уся сума", prepaidUnpaid(m) === 2400, prepaidUnpaid(m));
check("ONLINE, не оплачено → уся сума", prepaidUnpaid({ ...m, paymentType: "ONLINE" }) === 2400);
check("частково сплачено → решта", prepaidUnpaid({ ...m, prepaidAmount: 400 }) === 2000);
check("сплачено більше суми → 0 (не мінус)", prepaidUnpaid({ ...m, prepaidAmount: 3000 }) === 0);
check("сплачено всю суму товарів → 0", prepaidUnpaid({ ...m, prepaidAmount: 2400 }) === 0);
check("старе замовлення з доставкою в сумі → лише товари", prepaidUnpaid({ ...m, total: 2480, shippingCost: 80 }) === 2400);
check("«оплачено» → 0", prepaidUnpaid({ ...m, isPaid: true }) === 0);
check("наложка (не оплачена) → 0 — її правила не чіпаємо", prepaidUnpaid({ ...m, paymentType: "COD" }) === 0);
check("наложка «оплачено» → 0 (для неї codPaidShortfall)", prepaidUnpaid({ ...m, paymentType: "COD", isPaid: true }) === 0 && codPaidShortfall({ ...m, paymentType: "COD", isPaid: true, prepaidAmount: 200 }) === 2200);
const msg = prepaidUnpaidMessage(2400);
check("текст відмови: сума, «Позначити оплаченим», наложка", msg.includes("2400 ₴") && msg.includes("Позначити оплаченим") && msg.includes("Накладений платіж"), msg);

// ── 2) Картка Posta ──────────────────────────────────────────
const view: TtnOrderView = {
  number: "SB-9001", firstName: "Тест", lastName: "Клієнт", phone: "+380670000000", cityName: "Одеса",
  deliveryType: "NP_BRANCH", warehouseNumber: "5", warehouseText: null, courierAddress: null,
  paymentType: "PREPAID", isPaid: false, total: 2400, shippingCost: 0, prepaidAmount: 0,
  items: [{ name: "Quencher 40oz", color: "Rose", qty: 1 }],
};
const unpaidCard = ttnRequestText(view, "Власник");
check("картка: повна оплата без грошей → НЕ ОПЛАЧЕНО, сума, без «Оплачено»", unpaidCard.includes("НЕ ОПЛАЧЕНО") && unpaidCard.includes("2 400 ₴") && !unpaidCard.includes("💳 Оплачено"), unpaidCard);
check("картка: частково сплачено → до сплати решта", moneyLine({ ...view, prepaidAmount: 1000 }).includes("1 400 ₴"), moneyLine({ ...view, prepaidAmount: 1000 }));
check("картка: повна оплата й «оплачено» → «Оплачено — без накладеного платежу»", moneyLine({ ...view, isPaid: true }) === "💳 Оплачено — без накладеного платежу");
check("картка: наложка → як і раніше", codOf({ ...view, paymentType: "COD", prepaidAmount: 200 }) === 2200 && moneyLine({ ...view, paymentType: "COD", prepaidAmount: 200 }) === "💳 Накладений платіж: 2 200 ₴");
check("картка: наложка «оплачено повністю» → «Оплачено»", moneyLine({ ...view, paymentType: "COD", isPaid: true, prepaidAmount: 2400 }).startsWith("💳 Оплачено"));
check("картка «ТТН створено» теж каже правду", ttnDoneText(view, "20450000000000", "Адмін").includes("НЕ ОПЛАЧЕНО"));

const failPlain = ttnFailedText({ ...view, isPaid: true }, "Відділення не знайдено");
check("«Не вдалося» (звичайна помилка) → «Виправте…», без кабінету НП", failPlain.includes("Виправте замовлення") && !failPlain.includes("кабінет НП"), failPlain);
const failMaybe = ttnFailedText({ ...view, isPaid: true }, "NP timeout", { maybeCreated: true });
check("«Не вдалося» після тайм-ауту → «перевірте кабінет НП — ТТН могла створитися»", failMaybe.includes("перевірте кабінет НП — ТТН могла створитися") && !failMaybe.includes("Виправте замовлення"), failMaybe);

// ── 3) НП: без повтору створення ТТН ─────────────────────────
check("save — без повторів; довідники, трекінг, delete — з повторами",
  !npRetrySafe("InternetDocument", "save") && npRetrySafe("Address", "getWarehouses") && npRetrySafe("TrackingDocument", "getStatusDocuments") && npRetrySafe("InternetDocument", "delete"));
check("тайм-аут / мережа / 5xx → ТТН могла створитися",
  npMaybeCreated(new AppError("np.timeout", "t")) && npMaybeCreated(new AppError("np.network_error", "n")) && npMaybeCreated(new AppError("np.api_error", "h", { status: 502 })));
check("4xx / бізнес-помилка НП → ні",
  !npMaybeCreated(new AppError("np.api_error", "h", { status: 400 })) && !npMaybeCreated(new AppError("np.api_error", "RecipientName incorrect")));

async function npClientChecks() {
  const prevMock = process.env.NP_MOCK_MODE;
  process.env.NP_MOCK_MODE = "false";
  const realFetch = globalThis.fetch;
  const cfg = {
    NODE_ENV: "test", NP_API_KEY: "fake-test-key", NP_API_URL: "https://np.invalid/v2.0/json/", NP_API_TIMEOUT_MS: 200,
    NP_API_MAX_RETRIES: 2, NP_API_RATE_LIMIT_PER_SEC: 50,
    NP_SENDER_CITY_REF: "c", NP_SENDER_WAREHOUSE_REF: "w", NP_SENDER_REF: "s", NP_SENDER_CONTACT_REF: "sc", NP_SENDER_PHONE: "+380670000001",
    NP_DEFAULT_WEIGHT_KG: 0.6, NP_DEFAULT_VOLUME_M3: 0.0004, NP_DEFAULT_DESCRIPTION: "Термокухоль",
  } as unknown as AppConfig;
  const cache = { get: async () => null, set: async () => undefined, delete: async () => undefined, sweepExpired: async () => 0 } as unknown as NpCacheRepository;
  const failedRepo = { log: async () => undefined } as unknown as FailedRequestRepository;
  const np = new NovaPoshtaHttpClient(cfg, cache, failedRepo);
  const input = {
    recipientName: "Клієнт Тест", recipientPhone: "+380670000000", cityRecipientRef: "city", warehouseRecipientRef: "wh",
    weightKg: 1, cost: 2400, description: "Quencher", serviceType: "WarehouseWarehouse" as const,
    paymentMethod: "Cash" as const, payerType: "Recipient" as const,
  };
  let calls = 0;
  const methods: string[] = [];
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const useFetch = (fn: (body: { calledMethod: string }, signal?: AbortSignal) => Promise<Response>) => {
    calls = 0; methods.length = 0;
    globalThis.fetch = (async (_url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
      calls++;
      const b = JSON.parse(String(init?.body ?? "{}"));
      methods.push(b.calledMethod);
      return fn(b, init?.signal);
    }) as typeof fetch;
  };
  try {
    useFetch(async () => json({ error: "bad gateway" }, 502));
    const r5 = await np.createTtn(input);
    check("save + 5xx → одна спроба, «ТТН могла створитися»", !r5.ok && calls === 1 && r5.error.context.maybeCreated === true && r5.error.message.includes("Перевірте кабінет НП"), { calls, r5 });

    useFetch(async () => { throw new TypeError("fetch failed"); });
    const rn = await np.createTtn(input);
    check("save + обрив мережі → одна спроба, «ТТН могла створитися»", !rn.ok && calls === 1 && rn.error.context.maybeCreated === true, { calls, rn });

    useFetch((_b, signal) => new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const rt = await np.createTtn(input);
    check("save + тайм-аут → одна спроба, «ТТН могла створитися»", !rt.ok && calls === 1 && rt.error.code === "np.timeout" && rt.error.context.maybeCreated === true, { calls, rt });

    useFetch(async () => json({ success: false, data: [], errors: ["RecipientName incorrect"], warnings: [] }));
    const rb = await np.createTtn(input);
    check("save + помилка НП (бізнес) → без «могла створитися»", !rb.ok && calls === 1 && rb.error.context.maybeCreated !== true && !rb.error.message.includes("кабінет НП"), { calls, rb });

    let first = true;
    useFetch(async () => {
      if (first) { first = false; return json({ success: false, data: [], errors: ["To many requests"], warnings: [] }); }
      return json({ success: true, data: [{ Ref: "ref-1", CostOnSite: 70, EstimatedDeliveryDate: "20.12.2026", IntDocNumber: "20450000000001" }], errors: [], warnings: [] });
    });
    const rok = await np.createTtn(input);
    check("save + «To many requests» → повтор (документ не створено) і ТТН", rok.ok && rok.value.ttn === "20450000000001" && calls === 2, { calls, rok });

    useFetch(async () => json({ error: "bad gateway" }, 502));
    const tr = await np.trackTtn("20450000000001", "+380670000000");
    check("трекінг + 5xx → повтори як раніше (1 + NP_API_MAX_RETRIES)", !tr.ok && calls === 3 && methods.every((x) => x === "getStatusDocuments"), { calls });
  } finally {
    globalThis.fetch = realFetch;
    if (prevMock === undefined) delete process.env.NP_MOCK_MODE;
    else process.env.NP_MOCK_MODE = prevMock;
  }
}

npClientChecks()
  .catch((e) => { failed++; console.log("❌ npClientChecks threw", String(e)); })
  .finally(() => {
    console.log(`ttn-payment: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
