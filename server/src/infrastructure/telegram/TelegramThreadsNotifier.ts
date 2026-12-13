/**
 * «Threads-спостерігач» → Telegram (групи з увімкненим «Контент»): чернетка коментаря з кнопками
 *   ✅ Опублікувати · ✏️ Змінити · ❌ Пропустити
 * ✏️ — бот просить відповісти на його повідомлення новим текстом (ForceReply); відповідь міняє чернетку.
 * Обробка кнопок — presentation/bot/handlers.ts.
 */
import { type Api, InlineKeyboard } from "grammy";
import type { ThreadsComment } from "@prisma/client";
import type { Redis } from "ioredis";
import type { ApprovalRef, ThreadsCommentNotifier } from "../../application/use-cases/threads/ThreadsObserver.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.threads");

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function commentCard(c: ThreadsComment): string {
  const post = c.targetText.length > 280 ? `${c.targetText.slice(0, 277)}…` : c.targetText;
  return [
    `🧵 <b>Коментар у Threads</b> під постом @${esc(c.targetUsername)}`,
    "",
    `<i>${esc(post)}</i>`,
    c.targetLink ? esc(c.targetLink) : "",
    "",
    `💬 ${esc(c.text)}`,
  ]
    .filter((x, i, a) => x !== "" || a[i - 1] !== "")
    .join("\n");
}

export function commentKeyboard(id: bigint, crmUrl: string | null): InlineKeyboard {
  const kb = new InlineKeyboard().text("✅ Опублікувати", `thc_ok:${id}`).text("✏️ Змінити", `thc_edit:${id}`).text("❌ Пропустити", `thc_skip:${id}`);
  if (crmUrl) kb.row().url("Відкрити в CRM", crmUrl);
  return kb;
}

/** Ключ Redis: на яке повідомлення бота чекаємо відповідь із новим текстом. */
export const editKey = (chatId: number, messageId: number) => `thc:edit:${chatId}:${messageId}`;

export class TelegramThreadsNotifier implements ThreadsCommentNotifier {
  constructor(
    private readonly api: () => Api | null,
    private readonly chats: () => Promise<number[]>,
    private readonly publicUrl: () => string,
  ) {}

  private crmUrl(): string | null {
    const base = this.publicUrl().replace(/\/$/, "");
    return /^https:\/\//.test(base) ? `${base}/crm#marketing` : null;
  }

  async requestApproval(c: ThreadsComment): Promise<ApprovalRef[]> {
    const api = this.api();
    if (!api) return [];
    const refs: ApprovalRef[] = [];
    for (const chatId of await this.chats()) {
      try {
        const m = await api.sendMessage(chatId, commentCard(c), {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: commentKeyboard(c.id, this.crmUrl()),
        });
        refs.push({ chatId, messageId: m.message_id });
      } catch (e) {
        log.warn({ chatId, err: String(e) }, "tg.threads_send_failed");
      }
    }
    return refs;
  }

  async resolve(c: ThreadsComment, refs: ApprovalRef[], note: string): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const r of refs) {
      await api
        .editMessageText(r.chatId, r.messageId, `${esc(note)}\n\n${commentCard(c)}`.slice(0, 4000), { parse_mode: "HTML", link_preview_options: { is_disabled: true } })
        .catch((e) => log.debug({ err: String(e) }, "tg.threads_edit_failed"));
    }
  }
}

/** ✏️: попросити новий текст і запам'ятати, на яке повідомлення чекаємо відповідь (30 хв). */
export async function askEdit(api: Api, redis: Redis, chatId: number, commentId: bigint, current: string): Promise<void> {
  const m = await api.sendMessage(chatId, `✏️ Надішліть новий текст коментаря #${commentId} у відповідь на це повідомлення.\n\nЗараз: ${current}`, {
    reply_markup: { force_reply: true, selective: true, input_field_placeholder: "Новий текст коментаря" },
  });
  await redis.set(editKey(chatId, m.message_id), String(commentId), "EX", 1800);
}
