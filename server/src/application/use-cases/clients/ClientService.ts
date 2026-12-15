/**
 * Етап 10: «Клієнти» — профілі покупців, імпорт архіву Instagram, сегменти, аналітика, аудиторія Meta.
 *
 * Імпорт (лише власник, POST /api/crm/clients/import): JSON-масив до 5000 рядків
 *   { name, phones[], igName, igLogin, loginHint, city, npBranch, firstContact, lastContact, orderCount, source, tags[] }
 * Ідемпотентний: клієнт шукається за нормалізованим телефоном (+380…; основний або додаткові), рядки з
 * однаковим телефоном у файлі зливаються; порожні поля доповнюються, непорожні не перезаписуються;
 * перший контакт — найраніший, останній — найпізніший; замовлення з архіву — максимум (не сума), тож
 * повторний імпорт того самого файлу нічого не подвоює. Без телефону — за логіном Instagram, інакше пропуск.
 * Персональні дані в журнал (AuditLog) не пишемо — лише кількості.
 */
import type { Customer, Prisma, PrismaClient } from "@prisma/client";
import { clientDeleteBlock } from "../../../domain/bulk-rules.js";
import { z } from "zod";
import { Phone } from "../../../domain/value-objects/Phone.js";
import { audienceRow, computeSegments, csvCell, SEGMENTS } from "../../../domain/client-segments.js";
import { LOSS_LABEL, type LossReason } from "../../../domain/sales-playbook.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("clients");

export const IMPORT_MAX_ROWS = 5000;
export const ARCHIVE_SOURCE = "Instagram-архів 2025-2026";

const str = (max: number) => z.string().trim().max(max).nullable().optional();
const date = z
  .union([z.string().trim().max(40), z.null()])
  .optional()
  .transform((v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  });

export const ImportRowSchema = z
  .object({
    name: str(200),
    phones: z.array(z.string().trim().max(40)).max(10).optional(),
    /** Зручність: один телефон рядком — те саме, що phones: [phone]. */
    phone: str(40),
    igName: str(200),
    igLogin: str(100),
    loginHint: str(200),
    city: str(120),
    npBranch: str(300),
    firstContact: date,
    lastContact: date,
    orderCount: z.number().int().min(0).max(10_000).nullable().optional(),
    source: str(120),
    tags: z.array(z.string().trim().max(60)).max(30).optional(),
  })
  .strict();
export type ImportRow = z.infer<typeof ImportRowSchema>;

export class ClientError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type Merged = {
  phones: string[];
  name: string | null;
  igName: string | null;
  igLogin: string | null;
  loginHint: string | null;
  city: string | null;
  npBranch: string | null;
  first: Date | null;
  last: Date | null;
  orders: number;
  source: string | null;
  tags: string[];
};

const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
const minD = (a: Date | null, b: Date | null) => (a && b ? (a < b ? a : b) : (a ?? b));
const maxD = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
const normTag = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 60);
const login = (v: string | null | undefined) => blank(v)?.replace(/^@+/, "").toLowerCase().slice(0, 100) ?? null;

export type ClientFilter = { q?: string; segment?: string; city?: string; color?: string; loss?: string; source?: string; buyers?: boolean; page?: number; pageSize?: number; sort?: ClientSort; assigneeId?: bigint | null };

/** Редизайн, крок 5: сортування таблиці клієнтів. id — завжди останній ключ, щоб сторінки не перетасовувались. */
export const CLIENT_SORTS = ["recent", "new", "name", "orders", "spent", "lastOrder"] as const;
export type ClientSort = (typeof CLIENT_SORTS)[number];
export function clientOrderBy(sort: ClientSort = "recent"): Prisma.CustomerOrderByWithRelationInput[] {
  const last = { id: "desc" as const };
  switch (sort) {
    case "new": return [{ firstSeenAt: "desc" }, last];
    case "name": return [{ fullName: { sort: "asc", nulls: "last" } }, { igName: { sort: "asc", nulls: "last" } }, last];
    case "orders": return [{ totalOrders: "desc" }, { archiveOrders: "desc" }, last];
    case "spent": return [{ totalSpent: "desc" }, last];
    case "lastOrder": return [{ lastOrderAt: { sort: "desc", nulls: "last" } }, last];
    default: return [{ lastContactAt: { sort: "desc", nulls: "last" } }, last];
  }
}

