/**
 * Інтернет-еквайринг Monobank ("plata by mono"): бот надсилає клієнту посилання на оплату з уже
 * проставленою сумою (Apple Pay / Google Pay / картка). Гроші йдуть на рахунок ФОП.
 *
 *  - токен задає ЛИШЕ власник у CRM → Налаштування (зберігається зашифрованим SecretBox, як реквізити ФОП);
 *    у браузер і в промпт ШІ він не потрапляє;
 *  - сервер створює інвойс (invoice/create) і надсилає pageUrl; суму рахує CRM, не ШІ;
 *  - статус оплати приходить вебхуком; підпис X-Sign перевіряємо публічним ключем Mono (ECDSA P-256, SHA-256);
 *  - оплату для відправки НЕ підтверджуємо автоматично — ставимо «оплату отримано», менеджер звіряє.
 *
 * API: https://monobank.ua/api-docs/acquiring/
 */
import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { SecretBox } from "../../../infrastructure/security/SecretBox.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("mono-acquiring");
const KEY = "secret.mono_acquiring_token";
const API = "https://api.monobank.ua/api/merchant";
export const MONO_CCY_UAH = 980;

export type MonoInvoice = { invoiceId: string; pageUrl: string };
export type MonoWebhook = { invoiceId: string; status: string; amount: number; ccy?: number; reference?: string; modifiedDate?: string };

type FetchLike = typeof fetch;

/** Сайт чекає відповіді на замовлення 20 с — дві спроби мають вкластися. */
const INVOICE_TIMEOUT_MS = 6000;

