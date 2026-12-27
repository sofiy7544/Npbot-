/**
 * Вхідне повідомлення клієнта з будь-якого каналу (Instagram, Facebook, Telegram):
 * зберегти → вирішити, хто відповідає (ШІ чи менеджер) → відповісти.
 *
 * Захист від подвійних відповідей: на один діалог одночасно працює лише один запуск
 * агента. Якщо під час роботи прийшло ще повідомлення — після завершення агент
 * запускається ще раз і бачить усі нові повідомлення разом.
 */
import type { Channel, Conversation } from "@prisma/client";
import type { OrderNotifier } from "../../ports/notifier.js";
import { type ConversationService, type EchoInput, type IncomingInput, outsideWindow } from "./ConversationService.js";
import type { AgentOutcome, SalesAgent } from "./SalesAgent.js";
import { makeLogger } from "../../../shared/logger.js";
import { esc } from "../../../shared/html.js";
import { WAITING_REASON, answersQuestion, isClosingMessage } from "../../../domain/manager-wait.js";
import { OPT_OUT_REPLY, RECEIPT_THANKS, isOptOut, looksLikeReceipt } from "../../../domain/sales-playbook.js";

const log = makeLogger("conversations.incoming");

export type ProfileLookup = (channel: Channel, userId: string) => Promise<string | null>;

export type HandleIncomingDeps = {
  conversations: ConversationService;
  notifier: OrderNotifier;
  /** null — ШІ не налаштований (немає ANTHROPIC_API_KEY). Функція — ключ можна підключити з CRM (етап 5). */
  agent: SalesAgent | null | (() => SalesAgent | null);
  profileLookup?: ProfileLookup;
  /**
   * 27.12.2026 (власник): клієнт пише кількома короткими повідомленнями — чекаємо стільки мс тиші й відповідаємо раз.
   * Немає / 0 — відповідаємо одразу.
   */
  quietMs?: (channel: Channel) => number;
  /** Глобальний вимикач ШІ з CRM → «Налаштування». Не задано — ШІ увімкнений. */
  aiEnabled?: () => Promise<boolean>;
  /** true — сповіщати групи про кожне повідомлення клієнта, а не лише про перше непрочитане. */
  notifyEveryMessage?: () => Promise<boolean>;
  /** Етап 10: «чек отримано — перевірити» на замовленні (оплату підтверджує лише менеджер). */
  orders?: { markReceipt(id: bigint, actor: string, payload?: Record<string, unknown>): Promise<unknown> } | null;
  /** Етап 10: адмінам в особисті. */
  admins?: { send(text: string): Promise<number> } | null;
  /**
   * Чек у групу «Чеки (контроль оплати)», якщо вона ACTIVE. true — опубліковано (тоді адмінам в особисті не дублюємо).
   * source — звідки скопіювати сам файл (лише Telegram: чат і повідомлення клієнта).
   */
  receiptGroup?: ((p: { conversationId: bigint; orderId: bigint | null; title: string | null; channel: string; source: { chatId: number; messageId: number } | null }) => Promise<boolean>) | null;
};

export type HandleIncomingResult =
  | { status: "duplicate" }
  | { status: "manager"; conversationId: bigint }
  /** 18.12.2026: канал вимкнено в «Діалогах» — повідомлення лише збережено (без ШІ, без сповіщень). */
  | { status: "disabled"; conversationId: bigint }
  | { status: "ai"; conversationId: bigint; done: Promise<void> };

/** Відповідь клієнту, коли діалог веде менеджер, а він ще не відповів. */
export const HOLD_ACK = "Дякуємо за повідомлення! 🤍 Передали менеджеру — відповімо найближчим часом.";

/** Клієнт пише без упину — довше не чекаємо. */
const QUIET_MAX_FACTOR = 4;

/** Адмінам в особисті про повідомлення в діалозі менеджера — не частіше (далі нагадує ManagerReminderService). */
const DM_PAUSE_MS = 10 * 60_000;

export class HandleIncomingMessageUseCase {
  private readonly lastDm = new Map<string, number>();
  private readonly running = new Map<string, { pending: boolean; lastAt: number; done: Promise<void> }>();

  constructor(private readonly d: HandleIncomingDeps) {}

  private agent(): SalesAgent | null {
    return typeof this.d.agent === "function" ? this.d.agent() : this.d.agent;
  }

