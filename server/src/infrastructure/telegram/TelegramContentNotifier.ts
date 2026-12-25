/**
 * Автопілот → Telegram: картинка сторіс/поста з підписом і кнопками
 * ✅ Опублікувати · 🔄 Інший варіант · ❌ Пропустити (обробка — presentation/bot/handlers.ts).
 */
import { type Api, GrammyError, InlineKeyboard, InputFile } from "grammy";
import type { ContentPost } from "@prisma/client";
import type { ApprovalRef, ContentApprovalNotifier } from "../../application/use-cases/marketing/ContentService.js";
import { fmtWhen } from "../../application/use-cases/marketing/ContentService.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("tg.content");

const KIND = { STORY: "📱 Сторіс", POST: "🖼 Пост" } as const;
const CH = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", THREADS: "Threads" } as Record<string, string>;
const FORMAT = { sell: "про товар", tip: "порада", question: "питання", story: "історія", compare: "як обрати", fact: "факт" } as Record<string, string>;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Текст на підтвердження: основний підпис, окремо текст для Threads (він інший!) і що знайшла
 * перевірка якості. Підпис до фото в Telegram — до 1024 символів, тож довге скорочуємо лише тут
 * (у прев'ю), повний текст — у CRM.
 */
export function approvalCaption(post: ContentPost, now = new Date(), limit = 1024): string {
  const when = post.scheduledAt ? fmtWhen(post.scheduledAt, now) : "одразу після підтвердження";
  const head = `${KIND[post.kind]} на ${when} · ${post.channels.map((c) => CH[c] ?? c).join(" + ")}`;
  const warn = post.error?.startsWith("⚠️") ? `\n\n${cut(post.error, 300)}` : "";
  const threads = post.channels.includes("THREADS") && post.threadsCaption && post.threadsCaption.trim() !== post.caption.trim();
  const metaOnly = post.channels.some((c) => c !== "THREADS");
  if (!threads) return cut(`${head}${warn}\n\n${post.caption}`, limit);
  const thHead = `🧵 Threads${post.threadsFormat ? ` (${FORMAT[post.threadsFormat] ?? post.threadsFormat}${post.threadsFormat !== "sell" ? ", лише текст" : ""})` : ""}:`;
  const room = limit - head.length - warn.length - thHead.length - 40;
  const th = cut(post.threadsCaption!, Math.max(200, Math.floor(room / 2)));
  const body = metaOnly ? cut(post.caption, Math.max(150, room - th.length)) : "";
  return cut(`${head}${warn}${body ? `\n\n${body}` : ""}\n\n${thHead}\n${th}`, limit);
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
          : await api.sendMessage(chatId, approvalCaption(post, new Date(), 4096), { reply_markup: approvalKeyboard(post.id, crmUrl), link_preview_options: { is_disabled: true } });
        refs.push({ chatId, messageId: m.message_id });
      } catch (e) {
        log.warn({ chatId, err: String(e) }, "tg.content_send_failed");
      }
    }
    return refs;
  }

  async remove(refs: ApprovalRef[]): Promise<ApprovalRef[]> {
    const api = this.api();
    if (!api) return refs;
    const failed: ApprovalRef[] = [];
    for (const r of refs) {
      try {
        await api.deleteMessage(r.chatId, r.messageId);
      } catch (e) {
        // 400/403 — вже видалено, застаре або бота прибрали з чату: повтор не допоможе. Інше — збій, спробуємо ще.
        const final = e instanceof GrammyError && (e.error_code === 400 || e.error_code === 403);
        if (!final) failed.push(r);
        log.warn({ chatId: r.chatId, final, err: String(e) }, "tg.content_delete_failed");
      }
    }
    return failed;
  }

  async resolve(post: ContentPost, refs: ApprovalRef[], note: string): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const r of refs) {
      const text = `${note}\n\n${approvalCaption(post, new Date(), post.imageFile ? 1000 - note.length : 4000 - note.length)}`;
      await (post.imageFile
        ? api.editMessageCaption(r.chatId, r.messageId, { caption: text.slice(0, 1024) })
        : api.editMessageText(r.chatId, r.messageId, text.slice(0, 4096)))
        .catch((e) => log.debug({ err: String(e) }, "tg.content_edit_failed"));
    }
  }
}