export class ClientService {
  constructor(private readonly prisma: PrismaClient, private readonly now: () => Date = () => new Date()) {}

  /** Розбирає тіло запиту імпорту: масив (або {items|clients: [...]}) → рядки + помилки валідації. */
  static parseImport(body: unknown): { rows: ImportRow[]; invalid: Array<{ row: number; error: string }> } {
    const list = Array.isArray(body) ? body : Array.isArray((body as { items?: unknown })?.items) ? (body as { items: unknown[] }).items : Array.isArray((body as { clients?: unknown })?.clients) ? (body as { clients: unknown[] }).clients : null;
    if (!list) throw new ClientError("Очікується JSON-масив клієнтів");
    if (list.length > IMPORT_MAX_ROWS) throw new ClientError(`Забагато рядків: ${list.length} (максимум ${IMPORT_MAX_ROWS})`, 413);
    const rows: ImportRow[] = [];
    const invalid: Array<{ row: number; error: string }> = [];
    list.forEach((raw, i) => {
      const r = ImportRowSchema.safeParse(raw);
      if (r.success) rows.push(r.data);
      else if (invalid.length < 50) invalid.push({ row: i, error: r.error.issues.map((x) => `${x.path.join(".") || "row"}: ${x.message}`).join("; ") });
      else invalid.push({ row: i, error: "invalid" });
    });
    return { rows, invalid };
  }