  async execute(input: IncomingInput): Promise<HandleIncomingResult> {
    const rec = await this.d.conversations.recordIncoming(input);
    if (rec.duplicate) return { status: "duplicate" };
    let conv = rec.conversation;
    // 18.12.2026 (варіант «А»): канал вимкнено в «Діалогах» — тихо зберегли й усе. Без ШІ, без «передали менеджеру»,
    // без сповіщень, без запитів до Meta по ім'я. Увімкнуть канал — історія буде на місці.
    if (!(await this.d.conversations.channelEnabled(conv.channel))) {
      log.info({ conversationId: String(conv.id), channel: conv.channel }, "incoming.channel_disabled_saved");
      return { status: "disabled", conversationId: conv.id };
    }
    // 18.12.2026: номер телефону в повідомленні → прив'язуємо діалог до клієнта (Instagram + Facebook однієї людини).
    const linked = await this.d.conversations.autoLinkCustomer(conv, input.text);
    if (linked && !conv.customerId) conv = { ...conv, customerId: linked };

    if (!conv.title && this.d.profileLookup) {
      const name = await this.d.profileLookup(conv.channel, conv.externalThreadId).catch(() => null);
      if (name) {
        await this.d.conversations.setTitle(conv.id, name);
        conv = { ...conv, title: name };
      }
    }

    const aiOn = this.agent() ? await this.globalAi() : false;
    const aiActive = Boolean(this.agent()) && aiOn && conv.aiEnabled;

    // Етап 10: «стоп» — без нагадувань і розсилок (клієнту — одне коротке підтвердження, якщо веде бот).
    if (isOptOut(input.text)) {
      await this.d.conversations.setOptOut(conv.id, true);
      if (aiActive) {
        await this.d.conversations.sendToCustomer(conv, "ai", OPT_OUT_REPLY).catch(() => undefined);
        await this.d.conversations.markRead(conv.id);
        return { status: "manager", conversationId: conv.id };
      }
    }

    // Етап 10: фото / PDF чека після реквізитів — позначка для менеджера; оплату НЕ підтверджуємо.
    // 26.12.2026: фото з підписом-питанням чеком не вважаємо, і без неоплаченого замовлення — теж.
    if (looksLikeReceipt(input.text, input.meta) && (await this.d.conversations.awaitsPayment(conv))) {
      const src = input.channel === "TELEGRAM" && /^-?\d+$/.test(input.externalThreadId) && /^\d+$/.test(input.externalId ?? "")
        ? { chatId: Number(input.externalThreadId), messageId: Number(input.externalId) }
        : null;
      await this.receipt(conv, aiActive, src);
      // Діалог веде менеджер — клієнт чекає саме його: нагадуємо, як і про звичайне повідомлення.
      if (!aiActive) await this.d.conversations.markWaiting(conv.id, WAITING_REASON);
      return { status: "manager", conversationId: conv.id };
    }

    if (!aiActive) {
      // ШІ увімкнений, але діалог веде менеджер — клієнт не має лишатися в тиші: коротке «передали менеджеру»
      // (не частіше ніж раз на 6 год і лише якщо нам ніхто не відповідав останні 30 хв).
      if (this.agent() && aiOn && !conv.optOut) await this.holdAck(conv);
      // Менеджер відповідає сам. Сповіщаємо групу лише про перше непрочитане, щоб не спамити
      // (або про кожне — якщо так налаштовано в CRM).
      const every = (await this.d.notifyEveryMessage?.().catch(() => false)) ?? false;
      if (conv.unreadCount <= 1 || every) {
        const why = !this.agent() || !aiOn ? "ШІ-асистент вимкнений" : "діалог веде менеджер";
        await this.alert(conv, `💬 Нове повідомлення (${why}):\n${preview(input.text)}`);
      }
      // 26.12.2026: груп для діалогів може не бути — кличемо адмінів в особисті й ставимо позначку, за якою йдуть нагадування.
      if (!isClosingMessage(input.text) || answersQuestion(input.text, await this.d.conversations.lastOutText(conv.id))) {
        await this.d.conversations.markWaiting(conv.id, WAITING_REASON);
        await this.dm(conv, `💬 <b>Клієнт чекає на відповідь</b>`, preview(input.text), true);
      }
      return { status: "manager", conversationId: conv.id };
    }

    return { status: "ai", conversationId: conv.id, done: this.schedule(conv) };
  }

