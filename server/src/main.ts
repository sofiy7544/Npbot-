/**
 * Composition root + entry point of the Stanley hub.
 *
 * One process runs:
 *   - HTTP: order intake from the site, NP lookups, CRM API + UI, /health
 *   - Telegram bot (unless TG_BOT_DISABLED=true): text orders → TTN, «Створити ТТН» on site orders,
 *     customer DMs → AI sales assistant (TG_CUSTOMER_CHAT=true)
 *   - Meta webhook (Messenger + Instagram Direct) → AI sales assistant / CRM «Діалоги»
 *   - NP status sync every STATUS_SYNC_MINUTES
 *   - Маркетинг (етап 4): автопілот сторіс/постів і знімок витрат на рекламу — кожні MARKETING_TICK_MINUTES,
 *     у цьому ж процесі (Railway запускає один сервіс), з Redis-замком від подвійного запуску.
 *
 * Separate process (optional): `npm run worker` — BullMQ jobs (draft sweeper, weekly NP warehouse sync).
 */
import { loadConfig } from "./shared/config.js";
import { log } from "./shared/logger.js";
import { buildContainer } from "./main.container.js";
import { TelegramBot } from "./infrastructure/telegram/TelegramBot.js";
import { registerHandlers } from "./presentation/bot/handlers.js";
import { closePrisma } from "./infrastructure/persistence/prisma.js";
import { closeRedis } from "./infrastructure/redis/redis.js";
import { isMockMode } from "./infrastructure/nova-poshta/np-mock.js";
import { buildHttpServer, startHttpServer } from "./presentation/http/server.js";

