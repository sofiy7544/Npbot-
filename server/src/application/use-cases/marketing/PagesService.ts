/**
 * CRM → «Маркетинг» → «Сторінки»: що підключено (Facebook-сторінка, Instagram, рекламний акаунт),
 * чи працює токен, чи підписаний вебхук, і що зробити, якщо щось червоне. Кеш 5 хв.
 */
import type { Redis } from "ioredis";
import { type MetaGraphClient, explainMetaError } from "../../../infrastructure/meta/MetaGraphClient.js";
import type { AdsService } from "./AdsService.js";

export type MetaCreds = { pageToken: string; pageId: string; igUserId: string };

export type Check = { label: string; ok: boolean; hint?: string };
export type ConnectedPage = {
  kind: "FACEBOOK" | "INSTAGRAM" | "ADS";
  ok: boolean;
  name: string;
  handle: string | null;
  avatar: string | null;
  followers: number | null;
  posts: number | null;
  link: string | null;
  checks: Check[];
};

export type PagesStatus = { demo: boolean; items: ConnectedPage[]; updatedAt: string };

const CACHE_S = 300;

export class PagesService {
  constructor(
    private readonly d: {
      graph: MetaGraphClient;
      redis: Redis;
      creds: () => MetaCreds;
      ads: AdsService;
      /** Чи задані верифікаційний токен і App Secret (вебхук приймає події). */
      webhookConfigured: () => boolean;
    },
  ) {}

  async status(opts: { refresh?: boolean } = {}): Promise<PagesStatus> {
    const c = this.d.creds();
    const demo = !c.pageToken;
    const key = `pages:status:${demo ? "demo" : c.pageId || "me"}`;
    if (!opts.refresh) {
      const hit = await this.d.redis.get(key).catch(() => null);
      if (hit) return JSON.parse(hit) as PagesStatus;
    }
    const items = demo ? demoPages() : await this.live(c);
    items.push(await this.adsItem());
    const status: PagesStatus = { demo, items, updatedAt: new Date().toISOString() };
    await this.d.redis.set(key, JSON.stringify(status), "EX", CACHE_S).catch(() => null);
    return status;
  }

