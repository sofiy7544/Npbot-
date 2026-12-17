import type { FastifyRequest } from "fastify";

/**
 * Справжня IP-адреса відвідувача — для лімітів запитів і журналу входів.
 *
 * Аудит 18.12.2026: з `trustProxy: true` Fastify бере `req.ip` з найлівішого X-Forwarded-For, який
 * підставляє сам клієнт, тож ліміти (вхід у CRM, замовлення) обходилися підробленим заголовком.
 * Публічний вхід Railway ПЕРЕЗАПИСУЄ X-Real-IP адресою клієнта (копію від клієнта замінює), тому
 * в production довіряємо саме йому. Без нього (локально, тести) — як і раніше `req.ip`.
 */
const IP_RE = /^[0-9a-fA-F.:]{3,45}$/;

export function clientIp(req: Pick<FastifyRequest, "headers" | "ip">): string {
  const h = req.headers["x-real-ip"];
  const v = (Array.isArray(h) ? h[0] : h)?.trim();
  if (v && IP_RE.test(v)) return v;
  return req.ip;
}
