/**
 * Налаштування, які власник змінює в CRM → «Налаштування» без перезапуску сервера.
 * Значення за замовчуванням — тут; у таблиці Setting лише те, що змінили.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { DEFAULT_TOPICS } from "../threads/observer-rules.js";
import { DEFAULT_DIALOG_CHANNELS, DIALOG_CHANNELS } from "../../../domain/dialog-channels.js";

export const SETTINGS_SCHEMA = {
  /** Глобальний вимикач ШІ-асистента (усі діалоги переходять до менеджера). */
  "ai.enabled": z.boolean(),
  /** Додаткові інструкції ШІ від власника: акції, тон, що казати/не казати. */
  "ai.instructions": z.string().max(4000),
  /** Повідомляти групи про кожне нове повідомлення, а не лише про перше непрочитане. */
  "notify.everyMessage": z.boolean(),

  // ── Етап 4: автопілот сторіс і постів (CRM → «Маркетинг» → «Автопілот») ──
  /** Автопілот увімкнено: сам планує й готує публікації на 2 дні вперед. */
  "autopilot.enabled": z.boolean(),
  /** approve — кожну публікацію підтверджують (CRM або кнопка в Telegram); auto — публікує сам. */
  "autopilot.mode": z.enum(["approve", "auto"]),
  "autopilot.storiesPerDay": z.number().int().min(0).max(10),
  "autopilot.postsPerWeek": z.number().int().min(0).max(21),
  /** Вікно публікацій за Києвом: з hourFrom:00 до hourTo:00. */
  "autopilot.hourFrom": z.number().int().min(0).max(23),
  "autopilot.hourTo": z.number().int().min(1).max(24),
  "autopilot.channels": z.array(z.enum(["INSTAGRAM", "FACEBOOK"])).min(1).max(2),
  /** Вказівки для ШІ: тон, акції, про що писати. */
  "autopilot.notes": z.string().max(2000),
  /** Які товари рекламувати (артикули). Порожньо — автоматично: акції й хіти з наявних. */
  "autopilot.skus": z.array(z.string().max(80)).max(200),
  /** Етап 7: публікувати пости автопілота також у Threads (лише пости, Threads не має сторіс). */
  "autopilot.threads": z.boolean(),
  /** 29.12.2026: «Завдання дня» — список лайків / коментарів адмінам в особисті (11:00) і нові коментарі під нашими постами Instagram. */
  "autopilot.tasks": z.boolean(),

  // ── Етап 7: «Threads-спостерігач» (CRM → «Маркетинг» → «Threads») ──
  /** Головний вимикач (kill switch): false — нічого не шукає, не пише й не публікує. */
  "threadsObs.enabled": z.boolean(),
  /** approve — кожен коментар підтверджує людина (CRM або ✅ у Telegram); auto — публікує сам у межах лімітів. */
  "threadsObs.mode": z.enum(["approve", "auto"]),
  "threadsObs.topics": z.array(z.string().trim().min(2).max(60)).max(60),
  /** Не більше стількох коментарів на день (абсолютна стеля — 50). */
  "threadsObs.dailyCap": z.number().int().min(1).max(50),
  /** Як часто шукати нові пости (хв). */
  "threadsObs.everyMin": z.number().int().min(15).max(240),
  /** Акаунти конкурентів (без @) — їхні пости пропускаються. */
  "threadsObs.competitors": z.array(z.string().trim().max(60)).max(100),

  // ── Етап 8: «Авто-відповіді під нашими постами» (CRM → «Маркетинг» → «Threads») ──
  /**
   * true — ШІ сам відповідає на коментарі під НАШИМИ постами Threads (у межах рейок: 100/добу, ≥ 60 с,
   * лише посилання магазину, ціни з каталогу; скарги, повернення, негатив → менеджеру).
   * Типово увімкнено (прохання власника). «⛔ Зупинити все» ставить false.
   */
  "threadsReplies.auto": z.boolean(),

  // ── Етап 9: склад ──
  /**
   * Щомісячний запит інвентаризації також у групу ПОСТАВКИ. Діє ЛИШЕ коли власник сам перевів цей чат
   * у режим ACTIVE (CRM → Налаштування → Telegram-чати); інакше — як і типово, в особисті адмінам.
   */
  "inventory.suppliesGroup": z.boolean(),

  // ── Етап 10 ──
  /** Одне нагадування через ~24 год тим, хто почав оформлення в Telegram і не завершив (10:00–21:00). */
  "followup.enabled": z.boolean(),
  /** Щоденний звіт власнику о 21:00 за Києвом (лише особисті адмінів). */
  "report.daily": z.boolean(),
  /** ТТН створюється лише після підтвердження в групі Posta (коли Posta в режимі ACTIVE). */
  "ttn.confirmInPosta": z.boolean(),

  // ── 18.12.2026: «Діалоги» — які канали показувати й обслуговувати (domain/dialog-channels.ts) ──
  /**
   * Увімкнені канали. Вимкнений — нічого не видаляється: нові повідомлення тихо зберігаються, але не видні в CRM,
   * ШІ не відповідає, нагадування й сповіщення не йдуть, автовідповіді Threads не надсилаються.
   */
  "dialogs.channels": z.array(z.enum(DIALOG_CHANNELS)).min(1).max(DIALOG_CHANNELS.length).transform((a) => DIALOG_CHANNELS.filter((c) => a.includes(c))),
} as const;

