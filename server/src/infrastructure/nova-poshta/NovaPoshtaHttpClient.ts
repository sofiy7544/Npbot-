/**
 * Production Nova Poshta HTTP client.
 *
 * Features:
 *   - Token-bucket rate limiter (NP allows ~10 req/sec free tier)
 *   - Exponential backoff retries (3 attempts) on 5xx/network/timeout — except InternetDocument.save (npRetrySafe)
 *   - Redis cache for city/warehouse lookups (TTL 7d — refs are stable)
 *   - Per-request timeout (10s default, configurable)
 *   - AbortController on hot-path so we never hang
 *   - Structured failure logging with request/response audit
 *   - Mock mode (no NP_API_KEY) returns realistic fake data
 */
import { rankWarehouses } from "../../domain/np-warehouses.js";
import { rankCities, type CityEntry } from "../../domain/np-cities.js";
import { createHash } from "node:crypto";
import type {
  NovaPoshtaClient,
  NpCity,
  NpWarehouse,
  WarehouseKind,
  CreateTtnInput,
  CreateTtnOutput,
} from "../../application/ports/nova-poshta.js";
import type { NpCacheRepository, FailedRequestRepository } from "../../application/ports/repositories.js";
import { type Result, ok, err, AppError, isRetryable } from "../../shared/result.js";
import { makeLogger } from "../../shared/logger.js";
import { loadConfig, type AppConfig } from "../../shared/config.js";
import { isMockMode, mockFindCity, mockFindWarehouse, mockCreateTtn, mockTestApiKey, mockSearchCities, mockListWarehouses } from "./np-mock.js";
import { npDate, npDescription, npRecipientName } from "../../domain/np-document.js";

const log = makeLogger("np-client");

const POSTOMAT_TYPE_REF = "f9316480-5f2d-425d-bc2c-ac7cd29decf0";
const BRANCH_TYPE_REF = "841339c7-591a-42e2-8233-7a0a00f0ed6f";

/**
 * 18.12.2026: повні довідники НП (усі міста, усі відділення міста) — у пам'яті сервера й копією в NpCacheEntry.
 * Раніше: поштомати — лише перші 1000 (у Києві їх ≈7500), відділення — лише тип «Поштове» (без вантажних,
 * напр. №1 у Києві), міста — у порядку НП (за алфавітом). Довідник свіжий 12 год, далі оновлюється у фоні,
 * а клієнт тим часом отримує попередню копію (без очікування).
 */
const DIR_FRESH_MS = 12 * 3600_000;
const DIR_KEEP_S = 7 * 86_400;
const DIR_MEMORY_MAX = 300;

/** НП обмежує частоту запитів і відповідає success:false «To many requests» — це варто повторити. */
export function isThrottled(json: { errors?: string[]; warnings?: string[] }): boolean {
  return [...(json.errors ?? []), ...(json.warnings ?? [])].some((m) => /many requests/i.test(m));
}

/**
 * 19.12.2026 (аудит): InternetDocument.save створює ТТН і не має ключа ідемпотентності. Після тайм-ауту / обриву / 5xx
 * НП могла вже створити ТТН — повтор дав би дубль у кабінеті НП. Тому save — одна спроба (крім «To many requests»:
 * це відмова НП, документ не створено). Довідники, трекінг, delete — повторюються, як і раніше.
 */
export function npRetrySafe(modelName: string, method: string): boolean {
  return !(modelName === "InternetDocument" && method === "save");
}

/** Відповіді НП не дочекались (тайм-аут, мережа, 5xx) — результат невідомий: ТТН могла створитися. */
export function npMaybeCreated(e: AppError): boolean {
  if (e.code === "np.timeout" || e.code === "np.network_error") return true;
  const status = e.context?.status;
  return e.code === "np.api_error" && typeof status === "number" && status >= 500;
}
type NpRawWarehouse = { Ref: string; Number: string; Description: string; ShortAddress: string; CityRef: string; TypeOfWarehouse: string };
type NpRawCity = { Ref: string; Description: string; DescriptionRu: string; Area: string; AreaDescription: string; SettlementTypeDescription?: string };

type NpResponse<T> = {
  success: boolean;
  data: T[];
  errors: string[];
  warnings: string[];
  info?: unknown;
};

