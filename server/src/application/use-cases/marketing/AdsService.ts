/**
 * CRM → «Маркетинг» → «Реклама»: скільки витрачено, що це дало, кнопка паузи кампанії.
 *
 * Дані — з Meta Marketing API (Insights + Campaigns), замовлення — з нашої бази за той самий період
 * (джерело Instagram / Facebook / Threads). Відповідь кешується в Redis на 10 хв.
 * Без рекламного акаунта чи токена — connected=false. Демо-дані (позначка demo=true) — лише поза продакшеном
 * (`demoAllowed`), і вони НІКОЛИ не потрапляють у витрати, ROAS, ціну замовлення, щоденні знімки («Огляд»)
 * чи «Аналітику» (етап 11: власник бачив 485 ₴ / 5 302 ₴ демо-витрат як справжні).
 */
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { type MetaGraphClient, explainMetaError } from "../../../infrastructure/meta/MetaGraphClient.js";
import { addDays, kyivDate, kyivMidnight } from "../../../shared/kyiv-time.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("ads");

export type AdsPeriod = "today" | "7d" | "30d";
export const ADS_PERIODS: readonly AdsPeriod[] = ["today", "7d", "30d"];
export type AdsCreds = { accountId: string; token: string } | null;

export type ActionStat = { action_type: string; value: string };
export type InsightsRow = {
  campaign_id?: string;
  campaign_name?: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  clicks?: string;
  ctr?: string;
  cpc?: string;
  actions?: ActionStat[];
};

export type Metrics = {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  /** % */
  ctr: number;
  cpc: number;
  messages: number;
  leads: number;
  purchases: number;
  /** Результати = переписки + ліди + покупки. */
  results: number;
};

export type CampaignStat = Metrics & {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
};

export type AdsAccount = {
  id: string;
  name: string;
  currency: string;
  status: number;
  statusText: string;
  amountSpent: number;
  balance: number;
};

export type AdsSummary = {
  /** Рекламний акаунт підключено (справжні цифри Meta). */
  connected: boolean;
  /** Показано приклад (лише поза продакшеном, коли акаунт не підключено). */
  demo: boolean;
  period: AdsPeriod;
  range: { since: string; until: string };
  account: AdsAccount | null;
  totals: Metrics;
  campaigns: CampaignStat[];
  orders: { count: number; revenue: number };
  costPerOrder: number | null;
  /** Виручка / витрати. */
  roas: number | null;
  updatedAt: string;
  error?: string;
};

const MESSAGE_ACTIONS = ["onsite_conversion.messaging_conversation_started_7d"];
const LEAD_ACTIONS = ["lead", "onsite_conversion.lead_grouped"];
const PURCHASE_ACTIONS = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];

