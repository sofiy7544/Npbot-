/**
 * DI Container — single composition root. Wires all dependencies once.
 *
 * Why a manual container instead of inversify/tsyringe?
 *   - 30 lines vs 200KB of metadata reflection
 *   - Full type safety, no string keys
 *   - Easy to read top-to-bottom
 *   - Trivially mockable in tests (pass overrides)
 */
import { loadConfig } from "./shared/config.js";
import { getPrisma } from "./infrastructure/persistence/prisma.js";
import { getRedis } from "./infrastructure/redis/redis.js";
import { RedisRateLimiter } from "./infrastructure/redis/RedisRateLimiter.js";
import { PrismaUserRepo } from "./infrastructure/persistence/repositories/PrismaUserRepo.js";
import { PrismaDraftRepo } from "./infrastructure/persistence/repositories/PrismaDraftRepo.js";
import { PrismaShipmentRepo } from "./infrastructure/persistence/repositories/PrismaShipmentRepo.js";
import {
  PrismaAllowedChatRepo,
  PrismaAuditLogRepo,
  PrismaCustomerRepo,
  PrismaFailedRequestRepo,
  PrismaIncomingMessageRepo,
  PrismaNpCacheRepo,
} from "./infrastructure/persistence/repositories/index.js";
import { NovaPoshtaHttpClient } from "./infrastructure/nova-poshta/NovaPoshtaHttpClient.js";
import { NpRawFetcherHttp } from "./infrastructure/nova-poshta/NpRawFetcherHttp.js";
import { IngestMessageUseCase } from "./application/use-cases/IngestMessageUseCase.js";
import { CreateTtnUseCase } from "./application/use-cases/CreateTtnUseCase.js";
import { SyncNpWarehousesUseCase } from "./application/use-cases/SyncNpWarehousesUseCase.js";
import { OrderService } from "./application/use-cases/orders/OrderService.js";
import { CreateTtnForOrderUseCase } from "./application/use-cases/orders/CreateTtnForOrderUseCase.js";
import { SyncOrderStatusesUseCase } from "./application/use-cases/orders/SyncOrderStatusesUseCase.js";
import { noopNotifier, type OrderNotifier } from "./application/ports/notifier.js";
import { TelegramOrderNotifier } from "./infrastructure/telegram/TelegramOrderNotifier.js";
import { Api } from "grammy";
import { Catalog } from "./infrastructure/catalog/Catalog.js";
import { MetaGraphSender } from "./infrastructure/meta/MetaGraphSender.js";
import { RoutingChannelSender, TelegramCustomerSender } from "./infrastructure/channels/senders.js";
import { ConversationService } from "./application/use-cases/conversations/ConversationService.js";
import { SalesAgent } from "./application/use-cases/conversations/SalesAgent.js";
import { HandleIncomingMessageUseCase } from "./application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { anthropicLlm } from "./infrastructure/ai/AnthropicLlm.js";
import { ProductService } from "./application/use-cases/admin/ProductService.js";
import { SettingsService } from "./application/use-cases/admin/SettingsService.js";
import { TelegramChatService } from "./application/use-cases/admin/TelegramChatService.js";
import { StaffService } from "./application/use-cases/admin/StaffService.js";
import { DashboardService } from "./application/use-cases/admin/DashboardService.js";
import { MetaGraphClient } from "./infrastructure/meta/MetaGraphClient.js";
import { AdsService, type AdsCreds } from "./application/use-cases/marketing/AdsService.js";
import { PagesService } from "./application/use-cases/marketing/PagesService.js";
import { ContentGenerator } from "./application/use-cases/marketing/ContentGenerator.js";
import { ContentService } from "./application/use-cases/marketing/ContentService.js";
import { ContentPublisher } from "./infrastructure/meta/ContentPublisher.js";
import { MediaStore, makePhotoLoader } from "./infrastructure/media/ContentRenderer.js";
import { TelegramContentNotifier } from "./infrastructure/telegram/TelegramContentNotifier.js";
import { makeLogger } from "./shared/logger.js";

const log = makeLogger("container");

export type AppContainer = ReturnType<typeof buildContainer> extends Promise<infer T> ? T : never;

