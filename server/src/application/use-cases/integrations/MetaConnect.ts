/**
 * Етап 5: «Підключити через Facebook» (OAuth) і ручне підключення токена Meta.
 *
 * Потік:
 *   1. CRM (власник) → start(): одноразовий state у Redis (10 хв) → посилання на діалог входу Facebook.
 *   2. Facebook → GET /api/integrations/meta/callback?code&state → перевірка state (CSRF) →
 *      обмін code на токен → довгостроковий токен користувача (~60 днів) → збережено зашифрованим.
 *   3. CRM показує сторінки, Instagram-акаунти й рекламні акаунти (assets) — без токенів.
 *   4. Власник обирає → select(): токен сторінки береться на сервері, сторінка підписується на вебхук
 *      (POST /{page_id}/subscribed_apps), усе зберігається; сервер одразу працює з новими значеннями.
 */
import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import type { MetaGraphClient } from "../../../infrastructure/meta/MetaGraphClient.js";
import type { IntegrationKey, RuntimeConfig } from "../../../infrastructure/config/RuntimeConfig.js";

// Дозволи, увімкнені у застосунку Meta: вхідні повідомлення (Messenger + Instagram Direct),
// публікація (пости/сторіс у Facebook та Instagram) і реклама (Marketing API). ads_management —
// суперсет, що покриває і читання реклами; окремого ads_read сценарій Marketing API не пропонує,
// тож його не запитуємо, інакше Meta відхилить вхід як Invalid Scopes.
export const META_SCOPES = [
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
  "instagram_manage_messages",
  "instagram_content_publish",
  "ads_management",
  "business_management",
] as const;

/**
 * 18.12.2026: коментарі під постами (Instagram + Facebook): читати й відповідати з CRM. Запитуються лише за
 * явною згодою («Підключити з коментарями»): якщо дозволів немає у застосунку Meta, Meta відхилить увесь вхід.
 */
export const META_COMMENT_SCOPES = ["instagram_manage_comments", "pages_manage_engagement", "pages_read_user_content"] as const;

/**
 * Події сторінки: повідомлення, кнопки, ехо (відповіді менеджера в Instagram / Business Suite — щоб ІІ не писав
 * поверх людини), прихід з реклами «Написати». feed (коментарі Facebook) — окремо, лише з дозволами коментарів.
 */
export const WEBHOOK_FIELDS = ["messages", "messaging_postbacks", "message_echoes", "messaging_referrals"];
export const WEBHOOK_FEED_FIELD = "feed";
/** Підписки застосунку (не сторінки): Instagram шле ехо в messages, коментарі — у comments. */
export const APP_WEBHOOK_FIELDS = {
  page: ["messages", "messaging_postbacks", "message_echoes", "messaging_referrals", "feed"],
  instagram: ["messages", "messaging_postbacks", "messaging_referral", "comments"],
} as const;

export class MetaConnectError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type MetaAssets = {
  user: { id: string; name: string } | null;
  pages: { id: string; name: string; picture: string | null; tasks: string[]; instagram: { id: string; username: string | null; picture: string | null } | null }[];
  adAccounts: { id: string; name: string; currency: string | null; status: number | null }[];
};

type PageRow = {
  id: string;
  name: string;
  access_token?: string;
  tasks?: string[];
  picture?: { data?: { url?: string } };
  instagram_business_account?: { id: string; username?: string; profile_picture_url?: string };
};

export class MetaConnect {
  constructor(
    private readonly d: {
      graph: MetaGraphClient;
      redis: Redis;
      runtime: RuntimeConfig;
      publicUrl: () => string;
      graphVersion: () => string;
    },
  ) {}

  redirectUri(): string {
    return `${this.d.publicUrl().replace(/\/+$/, "")}/api/integrations/meta/callback`;
  }

  webhookUrl(): string {
    return `${this.d.publicUrl().replace(/\/+$/, "")}/webhooks/meta`;
  }

