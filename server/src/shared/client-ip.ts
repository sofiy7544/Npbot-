import type { FastifyRequest } from "fastify";

/**
 * Справжня IP-адреса відвідувача — для лімітів запитів і журналу входів.
 *
 * Аудит 18.12.2026 / виправлення безпеки:
 * Раніше ми БЕЗУМОВНО довіряли клієнтському заголовку `x-real-ip`. Якщо застосунок
 * доступний напряму (повз edge Railway) або проксі не перезаписує заголовок,
 * зловмисник підставляє будь-який `x-real-ip` і обходить ліміти (вхід у CRM,
 * замовлення, пошук НП), крутячи значення на кожен запит.
 *
 * Тепер за замовчуванням використовуємо `req.ip`, який Fastify обчислює з
 * X-Forwarded-For згідно з налаштованим числом довірених проксі (`trustProxy`,
 * див. server.ts, env `TRUST_PROXY`). Сирому `x-real-ip` довіряємо ЛИШЕ коли це
 * явно увімкнено (`TRUST_X_REAL_IP=true`) — для середовищ, де edge гарантовано
 * перезаписує цей заголовок. Fail-closed: без прапорця заголовок ігнорується.
 */
const IP_RE = /^[0-9a-fA-F.:]{3,45}$/;
const TRUST_X_REAL_IP = process.env.TRUST_X_REAL_IP === "true";

export function clientIp(req: Pick<FastifyRequest, "headers" | "ip">): string {
  if (TRUST_X_REAL_IP) {
    const h = req.headers["x-real-ip"];
    const v = (Array.isArray(h) ? h[0] : h)?.trim();
    if (v && IP_RE.test(v)) return v;
  }
  return req.ip;
}