  async import(rows: ImportRow[], actor: string, invalid = 0) {
    const now = this.now();
    // 1) Рядок → нормалізовані телефони; злиття рядків з однаковим телефоном (або логіном без телефону).
    const merged: Merged[] = [];
    const byPhone = new Map<string, Merged>();
    const byLogin = new Map<string, Merged>();
    let noContact = 0;
    let mergedRows = 0;
    for (const r of rows) {
      const phones = [...new Set([...(r.phones ?? []), ...(r.phone ? [r.phone] : [])].map((p) => Phone.tryParse(p)?.value).filter((p): p is string => !!p))];
      const ig = login(r.igLogin);
      if (!phones.length && !ig) {
        noContact++;
        continue;
      }
      const row: Merged = {
        phones,
        name: blank(r.name),
        igName: blank(r.igName),
        igLogin: ig,
        loginHint: blank(r.loginHint),
        city: blank(r.city),
        npBranch: blank(r.npBranch),
        first: r.firstContact ?? null,
        last: r.lastContact ?? null,
        orders: r.orderCount ?? 0,
        source: blank(r.source),
        tags: (r.tags ?? []).map(normTag).filter(Boolean),
      };
      const target = phones.map((p) => byPhone.get(p)).find(Boolean) ?? (!phones.length && ig ? byLogin.get(ig) : undefined);
      if (target) {
        mergedRows++;
        target.phones = union(target.phones, phones);
        target.name ??= row.name;
        target.igName ??= row.igName;
        target.igLogin ??= row.igLogin;
        target.loginHint ??= row.loginHint;
        target.city ??= row.city;
        target.npBranch ??= row.npBranch;
        target.first = minD(target.first, row.first);
        target.last = maxD(target.last, row.last);
        target.orders = Math.max(target.orders, row.orders);
        target.source ??= row.source;
        target.tags = union(target.tags, row.tags);
        for (const p of target.phones) byPhone.set(p, target);
        if (target.igLogin) byLogin.set(target.igLogin, target);
        continue;
      }
      merged.push(row);
      for (const p of phones) byPhone.set(p, row);
      if (ig) byLogin.set(ig, row);
    }

    // 2) Наявні клієнти за будь-яким із телефонів / логіном — одним запитом на 1000 телефонів.
    const allPhones = [...byPhone.keys()];
    const logins = [...byLogin.keys()];
    const existing: Customer[] = [];
    for (let i = 0; i < Math.max(allPhones.length, 1); i += 1000) {
      const chunk = allPhones.slice(i, i + 1000);
      if (!chunk.length) break;
      existing.push(...(await this.prisma.customer.findMany({ where: { OR: [{ phone: { in: chunk } }, { phones: { hasSome: chunk } }] } })));
    }
    if (logins.length) existing.push(...(await this.prisma.customer.findMany({ where: { igLogin: { in: logins } } })));
    const custByPhone = new Map<string, Customer>();
    const custByLogin = new Map<string, Customer>();
    for (const c of existing.sort((a, b) => Number(a.id - b.id))) {
      for (const p of [c.phone, ...c.phones]) if (p && !custByPhone.has(p)) custByPhone.set(p, c);
      if (c.igLogin && !custByLogin.has(c.igLogin)) custByLogin.set(c.igLogin, c);
    }

    // 3) Створити / доповнити.
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let conflicts = 0;
    const touched: bigint[] = [];
    for (const m of merged) {
      const hits = [...new Set(m.phones.map((p) => custByPhone.get(p)).filter((c): c is Customer => !!c))];
      const c = hits[0] ?? (m.igLogin ? custByLogin.get(m.igLogin) : undefined);
      if (hits.length > 1) conflicts++; // телефони вже в різних клієнтів — доповнюємо першого, не зливаємо
      const source = m.source ?? ARCHIVE_SOURCE;
      if (!c) {
        // Основний телефон — перший, що ще не зайнятий (унікальний індекс).
        const primary = m.phones[0] ?? null;
        const row = await this.prisma.customer.create({
          data: {
            phone: primary,
            phones: m.phones.slice(1),
            fullName: m.name,
            cityName: m.city,
            igName: m.igName,
            igLogin: m.igLogin,
            loginHint: m.loginHint,
            npBranch: m.npBranch,
            firstContactAt: m.first,
            lastContactAt: m.last,
            archiveOrders: m.orders,
            source,
            tags: m.tags,
            importedAt: now,
          },
        });
        created++;
        touched.push(row.id);
        for (const p of m.phones) custByPhone.set(p, row);
        continue;
      }
      const extra = m.phones.filter((p) => p !== c.phone && !c.phones.includes(p));
      const data: Prisma.CustomerUpdateInput = {};
      if (extra.length) data.phones = union(c.phones, extra).slice(0, 10);
      if (!c.phone && m.phones[0] && !extra.includes(m.phones[0])) data.phone = m.phones[0];
      if (!c.fullName && m.name) data.fullName = m.name;
      if (!c.cityName && m.city) data.cityName = m.city;
      if (!c.igName && m.igName) data.igName = m.igName;
      if (!c.igLogin && m.igLogin) data.igLogin = m.igLogin;
      if (!c.loginHint && m.loginHint) data.loginHint = m.loginHint;
      if (!c.npBranch && m.npBranch) data.npBranch = m.npBranch;
      const first = minD(c.firstContactAt, m.first);
      const last = maxD(c.lastContactAt, m.last);
      if (first?.getTime() !== c.firstContactAt?.getTime()) data.firstContactAt = first;
      if (last?.getTime() !== c.lastContactAt?.getTime()) data.lastContactAt = last;
      if (m.orders > c.archiveOrders) data.archiveOrders = m.orders;
      if (!c.source) data.source = source;
      const tags = union(c.tags, m.tags);
      if (tags.length !== c.tags.length) data.tags = tags;
      if (!Object.keys(data).length) {
        unchanged++;
        continue;
      }
      data.importedAt = now;
      const row = await this.prisma.customer.update({ where: { id: c.id }, data });
      updated++;
      touched.push(row.id);
      for (const p of [row.phone, ...row.phones]) if (p) custByPhone.set(p, row);
    }
    await this.recompute(touched);
    const imported = await this.prisma.customer.count({ where: { importedAt: { not: null } } });
    const result = { received: rows.length + invalid, valid: rows.length, invalid, created, updated, unchanged, mergedRows, conflicts, skippedNoContact: noContact, importedTotal: imported };
    await this.prisma.auditLog.create({ data: { action: "clients.import", entityType: "Customer", after: { by: actor, ...result } } }).catch(() => undefined);
    log.info(result, "clients.imported");
    return result;
  }