  /** Посилання на вхід через Facebook. */
  async start(actor: string, opts: { comments?: boolean } = {}): Promise<{ url: string; redirectUri: string }> {
    const appId = this.d.runtime.get("META_APP_ID");
    if (!appId) throw new MetaConnectError("Спершу вкажіть App ID застосунку Meta");
    if (!this.d.runtime.get("META_APP_SECRET")) throw new MetaConnectError("Спершу вкажіть App Secret застосунку Meta");
    if (!/^https:\/\//.test(this.d.publicUrl())) throw new MetaConnectError("PUBLIC_URL сервера має бути з https://");
    const state = randomBytes(24).toString("base64url");
    await this.d.redis.set(`meta:oauth:${state}`, actor, "EX", 600);
    const q = new URLSearchParams({
      client_id: appId,
      redirect_uri: this.redirectUri(),
      state,
      response_type: "code",
      scope: [...META_SCOPES, ...(opts.comments ? META_COMMENT_SCOPES : [])].join(","),
    });
    return { url: `https://www.facebook.com/${this.d.graphVersion()}/dialog/oauth?${q}`, redirectUri: this.redirectUri() };
  }

  /** Обробка повернення з Facebook. Повертає, хто розпочав підключення. */
  async callback(q: { code?: string; state?: string; error?: string; error_description?: string }): Promise<{ actor: string }> {
    if (!q.state || !/^[\w-]{20,64}$/.test(q.state)) throw new MetaConnectError("Невірний запит (state)", 400);
    const actor = await this.d.redis.getdel(`meta:oauth:${q.state}`);
    if (!actor) throw new MetaConnectError("Посилання застаріло або вже використане — почніть підключення знову", 400);
    if (q.error) throw new MetaConnectError(q.error_description || "Вхід через Facebook скасовано", 400);
    if (!q.code) throw new MetaConnectError("Facebook не передав код авторизації", 400);
    const appId = this.d.runtime.get("META_APP_ID");
    const secret = this.d.runtime.get("META_APP_SECRET");
    const short = await this.d.graph.get<{ access_token: string }>("oauth/access_token", "", {
      client_id: appId,
      client_secret: secret,
      redirect_uri: this.redirectUri(),
      code: q.code,
    });
    const long = await this.d.graph
      .get<{ access_token: string }>("oauth/access_token", "", {
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: secret,
        fb_exchange_token: short.access_token,
      })
      .catch(() => short); // не вдалося подовжити — працюємо з коротким, власник побачить строк
    await this.d.runtime.set({ META_USER_TOKEN: long.access_token }, actor, "integration.connect");
    return { actor };
  }

  /** Ручний токен: сторінки — зберігаємо одразу; користувача — далі вибір сторінки. */
  async manualToken(token: string, actor: string): Promise<{ kind: "page" | "user"; name: string }> {
    const me = await this.d.graph.get<{ id: string; name?: string; metadata?: { type?: string } }>("me", token, { fields: "id,name", metadata: "1" });
    const kind = me.metadata?.type === "page" ? "page" : "user";
    if (kind === "page") {
      await this.d.runtime.set({ META_PAGE_ACCESS_TOKEN: token, META_PAGE_ID: me.id }, actor);
      await this.subscribe(me.id, token).catch(() => undefined);
    } else {
      await this.d.runtime.set({ META_USER_TOKEN: token }, actor);
    }
    return { kind, name: me.name ?? me.id };
  }

  private userToken(): string {
    const t = this.d.runtime.get("META_USER_TOKEN");
    if (!t) throw new MetaConnectError("Спершу увійдіть через Facebook або вставте токен користувача");
    return t;
  }

  /** Сторінки, Instagram і рекламні акаунти, до яких має доступ користувач. Токени не повертаються. */
  async assets(): Promise<MetaAssets> {
    const token = this.userToken();
    const [me, pages, ads] = await Promise.all([
      this.d.graph.get<{ id: string; name: string }>("me", token, { fields: "id,name" }).catch(() => null),
      this.pages(token),
      this.d.graph
        .get<{ data: { account_id: string; name: string; currency?: string; account_status?: number }[] }>("me/adaccounts", token, {
          fields: "account_id,name,currency,account_status",
          limit: "50",
        })
        .then((r) => r.data)
        .catch(() => []),
    ]);
    return {
      user: me,
      pages: pages.map((p) => ({
        id: p.id,
        name: p.name,
        picture: p.picture?.data?.url ?? null,
        tasks: p.tasks ?? [],
        instagram: p.instagram_business_account
          ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username ?? null, picture: p.instagram_business_account.profile_picture_url ?? null }
          : null,
      })),
      adAccounts: ads.map((a) => ({ id: a.account_id, name: a.name, currency: a.currency ?? null, status: a.account_status ?? null })),
    };
  }