// ─────────────────────────────────────────────────────────────────────
// Token-bucket rate limiter (in-process; for multi-instance use Redis)
// ─────────────────────────────────────────────────────────────────────
class RateLimiter {
  private tokens: number;
  private lastRefill = Date.now();
  constructor(private readonly capacity: number, private readonly refillPerSec: number) {
    this.tokens = capacity;
  }
  async acquire(): Promise<void> {
    for (;;) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const waitMs = Math.ceil((1 - this.tokens) / this.refillPerSec * 1000);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  private refill() {
    const now = Date.now();
    const delta = (now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + delta * this.refillPerSec);
    this.lastRefill = now;
  }
}

export class NovaPoshtaHttpClient implements NovaPoshtaClient {
  private readonly cfg: AppConfig;
  private readonly limiter: RateLimiter;
  /** Довідники в пам'яті: ключ → { коли завантажено, дані }. */
  private readonly dir = new Map<string, { at: number; value: unknown }>();
  /** Довідники, що зараз завантажуються (щоб 20 одночасних запитів не качали те саме 20 разів). */
  private readonly loading = new Map<string, Promise<Result<unknown>>>();

  constructor(
    cfg: AppConfig,
    private readonly cache: NpCacheRepository,
    private readonly failedRepo: FailedRequestRepository,
  ) {
    this.cfg = cfg;
    this.limiter = new RateLimiter(cfg.NP_API_RATE_LIMIT_PER_SEC * 2, cfg.NP_API_RATE_LIMIT_PER_SEC);
  }

  /**
   * Етап 10: довідники (міста, відділення) — НІКОЛИ не тестові в продакшені. Без ключа НП
   * Address.getCities / getWarehouses працюють і з порожнім apiKey (перевірено на api.novaposhta.ua) —
   * тоді питаємо справжню НП без ключа (кеш у Redis). Тестові дані — лише поза продакшеном.
   */
  private lookupsMock(): boolean {
    return this.cfg.NODE_ENV !== "production" && isMockMode();
  }

  /** Ключ для запитів-довідників: справжній, або порожній (безключовий режим НП) у продакшені без ключа. */
  private lookupKey(): string {
    return isMockMode() ? "" : this.cfg.NP_API_KEY;
  }

  /** Довідники — кеш 12 год у безключовому режимі (НП може обмежувати такі запити), інакше як налаштовано. */
  private lookupTtl(): number {
    return isMockMode() ? Math.min(this.cfg.REDIS_CACHE_NP_TTL_S, 12 * 3600) : this.cfg.REDIS_CACHE_NP_TTL_S;
  }

  // ── Public API ──────────────────────────────────────────────

  async findCity(query: string): Promise<Result<NpCity | null>> {
    if (this.lookupsMock()) {
      const m = await mockFindCity(query);
      return ok(m ? this.mapMockCity(m) : null);
    }

    const cacheKey = this.hash("findCity", { query });
    const cached = await this.cache.get(cacheKey).catch(() => null);
    if (cached) return ok(cached as NpCity | null);

    const r = await this.call<{ Ref: string; Description: string; DescriptionRu: string; Area: string; AreaDescription: string }>(
      "Address",
      "getCities",
      { FindByString: query, Limit: "5" },
      this.lookupKey(),
    );
    if (!r.ok) return err(r.error);

    const exact = r.value.data.find((c) => c.Description.toLowerCase() === query.toLowerCase());
    const chosen = exact ?? r.value.data[0];
    const result: NpCity | null = chosen
      ? { ref: chosen.Ref, description: chosen.Description, descriptionRu: chosen.DescriptionRu, area: chosen.AreaDescription ?? "", areaRef: chosen.Area }
      : null;

    await this.cache.set(cacheKey, "findCity", { query }, result, this.lookupTtl()).catch(() => {});
    return ok(result);
  }

