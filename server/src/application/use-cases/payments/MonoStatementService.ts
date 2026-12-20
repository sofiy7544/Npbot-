/**
 * 19.12.2026 (власник): виписка рахунку ФОП у monobank — сервер сам бачить перекази за реквізитами (Instagram) і
 * записує оплату, коли збіг надійний; інакше — одне повідомлення менеджерам «схоже на …, перевірте».
 *
 *  - особистий токен (api.monobank.ua) задає ЛИШЕ власник у CRM → Налаштування → Інтеграції → «monobank — виписка ФОП»;
 *    зберігається зашифрованим (SecretBox) у Setting `secret.mono_personal_token`; назад віддаємо лише «перші 4 символи»;
 *    у журнал і в браузер сам токен не потрапляє;
 *  - ОПИТУВАННЯ (таймер у main.ts, ~5 хв), а не вебхук: особистий вебхук monobank без підпису — його можна підробити;
 *  - API: GET /personal/client-info (рахунки; кешуємо 6 год) і GET /personal/statement/{account}/{from}/{to}
 *    (вікно ≤ 31 доба + 1 год, ≤ 500 рядків). Ліміт monobank — 1 запит на 60 с: між запитами ≥ 61 с (ключ у Redis);
 *  - рахунки — лише type "fop" у гривнях; курсор на кожен рахунок у Setting `mono.statement.cursor:<id>`; перший запуск —
 *    48 год назад; кожне надходження обробляється рівно раз (Setting `bank.tx:<id>`, унікальний ключ);
 *  - хто платник / що ігноруємо / коли записуємо сам — чисті правила `domain/bank-statement.ts`;
 *  - поганий токен (401/403) — пауза до нового токена + ОДНЕ повідомлення адмінам; 429 — просто чекаємо;
 *    паузу знімає лише справжня відповідь 2xx від банку (або новий токен);
 *  - жодне надходження не губиться мовчки: помилка обробки → claim знімаємо, наступний прохід повторює (курсор
 *    тримаємо); після 3 невдалих спроб — одне повідомлення «⚠️ помилка обробки». Telegram не відповів —
 *    `notify_failed`, повторюємо наступного проходу. «hold» — не беремо, чекаємо остаточну операцію.
 * Вимикач — немає токена.
 *
 * API: https://api.monobank.ua/docs/ (Особистий API)
 */
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import {
  classifyStatementItem,
  shortPayer,
  matchTransfer,
  MATCH_WINDOW,
  maskIban,
  maskName,
  transferNoticeText,
  transferRecordedText,
  UAH,
  type CandidateOrder,
  type IncomingTransfer,
  type ManualReason,
  type MatchResult,
  type OwnAccounts,
  type StatementItem,
} from "../../../domain/bank-statement.js";
import { esc } from "../../../shared/html.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("mono-statement");

const TOKEN_KEY = "secret.mono_personal_token";
const STATE_KEY = "mono.statement.state";
const cursorKey = (accountId: string) => `mono.statement.cursor:${accountId.slice(0, 80)}`;
export const bankTxKey = (txId: string) => `bank.tx:${txId.slice(0, 80)}`;
const GATE_KEY = "mono:personal:next_call_at";
const LOCK_KEY = "lock:mono-statement";
const failKey = (txId: string) => `mono:statement:fail:${txId.slice(0, 80)}`;
const API = "https://api.monobank.ua";

export const MONO_STATEMENT = {
  /** Пауза між запитами до особистого API (ліміт monobank — 1 на 60 с). */
  gapMs: 61_000,
  /** Рахунки (client-info) перепитуємо не частіше. */
  accountsTtlMs: 6 * 3_600_000,
  /** Перший запуск — дивимось назад. */
  firstLookbackMs: 48 * 3_600_000,
  /** Найдовше вікно виписки monobank — 31 доба + 1 год; беремо з запасом. */
  maxWindowSec: 31 * 24 * 3600,
  /** Перекриття вікон: пізно проведені операції не загубляться (повтор безпечний — bank.tx:<id>). */
  overlapSec: 30 * 60,
  /** Перший запуск: старші за це надходження без точного збігу не розсилаємо поштучно — одне зведення. */
  firstRunQuietMs: 6 * 3_600_000,
  pageLimit: 500,
  /** Скільки разів пробуємо обробити надходження, перш ніж здатися й повідомити «⚠️ помилка обробки». */
  maxAttempts: 3,
  /** «hold» довше за це — уже не чекаємо остаточної операції, повідомляємо менеджерам. */
  holdMaxMs: 3 * 24 * 3_600_000,
  /**
   * claim у статусі "pending" старший за це — попередній прохід упав посеред обробки (процес перезапустився):
   * замок живе 10 хв, тож живий прохід так довго не триває. Такий claim перевіряємо (подія payment_recorded) і обробляємо знову.
   */
  staleClaimMs: 15 * 60_000,
};

