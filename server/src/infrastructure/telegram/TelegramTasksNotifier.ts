/**
 * «Завдання дня» → особисті чати адмінів (ніколи не в групи). Кнопки обробляє presentation/bot/handlers.ts:
 *   dt_ok:<день> · dt_skip:<день> — список; igc_ok:<id поста> — «Відповів» під сповіщенням про коментар.
 */
import { type Api, InlineKeyboard } from "grammy";
import type { DailyTasksNotifier, TaskRef, ThreadsState } from "../../application/use-cases/marketing/DailyTasksService.js";
import { COMMENTS_PER_DAY, type DayPlan, IG_REPLIES, LIKES_PER_DAY, type OpenComment } from "../../domain/daily-tasks.js";
import { esc } from "../../shared/html.js";
import { makeLogger } from "../../shared/logger.js";
import { isChatUnreachable } from "./AdminReach.js";

const log = makeLogger("tg.tasks");

const link = (c: OpenComment) => (/^https:\/\//.test(c.url) ? `<a href="${esc(c.url)}">${esc(c.title)}</a>` : esc(c.title));

export function planText(plan: DayPlan, open: OpenComment[], threads: ThreadsState): string {
  const out = ["📋 <b>Завдання на сьогодні</b> (≈10 хвилин)"];
  if (open.length) out.push("", "💬 <b>Спершу дайте відповідь під нашими постами:</b>", ...open.slice(0, 5).map((c) => `• ${link(c)}`));
  out.push(
    "",
    "📸 <b>Instagram</b>",
    `Відкрийте теми кнопками «#», поставте ${LIKES_PER_DAY} лайків і залиште ${COMMENTS_PER_DAY} коментарі під свіжими фото людей (не магазинів). Текст — кнопкою «📋», по одному на пост:`,
    ...plan.comments.map((c) => `• <i>${esc(c.label)}:</i> ${esc(c.text)}`),
    "",
    "🧵 <b>Threads</b>",
    threads.auto
      ? `Коментую сам. За минулу добу: ${threads.yesterday}.`
      : "Відкрийте пошук кнопкою «🧵» і знайдіть 2 свіжі пости, де люди радяться. Надішліть мені посилання й текст поста — дам готовий коментар саме під нього.",
  );
  return out.join("\n");
}

export function planKeyboard(plan: DayPlan, threads: ThreadsState): InlineKeyboard {
  const kb = new InlineKeyboard();
  plan.instagram.forEach((x, i) => {
    kb.url(x.label, x.url);
    const c = plan.comments[i];
    if (c) kb.copyText(`📋 ${c.label}`, c.text);
    kb.row();
  });
  if (!threads.auto) {
    for (const x of plan.threads) kb.url(`🧵 ${x.label}`, x.url);
    kb.row();
  }
  return kb.text("✅ Зроблено", `dt_ok:${plan.day}`).text("⏭ Не сьогодні", `dt_skip:${plan.day}`);
}

export function commentText(c: OpenComment): string {
  return `💬 <b>Новий коментар в Instagram</b>${c.n > 1 ? ` (${c.n})` : ""}\nПід постом: ${link(c)}\n\nСкопіюйте готову відповідь кнопкою «📋» (за змістом коментаря), відкрийте пост, вставте й натисніть «✅ Відповів».`;
}

export function commentKeyboard(c: OpenComment): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const r of IG_REPLIES) kb.copyText(`📋 ${r.label}`, r.text).row();
  if (/^https:\/\//.test(c.url)) kb.url("↗️ Відкрити пост", c.url);
  return kb.text("✅ Відповів", `igc_ok:${c.id}`);
}

export class TelegramTasksNotifier implements DailyTasksNotifier {
  constructor(
    private readonly api: () => Api | null,
    /** Лише особисті чати адмінів (id > 0). */
    private readonly admins: () => number[],
  ) {}

  private async each(text: string, kb: InlineKeyboard): Promise<TaskRef[]> {
    const api = this.api();
    if (!api) return [];
    const refs: TaskRef[] = [];
    for (const chatId of this.admins().filter((id) => id > 0)) {
      try {
        const m = await api.sendMessage(chatId, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: kb });
        refs.push({ chatId, messageId: m.message_id });
      } catch (e) {
        if (isChatUnreachable(e)) log.debug({ chatId }, "tg.tasks_unreachable");
        else log.warn({ chatId, err: String(e) }, "tg.tasks_send_failed");
      }
    }
    return refs;
  }

  sendPlan(plan: DayPlan, open: OpenComment[], threads: ThreadsState): Promise<TaskRef[]> {
    return this.each(planText(plan, open, threads), planKeyboard(plan, threads));
  }

  async sendComment(c: OpenComment): Promise<number> {
    return (await this.each(commentText(c), commentKeyboard(c))).length;
  }

  async closePlan(refs: TaskRef[], done: boolean): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const r of refs)
      await api
        .editMessageText(r.chatId, r.messageId, done ? "✅ Завдання на сьогодні зроблено. Дякую!" : "⏭ Сьогодні без завдань.")
        .catch((e) => log.debug({ err: String(e) }, "tg.tasks_edit_failed"));
  }

  async remove(refs: TaskRef[]): Promise<void> {
    const api = this.api();
    if (!api) return;
    for (const r of refs) await api.deleteMessage(r.chatId, r.messageId).catch((e) => log.debug({ err: String(e) }, "tg.tasks_delete_failed"));
  }
}