const num = (v: string | number | undefined | null): number => {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Беремо перший тип дії, що є (варіанти покупок дублюють одне одного). */
function firstAction(actions: ActionStat[] | undefined, types: string[]): number {
  for (const t of types) {
    const a = actions?.find((x) => x.action_type === t);
    if (a) return num(a.value);
  }
  return 0;
}

export function mapMetrics(row: InsightsRow | undefined): Metrics {
  const messages = firstAction(row?.actions, MESSAGE_ACTIONS);
  const leads = firstAction(row?.actions, LEAD_ACTIONS);
  const purchases = firstAction(row?.actions, PURCHASE_ACTIONS);
  const spend = round2(num(row?.spend));
  const clicks = num(row?.clicks);
  const impressions = num(row?.impressions);
  return {
    spend,
    impressions,
    reach: num(row?.reach),
    clicks,
    ctr: row?.ctr !== undefined ? round2(num(row.ctr)) : impressions ? round2((clicks / impressions) * 100) : 0,
    cpc: row?.cpc !== undefined ? round2(num(row.cpc)) : clicks ? round2(spend / clicks) : 0,
    messages,
    leads,
    purchases,
    results: messages + leads + purchases,
  };
}

export function emptyMetrics(): Metrics {
  return mapMetrics(undefined);
}

/** Бюджети й суми акаунта Meta віддає в мінімальних одиницях (копійки). */
export const minorToMajor = (v: string | number | undefined | null): number | null =>
  v === undefined || v === null || v === "" ? null : round2(num(v) / 100);

export function costPerOrder(spend: number, orders: number): number | null {
  return orders > 0 ? round2(spend / orders) : null;
}

const ACCOUNT_STATUS: Record<number, string> = {
  1: "активний",
  2: "вимкнений",
  3: "є несплачений рахунок",
  7: "на перевірці Meta",
  8: "очікує оплати",
  9: "пільговий період",
  100: "закривається",
  101: "закритий",
};

export function periodRange(period: AdsPeriod, now: Date = new Date()): { since: string; until: string } {
  const until = kyivDate(now);
  const days = period === "today" ? 0 : period === "7d" ? 6 : 29;
  return { since: addDays(until, -days), until };
}

const CACHE_S = 600;
const ORDER_SOURCES = ["INSTAGRAM", "FACEBOOK", "THREADS"] as const;

export type AdsDeps = {
  prisma: PrismaClient;
  redis: Redis;
  graph: MetaGraphClient;
  creds: () => AdsCreds;
  /** Чи можна показувати демо-приклад без акаунта. У продакшені — ні (main.container: NODE_ENV !== "production"). */
  demoAllowed?: boolean;
  now?: () => Date;
};

export class AdsService {
  constructor(private readonly d: AdsDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  /** Рекламний акаунт не підключено (історична назва: «демо-режим»). */
  get isDemo(): boolean {
    return this.d.creds() === null;
  }

  get demoAllowed(): boolean {
    return this.d.demoAllowed ?? true;
  }

  private cacheKey(period: AdsPeriod): string {
    const c = this.d.creds();
    return `ads:summary:${c ? c.accountId : "demo"}:${period}`;
  }

  async invalidate(): Promise<void> {
    await this.d.redis.del(...ADS_PERIODS.map((p) => this.cacheKey(p))).catch(() => 0);
  }

  async summary(period: AdsPeriod, opts: { refresh?: boolean } = {}): Promise<AdsSummary> {
    const key = this.cacheKey(period);
    if (!opts.refresh) {
      const hit = await this.d.redis.get(key).catch(() => null);
      if (hit) {
        try {
          return JSON.parse(hit) as AdsSummary;
        } catch {
          /* битий кеш — перерахуємо */
        }
      }
    }
    const range = periodRange(period, this.now());
    const orders = await this.orders(range.since);
    const c = this.d.creds();
    let base: Pick<AdsSummary, "account" | "totals" | "campaigns" | "error">;
    if (!c) base = this.demoAllowed ? await this.demo(range) : { account: null, totals: emptyMetrics(), campaigns: [] };
    else {
      try {
        base = await this.live(c, range);
      } catch (e) {
        log.warn({ err: String(e) }, "ads.summary_failed");
        base = { account: null, totals: emptyMetrics(), campaigns: [], error: explainMetaError(e) };
      }
    }
    // Демо-витрати не рахуються в ціну замовлення й окупність — лише справжні.
    const realSpend = c ? base.totals.spend : 0;
    const summary: AdsSummary = {
      connected: !!c,
      demo: !c && this.demoAllowed,
      period,
      range,
      ...base,
      orders,
      costPerOrder: c ? costPerOrder(realSpend, orders.count) : null,
      roas: realSpend > 0 ? round2(orders.revenue / realSpend) : null,
      updatedAt: this.now().toISOString(),
    };
    if (!summary.error) await this.d.redis.set(key, JSON.stringify(summary), "EX", CACHE_S).catch(() => null);
    return summary;
  }

  private async orders(since: string): Promise<{ count: number; revenue: number }> {
    const r = await this.d.prisma.order.aggregate({
      where: { createdAt: { gte: kyivMidnight(since) }, status: { not: "CANCELLED" }, source: { in: [...ORDER_SOURCES] } },
      _count: { _all: true },
      _sum: { total: true },
    });
    return { count: r._count._all, revenue: r._sum.total ?? 0 };
  }

  async account(): Promise<AdsAccount | null> {
    const c = this.d.creds();
    if (!c) return demoAccount();
    const a = await this.d.graph.get<{ id: string; name: string; currency: string; account_status: number; amount_spent?: string; balance?: string }>(
      `act_${c.accountId}`,
      c.token,
      { fields: "name,currency,account_status,amount_spent,balance" },
    );
    return {
      id: c.accountId,
      name: a.name,
      currency: a.currency,
      status: a.account_status,
      statusText: ACCOUNT_STATUS[a.account_status] ?? `статус ${a.account_status}`,
      amountSpent: minorToMajor(a.amount_spent) ?? 0,
      balance: minorToMajor(a.balance) ?? 0,
    };
  }

  private async live(c: NonNullable<AdsCreds>, range: { since: string; until: string }) {
    const time_range = JSON.stringify(range);
    const fields = "spend,impressions,reach,clicks,ctr,cpc,actions";
    const [account, total, byCampaign, list] = await Promise.all([
      this.account(),
      this.d.graph.get<{ data: InsightsRow[] }>(`act_${c.accountId}/insights`, c.token, { level: "account", fields, time_range }),
      this.d.graph.get<{ data: InsightsRow[] }>(`act_${c.accountId}/insights`, c.token, {
        level: "campaign",
        fields: `campaign_id,campaign_name,${fields}`,
        time_range,
        limit: 200,
      }),
      this.d.graph.get<{ data: { id: string; name: string; status: string; effective_status: string; daily_budget?: string; lifetime_budget?: string }[] }>(
        `act_${c.accountId}/campaigns`,
        c.token,
        { fields: "id,name,status,effective_status,daily_budget,lifetime_budget", limit: 200 },
      ),
    ]);
    const stats = new Map(byCampaign.data.map((r) => [r.campaign_id, r]));
    const campaigns: CampaignStat[] = list.data
      .filter((x) => x.effective_status !== "DELETED" && x.effective_status !== "ARCHIVED")
      .map((x) => ({
        id: x.id,
        name: x.name,
        status: x.status,
        effectiveStatus: x.effective_status,
        dailyBudget: minorToMajor(x.daily_budget),
        lifetimeBudget: minorToMajor(x.lifetime_budget),
        ...mapMetrics(stats.get(x.id)),
      }));
    return { account, totals: mapMetrics(total.data[0]), campaigns: sortCampaigns(campaigns) };
  }

  /** Пауза / увімкнення кампанії. Лише власник (перевіряє маршрут). */
  async setCampaignStatus(campaignId: string, status: "PAUSED" | "ACTIVE", actor: string): Promise<void> {
    const c = this.d.creds();
    if (c) await this.d.graph.post(campaignId, c.token, { status });
    else await this.d.redis.hset("ads:demo:status", campaignId, status);
    await this.d.prisma.auditLog
      .create({ data: { action: `ads.campaign_${status.toLowerCase()}`, entityType: "MetaCampaign", after: { campaignId, status, by: actor, demo: !c } } })
      .catch((e) => log.warn({ err: String(e) }, "ads.audit_failed"));
    log.info({ campaignId, status, actor, demo: !c }, "ads.campaign_status");
    await this.invalidate();
  }

  // ── Щоденний знімок витрат (для «Огляду») ─────────────────

  async snapshot(): Promise<void> {
    const c = this.d.creds();
    const today = kyivDate(this.now());
    if (!c) {
      // Без акаунта знімків немає. Старі демо-рядки (до етапу 11) прибираємо, щоб вони не потрапили в «Огляд» / «Аналітику».
      await this.d.prisma.adSpendDaily.deleteMany({ where: { accountId: DEMO_ACCOUNT } });
      return;
    }
    const acc = await this.account();
    for (const day of [addDays(today, -1), today]) {
      const r = await this.d.graph.get<{ data: InsightsRow[] }>(`act_${c.accountId}/insights`, c.token, {
        level: "account",
        fields: "spend,impressions,clicks,actions",
        time_range: JSON.stringify({ since: day, until: day }),
      });
      await this.upsertDay(c.accountId, day, mapMetrics(r.data[0]), acc?.currency ?? "UAH");
    }
  }

  private upsertDay(accountId: string, day: string, m: Metrics, currency: string) {
    const data = { spend: m.spend, currency, impressions: Math.round(m.impressions), clicks: Math.round(m.clicks), results: Math.round(m.results) };
    return this.d.prisma.adSpendDaily.upsert({
      where: { accountId_day: { accountId, day } },
      create: { accountId, day, ...data },
      update: data,
    });
  }

  /** Витрати сьогодні з останнього знімка (без запиту до Meta). */
  async today(): Promise<{ spend: number; currency: string; results: number; demo: boolean } | null> {
    const c = this.d.creds();
    if (!c) return null; // реклама не підключена — жодних цифр
    const row = await this.d.prisma.adSpendDaily.findUnique({
      where: { accountId_day: { accountId: c.accountId, day: kyivDate(this.now()) } },
    });
    if (!row) return null;
    return { spend: Number(row.spend), currency: row.currency, results: row.results, demo: false };
  }

  // ── Демо ──────────────────────────────────────────────────

  private async demo(range: { since: string; until: string }) {
    const days: string[] = [];
    for (let d = range.since; d <= range.until; d = addDays(d, 1)) days.push(d);
    const overrides = (await this.d.redis.hgetall("ads:demo:status").catch(() => ({}))) as Record<string, string>;
    const campaigns: CampaignStat[] = DEMO_CAMPAIGNS.map((dc, i) => {
      const status = overrides[dc.id] ?? dc.status;
      const rows = days.map((day) => demoDay(day, dc.weight, i));
      const sum = sumMetrics(status === "ACTIVE" ? rows : rows.map((r, k) => (k === rows.length - 1 ? emptyMetrics() : r)));
      return { id: dc.id, name: dc.name, status, effectiveStatus: status, dailyBudget: dc.budget, lifetimeBudget: null, ...sum };
    });
    return { account: demoAccount(), totals: sumMetrics(campaigns), campaigns: sortCampaigns(campaigns) };
  }
}

function sortCampaigns(list: CampaignStat[]): CampaignStat[] {
  return list.sort((a, b) => (a.effectiveStatus === "ACTIVE" ? 0 : 1) - (b.effectiveStatus === "ACTIVE" ? 0 : 1) || b.spend - a.spend);
}

export function sumMetrics(rows: Metrics[]): Metrics {
  const s = rows.reduce(
    (a, r) => ({
      spend: a.spend + r.spend,
      impressions: a.impressions + r.impressions,
      reach: a.reach + r.reach,
      clicks: a.clicks + r.clicks,
      messages: a.messages + r.messages,
      leads: a.leads + r.leads,
      purchases: a.purchases + r.purchases,
    }),
    { spend: 0, impressions: 0, reach: 0, clicks: 0, messages: 0, leads: 0, purchases: 0 },
  );
  return {
    ...s,
    spend: round2(s.spend),
    ctr: s.impressions ? round2((s.clicks / s.impressions) * 100) : 0,
    cpc: s.clicks ? round2(s.spend / s.clicks) : 0,
    results: s.messages + s.leads + s.purchases,
  };
}

/** accountId демо-рядків AdSpendDaily до етапу 11 — у витрати не рахуються ніде. */
export const DEMO_ACCOUNT = "demo";

const DEMO_CAMPAIGNS = [
  { id: "demo-1", name: "Quencher 40oz — повідомлення в Direct", status: "ACTIVE", budget: 400, weight: 1 },
  { id: "demo-2", name: "Ретаргетинг відвідувачів сайту", status: "ACTIVE", budget: 250, weight: 0.6 },
  { id: "demo-3", name: "Новинки IceFlow — охоплення", status: "PAUSED", budget: 150, weight: 0.35 },
];

function demoAccount(): AdsAccount {
  return { id: "demo", name: "Демо-акаунт (підключіть свій)", currency: "UAH", status: 1, statusText: "демо", amountSpent: 18_430, balance: 0 };
}

/** Детермінований «випадковий» день: однаковий для тієї ж дати — цифри не стрибають між оновленнями. */
function demoDay(day: string, weight: number, salt = 0): Metrics {
  let h = 2166136261 ^ salt;
  for (const ch of day) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const r = ((h >>> 0) % 1000) / 1000;
  const spend = round2((280 + r * 220) * weight);
  const impressions = Math.round(spend * (21 + r * 6));
  const clicks = Math.round(impressions * (0.012 + r * 0.008));
  const messages = Math.round(clicks * (0.09 + r * 0.05));
  return mapMetrics({
    spend: String(spend),
    impressions: String(impressions),
    reach: String(Math.round(impressions * 0.72)),
    clicks: String(clicks),
    actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: String(messages) }],
  });
}