  /** Перерахувати сегменти, кольори й причину втрати (правила). */
  async recompute(ids: bigint[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = await this.prisma.customer.findMany({
        where: { id: { in: chunk } },
        include: {
          orders: { select: { comment: true, status: true, items: { select: { qty: true, color: true } } }, take: 50 },
          conversations: { select: { lossReason: true, messages: { where: { direction: "IN" }, orderBy: { createdAt: "desc" }, take: 30, select: { text: true } } }, take: 5 },
        },
      });
      for (const c of rows) {
        const orders = c.orders.filter((o) => o.status !== "CANCELLED");
        const res = computeSegments({
          tags: c.tags,
          texts: [...orders.map((o) => o.comment ?? ""), ...c.conversations.flatMap((cv) => cv.messages.map((m) => m.text).reverse())].filter(Boolean),
          qtys: orders.flatMap((o) => o.items.map((it) => it.qty)),
          orders: orders.length + c.archiveOrders,
          colors: orders.flatMap((o) => o.items.map((it) => it.color)),
          lossReason: c.conversations.map((cv) => cv.lossReason).find(Boolean) ?? c.lossReason,
        });
        await this.prisma.customer.update({ where: { id: c.id }, data: { segments: res.segments, favColors: res.favColors, lossReason: res.lossReason, segmentsAt: this.now() } });
        n++;
      }
    }
    return n;
  }

