/**
 * Етап 9: інвентаризація складу.
 *
 *  - щомісяця 1-го о 10:00 за Києвом — запит адмінам в ОСОБИСТІ (ADMIN_TG_IDS) зі списком залишків;
 *    група ПОСТАВКИ — лише якщо власник увімкнув опцію «inventory.suppliesGroup» І сам перевів цей чат
 *    у ACTIVE; інакше (типово — чат у «Спостереженні») — особисті. Сторожа режимів (installSendGuard)
 *    у будь-якому разі не пропустить повідомлення в чат не в ACTIVE;
 *  - відповіді «q40-cream 5» у боті або поля в CRM («Товари → Інвентаризація»);
 *  - «Закрити» — різниця (пораховано − у системі) застосовується до залишку як рух «inventory»
 *    з причиною й автором; підсумок зберігається в report і надсилається адмінам.
 */
import type { Prisma, PrismaClient, InventoryCount, InventoryLine } from "@prisma/client";
import { makeLogger } from "../../../shared/logger.js";
import { kyivDate } from "../../../shared/kyiv-time.js";
import type { StockService } from "./StockService.js";
import {
  inventoryReport,
  isCloseCommand,
  lineDiff,
  monthlyKey,
  monthlyPeriodDue,
  parseCountLines,
  reportText,
  requestText,
  suppliesTarget,
  type CountEntry,
  type InventoryReport,
} from "./inventory-rules.js";

const log = makeLogger("inventory");

export type DmSender = { sendEach(text: string): Promise<Array<{ chatId: number; ok: boolean; unreachable?: boolean; error?: string }>> };
export type Delivery = { chatId: number; kind: "dm" | "group"; ok: boolean; unreachable?: boolean; error?: string };

export class InventoryError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type InventoryWithLines = InventoryCount & { lines: InventoryLine[] };

