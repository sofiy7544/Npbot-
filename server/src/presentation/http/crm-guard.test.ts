/**
 * Перевірка ролей CRM (tsx-скрипт, без БД і без мережі): шлях для правил «лише власник» має збігатися з тим,
 * що бачить маршрутизатор Fastify (find-my-way), — «?», «#», %XX, параметри з «%2F» / «%20».
 * Запуск: npx tsx src/presentation/http/crm-guard.test.ts
 */
import assert from "node:assert/strict";
import Fastify from "fastify";
import { crmGuardPath, crmOwnerOnly, crmRoutePath } from "./crm-routes.js";

// ── crmGuardPath: ріже на першому «?» або «#», розкодовує %XX ──
assert.equal(crmGuardPath("/api/crm/settings"), "/api/crm/settings");
assert.equal(crmGuardPath("/api/crm/settings?x=1"), "/api/crm/settings");
assert.equal(crmGuardPath("/api/crm/settings#x"), "/api/crm/settings", "«#» — кінець шляху, як у find-my-way");
assert.equal(crmGuardPath("/api/crm/settings#x?y=1"), "/api/crm/settings");
assert.equal(crmGuardPath("/api/crm/settings?y=1#x"), "/api/crm/settings");
assert.equal(crmGuardPath("/api/crm/finance#/costs"), "/api/crm/finance");
assert.equal(crmGuardPath("/api/crm/%73ettings"), "/api/crm/settings", "%XX розкодовано");
assert.equal(crmGuardPath("/api/crm/%73ettings#x"), "/api/crm/settings");
assert.equal(crmGuardPath("/api/crm/settings%23x"), "/api/crm/settings#x", "закодований «#» — частина шляху");
assert.equal(crmGuardPath("/api/crm/%E0%A4%A"), null, "зламане кодування → null (400)");
assert.equal(crmGuardPath(""), "");

// ── crmRoutePath: шаблон маршруту → шлях для правил ──
assert.equal(crmRoutePath(undefined), null);
assert.equal(crmRoutePath(""), null);
assert.equal(crmRoutePath("/api/crm/settings"), "/api/crm/settings");
assert.equal(crmRoutePath("/api/crm/social/accounts/:id"), "/api/crm/social/accounts/1");
assert.equal(crmRoutePath("/api/crm/marketing/ads/campaigns/:id/status"), "/api/crm/marketing/ads/campaigns/1/status");
assert.equal(crmRoutePath("/api/crm/finance/costs/:sku"), "/api/crm/finance/costs/1");

// ── crmOwnerOnly: обидві форми впізнаються ──
const owner = (m: string, u: string) => crmOwnerOnly(m, crmGuardPath(u)!);
for (const u of ["/api/crm/settings", "/api/crm/settings#x", "/api/crm/settings?a=1", "/api/crm/settings/", "/api/crm/analytics#", "/api/crm/finance/costs/ABC#x", "/api/crm/purchases#1", "/api/crm/suppliers?x#y", "/api/crm/staff#x", "/api/crm/integrations#x", "/api/crm/%73ettings#x"]) {
  assert.equal(owner("GET", u), true, `GET ${u} — лише власник`);
}
assert.equal(owner("HEAD", "/api/crm/marketing/ads#x"), true, "HEAD = GET");
assert.equal(owner("GET", "/api/crm/marketing/ads#x"), true);
assert.equal(owner("POST", "/api/crm/products#x"), true);
assert.equal(owner("POST", "/api/crm/clients/audience#x"), true);
assert.equal(owner("PATCH", "/api/crm/warehouse/settings#x"), true);
assert.equal(owner("PATCH", "/api/crm/marketing/autopilot#x"), true);
assert.equal(owner("PATCH", "/api/crm/threads/auto#x"), true);
assert.equal(owner("DELETE", "/api/crm/social/accounts/5#x"), true);
// 19.12.2026: monobank — виписка ФОП (токен, перевірка) — лише власник, у будь-якій формі адреси.
for (const [m, u] of [["GET", "/api/crm/settings/mono-statement"], ["PUT", "/api/crm/settings/mono-statement"], ["DELETE", "/api/crm/settings/mono-statement#x"], ["POST", "/api/crm/settings/mono-statement/check"], ["POST", "/api/crm/settings/mono-statement/check?x=1"], ["POST", "/api/crm/%73ettings/mono-statement/check"]] as const) {
  assert.equal(owner(m, u), true, `${m} ${u} — лише власник`);
}
// Звичайні маршрути менеджера — не зачеплено.
for (const [m, u] of [["GET", "/api/crm/orders"], ["GET", "/api/crm/orders#x"], ["GET", "/api/crm/products"], ["POST", "/api/crm/orders"], ["GET", "/api/crm/settingsx"], ["GET", "/api/crm/marketing/autopilot"], ["GET", "/api/crm/social/accounts/5"]] as const) {
  assert.equal(owner(m, u), false, `${m} ${u} — доступно менеджеру`);
}
// Шаблони маршрутів (захист «на додачу»).
assert.equal(crmOwnerOnly("DELETE", crmRoutePath("/api/crm/social/accounts/:id")!), true);
assert.equal(crmOwnerOnly("POST", crmRoutePath("/api/crm/marketing/ads/campaigns/:id/status")!), true);
assert.equal(crmOwnerOnly("GET", crmRoutePath("/api/crm/finance/costs/:sku")!), true);
assert.equal(crmOwnerOnly("GET", crmRoutePath("/api/crm/orders/:id")!), false);

