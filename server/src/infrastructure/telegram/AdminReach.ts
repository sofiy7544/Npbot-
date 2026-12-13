/**
 * Етап 9: чи може бот писати адміну в особисті.
 *
 * Telegram не дає боту написати першим: поки людина не натиснула Start у @StanSmayBot, будь-який
 * sendMessage / setMyCommands(scope=chat) відповідає «400: chat not found» (або 403 «bot can't initiate
 * conversation»). Це не аварія — це «адмін ще не натиснув Start». Тож:
 *   - такі помилки пишемо в журнал ОДИН раз на адміна (за процес), далі мовчки;
 *   - список «недосяжних» адмінів зберігається в Setting `tg.adminUnreachable` і показується в CRM підказкою
 *     «Натисніть Start у @StanSmayBot з акаунта …»;
 *   - щойно повідомлення пройшло — адмін зникає зі списку.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.reach");

export const UNREACHABLE_KEY = "tg.adminUnreachable";

/** «chat not found», «bot can't initiate conversation», «bot was blocked by the user», «user is deactivated». */
export function isChatUnreachable(e: unknown): boolean {
  const o = e as { description?: unknown; message?: unknown; error_code?: unknown } | null;
  const text = `${String(o?.description ?? "")} ${String(o?.message ?? (e instanceof Error ? e.message : e ?? ""))}`;
  return /chat not found|can't initiate conversation|bot was blocked by the user|user is deactivated|PEER_ID_INVALID/i.test(text);
}

export function errorText(e: unknown): string {
  const o = e as { description?: unknown } | null;
  return String(o?.description ?? (e instanceof Error ? e.message : String(e))).slice(0, 200);
}

export type Unreachable = { chatId: number; reason: string; since: string; via: string };

export class AdminReach {
  private map: Map<number, Unreachable> | null = null;
  private readonly logged = new Set<number>();

  constructor(private readonly prisma: PrismaClient | null) {}

  private async load(): Promise<Map<number, Unreachable>> {
    if (this.map) return this.map;
    const map = new Map<number, Unreachable>();
    const row = this.prisma ? await this.prisma.setting.findUnique({ where: { key: UNREACHABLE_KEY } }).catch(() => null) : null;
    const v = (row?.value ?? {}) as Record<string, Partial<Unreachable>>;
    for (const [k, x] of Object.entries(v)) {
      const id = Number(k);
      if (Number.isSafeInteger(id) && x) map.set(id, { chatId: id, reason: String(x.reason ?? ""), since: String(x.since ?? ""), via: String(x.via ?? "") });
    }
    this.map = map;
    return map;
  }

  private async save(map: Map<number, Unreachable>): Promise<void> {
    if (!this.prisma) return;
    const value = Object.fromEntries([...map].map(([id, x]) => [String(id), { reason: x.reason, since: x.since, via: x.via }])) as Prisma.InputJsonValue;
    await this.prisma.setting
      .upsert({ where: { key: UNREACHABLE_KEY }, create: { key: UNREACHABLE_KEY, value, updatedBy: "system" }, update: { value } })
      .catch((e) => log.debug({ err: String(e) }, "tg.reach.save_failed"));
  }

  /** Повертає true, якщо це перший раз (і тоді один запис у журнал). */
  async unreachable(chatId: number, reason: string, via: string): Promise<boolean> {
    const map = await this.load();
    const fresh = !map.has(chatId);
    if (fresh) {
      map.set(chatId, { chatId, reason, since: new Date().toISOString(), via });
      await this.save(map);
    }
    if (!this.logged.has(chatId)) {
      this.logged.add(chatId);
      log.warn({ chatId, via, reason }, "tg.admin_not_started");
    } else {
      log.debug({ chatId, via }, "tg.admin_not_started.repeat");
    }
    return fresh;
  }

  async reachable(chatId: number): Promise<void> {
    const map = await this.load();
    this.logged.delete(chatId);
    if (map.delete(chatId)) await this.save(map);
  }

  async list(): Promise<Unreachable[]> {
    return [...(await this.load()).values()];
  }

  /** Для тестів і після зміни налаштувань. */
  reset(): void {
    this.map = null;
    this.logged.clear();
  }
}

/** Підказка для CRM. */
export function startHint(botUsername: string, chatId: number): string {
  return `Натисніть Start у @${botUsername || "StanSmayBot"} з акаунта ${chatId}`;
}
