/**
 * Етап 12: магазин усередині Telegram (Mini App). Той самий домен, що й API (HTTPS на Railway, без CORS).
 *
 *   GET  /tg/                       сторінка Mini App (server/public/tg) — відкривається кнопкою «🛍 Магазин» у боті
 *   GET  /tg/app.js, /tg/app.css
 *   GET  /tg/hero.jpg               фото для привітання /start (JPEG із фото сайту — Telegram не завжди приймає webp)
 *   GET  /api/tg/miniapp/catalog    вітрина: моделі й кольори з каталогу CRM (ціни, наявність), умови магазину
 *   POST /api/tg/miniapp/order      замовлення: { initData, contact?, order, np } — initData перевіряється (HMAC, ≤ 24 год)
 *   POST /api/tg/miniapp/waitlist   «Повідомити, коли з'явиться»: { initData, sku } — бот напише в особисті один раз
 *
 * Замовлення йде тим самим шляхом, що й із сайту (ціни — лише з CRM), з джерелом TELEGRAM і utm telegram_miniapp.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { z } from "zod";
import type { OrderInput } from "../../application/use-cases/orders/OrderService.js";
import type { MiniAppService } from "../../application/use-cases/miniapp/MiniAppService.js";
import { telegramTitle } from "../../application/use-cases/miniapp/MiniAppService.js";
import type { WaitlistService } from "../../application/use-cases/waitlist/WaitlistService.js";
import { verifiedContactPhone, verifyWebAppData, type WebAppUser } from "../../shared/telegram-webapp.js";
import { miniLang } from "../../domain/miniapp.js";
import { NP_COD_FEE_FIXED, NP_COD_FEE_PERCENT, PREPAY_MIN, SHIP_DAYS } from "../../domain/shop-rules.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("http.miniapp");

const PUBLIC_TG = resolve(dirname(fileURLToPath(import.meta.url)), "../../../public/tg");
const FILES: Record<string, string> = {
  "app.js": "application/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
};
/** Telegram Web відкриває Mini App у iframe — дозволяємо лише домени Telegram. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

type AcceptOrder = (
  body: unknown,
  actor: string,
  tweak?: (input: OrderInput) => void,
) => Promise<{ code: number; body: Record<string, unknown>; orderId?: bigint; created?: boolean }>;

export type MiniAppDepsHttp = {
  service: MiniAppService;
  /** Поточний токен бота (етап 5: може змінитися з CRM). */
  botToken: () => string;
  waitlist?: Pick<WaitlistService, "subscribe"> | null;
  /** https://stanleybrand.com.ua/ — звідки брати фото для /tg/hero.jpg. */
  siteBase: () => string;
  now?: () => Date;
  /** Тести: чекати повідомлень клієнту до відповіді (у проді — відповідаємо одразу). */
  awaitAfterOrder?: boolean;
};

const AuthBody = z.object({ initData: z.string().max(8192), contact: z.string().max(4096).optional().nullable() }).passthrough();