// ── Справжній маршрутизатор Fastify (inject, без сервера): той самий порядок, що в хуку crm-routes.ts ──
{
  const app = Fastify();
  await app.register(
    async (crm) => {
      crm.addHook("onRequest", async (req, reply) => {
        const path = crmGuardPath(req.url);
        if (path == null) return reply.code(400).send({ ok: false });
        const routePath = crmRoutePath(req.routeOptions?.url);
        const ownerOnly = crmOwnerOnly(req.method, path) || (routePath != null && crmOwnerOnly(req.method, routePath));
        if (ownerOnly) return reply.code(403).send({ ok: false, error: "Доступно лише власнику" });
      });
      crm.get("/settings", async () => ({ ok: true }));
      crm.post("/settings/mono-statement/check", async () => ({ ok: true }));
      crm.put("/settings/mono-statement", async () => ({ ok: true }));
      crm.get("/orders", async () => ({ ok: true }));
      crm.delete("/social/accounts/:id", async (req) => ({ ok: true, id: (req.params as { id: string }).id }));
      crm.post("/marketing/ads/campaigns/:id/status", async (req) => ({ ok: true, id: (req.params as { id: string }).id }));
    },
    { prefix: "/api/crm" },
  );
  await app.ready();
  const status = async (method: "GET" | "POST" | "DELETE", url: string) => (await app.inject({ method, url })).statusCode;

  assert.equal(await status("GET", "/api/crm/orders"), 200);
  assert.equal(await status("GET", "/api/crm/orders#x"), 200);
  assert.equal(await status("GET", "/api/crm/settings"), 403);
  assert.equal(await status("POST", "/api/crm/settings/mono-statement/check"), 403, "«Перевірити зараз» — лише власник");
  assert.equal((await app.inject({ method: "PUT", url: "/api/crm/settings/mono-statement", payload: { token: "x" } })).statusCode, 403, "токен виписки — лише власник");
  // inject сам відкидає «#…» з адреси (справжній HTTP-парсер Node — ні), тож «#» перевіряє блок crmGuardPath вище.
  assert.equal(await status("GET", "/api/crm/settings#x"), 403);
  assert.equal(await status("GET", "/api/crm/settings?a=1#x"), 403);
  assert.equal(await status("GET", "/api/crm/%73ettings"), 403);
  // Маршрутизатор налаштований за замовчуванням: регістр, подвійний і кінцевий «/» — маршрут не знаходиться (404).
  assert.equal(await status("GET", "/api/crm/Settings"), 404);
  assert.equal(await status("GET", "/api/crm//settings"), 404);
  assert.equal(await status("GET", "/api/crm/settings/"), 404);
  // Параметр із закодованими символами: маршрутизатор приймає його в :id, а розкодований шлях ламав якір правила.
  assert.equal(await status("DELETE", "/api/crm/social/accounts/5"), 403);
  assert.equal(await status("DELETE", "/api/crm/social/accounts/5%20"), 403, "«5 » — ловить шаблон маршруту");
  assert.equal(await status("DELETE", "/api/crm/social/accounts/5%23x"), 403);
  assert.equal(await status("POST", "/api/crm/marketing/ads/campaigns/a%2Fb/status"), 403, "«%2F» у :id — ловить шаблон маршруту");
  assert.equal(await status("POST", "/api/crm/marketing/ads/campaigns/1/status#x"), 403);
  await app.close();
}

console.log("crm-guard: OK");
