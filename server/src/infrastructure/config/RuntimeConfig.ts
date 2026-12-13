/**
 * Етап 5: інтеграції, які власник підключає з CRM → «Налаштування», без перезапуску сервера.
 *
 * - Значення зберігаються в таблиці IntegrationSecret, зашифровані (SecretBox, AES-256-GCM).
 * - Пріоритет: значення з CRM → змінна середовища → порожньо. Порожній рядок у CRM = «відключено»
 *   (перекриває змінну середовища). «Скинути» видаляє запис — знову діє змінна середовища.
 * - `loadConfig()` читає їх через overlay (див. setConfigOverlay), тож будь-який код, що читає `cfg.X`
 *   у момент виклику, одразу бачить нове значення. Хто кешує (Telegram-бот, клієнт Claude), слухає
 *   подію "change".
 * - У браузер ідуть лише хвости секретів (••••a1b2) — див. describe().
 * - Не вдалося розшифрувати (змінився SECRETS_KEY) — значення пропускається (діє змінна середовища),
 *   а CRM показує, що треба підключити заново.
 */
import { EventEmitter } from "node:events";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { SecretBox } from "../security/SecretBox.js";
import type { AppConfig } from "../../shared/config.js";
import { makeLogger } from "../../shared/logger.js";
import { httpsSite } from "../../shared/site-url.js";

const log = makeLogger("runtime-config");

type KeySpec = { secret: boolean; schema: z.ZodType<string>; parse?: (s: string) => unknown };

const text = (max = 500) => z.string().trim().max(max);
const token = z.string().trim().max(2000).regex(/^[\x21-\x7e]*$/, "лише латиниця, цифри й символи без пробілів");
const ref = z.string().trim().regex(/^([0-9a-f-]{36})?$/i, "має бути Ref (UUID) з Нової Пошти");
const digits = z.string().trim().regex(/^(\d{3,30})?$/, "лише цифри");

export const INTEGRATION_KEYS = {
  TG_BOT_TOKEN: { secret: true, schema: z.string().trim().regex(/^(\d{5,}:[\w-]{30,})?$/, "токен має вигляд 123456789:AA…") },

  META_APP_ID: { secret: false, schema: digits },
  META_APP_SECRET: { secret: true, schema: z.string().trim().regex(/^([0-9a-f]{32})?$/i, "App Secret — 32 символи 0-9a-f") },
  META_VERIFY_TOKEN: { secret: true, schema: z.string().trim().regex(/^([\w.~-]{12,200})?$/, "щонайменше 12 символів: латиниця, цифри, - _ . ~") },
  META_USER_TOKEN: { secret: true, schema: token },
  META_PAGE_ACCESS_TOKEN: { secret: true, schema: token },
  META_PAGE_ID: { secret: false, schema: digits },
  // "off" — Instagram відключено (не шукати акаунт, привʼязаний до сторінки).
  META_IG_USER_ID: { secret: false, schema: z.string().trim().regex(/^(\d{3,30}|off)?$/, "лише цифри") },
  META_AD_ACCOUNT_ID: {
    secret: false,
    schema: z.string().trim().transform((s) => s.replace(/^act_/i, "")).pipe(z.string().regex(/^(\d{5,20})?$/, "ID рекламного акаунта — число")),
  },
  META_ADS_TOKEN: { secret: true, schema: token },

  NP_API_KEY: { secret: true, schema: z.string().trim().regex(/^([0-9a-f]{32})?$/i, "ключ НП — 32 символи 0-9a-f") },
  NP_SENDER_REF: { secret: false, schema: ref },
  NP_SENDER_CONTACT_REF: { secret: false, schema: ref },
  NP_SENDER_CITY_REF: { secret: false, schema: ref },
  NP_SENDER_WAREHOUSE_REF: { secret: false, schema: ref },
  NP_SENDER_PHONE: { secret: false, schema: z.string().trim().regex(/^(\+?380\d{9}|0\d{9})?$/, "телефон у форматі 380XXXXXXXXX") },

  ANTHROPIC_API_KEY: { secret: true, schema: z.string().trim().regex(/^(sk-ant-[\w-]{20,})?$/, "ключ Claude починається з sk-ant-") },
  AI_MODEL: { secret: false, schema: z.string().trim().regex(/^(claude-[a-z0-9.-]{3,60})?$/, "назва моделі, напр. claude-opus-5-5") },
  AI_EFFORT: { secret: false, schema: z.string().trim().regex(/^(low|medium|high|xhigh|max)?$/, "low / medium / high / xhigh / max") },
  AI_PROVIDER: { secret: false, schema: z.string().trim().toLowerCase().regex(/^(openai|anthropic)?$/, "openai або anthropic") },
  OPENAI_API_KEY: { secret: true, schema: z.string().trim().regex(/^(sk-[\w-]{20,})?$/, "ключ OpenAI починається з sk-") },
  OPENAI_MODEL: { secret: false, schema: z.string().trim().regex(/^(gpt-[a-z0-9.-]{1,60})?$/i, "назва моделі, напр. gpt-5.5") },

  // Етап 7: Threads. Токен — довгостроковий (60 днів), сервер подовжує його щодня.
  THREADS_APP_ID: { secret: false, schema: digits },
  THREADS_APP_SECRET: { secret: true, schema: z.string().trim().regex(/^([0-9a-f]{32})?$/i, "Threads App Secret — 32 символи 0-9a-f") },
  THREADS_TOKEN: { secret: true, schema: token },
  THREADS_USER_ID: { secret: false, schema: digits },
  THREADS_USERNAME: { secret: false, schema: z.string().trim().regex(/^([\w.]{1,60})?$/, "імʼя користувача Threads") },
  THREADS_TOKEN_ISSUED: { secret: false, schema: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)?$/, "дата ISO") },
  THREADS_TOKEN_EXPIRES: { secret: false, schema: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)?$/, "дата ISO") },

  SITE_URL: { secret: false, schema: z.string().trim().regex(/^(https?:\/\/[^\s/]+(\/[^\s]*)?)?$/, "адреса сайту з https://").transform((s) => httpsSite(s).replace(/\/+$/, "")) },
  SITE_ORIGINS: {
    secret: false,
    schema: text(2000).refine(
      (s) => s.split(",").map((x) => x.trim()).filter(Boolean).every((o) => /^https?:\/\/[^\s/]+$/.test(o)),
      "домени через кому, напр. https://stanleybrand.com.ua",
    ),
    parse: (s) => s.split(",").map((x) => x.trim().replace(/\/+$/, "")).filter(Boolean),
  },
} satisfies Record<string, KeySpec>;