async function main() {
  const cfg = loadConfig();
  log.info({
    nodeEnv: cfg.NODE_ENV,
    mode: isMockMode() ? "MOCK" : "PRODUCTION",
    bot: cfg.TG_BOT_DISABLED ? "disabled" : "enabled",
    crm: cfg.ADMIN_API_TOKEN ? "enabled" : "disabled (no ADMIN_API_TOKEN)",
    orderNotifyChats: cfg.ORDER_NOTIFY_CHAT_IDS.length,
    ai: cfg.ANTHROPIC_API_KEY ? cfg.AI_MODEL : "disabled (no ANTHROPIC_API_KEY)",
    meta: cfg.META_APP_SECRET ? (cfg.META_PAGE_ACCESS_TOKEN ? "live" : "webhook only (no page token → mock send)") : "disabled",
    tgCustomerChat: cfg.TG_CUSTOMER_CHAT,
  }, "app.starting");

  const container = await buildContainer();
  // Каталог для ІІ-асистента: з бази (CRM → «Товари»); перший запуск — імпорт із сайту.
  // Не блокуємо старт, якщо сайт недоступний.
  void container.bootstrapCatalog();

  // ── HTTP (orders, NP lookups, CRM) ─────────────────────────
  const http = cfg.ADMIN_API_ENABLED
    ? await buildHttpServer({
        cfg,
        prisma: container.prisma,
        redis: container.redis,
        np: container.np,
        orders: container.orderService,
        createTtn: container.createTtnForOrder,
        sync: container.syncOrderStatuses,
        conversations: container.conversationService,
        incoming: container.handleIncoming,
        admin: {
          products: container.products,
          settings: container.settings,
          staff: container.staff,
          dashboard: container.dashboard,
          telegramChats: container.telegramChats,
          catalog: container.catalog,
          fetchSiteCatalog: () => container.catalog.fetchExternal(),
        },
        marketing: {
          ads: container.ads,
          pages: container.pages,
          content: container.content,
          settings: container.settings,
          media: container.media,
          publishLive: () => Boolean(cfg.META_PAGE_ACCESS_TOKEN),
          aiLive: () => Boolean(cfg.ANTHROPIC_API_KEY),
        },
      })
    : null;
  if (http) await startHttpServer(http, cfg.ADMIN_API_HOST, cfg.PORT ?? cfg.ADMIN_API_PORT);

  // ── Telegram bot ───────────────────────────────────────────
  let telegramBot: TelegramBot | null = null;
  if (!cfg.TG_BOT_DISABLED) {
    telegramBot = new TelegramBot(cfg.TG_BOT_TOKEN, container.rateLimiter);
    registerHandlers(telegramBot.bot, {
      ingest: container.ingestMessageUseCase,
      createTtn: container.createTtnUseCase,
      createTtnForOrder: container.createTtnForOrder,
      draftRepo: container.draftRepo,
      np: container.np,
      orderChats: [...cfg.ORDER_NOTIFY_CHAT_IDS, ...cfg.ALLOWED_CHAT_IDS],
      adminIds: cfg.ADMIN_TG_IDS,
      customerChat: cfg.TG_CUSTOMER_CHAT ? container.handleIncoming : null,
      allowedChatIds: cfg.ALLOWED_CHAT_IDS,
      chats: container.telegramChats,
      content: container.content,
    });
    await telegramBot.start();
  }

  // ── NP status sync ─────────────────────────────────────────
  let syncTimer: NodeJS.Timeout | null = null;
  if (cfg.STATUS_SYNC_MINUTES > 0) {
    const tick = () =>
      container.syncOrderStatuses.execute().catch((e) => log.error({ err: String(e) }, "sync.failed"));
    syncTimer = setInterval(tick, cfg.STATUS_SYNC_MINUTES * 60_000);
    setTimeout(tick, 15_000); // перший прохід — невдовзі після старту
  }

  // ── Маркетинг: автопілот + знімок витрат на рекламу ───────
  let marketingTimer: NodeJS.Timeout | null = null;
  if (cfg.MARKETING_TICK_MINUTES > 0) {
    let lastSnapshot = 0;
    const tick = async () => {
      // Замок: якщо колись запуститься друга копія сервера, публікація не задвоїться.
      const locked = await container.redis.set("lock:marketing-tick", String(process.pid), "EX", 240, "NX").catch(() => null);
      if (!locked) return;
      try {
        await container.content.tick();
        if (Date.now() - lastSnapshot > 55 * 60_000) {
          lastSnapshot = Date.now();
          await container.ads.snapshot().catch((e) => log.warn({ err: String(e) }, "ads.snapshot_failed"));
        }
      } finally {
        await container.redis.del("lock:marketing-tick").catch(() => 0);
      }
    };
    marketingTimer = setInterval(() => void tick().catch((e) => log.error({ err: String(e) }, "marketing.tick_failed")), cfg.MARKETING_TICK_MINUTES * 60_000);
    setTimeout(() => void tick().catch(() => undefined), 30_000);
  }

  log.info("app.ready");

  // ── Graceful shutdown ──────────────────────────────────────
  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "app.shutdown.start");
    if (syncTimer) clearInterval(syncTimer);
    if (marketingTimer) clearInterval(marketingTimer);
    if (telegramBot) await telegramBot.stop().catch((e) => log.warn({ err: String(e) }, "shutdown.bot_stop_failed"));
    if (http) await http.close().catch((e) => log.warn({ err: String(e) }, "shutdown.http_failed"));
    await closePrisma().catch((e) => log.warn({ err: String(e) }, "shutdown.prisma_failed"));
    await closeRedis().catch((e) => log.warn({ err: String(e) }, "shutdown.redis_failed"));
    log.info("app.shutdown.done");
    setTimeout(() => process.exit(0), 100);
  }

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => log.error({ reason: String(reason) }, "process.unhandled_rejection"));
  process.on("uncaughtException", (err) => log.fatal({ err: err.stack }, "process.uncaught_exception"));
}

main().catch((e) => {
  log.fatal({ err: e instanceof Error ? e.stack : String(e) }, "app.crash");
  process.exit(1);
});