  async searchCities(query: string, limit = 10): Promise<Result<NpCity[]>> {
    const q = query.trim();
    if (q.length < 2) return ok([]);
    if (this.lookupsMock()) return ok(mockSearchCities(q, limit).map((c) => this.mapMockCity(c)));

    // 18.12.2026: увесь довідник у пам'яті + правильний порядок (domain/np-cities.ts); НП — лише якщо довідник недоступний.
    const all = await this.cityDirectory();
    if (all.ok && all.value.length) {
      return ok(rankCities(all.value, q, limit).map((c) => ({ ref: c.ref, description: c.description, descriptionRu: c.descriptionRu, area: c.area, areaRef: c.areaRef })));
    }

    const args = { q: q.toLowerCase(), limit };
    const cacheKey = this.hash("searchCities", args);
    const cached = await this.cache.get(cacheKey).catch(() => null);
    if (cached) return ok(cached as NpCity[]);

    const r = await this.call<{ Ref: string; Description: string; DescriptionRu: string; Area: string; AreaDescription: string }>(
      "Address",
      "getCities",
      { FindByString: q, Limit: String(limit) },
      this.lookupKey(),
    );
    if (!r.ok) return err(r.error);
    const result: NpCity[] = r.value.data.map((c) => ({
      ref: c.Ref, description: c.Description, descriptionRu: c.DescriptionRu, area: c.AreaDescription ?? "", areaRef: c.Area,
    }));
    await this.cache.set(cacheKey, "searchCities", args, result, this.lookupTtl()).catch(() => {});
    return ok(result);
  }

  async listWarehouses(opts: { cityRef: string; kind: WarehouseKind; query?: string; limit?: number }): Promise<Result<NpWarehouse[]>> {
    const limit = opts.limit ?? 50;
    const isPostomat = opts.kind === "postomat";
    if (this.lookupsMock()) {
      return ok(mockListWarehouses({ cityRef: opts.cityRef, type: opts.kind, query: opts.query, limit })
        .map((m) => this.mapMockWarehouse(m, { cityRef: opts.cityRef, isPostomat })));
    }

    // Увесь список міста (усі типи, усі сторінки) — у пам'яті; фільтр і порядок — у нас (НП не шукає за текстом надійно).
    const r = await this.cityWarehouses(opts.cityRef);
    if (!r.ok) return err(r.error);
    const all = r.value.filter((w) => w.isPostomat === isPostomat);
    return ok(rankWarehouses(all, opts.query, limit));
  }

  async findWarehouse(opts: { cityRef: string; number: string; isPostomat: boolean }): Promise<Result<NpWarehouse | null>> {
    if (this.lookupsMock()) {
      const m = await mockFindWarehouse({ cityRef: opts.cityRef, number: opts.number, type: opts.isPostomat ? "postomat" : "branch" });
      return ok(m ? this.mapMockWarehouse(m, opts) : null);
    }

    // 18.12.2026: з повного списку міста (раніше — перші 500 одного типу, тож багато поштоматів «не знайдено»).
    const r = await this.cityWarehouses(opts.cityRef);
    if (!r.ok) return err(r.error);
    return ok(r.value.find((w) => w.isPostomat === opts.isPostomat && w.number === opts.number) ?? null);
  }

  /**
   * Заздалегідь завантажити довідник міст і відділення найбільших міст — щоб перший клієнт після
   * перезапуску сервера не чекав. Ніколи не кидає.
   */
  async warmup(cities = 6): Promise<void> {
    if (this.lookupsMock()) return;
    try {
      const all = await this.cityDirectory();
      if (!all.ok) return;
      const big = ["Київ", "Харків", "Одеса", "Дніпро", "Львів", "Запоріжжя", "Вінниця", "Полтава"].slice(0, cities);
      for (const name of big) {
        const c = rankCities(all.value, name, 1)[0];
        if (c) await this.cityWarehouses(c.ref);
      }
      log.info({ cities: all.value.length, warmed: big.length }, "np.directory_warm");
    } catch (e) {
      log.warn({ err: String(e) }, "np.directory_warm_failed");
    }
  }

  /** Усі міста НП (≈11 тис.). */
  private cityDirectory(): Promise<Result<CityEntry[]>> {
    return this.directory("cities", {}, async () => {
      const r = await this.allPages<NpRawCity>("getCities", {}, 5000);
      if (!r.ok) return r;
      return ok(r.value.map((c) => ({
        ref: c.Ref, description: c.Description, descriptionRu: c.DescriptionRu ?? "", area: c.AreaDescription ?? "", areaRef: c.Area,
        type: c.SettlementTypeDescription ?? "",
      })));
    });
  }