  /**
   * 18.12.2026: наш акаунт написав клієнту НЕ з CRM (менеджер у застосунку Instagram / Meta Business Suite):
   * записуємо в історію і вимикаємо ШІ в діалозі, щоб він не відповідав поверх людини.
   */
  async echo(input: EchoInput): Promise<"recorded" | "own" | "duplicate"> {
    return this.d.conversations.recordEcho(input);
  }

  /**
   * 18.12.2026: новий коментар під постом Instagram / Facebook → гілка в «Діалогах» (без ШІ: відповідь публічна,
   * її пише менеджер) + сповіщення менеджерам.
   */
  async comment(input: IncomingInput): Promise<"recorded" | "duplicate"> {
    const rec = await this.d.conversations.recordIncoming({ ...input, startAi: false });
    if (rec.duplicate) return "duplicate";
    // 18.12.2026: канал вимкнено — коментар лише збережено, менеджерів не турбуємо.
    if (!(await this.d.conversations.channelEnabled(rec.conversation.channel))) return "recorded";
    const where = input.channel === "INSTAGRAM" ? "Instagram" : "Facebook";
    await this.alert(rec.conversation, `💬 Новий коментар під постом (${where}):\n${preview(input.text)}`);
    return "recorded";
  }

  private async holdAck(conv: Conversation): Promise<void> {
    try {
      const hist = await this.d.conversations.history(conv.id, 30);
      const now = Date.now();
      const out = hist.filter((m) => m.direction === "OUT");
      const lastOut = out.length ? out[out.length - 1]!.createdAt.getTime() : 0;
      const lastAck = out.filter((m) => m.text === HOLD_ACK).pop()?.createdAt.getTime() ?? 0;
      if (now - lastOut < 30 * 60_000 || now - lastAck < 6 * 3600_000) return;
      await this.d.conversations.sendToCustomer(conv, "ai", HOLD_ACK);
    } catch {
      /* не критично */
    }
  }

  /** Запускає агента для діалогу або ставить повторний запуск, якщо він уже працює. */
  private schedule(conv: Conversation, quiet = this.d.quietMs?.(conv.channel) ?? 0): Promise<void> {
    const key = String(conv.id);
    const cur = this.running.get(key);
    if (cur) {
      cur.pending = true;
      cur.lastAt = Date.now();
      return cur.done;
    }
    const state = { pending: false, lastAt: Date.now(), done: Promise.resolve() };
    state.done = (async () => {
      try {
        do {
          const until = Date.now() + quiet * QUIET_MAX_FACTOR;
          for (let left = state.lastAt + quiet - Date.now(); quiet > 0 && left > 0 && Date.now() < until; left = state.lastAt + quiet - Date.now()) {
            await new Promise((r) => setTimeout(r, Math.min(left, until - Date.now())));
          }
          state.pending = false;
          await this.runOnce(conv.id);
        } while (state.pending);
      } catch (e) {
        log.error({ conversationId: key, err: e instanceof Error ? e.message : String(e) }, "agent.run_failed");
      } finally {
        this.running.delete(key);
      }
    })();
    this.running.set(key, state);
    return state.done;
  }

  /**
   * 26.12.2026: черга відповідей живе в пам'яті — перезапуск сервера її губив, і клієнт лишався без відповіді.
   * Після старту добираємо діалоги, де останнє слово за клієнтом. Старші за maxAgeMs не чіпаємо.
   */
  async resumePending(now = new Date(), maxAgeMs = 6 * 3600_000): Promise<number> {
    if (!this.agent() || !(await this.globalAi())) return 0;
    // Останні 30 с — можливо, саме зараз відповідає звичайний потік.
    const convs = await this.d.conversations.pendingAiReplies(new Date(now.getTime() - maxAgeMs), new Date(now.getTime() - 30_000));
    let n = 0;
    for (const conv of convs) {
      if (this.running.has(String(conv.id)) || !(await this.d.conversations.channelEnabled(conv.channel))) continue;
      await this.schedule(conv, 0);
      n++;
    }
    if (n) log.info({ resumed: n }, "incoming.resumed_after_restart");
    return n;
  }

  private async globalAi(): Promise<boolean> {
    if (!this.d.aiEnabled) return true;
    return this.d.aiEnabled().catch(() => true);
  }

