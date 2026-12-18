/**
 * Social Engine — /api/crm/social/* (власник і менеджери).
 * GET  /social/capabilities — що реально працює в Instagram / Facebook / Threads (за доказами з бази).
 * POST /social/intake/preview — кандидати-клієнти для звернення, нічого не змінює.
 * POST /social/intake — додати звернення вручну (ідемпотентно за текстом + посиланням).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SOCIAL_KINDS, SOCIAL_PLATFORMS } from "../../domain/social.js";
import { SocialError, type SocialService } from "../../application/use-cases/social/SocialService.js";

const Intake = z
  .object({
    platform: z.enum(SOCIAL_PLATFORMS as [string, ...string[]]),
    kind: z.enum(SOCIAL_KINDS as [string, ...string[]]),
    handle: z.string().trim().min(1, "вкажіть нік або ім'я").max(200),
    name: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    text: z.string().trim().min(1, "порожній текст").max(4000),
    url: z.string().trim().max(500).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
const Commit = Intake.extend({
  customer: z.union([z.literal("auto"), z.literal("new"), z.literal("none"), z.object({ id: z.string().regex(/^\d{1,18}$/) }).strict()]),
}).strict();

const bad = (reply: FastifyReply, err: z.ZodError) =>
  reply.code(400).send({ ok: false, error: err.issues.map((i) => `${i.path.join(".") || "поле"}: ${i.message}`).join("; ") });
function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof SocialError) return reply.code(e.code === "not_found" ? 404 : e.code === "disabled" ? 409 : 400).send({ ok: false, error: e.message });
  throw e;
}
const toInput = <T extends z.infer<typeof Intake>>(d: T) => ({
  ...d,
  platform: d.platform as (typeof SOCIAL_PLATFORMS)[number],
  kind: d.kind as (typeof SOCIAL_KINDS)[number],
  occurredAt: d.occurredAt ? new Date(d.occurredAt) : null,
});

export async function registerSocialRoutes(crm: FastifyInstance, social: SocialService, actor: (req: FastifyRequest) => string) {
  crm.get("/social/capabilities", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async () => ({ ok: true, ...(await social.capabilities()) }));

  crm.post("/social/intake/preview", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = Intake.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, ...(await social.preview(toInput(b.data))) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/social/intake", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = Commit.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    try {
      return { ok: true, ...(await social.intake(toInput(b.data), actor(req))) };
    } catch (e) {
      return fail(reply, e);
    }
  });
}