  /** Усі відділення й поштомати міста (усі типи), за номером. */
  private cityWarehouses(cityRef: string): Promise<Result<NpWarehouse[]>> {
    return this.directory("warehouses", { cityRef }, async () => {
      const r = await this.allPages<NpRawWarehouse>("getWarehouses", { CityRef: cityRef }, 1000);
      if (!r.ok) return r;
      const list: NpWarehouse[] = r.value.map((w) => ({
        ref: w.Ref, number: w.Number, description: w.Description, shortAddress: w.ShortAddress,
        cityRef: w.CityRef, typeOfWarehouseRef: w.TypeOfWarehouse, isPostomat: w.TypeOfWarehouse === POSTOMAT_TYPE_REF,
      }));
      list.sort((a, b) => Number(a.number) - Number(b.number));
      return ok(list);
    });
  }

  /**
   * Address.<method> з усіма сторінками (до 20): перша — щоб дізнатися totalCount, решта ПО ЧЕРЗІ.
   * Паралельно не можна: НП відповідає «To many requests» (Київ — 8 сторінок одразу не віддає).
   */
  private async allPages<T>(method: string, props: Record<string, unknown>, pageSize: number): Promise<Result<T[]>> {
    const first = await this.call<T>("Address", method, { ...props, Limit: String(pageSize), Page: "1" }, this.lookupKey());
    if (!first.ok) return err(first.error);
    const total = Number((first.value.info as { totalCount?: unknown } | undefined)?.totalCount ?? 0);
    const pages = Math.min(20, Math.max(1, Math.ceil(total / pageSize)));
    const out = [...first.value.data];
    for (let page = 2; page <= pages; page++) {
      const r = await this.call<T>("Address", method, { ...props, Limit: String(pageSize), Page: String(page) }, this.lookupKey());
      if (!r.ok) return err(r.error); // неповний довідник не зберігаємо — спробуємо наступного разу
      out.push(...r.value.data);
    }
    return ok(out);
  }

  /** Довідник: пам'ять → копія в базі → НП. Застарілий віддаємо одразу й оновлюємо у фоні. */
  private async directory<T>(name: string, args: Record<string, unknown>, fetcher: () => Promise<Result<T>>): Promise<Result<T>> {
    const key = this.hash(`dir:${name}:v2`, args);
    const mem = this.dir.get(key);
    if (mem) {
      if (Date.now() - mem.at > DIR_FRESH_MS) this.refreshDirectory(key, name, args, fetcher);
      return ok(mem.value as T);
    }
    const stored = (await this.cache.get(key).catch(() => null)) as { at?: unknown; value?: unknown } | null;
    if (stored && typeof stored.at === "number" && stored.value !== undefined) {
      this.remember(key, stored.at, stored.value);
      if (Date.now() - stored.at > DIR_FRESH_MS) this.refreshDirectory(key, name, args, fetcher);
      return ok(stored.value as T);
    }
    return this.loadDirectory(key, name, args, fetcher);
  }

  private loadDirectory<T>(key: string, name: string, args: Record<string, unknown>, fetcher: () => Promise<Result<T>>): Promise<Result<T>> {
    const inflight = this.loading.get(key);
    if (inflight) return inflight as Promise<Result<T>>;
    const p = (async (): Promise<Result<T>> => {
      const t0 = Date.now();
      const r = await fetcher();
      if (r.ok) {
        const at = Date.now();
        this.remember(key, at, r.value);
        await this.cache.set(key, `dir:${name}`, args, { at, value: r.value }, DIR_KEEP_S).catch(() => {});
        log.info({ name, args, ms: at - t0, size: Array.isArray(r.value) ? r.value.length : null }, "np.directory_loaded");
      }
      return r;
    })().finally(() => this.loading.delete(key));
    this.loading.set(key, p as Promise<Result<unknown>>);
    return p;
  }

  private refreshDirectory<T>(key: string, name: string, args: Record<string, unknown>, fetcher: () => Promise<Result<T>>): void {
    if (this.loading.has(key)) return;
    void this.loadDirectory(key, name, args, fetcher).catch(() => undefined);
  }

