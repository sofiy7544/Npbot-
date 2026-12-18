/**
 * Спільні дрібниці HTTP-маршрутів CRM (рефакторинг 18.12.2026: було 7 однакових копій).
 * Лише розбір вхідних даних і стандартна відповідь 400 — без бізнес-правил.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

/** Рядок з 1–18 цифр → bigint, інакше null (id у Postgres — BIGINT). */
export function parseId(raw: string | null | undefined): bigint | null {
  return raw && /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
}

/** Id з параметра шляху (`:id` або інший ключ) або null. */
export function idOf(req: FastifyRequest, key = "id"): bigint | null {
  return parseId((req.params as Record<string, string | undefined>)[key]);
}

/** 400 з усіма помилками zod: «поле: повідомлення; …». */
export function badInput(reply: FastifyReply, err: z.ZodError) {
  return reply.code(400).send({ ok: false, error: err.issues.map((i) => `${i.path.join(".") || "поле"}: ${i.message}`).join("; ") });
}

/** 400 з першою помилкою zod: «Невірні дані: поле — повідомлення» (формат CRM-маршрутів). */
export function badRequest(reply: FastifyReply, error: z.ZodError) {
  const i = error.issues[0];
  return reply.code(400).send({ ok: false, error: `Невірні дані: ${i?.path.join(".") || "—"} — ${i?.message}` });
}

/** Рядок до max символів або null (zod). */
export const nullableStr = (max: number) => z.string().trim().max(max).nullable();
/** Сума в гривнях: ціле 0…10 000 000 (zod). */
export const money = z.number().int().min(0).max(10_000_000);

/** Спільне для файлів маршрутів CRM, що реєструються всередині захищеної області /api/crm. */
export type CrmCtx = {
  /** Службовий id того, хто діє («owner», «crm:olena») — для журналу подій. */
  actor: (req: FastifyRequest) => string;
  /** Перетворювач службових id → імена (для журналу й «Діалогів»). */
  withNames: () => Promise<(a: string | null | undefined) => string | null>;
  /** Звідки брати відносні шляхи фото товарів (img/…). */
  imageBase: string;
};
