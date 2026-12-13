/**
 * Етап 8: сповіщення адмінам магазину в ОСОБИСТІ чати Telegram (ADMIN_TG_IDS, напр. 6967457696, 6194446543).
 *   - «Threads: потрібен менеджер» — скарга / повернення / негатив під нашим постом;
 *   - щотижневий звіт «Пам'ять Threads»: чого навчились, які чернетки використали.
 * Ніколи не пише в групи й канали: id ≤ 0 відкидаються ще тут, а сторожа режимів (ChatModeGuard) на Api
 * все одно не пустить нічого в чати «Спостереження» (Posta, Чеки, ПОСТАВКИ).
 */
import type { Api } from "grammy";
import { InlineKeyboard } from "grammy";
import type { HandoffInfo, ThreadsHandoffNotifier } from "../../application/use-cases/threads/ThreadsService.js";
import { makeLogger } from "../../shared/logger.js";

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

export class TelegramAdminNotifier implements ThreadsHandoffNotifier {
  constructor(
    private readonly api: () => Api | null,
    private readonly adminIds: () => readonly number[],
    private readonly publicUrl: () => string,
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
    const api = this.api();
    if (!api) return 0;
    let n = 0;
    for (const chatId of this.targets()) {
      try {
        await api.sendMessage(chatId, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) });
        n++;
      } catch (e) {
        log.warn({ chatId, err: e instanceof Error ? e.message : String(e) }, "tg.admin_send_failed");
      }
    }
    return n;
  }

  async handoff(info: HandoffInfo): Promise<void> {
    const url = this.crm(`dialog-${info.conversationId}`);
    await this.send(handoffText(info), url ? new InlineKeyboard().url("Відкрити в CRM", url) : undefined);
  }
}
