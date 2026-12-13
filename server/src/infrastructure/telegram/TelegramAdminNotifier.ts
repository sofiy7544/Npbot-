/**
 * Етап 8: сповіщення адмінам магазину в ОСОБИСТІ чати Telegram (ADMIN_TG_IDS, напр. 6967457696, 6194446543).
 *   - «Threads: потрібен менеджер» — скарга / повернення / негатив під нашим постом;
 *   - щотижневий звіт «Пам'ять Threads»: чого навчились, які чернетки використали;
 *   - етап 9: «мало на складі», щомісячна інвентаризація та її звіт.
 * Етап 9: адмін ще не натиснув Start у боті («chat not found») — один запис у журнал і підказка в CRM
 * (AdminReach), без потоку помилок; решта адмінів отримують повідомлення як звичайно.
 * Ніколи не пише в групи й канали: id ≤ 0 відкидаються ще тут, а сторожа режимів (ChatModeGuard) на Api
 * все одно не пустить нічого в чати «Спостереження» (Posta, Чеки, ПОСТАВКИ).
 */
import type { Api } from "grammy";
import { InlineKeyboard } from "grammy";
import type { HandoffInfo, ThreadsHandoffNotifier } from "../../application/use-cases/threads/ThreadsService.js";
import { makeLogger } from "../../shared/logger.js";
import { type AdminReach, errorText, isChatUnreachable } from "./AdminReach.js";

const log = makeLogger("tg.admin");

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function handoffText(i: HandoffInfo): string {
  const comment = i.comment.length > 400 ? `${i.comment.slice(0, 397)}…` : i.comment;
  return [
    `🧵 <b>Threads: потрібен менеджер</b>`,
    `@${esc(i.username)}: <i>${esc(comment)}</i>`,
    `Причина: ${esc(i.reason)}`,
    i.draft ? `\n💡 Чернетка (НЕ надіслана):\n${esc(i.draft)}` : "",
    i.permalink ? esc(i.permalink) : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Ділить довгий текст на частини ≤ max символів (по рядках) — ліміт Telegram 4096. */
export function splitForTelegram(text: string, max = 3900): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    const piece = line.length > max ? line.slice(0, max) : line;
    if (cur && cur.length + 1 + piece.length > max) {
      out.push(cur);
      cur = piece;
    } else cur = cur ? `${cur}\n${piece}` : piece;
  }
  if (cur) out.push(cur);
  return out;
}

export type DmResult = { chatId: number; ok: boolean; unreachable?: boolean; error?: string };

export class TelegramAdminNotifier implements ThreadsHandoffNotifier {
  constructor(
    private readonly api: () => Api | null,
    private readonly adminIds: () => readonly number[],
    private readonly publicUrl: () => string,
    /** Етап 9: хто з адмінів ще не натиснув Start (підказка в CRM, один запис у журнал). */
    private readonly reach?: AdminReach,
  ) {}

  /** Лише особисті чати (id > 0). */
  targets(): number[] {
    return [...new Set(this.adminIds().filter((id) => Number.isSafeInteger(id) && id > 0))];
  }

  private crm(hash: string): string | null {
    const base = this.publicUrl().replace(/\/+$/, "");
    return /^https:\/\//.test(base) ? `${base}/crm#${hash}` : null;
  }

  async send(text: string, kb?: InlineKeyboard): Promise<number> {
    return (await this.sendEach(text, kb)).filter((r) => r.ok).length;
  }

  /** Кожному адміну окремо: помилка одного (напр. не натиснув Start) не заважає іншим. */
  async sendEach(text: string, kb?: InlineKeyboard, only?: readonly number[]): Promise<DmResult[]> {
    const api = this.api();
    const targets = only ? this.targets().filter((id) => only.includes(id)) : this.targets();
    if (!api) return targets.map((chatId) => ({ chatId, ok: false, error: "Telegram-бот не підключений" }));
    const parts = splitForTelegram(text);
    const out: DmResult[] = [];
    for (const chatId of targets) {
      try {
        for (let i = 0; i < parts.length; i++) {
          const last = i === parts.length - 1;
          await api.sendMessage(chatId, parts[i]!, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(kb && last ? { reply_markup: kb } : {}) });
        }
        out.push({ chatId, ok: true });
        await this.reach?.reachable(chatId).catch(() => undefined);
      } catch (e) {
        if (isChatUnreachable(e)) {
          // Адмін ще не натиснув Start — не помилка сервера: один запис у журнал + підказка в CRM.
          if (this.reach) await this.reach.unreachable(chatId, errorText(e), "dm").catch(() => undefined);
          else log.info({ chatId, err: errorText(e) }, "tg.admin_not_started");
          out.push({ chatId, ok: false, unreachable: true, error: errorText(e) });
        } else {
          log.warn({ chatId, err: errorText(e) }, "tg.admin_send_failed");
          out.push({ chatId, ok: false, error: errorText(e) });
        }
      }
    }
    return out;
  }

  async handoff(info: HandoffInfo): Promise<void> {
    const url = this.crm(`dialog-${info.conversationId}`);
    await this.send(handoffText(info), url ? new InlineKeyboard().url("Відкрити в CRM", url) : undefined);
  }
}