export async function registerMiniAppRoutes(
  app: FastifyInstance,
  d: MiniAppDepsHttp & { acceptOrder: AcceptOrder; orderRateLimit: number },
): Promise<void> {
  const now = d.now ?? (() => new Date());

  const page = async (file: string, type: string, reply: FastifyReply) => {
    const body = await readFile(join(PUBLIC_TG, file));
    reply.raw.removeHeader("x-frame-options"); // helmet ставить його на raw-відповідь
    return reply.header("content-type", type).header("cache-control", "no-cache").header("content-security-policy", CSP).send(body);
  };
  app.get("/tg", async (_req, reply) => reply.redirect("/tg/", 302));
  app.get("/tg/", async (_req, reply) => page("index.html", "text/html; charset=utf-8", reply));

  // Фото для привітання: JPEG 1280 px із фото сайту, кеш у пам'яті на 6 год.
  let hero: { at: number; buf: Buffer } | null = null;
  app.get("/tg/hero.jpg", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (_req, reply) => {
    if (!hero || Date.now() - hero.at > 6 * 3600_000) {
      try {
        const url = new URL("img/hero-stanley-pastel.webp", d.siteBase().replace(/\/?$/, "/")).href;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await sharp(Buffer.from(await res.arrayBuffer())).resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
        hero = { at: Date.now(), buf };
      } catch (e) {
        log.warn({ err: String(e) }, "miniapp.hero_failed");
        if (!hero) return reply.code(404).send({ ok: false, error: "not found" });
      }
    }
    return reply.header("content-type", "image/jpeg").header("cache-control", "public, max-age=3600").send(hero.buf);
  });

  app.get("/tg/:file", async (req, reply) => {
    const file = (req.params as { file: string }).file;
    const type = FILES[file];
    if (!type) return reply.code(404).send({ ok: false, error: "not found" });
    return page(file, type, reply);
  });

  app.get("/api/tg/miniapp/catalog", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (_req, reply) => {
    return reply.header("cache-control", "no-cache").send({
      ok: true,
      models: d.service.catalog(),
      terms: { prepay: PREPAY_MIN, npCodFeeFixed: NP_COD_FEE_FIXED, npCodFeePercent: NP_COD_FEE_PERCENT, shipDays: SHIP_DAYS, shipFrom: "Одеса" },
      brand: { name: "StanSmay", instagram: "https://www.instagram.com/krismasdeyson/" },
    });
  });

  /** initData → користувач Telegram або 401. */
  const auth = (raw: string): { ok: true; user: WebAppUser; startParam: string | null } | { ok: false; error: string } => {
    const r = verifyWebAppData(raw, d.botToken(), { now: now() });
    if (!r.ok) return { ok: false, error: r.reason === "expired" ? "Сесія застаріла — закрийте й відкрийте магазин знову" : "Відкрийте магазин через бота в Telegram" };
    if (!r.value.user) return { ok: false, error: "Відкрийте магазин через бота в Telegram" };
    return { ok: true, user: r.value.user, startParam: r.value.fields.start_param ?? null };
  };

  app.post("/api/tg/miniapp/order", { config: { rateLimit: { max: d.orderRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = AuthBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    const a = auth(b.data.initData);
    if (!a.ok) return reply.code(401).send({ ok: false, error: a.error });
    const user = a.user;
    const { initData: _i, contact: _c, ...orderBody } = b.data;
    const r = await d.acceptOrder(orderBody, `miniapp:${user.id}`, (input) => {
      input.source = "TELEGRAM";
      input.utm = { source: "telegram_miniapp", medium: "miniapp", ...(a.startParam ? { campaign: a.startParam.slice(0, 64) } : {}) };
      input.landing = "/tg/";
      // Свій простір id для кожного користувача: чужий id замовлення не «перехопить» дубль.
      input.externalId = `tg:${user.id}:${String(input.externalId ?? "").replace(/^site:/, "").slice(0, 64)}`;
      input.lang = input.lang || miniLang(user.language_code);
    });
    if (r.orderId !== undefined && r.created) {
      const verifiedPhone = verifiedContactPhone(b.data.contact, d.botToken(), user.id, { now: now() });
      const job = d.service.afterOrder({ orderId: r.orderId, created: true, user, verifiedPhone });
      if (d.awaitAfterOrder) await job;
      else void job;
    }
    return reply.code(r.code).send(r.body);
  });

  app.post("/api/tg/miniapp/waitlist", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = AuthBody.extend({ sku: z.string().trim().min(1).max(80) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ ok: false, error: "Невірні дані" });
    const a = auth(b.data.initData);
    if (!a.ok) return reply.code(401).send({ ok: false, error: a.error });
    if (!d.waitlist) return reply.code(503).send({ ok: false, error: "Недоступно" });
    try {
      const r = await d.waitlist.subscribe({ sku: b.data.sku, source: "bot", tgChatId: a.user.id, name: telegramTitle(a.user) });
      return reply.send({ ok: true, available: r.available, duplicate: r.duplicate });
    } catch (e) {
      return reply.code(400).send({ ok: false, error: e instanceof Error ? e.message : "Помилка" });
    }
  });
}
