/**
 * Social Browser — CRM: /api/crm/social/accounts*, /api/crm/social/helpers* ;
 * помічник: /api/helper/* (окремий токен помічника, без сесії CRM).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { BROWSER_PLATFORMS, COMMAND_KINDS } from "../../domain/social-browser.js";
import { SocialBrowserError, type SocialBrowserService } from "../../application/use-cases/social/SocialBrowserService.js";

/** Створення / перейменування / видалення акаунтів і помічники — лише власник. Відкрити / перевірити — команда. */
export const SOCIAL_BROWSER_OWNER_ONLY = [
  { method: "POST", path: /^\/api\/crm\/social\/accounts$/ },
  { method: "PATCH", path: /^\/api\/crm\/social\/accounts\/\d+$/ },
  { method: "DELETE", path: /^\/api\/crm\/social\/accounts\/\d+$/ },
  { method: "GET", path: /^\/api\/crm\/social\/helpers/ },
  { method: "POST", path: /^\/api\/crm\/social\/helpers/ },
  { method: "DELETE", path: /^\/api\/crm\/social\/helpers/ },
];

const SHORTCUTS = ["home", "profile", "direct", "reels", "stories", "messenger", "pages", "activity"] as const;
const Create = z.object({ platform: z.enum(BROWSER_PLATFORMS as [string, ...string[]]), label: z.string().trim().max(60).optional(), username: z.string().trim().max(200).optional() }).strict();
const Rename = z.object({ label: z.string().trim().min(1).max(60) }).strict();
const Command = z
  .object({ kind: z.enum(COMMAND_KINDS.filter((k) => k !== "delete_profile") as [string, ...string[]]), url: z.string().trim().max(1000).optional(), shortcut: z.enum(SHORTCUTS).optional() })
  .strict();
const Link = z.object({ url: z.string().trim().min(1).max(1000), note: z.string().trim().max(300).optional() }).strict();
const Pair = z.object({ name: z.string().trim().min(1).max(60) }).strict();
const Report = z
  .object({
    ok: z.boolean(),
    status: z.string().max(40).optional(),
    note: z.string().max(500).optional(),
    displayName: z.string().max(300).optional(),
    avatarUrl: z.string().max(1500).optional(),
    profileUrl: z.string().max(1500).optional(),
    browserOpen: z.boolean().optional(),
    error: z.string().max(1000).optional(),
  })
  .strict();

const bad = (reply: FastifyReply, err: z.ZodError) =>
  reply.code(400).send({ ok: false, error: err.issues.map((i) => `${i.path.join(".") || "поле"}: ${i.message}`).join("; ") });
function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof SocialBrowserError) return reply.code(e.status).send({ ok: false, error: e.message });
  throw e;
}
const idOf = (req: FastifyRequest, key = "id") => {
  const raw = (req.params as Record<string, string>)[key] ?? "";
  return /^\d{1,18}$/.test(raw) ? BigInt(raw) : null;
};

export async function registerSocialBrowserRoutes(crm: FastifyInstance, svc: SocialBrowserService, actor: (req: FastifyRequest) => string) {
  crm.get("/social/accounts", async () => ({ ok: true, ...(await svc.list()) }));
  crm.post("/social/accounts", async (req, reply) => {
    const b = Create.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, account: await svc.create(b.data as Parameters<SocialBrowserService["create"]>[0], actor(req)) };
    } catch (e) { return fail(reply, e); }
  });
  crm.get("/social/accounts/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    try { return { ok: true, ...(await svc.get(id)) }; } catch (e) { return fail(reply, e); }
  });
  crm.patch("/social/accounts/:id", async (req, reply) => {
    const id = idOf(req);
    const b = Rename.safeParse(req.body);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    if (!b.success) return bad(reply, b.error);
    try { return { ok: true, account: await svc.rename(id, b.data.label, actor(req)) }; } catch (e) { return fail(reply, e); }
  });
  crm.delete("/social/accounts/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    try { return { ok: true, ...(await svc.remove(id, actor(req))) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/social/accounts/:id/commands", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = idOf(req);
    const b = Command.safeParse(req.body);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, ...(await svc.command(id, b.data.kind as "open" | "check" | "close", { url: b.data.url, shortcut: b.data.shortcut }, actor(req))) };
    } catch (e) { return fail(reply, e); }
  });
  crm.get("/social/commands/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    try { return { ok: true, command: await svc.commandStatus(id) }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/social/accounts/:id/disconnect", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    try { await svc.disconnect(id, actor(req)); return { ok: true }; } catch (e) { return fail(reply, e); }
  });
  crm.post("/social/accounts/:id/links", async (req, reply) => {
    const id = idOf(req);
    const b = Link.safeParse(req.body);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    if (!b.success) return bad(reply, b.error);
    try { return { ok: true, ...(await svc.saveLink(id, b.data, actor(req))) }; } catch (e) { return fail(reply, e); }
  });

  crm.get("/social/helpers", async () => ({ ok: true, items: await svc.helpers() }));
  crm.post("/social/helpers", async (req, reply) => {
    const b = Pair.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try { return { ok: true, ...(await svc.pairHelper(b.data.name, actor(req))) }; } catch (e) { return fail(reply, e); }
  });
  crm.delete("/social/helpers/:id", async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id" });
    try { await svc.revokeHelper(id, actor(req)); return { ok: true }; } catch (e) { return fail(reply, e); }
  });
}

/** API помічника: Authorization: Bearer shp_… ; жодного доступу до інших розділів CRM. */
export async function registerHelperRoutes(app: FastifyInstance, svc: SocialBrowserService) {
  await app.register(
    async (h) => {
      h.addHook("onRequest", async (req, reply) => {
        const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
        try {
          const helper = await svc.authHelper(m?.[1], String(req.headers["x-helper-version"] ?? "") || null);
          (req as FastifyRequest & { helperId?: bigint }).helperId = helper.id;
        } catch (e) {
          return fail(reply, e);
        }
      });
      const hid = (req: FastifyRequest) => (req as FastifyRequest & { helperId: bigint }).helperId;
      h.get("/hello", async (req) => ({ ok: true, helperId: String(hid(req)) }));
      h.get("/commands/next", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => ({ ok: true, command: await svc.poll(hid(req)) }));
      h.post("/commands/:id/result", async (req, reply) => {
        const id = idOf(req);
        const b = Report.safeParse(req.body);
        if (!id) return reply.code(400).send({ ok: false, error: "id" });
        if (!b.success) return bad(reply, b.error);
        try { return { ok: true, ...(await svc.report(hid(req), id, b.data)) }; } catch (e) { return fail(reply, e); }
      });
      h.get("/accounts", async (req) => ({ ok: true, items: await svc.helperAccounts(hid(req)) }));
      h.post("/accounts/:id/state", async (req, reply) => {
        const id = idOf(req);
        const b = Report.safeParse(req.body);
        if (!id) return reply.code(400).send({ ok: false, error: "id" });
        if (!b.success) return bad(reply, b.error);
        try { await svc.observe(hid(req), id, b.data); return { ok: true }; } catch (e) { return fail(reply, e); }
      });
    },
    { prefix: "/api/helper" },
  );
}
