/**
 * Інтернет-еквайринг Monobank ("plata by mono"): бот надсилає клієнту посилання на оплату з уже
 * проставленою сумою (Apple Pay / Google Pay / картка). Гроші йдуть на рахунок ФОП.
 *
 *  - токен задає ЛИШЕ власник у CRM → Налаштування (зберігається зашифрованим SecretBox, як реквізити ФОП);
 *    у браузер і в промпт ІІ він не потрапляє;
 *  - сервер створює інвойс (invoice/create) і надсилає pageUrl; суму рахує CRM, не ІІ;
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
    try {
      const res = await this.http(`${this.base}/invoice/create`, {
        method: "POST",
        headers: { "X-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        log.warn({ status: res.status, text: (await res.text().catch(() => "")).slice(0, 300) }, "mono.invoice_failed");
        return null;
      }
      const j = (await res.json()) as Partial<MonoInvoice>;
      if (!j.invoiceId || !j.pageUrl) return null;
      return { invoiceId: j.invoiceId, pageUrl: j.pageUrl };
    } catch (e) {
      log.warn({ err: String(e) }, "mono.invoice_error");
      return null;
    }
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
