/**
 * Етап 8: повідомлення бота для «постів за посиланням» (лише адміни, особистий чат).
 * Кожен варіант коментаря — окреме повідомлення з кнопками:
 *   📋 Скопіювати (copy_text — Telegram копіює текст сам) · ↗️ Відкрити пост · ✅ Використав · 🚀 Відправити (лише якщо API дозволяє)
 */
import { InlineKeyboard } from "grammy";
import type { ThreadsLink } from "@prisma/client";
import { ThreadsLinks, type Capability } from "../../application/use-cases/threads/ThreadsLinks.js";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Telegram обмежує текст copy_text 256 символами. */
const COPY_MAX = 256;

export const LINK_HELP =
  "🧵 <b>Пости Threads за посиланням</b>\n" +
  "1. Надішліть посилання на пост (threads.com або threads.net). Можна одразу з текстом поста в тому ж повідомленні.\n" +
  "2. Якщо тексту немає — я попрошу: «надішліть текст поста» (скопіюйте його в Threads).\n" +
  "3. Сильні відповіді під постом — окремими повідомленнями з префіксом <code>крутий коментар:</code> — я вивчу прийоми.\n" +
  "4. Отримаєте 1–3 варіанти: «📋 Скопіювати» → «↗️ Відкрити пост» → вставте в Threads. Потім «✅ Використав».\n" +
  "Я не читаю threads.com і не публікую через браузер — лише офіційний API.";

export const ASK_TEXT =
  "Надішліть текст поста одним повідомленням (у Threads: … → «Копіювати текст»).\n" +
  "Meta дозволяє брати пост через oEmbed лише для показу, не для аналізу, тому текст — від вас.";

export function linkHeader(l: ThreadsLink): string {
  const who = l.username ? `@${esc(l.username)}` : "пост";
  if (l.status === "SKIPPED") {
    return `🧵 ${who}: коментувати не будемо — ${esc(l.skipReason ?? "недоречно")}.${l.learned ? `\n🧠 Записав у пам'ять прийомів: ${l.learned}.` : ""}`;
  }
  if (l.error && l.status === "WAITING_TEXT") return `⚠️ ${esc(l.error)}`;
  const n = ThreadsLinks.drafts(l).length;
  return `🧵 ${who}: ${n} варіант(и) коментаря.${l.learned ? ` 🧠 Нових прийомів у пам'яті: ${l.learned}.` : ""}`;
}

export function draftMessages(l: ThreadsLink, cap: Capability): { text: string; kb: InlineKeyboard }[] {
  return ThreadsLinks.drafts(l).map((d, i) => {
    const kb = new InlineKeyboard();
    if (d.text.length <= COPY_MAX) kb.copyText("📋 Скопіювати", d.text);
    kb.url("↗️ Відкрити пост", l.url).row().text("✅ Використав", `thl_used:${l.id}:${i}`);
    if (cap.canSend) kb.text("🚀 Відправити", `thl_send:${l.id}:${i}`);
    return { text: `<b>Варіант ${i + 1}</b>\n${esc(d.text)}${d.why ? `\n<i>${esc(d.why)}</i>` : ""}`, kb };
  });
}

export function capNote(cap: Capability): string {
  return cap.canSend ? "" : `ℹ️ «Відправити» недоступне: ${esc(cap.reason)}. Скопіюйте й вставте в Threads вручну.`;
}
