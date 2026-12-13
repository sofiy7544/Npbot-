/**
 * Typed, validated environment configuration.
 *
 * Calling `loadConfig()` reads `process.env`, validates with Zod, and returns
 * an immutable, fully-typed config object. **Fail fast** on misconfig at startup —
 * NEVER access process.env directly anywhere else in the codebase.
 */
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { httpsSite } from "./site-url.js";

loadDotenv();

const Schema = z.object({
  // ─── Runtime ──────────────────────────────────────────────
  NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  LOG_FILE: z.string().default("logs/bot.log"),

  // ─── Telegram ─────────────────────────────────────────────
  // true → бот не запускається (лише HTTP API + CRM). Зручно для локальних тестів.
  TG_BOT_DISABLED: z
    .string()
    .default("")
    .transform((s) => s.toLowerCase() === "true"),
  TG_BOT_TOKEN: z.string().default(""),
  TG_WEBHOOK_URL: z.string().url().optional(),       // if set → webhook mode; else long-polling
  TG_WEBHOOK_SECRET: z.string().optional(),
  ALLOWED_CHAT_IDS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n)),
    ),
  ADMIN_TG_IDS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n)),
    ),

  // ─── Database ─────────────────────────────────────────────
  DATABASE_URL: z.string().url().default("postgresql://tgbot:tgbot@localhost:5432/tgttnbot"),

  // ─── Redis ────────────────────────────────────────────────
  REDIS_URL: z.string().default("redis://localhost:6379/0"),

  // ─── Nova Poshta ──────────────────────────────────────────
  NP_MOCK_MODE: z
    .string()
    .default("")
    .transform((s) => s.toLowerCase() === "true"),
  NP_API_KEY: z.string().default(""),
  NP_API_URL: z.string().url().default("https://api.novaposhta.ua/v2.0/json/"),
  NP_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  NP_API_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  NP_API_RATE_LIMIT_PER_SEC: z.coerce.number().int().min(1).max(100).default(8),

  NP_SENDER_CITY_REF: z.string().default(""),
  NP_SENDER_WAREHOUSE_REF: z.string().default(""),
  NP_SENDER_REF: z.string().default(""),
  NP_SENDER_CONTACT_REF: z.string().default(""),
  NP_SENDER_PHONE: z.string().default(""),

  NP_DEFAULT_WEIGHT_KG: z.coerce.number().min(0.01).max(50).default(0.6),
  NP_DEFAULT_VOLUME_M3: z.coerce.number().min(0.0001).max(1).default(0.0004),
  NP_DEFAULT_DESCRIPTION: z.string().default("Термокухоль"),
  NP_DEFAULT_SERVICE_TYPE: z.enum(["WarehouseWarehouse", "WarehouseDoors", "DoorsDoors", "DoorsWarehouse"]).default("WarehouseWarehouse"),
  NP_DEFAULT_PAYER: z.enum(["Sender", "Recipient"]).default("Recipient"),
  NP_DEFAULT_PAYMENT_METHOD: z.enum(["Cash", "NonCash"]).default("Cash"),

  // ─── Draft state ──────────────────────────────────────────
  DRAFT_TTL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(600_000),
  REDIS_CACHE_NP_TTL_S: z.coerce.number().int().min(60).default(604_800),       // 7d

  // ─── Rate limiting ────────────────────────────────────────
  RATE_LIMIT_PER_USER_PER_MIN: z.coerce.number().int().min(1).default(20),
  RATE_LIMIT_GLOBAL_PER_SEC: z.coerce.number().int().min(1).default(50),

  // ─── Admin API ────────────────────────────────────────────
  ADMIN_API_ENABLED: z
    .string()
    .default("true")
    .transform((s) => s.toLowerCase() !== "false"),
  ADMIN_API_HOST: z.string().default("0.0.0.0"),
  ADMIN_API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  // Пароль/токен входу в CRM (/crm) і для /api/crm/*. Порожньо — CRM вимкнена.
  // Мінімум 16 символів.
  ADMIN_API_TOKEN: z
    .string()
    .default("")
    .refine((s) => s === "" || s.length >= 16, "Set a strong ADMIN_API_TOKEN (≥16 chars) or leave it empty"),

  // ─── Shop / CRM ───────────────────────────────────────────
  // Домени сайту, яким дозволено слати замовлення (CORS). Через кому.
  SITE_ORIGINS: z
    .string()
    .default("https://stanleybrand.com.ua,https://www.stanleybrand.com.ua")
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
  // Telegram-групи, куди дублюються нові замовлення. Через кому.
  ORDER_NOTIFY_CHAT_IDS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n)),
    ),
  ORDER_NUMBER_PREFIX: z.string().default("SB"),
  // Публічна адреса сервера (для кнопки «Відкрити в CRM» у Telegram), напр. https://hub.example.com
  PUBLIC_URL: z.string().default(""),
  // Як часто оновлювати статуси посилок НП (хв). 0 — вимкнено.
  STATUS_SYNC_MINUTES: z.coerce.number().int().min(0).max(1440).default(30),
  // Максимум замовлень з однієї IP за хвилину.
  ORDER_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(10),

  // ─── Етап 2: Meta (Facebook Messenger + Instagram Direct) ──
  // Усе необов'язкове: без цих змінних сервер працює, вебхук Meta просто вимкнений.
  // Довільний рядок, який ви вводите в Meta for Developers → Webhooks → Verify token.
  META_VERIFY_TOKEN: z.string().default(""),
  // App Secret застосунку Meta (Settings → Basic). Ним перевіряється підпис X-Hub-Signature-256.
  META_APP_SECRET: z.string().default(""),
  // Page access token сторінки Facebook (до неї прив'язаний Instagram). Порожньо — відповіді не
  // відправляються в Meta (mock), але зберігаються в CRM.
  META_PAGE_ACCESS_TOKEN: z.string().default(""),
  META_PAGE_ID: z.string().default(""),
  META_IG_USER_ID: z.string().default(""),
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v21.0"),
  // ID застосунку Meta (Settings → Basic → App ID) — для кнопки «Підключити через Facebook» у CRM.
  META_APP_ID: z.string().default(""),

  // ─── Етап 4: маркетинг (реклама + автопілот публікацій) ───
  // Рекламний акаунт Meta: «act_1234567890» або просто число (Ads Manager → номер акаунта).
  // Порожньо — вкладка «Реклама» показує демо-дані з позначкою «демо».
  META_AD_ACCOUNT_ID: z
    .string()
    .default("")
    .transform((s) => s.trim().replace(/^act_/i, ""))
    .refine((s) => s === "" || /^\d{5,20}$/.test(s), "META_AD_ACCOUNT_ID — це число (можна з префіксом act_)"),
  // Токен з правами ads_read (+ ads_management для паузи кампаній). Порожньо — береться META_PAGE_ACCESS_TOKEN.
  META_ADS_TOKEN: z.string().default(""),
  // Куди складати згенеровані картинки сторіс/постів. Віддаються публічно за адресою PUBLIC_URL/media/<файл>
  // (Meta забирає картинку за посиланням). На Railway диск тимчасовий — файл потрібен лише до публікації,
  // якщо зник — згенерується знову.
  MEDIA_DIR: z.string().default("./data/media"),
  // Як часто автопілот перевіряє чергу публікацій (хв). 0 — вимкнено (лише ручна публікація з CRM).
  MARKETING_TICK_MINUTES: z.coerce.number().int().min(0).max(120).default(5),

  // ─── Етап 5: інтеграції з CRM ─────────────────────────────
  // Ключ шифрування токенів, введених у CRM → «Налаштування» (AES-256-GCM). Будь-який довгий випадковий
  // рядок (openssl rand -base64 32). Порожньо — ключ створюється сам у DATA_DIR/secrets.key; на Railway диск
  // тимчасовий, тому CRM попросить скопіювати його в змінні.
  SECRETS_KEY: z.string().default(""),
  // Службові файли сервера (ключ шифрування, якщо SECRETS_KEY порожній).
  DATA_DIR: z.string().default("./data"),
  // Адреса сайту магазину — для картки «Сайт» і посилань у боті.
  SITE_URL: z.string().default("https://stanleybrand.com.ua").transform(httpsSite),

  // ─── Етап 2: ІІ-асистент продажів ─────────────────────────
  // Ключ Claude API. Порожньо — ІІ не відповідає, нові повідомлення йдуть менеджеру в Telegram.
  ANTHROPIC_API_KEY: z.string().default(""),
  AI_MODEL: z.string().default("claude-opus-5-5"),
  AI_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  AI_MAX_ITERATIONS: z.coerce.number().int().min(1).max(20).default(8),
  // ─── Етап 6: провайдер ІІ — openai (GPT) або anthropic (Claude). Порожньо — той, чий ключ задано.
  AI_PROVIDER: z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase() : v), z.enum(["", "openai", "anthropic"])).default(""),
  OPENAI_API_KEY: z.string().default(""),
  OPENAI_MODEL: z.string().default("gpt-5.5"),
  // ─── Етап 7: Threads (Meta). Threads App ID/Secret — App Dashboard → App settings → Basic
  // (можуть відрізнятися від App ID Facebook). Токен зазвичай отримується кнопкою «Підключити Threads» у CRM.
  THREADS_APP_ID: z.string().default(""),
  THREADS_APP_SECRET: z.string().default(""),
  THREADS_TOKEN: z.string().default(""),
  THREADS_USER_ID: z.string().default(""),
  THREADS_USERNAME: z.string().default(""),
  THREADS_TOKEN_ISSUED: z.string().default(""),
  THREADS_TOKEN_EXPIRES: z.string().default(""),
  // Очікуваний акаунт Threads (без @). Підключили інший — картка покаже попередження.
  THREADS_EXPECTED_USERNAME: z.string().default("krismasdeyson"),
  // Як часто перевіряти відповіді під нашими постами (хв). 0 — вимкнено.
  THREADS_POLL_MINUTES: z.coerce.number().int().min(0).max(240).default(15),
  // ─── Етап 9: логіни менеджерів і склад ──────────────────────
  // Скільки невдалих спроб входу поспіль (логін співробітника) до блокування і на скільки хвилин.
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  // Як часто перевіряти, чи час щомісячної інвентаризації (1-го числа о 10:00 за Києвом). 0 — вимкнено.
  WAREHOUSE_TICK_MINUTES: z.coerce.number().int().min(0).max(120).default(10),
  // Ім'я бота для підказки «Натисніть Start у @…» (якщо бот ще не запущений і Telegram не назвав його сам).
  TG_BOT_USERNAME: z.string().default("StanSmayBot").transform((s) => s.trim().replace(/^@/, "")),
  // Звідки брати каталог (ціни, наявність). Оновлюється щогодини; якщо недоступний —
  // береться локальний файл CATALOG_PATH або docs/catalog-data.json.
  CATALOG_URL: z.string().default("https://stanleybrand.com.ua/catalog-data.json").transform(httpsSite),
  CATALOG_PATH: z.string().default(""),
  // true → особисті повідомлення боту від клієнтів (не адмінів) обробляє ІІ-асистент.
  TG_CUSTOMER_CHAT: z
    .string()
    .default("")
    .transform((s) => s.toLowerCase() === "true"),

  // ─── Observability ────────────────────────────────────────
  // Set by the cloud platform (Railway/Render/Fly inject PORT). When present the
  // health server binds to it; when absent nothing listens — see presentation/health.
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SENTRY_DSN: z.string().optional(),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
});