  private remember(key: string, at: number, value: unknown): void {
    this.dir.delete(key);
    this.dir.set(key, { at, value });
    while (this.dir.size > DIR_MEMORY_MAX) {
      const oldest = this.dir.keys().next().value;
      if (oldest === undefined) break;
      this.dir.delete(oldest);
    }
  }

  async createTtn(input: CreateTtnInput): Promise<Result<CreateTtnOutput>> {
    // Етап 10: у продакшені тестову ТТН не створюємо ніколи — лише справжню з ключем НП.
    if (isMockMode() && this.cfg.NODE_ENV === "production") {
      return err(new AppError("np.api_error", "Ключ Нової Пошти не задано (CRM → Налаштування → Інтеграції) — ТТН не створено"));
    }
    if (isMockMode()) {
      const m = await mockCreateTtn({
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        cityRecipientRef: input.cityRecipientRef,
        warehouseRecipientRef: input.warehouseRecipientRef,
        courierAddress: input.courierAddress,
        weight: input.weightKg,
        cost: input.cost,
        description: input.description,
        serviceType: input.serviceType,
        paymentMethod: input.paymentMethod,
        payerType: input.payerType,
      });
      // mockCreateTtn always returns { ok: true } — but keep a defensive check
      return ok({
        ttn: m.data.IntDocNumber,
        ref: m.data.Ref,
        costOnSite: m.data.CostOnSite,
        estimatedDelivery: this.parseUaDate(m.data.EstimatedDeliveryDate),
        rawResponse: m.data,
      });
    }

    // Validate sender config (fail fast — never burn NP rate-limit budget on bad config)
    const required = ["NP_SENDER_CITY_REF", "NP_SENDER_REF", "NP_SENDER_CONTACT_REF", "NP_SENDER_PHONE"] as const;
    for (const k of required) {
      if (!this.cfg[k]) {
        return err(new AppError("np.invalid_sender_config", `Missing sender config: ${k}`, { missing: k }));
      }
    }

    // 18.12.2026: ПІБ одним рядком (див. domain/np-document.ts) — інакше НП: «RecipientName incorrect».
    const recipient = npRecipientName(input.recipientName);
    if (!recipient.ok) return err(new AppError("validation.missing_field", recipient.error));

    const props: Record<string, unknown> = {
      PayerType: input.payerType,
      PaymentMethod: input.paymentMethod,
      DateTime: npDate(), // за Києвом, не за UTC сервера
      CargoType: "Cargo",
      Weight: String(input.weightKg),
      VolumeGeneral: String(input.volumeM3 ?? this.cfg.NP_DEFAULT_VOLUME_M3),
      ServiceType: input.serviceType,
      SeatsAmount: "1",
      Description: npDescription(input.description, this.cfg.NP_DEFAULT_DESCRIPTION),
      Cost: String(input.cost),
      CitySender: this.cfg.NP_SENDER_CITY_REF,
      Sender: this.cfg.NP_SENDER_REF,
      SenderAddress: this.cfg.NP_SENDER_WAREHOUSE_REF,
      ContactSender: this.cfg.NP_SENDER_CONTACT_REF,
      SendersPhone: this.cfg.NP_SENDER_PHONE.replace(/\D/g, ""),
      CityRecipient: input.cityRecipientRef,
      RecipientAddress: input.warehouseRecipientRef ?? "",
      RecipientsPhone: input.recipientPhone.replace(/\D/g, ""),
      NewAddress: "1",
      RecipientName: recipient.value,
      RecipientType: "PrivatePerson",
    };

    // Кур'єр до дверей без Ref адреси: НП приймає текстову адресу при NewAddress=1.
    if (!input.warehouseRecipientRef && input.courierAddress) {
      props.RecipientAddressName = input.courierAddress.slice(0, 150);
    }

    // Накладений платіж: НП збирає гроші з отримувача і повертає відправнику.
    // 18.12.2026: у ФОП із договором «Контроль оплати» (PostFinance) звичайний грошовий переказ недоступний
    // («Передана послуга Післяплата недоступна») — тоді гроші йдуть на рахунок через AfterpaymentOnGoodsCost.
    if (input.codAmount && input.codAmount > 0) {
      const cod = String(Math.round(input.codAmount));
      if (await this.afterpaymentOnGoods(String(props.Sender ?? ""))) props.AfterpaymentOnGoodsCost = cod;
      else props.BackwardDeliveryData = [{ PayerType: "Recipient", CargoType: "Money", RedeliveryString: cod }];
    }

    const r = await this.call<{ Ref: string; CostOnSite: number; EstimatedDeliveryDate: string; IntDocNumber: string }>(
      "InternetDocument",
      "save",
      props,
    );
    if (!r.ok) {
      // 19.12.2026 (аудит): save не повторюємо (див. call), але відповіді не дочекались — ТТН могла створитися в НП.
      // Кажемо це в тексті помилки (CRM, бот) і прапорцем maybeCreated (картка Posta).
      if (npMaybeCreated(r.error)) {
        return err(new AppError(r.error.code, `${r.error.message}. Перевірте кабінет НП — ТТН могла створитися, перш ніж пробувати ще раз.`, { ...r.error.context, maybeCreated: true }));
      }
      return err(r.error);
    }
    const d = r.value.data[0];
    if (!d) return err(new AppError("np.api_error", "NP returned success but no data", { warnings: r.value.warnings }));

    return ok({
      ttn: d.IntDocNumber,
      ref: d.Ref,
      costOnSite: d.CostOnSite,
      estimatedDelivery: this.parseUaDate(d.EstimatedDeliveryDate),
      rawResponse: d,
    });
  }