  /** Обрати сторінку (+ Instagram, + рекламний акаунт). Підписує сторінку на вебхук. */
  async select(
    pick: { pageId: string; instagram?: boolean; adAccountId?: string | null },
    actor: string,
  ): Promise<{ page: string; instagram: string | null; adAccount: string | null; subscribed: boolean; verifyTokenCreated: boolean }> {
    const token = this.userToken();
    const page = (await this.pages(token)).find((p) => p.id === pick.pageId);
    if (!page) throw new MetaConnectError("Сторінку не знайдено серед доступних цьому акаунту", 404);
    if (!page.access_token) throw new MetaConnectError("Facebook не видав токен сторінки — потрібні права адміністратора сторінки", 403);
    const ig = pick.instagram === false ? null : page.instagram_business_account?.id ?? null;
    const values: Partial<Record<IntegrationKey, string>> = {
      META_PAGE_ACCESS_TOKEN: page.access_token,
      META_PAGE_ID: page.id,
      META_IG_USER_ID: ig ?? "off",
    };
    if (pick.adAccountId) {
      values.META_AD_ACCOUNT_ID = pick.adAccountId;
      values.META_ADS_TOKEN = token; // реклама читається токеном користувача (у токена сторінки немає ads_read)
    }
    let verifyTokenCreated = false;
    if (!this.d.runtime.get("META_VERIFY_TOKEN")) {
      values.META_VERIFY_TOKEN = randomBytes(24).toString("base64url");
      verifyTokenCreated = true;
    }
    await this.d.runtime.set(values, actor);
    const subscribed = await this.subscribe(page.id, page.access_token).then(
      () => true,
      () => false,
    );
    await this.subscribeApp().catch(() => undefined);
    return { page: page.name, instagram: page.instagram_business_account?.username ?? ig, adAccount: pick.adAccountId ?? null, subscribed, verifyTokenCreated };
  }

  /** POST /{page_id}/subscribed_apps — без цього Meta не шле повідомлення на вебхук. */
  async subscribe(pageId: string, pageToken: string): Promise<{ comments: boolean }> {
    // Спершу з коментарями Facebook (feed); немає дозволу — без них, щоб не втратити повідомлення.
    try {
      await this.d.graph.post(`${pageId}/subscribed_apps`, pageToken, { subscribed_fields: [...WEBHOOK_FIELDS, WEBHOOK_FEED_FIELD].join(",") });
      return { comments: true };
    } catch {
      await this.d.graph.post(`${pageId}/subscribed_apps`, pageToken, { subscribed_fields: WEBHOOK_FIELDS.join(",") });
      return { comments: false };
    }
  }

  /**
   * 18.12.2026: підписки застосунку на вебхук (об'єкти page та instagram) — POST /{app-id}/subscriptions з токеном
   * застосунку. Поле, на яке застосунку бракує дозволу, Meta відхиляє — тож пробуємо по одному, без нього.
   */
  async subscribeApp(): Promise<{ page: string[]; instagram: string[]; failed: string[] }> {
    const appId = this.d.runtime.get("META_APP_ID"), secret = this.d.runtime.get("META_APP_SECRET");
    const verify = this.d.runtime.get("META_VERIFY_TOKEN");
    if (!appId || !secret || !verify) throw new MetaConnectError("Потрібні App ID, App Secret і Verify token");
    if (!/^https:\/\//.test(this.d.publicUrl())) throw new MetaConnectError("PUBLIC_URL сервера має бути з https://");
    const appToken = `${appId}|${secret}`;
    const done = { page: [] as string[], instagram: [] as string[], failed: [] as string[] };
    for (const object of ["page", "instagram"] as const) {
      const ok: string[] = [];
      for (const f of APP_WEBHOOK_FIELDS[object]) {
        try {
          await this.d.graph.post(`${appId}/subscriptions`, appToken, { object, callback_url: this.webhookUrl(), verify_token: verify, fields: [...ok, f].join(",") });
          ok.push(f);
        } catch {
          done.failed.push(`${object}.${f}`);
        }
      }
      done[object] = ok;
    }
    return done;
  }

  /** Оновити всі підписки (сторінка + застосунок) без повторного входу — кнопка в CRM. */
  async resubscribe(): Promise<{ pageComments: boolean; app: { page: string[]; instagram: string[]; failed: string[] } }> {
    const pageId = this.d.runtime.get("META_PAGE_ID"), token = this.d.runtime.get("META_PAGE_ACCESS_TOKEN");
    if (!pageId || !token) throw new MetaConnectError("Спершу підключіть сторінку Facebook");
    const page = await this.subscribe(pageId, token);
    const app = await this.subscribeApp();
    return { pageComments: page.comments, app };
  }

  private async pages(token: string): Promise<PageRow[]> {
    const r = await this.d.graph.get<{ data: PageRow[] }>("me/accounts", token, {
      fields: "id,name,access_token,tasks,picture{url},instagram_business_account{id,username,profile_picture_url}",
      limit: "50",
    });
    return r.data ?? [];
  }
}