// Порожній TG_BOT_TOKEN — дозволено: бот чекає, доки власник підключить його в CRM → «Налаштування».
const CheckedSchema = Schema.superRefine((c, ctx) => {
  if (!c.TG_BOT_DISABLED && c.TG_BOT_TOKEN && !/^\d{5,}:[\w-]{30,}$/.test(c.TG_BOT_TOKEN)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["TG_BOT_TOKEN"],
      message: "Telegram bot token looks malformed (leave it empty and connect the bot in CRM, or set TG_BOT_DISABLED=true)",
    });
  }
});

export type AppConfig = Readonly<z.infer<typeof Schema>>;

let cached: AppConfig | null = null;
let envOnly: AppConfig | null = null;
let overlay: ((key: string) => unknown) | null = null;

/**
 * Етап 5: значення, збережені в CRM (зашифровані в БД), перекривають змінні середовища.
 * `loadConfig()` повертає «живий» обʼєкт: кожне читання поля спершу питає overlay,
 * тож код, що читає `cfg.X` у момент виклику, бачить нові токени без перезапуску.
 */
export function setConfigOverlay(fn: ((key: string) => unknown) | null): void {
  overlay = fn;
}

/** Лише змінні середовища, без значень із CRM. */
export function envConfig(): AppConfig {
  loadConfig();
  return envOnly!;
}

export function loadConfig(): AppConfig {
  if (cached) return cached;
  const parsed = CheckedSchema.safeParse(process.env);
  if (!parsed.success) {
    // eslint-disable-next-line no-console
    console.error("\n❌ Config validation failed:\n");
    for (const issue of parsed.error.issues) {
      console.error(`  • ${issue.path.join(".")}: ${issue.message}`);
    }
    console.error("\nFix your .env file (see .env.example) and restart.\n");
    process.exit(1);
  }
  envOnly = Object.freeze({ ...parsed.data }) as AppConfig;
  // Ціль проксі — не заморожена копія (інакше Proxy не може повертати інші значення).
  cached = new Proxy({ ...parsed.data } as Record<string, unknown>, {
    get(target, key) {
      if (typeof key === "string" && overlay) {
        const v = overlay(key);
        if (v !== undefined) return v;
      }
      return target[key as string];
    },
    set() {
      throw new TypeError("config is read-only");
    },
    defineProperty() {
      throw new TypeError("config is read-only");
    },
    deleteProperty() {
      throw new TypeError("config is read-only");
    },
  }) as unknown as AppConfig;
  return cached;
}

/** For tests only — reset cached config. */
export function _resetConfigForTests() {
  cached = null;
  envOnly = null;
}