export class MonoAcquiringService {
  private cache: { at: number; value: string } | null = null;
  private pubKey: string | null = null;
  /** Аудит 18.12.2026: свіжий ключ при невдалому підписі — не частіше ніж раз на 5 хв (інакше сміттєві запити = запити до Mono). */
  private forcedAt = 0;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly box: SecretBox,
    private readonly opts: { fetch?: FetchLike; baseUrl?: string; webhookUrl?: () => string; redirectUrl?: () => string } = {},
  ) {}

  private get base(): string {
    return this.opts.baseUrl ?? API;
  }
  private get http(): FetchLike {
    return this.opts.fetch ?? fetch;
  }

  /** Токен еквайрингу або "" (не задано / не вдалося розшифрувати — змінився SECRETS_KEY). */
  async token(): Promise<string> {
    if (this.cache && Date.now() - this.cache.at < 10_000) return this.cache.value;
    // Збій БД ≠ «не задано»: пишемо в журнал і не кешуємо порожнє значення.
    let readFailed = false;
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } }).catch((e) => {
      readFailed = true;
      log.warn({ err: String(e) }, "mono.read_failed");
      return null;
    });
    let value = "";
    const v = row?.value as { box?: unknown } | null | undefined;
    if (v && typeof v.box === "string" && v.box) {
      try {
        value = this.box.decrypt(v.box);
      } catch (e) {
        log.warn({ err: String(e) }, "mono.decrypt_failed");
      }
    }
    if (!readFailed) this.cache = { at: Date.now(), value };
    return value;
  }

  async enabled(): Promise<boolean> {
    return Boolean((await this.token()).trim());
  }

  /** Для CRM: чи задано, коли й ким (сам токен назад НІКОЛИ не віддаємо). */
  async describe(): Promise<{ set: boolean; updatedAt: Date | null; updatedBy: string | null; unreadable: boolean }> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } }).catch(() => null);
    const tok = await this.token();
    const hasBox = Boolean((row?.value as { box?: unknown } | null)?.box);
    return { set: Boolean(tok), updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null, unreadable: hasBox && !tok };
  }

  async setToken(text: string, actor: string): Promise<void> {
    const clean = text.replace(/\s+/g, "").slice(0, 200);
    const value = clean ? { box: this.box.encrypt(clean), keyId: this.box.keyId } : { box: "", keyId: this.box.keyId };
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value, updatedBy: actor }, update: { value, updatedBy: actor } });
    await this.prisma.auditLog
      .create({ data: { action: clean ? "mono.token.set" : "mono.token.clear", entityType: "Setting", after: { by: actor } } })
      .catch(() => undefined);
    this.cache = null;
    this.pubKey = null;
  }

  /** Створити інвойс. Повертає посилання на оплату або null (не налаштовано / помилка). amountUah у гривнях. */
  async createInvoice(o: { amountUah: number; reference: string; destination: string }): Promise<MonoInvoice | null> {
    const token = (await this.token()).trim();
    if (!token) return null;
    const amount = Math.round(o.amountUah * 100);
    if (!(amount > 0 && amount <= 100_000_000)) return null;
    const body: Record<string, unknown> = {
      amount,
      ccy: MONO_CCY_UAH,
      paymentType: "debit",
      merchantPaymInfo: { reference: o.reference.slice(0, 100), destination: o.destination.slice(0, 280) },
      validity: 3 * 24 * 3600,
    };
    const hook = this.opts.webhookUrl?.();
    if (hook) body.webHookUrl = hook;
    const red = this.opts.redirectUrl?.();
    if (red) body.redirectUrl = red;
    // 26.12.2026: одна повторна спроба і межа часу — раніше один збій банку лишав покупця без кнопки оплати.
    // Повтор безпечний: зайвий неоплачений рахунок просто згасне. 4xx (токен, дані) не повторюємо.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await this.http(`${this.base}/invoice/create`, {
          method: "POST",
          headers: { "X-Token": token, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(INVOICE_TIMEOUT_MS),
        });
        if (!res.ok) {
          log.warn({ status: res.status, attempt, text: (await res.text().catch(() => "")).slice(0, 300) }, "mono.invoice_failed");
          if (res.status < 500 && res.status !== 429) return null;
          continue;
        }
        const j = (await res.json()) as Partial<MonoInvoice>;
        if (j.invoiceId && j.pageUrl) return { invoiceId: j.invoiceId, pageUrl: j.pageUrl };
      } catch (e) {
        log.warn({ err: String(e), attempt }, "mono.invoice_error");
      }
    }
    return null;
  }

  /** Перевірка підключення: створює пробний інвойс на 1 грн і повертає посилання або текст помилки. */
  async test(): Promise<{ ok: boolean; pageUrl?: string; error?: string }> {
    const token = (await this.token()).trim();
    if (!token) return { ok: false, error: "Токен не задано" };
    const body = {
      amount: 100,
      ccy: MONO_CCY_UAH,
      paymentType: "debit",
      merchantPaymInfo: { reference: "test", destination: "Тест підключення StanSmay" },
      validity: 3600,
    };
    try {
      const res = await this.http(`${this.base}/invoice/create`, {
        method: "POST",
        headers: { "X-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const txt = (await res.text().catch(() => "")).slice(0, 300);
        return { ok: false, error: `Mono ${res.status}: ${txt || "помилка"}` };
      }
      const j = (await res.json()) as Partial<MonoInvoice>;
      if (!j.pageUrl) return { ok: false, error: "Mono не повернув посилання на оплату" };
      return { ok: true, pageUrl: j.pageUrl };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  async getStatus(invoiceId: string): Promise<MonoWebhook | null> {
    const token = (await this.token()).trim();
    if (!token) return null;
    try {
      const res = await this.http(`${this.base}/invoice/status?invoiceId=${encodeURIComponent(invoiceId)}`, { headers: { "X-Token": token } });
      if (!res.ok) return null;
      return (await res.json()) as MonoWebhook;
    } catch {
      return null;
    }
  }

  /**
   * Аудит 18.12.2026: підпис X-Sign доводить лише, що вебхук від Mono, а не що інвойс — НАШ.
   * Перепитуємо статус нашим токеном (чужий інвойс → помилка): оплату зараховуємо лише якщо
   * success, той самий reference, гривні; сума — з відповіді Mono, а не з тіла вебхука.
   */
  async confirmPaid(w: MonoWebhook): Promise<{ ok: true; amountUah: number } | { ok: false; reason: string }> {
    if (!w.invoiceId) return { ok: false, reason: "no_invoice" };
    const s = await this.getStatus(w.invoiceId);
    if (!s) return { ok: false, reason: "status_unavailable" };
    if (s.status !== "success") return { ok: false, reason: `status_${String(s.status).slice(0, 20)}` };
    if ((s.reference ?? "") !== (w.reference ?? "")) return { ok: false, reason: "reference_mismatch" };
    if (s.ccy != null && s.ccy !== MONO_CCY_UAH) return { ok: false, reason: "currency" };
    const amount = Number(s.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: "amount" };
    return { ok: true, amountUah: Math.round(amount / 100) };
  }

  private async fetchPubKey(force: boolean): Promise<string | null> {
    if (this.pubKey && !force) return this.pubKey;
    const token = (await this.token()).trim();
    if (!token) return null;
    try {
      const res = await this.http(`${this.base}/pubkey`, { headers: { "X-Token": token } });
      if (!res.ok) return null;
      const j = (await res.json()) as { key?: string };
      if (!j.key) return null;
      this.pubKey = j.key;
      return j.key;
    } catch {
      return null;
    }
  }

  /** Підпис вебхука: X-Sign = base64(DER ECDSA) над SHA-256 сирого тіла; ключ — base64 PEM (P-256). */
  async verifyWebhook(rawBody: Buffer, xSign: string | undefined): Promise<boolean> {
    if (!xSign) return false;
    for (const force of [false, true]) {
      if (force) {
        if (Date.now() - this.forcedAt < 5 * 60_000) break;
        this.forcedAt = Date.now();
      }
      const keyB64 = await this.fetchPubKey(force);
      if (!keyB64) return false;
      try {
        const pem = Buffer.from(keyB64, "base64").toString("utf8");
        const key = createPublicKey(pem);
        if (cryptoVerify("sha256", rawBody, { key, dsaEncoding: "der" }, Buffer.from(xSign, "base64"))) return true;
      } catch (e) {
        log.warn({ err: String(e) }, "mono.verify_error");
      }
      // підпис не зійшовся — ще раз зі свіжим ключем (Mono міг ротувати)
    }
    return false;
  }
}

// ── Оплачений інвойс: один шлях для вебхука й для звірки ─────────────────────
const hookLog = makeLogger("mono-webhook");

/** Залежності обробки оплаченого інвойсу (вебхук і звірка — той самий шлях). */
export type MonoPaidDeps = {
  mono: Pick<MonoAcquiringService, "confirmPaid">;
  orders: { markReceipt(id: bigint, actor: string, payload?: Record<string, unknown>): Promise<unknown> };
  onPaid?: (p: { orderId: bigint; invoiceId: string; amountUah: number }) => Promise<void>;
  /** Рев'ю 18.12.2026: оплату інвойсу обробляємо рівно раз (Mono повторює вебхуки). false = вже оброблено. */
  claimOnce?: (invoiceId: string, orderId: bigint) => Promise<boolean>;
};

/**
 * Статус "success" для інвойсу: звірка нашим токеном (confirmPaid) → рівно раз на інвойс (claimOnce) →
 * «оплату отримано» (markReceipt) → onPaid. Не підтвердилось — лише «чек на перевірку» для менеджера.
 */
export async function processMonoPaid(deps: MonoPaidDeps, w: MonoWebhook, via: "webhook" | "reconcile" = "webhook"): Promise<boolean> {
  const id = typeof w.reference === "string" && /^\d{1,18}$/.test(w.reference) ? BigInt(w.reference) : null;
  if (!id) return false;
  const confirmed = await deps.mono.confirmPaid(w);
  // Звірка: статус уже «success», а повторна перевірка не вдалась (збій мережі) — не плодимо «чек на перевірку»
  // кожні 10 хв; наступний прохід спробує знову.
  if (!confirmed.ok && via === "reconcile") {
    hookLog.info({ orderId: String(id), invoiceId: w.invoiceId, reason: confirmed.reason }, "mono.reconcile.unconfirmed");
    return false;
  }
  if (confirmed.ok && deps.claimOnce && !(await deps.claimOnce(w.invoiceId, id))) {
    hookLog.info({ orderId: String(id), invoiceId: w.invoiceId, via }, "mono.webhook.duplicate");
    return false;
  }
  await deps.orders
    .markReceipt(id, "mono:acquiring", { invoiceId: w.invoiceId, amount: w.amount, via: "mono", confirmed: confirmed.ok })
    .catch((e) => hookLog.warn({ orderId: String(id), err: String(e) }, "mono.webhook.receipt_failed"));
  if (!confirmed.ok) {
    hookLog.warn({ orderId: String(id), invoiceId: w.invoiceId, reason: confirmed.reason, via }, "mono.webhook.unconfirmed");
    return false;
  }
  await deps.onPaid?.({ orderId: id, invoiceId: w.invoiceId, amountUah: confirmed.amountUah }).catch((e) =>
    hookLog.warn({ orderId: String(id), err: String(e) }, "mono.webhook.on_paid_failed"),
  );
  hookLog.info({ orderId: String(id), invoiceId: w.invoiceId, via }, "mono.webhook.paid");
  return true;
}

// ── Звірка (аудит 19.12.2026): вебхук, що загубився під час рестарту / деплою, підхоплюємо самі ──
/** Інвойс, створений для замовлення (подія pay_link з invoiceId). */
export type MonoInvoiceRecord = { invoiceId: string; orderId: bigint; createdAt: Date };

export const MONO_RECONCILE = {
  /** Перевіряємо інвойси не старші 48 год. */
  maxAgeMs: 48 * 3_600_000,
  /** Наймолодші 2 хв не чіпаємо — вебхук зазвичай приходить сам. */
  minAgeMs: 2 * 60_000,
  /** Не більше стількох запитів до Mono за прохід. */
  maxPerRun: 100,
};

const INVOICE_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

/** Чиста: які інвойси перепитати в Mono — у вікні віку, ще не оброблені (немає mono.paid:<invoiceId>), без повторів. */
export function invoicesToReconcile(
  records: readonly MonoInvoiceRecord[],
  claimed: ReadonlySet<string>,
  now: number,
  opts: { maxAgeMs: number; minAgeMs: number; maxPerRun: number } = MONO_RECONCILE,
): MonoInvoiceRecord[] {
  const seen = new Set<string>();
  const out: MonoInvoiceRecord[] = [];
  for (const r of [...records].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    if (!INVOICE_ID_RE.test(r.invoiceId) || seen.has(r.invoiceId)) continue;
    seen.add(r.invoiceId);
    const age = now - r.createdAt.getTime();
    if (age < opts.minAgeMs || age > opts.maxAgeMs) continue;
    if (claimed.has(r.invoiceId)) continue;
    out.push(r);
    if (out.length >= opts.maxPerRun) break;
  }
  return out;
}

/** Чиста: статус від Mono — успішна оплата САМЕ цього замовлення → «вебхук» для того самого шляху; інакше null. */
export function reconcileWebhook(r: MonoInvoiceRecord, s: MonoWebhook | null): MonoWebhook | null {
  if (!s || s.status !== "success") return null;
  if ((s.reference ?? "") !== String(r.orderId)) return null;
  return { invoiceId: r.invoiceId, status: "success", amount: s.amount, ccy: s.ccy, reference: String(r.orderId) };
}

export type MonoReconcileDeps = MonoPaidDeps & {
  mono: Pick<MonoAcquiringService, "confirmPaid" | "getStatus" | "enabled">;
  /** Інвойси, створені після since (з invoiceId). */
  recentInvoices: (since: Date) => Promise<MonoInvoiceRecord[]>;
  /** Які з цих інвойсів уже оброблені (є Setting mono.paid:<invoiceId>). */
  claimed: (invoiceIds: string[]) => Promise<Set<string>>;
};

/**
 * Прохід звірки: для необроблених інвойсів за 48 год питаємо статус у Mono; оплачені йдуть тим самим шляхом,
 * що й вебхук (confirmPaid → claimOnce → onPaid), тож повтор безпечний. Без токена Mono — нічого не робимо.
 */
export async function reconcileMonoInvoices(deps: MonoReconcileDeps, now = Date.now()): Promise<{ checked: number; paid: number }> {
  if (!(await deps.mono.enabled())) return { checked: 0, paid: 0 };
  const records = await deps.recentInvoices(new Date(now - MONO_RECONCILE.maxAgeMs));
  if (!records.length) return { checked: 0, paid: 0 };
  const claimed = await deps.claimed([...new Set(records.map((r) => r.invoiceId))]);
  const todo = invoicesToReconcile(records, claimed, now);
  let paid = 0;
  for (const r of todo) {
    const w = reconcileWebhook(r, await deps.mono.getStatus(r.invoiceId));
    if (!w) continue;
    await processMonoPaid(deps, w, "reconcile").then(
      (done) => {
        if (!done) return;
        paid++;
        log.warn({ orderId: String(r.orderId), invoiceId: r.invoiceId }, "mono.reconcile.paid_without_webhook");
      },
      (e) => log.warn({ orderId: String(r.orderId), invoiceId: r.invoiceId, err: String(e) }, "mono.reconcile.handle_failed"),
    );
  }
  if (todo.length) log.info({ checked: todo.length, paid }, "mono.reconcile.done");
  return { checked: todo.length, paid };
}
