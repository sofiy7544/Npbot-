/**
 * Спільні дрібниці HTTP-маршрутів CRM (рефакторинг 18.12.2026: було 7 однакових копій).
 * Лише розбір вхідних даних і стандартна відповідь 400 — без бізнес-правил.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";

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
