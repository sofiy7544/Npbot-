/**
 * «Завдання дня» (29.12.2026): раз на день, удень, адмінам в особисті — де поставити лайки й що написати, щоб про
 * магазин дізнавались; і одразу — сповіщення про нові коментарі під нашими постами Instagram.
 *
 * Сам сервер під чужими постами нічого не лайкає й не пише: в Instagram такого API немає, а обхід через браузер —
 * ризик блокування. Threads: коли Meta дасть пошук, коментує «Threads-спостерігач» — тоді в списку лише його рахунок.
 *
 * Один раз на день: ключ `tasks.day:<день>` у Setting (друга спроба — P2002). Не дійшло нікому — ключ знімаємо.
 * Правила й тексти — domain/daily-tasks.ts.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  commentsWindow,
  freshComments,
  type IgMedia,
  mergeOpen,
  type OpenComment,
  type DayPlan,
  planDay,
  TASKS_CLEAN_HOUR,
  tasksDue,
  tasksKey,
} from "../../../domain/daily-tasks.js";
import { kyivDate, kyivHour } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("daily-tasks");

export const COMMENTS_KEY = "tasks.ig_comments";
const ACTOR = "system:daily-tasks";

export type TaskRef = { chatId: number; messageId: number };
/** auto — «Threads-спостерігач» коментує сам; yesterday — скільки вийшло за минулу добу. */
export type ThreadsState = { auto: boolean; yesterday: number };

export interface DailyTasksNotifier {
  sendPlan(plan: DayPlan, open: OpenComment[], threads: ThreadsState): Promise<TaskRef[]>;
  sendComment(c: OpenComment): Promise<number>;
  closePlan(refs: TaskRef[], done: boolean): Promise<void>;
  remove(refs: TaskRef[]): Promise<void>;
}

type DayRow = { at: string; refs: TaskRef[]; status: "open" | "done" | "skipped"; removed?: boolean };
type CommentsState = { counts: Record<string, number>; open: OpenComment[] };

export class DailyTasksService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      notifier: DailyTasksNotifier;
      enabled: () => Promise<boolean>;
      /** Останні пости нашого Instagram із лічильником коментарів; null — Instagram не підключено. */
      media: () => Promise<IgMedia[] | null>;
      threads: () => Promise<ThreadsState>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private async write(key: string, value: unknown): Promise<void> {
    const v = value as Prisma.InputJsonValue;
    await this.d.prisma.setting.upsert({ where: { key }, create: { key, value: v, updatedBy: ACTOR }, update: { value: v, updatedBy: ACTOR } });
  }

  private async comments(): Promise<CommentsState | null> {
    const v = (await this.d.prisma.setting.findUnique({ where: { key: COMMENTS_KEY } }))?.value as Partial<CommentsState> | null | undefined;
    return v && typeof v === "object" && v.counts ? { counts: v.counts, open: Array.isArray(v.open) ? v.open : [] } : null;
  }

  /** Таймер: увечері прибирає список із чату, вдень — надсилає (раз на день). */
  async tick(): Promise<"sent" | "removed" | null> {
    const now = this.now();
    if (kyivHour(now) >= TASKS_CLEAN_HOUR) return (await this.cleanup(kyivDate(now))) ? "removed" : null;
    const day = tasksDue(now);
    if (!day || !(await this.d.enabled().catch(() => false))) return null;
    const key = tasksKey(day);
    const row: DayRow = { at: now.toISOString(), refs: [], status: "open" };
    try {
      await this.d.prisma.setting.create({ data: { key, value: row as unknown as Prisma.InputJsonValue, updatedBy: ACTOR } });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return null; // сьогодні вже надіслано
      throw e;
    }
    let refs: TaskRef[] = [];
    try {
      const [state, threads] = await Promise.all([this.comments(), this.d.threads().catch((): ThreadsState => ({ auto: false, yesterday: 0 }))]);
      refs = await this.d.notifier.sendPlan(planDay(day), state?.open ?? [], threads);
    } finally {
      if (!refs.length) await this.d.prisma.setting.delete({ where: { key } }).catch(() => undefined);
    }
    if (!refs.length) {
      log.warn({ day }, "daily_tasks.not_delivered");
      return null;
    }
    await this.write(key, { ...row, refs });
    log.info({ day, sent: refs.length }, "daily_tasks.sent");
    return "sent";
  }

  private async cleanup(day: string): Promise<boolean> {
    const key = tasksKey(day);
    const row = (await this.d.prisma.setting.findUnique({ where: { key } }))?.value as unknown as DayRow | undefined;
    if (!row?.refs?.length || row.removed) return false;
    await this.write(key, { ...row, removed: true });
    await this.d.notifier.remove(row.refs);
    return true;
  }

  /** Кнопки «✅ Зроблено» / «⏭ Не сьогодні» під списком. */
  async finish(day: string, done: boolean): Promise<string> {
    const key = tasksKey(day);
    const row = (await this.d.prisma.setting.findUnique({ where: { key } }))?.value as unknown as DayRow | undefined;
    if (!row) return "Цей список уже неактуальний";
    if (row.status !== "open") return "Уже позначено";
    await this.write(key, { ...row, status: done ? "done" : "skipped" });
    await this.d.notifier.closePlan(row.refs ?? [], done);
    return done ? "Чудово! Завтра буде новий список" : "Добре, завтра буде новий список";
  }

  /** Таймер: нові коментарі під нашими постами Instagram → сповіщення одразу (лише вдень). */
  async checkComments(): Promise<number> {
    const now = this.now();
    if (!commentsWindow(now) || !(await this.d.enabled().catch(() => false))) return 0;
    const media = await this.d.media();
    if (!media) return 0;
    const state = await this.comments();
    const fresh = freshComments(state?.counts ?? null, media, now);
    const failed = new Set<string>();
    for (const c of fresh) if (!(await this.d.notifier.sendComment(c))) failed.add(c.id);
    // Не дійшло нікому — лишаємо старий лічильник: повторимо при наступній перевірці.
    const counts = { ...state?.counts };
    for (const m of media) if (!failed.has(m.id)) counts[m.id] = m.comments;
    await this.write(COMMENTS_KEY, { counts, open: mergeOpen(state?.open ?? [], fresh.filter((c) => !failed.has(c.id))) });
    if (fresh.length) log.info({ posts: fresh.length, failed: failed.size }, "daily_tasks.new_comments");
    return fresh.length - failed.size;
  }

  /** Кнопка «✅ Відповів»: прибираємо з непрочитаних і запам'ятовуємо лічильник разом із нашою відповіддю. */
  async answered(mediaId: string): Promise<string> {
    const state = await this.comments();
    if (!state) return "Уже неактуально";
    const m = (await this.d.media().catch(() => null))?.find((x) => x.id === mediaId);
    await this.write(COMMENTS_KEY, {
      counts: m ? { ...state.counts, [mediaId]: m.comments } : state.counts,
      open: state.open.filter((o) => o.id !== mediaId),
    });
    return "Записав ✅";
  }
}
