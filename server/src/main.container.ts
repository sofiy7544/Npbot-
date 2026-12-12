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
  // Сповіщення працюють за наявності токена, навіть якщо сам бот (polling) вимкнено.
  const notifier: OrderNotifier =
    config.TG_BOT_TOKEN && config.ORDER_NOTIFY_CHAT_IDS.length
      ? new TelegramOrderNotifier(new Api(config.TG_BOT_TOKEN), config.ORDER_NOTIFY_CHAT_IDS, config.PUBLIC_URL.replace(/\/$/, ""))
      : noopNotifier;
  const orderService = new OrderService(prisma, notifier, config.ORDER_NUMBER_PREFIX);
  const createTtnForOrder = new CreateTtnForOrderUseCase(prisma, np, notifier, config);
  const syncOrderStatuses = new SyncOrderStatusesUseCase(prisma, np, notifier);

  // ── Етап 2: діалоги + ІІ-асистент ─────────────────────────
  const catalog = new Catalog({ url: config.CATALOG_URL || undefined, path: config.CATALOG_PATH || undefined });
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
      })
    : null;
  const handleIncoming = new HandleIncomingMessageUseCase({
    conversations: conversationService,
    notifier,
    agent: salesAgent,
    profileLookup: (channel, id) =>
      channel === "FACEBOOK" || channel === "INSTAGRAM" ? meta.fetchProfileName(channel, id) : Promise.resolve(null),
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
  } as const;
}