  /** Фоново: клієнти без сегментів або з новими замовленнями / повідомленнями. */
  async recomputeStale(limit = 300): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT c.id FROM "Customer" c
      WHERE c."segmentsAt" IS NULL
         OR c."lastOrderAt" > c."segmentsAt"
         OR EXISTS (SELECT 1 FROM "Conversation" v WHERE v."customerId" = c.id AND v."lastMessageAt" > c."segmentsAt")
      ORDER BY c.id DESC LIMIT ${limit}`;
    return this.recompute(rows.map((r) => r.id));
  }

  private where(f: ClientFilter): Prisma.CustomerWhereInput {
    const and: Prisma.CustomerWhereInput[] = [];
    if (f.assigneeId !== undefined) and.push({ assigneeId: f.assigneeId });
    if (f.q?.trim()) {
      const q = f.q.trim();
      const digits = q.replace(/\D/g, "");
      and.push({
        OR: [
          { fullName: { contains: q, mode: "insensitive" } },
          { igName: { contains: q, mode: "insensitive" } },
          { igLogin: { contains: q.replace(/^@/, ""), mode: "insensitive" } },
          { loginHint: { contains: q, mode: "insensitive" } },
          ...(digits.length >= 5 ? [{ phone: { contains: digits } }, { phones: { hasSome: [Phone.tryParse(q)?.value ?? `+${digits}`] } }] : []),
        ],
      });
    }
    if (f.segment) and.push({ segments: { has: f.segment } });
    if (f.city) and.push({ cityName: { equals: f.city, mode: "insensitive" } });
    if (f.color) and.push({ favColors: { has: f.color } });
    if (f.loss) and.push({ lossReason: f.loss });
    if (f.source) and.push({ source: f.source });
    if (f.buyers) and.push({ OR: [{ totalOrders: { gt: 0 } }, { archiveOrders: { gt: 0 } }] });
    return and.length ? { AND: and } : {};
  }

  async list(f: ClientFilter) {
    const pageSize = Math.min(Math.max(f.pageSize ?? 50, 1), 200);
    const page = Math.max(f.page ?? 1, 1);
    const where = this.where(f);
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        orderBy: clientOrderBy(f.sort),
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, fullName: true, phone: true, phones: true, igName: true, igLogin: true, loginHint: true, cityName: true, npBranch: true,
          firstContactAt: true, lastContactAt: true, firstSeenAt: true, lastOrderAt: true, totalOrders: true, archiveOrders: true, totalSpent: true,
          source: true, tags: true, segments: true, favColors: true, lossReason: true, optOut: true, importedAt: true,
          assigneeId: true, assignee: { select: { id: true, name: true } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);
    return { items: items.map((c) => ({ ...c, orders: c.totalOrders + c.archiveOrders, lossLabel: c.lossReason ? (LOSS_LABEL[c.lossReason as LossReason] ?? c.lossReason) : null })), total, page, pageSize };
  }

  /** Картка «Клієнти» в аналітиці: розміри сегментів, міста, кольори, причини втрати. */
  async analytics() {
    const [total, buyers, imported, optOut, segRows, cityRows, colorRows, lossRows] = await Promise.all([
      this.prisma.customer.count(),
      this.prisma.customer.count({ where: { OR: [{ totalOrders: { gt: 0 } }, { archiveOrders: { gt: 0 } }] } }),
      this.prisma.customer.count({ where: { importedAt: { not: null } } }),
      this.prisma.customer.count({ where: { optOut: true } }),
      this.prisma.$queryRaw<Array<{ k: string; n: bigint }>>`SELECT unnest(segments) AS k, COUNT(*) AS n FROM "Customer" GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ k: string; n: bigint }>>`SELECT initcap(trim("cityName")) AS k, COUNT(*) AS n FROM "Customer" WHERE coalesce(trim("cityName"), '') <> '' GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
      this.prisma.$queryRaw<Array<{ k: string; n: bigint }>>`SELECT unnest("favColors") AS k, COUNT(*) AS n FROM "Customer" GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
      this.prisma.$queryRaw<Array<{ k: string; n: bigint }>>`SELECT "lossReason" AS k, COUNT(*) AS n FROM "Customer" WHERE "lossReason" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
    ]);
    const seg = new Map(segRows.map((r) => [r.k, Number(r.n)]));
    return {
      total,
      buyers,
      imported,
      optOut,
      segments: SEGMENTS.map((s) => ({ key: s, count: seg.get(s) ?? 0 })),
      cities: cityRows.map((r) => ({ key: r.k, count: Number(r.n) })),
      colors: colorRows.map((r) => ({ key: r.k, count: Number(r.n) })),
      loss: lossRows.map((r) => ({ key: r.k, label: LOSS_LABEL[r.k as LossReason] ?? r.k, count: Number(r.n) })),
    };
  }

  /**
   * Meta Custom Audience (CSV: phone, fn, ln, ct, country). За замовчуванням — лише покупці; ті, хто
   * просив не писати (optOut), не вивантажуються ніколи. У журнал — лише кількість.
   */
  async audienceCsv(opts: { buyersOnly: boolean }, actor: string): Promise<{ csv: string; rows: number }> {
    const rows = await this.prisma.customer.findMany({
      where: {
        optOut: false,
        phone: { not: null },
        ...(opts.buyersOnly ? { OR: [{ totalOrders: { gt: 0 } }, { archiveOrders: { gt: 0 } }] } : {}),
      },
      select: { phone: true, fullName: true, cityName: true },
      orderBy: { id: "asc" },
    });
    const seen = new Set<string>();
    const lines = ["phone,fn,ln,ct,country"];
    for (const c of rows) {
      const r = audienceRow(c);
      if (!r || seen.has(r.phone)) continue;
      seen.add(r.phone);
      lines.push([r.phone, r.fn, r.ln, r.ct, r.country].map(csvCell).join(","));
    }
    const count = lines.length - 1;
    await this.prisma.auditLog
      .create({ data: { action: "clients.audience_export", entityType: "Customer", after: { by: actor, rows: count, buyersOnly: opts.buyersOnly } } })
      .catch(() => undefined);
    log.info({ rows: count, buyersOnly: opts.buyersOnly }, "clients.audience_export");
    return { csv: `${lines.join("\n")}\n`, rows: count };
  }

  async setOptOut(id: bigint, optOut: boolean): Promise<boolean> {
    const r = await this.prisma.customer.updateMany({ where: { id }, data: { optOut } });
    return r.count > 0;
  }

  async setTags(id: bigint, tags: string[]): Promise<Customer | null> {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c) return null;
    await this.prisma.customer.update({ where: { id }, data: { tags: [...new Set(tags.map(normTag).filter(Boolean))].slice(0, 30) } });
    await this.recompute([id]);
    return this.prisma.customer.findUnique({ where: { id } });
  }

  // ── Етап 7: масові дії ─────────────────────────────────────
  /** Додати / прибрати теги в кількох клієнтів; сегменти перераховуються (вони залежать від тегів). */
  async bulkTags(ids: bigint[], add: string[], remove: string[]): Promise<Array<{ id: string; ok: boolean; reason?: string }>> {
    const addN = add.map(normTag).filter(Boolean);
    const rmN = new Set(remove.map(normTag).filter(Boolean));
    const rows = await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, tags: true } });
    const found = new Map(rows.map((r) => [String(r.id), r]));
    const out: Array<{ id: string; ok: boolean; reason?: string }> = [];
    const changed: bigint[] = [];
    for (const id of ids) {
      const c = found.get(String(id));
      if (!c) { out.push({ id: String(id), ok: false, reason: "не знайдено" }); continue; }
      const next = [...new Set([...c.tags.filter((t) => !rmN.has(t)), ...addN])].slice(0, 30);
      if (next.length === c.tags.length && next.every((t, i) => t === c.tags[i])) { out.push({ id: String(id), ok: false, reason: "без змін" }); continue; }
      await this.prisma.customer.update({ where: { id }, data: { tags: next } });
      changed.push(id);
      out.push({ id: String(id), ok: true });
    }
    if (changed.length) await this.recompute(changed);
    return out;
  }

  async assign(ids: bigint[], assigneeId: bigint | null): Promise<Array<{ id: string; ok: boolean; reason?: string }>> {
    const rows = await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, assigneeId: true } });
    const found = new Map(rows.map((r) => [String(r.id), r]));
    const todo = rows.filter((r) => r.assigneeId !== assigneeId).map((r) => r.id);
    if (todo.length) await this.prisma.customer.updateMany({ where: { id: { in: todo } }, data: { assigneeId } });
    return ids.map((id) => {
      const c = found.get(String(id));
      if (!c) return { id: String(id), ok: false, reason: "не знайдено" };
      return c.assigneeId === assigneeId ? { id: String(id), ok: false, reason: "без змін" } : { id: String(id), ok: true };
    });
  }

  /**
   * Видаляє лише «порожніх» клієнтів (без замовлень, архівних замовлень, діалогів і відправлень).
   * Перевірка й видалення — в одній транзакції з умовою в самому DELETE, тож замовлення, що з'явилось
   * між перевіркою й видаленням, не загубиться (такого клієнта просто не буде видалено).
   */
  async deleteEmpty(ids: bigint[]): Promise<Array<{ id: string; ok: boolean; reason?: string }>> {
    const rows = await this.prisma.customer.findMany({
      where: { id: { in: ids } },
      select: { id: true, archiveOrders: true, _count: { select: { orders: true, conversations: true, shipments: true } } },
    });
    const found = new Map(rows.map((r) => [String(r.id), r]));
    const out: Array<{ id: string; ok: boolean; reason?: string }> = [];
    for (const id of ids) {
      const c = found.get(String(id));
      if (!c) { out.push({ id: String(id), ok: false, reason: "не знайдено" }); continue; }
      const block = clientDeleteBlock({ orders: c._count.orders, archiveOrders: c.archiveOrders, conversations: c._count.conversations, shipments: c._count.shipments });
      if (block) { out.push({ id: String(id), ok: false, reason: block }); continue; }
      const r = await this.prisma.customer.deleteMany({
        where: { id, archiveOrders: 0, orders: { none: {} }, conversations: { none: {} }, shipments: { none: {} } },
      });
      out.push(r.count ? { id: String(id), ok: true } : { id: String(id), ok: false, reason: "з'явилися зв'язані дані" });
    }
    return out;
  }

}