export async function buildContainer() {
  const config = loadConfig();
  const prisma = getPrisma();
  const redis = getRedis();

  // ── Repositories ──────────────────────────────────────────
  const userRepo = new PrismaUserRepo(prisma);
  const draftRepo = new PrismaDraftRepo(prisma);
  const shipmentRepo = new PrismaShipmentRepo(prisma);
  const customerRepo = new PrismaCustomerRepo(prisma);
  const chatRepo = new PrismaAllowedChatRepo(prisma);
  const msgRepo = new PrismaIncomingMessageRepo(prisma);
  const auditRepo = new PrismaAuditLogRepo(prisma);
  const failedRepo = new PrismaFailedRequestRepo(prisma);
  const npCacheRepo = new PrismaNpCacheRepo(prisma);

  // ── Adapters ──────────────────────────────────────────────
  const rateLimiter = new RedisRateLimiter(redis);
  const np = new NovaPoshtaHttpClient(config, npCacheRepo, failedRepo);
  const npRawFetcher = new NpRawFetcherHttp(config);

  // ── Use cases ─────────────────────────────────────────────
  const ingestMessageUseCase = new IngestMessageUseCase(userRepo, draftRepo, chatRepo, msgRepo);
  const createTtnUseCase = new CreateTtnUseCase(draftRepo, shipmentRepo, customerRepo, failedRepo, np);
  const syncWarehousesUseCase = new SyncNpWarehousesUseCase(prisma, npRawFetcher);

  // ── Orders / CRM ──────────────────────────────────────────
  // Telegram-групи: ORDER_NOTIFY_CHAT_IDS + групи, увімкнені в CRM → «Налаштування».
  // Сповіщення працюють за наявності токена, навіть якщо сам бот (polling) вимкнено.
  const tgApi = config.TG_BOT_TOKEN ? new Api(config.TG_BOT_TOKEN) : null;
  const telegramChats = new TelegramChatService(
    prisma,
    config.ORDER_NOTIFY_CHAT_IDS,
    tgApi ? async (chatId, text) => void (await tgApi.sendMessage(chatId, text)) : null,
  );
  const notifier: OrderNotifier = tgApi
    ? new TelegramOrderNotifier(tgApi, telegramChats, config.PUBLIC_URL.replace(/\/$/, ""))
    : noopNotifier;
  const orderService = new OrderService(prisma, notifier, config.ORDER_NUMBER_PREFIX);
  const createTtnForOrder = new CreateTtnForOrderUseCase(prisma, np, notifier, config);
  const syncOrderStatuses = new SyncOrderStatusesUseCase(prisma, np, notifier);

  // ── Етап 2: діалоги + ІІ-асистент ─────────────────────────
  // Етап 3: товари в базі (CRM → «Товари») — головне джерело каталогу; сайт/файл — запасне.
  // eslint-disable-next-line prefer-const
  let products: ProductService;
  const catalog = new Catalog({
    url: config.CATALOG_URL || undefined,
    path: config.CATALOG_PATH || undefined,
    db: () => products.catalogItems(),
  });
  products = new ProductService(prisma, () => catalog.load());
  const settings = new SettingsService(prisma);
  const staff = new StaffService(prisma, config.ADMIN_API_TOKEN);
  const dashboard = new DashboardService(prisma);

  /**
   * Перший запуск: порожня таблиця товарів → імпорт із сайту. Ніколи не кидає.
   * Сайт недоступний — повторює кожні 5 хв (до 12 разів); також є кнопка «Нові з сайту» в CRM.
   */
  const bootstrapCatalog = async (attempt = 1): Promise<void> => {
    let empty = false;
    try {
      if ((await prisma.product.count()) === 0) {
        const added = await products.seedIfEmpty(await catalog.fetchExternal());
        if (added) log.info({ added }, "products.bootstrap");
        empty = added === 0;
      }
    } catch (e) {
      log.warn({ err: String(e) }, "products.bootstrap_failed");
      empty = true;
    }
    await catalog.load();
    if (empty && attempt < 12) {
      setTimeout(() => void bootstrapCatalog(attempt + 1), 5 * 60_000).unref();
    }
  };
  const meta = new MetaGraphSender({
    pageAccessToken: config.META_PAGE_ACCESS_TOKEN,
    pageId: config.META_PAGE_ID,
    graphVersion: config.META_GRAPH_VERSION,
  });
  const channelSender = new RoutingChannelSender({
    FACEBOOK: meta,
    INSTAGRAM: meta,
    ...(config.TG_BOT_TOKEN ? { TELEGRAM: new TelegramCustomerSender(new Api(config.TG_BOT_TOKEN)) } : {}),
  });
  const conversationService = new ConversationService(prisma, channelSender);
  const salesAgent = config.ANTHROPIC_API_KEY
    ? new SalesAgent({
        llm: anthropicLlm(config.ANTHROPIC_API_KEY),
        model: config.AI_MODEL,
        effort: config.AI_EFFORT,
        maxIterations: config.AI_MAX_ITERATIONS,
        catalog,
        np,
        orders: orderService,
        conversations: conversationService,
        notifier,
        instructions: () => settings.get("ai.instructions"),
      })
    : null;
  const handleIncoming = new HandleIncomingMessageUseCase({
    conversations: conversationService,
    notifier,
    agent: salesAgent,
    profileLookup: (channel, id) =>
      channel === "FACEBOOK" || channel === "INSTAGRAM" ? meta.fetchProfileName(channel, id) : Promise.resolve(null),
    aiEnabled: () => settings.get("ai.enabled"),
    notifyEveryMessage: () => settings.get("notify.everyMessage"),
  });

  // ── Етап 4: маркетинг ─────────────────────────────────────
  // Облікові дані читаються через функції — щоб їх можна було змінити без перезапуску (етап 5).
  const graph = new MetaGraphClient(() => config.META_GRAPH_VERSION);
  const metaCreds = () => ({ pageToken: config.META_PAGE_ACCESS_TOKEN, pageId: config.META_PAGE_ID, igUserId: config.META_IG_USER_ID });
  const adsCreds = (): AdsCreds => {
    const token = config.META_ADS_TOKEN || config.META_PAGE_ACCESS_TOKEN;
    return config.META_AD_ACCOUNT_ID && token ? { accountId: config.META_AD_ACCOUNT_ID, token } : null;
  };
  const ads = new AdsService({ prisma, redis, graph, creds: adsCreds });
  const pages = new PagesService({
    graph,
    redis,
    creds: metaCreds,
    ads,
    webhookConfigured: () => Boolean(config.META_VERIFY_TOKEN && config.META_APP_SECRET),
  });
  const contentLlm = config.ANTHROPIC_API_KEY ? anthropicLlm(config.ANTHROPIC_API_KEY) : null;
  const media = new MediaStore(config.MEDIA_DIR);
  const content = new ContentService({
    prisma,
    settings,
    generator: new ContentGenerator(() => (contentLlm ? { create: contentLlm, model: config.AI_MODEL } : null)),
    publisher: new ContentPublisher(graph, metaCreds),
    media,
    loadPhoto: makePhotoLoader(() => siteBase(config)),
    publicUrl: () => config.PUBLIC_URL,
    notifier: new TelegramContentNotifier(() => tgApi, () => telegramChats.content(), () => config.PUBLIC_URL),
  });

  return {
    config,
    prisma,
    redis,
    rateLimiter,
    userRepo,
    draftRepo,
    shipmentRepo,
    customerRepo,
    chatRepo,
    msgRepo,
    auditRepo,
    failedRepo,
    npCacheRepo,
    np,
    npRawFetcher,
    ingestMessageUseCase,
    createTtnUseCase,
    syncWarehousesUseCase,
    notifier,
    orderService,
    createTtnForOrder,
    syncOrderStatuses,
    catalog,
    channelSender,
    conversationService,
    salesAgent,
    handleIncoming,
    products,
    settings,
    staff,
    dashboard,
    telegramChats,
    bootstrapCatalog,
    graph,
    ads,
    pages,
    content,
    media,
  } as const;
}

/** Адреса сайту, від якої рахуються відносні шляхи фото (img/…). */
export function siteBase(cfg: { CATALOG_URL: string; SITE_ORIGINS: readonly string[] }): string {
  try {
    if (cfg.CATALOG_URL) return new URL(".", cfg.CATALOG_URL).href;
    return cfg.SITE_ORIGINS[0] ? `${cfg.SITE_ORIGINS[0].replace(/\/$/, "")}/` : "";
  } catch {
    return "";
  }
}
