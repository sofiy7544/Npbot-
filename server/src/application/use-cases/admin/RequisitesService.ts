/**
 * Етап 10: «Реквізити ФОП» — багаторядковий текст (ФОП, IBAN, ЄДРПОУ) для довідки власника в CRM.
 *
 *  - задає ЛИШЕ власник у CRM → Налаштування → «Реквізити ФОП»;
 *  - зберігається зашифрованим (SecretBox, AES-256-GCM — як ключі інтеграцій) у таблиці Setting
 *    (`secret.requisites` = { box, keyId }); у репозиторії й у промпті ШІ їх немає;
 *  - 19.12.2026 (власник): бот, Mini App і сайт клієнтам їх НЕ надсилають (лише посилання Mono); в Instagram
 *    реквізити надсилають менеджери вручну. ШІ-агент отримує текст лише для `paymentDetailsLeak`, який однаково
 *    блокує будь-який IBAN / номер картки у відповіді.
 */
import type { PrismaClient } from "@prisma/client";
import type { SecretBox } from "../../../infrastructure/security/SecretBox.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("requisites");
const KEY = "secret.requisites";
export const REQUISITES_MAX = 2000;

export class RequisitesService {
  private cache: { at: number; value: string } | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly box: SecretBox,
  ) {}

  /** Текст реквізитів або "" (не задано / не вдалося розшифрувати — змінився SECRETS_KEY). */
  async get(): Promise<string> {
    if (this.cache && Date.now() - this.cache.at < 10_000) return this.cache.value;
    // Збій БД ≠ «не задано»: пишемо в журнал і не кешуємо порожнє значення.
    let readFailed = false;
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } }).catch((e) => {
      readFailed = true;
      log.warn({ err: String(e) }, "requisites.read_failed");
      return null;
    });
    let value = "";
    const v = row?.value as { box?: unknown } | null | undefined;
    if (v && typeof v.box === "string" && v.box) {
      try {
        value = this.box.decrypt(v.box);
      } catch (e) {
        log.warn({ err: String(e) }, "requisites.decrypt_failed");
      }
    }
    if (!readFailed) this.cache = { at: Date.now(), value };
    return value;
  }

  /** Для CRM: чи задано, коли й ким змінено (сам текст — лише власнику, окремим запитом). */
  async describe(): Promise<{ set: boolean; updatedAt: Date | null; updatedBy: string | null; lines: number; unreadable: boolean }> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } }).catch(() => null);
    const text = await this.get();
    const hasBox = Boolean((row?.value as { box?: unknown } | null)?.box);
    return { set: Boolean(text), updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null, lines: text ? text.split("\n").length : 0, unreadable: hasBox && !text };
  }

  async set(text: string, actor: string): Promise<void> {
    const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim().slice(0, REQUISITES_MAX);
    const value = clean ? { box: this.box.encrypt(clean), keyId: this.box.keyId } : { box: "", keyId: this.box.keyId };
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value, updatedBy: actor }, update: { value, updatedBy: actor } });
    await this.prisma.auditLog
      .create({ data: { action: clean ? "requisites.set" : "requisites.clear", entityType: "Setting", after: { by: actor, lines: clean ? clean.split("\n").length : 0 } } })
      .catch(() => undefined);
    this.cache = null;
  }
}