  async trackTtn(ttn: string, phone: string): Promise<Result<{ status: string; statusCode: string; warehouseRecipient: string | null }>> {
    if (isMockMode()) {
      return ok({ status: "Прибув у відділення", statusCode: "7", warehouseRecipient: null });
    }
    const r = await this.call<{ Status: string; StatusCode: string; WarehouseRecipient: string }>(
      "TrackingDocument",
      "getStatusDocuments",
      { Documents: [{ DocumentNumber: ttn, Phone: phone }] },
    );
    if (!r.ok) return err(r.error);
    const d = r.value.data[0];
    if (!d) return err(new AppError("np.api_error", "TTN not found", { ttn }));
    return ok({ status: d.Status, statusCode: d.StatusCode, warehouseRecipient: d.WarehouseRecipient ?? null });
  }

  /** Чи має відправник «Контроль оплати» (накладений платіж на рахунок). Кеш на 6 год; помилка запиту — звичайна післяплата. */
  private codOpt: { ref: string; at: number; value: boolean } | null = null;
  private async afterpaymentOnGoods(senderRef: string): Promise<boolean> {
    if (!senderRef) return false;
    if (this.codOpt && this.codOpt.ref === senderRef && Date.now() - this.codOpt.at < 6 * 3600_000) return this.codOpt.value;
    const r = await this.call<{ CanAfterpaymentOnGoodsCost?: boolean }>("Counterparty", "getCounterpartyOptions", { Ref: senderRef });
    if (!r.ok) return false;
    const value = r.value.data[0]?.CanAfterpaymentOnGoodsCost === true;
    this.codOpt = { ref: senderRef, at: Date.now(), value };
    return value;
  }

  async deleteTtn(ref: string): Promise<Result<true>> {
    if (isMockMode()) return ok(true);
    const r = await this.call<{ Ref: string }>("InternetDocument", "delete", { DocumentRefs: ref });
    if (!r.ok) return err(r.error);
    return ok(true);
  }

  async testConnection(): Promise<Result<{ ok: boolean; message: string }>> {
    if (isMockMode()) return ok(await mockTestApiKey());
    const r = await this.findCity("Київ");
    if (!r.ok) return ok({ ok: false, message: `❌ ${r.error.message}` });
    return ok({ ok: true, message: `✅ Ключ працює. Знайшли: ${r.value?.description ?? "—"}` });
  }

  // ── Private — HTTP / retry / cache helpers ──────────────────

  private async call<T>(modelName: string, method: string, props: Record<string, unknown>, apiKey: string = this.cfg.NP_API_KEY): Promise<Result<NpResponse<T>>> {
    const body = {
      apiKey,
      modelName,
      calledMethod: method,
      methodProperties: props,
    };

    const maxAttempts = this.cfg.NP_API_MAX_RETRIES + 1;
    // Створення ТТН не повторюємо після тайм-ауту / мережі / 5xx (див. npRetrySafe) — лише після «To many requests».
    const retrySafe = npRetrySafe(modelName, method);
    let lastError: AppError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.limiter.acquire();

      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), this.cfg.NP_API_TIMEOUT_MS);

