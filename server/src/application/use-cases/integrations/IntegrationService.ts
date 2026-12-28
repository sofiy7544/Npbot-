/**
 * Етап 5: картки інтеграцій у CRM → «Налаштування» — стан, підключення, перевірка, відключення.
 *
 * Картки: Telegram-бот, Instagram, Facebook-сторінка, реклама Meta, Нова Пошта, Claude (ШІ), сайт,
 * Telegram-групи. Кожна має стан (ok / warn / off / bad), «що підключено» (без секретів — лише хвости
 * ••••a1b2), джерело (CRM чи змінні сервера) і підказку.
 * Усі зміни — через RuntimeConfig (шифрування, журнал, подія "change" → гаряче перепідключення).
 */
import Anthropic from "@anthropic-ai/sdk";
import type { PrismaClient } from "@prisma/client";
import type { IntegrationKey, KeyInfo, RuntimeConfig } from "../../../infrastructure/config/RuntimeConfig.js";
import { RuntimeConfigError } from "../../../infrastructure/config/RuntimeConfig.js";
import type { BotState } from "../../../infrastructure/telegram/BotSupervisor.js";
import type { MetaConnect } from "./MetaConnect.js";
import { THREADS_EXPECTED_USERNAME, THREADS_PROFILE_LINKS, type ThreadsService } from "../threads/ThreadsService.js";
import { THREADS_REVIEW_SCOPES, THREADS_SCOPES, THREADS_SEARCH_SCOPE } from "../../../infrastructure/threads/ThreadsClient.js";
import type { SiteService } from "../site/SiteService.js";
import { OpenAIClient, OpenAIError } from "../../../infrastructure/ai/OpenAIClient.js";
import { aiState } from "../../../infrastructure/ai/provider.js";
import { pluralUk } from "../../../shared/plural.js";
import { BOT_NO_LINK, botOutage, type BotOutage } from "../../../domain/bot-health.js";

export type CardId = "telegram" | "instagram" | "facebook" | "threads" | "ads" | "np" | "ai" | "site" | "groups";
export const CARD_IDS: CardId[] = ["telegram", "instagram", "facebook", "threads", "ads", "np", "ai", "site", "groups"];
export type CardState = "ok" | "warn" | "off" | "bad";

export type Card = {
  id: CardId;
  state: CardState;
  /** Коротко, що підключено (без секретів). */
  summary: string;
  hint: string | null;
  fields: KeyInfo[];
  extra?: Record<string, unknown>;
};

export class IntegrationError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly field?: string,
  ) {
    super(message);
  }
}

export type TestResult = { ok: boolean; message: string; details?: Record<string, unknown> };

const CARD_KEYS: Record<CardId, IntegrationKey[]> = {
  telegram: ["TG_BOT_TOKEN"],
  instagram: ["META_IG_USER_ID"],
  facebook: ["META_APP_ID", "META_APP_SECRET", "META_VERIFY_TOKEN", "META_USER_TOKEN", "META_PAGE_ACCESS_TOKEN", "META_PAGE_ID"],
  threads: ["THREADS_APP_ID", "THREADS_APP_SECRET", "THREADS_TOKEN", "THREADS_USER_ID"],
  ads: ["META_AD_ACCOUNT_ID", "META_ADS_TOKEN"],
  np: ["NP_API_KEY", "NP_SENDER_REF", "NP_SENDER_CONTACT_REF", "NP_SENDER_CITY_REF", "NP_SENDER_WAREHOUSE_REF", "NP_SENDER_PHONE"],
  ai: ["AI_PROVIDER", "OPENAI_API_KEY", "OPENAI_MODEL", "ANTHROPIC_API_KEY", "AI_MODEL", "AI_EFFORT"],
  site: ["SITE_URL", "SITE_ORIGINS"],
  groups: [],
};