export class InventoryService {
  constructor(
    private readonly d: {
      prisma: PrismaClient;
      stock: StockService;
      /** Адміни в особисті (TelegramAdminNotifier). */
      dm?: () => DmSender | null;
      /** Надіслати в групу (Api з installSendGuard). */
      sendGroup?: (chatId: number, text: string) => Promise<void>;
      /** Режим чату (TelegramChatService.modeOf). */
      chatMode?: (chatId: number) => Promise<string>;
      /** Опція «щомісячний запит також у ПОСТАВКИ». */
      suppliesOption?: () => Promise<boolean>;
      publicUrl?: () => string;
      describe?: (actor: string) => Promise<string | null>;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  private crmUrl(): string | null {
    const base = (this.d.publicUrl?.() ?? "").replace(/\/+$/, "");
    return /^https:\/\//.test(base) ? `${base}/crm#warehouse-inventory` : null;
  }

  current(): Promise<InventoryWithLines | null> {
    return this.d.prisma.inventoryCount.findFirst({ where: { status: "OPEN" }, orderBy: { id: "desc" }, include: { lines: { orderBy: { sku: "asc" } } } });
  }

  get(id: bigint): Promise<InventoryWithLines | null> {
    return this.d.prisma.inventoryCount.findUnique({ where: { id }, include: { lines: { orderBy: { sku: "asc" } } } });
  }

  list(limit = 24) {
    return this.d.prisma.inventoryCount.findMany({ orderBy: { id: "desc" }, take: Math.min(Math.max(limit, 1), 100) });
  }

  /**
   * Відкрити інвентаризацію. Вручну — якщо вже є відкрита, повертає її (created=false).
   * Щомісячна — скасовує незакриту попередню й відкриває нову (ключ monthly:YYYY-MM — не більше однієї на місяць).
   */
  async open(opts: { source: "manual" | "monthly"; actor: string; period?: string }): Promise<{ inventory: InventoryWithLines; created: boolean } | null> {
    const period = opts.period ?? kyivDate(this.now()).slice(0, 7);
    const existing = await this.current();
    if (existing && opts.source === "manual") return { inventory: existing, created: false };
    const products = await this.d.prisma.product.findMany({
      where: { OR: [{ isActive: true }, { stockQty: { not: null } }] },
      orderBy: [{ category: "asc" }, { sku: "asc" }],
    });
    try {
      const inv = await this.d.prisma.$transaction(async (tx) => {
        if (existing) {
          await tx.inventoryCount.updateMany({
            where: { id: existing.id, status: "OPEN" },
            data: { status: "CANCELLED", closedAt: this.now(), closedBy: "system:monthly" },
          });
        }
        return tx.inventoryCount.create({
          data: {
            key: opts.source === "monthly" ? monthlyKey(period) : null,
            period,
            source: opts.source,
            createdBy: opts.actor,
            lines: { create: products.map((p) => ({ productId: p.id, sku: p.sku, name: p.name, price: p.price, expected: p.stockQty })) },
          },
          include: { lines: { orderBy: { sku: "asc" } } },
        });
      });
      log.info({ id: String(inv.id), period, source: opts.source, lines: inv.lines.length }, "inventory.opened");
      return { inventory: inv, created: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return null; // щомісячна за цей місяць уже є
      throw e;
    }
  }

  /**
   * Викликається таймером (WAREHOUSE_TICK_MINUTES). 1-го числа після 10:00 за Києвом — один раз на місяць
   * (унікальний ключ у базі, тож і після перезапуску / з двох реплік — не задвоїться).
   */
  async monthlyIfDue(): Promise<{ inventory: InventoryWithLines; delivered: Delivery[] } | null> {
    const period = monthlyPeriodDue(this.now());
    if (!period) return null;
    const seen = await this.d.prisma.inventoryCount.findUnique({ where: { key: monthlyKey(period) }, select: { id: true } });
    if (seen) return null;
    const r = await this.open({ source: "monthly", actor: "system:monthly", period });
    if (!r?.created) return null;
    const delivered = await this.deliver(r.inventory);
    return { inventory: r.inventory, delivered };
  }

  /** Куди надіслати запит: група ПОСТАВКИ лише за явного дозволу власника (опція + ACTIVE), інакше — особисті. */
  async deliver(inv: InventoryWithLines): Promise<Delivery[]> {
    const text = requestText(inv.period, inv.lines, this.crmUrl());
    const out: Delivery[] = [];
    const optionOn = (await this.d.suppliesOption?.().catch(() => false)) ?? false;
    if (optionOn && this.d.sendGroup && this.d.chatMode) {
      const chat = await this.d.prisma.telegramChat.findFirst({ where: { purpose: "supplies", isActive: true }, orderBy: { id: "asc" } });
      const chatId = chat ? Number(chat.chatId) : null;
      const mode = chatId != null ? await this.d.chatMode(chatId).catch(() => "OFF") : null;
      if (chatId != null && suppliesTarget(optionOn, mode) === "group") {
        try {
          await this.d.sendGroup(chatId, text);
          out.push({ chatId, kind: "group", ok: true });
        } catch (e) {
          out.push({ chatId, kind: "group", ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 200) });
        }
      } else {
        log.info({ chatId, mode }, "inventory.supplies_not_active_fallback_dm");
      }
    }
    if (!out.some((x) => x.ok)) {
      const dm = this.d.dm?.() ?? null;
      const rs: Awaited<ReturnType<DmSender["sendEach"]>> = dm ? await dm.sendEach(text).catch((e) => [{ chatId: 0, ok: false, error: String(e) }]) : [];
      for (const r of rs) out.push({ chatId: r.chatId, kind: "dm", ok: r.ok, ...(r.unreachable ? { unreachable: true } : {}), ...(r.error ? { error: r.error } : {}) });
    }
    await this.d.prisma.inventoryCount.update({ where: { id: inv.id }, data: { deliveredTo: out as unknown as Prisma.InputJsonValue } });
    log.info({ id: String(inv.id), delivered: out.filter((x) => x.ok).length, total: out.length }, "inventory.delivered");
    return out;
  }

  /**
   * Записати пораховане. entries — за артикулом (бот) або id товару (CRM); counted = null — стерти.
   * «У системі» знімається на момент підрахунку: між підрахунком і закриттям замовлення ще можуть рухатись,
   * тож при закритті до залишку додається саме різниця.
   */
  async record(id: bigint, entries: Array<{ sku?: string; productId?: bigint; counted: number | null }>, actor: string): Promise<InventoryWithLines> {
    const inv = await this.get(id);
    if (!inv) throw new InventoryError("Інвентаризацію не знайдено", 404);
    if (inv.status !== "OPEN") throw new InventoryError("Інвентаризацію вже закрито");
    const bySku = new Map(inv.lines.map((l) => [l.sku.toLowerCase(), l]));
    const byProduct = new Map(inv.lines.map((l) => [String(l.productId), l]));
    const products = await this.d.prisma.product.findMany({ where: { id: { in: inv.lines.map((l) => l.productId) } }, select: { id: true, stockQty: true } });
    const stockOf = new Map(products.map((p) => [String(p.id), p.stockQty]));
    const at = this.now();
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const e of entries) {
      const line = e.productId != null ? byProduct.get(String(e.productId)) : e.sku ? bySku.get(e.sku.toLowerCase()) : undefined;
      if (!line) throw new InventoryError(`Товару ${e.sku ?? e.productId} немає в цій інвентаризації`);
      if (e.counted != null && (!Number.isInteger(e.counted) || e.counted < 0 || e.counted > 1_000_000)) throw new InventoryError(`Кількість для ${line.sku} — ціле число від 0`);
      const expected = stockOf.has(String(line.productId)) ? stockOf.get(String(line.productId))! : line.expected;
      ops.push(
        this.d.prisma.inventoryLine.update({
          where: { id: line.id },
          data:
            e.counted == null
              ? { counted: null, diff: null, countedBy: null, countedAt: null }
              : { counted: e.counted, expected, diff: lineDiff({ expected, counted: e.counted }), countedBy: actor, countedAt: at },
        }),
      );
    }
    if (ops.length) await this.d.prisma.$transaction(ops);
    return (await this.get(id))!;
  }

  /** Закрити: застосувати різниці до залишків, зберегти звіт, надіслати підсумок адмінам (особисті). */
  async close(id: bigint, actor: string): Promise<{ inventory: InventoryWithLines; report: InventoryReport }> {
    const inv = await this.get(id);
    if (!inv) throw new InventoryError("Інвентаризацію не знайдено", 404);
    if (inv.status !== "OPEN") throw new InventoryError("Інвентаризацію вже закрито");
    if (!inv.lines.some((l) => l.counted != null)) throw new InventoryError("Ще нічого не пораховано");
    // Захоплюємо закриття (дві вкладки / бот і CRM одночасно — застосуємо лише раз).
    const claimed = await this.d.prisma.inventoryCount.updateMany({ where: { id, status: "OPEN" }, data: { status: "CLOSED", closedAt: this.now(), closedBy: actor } });
    if (!claimed.count) throw new InventoryError("Інвентаризацію вже закрито");
    const report = inventoryReport(inv.lines);
    const actorName = (await this.d.describe?.(actor).catch(() => null)) ?? null;
    const reason = `Інвентаризація ${inv.period}`;
    for (const l of inv.lines) {
      const d = lineDiff(l);
      if (d == null) continue;
      try {
        const cur = await this.d.prisma.product.findUnique({ where: { id: l.productId }, select: { stockQty: true } });
        if (!cur) continue;
        // Облік не вівся → залишок = пораховано; інакше — додаємо різницю до поточного (з урахуванням руху після підрахунку).
        const next = l.expected == null || cur.stockQty == null ? l.counted! : Math.max(0, cur.stockQty + d);
        if (next !== cur.stockQty) await this.d.stock.setQty(l.productId, next, reason, actor, { kind: "inventory", inventoryId: id, actorName });
      } catch (e) {
        log.error({ err: String(e), sku: l.sku }, "inventory.apply_failed");
      }
    }
    await this.d.prisma.inventoryCount.update({ where: { id }, data: { report: report as unknown as Prisma.InputJsonValue } });
    log.info({ id: String(id), counted: report.counted, diffUnits: report.diffUnits }, "inventory.closed");
    const dm = this.d.dm?.() ?? null;
    if (dm) await dm.sendEach(reportText(inv.period, report, this.crmUrl())).catch(() => undefined);
    return { inventory: (await this.get(id))!, report };
  }

  async cancel(id: bigint, actor: string): Promise<InventoryCount> {
    const r = await this.d.prisma.inventoryCount.updateMany({ where: { id, status: "OPEN" }, data: { status: "CANCELLED", closedAt: this.now(), closedBy: actor } });
    if (!r.count) throw new InventoryError("Відкритої інвентаризації з таким номером немає", 404);
    return (await this.d.prisma.inventoryCount.findUnique({ where: { id } }))!;
  }

  // ── Бот: адмін в особистому чаті ──────────────────────────

  /** Підсумок для /inventory: що пораховано, чого бракує. */
  async statusText(): Promise<string> {
    const inv = await this.current();
    if (!inv) return "Відкритої інвентаризації немає. Надішліть /inventory new — і я надішлю список залишків для підрахунку.";
    const done = inv.lines.filter((l) => l.counted != null).length;
    const left = inv.lines.filter((l) => l.counted == null).slice(0, 40).map((l) => `<code>${l.sku}</code>`);
    return [
      `📦 <b>Інвентаризація ${inv.period}</b>: пораховано ${done} з ${inv.lines.length}.`,
      left.length ? `Ще не пораховано: ${left.join(", ")}${inv.lines.length - done > left.length ? " …" : ""}` : "Усе пораховано — напишіть «готово», щоб закрити.",
      `Формат: <code>${inv.lines[0]?.sku ?? "q40-cream"} 5</code> (можна кілька рядків).`,
    ].join("\n");
  }

  /** Відкрити (або показати відкриту) з бота й надіслати список лише цьому адміну. */
  async openFromBot(actor: string): Promise<string> {
    const r = await this.open({ source: "manual", actor });
    if (!r) return "Не вдалося відкрити інвентаризацію.";
    return requestText(r.inventory.period, r.inventory.lines, this.crmUrl());
  }

  /**
   * Текст від адміна в особистому чаті. null — це не підрахунок (нехай обробляють інші).
   * Підрахунок — лише коли є відкрита інвентаризація і КОЖЕН рядок — «артикул кількість» з відомим артикулом.
   */
  async handleAdminText(text: string, actor: string): Promise<string | null> {
    const inv = await this.current();
    if (!inv) return null;
    if (isCloseCommand(text)) {
      try {
        const r = await this.close(inv.id, actor);
        return reportText(inv.period, r.report, this.crmUrl());
      } catch (e) {
        return `⚠️ ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const parsed = parseCountLines(text, inv.lines.map((l) => l.sku));
    if (!parsed.entries.length || parsed.bad.length) return null;
    if (parsed.unknown.length) return `⚠️ Не знаю артикул: ${parsed.unknown.map((s) => `<code>${s}</code>`).join(", ")}. Нічого не записав — перевірте й надішліть ще раз.`;
    const after = await this.record(inv.id, parsed.entries as CountEntry[], actor);
    const done = after.lines.filter((l) => l.counted != null).length;
    const lines = parsed.entries.map((e) => {
      const l = after.lines.find((x) => x.sku === e.sku)!;
      const d = l.diff ?? 0;
      return `• <code>${e.sku}</code>: ${e.counted}${l.expected != null ? ` (у системі ${l.expected}${d ? `, ${d > 0 ? "+" : ""}${d}` : ", збіг"})` : ""}`;
    });
    return [`📝 Записав ${parsed.entries.length}:`, ...lines, `Пораховано ${done} з ${after.lines.length}. Коли все — «готово».`].join("\n");
  }
}