      try {
        const res = await fetch(this.cfg.NP_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          const txt = await res.text().catch(() => "");
          lastError = new AppError(
            res.status >= 500 ? "np.api_error" : "np.api_error",
            `NP HTTP ${res.status}: ${txt.slice(0, 200)}`,
            { status: res.status, modelName, method, attempt },
          );
          if (res.status < 500 || !retrySafe) break; // 4xx don't retry; save — never after 5xx
          continue;
        }

        const json = (await res.json()) as NpResponse<T>;
        if (!json.success) {
          lastError = new AppError(
            "np.api_error",
            json.errors.join("; ") || json.warnings.join("; ") || "Unknown NP error",
            { modelName, method, errors: json.errors, warnings: json.warnings },
          );
          // NP business errors usually shouldn't retry — except throttling («To many requests»)
          if (!isThrottled(json) || attempt === maxAttempts) break;
          const wait = 1_000 * attempt + Math.random() * 500;
          log.warn({ attempt, wait, method }, "np.throttled");
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        return ok(json);
      } catch (e) {
        clearTimeout(timeout);
        if (e instanceof Error && e.name === "AbortError") {
          lastError = new AppError("np.timeout", `NP timeout after ${this.cfg.NP_API_TIMEOUT_MS}ms`, { modelName, method, attempt });
        } else {
          lastError = new AppError("np.network_error", `NP network error: ${String(e)}`, { modelName, method, attempt });
        }
        if (!retrySafe || !isRetryable(lastError) || attempt === maxAttempts) break;
        // Exponential backoff with jitter
        const delay = Math.min(2_000 * Math.pow(2, attempt - 1), 10_000) + Math.random() * 500;
        log.warn({ attempt, delay, error: lastError.message }, "np.retry");
        await new Promise((r) => setTimeout(r, delay));
      }
    }

    // Log final failure for postmortem
    if (lastError) {
      await this.failedRepo.log({
        service: "nova_poshta",
        endpoint: `${modelName}.${method}`,
        request: { ...body, apiKey: "[REDACTED]" },
        errorMessage: lastError.message,
        context: lastError.context,
      }).catch(() => {});
      return err(lastError);
    }
    return err(new AppError("np.api_error", "Unknown NP error"));
  }

  private hash(method: string, args: unknown): string {
    return createHash("sha1").update(`${method}:${JSON.stringify(args)}`).digest("hex");
  }

  /**
   * NP returns "01.05.2026" or "01.05.2026 14:00:00" — never something `new Date()`
   * understands, so the string must be reshaped into ISO first.
   *
   * Returns null rather than an Invalid Date on anything unexpected: by the time
   * this runs the TTN already exists at Nova Poshta and has been charged, so an
   * unparseable date must not blow up the row that records it. The field is
   * optional; the shipment is not.
   */
  private parseUaDate(s: string): Date | null {
    const [d, m, rest] = (s ?? "").split(".");
    const [y, time] = (rest ?? "").split(" ");
    if (!d || !m || !y) {
      log.warn({ raw: s }, "np.unparseable_delivery_date");
      return null;
    }
    const parsed = new Date(`${y}-${m}-${d}T${time ?? "00:00:00"}Z`);
    if (Number.isNaN(parsed.getTime())) {
      log.warn({ raw: s }, "np.unparseable_delivery_date");
      return null;
    }
    return parsed;
  }

  private mapMockCity(m: { Ref: string; Description: string; AreaDescription: string }): NpCity {
    return { ref: m.Ref, description: m.Description, descriptionRu: m.Description, area: m.AreaDescription, areaRef: "" };
  }
  private mapMockWarehouse(m: { Ref: string; Number: string; Description: string; ShortAddress: string }, opts: { cityRef: string; isPostomat: boolean }): NpWarehouse {
    return {
      ref: m.Ref, number: m.Number, description: m.Description, shortAddress: m.ShortAddress,
      cityRef: opts.cityRef, typeOfWarehouseRef: opts.isPostomat ? POSTOMAT_TYPE_REF : BRANCH_TYPE_REF, isPostomat: opts.isPostomat,
    };
  }
}