/** Що саме «Відключити» на кожній картці (порожнє значення в CRM перекриває змінну середовища). */
const DISCONNECT: Partial<Record<CardId, Partial<Record<IntegrationKey, string>>>> = {
  telegram: { TG_BOT_TOKEN: "" },
  instagram: { META_IG_USER_ID: "off" },
  facebook: { META_PAGE_ACCESS_TOKEN: "", META_PAGE_ID: "", META_USER_TOKEN: "" },
  ads: { META_AD_ACCOUNT_ID: "", META_ADS_TOKEN: "" },
  threads: { THREADS_TOKEN: "", THREADS_USER_ID: "", THREADS_USERNAME: "", THREADS_TOKEN_ISSUED: "", THREADS_TOKEN_EXPIRES: "" },
  np: { NP_API_KEY: "" },
  ai: { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" },
};

export type AiProbe = (key: string, model: string) => Promise<string>;
export const anthropicProbe: AiProbe = async (key, model) => {
  const m = await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
  return m.display_name || m.id;
};

/** Моделі GPT за замовчуванням і «швидша й дешевша» (позначка в CRM). */
export const OPENAI_DEFAULT_MODEL = "gpt-5.5";
export const OPENAI_FAST_MODEL = "gpt-5.4-mini";

export class IntegrationService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      runtime: RuntimeConfig;
      meta: MetaConnect;
      site: SiteService;
      botState: () => BotState;
      botDisabled: () => boolean;
      syncBot: () => Promise<void>;
      chats: { list(): Promise<{ notifyOrders: boolean; notifyDialogs: boolean; notifyContent?: boolean; isMember?: boolean }[]> };
      envOrderChats: readonly number[];
      adminIds: readonly number[];
      publicUrl: () => string;
      npUrl: () => string;
      fetchImpl?: typeof fetch;
      aiProbe?: AiProbe;
      /** Етап 7: Threads (картка, підключення, перевірка). */
      threads?: ThreadsService | null;
      /** Очікуваний нік Threads (THREADS_EXPECTED_USERNAME). */
      threadsExpected?: () => string;
    },
  ) {}

  private get f(): typeof fetch {
    return this.d.fetchImpl ?? fetch;
  }

  private fields(id: CardId): KeyInfo[] {
    return CARD_KEYS[id].map((k) => this.d.runtime.describe(k));
  }

  async cards(): Promise<{ cards: Card[]; secrets: { keySource: string; keyId: string; unreadable: string[]; warn: string | null } }> {
    const rt = this.d.runtime;
    const box = rt.box;
    const cards: Card[] = [];

    // Telegram
    const bot = this.d.botState();
    const silent = this.botOutage() !== null;
    const tgSet = !!rt.get("TG_BOT_TOKEN");
    cards.push({
      id: "telegram",
      state: !tgSet ? "off" : this.d.botDisabled() ? "warn" : silent ? "bad" : bot.running ? "ok" : bot.error ? "bad" : "warn",
      summary: bot.username ? `@${bot.username}` : tgSet ? "токен задано" : "не підключено",
      hint: !tgSet
        ? "Вставте токен бота з @BotFather"
        : this.d.botDisabled()
          ? "TG_BOT_DISABLED=true — бот не приймає повідомлень, лише надсилає сповіщення"
          : bot.error ?? (silent ? BOT_NO_LINK : bot.running ? null : "Бот запускається…"),
      fields: this.fields("telegram"),
      extra: { running: bot.running, since: bot.since, admins: this.d.adminIds.length },
    });

    // Meta
    const pageToken = rt.get("META_PAGE_ACCESS_TOKEN");
    const ig = rt.get("META_IG_USER_ID");
    const appReady = !!rt.get("META_APP_ID") && !!rt.get("META_APP_SECRET");
    cards.push({
      id: "facebook",
      state: !pageToken ? "off" : !rt.get("META_APP_SECRET") || !rt.get("META_VERIFY_TOKEN") ? "warn" : "ok",
      summary: pageToken ? `сторінка ${rt.get("META_PAGE_ID") || "(id з токена)"}` : "не підключено",
      hint: !pageToken
        ? appReady
          ? "Натисніть «Підключити через Facebook» або вставте токен сторінки"
          : "Вкажіть App ID і App Secret застосунку Meta, потім «Підключити через Facebook»"
        : !rt.get("META_APP_SECRET")
          ? "Без App Secret сервер не приймає вебхук (повідомлення з Direct/Messenger)"
          : !rt.get("META_VERIFY_TOKEN")
            ? "Немає Verify token для вебхука"
            : null,
      fields: this.fields("facebook"),
      extra: {
        webhookUrl: this.d.meta.webhookUrl(),
        redirectUri: this.d.meta.redirectUri(),
        oauthReady: appReady && /^https:\/\//.test(this.d.publicUrl()),
        userToken: !!rt.get("META_USER_TOKEN"),
      },
    });
    cards.push({
      id: "instagram",
      state: ig === "off" || !pageToken ? "off" : "ok",
      summary: ig === "off" ? "відключено" : ig ? `акаунт ${ig}` : pageToken ? "привʼязаний до сторінки (знайдеться сам)" : "не підключено",
      hint: !pageToken ? "Instagram підключається разом зі сторінкою Facebook" : ig === "off" ? "Увімкніть, обравши сторінку з Instagram" : null,
      fields: this.fields("instagram"),
    });
    cards.push(await this.threadsCard());

    const adAcc = rt.get("META_AD_ACCOUNT_ID");
    const adsToken = rt.get("META_ADS_TOKEN") || pageToken;
    cards.push({
      id: "ads",
      state: !adAcc ? "off" : adsToken ? "ok" : "warn",
      summary: adAcc ? `act_${adAcc}` : "не підключено (демо-дані)",
      hint: !adAcc ? "Оберіть рекламний акаунт після входу через Facebook або вкажіть його номер" : !adsToken ? "Немає токена з правом ads_read" : null,
      fields: this.fields("ads"),
    });

    // Нова Пошта
    const npKey = rt.get("NP_API_KEY");
    const sender = ["NP_SENDER_REF", "NP_SENDER_CONTACT_REF", "NP_SENDER_CITY_REF", "NP_SENDER_WAREHOUSE_REF"].every((k) => rt.get(k as IntegrationKey));
    cards.push({
      id: "np",
      state: !npKey ? "off" : sender ? "ok" : "warn",
      summary: npKey ? (sender ? "ключ і відправник задані" : "ключ задано, відправника ні") : "тестовий режим (без ключа)",
      hint: !npKey ? "Ключ: особистий кабінет НП → Налаштування → Безпека → API-ключ" : !sender ? "Оберіть відправника, місто й відділення — без них ТТН не створюються" : null,
      fields: this.fields("np"),
    });

    // ШІ (етап 6: GPT або Claude)
    const ai = this.ai();
    cards.push({
      id: "ai",
      state: ai.provider ? "ok" : "off",
      summary: ai.provider ? ai.label : "не підключено",
      hint: ai.provider
        ? null
        : ai.chosen === "openai"
          ? "Ключ OpenAI: platform.openai.com → API keys"
          : "Ключ Claude: console.anthropic.com → API Keys",
      fields: this.fields("ai"),
      extra: {
        provider: ai.chosen,
        active: ai.provider,
        model: ai.model,
        label: ai.label,
        effort: rt.get("AI_EFFORT"),
        openaiModel: rt.get("OPENAI_MODEL") || OPENAI_DEFAULT_MODEL,
        anthropicModel: rt.get("AI_MODEL"),
        defaultModel: OPENAI_DEFAULT_MODEL,
        fastModel: OPENAI_FAST_MODEL,
      },
    });

    // Сайт
    const [siteOrders, online, funnel] = await Promise.all([
      this.d.site.ordersToday().catch(() => ({ count: 0, lastAt: null })),
      this.d.site.online().catch(() => 0),
      this.d.site.funnel().catch(() => null),
    ]);
    cards.push({
      id: "site",
      state: /^https:\/\//.test(this.d.publicUrl()) ? "ok" : "warn",
      summary: rt.get("SITE_URL"),
      hint: /^https:\/\//.test(this.d.publicUrl()) ? null : "Задайте PUBLIC_URL сервера (https://…) — його вписують у site-config.js сайту",
      fields: this.fields("site"),
      extra: { publicUrl: this.d.publicUrl(), ordersToday: siteOrders.count, lastOrderAt: siteOrders.lastAt, online, funnel },
    });

    // Telegram-групи
    const chats = await this.d.chats.list().catch(() => []);
    const on = chats.filter((c) => c.notifyOrders || c.notifyDialogs || c.notifyContent).length + this.d.envOrderChats.length;
    cards.push({
      id: "groups",
      state: on ? "ok" : "warn",
      summary: on ? `${on} ${pluralUk(on, "група отримує", "групи отримують", "груп отримують")} сповіщення` : "жодна група не отримує сповіщень",
      hint: on ? null : "Додайте бота в групу й увімкніть її нижче, у «Telegram-групи»",
      fields: [],
      extra: { total: chats.length, enabled: on },
    });

    const unreadable = rt.unreadable();
    return {
      cards,
      secrets: {
        keySource: box.source,
        keyId: box.keyId,
        unreadable,
        warn:
          box.source === "env"
            ? null
            : "Ключ шифрування створено на сервері автоматично. На Railway диск тимчасовий: після передеплою ключ зникне і збережені токени доведеться вводити знову. Натисніть «Показати ключ» і збережіть його в Railway → Variables як SECRETS_KEY.",
      },
    };
  }

  // ── Threads (етап 7) ─────────────────────────────────────
  private async threadsCard(): Promise<Card> {
    const rt = this.d.runtime;
    const th = this.d.threads;
    const token = rt.get("THREADS_TOKEN");
    const appReady = !!rt.get("THREADS_APP_ID") && !!rt.get("THREADS_APP_SECRET");
    const expiresAt = rt.get("THREADS_TOKEN_EXPIRES") || null;
    const left = expiresAt ? Date.parse(expiresAt) - Date.now() : null;
    const profile = token && th ? await th.profile().catch(() => null) : null;
    const username = profile?.username || rt.get("THREADS_USERNAME") || null;
    const expected = (this.d.threadsExpected?.() ?? THREADS_EXPECTED_USERNAME).replace(/^@/, "").toLowerCase();
    const wrongAccount = !!(token && username && expected && username.toLowerCase() !== expected);
    const state: CardState = !token
      ? "off"
      : (left !== null && left <= 0) || profile?.error
        ? "bad"
        : wrongAccount || (left !== null && left < 3 * 86_400_000)
          ? "warn"
          : "ok";
    return {
      id: "threads",
      state,
      summary: token ? (username ? `@${username}` : "токен задано") : "не підключено",
      hint: !token
        ? appReady
          ? "Натисніть «Підключити Threads» або вставте токен"
          : "Вкажіть Threads App ID і App Secret (App Dashboard → App settings → Basic), потім «Підключити Threads»"
        : left !== null && left <= 0
          ? "Токен прострочено — підключіть Threads знову"
          : profile?.error ??
            (wrongAccount
              ? `Підключено @${username}, а очікується @${expected} — увійдіть у Threads під акаунтом магазину й підключіть знову`
              : left !== null && left < 3 * 86_400_000
                ? "Токен скоро закінчиться — сервер спробує подовжити"
                : null),
      fields: this.fields("threads"),
      extra: {
        redirectUri: th?.redirectUri() ?? null,
        oauthReady: appReady && /^https:\/\//.test(this.d.publicUrl()),
        username,
        expected,
        wrongAccount,
        name: profile?.name ?? null,
        picture: profile?.picture ?? null,
        followers: profile?.followers ?? null,
        lastPost: profile?.lastPost ?? null,
        expiresAt,
        scopes: [...THREADS_SCOPES],
        searchScope: THREADS_SEARCH_SCOPE,
        reviewScopes: [...THREADS_REVIEW_SCOPES],
        links: THREADS_PROFILE_LINKS,
      },
    };
  }

  async testThreads(): Promise<TestResult> {
    if (!this.d.threads) return { ok: false, message: "Threads не налаштовано на сервері" };
    return this.d.threads.test();
  }

  // ── Telegram ─────────────────────────────────────────────
  private async getMe(token: string): Promise<{ id: number; username: string; first_name: string }> {
    let res: Response;
    try {
      res = await this.f(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new IntegrationError("Telegram недоступний — спробуйте ще раз", 502);
    }
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { id: number; username: string; first_name: string }; description?: string };
    if (!j.ok || !j.result) throw new IntegrationError(res.status === 401 || res.status === 404 ? "Telegram не прийняв токен — скопіюйте його з @BotFather ще раз" : j.description || "Telegram відхилив токен", 400, "TG_BOT_TOKEN");
    return j.result;
  }

  async connectTelegram(token: string, actor: string): Promise<{ username: string }> {
    const t = token.trim();
    if (!/^\d{5,}:[\w-]{30,}$/.test(t)) throw new IntegrationError("Токен має вигляд 123456789:AA…", 400, "TG_BOT_TOKEN");
    const me = await this.getMe(t);
    await this.set({ TG_BOT_TOKEN: t }, actor);
    await this.d.syncBot();
    return { username: me.username };
  }

  /** 28.12.2026: для «Огляду» — бот не отримує повідомлень довше кількох хвилин (null — усе гаразд). */
  botOutage(now = Date.now()): (BotOutage & { reason: string }) | null {
    const st = this.d.botState();
    const out = botOutage({ wanted: !!this.d.runtime.get("TG_BOT_TOKEN") && !this.d.botDisabled(), silentSince: st.silentSince }, now);
    return out && { ...out, reason: st.error ?? BOT_NO_LINK };
  }

  async testTelegram(): Promise<TestResult> {
    const t = this.d.runtime.get("TG_BOT_TOKEN");
    if (!t) return { ok: false, message: "Токен не задано" };
    try {
      const me = await this.getMe(t);
      const st = this.d.botState();
      return {
        ok: true,
        message: `@${me.username} відповідає${st.running ? ", бот працює" : this.d.botDisabled() ? " (прийом повідомлень вимкнено)" : ""}`,
        details: { username: me.username },
      };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  // ── Нова Пошта ───────────────────────────────────────────
  private async np<T>(key: string, model: string, method: string, props: Record<string, unknown> = {}): Promise<T[]> {
    let res: Response;
    try {
      res = await this.f(this.d.npUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: key, modelName: model, calledMethod: method, methodProperties: props }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new IntegrationError("Нова Пошта не відповідає — спробуйте ще раз", 502);
    }
    const j = (await res.json().catch(() => ({}))) as { success?: boolean; data?: T[]; errors?: string[] };
    if (!j.success) throw new IntegrationError(`Нова Пошта: ${(j.errors ?? []).join("; ") || "помилка запиту"}`, 400, "NP_API_KEY");
    return j.data ?? [];
  }

  /** Відправники й контактні особи для вибору в CRM (ключ — новий або поточний). */
  async npSenders(key?: string): Promise<{ ref: string; name: string; city: string | null; contacts: { ref: string; name: string; phone: string | null }[] }[]> {
    const k = key?.trim() || this.d.runtime.get("NP_API_KEY");
    if (!k) throw new IntegrationError("Спершу вкажіть API-ключ Нової Пошти", 400, "NP_API_KEY");
    const senders = await this.np<{ Ref: string; Description: string; CityDescription?: string }>(k, "Counterparty", "getCounterparties", {
      CounterpartyProperty: "Sender",
      Page: "1",
    });
    return Promise.all(
      senders.slice(0, 5).map(async (s) => {
        const contacts = await this.np<{ Ref: string; Description: string; Phones?: string }>(k, "Counterparty", "getCounterpartyContactPersons", { Ref: s.Ref, Page: "1" }).catch(() => []);
        return {
          ref: s.Ref,
          name: s.Description,
          city: s.CityDescription ?? null,
          contacts: contacts.map((c) => ({ ref: c.Ref, name: c.Description, phone: c.Phones ?? null })),
        };
      }),
    );
  }

  async connectNp(
    v: { apiKey?: string; senderRef?: string; contactRef?: string; cityRef?: string; warehouseRef?: string; phone?: string },
    actor: string,
  ): Promise<{ senders: number }> {
    const key = v.apiKey?.trim() || this.d.runtime.get("NP_API_KEY");
    if (!key) throw new IntegrationError("Вкажіть API-ключ Нової Пошти", 400, "NP_API_KEY");
    const senders = await this.npSenders(key); // перевірка ключа
    const patch: Partial<Record<IntegrationKey, string>> = {};
    if (v.apiKey) patch.NP_API_KEY = v.apiKey.trim();
    if (v.senderRef !== undefined) patch.NP_SENDER_REF = v.senderRef;
    if (v.contactRef !== undefined) patch.NP_SENDER_CONTACT_REF = v.contactRef;
    if (v.cityRef !== undefined) patch.NP_SENDER_CITY_REF = v.cityRef;
    if (v.warehouseRef !== undefined) patch.NP_SENDER_WAREHOUSE_REF = v.warehouseRef;
    if (v.phone !== undefined) patch.NP_SENDER_PHONE = v.phone.replace(/[^\d+]/g, "");
    if (v.senderRef && !senders.some((s) => s.ref === v.senderRef)) throw new IntegrationError("Такого відправника немає в цьому кабінеті НП", 400, "NP_SENDER_REF");
    await this.set(patch, actor);
    return { senders: senders.length };
  }

  async testNp(): Promise<TestResult> {
    const k = this.d.runtime.get("NP_API_KEY");
    if (!k) return { ok: false, message: "Ключ не задано — працює тестовий режим (ТТН не створюються)" };
    try {
      const s = await this.npSenders(k);
      const ref = this.d.runtime.get("NP_SENDER_REF");
      const me = s.find((x) => x.ref === ref);
      return {
        ok: true,
        message: me ? `Ключ працює. Відправник: ${me.name}` : `Ключ працює (відправників: ${s.length}). Оберіть відправника.`,
      };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  // ── ШІ ───────────────────────────────────────────────────
  private ai() {
    const rt = this.d.runtime;
    return aiState({
      AI_PROVIDER: rt.get("AI_PROVIDER"),
      ANTHROPIC_API_KEY: rt.get("ANTHROPIC_API_KEY"),
      AI_MODEL: rt.get("AI_MODEL"),
      OPENAI_API_KEY: rt.get("OPENAI_API_KEY"),
      OPENAI_MODEL: rt.get("OPENAI_MODEL"),
    });
  }

  private openai(key: string): OpenAIClient {
    return new OpenAIClient({ apiKey: key, fetch: this.f, maxRetries: 1, timeoutMs: 20_000 });
  }

  private openaiError(e: unknown, model: string): IntegrationError {
    const s = e instanceof Error ? e.message : String(e);
    const status = e instanceof OpenAIError ? e.status : 0;
    const code = e instanceof OpenAIError ? e.code : null;
    if (status === 401) return new IntegrationError("OpenAI не прийняв ключ — перевірте його", 400, "OPENAI_API_KEY");
    if (status === 404 || code === "model_not_found") return new IntegrationError(`Модель ${model} недоступна для цього ключа`, 400, "OPENAI_MODEL");
    if (code === "insufficient_quota") return new IntegrationError("На рахунку OpenAI закінчились кошти (insufficient_quota)", 400, "OPENAI_API_KEY");
    return new IntegrationError(`OpenAI недоступний: ${s.slice(0, 160)}`, 502);
  }

  /**
   * Перевірка ключа OpenAI: список моделей (ключ дійсний, модель доступна) + найдешевший виклик
   * моделі (кілька токенів), щоб упевнитися, що вона справді відповідає.
   */
  private async probeOpenAI(key: string, model: string): Promise<{ models: string[] }> {
    const c = this.openai(key);
    let models: string[];
    try {
      models = await c.listModels();
    } catch (e) {
      throw this.openaiError(e, model);
    }
    if (!models.includes(model)) throw new IntegrationError(`Модель ${model} недоступна для цього ключа`, 400, "OPENAI_MODEL");
    try {
      await c.chat({ model, maxTokens: 16, system: [], messages: [{ role: "user", content: "ping" }] });
    } catch (e) {
      throw this.openaiError(e, model);
    }
    return { models };
  }

  /** Моделі GPT для списку в CRM (ключ — з форми або збережений). */
  async openaiModels(apiKey?: string): Promise<{ models: string[]; defaultModel: string; fastModel: string; current: string }> {
    const key = apiKey?.trim() || this.d.runtime.get("OPENAI_API_KEY");
    if (!key) throw new IntegrationError("Вкажіть ключ OpenAI", 400, "OPENAI_API_KEY");
    const current = this.d.runtime.get("OPENAI_MODEL") || OPENAI_DEFAULT_MODEL;
    try {
      const models = await this.openai(key).listModels();
      return { models, defaultModel: OPENAI_DEFAULT_MODEL, fastModel: OPENAI_FAST_MODEL, current };
    } catch (e) {
      throw this.openaiError(e, current);
    }
  }

  async connectAi(
    v: { provider?: "openai" | "anthropic"; apiKey?: string; model?: string; effort?: string; openaiKey?: string; openaiModel?: string },
    actor: string,
  ): Promise<{ model: string; provider: "openai" | "anthropic" }> {
    const provider = v.provider ?? this.ai().chosen;
    if (provider === "openai") {
      const key = v.openaiKey?.trim() || this.d.runtime.get("OPENAI_API_KEY");
      const model = v.openaiModel?.trim() || this.d.runtime.get("OPENAI_MODEL") || OPENAI_DEFAULT_MODEL;
      if (!key) throw new IntegrationError("Вкажіть ключ OpenAI", 400, "OPENAI_API_KEY");
      await this.probeOpenAI(key, model);
      const patch: Partial<Record<IntegrationKey, string>> = { AI_PROVIDER: "openai" };
      if (v.openaiKey) patch.OPENAI_API_KEY = v.openaiKey.trim();
      if (v.openaiModel !== undefined) patch.OPENAI_MODEL = v.openaiModel.trim();
      if (v.effort !== undefined) patch.AI_EFFORT = v.effort.trim();
      await this.set(patch, actor);
      return { model, provider };
    }
    const r = await this.connectClaude(v, actor);
    return { model: r.model, provider };
  }

  private async connectClaude(v: { provider?: string; apiKey?: string; model?: string; effort?: string }, actor: string): Promise<{ model: string }> {
    const key = v.apiKey?.trim() || this.d.runtime.get("ANTHROPIC_API_KEY");
    const model = v.model?.trim() || this.d.runtime.get("AI_MODEL");
    if (!key) throw new IntegrationError("Вкажіть ключ Claude", 400, "ANTHROPIC_API_KEY");
    const name = await this.probeAi(key, model);
    const patch: Partial<Record<IntegrationKey, string>> = v.provider ? { AI_PROVIDER: "anthropic" } : {};
    if (v.apiKey) patch.ANTHROPIC_API_KEY = v.apiKey.trim();
    if (v.model !== undefined) patch.AI_MODEL = v.model.trim();
    if (v.effort !== undefined) patch.AI_EFFORT = v.effort.trim();
    await this.set(patch, actor);
    return { model: name };
  }

  private async probeAi(key: string, model: string): Promise<string> {
    try {
      return await (this.d.aiProbe ?? anthropicProbe)(key, model);
    } catch (e) {
      const s = e instanceof Error ? e.message : String(e);
      if (/401|authentication|invalid x-api-key/i.test(s)) throw new IntegrationError("Claude не прийняв ключ — перевірте його", 400, "ANTHROPIC_API_KEY");
      if (/404|not_found/i.test(s)) throw new IntegrationError(`Модель ${model} недоступна для цього ключа`, 400, "AI_MODEL");
      throw new IntegrationError(`Claude недоступний: ${s.slice(0, 160)}`, 502);
    }
  }

  async testAi(): Promise<TestResult> {
    const ai = this.ai();
    if (ai.chosen === "openai") {
      if (!ai.key) return { ok: false, message: "Ключ OpenAI не задано — ШІ не відповідає, повідомлення йдуть менеджерам" };
      try {
        const started = Date.now();
        await this.probeOpenAI(ai.key, ai.model);
        return { ok: true, message: `Ключ працює, модель ${ai.model} відповіла за ${((Date.now() - started) / 1000).toFixed(1)} с`, details: { provider: "openai", model: ai.model } };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    }
    const key = this.d.runtime.get("ANTHROPIC_API_KEY");
    if (!key) return { ok: false, message: "Ключ не задано — ШІ не відповідає, повідомлення йдуть менеджерам" };
    try {
      const name = await this.probeAi(key, this.d.runtime.get("AI_MODEL"));
      return { ok: true, message: `Ключ працює, модель ${name}` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  // ── Загальне ─────────────────────────────────────────────
  async set(values: Partial<Record<string, string>>, actor: string): Promise<IntegrationKey[]> {
    try {
      return await this.d.runtime.set(values, actor);
    } catch (e) {
      if (e instanceof RuntimeConfigError) throw new IntegrationError(e.message, 400, e.field);
      throw e;
    }
  }

  async disconnect(id: CardId, actor: string): Promise<IntegrationKey[]> {
    const patch = DISCONNECT[id];
    if (!patch) throw new IntegrationError("Цю інтеграцію не можна відключити", 400);
    const keys = Object.keys(patch) as IntegrationKey[];
    const changed = await this.d.runtime.disconnect(keys, actor, patch);
    if (id === "telegram") await this.d.syncBot();
    return changed;
  }

  /** Прибрати значення з CRM — знову діють змінні сервера. */
  async reset(id: CardId, actor: string): Promise<IntegrationKey[]> {
    const changed = await this.d.runtime.reset(CARD_KEYS[id], actor);
    if (id === "telegram") await this.d.syncBot();
    return changed;
  }
}
