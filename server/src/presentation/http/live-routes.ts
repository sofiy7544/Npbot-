/**
 * Етап 5: «Схема» в реальному часі.
 *
 *   POST /api/crm/live/token        короткоживучий (2 хв) підписаний токен для EventSource
 *   GET  /api/crm/live?token=…      Server-Sent Events: snapshot → event / status / presence; ping кожні 15 с
 *   GET  /api/crm/live/node/:id     останні 20 подій вузла
 *
 * EventSource не вміє заголовок Authorization, тому сесійний токен у URL не кладемо — лише
 * одноразово виданий короткий токен (HMAC, секрет живе в памʼяті процесу). Клієнт сам
 * перепідключається з новим токеном, якщо старий прострочився.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { isNode, NODES, type LiveBus, type LiveEvent, type NodeId } from "../../infrastructure/live/LiveBus.js";
import type { Principal } from "../../application/use-cases/admin/StaffService.js";

export type NodeStatus = { state: "ok" | "warn" | "off" | "bad"; note: string; metrics?: Record<string, number | string | null> };
export type LiveStatusFn = () => Promise<Record<NodeId, NodeStatus>>;

export type LiveDeps = {
  bus: LiveBus;
  status: LiveStatusFn;
  /** Тести підставляють свій час / секрет. */
  now?: () => number;
  secret?: Buffer;
  heartbeatMs?: number;
};

const TOKEN_TTL_MS = 2 * 60_000;

export class LiveTokens {
  private readonly secret: Buffer;
  constructor(
    secret?: Buffer,
    private readonly now: () => number = Date.now,
  ) {
    this.secret = secret ?? randomBytes(32);
  }

  issue(p: Pick<Principal, "login" | "name" | "role">): { token: string; expiresAt: number } {
    const exp = this.now() + TOKEN_TTL_MS;
    const body = Buffer.from(JSON.stringify({ l: p.login, n: p.name, r: p.role, e: exp })).toString("base64url");
    return { token: `${body}.${this.sign(body)}`, expiresAt: exp };
  }

  verify(token: string | undefined): { login: string; name: string; role: string } | null {
    if (!token || token.length > 600) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    const want = Buffer.from(this.sign(body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    try {
      const j = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { l: string; n: string; r: string; e: number };
      if (typeof j.e !== "number" || j.e < this.now()) return null;
      return { login: j.l, name: j.n, role: j.r };
    } catch {
      return null;
    }
  }

  private sign(body: string): string {
    return createHmac("sha256", this.secret).update(body).digest("base64url");
  }
}

/** Усередині CRM-плагіна (вже авторизовано). */
export async function registerLiveCrmRoutes(crm: FastifyInstance, d: LiveDeps, tokens: LiveTokens): Promise<void> {
  crm.post("/live/token", async (req: FastifyRequest) => ({ ok: true, ...tokens.issue(req.principal!) }));
  crm.get("/live/node/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isNode(id)) return reply.code(404).send({ ok: false, error: "Невідомий вузол" });
    return { ok: true, node: id, events: d.bus.recent(id) };
  });
}

/** SSE-потік — поза CRM-плагіном (авторизація за коротким токеном у query). */
export async function registerLiveStream(app: FastifyInstance, d: LiveDeps, tokens: LiveTokens): Promise<void> {
  app.get("/api/crm/live", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const who = tokens.verify((req.query as { token?: string }).token);
    if (!who) return reply.code(401).send({ ok: false, error: "Токен прострочений — оновіть сторінку" });

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    let closed = false;
    const send = (event: string, data: unknown) => {
      if (closed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.write("retry: 3000\n\n");
    d.bus.touch(who.login, who.name, who.role);

    const pushStatus = async () => {
      const status = await d.status().catch(() => null);
      if (status) send("status", status);
    };
    send("snapshot", { ...d.bus.snapshot(), nodes_order: NODES, online: d.bus.online(), you: who.name });
    void pushStatus();

    const onEvent = (ev: LiveEvent) => send("event", ev);
    const onPresence = (online: unknown) => send("presence", online);
    d.bus.on("event", onEvent);
    d.bus.on("presence", onPresence);
    const ping = setInterval(() => {
      if (!closed) {
        res.write(`: ping ${Date.now()}\n\n`);
        d.bus.touch(who.login, who.name, who.role);
      }
    }, d.heartbeatMs ?? 15_000);
    const statusTimer = setInterval(() => void pushStatus(), 30_000);
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      clearInterval(statusTimer);
      d.bus.off("event", onEvent);
      d.bus.off("presence", onPresence);
    };
    req.raw.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  });
}