/** Для журналу — лише код / назва помилки (текст помилки Prisma може містити ім'я платника). */
export function errCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" || typeof code === "number") return String(code).slice(0, 40);
  return String((e as { name?: unknown } | null)?.name ?? "error").slice(0, 40);
}

const kyivDate = (sec: number) => new Date(sec * 1000).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

type FetchLike = typeof fetch;
type Box = { encrypt(plain: string): string; decrypt(box: string): string; keyId: string };

export type StatementState = {
  accounts: Array<{ iban: string; currency: number }>; // лише «…1234»
  accountsAt: string | null;
  lastCheckAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  paused: boolean;
  noFopNotified: boolean;
  stats: { recorded: number; notified: number; notifyFailed: number; errors: number };
};

const EMPTY_STATE: StatementState = {
  accounts: [], accountsAt: null, lastCheckAt: null, lastOkAt: null, lastError: null, paused: false, noFopNotified: false,
  stats: { recorded: 0, notified: 0, notifyFailed: 0, errors: 0 },
};

/**
 * from/to — вікно; resume — де продовжити після дочитування повної сторінки; first — ще перший запуск (тихе зведення);
 * retryFrom — найстаріша операція, яку треба перечитати (помилка, «hold», Telegram не відповів).
 */
type Cursor = { from: number; to?: number; resume?: number; first?: boolean; retryFrom?: number };

type ItemResult =
  | "ignored" | "duplicate" | "recorded" | "notified" | "quiet" | "retry" | "hold" | "notify_failed" | "recorded_notify_failed";

/** Що лежить у Setting bank.tx:<id> (без імен і IBAN). */
type TxClaim = { amount: number; time: number; status: string; at?: number; final?: string; reason?: string; detail?: string; orderId?: string; number?: string };

export type RecordBankPayment = (
  orderId: bigint,
  amountUah: number,
  actor: string,
  source: Record<string, string | number | null>,
) => Promise<{ recorded: boolean; confirmed: boolean; reason?: string; isPaid?: boolean; prepaidAmount?: number }>;

