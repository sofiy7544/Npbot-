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
 *   - Threads (етап 7): коментарі під нашими постами (THREADS_POLL_MINUTES), подовження токена,
 *     етап 8: авто-відповіді під нашими постами (щохвилини, з рейками) і щотижневий звіт адмінам,
 *     «Threads-спостерігач» (пошук, чернетки, публікація з лімітами) і навчання — теж із замками.
 *
 * Separate process (optional): `npm run worker` — BullMQ jobs (draft sweeper, weekly NP warehouse sync).
 */
import { loadConfig } from "./shared/config.js";
import { log } from "./shared/logger.js";
import { patientConnect } from "./shared/net-patience.js";
import { buildContainer } from "./main.container.js";
import { TelegramBot } from "./infrastructure/telegram/TelegramBot.js";
import { registerHandlers } from "./presentation/bot/handlers.js";
import { closePrisma } from "./infrastructure/persistence/prisma.js";
import { dbWatchStep, dbWatchText, initialDbWatch } from "./application/use-cases/health/db-watch.js";
import { closeRedis } from "./infrastructure/redis/redis.js";
import { isMockMode } from "./infrastructure/nova-poshta/np-mock.js";
import { buildHttpServer, startHttpServer } from "./presentation/http/server.js";
import { aiState } from "./infrastructure/ai/provider.js";
import { BotSupervisor } from "./infrastructure/telegram/BotSupervisor.js";
import { installSendGuard, observeGate } from "./infrastructure/telegram/ChatModeGuard.js";
import { syncBotCommands } from "./presentation/bot/shop-commands.js";
import { miniAppUrl } from "./domain/miniapp.js";
import { LiveTokens } from "./presentation/http/live-routes.js";
import type { IntegrationKey } from "./infrastructure/config/RuntimeConfig.js";

