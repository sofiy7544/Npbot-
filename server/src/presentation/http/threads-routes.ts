/**
 * Етап 7 — Threads у CRM (під /api/crm):
 *
 *   GET    /threads/insights?refresh=1               статистика наших постів: перегляди, лайки, відповіді, репости
 *   GET    /threads/observer                          «Threads-спостерігач»: налаштування, черга, опубліковане, обмеження API
 *   PATCH  /threads/observer {enabled?, mode?, topics?, dailyCap?, everyMin?, competitors?}   (лише власник)
 *   POST   /threads/observer/stop                     аварійний вимикач (будь-хто, крім «лише перегляд»)
 *   POST   /threads/observer/run                      знайти й підготувати чернетки зараз (лише власник)
 *   GET    /threads/observed?limit=                   знайдені пости (з причиною пропуску)
 *   POST   /threads/comments/:id/approve {text?}      ✅ (з правками)
 *   PATCH  /threads/comments/:id {text}               ✏️
 *   POST   /threads/comments/:id/reject               ❌
 *   GET    /threads/memory                            «Пам'ять Threads»
 *   PATCH  /threads/memory/:id {enabled?, pattern?, why?, example?, tags?}
 *   DELETE /threads/memory/:id
 *   GET    /conversations/:id/drafts                  чернетки відповідей ІІ (діалоги Threads)
 *   POST   /conversations/:id/drafts                  запропонувати нову чернетку
 *   POST   /conversations/:id/drafts/:draftId/approve {text?}   надіслати (лише людина)
 *   POST   /conversations/:id/drafts/:draftId/reject
 *
 * Етап 8:
 *   GET    /threads/auto                              «Авто-відповіді під нашими постами»: стан, сьогодні, останні
 *   PATCH  /threads/auto {enabled}                    перемикач (лише власник; вимкнути також — «⛔ Зупинити все»)
 *   GET    /threads/links                             пости за посиланням (чернетки, чи можна «Відправити»)
 *   POST   /threads/links {url, text?, strong?}       «Додати пост»
 *   GET    /threads/links/preview?url=                oEmbed — ЛИШЕ показ поста (не зберігається, не йде в ІІ)
 *   POST   /threads/links/:id/text {text}             текст поста (вставив власник) → аналіз і чернетки
 *   POST   /threads/links/:id/strong {text}           «крутий коментар» → навчання
 *   POST   /threads/links/:id/used {draft}            «Скопіювати + відкрити пост» — який варіант використали
 *   POST   /threads/links/:id/send {draft}            «Відправити» (лише якщо API дозволяє; ліміти спостерігача)
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { SettingsService } from "../../application/use-cases/admin/SettingsService.js";
import { ThreadsError, type ThreadsService } from "../../application/use-cases/threads/ThreadsService.js";
import { ObserverError, type ThreadsObserver } from "../../application/use-cases/threads/ThreadsObserver.js";
import type { ThreadsAutoReply } from "../../application/use-cases/threads/ThreadsAutoReply.js";
import { LinkError, strongReplyText, type ThreadsLinks } from "../../application/use-cases/threads/ThreadsLinks.js";
import { parseId as big } from "./route-helpers.js";

export type ThreadsDepsHttp = {
  service: ThreadsService;
  observer: ThreadsObserver;
  settings: SettingsService;
  /** Етап 8. */
  auto?: ThreadsAutoReply;
  links?: ThreadsLinks;
  /** Автопілот: «⛔ Зупинити все» прибирає Threads з ще не опублікованих постів. */
  content?: { stopThreads(): Promise<number> };
};

/** Змінює лише власник (перевіряє хук CRM). */
export const THREADS_OWNER_ONLY: { method: string; path: RegExp }[] = [
  { method: "PATCH", path: /^\/api\/crm\/threads\/observer$/ },
  { method: "POST", path: /^\/api\/crm\/threads\/observer\/run$/ },
  { method: "PATCH", path: /^\/api\/crm\/threads\/auto$/ },
];


function fail(reply: FastifyReply, e: unknown) {
  if (e instanceof ObserverError || e instanceof ThreadsError || e instanceof LinkError) return reply.code(e.status).send({ ok: false, error: e.message });
  throw e;
}

const ObserverPatch = z
  .object({
    enabled: z.boolean(),
    mode: z.enum(["approve", "auto"]),
    topics: z.array(z.string().trim().min(2).max(60)).max(60),
    dailyCap: z.number().int().min(1).max(50),
    everyMin: z.number().int().min(15).max(240),
    competitors: z.array(z.string().trim().max(60)).max(100),
  })
  .partial()
  .strict();

