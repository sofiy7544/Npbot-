/**
 * DI Container — single composition root. Wires all dependencies once.
 *
 * Why a manual container instead of inversify/tsyringe?
 *   - 30 lines vs 200KB of metadata reflection
 *   - Full type safety, no string keys
 *   - Easy to read top-to-bottom
 *   - Trivially mockable in tests (pass overrides)
 */
import { envConfig, loadConfig, setConfigOverlay } from "./shared/config.js";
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
import { OrderService, type OrderStockHooks } from "./application/use-cases/orders/OrderService.js";
import { DeleteTtnForOrderUseCase } from "./application/use-cases/orders/DeleteTtnForOrderUseCase.js";
import { CreateTtnForOrderUseCase } from "./application/use-cases/orders/CreateTtnForOrderUseCase.js";
import { TtnApprovalService, type Button as TtnButton } from "./application/use-cases/orders/TtnApprovalService.js";
import { Prisma, type Order } from "@prisma/client";
import { paymentReceivedText, receiptText, suppliesArrivalText, ttnDoneText } from "./domain/group-posts.js";
import { isSiteCheckout } from "./domain/site-payment.js";
import { SyncOrderStatusesUseCase } from "./application/use-cases/orders/SyncOrderStatusesUseCase.js";
import type { OrderCards, OrderNotifier } from "./application/ports/notifier.js";
import { TelegramOrderNotifier } from "./infrastructure/telegram/TelegramOrderNotifier.js";
import { Api } from "grammy";
import { Catalog } from "./infrastructure/catalog/Catalog.js";
import { MetaGraphSender } from "./infrastructure/meta/MetaGraphSender.js";
import { RoutingChannelSender, TelegramCustomerSender } from "./infrastructure/channels/senders.js";
import { ConversationService } from "./application/use-cases/conversations/ConversationService.js";
import { SalesAgent } from "./application/use-cases/conversations/SalesAgent.js";
import { HandleIncomingMessageUseCase } from "./application/use-cases/conversations/HandleIncomingMessageUseCase.js";
import { AnthropicClient, anthropicCreate } from "./infrastructure/ai/AnthropicClient.js";
import { OpenAIClient } from "./infrastructure/ai/OpenAIClient.js";
import { aiState } from "./infrastructure/ai/provider.js";
import type { LlmClient } from "./application/ports/llm.js";
import { ProductService } from "./application/use-cases/admin/ProductService.js";
import { channelOn } from "./domain/dialog-channels.js";
import { SettingsService } from "./application/use-cases/admin/SettingsService.js";
import { TelegramChatService } from "./application/use-cases/admin/TelegramChatService.js";
import { installSendGuard, ObservedMessageStore } from "./infrastructure/telegram/ChatModeGuard.js";
import { StaffService, describeActor } from "./application/use-cases/admin/StaffService.js";
import { StockService } from "./application/use-cases/warehouse/StockService.js";
import { InventoryService } from "./application/use-cases/warehouse/InventoryService.js";
import { AnalyticsService } from "./application/use-cases/analytics/AnalyticsService.js";
import { FinanceService } from "./application/use-cases/finance/FinanceService.js";
import { PurchaseService } from "./application/use-cases/purchases/PurchaseService.js";
import { AdminReach } from "./infrastructure/telegram/AdminReach.js";
import { DashboardService } from "./application/use-cases/admin/DashboardService.js";
import { MetaGraphClient } from "./infrastructure/meta/MetaGraphClient.js";
import { recentInstagramMedia } from "./infrastructure/meta/instagram-media.js";
import { AdsService, type AdsCreds } from "./application/use-cases/marketing/AdsService.js";
import { PagesService } from "./application/use-cases/marketing/PagesService.js";
import { ContentGenerator } from "./application/use-cases/marketing/ContentGenerator.js";
import { DailyTasksService } from "./application/use-cases/marketing/DailyTasksService.js";
import { ContentService } from "./application/use-cases/marketing/ContentService.js";
import { ContentPublisher } from "./infrastructure/meta/ContentPublisher.js";
import { MediaStore, makePhotoLoader } from "./infrastructure/media/ContentRenderer.js";
import { TelegramContentNotifier } from "./infrastructure/telegram/TelegramContentNotifier.js";
import { TelegramTasksNotifier } from "./infrastructure/telegram/TelegramTasksNotifier.js";
import { makeLogger } from "./shared/logger.js";
import { SecretBox } from "./infrastructure/security/SecretBox.js";
import { RuntimeConfig, type IntegrationKey } from "./infrastructure/config/RuntimeConfig.js";
import { setNpKeyResolver } from "./infrastructure/nova-poshta/np-mock.js";
import { LiveBus, tap, type NodeId } from "./infrastructure/live/LiveBus.js";
import { MetaConnect } from "./application/use-cases/integrations/MetaConnect.js";
import { IntegrationService } from "./application/use-cases/integrations/IntegrationService.js";
import { SocialService } from "./application/use-cases/social/SocialService.js";
import { SocialBrowserService } from "./application/use-cases/social/SocialBrowserService.js";
import { SiteService } from "./application/use-cases/site/SiteService.js";
import { ShopBotQueries } from "./application/use-cases/bot/ShopBotQueries.js";
import { CustomerOrders } from "./application/use-cases/bot/CustomerOrders.js";
import type { BotState } from "./infrastructure/telegram/BotSupervisor.js";
import type { NodeStatus } from "./presentation/http/live-routes.js";
import type { NovaPoshtaClient } from "./application/ports/nova-poshta.js";
import { ThreadsClient } from "./infrastructure/threads/ThreadsClient.js";
import { ThreadsSender, ThreadsService } from "./application/use-cases/threads/ThreadsService.js";
import { ThreadsObserver } from "./application/use-cases/threads/ThreadsObserver.js";
import { ThreadsAutoReply } from "./application/use-cases/threads/ThreadsAutoReply.js";
import { ThreadsLinks } from "./application/use-cases/threads/ThreadsLinks.js";
import { memoryPrompt } from "./application/use-cases/threads/memory.js";
import { TelegramAdminNotifier } from "./infrastructure/telegram/TelegramAdminNotifier.js";
import { TelegramThreadsNotifier, askEdit, editKey } from "./infrastructure/telegram/TelegramThreadsNotifier.js";
import { RequisitesService } from "./application/use-cases/admin/RequisitesService.js";
import { MonoAcquiringService, reconcileMonoInvoices, type MonoInvoiceRecord } from "./application/use-cases/payments/MonoAcquiringService.js";
import { MonoStatementService } from "./application/use-cases/payments/MonoStatementService.js";
import type { CandidateOrder } from "./domain/bank-statement.js";
import { WaitlistService } from "./application/use-cases/waitlist/WaitlistService.js";
import { MediaLibrary } from "./application/use-cases/media/MediaLibrary.js";
import { ClientService } from "./application/use-cases/clients/ClientService.js";
import { DailyReportService } from "./application/use-cases/admin/DailyReportService.js";
import { FollowUpService } from "./application/use-cases/conversations/FollowUpService.js";
import { ManagerReminderService } from "./application/use-cases/conversations/ManagerReminderService.js";
import { isMockMode } from "./infrastructure/nova-poshta/np-mock.js";
import { MiniAppService } from "./application/use-cases/miniapp/MiniAppService.js";
import { CustomerOrderUpdates } from "./application/use-cases/orders/CustomerOrderUpdates.js";
import { amountDueNow, miniAppUrl } from "./domain/miniapp.js";
import { codOverchargeAfterPayment, goodsSum } from "./domain/incoming-payment.js";
import { THANK_YOU } from "./domain/sales-playbook.js";
import { esc } from "./shared/html.js";