export type SettingKey = keyof typeof SETTINGS_SCHEMA;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTINGS_SCHEMA)[K]> };

export const SETTINGS_DEFAULTS: Settings = {
  "ai.enabled": true,
  "ai.instructions": "",
  "notify.everyMessage": false,
  "autopilot.enabled": false,
  "autopilot.mode": "approve",
  "autopilot.storiesPerDay": 2,
  "autopilot.postsPerWeek": 3,
  "autopilot.hourFrom": 10,
  "autopilot.hourTo": 20,
  "autopilot.channels": ["INSTAGRAM", "FACEBOOK"],
  "autopilot.notes": "",
  "autopilot.skus": [],
  "autopilot.threads": false,
  "autopilot.tasks": true,
  "threadsObs.enabled": false,
  "threadsObs.mode": "approve",
  "threadsObs.topics": [...DEFAULT_TOPICS],
  "threadsObs.dailyCap": 20,
  "threadsObs.everyMin": 30,
  "threadsObs.competitors": [],
  "threadsReplies.auto": true,
  "inventory.suppliesGroup": false,
  "followup.enabled": true,
  "report.daily": true,
  "ttn.confirmInPosta": true,
  "dialogs.channels": [...DEFAULT_DIALOG_CHANNELS],
};

export const SettingsPatchSchema = z
  .object(SETTINGS_SCHEMA)
  .partial()
  .strict()
  .refine(
    (p) => p["autopilot.hourFrom"] === undefined || p["autopilot.hourTo"] === undefined || p["autopilot.hourFrom"] < p["autopilot.hourTo"],
    { message: "Вікно публікацій: «з» має бути раніше, ніж «до»", path: ["autopilot.hourTo"] },
  );

const CACHE_MS = 10_000;

export class SettingsService {
  private cache: { at: number; value: Settings } | null = null;

  constructor(private readonly prisma: PrismaClient) {}

  async all(): Promise<Settings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    const rows = await this.prisma.setting.findMany();
    const value: Settings = { ...SETTINGS_DEFAULTS };
    for (const r of rows) {
      const schema = SETTINGS_SCHEMA[r.key as SettingKey];
      if (!schema) continue;
      const parsed = schema.safeParse(r.value);
      if (parsed.success) (value as Record<string, unknown>)[r.key] = parsed.data;
    }
    this.cache = { at: Date.now(), value };
    return value;
  }

  async get<K extends SettingKey>(key: K): Promise<Settings[K]> {
    return (await this.all())[key];
  }

  async update(patch: Partial<Settings>, actor: string): Promise<Settings> {
    const entries = Object.entries(patch).filter(([k]) => k in SETTINGS_SCHEMA);
    // 18.12.2026: зміна каналів «Діалогів» — у журнал (хто, було → стало).
    const dialogsBefore = patch["dialogs.channels"] ? await this.get("dialogs.channels") : null;
    await this.prisma.$transaction(
      entries.map(([key, v]) =>
        this.prisma.setting.upsert({
          where: { key },
          create: { key, value: v as Prisma.InputJsonValue, updatedBy: actor },
          update: { value: v as Prisma.InputJsonValue, updatedBy: actor },
        }),
      ),
    );
    this.cache = null;
    const after = patch["dialogs.channels"];
    if (dialogsBefore && after && dialogsBefore.join() !== after.join()) {
      await this.prisma.auditLog
        .create({ data: { action: "settings.dialogs_channels", entityType: "Setting", before: { channels: dialogsBefore }, after: { channels: after, by: actor } } })
        .catch(() => undefined);
    }
    return this.all();
  }
}