export async function registerThreadsRoutes(
  crm: FastifyInstance,
  d: ThreadsDepsHttp,
  actor: (req: FastifyRequest) => string,
  manager: (req: FastifyRequest) => string,
): Promise<void> {
  crm.get("/threads/insights", async (req) => {
    const refresh = (req.query as { refresh?: string }).refresh;
    return { ok: true, ...(await d.service.postInsights({ refresh: refresh === "1" || refresh === "true" })) };
  });

  // ── Спостерігач ───────────────────────────────────────────
  crm.get("/threads/observer", async () => ({ ok: true, ...(await d.observer.overview()) }));

  crm.patch("/threads/observer", async (req, reply) => {
    const b = ObserverPatch.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: `Невірні дані: ${b.error.issues[0]?.path.join(".") || "—"}` });
    const v = b.data;
    const patch: Record<string, unknown> = {};
    if (v.enabled !== undefined) patch["threadsObs.enabled"] = v.enabled;
    if (v.mode !== undefined) patch["threadsObs.mode"] = v.mode;
    if (v.topics !== undefined) patch["threadsObs.topics"] = [...new Set(v.topics)];
    if (v.dailyCap !== undefined) patch["threadsObs.dailyCap"] = v.dailyCap;
    if (v.everyMin !== undefined) patch["threadsObs.everyMin"] = v.everyMin;
    if (v.competitors !== undefined) patch["threadsObs.competitors"] = v.competitors.map((c) => c.replace(/^@/, "")).filter(Boolean);
    await d.settings.update(patch as Parameters<SettingsService["update"]>[0], actor(req));
    return { ok: true, ...(await d.observer.overview()) };
  });

  // «⛔ Зупинити все»: спостерігач (пошук, коментарі, «Відправити» за посиланням), авто-відповіді під нашими
  // постами І пости автопілота в Threads (галочка «Threads (пости)» + Threads прибирається з черги).
  crm.post("/threads/observer/stop", async (req) => {
    await d.settings.update({ "threadsObs.enabled": false, "threadsReplies.auto": false, "autopilot.threads": false }, actor(req));
    const posts = d.content ? await d.content.stopThreads() : 0;
    return { ok: true, stopped: true, posts };
  });

  // ── Етап 8: авто-відповіді під нашими постами ─────────────
  crm.get("/threads/auto", async (_req, reply) => {
    if (!d.auto) return reply.code(503).send({ ok: false, error: "Авто-відповіді не налаштовані на сервері" });
    return { ok: true, ...(await d.auto.overview()) };
  });
  crm.patch("/threads/auto", async (req, reply) => {
    if (!d.auto) return reply.code(503).send({ ok: false, error: "Авто-відповіді не налаштовані на сервері" });
    const b = z.object({ enabled: z.boolean() }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірні дані: enabled" });
    await d.settings.update({ "threadsReplies.auto": b.data.enabled }, actor(req));
    return { ok: true, ...(await d.auto.overview()) };
  });

  // ── Етап 8: пости за посиланням ───────────────────────────
  const links = d.links;
  if (links) {
    const Draft = z.object({ draft: z.number().int().min(0).max(4) }).strict();
    crm.get("/threads/links", async (req) => {
      const limit = Number((req.query as { limit?: string }).limit ?? 30) || 30;
      return { ok: true, connected: d.service.connected, items: await links.list(limit) };
    });
    crm.get("/threads/links/preview", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      const url = String((req.query as { url?: string }).url ?? "");
      reply.header("cache-control", "no-store");
      const r = await links.preview(url);
      return r.ok ? { ok: true, shown: true, html: r.html, url: r.url } : { ok: true, shown: false, error: r.error, url: r.url };
    });
    crm.post("/threads/links", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
      const b = z
        .object({ url: z.string().trim().min(10).max(500), text: z.string().trim().max(3000).optional(), strong: z.string().trim().max(4000).optional() })
        .strict()
        .safeParse(req.body);
      if (!b.success) return reply.code(400).send({ ok: false, error: "Вкажіть посилання на пост Threads" });
      // Один коментар — один абзац (розділені порожнім рядком); префікс «крутий коментар:» можна лишити.
      const strong = (b.data.strong ?? "").split(/\r?\n\s*\r?\n/).map((x) => strongReplyText(x) ?? x.trim()).filter((x) => x.length >= 2);
      try {
        const link = await links.add({ url: b.data.url, text: b.data.text, strong, source: "crm", actor: actor(req) });
        return { ok: true, link: await links.getOne(link.id) };
      } catch (e) {
        return fail(reply, e);
      }
    });
    crm.post("/threads/links/:id/text", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = big((req.params as { id: string }).id);
      const b = z.object({ text: z.string().trim().min(3).max(3000) }).strict().safeParse(req.body);
      if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Вставте текст поста" });
      try {
        await links.setText(id, b.data.text);
        return { ok: true, link: await links.getOne(id) };
      } catch (e) {
        return fail(reply, e);
      }
    });
    crm.post("/threads/links/:id/strong", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = big((req.params as { id: string }).id);
      const b = z.object({ text: z.string().trim().min(2).max(600) }).strict().safeParse(req.body);
      if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Вставте коментар" });
      try {
        const r = await links.addStrong(id, b.data.text);
        return { ok: true, learned: r.learned, link: await links.getOne(id) };
      } catch (e) {
        return fail(reply, e);
      }
    });
    crm.post("/threads/links/:id/used", async (req, reply) => {
      const id = big((req.params as { id: string }).id);
      const b = Draft.safeParse(req.body);
      if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Невірний варіант" });
      try {
        return { ok: true, link: await links.markUsed(id, b.data.draft, "copy", actor(req)) };
      } catch (e) {
        return fail(reply, e);
      }
    });
    crm.post("/threads/links/:id/send", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const id = big((req.params as { id: string }).id);
      const b = Draft.safeParse(req.body);
      if (!id || !b.success) return reply.code(400).send({ ok: false, error: "Невірний варіант" });
      try {
        return { ok: true, comment: await links.send(id, b.data.draft, actor(req)) };
      } catch (e) {
        return fail(reply, e);
      }
    });
  }

  crm.post("/threads/observer/run", { config: { rateLimit: { max: 4, timeWindow: "1 minute" } } }, async (_req, reply) => {
    const s = await d.settings.all();
    if (!s["threadsObs.enabled"]) return reply.code(409).send({ ok: false, error: "Спершу увімкніть спостерігача" });
    if (!d.service.connected) return reply.code(409).send({ ok: false, error: "Threads не підключено" });
    // Ручний запуск: шукаємо й під час паузи після відмови в дозволі (власник міг щойно отримати дозвіл).
    const found = await d.observer.discover({ manual: true });
    const drafted = await d.observer.draftNew();
    return { ok: true, found: found.found, topics: found.topics, drafted };
  });

  crm.get("/threads/observed", async (req) => {
    const limit = Number((req.query as { limit?: string }).limit ?? 50) || 50;
    return { ok: true, items: await d.observer.observed(limit) };
  });

  // ── Коментарі ─────────────────────────────────────────────
  crm.post("/threads/comments/:id/approve", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Коментар не знайдено" });
    const b = z.object({ text: z.string().trim().min(2).max(500).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірний текст" });
    try {
      return { ok: true, comment: await d.observer.approve(id, actor(req), b.data.text) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.patch("/threads/comments/:id", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Коментар не знайдено" });
    const b = z.object({ text: z.string().trim().min(2).max(500) }).strict().safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірний текст" });
    try {
      return { ok: true, comment: await d.observer.edit(id, b.data.text, actor(req)) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/threads/comments/:id/reject", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Коментар не знайдено" });
    try {
      return { ok: true, comment: await d.observer.reject(id, actor(req)) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ── Пам'ять ───────────────────────────────────────────────
  crm.get("/threads/memory", async () => ({ ok: true, items: await d.observer.insights() }));

  crm.patch("/threads/memory/:id", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Запис не знайдено" });
    const b = z
      .object({
        enabled: z.boolean(),
        pattern: z.string().trim().min(3).max(120),
        why: z.string().trim().min(3).max(600),
        example: z.string().trim().max(160),
        tags: z.array(z.string().trim().min(1).max(40)).max(12),
      })
      .partial()
      .strict()
      .safeParse(req.body);
    if (!b.success || !Object.keys(b.data).length) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    try {
      return { ok: true, item: await d.observer.updateInsight(id, b.data) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.delete("/threads/memory/:id", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Запис не знайдено" });
    try {
      await d.observer.deleteInsight(id);
      return { ok: true };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ── Чернетки відповідей у діалогах Threads ───────────────
  crm.get("/conversations/:id/drafts", async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
    return { ok: true, items: await d.service.drafts(id) };
  });

  crm.post("/conversations/:id/drafts", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = big((req.params as { id: string }).id);
    if (!id) return reply.code(404).send({ ok: false, error: "Діалог не знайдено" });
    try {
      const draft = await d.service.redraft(id);
      if (!draft) return reply.code(422).send({ ok: false, error: "ІІ не підключений — напишіть відповідь вручну" });
      return { ok: true, draft };
    } catch (e) {
      return fail(reply, e);
    }
  });

  crm.post("/conversations/:id/drafts/:draftId/approve", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const draftId = big((req.params as { draftId: string }).draftId);
    if (!draftId) return reply.code(404).send({ ok: false, error: "Чернетку не знайдено" });
    const b = z.object({ text: z.string().trim().min(1).max(500).optional() }).strict().safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірний текст" });
    const r = await d.service.approveDraft(draftId, manager(req), b.data.text);
    if (!r.ok) {
      const code = r.error.code === "db.not_found" ? 404 : r.error.code === "validation.invalid_input" ? 409 : r.error.code === "channel.approval_required" ? 403 : 502;
      return reply.code(code).send({ ok: false, error: r.error.message });
    }
    return { ok: true, draft: r.value };
  });

  crm.post("/conversations/:id/drafts/:draftId/reject", async (req, reply) => {
    const draftId = big((req.params as { draftId: string }).draftId);
    if (!draftId) return reply.code(404).send({ ok: false, error: "Чернетку не знайдено" });
    try {
      return { ok: true, draft: await d.service.rejectDraft(draftId, manager(req)) };
    } catch (e) {
      return fail(reply, e);
    }
  });
}