const log = makeLogger("container");

export type AppContainer = ReturnType<typeof buildContainer> extends Promise<infer T> ? T : never;

export async function buildContainer() {
  const config = loadConfig();
  const prisma = getPrisma();
  const redis = getRedis();

  // ── Етап 5: значення інтеграцій із CRM (зашифровані) перекривають змінні середовища ──
  const secretBox = SecretBox.fromConfig(envConfig());
  const runtime = new RuntimeConfig(prisma, secretBox, envConfig());
  await runtime.load().catch((e) => log.warn({ err: String(e) }, "runtime_config.load_failed"));
  setConfigOverlay((k) => runtime.override(k));
  setNpKeyResolver(() => config.NP_API_KEY);
  if (secretBox.source !== "env") log.warn({ keyFile: secretBox.keyFile, source: secretBox.source }, "secrets.key_not_in_env");
  const bus = new LiveBus();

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
  const npRaw = new NovaPoshtaHttpClient(config, npCacheRepo, failedRepo);
  const npLabel: Record<string, string> = {
    findCity: "пошук міста",
    searchCities: "пошук міста",
    listWarehouses: "список відділень",
    findWarehouse: "пошук відділення",
    createTtn: "створення ТТН",
    trackTtn: "статус посилки",
    testConnection: "перевірка ключа",
  };
  const np: NovaPoshtaClient = tap(npRaw as NovaPoshtaClient, Object.keys(npLabel) as (keyof NovaPoshtaClient)[], (m, ok) =>
    bus.emitEvent({ node: "np", kind: m, text: `${npLabel[m]}${ok ? "" : " — помилка"}`, ok, path: ["api", "np"] }),
  );
  const npRawFetcher = new NpRawFetcherHttp(config);

  // ── Use cases ─────────────────────────────────────────────
  const ingestMessageUseCase = new IngestMessageUseCase(userRepo, draftRepo, chatRepo, msgRepo);
  const createTtnUseCase = new CreateTtnUseCase(draftRepo, shipmentRepo, customerRepo, failedRepo, np);
  const syncWarehousesUseCase = new SyncNpWarehousesUseCase(prisma, npRawFetcher);

  // ── Orders / CRM ──────────────────────────────────────────
  // Telegram-групи: ORDER_NOTIFY_CHAT_IDS + групи, увімкнені в CRM → «Налаштування».
  // Сповіщення працюють за наявності токена, навіть якщо сам бот (polling) вимкнено.
  // Етап 5: токен бота може змінитися з CRM — Api створюється під поточний токен.
  let apiMemo: { token: string; api: Api } | null = null;
  // Режими чатів: у групи/канали не в режимі ACTIVE (OBSERVE, OFF) жоден метод не пише — сторожа на Api.
  const tgApi = (): Api | null => {
    const t = config.TG_BOT_TOKEN;
    if (!t) return null;
    if (apiMemo?.token !== t) {
      const api = new Api(t);
      installSendGuard(api, telegramChats);
      apiMemo = { token: t, api };
    }
    return apiMemo.api;
  };
  const telegramChats: TelegramChatService = new TelegramChatService(
    prisma,
    config.ORDER_NOTIFY_CHAT_IDS,
    async (chatId, text) => {
      const api = tgApi();
      if (!api) throw new Error("Telegram-бот не підключений (CRM → Налаштування → Telegram-бот)");
      await api.sendMessage(chatId, text);
    },
    () => tgApi() !== null,
    config.ALLOWED_CHAT_IDS,
    config.ADMIN_TG_IDS,
  );
  const observed = new ObservedMessageStore(prisma);
  const SRC_NODE: Record<string, NodeId> = { SITE: "site", INSTAGRAM: "instagram", FACEBOOK: "facebook", THREADS: "threads", TIKTOK: "site", TELEGRAM: "tgbot", MANUAL: "crm" };
  const notifier: OrderNotifier = new TelegramOrderNotifier(tgApi, telegramChats, () => config.PUBLIC_URL, {
    load: async (id) => ((await prisma.setting.findUnique({ where: { key: `order.card:${id}` } }))?.value as OrderCards | undefined) ?? null,
    save: async (id, cards) => {
      const value = cards as unknown as Prisma.InputJsonValue;
      await prisma.setting.upsert({ where: { key: `order.card:${id}` }, create: { key: `order.card:${id}`, value, updatedBy: "system" }, update: { value } });
    },
  });
  // Події для «Схеми»: нове замовлення пробігає джерело → сервер → база → групи.
  const liveNotifier: OrderNotifier = {
    async orderCreated(order, opts) {
      const from = SRC_NODE[order.source] ?? "api";
      bus.emitEvent({ node: from, kind: "order", text: `Замовлення ${order.number} · ${order.total} ₴`, path: [from, "api", "postgres", "tggroups"] });
      bus.emitEvent({ node: "tggroups", kind: "order", text: `Картка ${order.number} у групах`, path: ["api", "tggroups"] });
      await notifier.orderCreated(order, opts);
    },
    async orderRevised(order, changes) {
      bus.emitEvent({ node: "tggroups", kind: "order_update", text: `${order.number}: змінено клієнтом`, path: ["api", "tggroups"] });
      await notifier.orderRevised?.(order, changes);
      await ttnApproval.refresh(order.id).catch((e) => log.warn({ orderId: String(order.id), err: String(e) }, "ttn.refresh_failed"));
    },
    async orderPaid(order) {
      await notifier.orderPaid?.(order);
    },
    async orderUpdate(order, text) {
      bus.emitEvent({ node: "tggroups", kind: "order_update", text: `${order.number}: оновлення`, path: ["api", "tggroups"] });
      await notifier.orderUpdate(order, text);
    },
    async conversationAlert(conv, text) {
      // 18.12.2026: канал вимкнено в «Діалогах» — менеджерам про нього не пишемо.
      if (!channelOn(await settings.get("dialogs.channels").catch(() => ["TELEGRAM"]), conv.channel)) return;
      bus.emitEvent({ node: "tggroups", kind: "dialog_alert", text: `Діалог #${conv.id} потребує менеджера`, path: ["api", "tggroups"] });
      await notifier.conversationAlert(conv, text);
    },
  };

  // Етап 8: адміни (особисті чати, ADMIN_TG_IDS) — «потрібен менеджер», звіти; етап 9 — склад. Групи — ніколи.
  // Етап 9: адмін ще не натиснув Start у боті → один запис у журнал і підказка в CRM (AdminReach).
  const adminReach = new AdminReach(prisma);
  const adminNotifier = new TelegramAdminNotifier(tgApi, () => config.ADMIN_TG_IDS, () => config.PUBLIC_URL, adminReach);

  // ── Етап 9: склад ─────────────────────────────────────────
  // eslint-disable-next-line prefer-const
  let staff: StaffService;
  // eslint-disable-next-line prefer-const
  let catalogReload: () => Promise<void> = async () => undefined;
  const actorName = async (actor: string) => describeActor(actor, await staff.names());
  const stock = new StockService({
    prisma,
    alerts: () => (adminNotifier.targets().length ? adminNotifier : null),
    onChanged: () => catalogReload(),
    describe: actorName,
  });

  // Етап 12: кожна зміна статусу (CRM, ТТН, Нова Пошта) — ще й повідомлення клієнту в Telegram (CustomerOrderUpdates).
  // eslint-disable-next-line prefer-const
  let customerUpdates: CustomerOrderUpdates | null = null;
  const orderHooks: OrderStockHooks = {
    orderCreated: (id, actor, opts) => stock.orderCreated(id, actor, opts),
    orderStatus: async (id, status, actor) => {
      await stock.orderStatus(id, status, actor);
      if (customerUpdates) void customerUpdates.onStatus(id, status).catch(() => undefined);
    },
  };
  const orderService = new OrderService(prisma, liveNotifier, config.ORDER_NUMBER_PREFIX, orderHooks);
  const createTtnForOrder = new CreateTtnForOrderUseCase(prisma, np, liveNotifier, config, orderHooks);
  const deleteTtnForOrder = new DeleteTtnForOrderUseCase(prisma, np, liveNotifier, orderHooks);
  const syncOrderStatuses = new SyncOrderStatusesUseCase(prisma, np, liveNotifier, orderHooks);

  // ── Етап 2: діалоги + ШІ-асистент ─────────────────────────
  // Етап 3: товари в базі (CRM → «Товари») — головне джерело каталогу; сайт/файл — запасне.
  // eslint-disable-next-line prefer-const
  let products: ProductService;
  const catalog = new Catalog({
    url: config.CATALOG_URL || undefined,
    path: config.CATALOG_PATH || undefined,
    db: () => products.catalogItems(),
  });
  // ── Етап 10: лист очікування — після будь-якої зміни товарів / залишків перевіряємо, що з'явилось ──
  const waitlist = new WaitlistService({
    prisma,
    // Лише особисті чати (id > 0) через Api зі сторожею режимів — у робочі групи не пише ніколи.
    sendTelegram: async (chatId, text) => {
      const api = tgApi();
      if (!api) throw new Error("Telegram-бот не підключений");
      if (chatId <= 0) throw new Error("Лише особисті чати");
      await api.sendMessage(chatId, text, { link_preview_options: { is_disabled: true } });
    },
    siteUrl: () => config.SITE_URL,
  });
  const afterCatalogChange = async () => {
    await catalog.load();
    void waitlist.checkRestock().catch((e) => log.warn({ err: String(e) }, "waitlist.check_failed"));
  };
  products = new ProductService(prisma, afterCatalogChange);
  catalogReload = afterCatalogChange;
  const settings = new SettingsService(prisma);
  // 18.12.2026: які канали працюють у «Діалогах» (CRM → Налаштування → Діалоги). Одне джерело для всіх сервісів.
  const dialogChannels = () => settings.get("dialogs.channels");
  // Етап 10: «Реквізити ФОП» — лише з CRM (шифруються SecretBox), ніколи з коду чи промпту.
  const requisites = new RequisitesService(prisma, secretBox);
  const monoAcquiring = new MonoAcquiringService(prisma, secretBox, {
    webhookUrl: () => (config.PUBLIC_URL ? `${config.PUBLIC_URL.replace(/\/$/, "")}/webhooks/mono-acquiring` : ""),
    redirectUrl: () => config.SITE_URL,
  });
  // Посилання на оплату Mono (Apple Pay/картка) з проставленою сумою — для бота, Mini App, сайту й CRM. null — не налаштовано.
  // Аудит 19.12.2026: invoiceId зберігаємо в подію замовлення pay_link — звірка (monoReconcile) знайде оплату,
  // якщо вебхук загубився (рестарт / деплой). actor — хто взяв посилання (CRM передає менеджера).
  const monoPaymentLink = async (o: { amountUah: number; reference: string; destination: string; actor?: string }): Promise<string | null> => {
    const inv = await monoAcquiring.createInvoice(o);
    if (!inv) return null;
    if (/^\d{1,18}$/.test(o.reference)) {
      await prisma.orderEvent
        .create({ data: { orderId: BigInt(o.reference), type: "pay_link", actor: o.actor ?? "mono:acquiring", payload: { amount: Math.round(o.amountUah), invoiceId: inv.invoiceId } } })
        .catch((e) => log.warn({ orderId: o.reference, err: String(e) }, "mono.invoice_event_failed"));
    }
    return inv.pageUrl;
  };
  const mediaLibrary = new MediaLibrary({ prisma, signKey: config.ADMIN_API_TOKEN || secretBox.keyId });
  const clients = new ClientService(prisma);
  staff = new StaffService(prisma, config.ADMIN_API_TOKEN, { maxAttempts: config.LOGIN_MAX_ATTEMPTS, lockMinutes: config.LOGIN_LOCK_MINUTES });
  const dashboard = new DashboardService(prisma, dialogChannels);
  const inventory = new InventoryService({
    prisma,
    stock,
    dm: () => adminNotifier,
    // Група ПОСТАВКИ — лише через Api зі сторожею режимів: чат не в ACTIVE → відмова ще до мережі.
    sendGroup: async (chatId, text) => {
      const api = tgApi();
      if (!api) throw new Error("Telegram-бот не підключений");
      await api.sendMessage(chatId, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    },
    chatMode: (chatId) => telegramChats.modeOf(chatId),
    suppliesOption: () => settings.get("inventory.suppliesGroup"),
    publicUrl: () => config.PUBLIC_URL,
    describe: actorName,
  });

  // Робочі групи: Posta (ТТН з підтвердженням), Чеки, ПОСТАВКИ — лише коли власник увімкнув їм режим ACTIVE.
  // Правило власника (18.12.2026): кожна створена ТТН — у Posta. Posta не «Активний» → адмінам у приват, щоб номер не загубився.
  createTtnForOrder.onCreated = async (orderId, ttn, actor) => {
    const o = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!o) return;
    const view = {
      number: o.number, firstName: o.firstName, lastName: o.lastName, phone: o.phone, cityName: o.cityName, deliveryType: o.deliveryType,
      warehouseNumber: o.warehouseNumber, warehouseText: o.warehouseText, courierAddress: o.courierAddress, paymentType: o.paymentType,
      isPaid: o.isPaid, total: o.total, shippingCost: o.shippingCost, prepaidAmount: o.prepaidAmount,
      items: o.items.map((it) => ({ name: it.name, color: it.color, qty: it.qty })),
    };
    const html = ttnDoneText(view, ttn, (await actorName(actor).catch(() => null)) ?? actor);
    const chatId = await telegramChats.purposeChat("shipping");
    const api = tgApi();
    if (chatId != null && api) {
      try {
        const m = await api.sendMessage(chatId, html, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
        await prisma.orderEvent.create({ data: { orderId, type: "ttn_posted", actor: "system", payload: { chatId, messageId: m.message_id, ttn } } });
        return;
      } catch (e) {
        // Рев'ю 18.12.2026: Posta не прийняла (ліміт, права бота) — номер не губимо, шлемо адмінам.
        log.warn({ orderId: String(orderId), err: String(e) }, "ttn.posta_send_failed");
        await adminNotifier.send(`⚠️ Posta не прийняла повідомлення — ТТН надсилаю сюди.\n\n${html}`).catch(() => 0);
        return;
      }
    }
    await adminNotifier.send(`⚠️ Posta не в режимі «Активний» — ТТН надсилаю сюди.\n\n${html}`).catch(() => 0);
  };
  const kb = (buttons: TtnButton[]) => ({ inline_keyboard: buttons.length ? [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] : [] });
  const ttnApproval = new TtnApprovalService({
    prisma,
    createTtn: createTtnForOrder,
    postaChat: () => telegramChats.purposeChat("shipping"),
    enabled: () => settings.get("ttn.confirmInPosta"),
    post: async (chatId, html, buttons) => {
      const api = tgApi();
      if (!api) throw new Error("Telegram-бот не підключений");
      const m = await api.sendMessage(chatId, html, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: kb(buttons) });
      return m.message_id;
    },
    edit: async (chatId, messageId, html, buttons) => {
      const api = tgApi();
      if (!api) throw new Error("Telegram-бот не підключений");
      await api.editMessageText(chatId, messageId, html, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: kb(buttons) });
    },
    describe: actorName,
  });
  const crmLink = () => (config.PUBLIC_URL ? `${config.PUBLIC_URL.replace(/\/+$/, "")}/crm` : null);
  const receiptGroup = async (p: { orderId: bigint | null; title: string | null; channel: string; source: { chatId: number; messageId: number } | null }): Promise<boolean> => {
    const chatId = await telegramChats.purposeChat("payments");
    const api = tgApi();
    if (chatId == null || !api) return false;
    const o = p.orderId
      ? await prisma.order.findUnique({ where: { id: p.orderId }, select: { number: true, total: true, paymentType: true, prepayRequired: true, prepaidAmount: true, firstName: true, lastName: true } })
      : null;
    const dueNow = o ? (o.paymentType === "COD" ? Math.max(o.prepayRequired, 0) || null : o.total) : null;
    const customer = o ? `${o.lastName} ${o.firstName}`.trim() || p.title : p.title;
    await api.sendMessage(chatId, receiptText({ number: o?.number ?? null, customer, channel: p.channel, total: o?.total ?? null, dueNow, paymentType: o?.paymentType ?? null, crmUrl: crmLink() }, Boolean(p.source)), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    if (p.source) await api.copyMessage(chatId, p.source.chatId, p.source.messageId).catch((e) => log.warn({ err: String(e) }, "receipt.copy_failed"));
    return true;
  };
  // 18.12.2026 (власник): кожна отримана оплата — у «Чеки» та в групи з галочкою «Оплати» (напр. «Платежі ФОП»).
  const paymentPost = async (o: Order, actor: string): Promise<number> => {
    const api = tgApi();
    if (!api) return 0;
    const chats = [...new Set([...(await telegramChats.purposeChats("payments")), ...(await telegramChats.purposeChats("payments_log"))])];
    if (!chats.length) return 0;
    const text = paymentReceivedText({
      at: new Date(), number: o.number, customer: `${o.lastName} ${o.firstName}`.trim() || null,
      channel: isSiteCheckout(o.externalId) ? "SITE" : o.source, paymentType: o.paymentType, total: o.total, shippingCost: o.shippingCost,
      prepaidAmount: o.prepaidAmount, isPaid: o.isPaid, actor, crmUrl: crmLink() ? `${crmLink()}#order-${o.id}` : null,
    });
    let sent = 0;
    for (const chatId of chats) {
      await api.sendMessage(chatId, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).then(() => sent++).catch((e) => log.warn({ err: String(e) }, "payment_post.failed"));
    }
    return sent;
  };
  const announceArrival = async (a: { no: string; supplier: string | null; lines: Array<{ productId: bigint; sku: string; qty: number }>; by: string | null }) => {
    const chatId = await telegramChats.purposeChat("supplies");
    const api = tgApi();
    if (chatId == null || !api) return;
    const products = await prisma.product.findMany({ where: { id: { in: a.lines.map((l) => l.productId) } }, select: { id: true, name: true, color: true, stockQty: true } });
    const byId = new Map(products.map((x) => [String(x.id), x]));
    const lines = a.lines.map((l) => {
      const p = byId.get(String(l.productId));
      return { name: p ? [p.name, p.color].filter(Boolean).join(" · ") : l.sku, sku: l.sku, qty: l.qty, stockAfter: p?.stockQty ?? null };
    });
    await api.sendMessage(chatId, suppliesArrivalText({ no: a.no, supplier: a.supplier, lines, by: a.by }), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  };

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
  const meta = new MetaGraphSender(() => ({
    pageAccessToken: config.META_PAGE_ACCESS_TOKEN,
    pageId: config.META_PAGE_ID,
    graphVersion: config.META_GRAPH_VERSION,
  }));
  // Етап 7: Threads — відповіді на коментарі (лише менеджер; див. ConversationService).
  // eslint-disable-next-line prefer-const
  let threads: ThreadsService;
  const channelSender = new RoutingChannelSender({
    FACEBOOK: meta,
    INSTAGRAM: meta,
    TELEGRAM: new TelegramCustomerSender(tgApi, () => miniAppUrl(config.PUBLIC_URL)),
    THREADS: new ThreadsSender(() => threads ?? null),
  });
  // Етап 8: авто-відповіді під нашими постами Threads — вузький виняток (ThreadsAutoReply.check).
  // eslint-disable-next-line prefer-const
  let threadsAuto: ThreadsAutoReply;
  const conversationService = new ConversationService(prisma, channelSender, () => threadsAuto ?? null, dialogChannels);
  customerUpdates = new CustomerOrderUpdates({ prisma, conversations: conversationService, realTtn: () => !isMockMode() });
  // Етап 6: провайдер ШІ (GPT або Claude) обирається в CRM або AI_PROVIDER; ключ і модель можуть
  // змінитися без перезапуску — клієнт створюється під поточні значення.
  const ai = () => aiState(config);
  let llmMemo: { sig: string; client: LlmClient } | null = null;
  const currentClient = (): LlmClient | null => {
    const s = ai();
    if (!s.provider) return null;
    const sig = `${s.provider}:${s.key}`;
    if (llmMemo?.sig !== sig) {
      llmMemo = {
        sig,
        client: s.provider === "openai" ? new OpenAIClient({ apiKey: s.key, timeoutMs: 90_000, maxRetries: 3 }) : new AnthropicClient(anthropicCreate(s.key)),
      };
    }
    return llmMemo.client;
  };
  const AI_NAME = { openai: "GPT", anthropic: "Claude" } as const;
  const liveLlm: LlmClient = {
    get provider() {
      return ai().chosen;
    },
    async chat(req) {
      const client = currentClient();
      if (!client) throw new Error("ШІ не підключений (CRM → Налаштування → ШІ)");
      const name = AI_NAME[client.provider];
      try {
        const r = await client.chat(req);
        bus.emitEvent({ node: "ai", kind: "reply", text: `${name} відповів`, path: ["api", "ai"] });
        return r;
      } catch (e) {
        bus.emitEvent({ node: "ai", kind: "error", text: `Помилка ${name}`, ok: false, path: ["api", "ai"] });
        throw e;
      }
    },
  };
  /**
   * Підпис міток замовлень із сайту — токеном бота (довгий випадковий ключ; так само Telegram підписує initData).
   * НЕ паролем власника: мітку бачить покупець, і короткий пароль за нею можна було б підібрати офлайн.
   */
  const siteOrderKey = () => config.TG_BOT_TOKEN ?? "";
  /** 26.12.2026: покупець із сайту лишився без посилання на оплату — адмінам в особисті (один раз на замовлення). */
  const payLinkFailed = async (o: { id: bigint; number: string }, due: number): Promise<void> => {
    const seen = await prisma.orderEvent.findFirst({ where: { orderId: o.id, type: "warning", payload: { path: ["kind"], equals: "pay_link_failed" } }, select: { id: true } });
    if (seen) return;
    await prisma.orderEvent.create({ data: { orderId: o.id, type: "warning", actor: "mono:acquiring", payload: { kind: "pay_link_failed", due } } });
    const link = crmLink();
    await adminNotifier.send(
      `⚠️ <b>Покупець із сайту не отримав посилання на оплату</b> · замовлення ${esc(o.number)} · ${due} грн\nMono не відповів або токен не діє. Відкрийте замовлення в CRM → «💳 Посилання на оплату» і надішліть клієнту. Якщо не створюється — CRM → Налаштування → «Швидка оплата (еквайринг Mono)» → «Перевірити».${link ? `\n${link}#order-${o.id}` : ""}`,
    );
  };
  // 18.12.2026: «Мої замовлення» + самостійне скасування неоплаченого замовлення в Telegram-боті.
  const isMetaDm = (ch: string) => ch === "INSTAGRAM" || ch === "FACEBOOK";
  const customerOrders = new CustomerOrders({
    prisma,
    orders: orderService,
    conversations: conversationService,
    admins: () => (adminNotifier.targets().length ? adminNotifier : null),
    siteOrderKey,
  });
  const salesAgent = new SalesAgent({
    llm: liveLlm,
    get model() {
      return ai().model;
    },
    get effort() {
      return config.AI_EFFORT;
    },
    maxIterations: config.AI_MAX_ITERATIONS,
    catalog,
    np,
    orders: orderService,
    conversations: conversationService,
    notifier: liveNotifier,
    instructions: () => settings.get("ai.instructions"),
    // Етап 10
    requisites: () => requisites.get(),
    paymentLink: monoPaymentLink,
    admins: adminNotifier,
    waitlist: { subscribe: (v) => waitlist.subscribeConversation(v) },
    photos: (skus) => productPhotos(skus),
    customerOrders,
    disclose: isMetaDm,
  });
  /** Фото для send_photos: фото товару з сайту + до 2 фото з медіатеки з тегом-артикулом (лише схвалені). */
  const productPhotos = async (skus: string[]): Promise<string[]> => {
    const rows = await prisma.product.findMany({ where: { sku: { in: skus } }, select: { sku: true, imageUrl: true } });
    const base = siteBase(config);
    const out: string[] = [];
    for (const sku of skus) {
      const p = rows.find((r) => r.sku === sku);
      if (p?.imageUrl) {
        try {
          out.push(/^https?:\/\//.test(p.imageUrl) ? p.imageUrl : new URL(p.imageUrl.replace(/^\/+/, ""), base || config.SITE_URL + "/").href);
        } catch {
          /* немає адреси сайту */
        }
      }
    }
    const pub = config.PUBLIC_URL.replace(/\/$/, "");
    if (/^https:\/\//.test(pub)) {
      const lib = await prisma.mediaItem.findMany({
        where: { tags: { hasSome: skus.map((s) => s.toLowerCase()) }, OR: [{ site: true }, { autopilot: true }] },
        select: { id: true },
        orderBy: { id: "desc" },
        take: 2,
      });
      for (const m of lib) out.push(`${pub}/media/lib/${m.id}.jpg`);
    }
    return out.filter((u) => /^https:\/\//.test(u)).slice(0, 6);
  };
  const CH_NODE: Record<string, NodeId> = { INSTAGRAM: "instagram", FACEBOOK: "facebook", TELEGRAM: "tgbot", THREADS: "threads" };
  const handleIncomingRaw = new HandleIncomingMessageUseCase({
    conversations: conversationService,
    notifier: liveNotifier,
    agent: () => (ai().provider ? salesAgent : null),
    profileLookup: (channel, id) =>
      channel === "FACEBOOK" || channel === "INSTAGRAM" ? meta.fetchProfileName(channel, id) : Promise.resolve(null),
    // 27.12.2026: Instagram / Facebook — одна відповідь на кілька коротких повідомлень поспіль.
    quietMs: (ch) => (isMetaDm(ch) ? 5_000 : 0),
    aiEnabled: () => settings.get("ai.enabled"),
    notifyEveryMessage: () => settings.get("notify.everyMessage"),
    // Етап 10: чек після реквізитів → «чек отримано — перевірити» (без автопідтвердження), адмінам в особисті.
    orders: orderService,
    admins: adminNotifier,
    receiptGroup,
  });
  // Етап 10: менеджер підтвердив оплату → подяка клієнту в той самий діалог (шаблон магазину).
  orderService.onPaymentConfirmed = async (order, actor) => {
    await paymentPost(order, actor).catch(() => 0);
    // 27.12.2026 (власник): оплату видно — картка замовлення оновлюється, запит ТТН сам іде в Posta (накладна — після ✅).
    const paid = await prisma.order.findUnique({ where: { id: order.id }, include: { items: true } }).catch(() => null);
    if (paid) await liveNotifier.orderPaid?.(paid).catch((e) => log.warn({ orderId: String(order.id), err: String(e) }, "order_card.paid_failed"));
    await ttnApproval.requestAfterPayment(order.id).catch((e) => log.warn({ orderId: String(order.id), err: String(e) }, "ttn.auto_request_failed"));
    if (!order.conversationId) return;
    const conv = await conversationService.getConversation(order.conversationId);
    if (!conv || conv.channel === "THREADS" || conv.optOut) return;
    await conversationService.sendToCustomer(conv, "ai", THANK_YOU, { thankYou: true, orderId: String(order.id) });
  };
  // Етап 10: одне нагадування через ~24 год (Telegram, 10:00–21:00, «стоп» — більше не пишемо).
  const dailyReport = new DailyReportService({
    prisma,
    dm: () => (adminNotifier.targets().length ? adminNotifier : null),
    enabled: () => settings.get("report.daily"),
    publicUrl: () => config.PUBLIC_URL,
    dialogChannels,
  });
  const followUp = new FollowUpService({
    prisma,
    send: async (conv, author, text, meta) => ({ ok: (await conversationService.sendToCustomer(conv, author, text, meta)).ok }),
    enabled: async () => (await settings.get("followup.enabled")) && (await settings.get("ai.enabled")),
    channelEnabled: (ch) => conversationService.channelEnabled(ch),
  });
  // 26.12.2026: покупець чекає менеджера — нагадування адмінам в особисті, доки не відповіли.
  const managerReminder = new ManagerReminderService({
    prisma,
    admins: () => (adminNotifier.targets().length ? adminNotifier : null),
    channelEnabled: (ch) => conversationService.channelEnabled(ch),
    publicUrl: () => config.PUBLIC_URL,
  });
  // Подія «нове повідомлення» на вузлі каналу (Instagram / Facebook / Telegram) → сервер → база.
  const handleIncoming = Object.assign(Object.create(handleIncomingRaw) as HandleIncomingMessageUseCase, {
    execute: async (input: Parameters<HandleIncomingMessageUseCase["execute"]>[0]) => {
      const node = CH_NODE[input.channel] ?? "api";
      bus.emitEvent({ node, kind: "message", text: "Нове повідомлення клієнта", path: [node, "api", "postgres"] });
      return handleIncomingRaw.execute(input);
    },
  });

  // ── Етап 4: маркетинг ─────────────────────────────────────
  // Облікові дані читаються через функції — щоб їх можна було змінити без перезапуску (етап 5).
  const graph = new MetaGraphClient(() => config.META_GRAPH_VERSION);
  const metaCreds = () => ({ pageToken: config.META_PAGE_ACCESS_TOKEN, pageId: config.META_PAGE_ID, igUserId: config.META_IG_USER_ID });

  const adsCreds = (): AdsCreds => {
    const token = config.META_ADS_TOKEN || config.META_PAGE_ACCESS_TOKEN;
    return config.META_AD_ACCOUNT_ID && token ? { accountId: config.META_AD_ACCOUNT_ID, token } : null;
  };
  // Етап 11: демо-приклад реклами — лише поза продакшеном; у витрати / ROAS / «Огляд» не потрапляє ніколи.
  const adsRaw = new AdsService({ prisma, redis, graph, creds: adsCreds, demoAllowed: config.NODE_ENV !== "production" });
  const ads = tap(adsRaw, ["summary"], (_m, ok, r) => {
    const sum = r as { demo?: boolean; error?: string } | undefined;
    if (sum && !sum.demo) bus.emitEvent({ node: "ads", kind: "insights", text: sum.error ? "Meta Ads: помилка" : "Оновлено статистику реклами", ok: ok && !sum.error, path: ["ads", "api"] });
  });
  const pages = new PagesService({
    graph,
    redis,
    creds: metaCreds,
    ads,
    webhookConfigured: () => Boolean(config.META_VERIFY_TOKEN && config.META_APP_SECRET),
  });
  const media = new MediaStore(config.MEDIA_DIR);

  // ── Етап 7: Threads ───────────────────────────────────────
  const threadsClient = new ThreadsClient();
  const threadsLlm = () => (ai().provider ? { client: liveLlm, model: ai().model } : null);
  const threadsEvent = (kind: string, text: string, ok = true) => bus.emitEvent({ node: "threads", kind, text, ok, path: ["threads", "api"] });
  threads = new ThreadsService({
    client: threadsClient,
    redis,
    runtime,
    prisma,
    conversations: conversationService,
    publicUrl: () => config.PUBLIC_URL,
    llm: threadsLlm,
    onEvent: threadsEvent,
    settings,
    catalog,
    memory: (topics) => memoryPrompt(prisma, topics),
    handoff: adminNotifier,
    afterPoll: () => threadsAuto.processDue(),
    alert: (text) => adminNotifier.send(text),
  });
  threadsAuto = new ThreadsAutoReply({ prisma, redis, settings, threads, conversations: () => conversationService, onEvent: threadsEvent });
  const threadsObserver = new ThreadsObserver({
    prisma,
    redis,
    client: threadsClient,
    threads,
    settings,
    llm: threadsLlm,
    notifier: new TelegramThreadsNotifier(tgApi, () => telegramChats.content(), () => config.PUBLIC_URL),
    onEvent: threadsEvent,
  });
  const threadsLinks = new ThreadsLinks({
    prisma,
    redis,
    client: threadsClient,
    threads,
    observer: threadsObserver,
    settings,
    llm: threadsLlm,
    appToken: () => {
      const id = runtime.get("THREADS_APP_ID");
      const secret = runtime.get("THREADS_APP_SECRET");
      return id && secret ? `TH|${id}|${secret}` : null;
    },
    notifier: adminNotifier,
    onEvent: threadsEvent,
  });
  const threadsBot = {
    observer: threadsObserver,
    links: threadsLinks,
    askEdit: async (chatId: number, id: bigint) => {
      const api = tgApi();
      const c = await prisma.threadsComment.findUnique({ where: { id } });
      if (!api || !c) return;
      await askEdit(api, redis, chatId, id, c.text);
    },
    editTarget: async (chatId: number, messageId: number) => {
      const v = await redis.get(editKey(chatId, messageId));
      return v && /^\d+$/.test(v) ? BigInt(v) : null;
    },
  };

  const content = new ContentService({
    prisma,
    settings,
    generator: new ContentGenerator(
      () => (ai().provider ? { client: liveLlm, model: ai().model } : null),
      () => memoryPrompt(prisma, ["пост", "товар"]),
    ),
    publisher: new ContentPublisher(graph, metaCreds),
    media,
    loadPhoto: makePhotoLoader(() => siteBase(config)),
    publicUrl: () => config.PUBLIC_URL,
    notifier: new TelegramContentNotifier(tgApi, () => telegramChats.content(), () => config.PUBLIC_URL),
    threads,
    // Етап 10: справжні фото з медіатеки («для автопілота») замість намальованої картки.
    library: mediaLibrary,
    // Пост не вийшов / заблоковано перевіркою / розбіжність після виходу — адмінам в особисті (не в групи).
    alert: (html) => adminNotifier.send(html),
    requireProductPhoto: config.NODE_ENV === "production",
    livePhotoOnly: true,
    onEvent: (type, data) => {
      const kind = String(data.kind ?? "") === "STORY" ? "сторіс" : "пост";
      if (type === "content.created") bus.emitEvent({ node: "autopilot", kind: type, text: `Нова чернетка: ${kind} #${data.id}`, path: ["autopilot", "api", "tggroups"] });
      else if (type === "content.published") {
        const chans = (data.channels as string[]) ?? [];
        const targets = chans.map((c) => (c === "INSTAGRAM" ? "instagram" : c === "THREADS" ? "threads" : "facebook")) as NodeId[];
        bus.emitEvent({ node: "autopilot", kind: type, text: `Опубліковано ${kind} #${data.id}`, path: ["autopilot", ...targets] });
      } else if (type === "content.failed") bus.emitEvent({ node: "autopilot", kind: type, text: `Не вдалося опублікувати ${kind} #${data.id}`, ok: false, path: ["autopilot"] });
    },
  });

  // ── 29.12.2026: «Завдання дня» ────────────────────────────
  const dailyTasks = new DailyTasksService({
    prisma,
    notifier: new TelegramTasksNotifier(tgApi, () => adminNotifier.targets()),
    enabled: () => settings.get("autopilot.tasks"),
    media: () => recentInstagramMedia(graph, metaCreds()),
    threads: async () => {
      const day = (n: number) => new Date(Date.now() - n * 86_400_000);
      const [s, found, yesterday] = await Promise.all([
        settings.all(),
        prisma.threadsObserved.count({ where: { kind: "POST", createdAt: { gte: day(2) } } }),
        prisma.threadsComment.count({ where: { status: "PUBLISHED", publishedAt: { gte: day(1) } } }),
      ]);
      // «Сам» — лише за доказом: пошук справді знаходить чужі пости (без дозволу Meta він бачить тільки наші).
      return { auto: s["threadsObs.enabled"] && s["threadsObs.mode"] === "auto" && found > 0, yesterday };
    },
  });

  // ── Етап 5: сайт, інтеграції, «Схема» ─────────────────────
  const site = new SiteService({ prisma, redis, siteUrl: () => config.SITE_URL, publicUrl: () => config.PUBLIC_URL });
  // Етап 9: «Аналітика» — лише власні дані (замовлення, воронка сайту, витрати на рекламу, ручні ціни конкурентів).
  const finance = new FinanceService({ prisma });
  const purchases = new PurchaseService({ prisma, stock, finance, describe: actorName, announceArrival });
  const analytics = new AnalyticsService({ prisma, funnel: (days) => site.funnelRange(days), adsConnected: () => adsCreds() !== null });
  const metaConnect = new MetaConnect({ graph, redis, runtime, publicUrl: () => config.PUBLIC_URL, graphVersion: () => config.META_GRAPH_VERSION });
  /** Керування Telegram-ботом підставляє main.ts (BotSupervisor). */
  const botControl: { state: () => BotState; sync: () => Promise<void> } = {
    state: () => ({ running: false, username: null, error: null, since: null, silentSince: null }),
    sync: async () => undefined,
  };
  const integrations = new IntegrationService({
    prisma,
    runtime,
    meta: metaConnect,
    site,
    botState: () => botControl.state(),
    botDisabled: () => config.TG_BOT_DISABLED,
    syncBot: () => botControl.sync(),
    chats: telegramChats,
    envOrderChats: config.ORDER_NOTIFY_CHAT_IDS,
    adminIds: config.ADMIN_TG_IDS,
    publicUrl: () => config.PUBLIC_URL,
    npUrl: () => config.NP_API_URL,
    threads,
    threadsExpected: () => config.THREADS_EXPECTED_USERNAME,
  });
  const social = new SocialService({ prisma, cards: async () => (await integrations.cards()).cards, channels: dialogChannels });
  const socialBrowser = new SocialBrowserService({ prisma });

  const shopQueries = new ShopBotQueries(prisma);

  // Нові ключі Meta — скинути кеш сторінок і реклами, щоб CRM одразу показала нове.
  runtime.on("change", (keys: IntegrationKey[]) => {
    if (keys.some((k) => k.startsWith("META_"))) {
      void adsRaw.invalidate();
      void redis.keys("pages:status:*").then((ks) => (ks.length ? redis.del(...ks) : 0)).catch(() => 0);
    }
  });

  // Лічильники «Схеми» після перезапуску: замовлення й повідомлення за сьогодні — з бази.
  const seedLive = async () => {
    const { kyivDate, kyivMidnight } = await import("./shared/kyiv-time.js");
    const since = kyivMidnight(kyivDate());
    const bySource = await prisma.order.groupBy({ by: ["source"], where: { createdAt: { gte: since } }, _count: { _all: true }, _max: { createdAt: true } });
    for (const r of bySource) bus.seed(SRC_NODE[r.source] ?? "api", r._count._all, r._max.createdAt);
  };
  void seedLive().catch(() => undefined);

  const probe = async (fn: () => Promise<unknown>) => {
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 2000))]);
      return true;
    } catch {
      return false;
    }
  };
  let statusCache: { at: number; value: Record<NodeId, NodeStatus> } | null = null;
  /** Стан кожного вузла «Схеми» (кешується на 10 с). */
  const liveStatus = async (): Promise<Record<NodeId, NodeStatus>> => {
    if (statusCache && Date.now() - statusCache.at < 10_000) return statusCache.value;
    const [{ cards }, pg, rd, st, contentOv, funnel, online] = await Promise.all([
      integrations.cards(),
      probe(() => prisma.$queryRaw`SELECT 1`),
      probe(() => redis.ping()),
      settings.all(),
      content.overview().catch(() => null),
      site.funnel().catch(() => null),
      site.online().catch(() => 0),
    ]);
    const card = (id: string) => cards.find((c) => c.id === id)!;
    const fromCard = (id: string): NodeStatus => ({ state: card(id).state, note: card(id).hint ?? card(id).summary });
    const managers = bus.online();
    const value: Record<NodeId, NodeStatus> = {
      site: {
        state: card("site").state,
        note: `${online} на сайті зараз`,
        metrics: funnel ? { views: funnel.views, visitors: funnel.visitors, carts: funnel.carts, checkouts: funnel.checkouts, orders: funnel.orders, online } : { online },
      },
      instagram: fromCard("instagram"),
      facebook: fromCard("facebook"),
      tgbot: fromCard("telegram"),
      tggroups: fromCard("groups"),
      ai: { ...fromCard("ai"), state: card("ai").state === "ok" && !st["ai.enabled"] ? "warn" : card("ai").state, note: card("ai").state === "ok" && !st["ai.enabled"] ? "Ключ є, але ШІ вимкнено в налаштуваннях" : fromCard("ai").note },
      api: { state: "ok", note: `працює ${Math.round(process.uptime() / 60)} хв` },
      postgres: { state: pg ? "ok" : "bad", note: pg ? "база відповідає" : "база не відповідає" },
      redis: { state: rd ? "ok" : "bad", note: rd ? "кеш і черги працюють" : "Redis не відповідає" },
      np: fromCard("np"),
      ads: fromCard("ads"),
      autopilot: {
        state: st["autopilot.enabled"] ? (contentOv?.failed ? "warn" : "ok") : "off",
        note: st["autopilot.enabled"]
          ? `${st["autopilot.mode"] === "auto" ? "повністю сам" : "з підтвердженням"} · у черзі ${contentOv?.scheduled ?? 0}, чекають ${contentOv?.awaiting ?? 0}`
          : "вимкнено",
        metrics: contentOv ? { scheduled: contentOv.scheduled, awaiting: contentOv.awaiting, failed: contentOv.failed, publishedToday: contentOv.publishedToday } : undefined,
      },
      threads: {
        ...fromCard("threads"),
        metrics: {
          followers: (card("threads").extra?.followers as number | null) ?? null,
          drafts: (await prisma.threadsComment.count({ where: { status: "DRAFT" } }).catch(() => 0)) + (await prisma.replyDraft.count({ where: { status: "PENDING" } }).catch(() => 0)),
          // Етап 8: «ШІ (авто)» сьогодні і скільки чекають менеджера.
          ...(await threadsAuto
            .overview()
            .then((o) => ({ autoReplies: o.today, autoOn: o.enabled ? 1 : 0, handoffs: o.handoffs }))
            .catch(() => ({}))),
        },
      },
      crm: { state: managers.length ? "ok" : "off", note: managers.length ? `онлайн: ${managers.map((m) => m.name).join(", ")}` : "ніхто не онлайн", metrics: { online: managers.length } },
    };
    statusCache = { at: Date.now(), value };
    return value;
  };

  // ── Етап 12: магазин усередині Telegram (Mini App /tg/) ──
  const miniApp = new MiniAppService({
    prisma,
    conversations: conversationService,
    requisites: () => requisites.get(),
    paymentLink: monoPaymentLink,
    admins: () => (adminNotifier.targets().length ? adminNotifier : null),
    catalog: () => catalog.all,
    siteBase: () => siteBase(config) || `${config.SITE_URL.replace(/\/$/, "")}/`,
    publicUrl: () => config.PUBLIC_URL,
  });

  // Еквайринг Mono: вебхук статусу оплати → «оплату отримано» + сповіщення менеджерам / у групу «Чеки».
  const monoPaidKey = (invoiceId: string) => `mono.paid:${invoiceId.slice(0, 80)}`;
  const monoWebhook = {
    mono: monoAcquiring,
    orders: orderService,
    claimOnce: async (invoiceId: string, orderId: bigint) => {
      try {
        await prisma.setting.create({ data: { key: monoPaidKey(invoiceId), value: { orderId: String(orderId) }, updatedBy: "mono:acquiring" } });
        return true;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false;
        throw e;
      }
    },
    onPaid: async (p: { orderId: bigint; invoiceId: string; amountUah: number }) => {
      const o = await prisma.order.findUnique({ where: { id: p.orderId } }).catch((e) => {
        log.warn({ orderId: String(p.orderId), err: String(e) }, "mono.order_read_failed");
        return null;
      });
      const who = o ? `${o.lastName} ${o.firstName}`.trim() : "";
      // Аудит 18.12.2026: звіряємо суму з тим, що клієнт мав сплатити зараз (передоплата / повна сума).
      const due = o ? amountDueNow(o) : null;
      const short = due != null && p.amountUah < due;
      if (o && short) {
        await prisma.orderEvent
          .create({ data: { orderId: o.id, type: "warning", actor: "mono:acquiring", payload: { kind: "mono_amount_short", paid: p.amountUah, due, invoiceId: p.invoiceId } } })
          .catch(() => undefined);
      }
      // Аудит 19.12.2026: нічого вже не треба було платити — можлива подвійна оплата (або менеджер уже записав цю саму).
      const covered = due === 0 && o?.status !== "CANCELLED";
      const warn = short
        ? `\n⚠️ <b>Сума менша, ніж треба: очікувалось ${due} грн.</b> Не відправляйте, доки не з'ясуєте.`
        : covered
        ? "\n⚠️ <b>Замовлення вже було сплачене (або передоплату вже внесено)</b> — можлива подвійна оплата. Звірте в кабінеті Mono й за потреби поверніть зайве."
        : "";
      // 19.12.2026 (власник): оплату записуємо самі в УСІХ каналах (раніше — лише сайт). Статус змінюється лише
      // для замовлень із сайту (автопідтвердження); бот / Mini App / Instagram / CRM — лише поля оплати.
      // Недоплата або «вже сплачено» (можлива подвійна оплата) — не записуємо, менеджер звіряє.
      const cancelled = o?.status === "CANCELLED";
      const rec = o && !short && !covered && !cancelled ? await orderService.recordBankPayment(o.id, p.amountUah, "mono:acquiring", { invoiceId: p.invoiceId.slice(0, 80), via: "mono_link" }).catch((e) => {
            log.warn({ orderId: String(o.id), err: (e as { code?: string })?.code ?? (e as Error)?.name ?? "error" }, "mono.record_payment_failed");
            return null;
          }) : null;
      // Аудит 22.12.2026: оплата прийшла після створення ТТН — накладений платіж у ТТН уже не зменшиться сам.
      // Попереджаємо, щоб клієнт не заплатив двічі (посилання живе 3 дні, а відправити могли й без передоплати).
      let lateWarn = "";
      if (o && rec?.recorded) {
        const live = await prisma.shipment
          .findFirst({ where: { orderId: o.id, deletedAt: null, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { ttn: true, codAmount: true } })
          .catch(() => null);
        const paidTotal = rec.isPaid ? goodsSum(o) : (rec.prepaidAmount ?? 0);
        const extra = codOverchargeAfterPayment(o, paidTotal, live?.codAmount);
        if (live && extra > 0) {
          lateWarn = `\n⚠️ <b>ТТН ${esc(live.ttn)} уже створена з накладеним платежем ${live.codAmount} грн.</b> Після цієї оплати на пошті з клієнта візьмуть на ${extra} грн більше, ніж треба: зменште накладений платіж у кабінеті Нової пошти або поверніть клієнту ${extra} грн.`;
          await prisma.orderEvent
            .create({ data: { orderId: o.id, type: "warning", actor: "mono:acquiring", payload: { kind: "paid_after_ttn", ttn: live.ttn, cod: live.codAmount, extra, invoiceId: p.invoiceId.slice(0, 80) } } })
            .catch(() => undefined);
        }
      }
      const next = cancelled
        ? "⚠️ <b>Але замовлення СКАСОВАНЕ</b> — не відправляйте, поверніть клієнту гроші в кабінеті Mono."
        : rec?.recorded
        ? rec.confirmed
          ? "Оплату записано, замовлення з сайту підтверджено автоматично — можна створювати ТТН."
          : `Оплату записано в замовлення (${rec.isPaid ? "оплачено" : `передоплата ${rec.prepaidAmount ?? 0} грн`}).`
        : "Перевірте й підтвердьте відправку.";
      await adminNotifier
        .send(`${short || lateWarn ? "⚠️" : "✅"} <b>Оплата Mono отримана</b> · ${p.amountUah} грн${o ? ` · замовлення ${esc(o.number)}` : ""}${who ? ` · ${esc(who)}` : ""}\nБанк підтвердив платіж. ${next}${warn}${lateWarn}`)
        .catch(() => undefined);
      // Оплату вже записано (сайт) — у «Чеки» пішло «Оплату отримано»; «чек на перевірку» не дублюємо.
      if (!rec?.recorded && !cancelled) await receiptGroup({ orderId: p.orderId, title: who || null, channel: "mono", source: null }).catch(() => undefined);
    },
  };

  // Аудит 19.12.2026: звірка Mono (таймер у main.ts) — інвойси за 48 год без mono.paid:<invoiceId> перепитуємо в банку;
  // оплачені йдуть тим самим шляхом, що й вебхук (confirmPaid → claimOnce → onPaid).
  const monoReconcile = () =>
    reconcileMonoInvoices({
      ...monoWebhook,
      recentInvoices: async (since: Date): Promise<MonoInvoiceRecord[]> => {
        const rows = await prisma.orderEvent.findMany({
          where: { type: "pay_link", createdAt: { gte: since } },
          select: { orderId: true, payload: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 1000,
        });
        return rows.flatMap((r) => {
          const invoiceId = (r.payload as { invoiceId?: unknown } | null)?.invoiceId;
          return typeof invoiceId === "string" && invoiceId ? [{ invoiceId, orderId: r.orderId, createdAt: r.createdAt }] : [];
        });
      },
      claimed: async (invoiceIds: string[]) => {
        if (!invoiceIds.length) return new Set<string>();
        const rows = await prisma.setting.findMany({ where: { key: { in: invoiceIds.map(monoPaidKey) } }, select: { key: true } });
        const keys = new Set(rows.map((r) => r.key));
        return new Set(invoiceIds.filter((id) => keys.has(monoPaidKey(id))));
      },
    });

  // 19.12.2026 (власник): виписка рахунку ФОП у monobank — перекази за реквізитами (Instagram) записуємо самі, коли
  // збіг надійний; інакше — одне повідомлення адмінам. Таймер — main.ts (кожні 5 хв), вимикач — немає токена.
  const monoStatement = new MonoStatementService({
    prisma,
    box: secretBox,
    redis,
    candidates: async (from: Date, to: Date): Promise<CandidateOrder[]> => {
      const rows = await prisma.order.findMany({
        where: { createdAt: { gte: from, lte: to }, isPaid: false, status: { in: ["NEW", "CONFIRMED"] } },
        select: {
          id: true, number: true, lastName: true, firstName: true, createdAt: true, paymentType: true, total: true, shippingCost: true, prepaidAmount: true, prepayRequired: true, isPaid: true, status: true,
          // Скільки передоплати записано автоматично з відомим переказом / інвойсом (решту внесли вручну).
          events: { where: { type: "payment_recorded" }, select: { payload: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
      });
      return rows.map(({ events, ...o }) => ({
        ...o,
        autoPrepaid: events.reduce((sum, e) => {
          const p = (e.payload ?? {}) as { amount?: unknown; txId?: unknown; invoiceId?: unknown };
          const known = (typeof p.txId === "string" && p.txId) || (typeof p.invoiceId === "string" && p.invoiceId);
          return known && Number.isFinite(Number(p.amount)) ? sum + Math.round(Number(p.amount)) : sum;
        }, 0),
      }));
    },
    record: (orderId, amountUah, actor, source) => orderService.recordBankPayment(orderId, amountUah, actor, source),
    recordedTx: async (txId: string) => {
      const ev = await prisma.orderEvent.findFirst({
        where: { type: "payment_recorded", payload: { path: ["txId"], equals: txId } },
        select: { orderId: true, order: { select: { number: true } } },
      });
      return ev ? { orderId: ev.orderId, number: ev.order.number } : null;
    },
    notify: (html: string) => adminNotifier.send(html),
    crmUrl: crmLink,
  });

  return {
    config,
    prisma,
    redis,
    /** Заздалегідь завантажити довідник міст і відділення великих міст НП (лише вебсервер). */
    npWarmup: () => npRaw.warmup(),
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
    deleteTtnForOrder,
    ttnApproval,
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
    // етап 5
    runtime,
    secretBox,
    bus,
    tgApi,
    observed,
    /** Етап 6: активний провайдер ШІ (ai=openai gpt-5.5). */
    ai,
    site,
    metaConnect,
    integrations,
    botControl,
    shopQueries,
    customerOrders,
    siteOrderKey,
    payLinkFailed,
    liveStatus,
    // етап 7
    threads,
    threadsObserver,
    threadsBot,
    // етап 8
    threadsAuto,
    threadsLinks,
    adminNotifier,
    // етап 9
    adminReach,
    stock,
    inventory,
    analytics,
    finance,
    purchases,
    social,
    socialBrowser,
    // етап 10
    requisites,
    monoAcquiring,
    monoWebhook,
    monoPaymentLink,
    monoReconcile,
    monoStatement,
    waitlist,
    mediaLibrary,
    clients,
    followUp,
    managerReminder,
    dailyReport,
    dailyTasks,
    // етап 12
    miniApp,
    customerUpdates,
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
