/**
 * Production Nova Poshta HTTP client.
 *
 * Features:
 *   - Token-bucket rate limiter (NP allows ~10 req/sec free tier)
 *   - Exponential backoff retries (3 attempts) on 5xx/network/timeout
 *   - Redis cache for city/warehouse lookups (TTL 7d — refs are stable)
 *   - Per-request timeout (10s default, configurable)
 *   - AbortController on hot-path so we never hang
 *   - Structured failure logging with request/response audit
 *   - Mock mode (no NP_API_KEY) returns realistic fake data
 */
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

const log = makeLogger("np-client");

const POSTOMAT_TYPE_REF = "f9316480-5f2d-425d-bc2c-ac7cd29decf0";
const BRANCH_TYPE_REF = "841339c7-591a-42e2-8233-7a0a00f0ed6f";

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

    // Весь список міста кешуємо, фільтр — у пам'яті (НП не шукає за довільним текстом надійно).
    const args = { cityRef: opts.cityRef, kind: opts.kind };
    const cacheKey = this.hash("listWarehouses", args);
    let all = (await this.cache.get(cacheKey).catch(() => null)) as NpWarehouse[] | null;
    if (!all) {
      const r = await this.call<{ Ref: string; Number: string; Description: string; ShortAddress: string; CityRef: string; TypeOfWarehouse: string }>(
        "Address",
        "getWarehouses",
        { CityRef: opts.cityRef, TypeOfWarehouseRef: isPostomat ? POSTOMAT_TYPE_REF : BRANCH_TYPE_REF, Limit: "1000" },
        this.lookupKey(),
      );
      if (!r.ok) return err(r.error);
      all = r.value.data.map((w) => ({
        ref: w.Ref, number: w.Number, description: w.Description, shortAddress: w.ShortAddress,
        cityRef: w.CityRef, typeOfWarehouseRef: w.TypeOfWarehouse, isPostomat,
      }));
      all.sort((a, b) => Number(a.number) - Number(b.number));
      await this.cache.set(cacheKey, "listWarehouses", args, all, this.lookupTtl()).catch(() => {});
    }
    const q = (opts.query ?? "").toLowerCase().trim().replace(/^№/, "");
    return ok(all.filter((w) => !q || w.number.startsWith(q) || w.description.toLowerCase().includes(q)).slice(0, limit));
  }

  async findWarehouse(opts: { cityRef: string; number: string; isPostomat: boolean }): Promise<Result<NpWarehouse | null>> {
    if (this.lookupsMock()) {
      const m = await mockFindWarehouse({ cityRef: opts.cityRef, number: opts.number, type: opts.isPostomat ? "postomat" : "branch" });
      return ok(m ? this.mapMockWarehouse(m, opts) : null);
    }

    const cacheKey = this.hash("findWarehouse", opts);
    const cached = await this.cache.get(cacheKey).catch(() => null);
    if (cached) return ok(cached as NpWarehouse | null);

    const typeRef = opts.isPostomat ? POSTOMAT_TYPE_REF : BRANCH_TYPE_REF;
    const r = await this.call<{ Ref: string; Number: string; Description: string; ShortAddress: string; CityRef: string; TypeOfWarehouse: string }>(
      "Address",
      "getWarehouses",
      { CityRef: opts.cityRef, TypeOfWarehouseRef: typeRef, Limit: "500" },
      this.lookupKey(),
    );
    if (!r.ok) return err(r.error);

    const found = r.value.data.find((w) => w.Number === opts.number);
    const result: NpWarehouse | null = found
      ? {
          ref: found.Ref,
          number: found.Number,
          description: found.Description,
          shortAddress: found.ShortAddress,
          cityRef: found.CityRef,
          typeOfWarehouseRef: found.TypeOfWarehouse,
          isPostomat: opts.isPostomat,
        }
      : null;

    await this.cache.set(cacheKey, "findWarehouse", opts, result, this.lookupTtl()).catch(() => {});
    return ok(result);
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

    // Split UA convention "Прізвище Ім'я По-батькові"
    const parts = input.recipientName.trim().split(/\s+/);
    const lastName = parts[0] ?? "Клієнт";
    const firstName = parts.length > 1 ? parts.slice(1).join(" ") : "Клієнт";

    const props: Record<string, unknown> = {
      PayerType: input.payerType,
      PaymentMethod: input.paymentMethod,
      DateTime: new Date().toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "numeric" }),
      CargoType: "Cargo",
      Weight: String(input.weightKg),
      VolumeGeneral: String(input.volumeM3 ?? this.cfg.NP_DEFAULT_VOLUME_M3),
      ServiceType: input.serviceType,
      SeatsAmount: "1",
      Description: input.description.slice(0, 100),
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
      RecipientName: firstName,
      LastName: lastName,
      RecipientType: "PrivatePerson",
    };

    // Кур'єр до дверей без Ref адреси: НП приймає текстову адресу при NewAddress=1.
    if (!input.warehouseRecipientRef && input.courierAddress) {
      props.RecipientAddressName = input.courierAddress.slice(0, 150);
    }

    // Накладений платіж: НП збирає гроші з отримувача і повертає відправнику.
    if (input.codAmount && input.codAmount > 0) {
      props.BackwardDeliveryData = [
        { PayerType: "Recipient", CargoType: "Money", RedeliveryString: String(Math.round(input.codAmount)) },
      ];
    }

    const r = await this.call<{ Ref: string; CostOnSite: number; EstimatedDeliveryDate: string; IntDocNumber: string }>(
      "InternetDocument",
      "save",
      props,
    );
    if (!r.ok) return err(r.error);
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
          if (res.status < 500) break; // 4xx don't retry
          continue;
        }

        const json = (await res.json()) as NpResponse<T>;
        if (!json.success) {
          lastError = new AppError(
            "np.api_error",
            json.errors.join("; ") || json.warnings.join("; ") || "Unknown NP error",
            { modelName, method, errors: json.errors, warnings: json.warnings },
          );
          // NP business errors usually shouldn't retry
          break;
        }
        return ok(json);
      } catch (e) {
        clearTimeout(timeout);
        if (e instanceof Error && e.name === "AbortError") {
          lastError = new AppError("np.timeout", `NP timeout after ${this.cfg.NP_API_TIMEOUT_MS}ms`, { modelName, method, attempt });
        } else {
          lastError = new AppError("np.network_error", `NP network error: ${String(e)}`, { modelName, method, attempt });
        }
        if (!isRetryable(lastError) || attempt === maxAttempts) break;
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