export type MonoStatementDeps = {
  prisma: Pick<PrismaClient, "setting" | "auditLog">; // setting: findUnique / upsert / create / update / delete
  box: Box;
  redis: Pick<Redis, "get" | "set" | "del">;
  /** Кандидати: не скасовані, не оплачені NEW/CONFIRMED, створені між from і to. */
  candidates: (from: Date, to: Date) => Promise<CandidateOrder[]>;
  record: RecordBankPayment;
  /** Чи вже записано оплату з цим переказом (подія payment_recorded з payload.txId) — після збою посеред запису. */
  recordedTx: (txId: string) => Promise<{ orderId: bigint; number: string } | null>;
  /** Повідомлення адмінам / менеджерам у Telegram (HTML). */
  notify: (html: string) => Promise<unknown>;
  crmUrl?: () => string | null;
  fetch?: FetchLike;
  baseUrl?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type TickResult = {
  ok: boolean;
  skipped?: "no_token" | "paused" | "busy";
  error?: string;
  /** Скільки секунд чекати до наступного запиту (ручна перевірка). */
  waitSec?: number;
  accounts?: number;
  checked: number;
  recorded: number;
  notified: number;
  ignored: number;
  /** Повідомлення, які Telegram не прийняв (повторимо наступного проходу). */
  notifyFailed?: number;
  /** Надходження, які не вдалося обробити (повторимо). */
  retry?: number;
};

class ApiError extends Error {
  constructor(readonly status: number) {
    super(`monobank ${status}`);
  }
}

export class MonoStatementService {
  private tokenCache: { at: number; value: string } | null = null;
  private accountsCache: { at: number; fop: Array<{ id: string; iban: string }>; own: OwnAccounts } | null = null;
  /** У цьому проході банк хоч раз відповів 2xx — лише тоді знімаємо паузу. */
  private gotOk = false;
  /** Лічильник невдалих спроб (запасний, якщо Redis недоступний). */
  private readonly fails = new Map<string, number>();

  constructor(private readonly d: MonoStatementDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private get http(): FetchLike {
    return this.d.fetch ?? fetch;
  }

  // ── Токен (як MonoAcquiringService: зашифровано, назад не віддаємо) ──
  async token(): Promise<string> {
    if (this.tokenCache && this.now() - this.tokenCache.at < 10_000) return this.tokenCache.value;
    let readFailed = false;
    const row = await this.d.prisma.setting.findUnique({ where: { key: TOKEN_KEY } }).catch((e) => {
      readFailed = true;
      log.warn({ err: errCode(e) }, "mono_statement.read_failed");
      return null;
    });
    let value = "";
    const v = row?.value as { box?: unknown } | null | undefined;
    if (v && typeof v.box === "string" && v.box) {
      try {
        value = this.d.box.decrypt(v.box);
      } catch (e) {
        log.warn({ err: errCode(e) }, "mono_statement.decrypt_failed");
      }
    }
    if (!readFailed) this.tokenCache = { at: this.now(), value };
    return value;
  }

  async enabled(): Promise<boolean> {
    return Boolean((await this.token()).trim());
  }

  async state(): Promise<StatementState> {
    const row = await this.d.prisma.setting.findUnique({ where: { key: STATE_KEY } }).catch(() => null);
    const v = (row?.value ?? {}) as Partial<StatementState>;
    return { ...EMPTY_STATE, ...v, stats: { ...EMPTY_STATE.stats, ...(v.stats ?? {}) } };
  }

  private async saveState(patch: Partial<StatementState>): Promise<StatementState> {
    const next = { ...(await this.state()), ...patch };
    const value = JSON.parse(JSON.stringify(next));
    await this.d.prisma.setting
      .upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value, updatedBy: "mono:statement" }, update: { value, updatedBy: "mono:statement" } })
      .catch((e) => log.warn({ err: errCode(e) }, "mono_statement.state_save_failed"));
    return next;
  }

  /** Для CRM: чи задано, перші 4 символи, стан перевірок (сам токен назад НІКОЛИ не віддаємо). */
  async describe() {
    const row = await this.d.prisma.setting.findUnique({ where: { key: TOKEN_KEY } }).catch(() => null);
    const tok = (await this.token()).trim();
    const hasBox = Boolean((row?.value as { box?: unknown } | null)?.box);
    const st = await this.state();
    return {
      set: Boolean(tok),
      hint: tok ? tok.slice(0, 4) : null,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
      unreadable: hasBox && !tok,
      accounts: st.accounts,
      lastCheckAt: st.lastCheckAt,
      lastOkAt: st.lastOkAt,
      lastError: st.lastError,
      paused: st.paused,
      stats: st.stats,
    };
  }

  async setToken(text: string, actor: string): Promise<void> {
    const clean = text.replace(/\s+/g, "").slice(0, 200);
    const value = clean ? { box: this.d.box.encrypt(clean), keyId: this.d.box.keyId } : { box: "", keyId: this.d.box.keyId };
    await this.d.prisma.setting.upsert({ where: { key: TOKEN_KEY }, create: { key: TOKEN_KEY, value, updatedBy: actor }, update: { value, updatedBy: actor } });
    await this.d.prisma.auditLog
      .create({ data: { action: clean ? "mono_statement.token.set" : "mono_statement.token.clear", entityType: "Setting", after: { by: actor } } })
      .catch(() => undefined);
    this.tokenCache = null;
    this.accountsCache = null;
    // Новий токен — нова спроба: знімаємо паузу й старі помилки (курсори лишаються — повтор безпечний).
    await this.saveState({ paused: false, lastError: null, noFopNotified: false, accounts: [], accountsAt: null });
  }

  // ── Запити до monobank: ≥ 61 с між будь-якими двома ──
  /** Скільки мс ще чекати до дозволеного запиту. */
  private async gateWait(): Promise<number> {
    const next = Number((await this.d.redis.get(GATE_KEY).catch(() => null)) ?? 0);
    return Math.max(0, next - this.now());
  }
  private async gateTake(extraMs = 0): Promise<void> {
    const at = this.now() + MONO_STATEMENT.gapMs + extraMs;
    await this.d.redis.set(GATE_KEY, String(at), "PX", MONO_STATEMENT.gapMs + extraMs + 5_000).catch(() => null);
  }

  private async call<T>(path: string, token: string): Promise<T> {
    await this.gateTake();
    let res: Response;
    try {
      res = await this.http(`${this.d.baseUrl ?? API}${path}`, { headers: { "X-Token": token } });
    } catch (e) {
      log.warn({ err: errCode(e) }, "mono_statement.network");
      throw new ApiError(0);
    }
    if (res.status === 429) await this.gateTake(60_000);
    if (!res.ok) throw new ApiError(res.status);
    this.gotOk = true;
    return (await res.json()) as T;
  }

  private async loadAccounts(token: string): Promise<{ fop: Array<{ id: string; iban: string }>; own: OwnAccounts }> {
    type ClientInfo = { name?: string; accounts?: Array<{ id?: string; iban?: string; currencyCode?: number; type?: string }> };
    const info = await this.call<ClientInfo>("/personal/client-info", token);
    const all = Array.isArray(info.accounts) ? info.accounts : [];
    const fop = all
      .filter((a) => a && typeof a.id === "string" && a.type === "fop" && a.currencyCode === UAH)
      .map((a) => ({ id: String(a.id), iban: String(a.iban ?? "") }));
    const own: OwnAccounts = { ibans: all.map((a) => String(a?.iban ?? "")).filter(Boolean), ownerName: typeof info.name === "string" ? info.name : null };
    this.accountsCache = { at: this.now(), fop, own };
    await this.saveState({ accounts: fop.map((a) => ({ iban: maskIban(a.iban), currency: UAH })), accountsAt: new Date(this.now()).toISOString() });
    return { fop, own };
  }

  /**
   * Один прохід. Таймер (manual=false) чекає паузу між запитами сам; ручна перевірка з CRM (manual=true) не чекає:
   * якщо запит зараз заборонено — повертає waitSec.
   */
  async tick(opts: { manual?: boolean } = {}): Promise<TickResult> {
    const res: TickResult = { ok: true, checked: 0, recorded: 0, notified: 0, ignored: 0 };
    const token = (await this.token()).trim();
    if (!token) return { ...res, ok: false, skipped: "no_token" };
    const st0 = await this.state();
    if (st0.paused && !opts.manual) return { ...res, ok: false, skipped: "paused" };
    const lock = `${process.pid}:${this.now()}`;
    const locked = await this.d.redis.set(LOCK_KEY, lock, "EX", 600, "NX").catch(() => null);
    if (!locked) return { ...res, ok: false, skipped: "busy" };
    try {
      return await this.run(token, res, Boolean(opts.manual));
    } finally {
      if ((await this.d.redis.get(LOCK_KEY).catch(() => null)) === lock) await this.d.redis.del(LOCK_KEY).catch(() => 0);
    }
  }

  /** Дочекатись дозволеного запиту (таймер) або повернути, скільки чекати (ручна перевірка). */
  private async waitTurn(manual: boolean): Promise<number> {
    const w = await this.gateWait();
    if (!w) return 0;
    if (manual || w > MONO_STATEMENT.gapMs + 65_000) return w;
    await (this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(w);
    return 0;
  }

  private async run(token: string, res: TickResult, manual: boolean): Promise<TickResult> {
    const startedAt = new Date(this.now()).toISOString();
    this.gotOk = false;
    // Паузу знімає лише справжня відповідь банку 2xx у цьому проході (не «зачекайте N с» і не кеш рахунків).
    const unpause = (): Partial<StatementState> => (this.gotOk ? { paused: false } : {});
    try {
      let acc = this.accountsCache && this.now() - this.accountsCache.at < MONO_STATEMENT.accountsTtlMs ? this.accountsCache : null;
      if (!acc) {
        const w = await this.waitTurn(manual);
        if (w) return { ...res, ok: false, waitSec: Math.ceil(w / 1000) };
        acc = { at: this.now(), ...(await this.loadAccounts(token)) };
      }
      res.accounts = acc.fop.length;
      if (!acc.fop.length) {
        const st = await this.state();
        if (!st.noFopNotified) {
          await this.d.notify("⚠️ <b>monobank — виписка ФОП:</b> токен працює, але рахунку ФОП у гривнях не знайдено. Перевірте, що токен створено в застосунку власника ФОП (api.monobank.ua).").catch(() => undefined);
        }
        await this.saveState({ lastCheckAt: startedAt, lastError: "no_fop", noFopNotified: true, ...unpause() });
        return { ...res, ok: false, error: "no_fop" };
      }
      for (const a of acc.fop) {
        const w = await this.waitTurn(manual);
        if (w) {
          await this.saveState({ lastCheckAt: startedAt, ...unpause() });
          return { ...res, ok: res.checked > 0, waitSec: Math.ceil(w / 1000) };
        }
        await this.account(token, a, acc.own, res);
      }
      const st = await this.state();
      await this.saveState({
        lastCheckAt: startedAt,
        lastOkAt: startedAt,
        lastError: res.notifyFailed ? "notify_failed" : res.retry ? "item_failed" : null,
        ...unpause(),
        stats: {
          recorded: st.stats.recorded + res.recorded,
          notified: st.stats.notified + res.notified,
          notifyFailed: st.stats.notifyFailed + (res.notifyFailed ?? 0),
          errors: st.stats.errors + (res.retry ?? 0),
        },
      });
      if (res.checked) log.info({ checked: res.checked, recorded: res.recorded, notified: res.notified, ignored: res.ignored, notifyFailed: res.notifyFailed ?? 0, retry: res.retry ?? 0 }, "mono_statement.done");
      return res;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : -1;
      const st = await this.state();
      if (status === 401 || status === 403) {
        this.accountsCache = null;
        // Поки йшов запит, власник міг зберегти НОВИЙ токен — тоді не ставимо його на паузу.
        this.tokenCache = null;
        if ((await this.token()).trim() !== token) {
          log.info({ status }, "mono_statement.token_changed");
          return { ...res, ok: false, error: "token_changed" };
        }
        if (!st.paused) {
          await this.d.notify("⚠️ <b>monobank — виписка ФОП зупинена:</b> банк не приймає токен (його відкликали або він неправильний). Створіть новий на api.monobank.ua і вставте в CRM → Налаштування → Інтеграції → «monobank — виписка ФОП».").catch(() => undefined);
        }
        await this.saveState({ lastCheckAt: startedAt, lastError: "bad_token", paused: true });
        log.warn({ status }, "mono_statement.bad_token");
        return { ...res, ok: false, error: "bad_token" };
      }
      const code = status === 429 ? "rate_limit" : status === 0 ? "network" : status > 0 ? `http_${status}` : "error";
      if (status < 0) log.warn({ err: errCode(e) }, "mono_statement.failed");
      else log.warn({ status }, "mono_statement.http_failed");
      await this.saveState({ lastCheckAt: startedAt, lastError: code });
      return { ...res, ok: false, error: code };
    }
  }

  private async readCursor(accountId: string): Promise<Cursor | null> {
    const row = await this.d.prisma.setting.findUnique({ where: { key: cursorKey(accountId) } });
    const v = row?.value as Partial<Cursor> | null | undefined;
    if (!v || !Number.isFinite(v.from)) return null;
    return {
      from: Number(v.from),
      ...(Number.isFinite(v.to) ? { to: Number(v.to) } : {}),
      ...(Number.isFinite(v.resume) ? { resume: Number(v.resume) } : {}),
      ...(v.first === true ? { first: true } : {}),
      ...(Number.isFinite(v.retryFrom) ? { retryFrom: Number(v.retryFrom) } : {}),
    };
  }
  private async saveCursor(accountId: string, c: Cursor): Promise<void> {
    const key = cursorKey(accountId);
    const value = JSON.parse(JSON.stringify(c));
    await this.d.prisma.setting.upsert({ where: { key }, create: { key, value, updatedBy: "mono:statement" }, update: { value, updatedBy: "mono:statement" } });
  }

  private async account(token: string, a: { id: string; iban: string }, own: OwnAccounts, res: TickResult): Promise<void> {
    const nowSec = Math.floor(this.now() / 1000);
    const cur = await this.readCursor(a.id);
    // Перший запуск (і всі сторінки його дочитування) — старі надходження без збігу йдуть одним зведенням.
    const firstRun = !cur || cur.first === true;
    let from = cur?.from ?? Math.floor((this.now() - MONO_STATEMENT.firstLookbackMs) / 1000);
    const to = cur?.to ?? nowSec;
    let retryFrom = cur?.retryFrom;
    if (to - from > MONO_STATEMENT.maxWindowSec) {
      const lostFrom = from;
      from = to - MONO_STATEMENT.maxWindowSec;
      if (retryFrom != null && retryFrom < from) retryFrom = undefined;
      if (cur) {
        // Сервер не читав виписку понад 31 добу (довше не віддає банк) — ОДНЕ повідомлення: курсор зсуваємо одразу.
        await this.saveCursor(a.id, { ...cur, from, retryFrom });
        log.warn({ lostFrom, from }, "mono_statement.window_skipped");
        res.notified++;
        await this.d
          .notify(`⚠️ <b>monobank — виписка ФОП:</b> сервер довго не читав виписку, а банк віддає лише 31 добу. Надходження з ${esc(kyivDate(lostFrom))} по ${esc(kyivDate(from))} НЕ перевірено — перегляньте їх у застосунку monobank і позначте оплати в CRM вручну.`)
          .catch((e) => log.warn({ err: errCode(e) }, "mono_statement.notify_failed"));
      }
    }
    const raw = await this.call<StatementItem[]>(`/personal/statement/${encodeURIComponent(a.id)}/${from}/${to}`, token);
    const items = (Array.isArray(raw) ? raw : []).filter((x) => x && typeof x === "object");
    const quiet: IncomingTransfer[] = [];
    // Найстаріша операція, яку треба перечитати наступного проходу (курсор не відпускаємо далі неї).
    const again = { at: null as number | null };
    const keep = (time: unknown) => {
      const tm = Math.floor(Number(time));
      if (Number.isFinite(tm)) again.at = again.at == null ? tm : Math.min(again.at, tm);
    };
    const failedNotice = () => {
      res.notifyFailed = (res.notifyFailed ?? 0) + 1;
    };
    for (const it of [...items].sort((x, y) => Number(x.time) - Number(y.time))) {
      res.checked++;
      let r: ItemResult | { quiet: IncomingTransfer };
      try {
        r = await this.item(it, own, firstRun);
      } catch (e) {
        // Сюди — лише збій ДО claim (база недоступна): нічого не зайнято, наступний прохід повторить.
        log.warn({ tx: String(it.id).slice(0, 40), err: errCode(e) }, "mono_statement.item_failed");
        r = "retry";
      }
      if (typeof r === "object") quiet.push(r.quiet);
      else if (r === "ignored") res.ignored++;
      else if (r === "recorded") res.recorded++;
      else if (r === "notified") res.notified++;
      else if (r === "retry") {
        res.retry = (res.retry ?? 0) + 1;
        keep(it.time);
      } else if (r === "hold") keep(it.time);
      else if (r === "notify_failed") {
        failedNotice();
        keep(it.time);
      } else if (r === "recorded_notify_failed") {
        res.recorded++;
        failedNotice();
        keep(it.time);
      }
    }
    if (quiet.length) {
      try {
        await this.d.notify(`💳 <b>monobank — виписка ФОП підключена.</b> За останні 48 год є ще надходження без точного збігу із замовленнями (кількість надходжень: ${quiet.length}) — їх не розсилаю поштучно; перевірте в застосунку monobank, чи всі ці оплати позначено в CRM.`);
        res.notified++;
      } catch (e) {
        // Зведення не дійшло — кожне надходження повідомимо окремо наступного проходу.
        log.warn({ err: errCode(e), count: quiet.length }, "mono_statement.notify_failed");
        failedNotice();
        for (const t of quiet) {
          const row = await this.readClaim(t).catch(() => null);
          await this.settle(t, { ...(row ?? {}), status: "notify_failed", final: "notified" });
          keep(t.time);
        }
      }
    }
    if (again.at != null) retryFrom = retryFrom == null ? again.at : Math.min(retryFrom, again.at);
    // Повна сторінка (500): старіша частина вікна ще не прочитана — наступний прохід дочитає [from, найстаріший];
    // після цього продовжимо з того місця, де почали (resume).
    const resume = cur?.resume ?? to;
    if (items.length >= MONO_STATEMENT.pageLimit) {
      const oldest = Math.min(...items.map((x) => Math.floor(Number(x.time))).filter(Number.isFinite));
      if (Number.isFinite(oldest)) {
        // Уся сторінка — одна секунда (oldest = to): інакше читали б ту саму сторінку вічно — крок на 1 с назад.
        const nextTo = oldest < to ? oldest : to - 1;
        const crowded = oldest >= to || nextTo <= from;
        if (crowded) {
          // Понад 500 операцій за одну секунду — частину банк не віддасть; кажемо людям, а не мовчимо.
          log.warn({ at: oldest }, "mono_statement.page_crowded");
          res.notified++;
          await this.d
            .notify(`⚠️ <b>monobank — виписка ФОП:</b> у виписці понад ${MONO_STATEMENT.pageLimit} операцій за одну секунду (${esc(kyivDate(oldest))}) — частину банк не віддав. Перевірте надходження за цей час у застосунку monobank.`)
            .catch((e) => log.warn({ err: errCode(e) }, "mono_statement.notify_failed"));
        }
        if (nextTo > from) {
          await this.saveCursor(a.id, { from, to: nextTo, resume, ...(firstRun ? { first: true } : {}), ...(retryFrom != null ? { retryFrom } : {}) });
          return;
        }
      }
    }
    const next = Math.max(from, resume - MONO_STATEMENT.overlapSec);
    await this.saveCursor(a.id, { from: retryFrom != null ? Math.min(next, retryFrom) : next });
  }

  /** Один рядок виписки. Повертає, що сталося. */
  private async item(it: StatementItem, own: OwnAccounts, firstRun: boolean): Promise<ItemResult | { quiet: IncomingTransfer }> {
    const c = classifyStatementItem(it, own);
    if (c.kind === "ignore") return "ignored";
    const t = c.transfer;
    const at = t.time * 1000;
    // «hold»: не займаємо — остаточна операція (той самий id) прийде пізніше; курсор тримаємо. Дуже старий hold — менеджерам.
    if (t.hold && this.now() - at < MONO_STATEMENT.holdMaxMs) return "hold";
    const cl = await this.claim(t);
    if (cl === "dup") return "duplicate";
    const crm = this.d.crmUrl?.() ?? null;
    if (cl !== "new") {
      if (cl.status !== "pending") return this.renotify(t, cl, crm);
      // Попередній прохід упав посеред обробки (claim "pending" давно): спершу — чи не записано вже оплату.
      let done: { orderId: bigint; number: string } | null;
      try {
        done = await this.d.recordedTx(t.txId);
      } catch (e) {
        log.warn({ tx: t.txId.slice(0, 40), err: errCode(e) }, "mono_statement.recorded_check_failed");
        return this.giveUp(t, crm);
      }
      if (done) {
        const r = await this.announce(t, transferRecordedText(t, { number: done.number, id: done.orderId }, "Під час запису була помилка — перевірте замовлення в CRM.", crm), { status: "recorded", orderId: String(done.orderId), number: done.number });
        return r === "ok" ? "recorded" : "recorded_notify_failed";
      }
      log.warn({ tx: t.txId.slice(0, 40) }, "mono_statement.stale_claim");
      await this.settle(t, { status: "pending", at: this.now() });
    }
    const logBase = { tx: t.txId.slice(0, 40), amount: t.amountUah, payer: maskName(t.payer) };
    let recordStarted = false;
    try {
      const orders = await this.d.candidates(new Date(at - MATCH_WINDOW.maxAgeMs), new Date(at + MATCH_WINDOW.slackMs));
      const m = matchTransfer(t, orders);
      if (m.kind === "auto") {
        recordStarted = true;
        const rec = await this.d.record(m.order.id, t.amountUah, "mono:statement", {
          via: "fop_transfer",
          txId: t.txId,
          payer: shortPayer(t.payer, m.order.lastName) || null,
          iban: t.ibanLast4 || null,
          signal: m.signal,
        });
        // Відмова — нічого не записано; записано — recordStarted лишається (збій далі перевіряємо подією, а не повторюємо).
        if (!rec.recorded) recordStarted = false;
        this.clearFails(t.txId);
        const ids = { orderId: String(m.order.id), number: m.order.number };
        if (rec.recorded) {
          const extra = rec.confirmed
            ? "Замовлення з сайту підтверджено автоматично — можна створювати ТТН."
            : `${rec.isPaid ? "Оплачено повністю." : `Передоплата ${rec.prepaidAmount ?? t.amountUah} ₴.`} Статус не змінено — перевірте й підтвердьте відправку.`;
          log.info({ ...logBase, orderId: ids.orderId, signal: m.signal }, "mono_statement.recorded");
          const r = await this.announce(t, transferRecordedText(t, m.order, extra, crm), { status: "recorded", ...ids });
          return r === "ok" ? "recorded" : "recorded_notify_failed";
        }
        log.warn({ ...logBase, orderId: ids.orderId, reason: rec.reason }, "mono_statement.record_refused");
        const refused: Extract<MatchResult, { kind: "manual" }> = { kind: "manual", reason: "record_refused", detail: rec.reason ?? null, suggestions: [{ order: m.order, due: m.due }] };
        const r = await this.announce(t, transferNoticeText(t, refused, crm), { status: "notified", reason: "record_refused", detail: String(rec.reason ?? "").slice(0, 40), ...ids });
        return r === "ok" ? "notified" : "notify_failed";
      }
      this.clearFails(t.txId);
      log.info({ ...logBase, reason: m.reason, suggestions: m.suggestions.length }, "mono_statement.manual");
      if (firstRun && this.now() - at > MONO_STATEMENT.firstRunQuietMs) {
        await this.settle(t, { status: "quiet", reason: m.reason });
        return { quiet: t };
      }
      const r = await this.announce(t, transferNoticeText(t, m, crm), { status: "notified", reason: m.reason });
      return r === "ok" ? "notified" : "notify_failed";
    } catch (e) {
      return this.failed(t, e, recordStarted, crm);
    }
  }

  /** Збій після claim: ніколи не губимо надходження мовчки. */
  private async failed(t: IncomingTransfer, e: unknown, recordStarted: boolean, crm: string | null): Promise<ItemResult> {
    log.warn({ tx: t.txId.slice(0, 40), err: errCode(e), recordStarted }, "mono_statement.item_failed");
    if (recordStarted) {
      // Запис міг пройти (подія payment_recorded пишеться в тій самій транзакції, що й оплата) — перевіряємо, перш ніж повторювати.
      let done: { orderId: bigint; number: string } | null | undefined;
      try {
        done = await this.d.recordedTx(t.txId);
      } catch (e2) {
        log.warn({ tx: t.txId.slice(0, 40), err: errCode(e2) }, "mono_statement.recorded_check_failed");
        done = undefined;
      }
      if (done) {
        this.clearFails(t.txId);
        const r = await this.announce(t, transferRecordedText(t, { number: done.number, id: done.orderId }, "Під час запису була помилка — перевірте замовлення в CRM.", crm), { status: "recorded", orderId: String(done.orderId), number: done.number });
        return r === "ok" ? "recorded" : "recorded_notify_failed";
      }
      if (done === undefined) {
        // Не знаємо, чи записано, — автоматично НЕ повторюємо (щоб не записати двічі): одразу людям.
        return this.giveUp(t, crm);
      }
    }
    const n = await this.bumpFail(t.txId);
    if (n < MONO_STATEMENT.maxAttempts) {
      const freed = await this.d.prisma.setting
        .delete({ where: { key: bankTxKey(t.txId) } })
        .then(() => true)
        .catch((e2) => {
          log.warn({ tx: t.txId.slice(0, 40), err: errCode(e2) }, "mono_statement.unclaim_failed");
          return false;
        });
      if (freed) return "retry";
    }
    return this.giveUp(t, crm);
  }

  /** Здаємось: status "error" + одне повідомлення менеджерам «⚠️ помилка обробки». */
  private async giveUp(t: IncomingTransfer, crm: string | null): Promise<ItemResult> {
    this.clearFails(t.txId);
    const r = await this.announce(t, transferNoticeText(t, { kind: "manual", reason: "error", suggestions: [] }, crm), { status: "error", reason: "error" });
    return r === "ok" ? "notified" : "notify_failed";
  }

  /** Повторно надіслати повідомлення, яке Telegram не прийняв минулого разу. */
  private async renotify(t: IncomingTransfer, v: TxClaim, crm: string | null): Promise<ItemResult> {
    const final = v.final === "recorded" || v.final === "error" ? v.final : "notified";
    const ids = v.orderId && v.number ? { orderId: v.orderId, number: v.number } : {};
    let html: string;
    if (final === "recorded" && v.orderId && v.number) {
      html = transferRecordedText(t, { number: v.number, id: BigInt(v.orderId) }, "Перевірте замовлення в CRM.", crm);
    } else {
      const at = t.time * 1000;
      const orders = await this.d.candidates(new Date(at - MATCH_WINDOW.maxAgeMs), new Date(at + MATCH_WINDOW.slackMs)).catch(() => [] as CandidateOrder[]);
      const reason = (v.reason ?? "no_signal") as ManualReason;
      const m = matchTransfer(t, orders);
      const suggestions = m.kind === "manual" ? m.suggestions : [{ order: m.order, due: m.due }];
      html = transferNoticeText(t, { kind: "manual", reason, detail: v.detail ?? null, suggestions }, crm);
    }
    const r = await this.announce(t, html, { status: final, ...(v.reason ? { reason: v.reason } : {}), ...(v.detail ? { detail: v.detail } : {}), ...ids });
    return r === "ok" ? "notified" : "notify_failed";
  }

  /** Надіслати й записати підсумок. Telegram не прийняв — status "notify_failed" (повторимо наступного проходу). */
  private async announce(t: IncomingTransfer, html: string, v: Omit<TxClaim, "amount" | "time">): Promise<"ok" | "failed"> {
    try {
      await this.d.notify(html);
    } catch (e) {
      log.warn({ tx: t.txId.slice(0, 40), err: errCode(e) }, "mono_statement.notify_failed");
      await this.settle(t, { ...v, status: "notify_failed", final: v.status });
      return "failed";
    }
    await this.settle(t, v);
    return "ok";
  }

  private async bumpFail(txId: string): Promise<number> {
    const fromRedis = Number((await this.d.redis.get(failKey(txId)).catch(() => null)) ?? 0) || 0;
    const n = Math.max(fromRedis, this.fails.get(txId) ?? 0) + 1;
    this.fails.set(txId, n);
    await this.d.redis.set(failKey(txId), String(n), "EX", 3 * 86_400).catch(() => null);
    return n;
  }
  private clearFails(txId: string): void {
    if (!this.fails.has(txId)) return;
    this.fails.delete(txId);
    void this.d.redis.del(failKey(txId)).catch(() => 0);
  }

  /**
   * Рівно раз на операцію: унікальний ключ bank.tx:<id> (без імен і IBAN). "dup" — уже оброблено (або обробляється зараз);
   * TxClaim — повторити повідомлення (notify_failed) або дообробити «завислий» claim (pending, прохід упав).
   */
  private async claim(t: IncomingTransfer): Promise<"new" | "dup" | TxClaim> {
    try {
      await this.d.prisma.setting.create({ data: { key: bankTxKey(t.txId), value: { amount: t.amountUah, time: t.time, status: "pending", at: this.now() }, updatedBy: "mono:statement" } });
      return "new";
    } catch (e) {
      if ((e as { code?: string })?.code !== "P2002") throw e;
    }
    const v = await this.readClaim(t);
    if (v?.status === "notify_failed") return v;
    // "pending" без руху понад 15 хв — прохід упав посеред обробки (перезапуск сервера): не губимо мовчки.
    if (v?.status === "pending" && !(this.now() - Number(v.at ?? 0) < MONO_STATEMENT.staleClaimMs)) return v;
    return "dup";
  }
  private async readClaim(t: IncomingTransfer): Promise<TxClaim | null> {
    const row = await this.d.prisma.setting.findUnique({ where: { key: bankTxKey(t.txId) } });
    const v = row?.value as TxClaim | null | undefined;
    return v && typeof v === "object" ? v : null;
  }
  private async settle(t: IncomingTransfer, v: Partial<TxClaim>): Promise<void> {
    const value = JSON.parse(JSON.stringify({ ...v, amount: t.amountUah, time: t.time }));
    await this.d.prisma.setting
      .update({ where: { key: bankTxKey(t.txId) }, data: { value } })
      .catch((e) => log.warn({ tx: t.txId.slice(0, 40), err: errCode(e) }, "mono_statement.settle_failed"));
  }
}