  private async live(c: MetaCreds): Promise<ConnectedPage[]> {
    const items: ConnectedPage[] = [];
    const igOff = c.igUserId === "off"; // Instagram відключено в CRM
    let igId = igOff ? "" : c.igUserId;
    // ── Facebook-сторінка
    try {
      const p = await this.d.graph.get<{
        id: string;
        name: string;
        fan_count?: number;
        followers_count?: number;
        link?: string;
        picture?: { data?: { url?: string } };
        instagram_business_account?: { id: string };
      }>(c.pageId || "me", c.pageToken, { fields: "id,name,fan_count,followers_count,link,picture{url},instagram_business_account" });
      if (!igOff) igId ||= p.instagram_business_account?.id ?? "";
      const subs = await this.d.graph
        .get<{ data: { subscribed_fields?: string[] }[] }>(`${p.id}/subscribed_apps`, c.pageToken)
        .catch(() => ({ data: [] }));
      const fields = new Set(subs.data.flatMap((s) => s.subscribed_fields ?? []));
      const checks: Check[] = [
        { label: "Токен сторінки робочий", ok: true },
        {
          label: "Застосунок підписаний на сторінку",
          ok: subs.data.length > 0,
          hint: subs.data.length ? undefined : "Meta for Developers → Messenger → Webhooks → «Add subscriptions» для сторінки",
        },
        {
          label: "Повідомлення приходять у CRM",
          ok: fields.has("messages") && this.d.webhookConfigured(),
          hint: !this.d.webhookConfigured()
            ? "На сервері не задано META_VERIFY_TOKEN / META_APP_SECRET"
            : fields.has("messages")
              ? undefined
              : "Увімкніть поле messages у підписці вебхука",
        },
        { label: "Instagram прив'язаний", ok: !!igId, hint: igId ? undefined : "Налаштування сторінки → Пов'язані акаунти → Instagram" },
      ];
      items.push({
        kind: "FACEBOOK",
        ok: checks.every((x) => x.ok),
        name: p.name,
        handle: null,
        avatar: p.picture?.data?.url ?? null,
        followers: p.followers_count ?? p.fan_count ?? null,
        posts: null,
        link: p.link ?? `https://facebook.com/${p.id}`,
        checks,
      });
    } catch (e) {
      items.push(broken("FACEBOOK", "Facebook-сторінка", explainMetaError(e)));
    }
    // ── Instagram
    if (igId) {
      try {
        const ig = await this.d.graph.get<{ username: string; name?: string; followers_count?: number; media_count?: number; profile_picture_url?: string }>(
          igId,
          c.pageToken,
          { fields: "username,name,followers_count,media_count,profile_picture_url" },
        );
        const canPublish = await this.d.graph
          .get<{ config?: { quota_total?: number }; quota_usage?: number; data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(
            `${igId}/content_publishing_limit`,
            c.pageToken,
            { fields: "quota_usage,config" },
          )
          .then((r) => ({ ok: true, used: r.data?.[0]?.quota_usage ?? r.quota_usage ?? 0, total: r.data?.[0]?.config?.quota_total ?? r.config?.quota_total ?? 100 }))
          .catch((e) => ({ ok: false, error: explainMetaError(e), used: 0, total: 0 }));
        const checks: Check[] = [
          { label: "Professional-акаунт підключено", ok: true },
          {
            label: canPublish.ok ? `Публікація дозволена (${canPublish.used}/${canPublish.total} за добу)` : "Публікація дозволена",
            ok: canPublish.ok,
            hint: canPublish.ok ? undefined : "Додайте токену дозвіл instagram_content_publish",
          },
          {
            label: "Direct приходить у CRM",
            ok: this.d.webhookConfigured(),
            hint: this.d.webhookConfigured() ? undefined : "Задайте META_VERIFY_TOKEN і META_APP_SECRET, підпишіть Instagram на вебхук",
          },
        ];
        items.push({
          kind: "INSTAGRAM",
          ok: checks.every((x) => x.ok),
          name: ig.name || ig.username,
          handle: `@${ig.username}`,
          avatar: ig.profile_picture_url ?? null,
          followers: ig.followers_count ?? null,
          posts: ig.media_count ?? null,
          link: `https://instagram.com/${ig.username}`,
          checks,
        });
      } catch (e) {
        items.push(broken("INSTAGRAM", "Instagram", explainMetaError(e)));
      }
    } else {
      items.push(broken("INSTAGRAM", "Instagram", "Не знайдено Instagram, прив'язаного до сторінки. Прив'яжіть його в налаштуваннях сторінки або задайте META_IG_USER_ID."));
    }
    return items;
  }

  private async adsItem(): Promise<ConnectedPage> {
    if (this.d.ads.isDemo) {
      return {
        kind: "ADS",
        ok: false,
        name: "Рекламний акаунт",
        handle: null,
        avatar: null,
        followers: null,
        posts: null,
        link: "https://adsmanager.facebook.com/",
        checks: [{ label: "Акаунт не підключено — показуються демо-дані", ok: false, hint: "Задайте META_AD_ACCOUNT_ID (номер з Ads Manager) і токен з ads_read" }],
      };
    }
    try {
      const a = await this.d.ads.account();
      const active = a?.status === 1;
      return {
        kind: "ADS",
        ok: active,
        name: a?.name ?? "Рекламний акаунт",
        handle: a ? `act_${a.id} · ${a.currency}` : null,
        avatar: null,
        followers: null,
        posts: null,
        link: a ? `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${a.id}` : null,
        checks: [
          { label: `Статус: ${a?.statusText ?? "—"}`, ok: active, hint: active ? undefined : "Перевірте оплату й обмеження в Ads Manager" },
          { label: `Витрачено за весь час: ${a?.amountSpent ?? 0} ${a?.currency ?? ""}`, ok: true },
        ],
      };
    } catch (e) {
      return broken("ADS", "Рекламний акаунт", explainMetaError(e));
    }
  }
}

function broken(kind: ConnectedPage["kind"], name: string, error: string): ConnectedPage {
  return { kind, ok: false, name, handle: null, avatar: null, followers: null, posts: null, link: null, checks: [{ label: "Не вдалося перевірити", ok: false, hint: error }] };
}

function demoPages(): ConnectedPage[] {
  const hint = "Демо: задайте META_PAGE_ACCESS_TOKEN і META_PAGE_ID на сервері";
  return [
    {
      kind: "FACEBOOK",
      ok: false,
      name: "StanSmay — оригінальні термокухлі Stanley",
      handle: null,
      avatar: null,
      followers: 1240,
      posts: null,
      link: null,
      checks: [{ label: "Токен сторінки не задано", ok: false, hint }],
    },
    {
      kind: "INSTAGRAM",
      ok: false,
      name: "Instagram магазину",
      handle: "@ваш_інстаграм",
      avatar: null,
      followers: 3480,
      posts: 126,
      link: null,
      checks: [{ label: "Не підключено", ok: false, hint }],
    },
  ];
}
