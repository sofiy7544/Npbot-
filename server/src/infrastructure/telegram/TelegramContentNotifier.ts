/**
 * Автопілот → Telegram: картинка сторіс/поста з підписом і кнопками
 * ✅ Опублікувати · 🔄 Інший варіант · ❌ Пропустити (обробка — presentation/bot/handlers.ts).
 */
import { type Api, InlineKeyboard, InputFile } from "grammy";
import type { ContentPost } from "@prisma/client";
import type { ApprovalRef, ContentApprovalNotifier } from "../../application/use-cases/marketing/ContentService.js";
import { fmtWhen } from "../../application/use-cases/marketing/ContentService.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.content");

const KIND = { STORY: "📱 Сторіс", POST: "🖼 Пост" } as const;
const CH = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook" } as Record<string, string>;

export function approvalCaption(post: ContentPost, now = new Date()): string {
  const when = post.scheduledAt ? fmtWhen(post.scheduledAt, now) : "одразу після підтвердження";
  const head = `${KIND[post.kind]} на ${when} · ${post.channels.map((c) => CH[c] ?? c).join(" + ")}`;
  const body = post.caption.length > 800 ? `${post.caption.slice(0, 797)}…` : post.caption;
  return `${head}\n\n${body}`;
}

export function approvalKeyboard(id: bigint, crmUrl: string | null): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text("✅ Опублікувати", `content_ok:${id}`)
    .row()
    .text("🔄 Інший варіант", `content_again:${id}`)
    .text("❌ Пропустити", `content_skip:${id}`);
  if (crmUrl) kb.row().url("Відкрити в CRM", crmUrl);
  return kb;
}

export class TelegramContentNotifier implements ContentApprovalNotifier {
  constructor(
    private readonly api: () => Api | null,
    private readonly chats: () => Promise<number[]>,
    private readonly publicUrl: () => string,
  ) {}

  async requestApproval(post: ContentPost, imagePath: string | null): Promise<ApprovalRef[]> {
    const api = this.api();
    if (!api) return [];
    const base = this.publicUrl().replace(/\/$/, "");
    const crmUrl = /^https:\/\//.test(base) ? `${base}/crm#marketing` : null;
    const refs: ApprovalRef[] = [];
    for (const chatId of await this.chats()) {
      try {
        // Етап 10: пост Threads без фото — звичайне повідомлення з тими самими кнопками.
        const m = imagePath
          ? await api.sendPhoto(chatId, new InputFile(imagePath), { caption: approvalCaption(post), reply_markup: approvalKeyboard(post.id, crmUrl) })
          : await api.sendMessage(chatId, approvalCaption(post), { reply_markup: approvalKeyboard(post.id, crmUrl), link_preview_options: { is_disabled: true } });
        refs.push({ chatId, messageId: m.message_id });
      } catch (e) {
        log.warn({ chatId, err: String(e) }, "tg.content_send_failed");
      }
    }
    return refs;
  }

  async resolve(post: ContentPost, refs: ApprovalRef[], note: string): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const r of refs) {
      const text = `${note}\n\n${approvalCaption(post)}`;
      await (post.imageFile
        ? api.editMessageCaption(r.chatId, r.messageId, { caption: text.slice(0, 1024) })
        : api.editMessageText(r.chatId, r.messageId, text.slice(0, 4096)))
        .catch((e) => log.debug({ err: String(e) }, "tg.content_edit_failed"));
    }
  }
}