export type IntegrationKey = keyof typeof INTEGRATION_KEYS;
export const isIntegrationKey = (k: string): k is IntegrationKey => Object.prototype.hasOwnProperty.call(INTEGRATION_KEYS, k);

/** ••••a1b2 — так секрет показується в CRM. Короткі значення не показуються зовсім. */
export function mask(v: string): string {
  if (!v) return "";
  return v.length >= 12 ? `••••${v.slice(-4)}` : "••••";
}

export type KeyInfo = {
  key: IntegrationKey;
  set: boolean;
  source: "crm" | "env" | "none";
  secret: boolean;
  /** Для секретів — лише хвіст ••••a1b2; для решти — саме значення. */
  display: string;
  unreadable: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export class RuntimeConfigError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export class RuntimeConfig extends EventEmitter {
  private values = new Map<IntegrationKey, string>();
  private meta = new Map<IntegrationKey, { updatedAt: Date; updatedBy: string | null }>();
  private broken = new Set<IntegrationKey>();
  private loaded = false;

  constructor(
    private readonly prisma: PrismaClient,
    readonly box: SecretBox,
    private readonly env: AppConfig,
  ) {
    super();
  }

  async load(): Promise<void> {
    const rows = await this.prisma.integrationSecret.findMany();
    const next = new Map<IntegrationKey, string>();
    const broken = new Set<IntegrationKey>();
    this.meta.clear();
    for (const r of rows) {
      if (!isIntegrationKey(r.key)) continue;
      this.meta.set(r.key, { updatedAt: r.updatedAt, updatedBy: r.updatedBy });
      try {
        next.set(r.key, this.box.decrypt(r.value));
      } catch {
        broken.add(r.key);
      }
    }
    const changed = this.diff(next);
    this.values = next;
    this.broken = broken;
    if (broken.size) log.warn({ keys: [...broken], keyId: this.box.keyId }, "secrets.unreadable");
    if (this.loaded && changed.length) this.emit("change", changed);
    this.loaded = true;
  }

  /** Сире значення з CRM (undefined — не задано в CRM). */
  stored(key: IntegrationKey): string | undefined {
    return this.values.get(key);
  }

  /** Для overlay конфігурації: розібране значення з CRM або undefined (тоді діє змінна середовища). */
  override(key: string): unknown {
    if (!isIntegrationKey(key)) return undefined;
    const v = this.values.get(key);
    if (v === undefined) return undefined;
    const spec: KeySpec = INTEGRATION_KEYS[key];
    if (key === "AI_MODEL" && !v) return undefined; // порожня модель/рівень — беремо з середовища
    if (key === "AI_EFFORT" && !v) return undefined;
    if ((key === "AI_PROVIDER" || key === "OPENAI_MODEL") && !v) return undefined;
    if (key === "SITE_URL" && !v) return undefined;
    if (key === "SITE_URL") return httpsSite(v).replace(/\/+$/, "");
    return spec.parse ? spec.parse(v) : v;
  }

  /** Поточне значення (CRM → змінна середовища) як рядок. */
  get(key: IntegrationKey): string {
    const o = this.override(key);
    const v = o !== undefined ? o : (this.env as unknown as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v.join(",");
    return v == null ? "" : String(v);
  }

  source(key: IntegrationKey): "crm" | "env" | "none" {
    if (this.override(key) !== undefined) return this.get(key) ? "crm" : "none";
    return this.get(key) ? "env" : "none";
  }

  describe(key: IntegrationKey): KeyInfo {
    const spec: KeySpec = INTEGRATION_KEYS[key];
    const v = this.get(key);
    const m = this.meta.get(key);
    return {
      key,
      set: Boolean(v) && v !== "off",
      source: this.source(key),
      secret: spec.secret,
      display: spec.secret ? mask(v) : v,
      unreadable: this.broken.has(key),
      updatedAt: m?.updatedAt.toISOString() ?? null,
      updatedBy: m?.updatedBy ?? null,
    };
  }

  unreadable(): IntegrationKey[] {
    return [...this.broken];
  }

  /** Перевіряє й зберігає значення (зашифрованими). Повертає змінені ключі; подія "change". */
  async set(values: Partial<Record<string, string>>, actor: string, action = "integration.connect"): Promise<IntegrationKey[]> {
    const clean: [IntegrationKey, string][] = [];
    for (const [k, raw] of Object.entries(values)) {
      if (!isIntegrationKey(k)) throw new RuntimeConfigError(`Невідоме поле ${k}`, k);
      if (typeof raw !== "string") throw new RuntimeConfigError(`Поле ${k} має бути рядком`, k);
      const r = (INTEGRATION_KEYS[k] as KeySpec).schema.safeParse(raw);
      if (!r.success) throw new RuntimeConfigError(r.error.issues[0]?.message ?? "невірне значення", k);
      clean.push([k, r.data]);
    }
    const changed: IntegrationKey[] = [];
    for (const [k, v] of clean) {
      if (this.values.get(k) === v && !this.broken.has(k)) continue;
      await this.prisma.integrationSecret.upsert({
        where: { key: k },
        create: { key: k, value: this.box.encrypt(v), keyId: this.box.keyId, updatedBy: actor },
        update: { value: this.box.encrypt(v), keyId: this.box.keyId, updatedBy: actor },
      });
      this.values.set(k, v);
      this.broken.delete(k);
      this.meta.set(k, { updatedAt: new Date(), updatedBy: actor });
      changed.push(k);
    }
    if (changed.length) {
      await this.audit(action, changed, actor);
      this.emit("change", changed);
    }
    return changed;
  }

  /** Видаляє значення з CRM — знову діє змінна середовища. */
  async reset(keys: IntegrationKey[], actor: string): Promise<IntegrationKey[]> {
    const had = keys.filter((k) => this.values.has(k) || this.broken.has(k));
    if (!had.length) return [];
    await this.prisma.integrationSecret.deleteMany({ where: { key: { in: had } } });
    for (const k of had) {
      this.values.delete(k);
      this.broken.delete(k);
      this.meta.delete(k);
    }
    await this.audit("integration.reset", had, actor);
    this.emit("change", had);
    return had;
  }

  /** Відключити: порожнє значення в CRM перекриває змінну середовища. */
  async disconnect(keys: IntegrationKey[], actor: string, values?: Partial<Record<IntegrationKey, string>>): Promise<IntegrationKey[]> {
    const patch: Record<string, string> = {};
    for (const k of keys) patch[k] = values?.[k] ?? "";
    return this.set(patch, actor, "integration.disconnect");
  }

  private async audit(action: string, keys: IntegrationKey[], actor: string): Promise<void> {
    await this.prisma.auditLog
      .create({ data: { action, entityType: "Integration", after: { keys, by: actor } } })
      .catch((e) => log.warn({ err: String(e) }, "integration.audit_failed"));
    log.info({ action, keys, by: actor }, "integration.changed");
  }

  private diff(next: Map<IntegrationKey, string>): IntegrationKey[] {
    const keys = new Set<IntegrationKey>([...this.values.keys(), ...next.keys()]);
    return [...keys].filter((k) => this.values.get(k) !== next.get(k));
  }
}