  private async runOnce(conversationId: bigint): Promise<void> {
    const agent = this.agent();
    if (!agent) return;
    const conv = await this.d.conversations.getConversation(conversationId);
    if (!conv || !conv.aiEnabled || !(await this.globalAi())) return;
    if (!(await this.d.conversations.channelEnabled(conv.channel))) return;

    // Meta: якщо клієнт мовчить понад 24 год, автоматично писати не можна.
    if (outsideWindow(conv.channel, await this.d.conversations.lastIncomingAt(conv.id))) {
      await this.d.conversations.update(conv.id, { status: "OPEN" });
      await this.alert(conv, "⏰ Минуло понад 24 год від останнього повідомлення клієнта — ШІ не може відповісти автоматично.");
      return;
    }

    let outcome: AgentOutcome;
    try {
      outcome = await agent.reply(conv.id);
    } catch (e) {
      log.error({ conversationId: conv.id, err: e instanceof Error ? e.message : String(e) }, "agent.crashed");
      await this.alert(conv, "⚠️ ШІ-асистент зламався на цьому діалозі. Відповідайте вручну.");
      await this.d.conversations.markWaiting(conv.id, WAITING_REASON);
      await this.dm(conv, "⚠️ <b>ШІ-асистент зламався на діалозі</b>", "Відповідайте вручну.");
      return;
    }
    log.info({ conversationId: conv.id, outcome: outcome.kind }, "agent.done");
    // Після збою ШІ стояло «клієнт чекає» — тепер відповіли, менеджера більше не турбуємо.
    if (outcome.kind === "replied" && !outcome.handedOff) await this.d.conversations.clearWaiting(conv.id, WAITING_REASON);
    if (outcome.kind === "replied" && !outcome.handedOff) {
      // Аудит 22.12.2026: поки ШІ відповідав, клієнт написав ще раз — позначку «непрочитане» не знімаємо:
      // на нове повідомлення відповість повторний запуск (і тоді вже зніме).
      if (this.running.get(String(conv.id))?.pending) return;
      // ШІ відповів — менеджеру нічого читати.
      await this.d.conversations.markRead(conv.id);
      await this.d.conversations.update(conv.id, { status: "WAITING" });
    }
  }

  private async receipt(conv: Conversation, aiActive: boolean, source: { chatId: number; messageId: number } | null = null): Promise<void> {
    await this.d.conversations.markReceipt(conv.id);
    const orderId = await this.d.conversations.openOrderId(conv.id);
    if (orderId && this.d.orders) await this.d.orders.markReceipt(orderId, `customer:${conv.channel.toLowerCase()}`, { conversationId: String(conv.id) }).catch(() => undefined);
    const num = orderId ? await this.d.conversations.orderNumber(orderId) : null;
    const text = `🧾 Чек отримано — перевірити${num ? ` (замовлення ${num})` : ""}. Оплату підтверджує менеджер у CRM.`;
    await this.alert(conv, text);
    const inGroup = (await this.d.receiptGroup?.({ conversationId: conv.id, orderId, title: conv.title, channel: conv.channel, source }).catch((e) => {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "receipt.group_failed");
      return false;
    })) ?? false;
    if (!inGroup) {
      await this.d.admins?.send(`🧾 <b>Чек отримано — перевірити</b>${num ? ` · ${num}` : ""}\n${conv.title ? conv.title.replace(/[<>&]/g, "") : `діалог #${conv.id}`}`).catch(() => undefined);
    }
    if (aiActive) {
      const r = await this.d.conversations.sendToCustomer(conv, "ai", RECEIPT_THANKS).catch(() => null);
      if (r?.ok) await this.d.conversations.markRead(conv.id);
    }
  }

  /** Адмінам в особисті. title — готовий HTML, body — текст (екрануємо). */
  private async dm(conv: Conversation, title: string, body: string, throttle = false): Promise<void> {
    if (!this.d.admins) return;
    const key = String(conv.id);
    if (throttle && Date.now() - (this.lastDm.get(key) ?? 0) < DM_PAUSE_MS) return;
    const n = await this.d.admins.send(`${title} · ${conv.title ? esc(conv.title) : `діалог #${key}`}\n${esc(body)}`).catch((e) => {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "admin_dm.failed");
      return 0;
    });
    if (throttle && n > 0) this.lastDm.set(key, Date.now());
  }

  private async alert(conv: Conversation, text: string): Promise<void> {
    try {
      await this.d.notifier.conversationAlert({ id: conv.id, channel: conv.channel, title: conv.title }, text);
    } catch (e) {
      log.warn({ err: e instanceof Error ? e.message : String(e) }, "alert.failed");
    }
  }
}

function preview(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 300 ? `${t.slice(0, 300)}…` : t;
}