async function main() {
  patientConnect();
  const cfg = loadConfig();
  log.info({
    nodeEnv: cfg.NODE_ENV,
    mode: isMockMode() ? "MOCK" : "PRODUCTION",
    // Етап 10: без ключа НП у продакшені довідники (міста, відділення) — справжні, без ключа; ТТН — не створюються.
    npLookups: isMockMode() ? (cfg.NODE_ENV === "production" ? "keyless-live" : "mock") : "live",
    bot: cfg.TG_BOT_DISABLED ? "disabled" : "enabled",
    crm: cfg.ADMIN_API_TOKEN ? "enabled" : "disabled (no ADMIN_API_TOKEN)",
    orderNotifyChats: cfg.ORDER_NOTIFY_CHAT_IDS.length,
    ai: aiState(cfg).label,
    meta: cfg.META_APP_SECRET ? (cfg.META_PAGE_ACCESS_TOKEN ? "live" : "webhook only (no page token → mock send)") : "disabled",
    tgCustomerChat: cfg.TG_CUSTOMER_CHAT,
  }, "app.starting");

  const container = await buildContainer();
  // Етап 6: провайдер ШІ з урахуванням значень із CRM (напр. «ai=openai gpt-5.5»).
  log.info({ ai: container.ai().label }, container.ai().label);
  // Каталог для ШІ-асистента: з бази (CRM → «Товари»); перший запуск — імпорт із сайту.
  // Не блокуємо старт, якщо сайт недоступний.
  void container.bootstrapCatalog();
  // Довідник НП у пам'ять через 5 с після старту — щоб перший клієнт не чекав на пошук міста/відділення.
  setTimeout(() => void container.npWarmup(), 5_000).unref();

  // ── HTTP (orders, NP lookups, CRM) ─────────────────────────
  const http = cfg.ADMIN_API_ENABLED
    ? await buildHttpServer({
        cfg,
        prisma: container.prisma,
        redis: container.redis,
        np: container.np,
        orders: container.orderService,
        payLink: container.monoPaymentLink,
        payLinkFailed: container.payLinkFailed,
        siteOrderKey: container.siteOrderKey,
        createTtn: container.createTtnForOrder,
        deleteTtn: container.deleteTtnForOrder,
        ttnApproval: container.ttnApproval,
        sync: container.syncOrderStatuses,
        conversations: container.conversationService,
        incoming: container.handleIncoming,
        admin: {
          products: container.products,
          settings: container.settings,
          staff: container.staff,
          dashboard: container.dashboard,
          telegramChats: container.telegramChats,
          observed: container.observed,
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
          aiLive: () => Boolean(container.ai().provider),
          threadsLive: () => container.threads.connected,
        },
        threads: { service: container.threads, observer: container.threadsObserver, settings: container.settings, auto: container.threadsAuto, links: container.threadsLinks, content: container.content },
        // Етап 9: склад, інвентаризація, аналітика.
        warehouse: {
          stock: container.stock,
          inventory: container.inventory,
          reach: container.adminReach,
          settings: container.settings,
          chats: container.telegramChats,
          adminIds: () => cfg.ADMIN_TG_IDS,
          botUsername: () => container.botControl.state().username || cfg.TG_BOT_USERNAME,
        },
        analytics: container.analytics,
        finance: container.finance,
        purchases: container.purchases,
        social: container.social,
        socialBrowser: container.socialBrowser,
        // Етап 10: реквізити ФОП, клієнти, медіатека, лист очікування.
        stage10: {
          prisma: container.prisma,
          requisites: container.requisites,
          monoAcquiring: container.monoAcquiring,
          monoStatement: container.monoStatement,
          clients: container.clients,
          media: container.mediaLibrary,
          waitlist: container.waitlist,
          conversations: container.conversationService,
        },
        // Еквайринг Mono: вебхук статусу оплати.
        mono: container.monoWebhook,
        // Етап 12: магазин усередині Telegram (Mini App /tg/).
        miniapp: {
          service: container.miniApp,
          botToken: () => container.config.TG_BOT_TOKEN,
          waitlist: container.waitlist,
          siteBase: () => `${container.config.SITE_URL.replace(/\/$/, "")}/`,
        },
        stage5: {
          integration: {
            prisma: container.prisma,
            runtime: container.runtime,
            integrations: container.integrations,
            meta: container.metaConnect,
            site: container.site,
            bus: container.bus,
            graph: container.graph,
            threads: container.threads,
          },
          live: { bus: container.bus, status: container.liveStatus },
          tokens: new LiveTokens(),
        },
      })
    : null;
  if (http) await startHttpServer(http, cfg.ADMIN_API_HOST, cfg.PORT ?? cfg.ADMIN_API_PORT);

  // ── Telegram bot ───────────────────────────────────────────
  // Етап 5: токен можна змінити з CRM → супервізор перезапускає polling (завжди рівно один бот).
  const supervisor = new BotSupervisor(
    (token) => {
      const chats = container.telegramChats;
      const b = new TelegramBot(
        token,
        container.rateLimiter,
        observeGate({
          policy: chats,
          store: container.observed,
          onMigrate: (from, to) => chats.migrated(from, to),
          onObserved: (chat, kind) =>
            container.bus.emitEvent({
              node: "tggroups",
              kind: "observe",
              text: `Спостереження: ${kind.includes("channel") ? "пост" : "повідомлення"}${chat.title ? ` · ${chat.title}` : ""}`,
              path: ["tggroups", "api", "postgres"],
            }),
        }),
      );
      // Відповіді на команди, кнопки, розбір замовлень — та сама сторожа режимів, що й у сповіщень.
      installSendGuard(b.bot.api, chats);
      // «Схема»: кожне повідомлення боту — подія (особисті → бот, групи → Telegram-групи).
      b.bot.use(async (ctx, next) => {
        if (ctx.message || ctx.callbackQuery) {
          const group = ctx.chat && ctx.chat.type !== "private";
          container.bus.emitEvent({
            node: group ? "tggroups" : "tgbot",
            kind: ctx.callbackQuery ? "button" : "message",
            text: ctx.callbackQuery ? "Натиснули кнопку" : group ? "Повідомлення в групі" : "Повідомлення боту",
            path: group ? ["tggroups", "api"] : ["tgbot", "api"],
          });
        }
        await next();
      });
      registerHandlers(b.bot, {
        ingest: container.ingestMessageUseCase,
        createTtn: container.createTtnUseCase,
        createTtnForOrder: container.createTtnForOrder,
        ttnApproval: container.ttnApproval,
        draftRepo: container.draftRepo,
        np: container.np,
        orderChats: [...cfg.ORDER_NOTIFY_CHAT_IDS, ...cfg.ALLOWED_CHAT_IDS],
        adminIds: cfg.ADMIN_TG_IDS,
        customerChat: cfg.TG_CUSTOMER_CHAT ? container.handleIncoming : null,
        allowedChatIds: cfg.ALLOWED_CHAT_IDS,
        chats: container.telegramChats,
        content: container.content,
        tasks: container.dailyTasks,
        shop: { queries: container.shopQueries, siteUrl: () => cfg.SITE_URL, shopUrl: () => miniAppUrl(container.config.PUBLIC_URL) },
        threads: container.threadsBot,
        inventory: container.inventory,
        waitlist: container.waitlist,
        customerOrders: container.customerOrders,
      });
      return b;
    },
    () => (cfg.TG_BOT_DISABLED ? "" : cfg.TG_BOT_TOKEN),
    async (b) => {
      // Етап 9: кожна область команд — окремо; адмін, що ще не натиснув Start («chat not found»),
      // не зупиняє решту налаштування — лише один запис у журнал і підказка в CRM.
      const n = await syncBotCommands(b.bot.api, cfg.ADMIN_TG_IDS, {
        onUnreachable: (id, reason) => void container.adminReach.unreachable(id, reason, "commands"),
        onReachable: (id) => void container.adminReach.reachable(id),
        // Етап 12: кнопка меню «🛍 Магазин» поруч із полем вводу → Mini App (лише https PUBLIC_URL).
        menuUrl: miniAppUrl(container.config.PUBLIC_URL),
      });
      log.info({ scopes: n }, "tg.commands_synced");
    },
  );
  container.botControl.state = () => supervisor.state();
  container.botControl.sync = () => supervisor.sync();
  container.runtime.on("change", (keys: IntegrationKey[]) => {
    if (keys.includes("TG_BOT_TOKEN")) void supervisor.sync();
  });
  // Робочі чати магазину (Posta, Чеки, ПОСТАВКИ) — у режимі «Спостереження», якщо запису ще немає.
  await container.telegramChats.ensureDefaults().catch((e) => log.warn({ err: String(e) }, "tg.chats.ensure_failed"));
  // Не чекаємо на бота: 28.12.2026 без зв'язку з Telegram запуск зупинився тут на 9 годин, і не працювало
  // все нижче — автопілот, звірка оплат, статуси НП, нагадування. Повтори й помилку веде супервізор.
  void supervisor.sync().catch((e) => log.error({ err: String(e) }, "tg.sync_failed"));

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

  // ── Етап 7: Threads ───────────────────────────────────────
  // Коментарі під нашими постами — кожні THREADS_POLL_MINUTES; токен — перевірка подовження раз на 6 год;
  // «спостерігач» — кожні 5 хв (пошук раз на threadsObs.everyMin, публікація з лімітами), навчання — щогодини.
  const threadsTimers: NodeJS.Timeout[] = [];
  const withLock = async (name: string, ttl: number, fn: () => Promise<unknown>) => {
    const locked = await container.redis.set(`lock:${name}`, String(process.pid), "EX", ttl, "NX").catch(() => null);
    if (!locked) return;
    try {
      await fn();
    } catch (e) {
      log.warn({ err: String(e), job: name }, "threads.job_failed");
    } finally {
      await container.redis.del(`lock:${name}`).catch(() => 0);
    }
  };
  // Токен Threads відхилено (190) або доступ до API заблоковано → задачі мовчать до нового підключення
  // (один запис threads.paused + одне повідомлення адмінам), а не стукають у Meta кожні кілька хвилин.
  const threadsJob = (name: string, ttl: number, fn: () => Promise<unknown>) => withLock(name, ttl, () => container.threads.guard(fn));
  if (cfg.THREADS_POLL_MINUTES > 0) {
    const poll = () => void threadsJob("threads-replies", 600, () => container.threads.pollReplies());
    threadsTimers.push(setInterval(poll, cfg.THREADS_POLL_MINUTES * 60_000));
    const refresh = () => void threadsJob("threads-refresh", 300, () => container.threads.refreshIfDue());
    threadsTimers.push(setInterval(refresh, 6 * 3_600_000));
    setTimeout(refresh, 60_000).unref();
    const observe = () => void threadsJob("threads-observer", 290, () => container.threadsObserver.tick());
    threadsTimers.push(setInterval(observe, 5 * 60_000));
    const learn = () =>
      void threadsJob("threads-learn", 1800, async () => {
        await container.threadsObserver.hourly();
        // Етап 8: щотижневий звіт адмінам (понеділок ≥ 10:00 за Києвом, один раз).
        await container.threadsLinks.weeklyIfDue();
      });
    threadsTimers.push(setInterval(learn, 60 * 60_000));
    // Етап 8: авто-відповіді під нашими постами — одна за прохід, ≥ 60 с + пауза (рейки — у ThreadsAutoReply).
    const autoReply = () => void threadsJob("threads-auto", 55, () => container.threadsAuto.processDue());
    threadsTimers.push(setInterval(autoReply, 60_000));
  }

  // ── Етап 9: склад — щомісячна інвентаризація (1-го о 10:00 за Києвом, адмінам в особисті) ──
  let warehouseTimer: NodeJS.Timeout | null = null;
  if (cfg.WAREHOUSE_TICK_MINUTES > 0) {
    const tick = () =>
      void withLock("warehouse-monthly", 300, async () => {
        const r = await container.inventory.monthlyIfDue();
        if (r) log.info({ id: String(r.inventory.id), period: r.inventory.period, delivered: r.delivered.filter((x) => x.ok).length }, "inventory.monthly_sent");
      });
    warehouseTimer = setInterval(tick, cfg.WAREHOUSE_TICK_MINUTES * 60_000);
    setTimeout(tick, 45_000).unref();
  }

  // ── Етап 10: нагадування (раз, 10:00–21:00), лист очікування, сегменти клієнтів ──
  const stage10Timers: NodeJS.Timeout[] = [];
  {
    const followUp = () => void withLock("followup", 300, () => container.followUp.run());
    stage10Timers.push(setInterval(followUp, 10 * 60_000));
    const waiting = () => void withLock("manager-wait", 120, () => container.managerReminder.run());
    stage10Timers.push(setInterval(waiting, 5 * 60_000));
    setTimeout(waiting, 60_000).unref();
    // 26.12.2026: повідомлення, на які ШІ не встиг відповісти через перезапуск. Старий екземпляр за цей час уже зупинився.
    setTimeout(() => void withLock("resume-dialogs", 600, () => container.handleIncoming.resumePending()), 75_000).unref();
    const daily = () =>
      void withLock("daily-report", 120, async () => {
        await container.dailyReport.runIfDue();
      });
    stage10Timers.push(setInterval(daily, 10 * 60_000));
    // 29.12.2026: «Завдання дня» (11:00, раз на день) і нові коментарі під нашими постами Instagram (вдень).
    const tasks = () => void withLock("daily-tasks", 120, () => container.dailyTasks.tick());
    stage10Timers.push(setInterval(tasks, 10 * 60_000));
    const igComments = () => void withLock("ig-comments", 120, () => container.dailyTasks.checkComments());
    stage10Timers.push(setInterval(igComments, 20 * 60_000));
    setTimeout(igComments, 2 * 60_000).unref();
    const restock = () => void withLock("waitlist", 120, () => container.waitlist.checkRestock());
    stage10Timers.push(setInterval(restock, 15 * 60_000));
    const segments = () => void withLock("client-segments", 600, () => container.clients.recomputeStale());
    stage10Timers.push(setInterval(segments, 30 * 60_000));
    setTimeout(segments, 90_000).unref();
    // Аудит 19.12.2026: звірка оплат Mono — вебхук, що загубився під час рестарту / деплою, підхоплюємо за ≤ 10 хв.
    const monoReconcile = () => void withLock("mono-reconcile", 300, () => container.monoReconcile());
    stage10Timers.push(setInterval(monoReconcile, 10 * 60_000));
    setTimeout(monoReconcile, 2 * 60_000).unref();
    // 19.12.2026: виписка рахунку ФОП (monobank) — перекази за реквізитами. Без токена нічого не робить;
    // між запитами до банку ≥ 61 с (замок і пауза — у MonoStatementService, спільні з «Перевірити зараз» у CRM).
    const monoStatement = () => void container.monoStatement.tick().catch((e) => log.warn({ err: (e as { code?: string })?.code ?? (e as Error)?.name ?? "error" }, "mono_statement.tick_failed"));
    stage10Timers.push(setInterval(monoStatement, 5 * 60_000));
    setTimeout(monoStatement, 3 * 60_000).unref();
  }

  // ── Нагляд за базою: одне повідомлення адмінам, коли Postgres недоступна, і одне — коли повернулася ──
  let dbState = initialDbWatch();
  const dbProbe = async () => {
    let ok = true, error = "";
    try {
      await container.prisma.$queryRawUnsafe("SELECT 1");
    } catch (e) {
      ok = false;
      error = String(e).split("\n")[0];
    }
    const r = dbWatchStep(dbState, ok, Date.now(), error);
    dbState = r.state;
    if (!r.event) return;
    if (r.event.kind === "down") log.error({ err: error }, "db.down");
    else log.warn({ downMs: r.event.downMs }, "db.up");
    await container.adminNotifier.send(dbWatchText(r.event)).catch((e) => log.warn({ err: String(e) }, "db.alert_failed"));
  };
  const dbTimer = setInterval(() => void dbProbe(), 60_000);
  dbTimer.unref();

  log.info("app.ready");

  // ── Graceful shutdown ──────────────────────────────────────
  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "app.shutdown.start");
    if (syncTimer) clearInterval(syncTimer);
    if (marketingTimer) clearInterval(marketingTimer);
    for (const t of threadsTimers) clearInterval(t);
    if (warehouseTimer) clearInterval(warehouseTimer);
    for (const t of stage10Timers) clearInterval(t);
    clearInterval(dbTimer);
    await supervisor.stop().catch((e) => log.warn({ err: String(e) }, "shutdown.bot_stop_failed"));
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
