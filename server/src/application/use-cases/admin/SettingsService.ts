/**
 * Налаштування, які власник змінює в CRM → «Налаштування» без перезапуску сервера.
 * Значення за замовчуванням — тут; у таблиці Setting лише те, що змінили.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

export const SETTINGS_SCHEMA = {
  /** Глобальний вимикач ІІ-асистента (усі діалоги переходять до менеджера). */
  "ai.enabled": z.boolean(),
  /** Додаткові інструкції ІІ від власника: акції, тон, що казати/не казати. */
  "ai.instructions": z.string().max(4000),
  /** Повідомляти групи про кожне нове повідомлення, а не лише про перше непрочитане. */
  "notify.everyMessage": z.boolean(),
} as const;

export type SettingKey = keyof typeof SETTINGS_SCHEMA;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTINGS_SCHEMA)[K]> };

export const SETTINGS_DEFAULTS: Settings = {
  "ai.enabled": true,
  "ai.instructions": "",
  "notify.everyMessage": false,
};

export const SettingsPatchSchema = z
  .object({
    "ai.enabled": SETTINGS_SCHEMA["ai.enabled"],
    "ai.instructions": SETTINGS_SCHEMA["ai.instructions"],
    "notify.everyMessage": SETTINGS_SCHEMA["notify.everyMessage"],
  })
  .partial()
  .strict();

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
    return this.all();
  }
}
