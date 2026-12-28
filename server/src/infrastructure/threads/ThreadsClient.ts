/**
 * Threads API (Meta), перевірено за документацією developers.facebook.com/docs/threads, грудень 2026.
 * Домен API — graph.threads.com (старий graph.threads.net теж відповідає), версія v1.0.
 *
 *   OAuth:     https://threads.com/oauth/authorize?client_id&redirect_uri&scope&response_type=code&state
 *              POST /oauth/access_token  client_id, client_secret, grant_type=authorization_code, redirect_uri, code
 *                → { access_token, user_id }  (короткий токен, 1 год; user_id може перевищувати 2^53 — беремо з /me)
 *              GET  /access_token?grant_type=th_exchange_token&client_secret&access_token     → 60 днів
 *              GET  /refresh_access_token?grant_type=th_refresh_token&access_token            → ще 60 днів
 *                (лише токен, старший за 24 год і ще чинний)
 *   Профіль:   GET /v1.0/me?fields=id,username,name,threads_profile_picture_url
 *              GET /v1.0/{user-id}/threads_insights?metric=followers_count → data[].total_value.value
 *   Пости:     GET /v1.0/me/threads?fields=id,text,timestamp,permalink,media_type
 *   Публікація:POST /v1.0/{user-id}/threads  media_type=TEXT|IMAGE, text, image_url, reply_to_id → { id } контейнера
 *              GET  /v1.0/{container-id}?fields=status,error_message  → FINISHED | IN_PROGRESS | ERROR | EXPIRED | PUBLISHED
 *              POST /v1.0/{user-id}/threads_publish  creation_id → { id } медіа
 *   Відповіді: GET /v1.0/{media-id}/replies?fields=…   (верхній рівень; для власних постів)
 *   Статистика:GET /v1.0/{media-id}/insights?metric=views,likes,replies,reposts,quotes
 *   Пошук:     GET /v1.0/keyword_search?q&search_type=TOP|RECENT&fields&limit (≤100)
 *              Без схваленого threads_keyword_search — шукає лише серед власних постів. Ліміт 2200 запитів / 24 год.
 *   oEmbed:    GET /v1.0/oembed?url=<https://www.threads.com/@user/post/CODE>[&maxwidth][&theme]
 *              → { type:"rich", version, html, provider_name:"Threads", provider_url, width }
 *              З 03.03.2026 — без токена (changelog); раніше — app token «TH|<app_id>|<app_secret>».
 *              1000 запитів / год. УВАГА (умови Meta): дані oEmbed — ЛИШЕ для показу поста на сторінці;
 *              витягувати, зберігати чи аналізувати їх (зокрема ШІ) заборонено. Тому сервер показує
 *              пост у CRM, а текст для ШІ вставляє власник.
 *
 * Токен ніколи не потрапляє в текст помилки (маскується).
 */
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("threads.api");

export const THREADS_SCOPES = [
  "threads_basic",
  "threads_content_publish",
  "threads_manage_replies",
  "threads_read_replies",
  "threads_manage_insights",
] as const;
/** Потрібен «Threads-спостерігачу» (пошук чужих постів і відповіді під ними) — окреме схвалення Meta. */
export const THREADS_SEARCH_SCOPE = "threads_keyword_search";
/** Дозволи на App Review (етап 8): запитуються при вході лише з галочкою «+ дозволи для App Review» —
 *  спершу їх треба додати в Use case «Access the Threads API», інакше Threads покаже «Invalid scope». */
export const THREADS_REVIEW_SCOPES = [THREADS_SEARCH_SCOPE, "threads_manage_mentions"] as const;

export const THREADS_GRAPH = "https://graph.threads.com";
export const THREADS_AUTHORIZE = "https://threads.com/oauth/authorize";
const V = "v1.0";

export class ThreadsApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | null = null,
    readonly subcode: number | null = null,
  ) {
    super(message);
  }
  /** Токен недійсний / прострочений / відкликаний. */
  get isAuth(): boolean {
    return this.status === 401 || this.code === 190;
  }
  /** Немає дозволу (scope не схвалено, не тестувальник, чужий пост). */
  get isPermission(): boolean {
    return this.code === 10 || this.code === 200 || (this.code !== null && this.code >= 200 && this.code < 300) || this.status === 403;
  }
}

export type ThreadsMe = { id: string; username: string; name?: string; threads_profile_picture_url?: string };
export type ThreadsMedia = {
  id: string;
  text?: string;
  timestamp?: string;
  permalink?: string;
  media_type?: string;
  username?: string;
  has_replies?: boolean;
  is_reply?: boolean;
  is_reply_owned_by_me?: boolean;
  reply_audience?: string;
  root_post?: { id: string };
  replied_to?: { id: string };
  hide_status?: string;
};
export type ContainerStatus = "FINISHED" | "IN_PROGRESS" | "ERROR" | "EXPIRED" | "PUBLISHED";

const mask = (s: string) => s.replace(/(access_token=|client_secret=)[^&\s"]+/g, "$1••••").replace(/\b(TH|IG)[A-Za-z0-9]{20,}/g, "••••").replace(/\bTH\|\d+\|[A-Za-z0-9]+/g, "TH|••••");

export class ThreadsClient {
  constructor(
    private readonly opts: { fetch?: typeof fetch; base?: string; timeoutMs?: number } = {},
  ) {}

  private get f(): typeof fetch {
    return this.opts.fetch ?? fetch;
  }

  private url(path: string): string {
    const base = (this.opts.base ?? THREADS_GRAPH).replace(/\/+$/, "");
    return `${base}/${path.replace(/^\/+/, "")}`;
  }

  private async call<T>(method: "GET" | "POST", path: string, params: Record<string, string | number | boolean | undefined>): Promise<{ json: T; text: string }> {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    const qs = new URLSearchParams(clean);
    const url = method === "GET" ? `${this.url(path)}?${qs}` : this.url(path);
    let res: Response;
    try {
      res = await this.f(url, {
        method,
        headers: method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : undefined,
        body: method === "POST" ? qs.toString() : undefined,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
      });
    } catch (e) {
      throw new ThreadsApiError(`Threads недоступний: ${mask(e instanceof Error ? e.message : String(e))}`, 0);
    }
    const text = await res.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    const j = json as {
      error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string };
      error_type?: string;
      error_message?: string;
      code?: number;
    };
    if (!res.ok || j.error || j.error_type) {
      const msg = j.error?.error_user_msg || j.error?.message || j.error_message || `HTTP ${res.status}`;
      const code = j.error?.code ?? (typeof j.code === "number" ? j.code : null);
      log.warn({ path: path.split("?")[0], status: res.status, code }, "threads.api_error");
      throw new ThreadsApiError(mask(msg), res.status || 400, code, j.error?.error_subcode ?? null);
    }
    return { json: json as T, text };
  }

  get<T>(path: string, token: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
    return this.call<T>("GET", path, { ...params, access_token: token }).then((r) => r.json);
  }

  post<T>(path: string, token: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
    return this.call<T>("POST", path, { ...params, access_token: token }).then((r) => r.json);
  }

  // ── OAuth ─────────────────────────────────────────────────
  authorizeUrl(appId: string, redirectUri: string, state: string, scopes: readonly string[] = THREADS_SCOPES): string {
    const q = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, scope: scopes.join(","), response_type: "code", state });
    return `${THREADS_AUTHORIZE}?${q}`;
  }

  /** code → короткий токен (1 год). user_id читаємо з сирого тексту рядком (може бути > 2^53). */
  async exchangeCode(v: { appId: string; secret: string; redirectUri: string; code: string }): Promise<{ token: string; userId: string | null }> {
    const r = await this.call<{ access_token: string }>("POST", "oauth/access_token", {
      client_id: v.appId,
      client_secret: v.secret,
      grant_type: "authorization_code",
      redirect_uri: v.redirectUri,
      code: v.code.replace(/#_$/, ""),
    });
    const userId = r.text.match(/"user_id"\s*:\s*"?(\d+)"?/)?.[1] ?? null;
    return { token: r.json.access_token, userId };
  }

  /** Короткий → довгий (60 днів). */
  async longLived(secret: string, shortToken: string): Promise<{ token: string; expiresIn: number }> {
    const r = await this.get<{ access_token: string; expires_in?: number }>("access_token", shortToken, { grant_type: "th_exchange_token", client_secret: secret });
    return { token: r.access_token, expiresIn: Number(r.expires_in ?? 5_184_000) };
  }

  /** Подовжити довгий токен ще на 60 днів (токен має бути старшим за 24 год). */
  async refresh(longToken: string): Promise<{ token: string; expiresIn: number }> {
    const r = await this.get<{ access_token: string; expires_in?: number }>("refresh_access_token", longToken, { grant_type: "th_refresh_token" });
    return { token: r.access_token, expiresIn: Number(r.expires_in ?? 5_184_000) };
  }

  // ── Профіль і пости ───────────────────────────────────────
  me(token: string): Promise<ThreadsMe> {
    return this.get<ThreadsMe>(`${V}/me`, token, { fields: "id,username,name,threads_profile_picture_url" });
  }

  async followers(userId: string, token: string): Promise<number | null> {
    const r = await this.get<{ data?: { name: string; total_value?: { value: number } }[] }>(`${V}/${userId}/threads_insights`, token, { metric: "followers_count" });
    return r.data?.find((d) => d.name === "followers_count")?.total_value?.value ?? null;
  }

  async posts(token: string, limit = 10): Promise<ThreadsMedia[]> {
    const r = await this.get<{ data?: ThreadsMedia[] }>(`${V}/me/threads`, token, { fields: "id,text,timestamp,permalink,media_type", limit });
    return r.data ?? [];
  }

  async replies(mediaId: string, token: string): Promise<ThreadsMedia[]> {
    const r = await this.get<{ data?: ThreadsMedia[] }>(`${V}/${mediaId}/replies`, token, {
      fields: "id,text,username,timestamp,permalink,has_replies,is_reply_owned_by_me,root_post,replied_to,hide_status",
      reverse: "false",
    });
    return r.data ?? [];
  }

  /** Метрики поста: views, likes, replies, reposts, quotes. */
  async insights(mediaId: string, token: string): Promise<Record<string, number>> {
    const r = await this.get<{ data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }>(`${V}/${mediaId}/insights`, token, {
      metric: "views,likes,replies,reposts,quotes",
    });
    const out: Record<string, number> = {};
    for (const d of r.data ?? []) out[d.name] = Number(d.values?.[0]?.value ?? d.total_value?.value ?? 0);
    return out;
  }

  async search(token: string, q: string, opts: { type?: "TOP" | "RECENT"; limit?: number; since?: number } = {}): Promise<ThreadsMedia[]> {
    const r = await this.get<{ data?: ThreadsMedia[] }>(`${V}/keyword_search`, token, {
      q,
      search_type: opts.type ?? "TOP",
      fields: "id,text,media_type,permalink,timestamp,username,has_replies,is_reply,root_post,replied_to",
      limit: opts.limit ?? 25,
      since: opts.since,
    });
    return r.data ?? [];
  }

  /**
   * Пости, де згадали наш акаунт (GET /{user-id}/mentions, дозвіл threads_manage_mentions).
   * Без схвалення Meta (advanced access) повертає лише згадки від тестувальників застосунку.
   */
  async mentions(userId: string, token: string, limit = 50): Promise<ThreadsMedia[]> {
    const r = await this.get<{ data?: ThreadsMedia[] }>(`${V}/${userId}/mentions`, token, { fields: "id,text,username,permalink,timestamp", limit });
    return r.data ?? [];
  }

  /**
   * oEmbed — HTML вбудованого поста (лише для показу в CRM, не для аналізу й не для збереження).
   * Спершу без токена; якщо Threads вимагає — з app token (TH|app_id|app_secret).
   */
  async oembed(url: string, appToken?: string | null, opts: { maxwidth?: number } = {}): Promise<{ html: string; providerName: string | null; width: number | null }> {
    const params = { url, maxwidth: opts.maxwidth ?? 540 };
    let r: { html?: string; provider_name?: string; width?: number };
    try {
      r = (await this.call<{ html?: string; provider_name?: string; width?: number }>("GET", `${V}/oembed`, params)).json;
    } catch (e) {
      const needsToken = e instanceof ThreadsApiError && (e.isAuth || e.status === 400 || e.status === 401 || e.status === 403) && !!appToken;
      if (!needsToken) throw e;
      r = (await this.call<{ html?: string; provider_name?: string; width?: number }>("GET", `${V}/oembed`, { ...params, access_token: appToken! })).json;
    }
    if (!r.html) throw new ThreadsApiError("oEmbed не повернув HTML поста", 502);
    return { html: r.html, providerName: r.provider_name ?? null, width: typeof r.width === "number" ? r.width : null };
  }

  // ── Публікація ────────────────────────────────────────────
  async createContainer(
    userId: string,
    token: string,
    v: { mediaType: "TEXT" | "IMAGE"; text?: string; imageUrl?: string; replyToId?: string; topic?: string },
  ): Promise<string> {
    const r = await this.post<{ id: string }>(`${V}/${userId}/threads`, token, {
      media_type: v.mediaType,
      text: v.text,
      image_url: v.mediaType === "IMAGE" ? v.imageUrl : undefined,
      reply_to_id: v.replyToId,
      topic_tag: v.topic,
    });
    return r.id;
  }

  async containerStatus(id: string, token: string): Promise<{ status: ContainerStatus; error: string | null }> {
    const r = await this.get<{ status?: ContainerStatus; error_message?: string }>(`${V}/${id}`, token, { fields: "status,error_message" });
    return { status: r.status ?? "FINISHED", error: r.error_message ?? null };
  }

  async publishContainer(userId: string, token: string, creationId: string): Promise<string> {
    const r = await this.post<{ id: string }>(`${V}/${userId}/threads_publish`, token, { creation_id: creationId });
    return r.id;
  }

  /** Один наш пост: текст і посилання (перевірка після публікації). */
  async media(mediaId: string, token: string): Promise<ThreadsMedia> {
    return this.get<ThreadsMedia>(`${V}/${mediaId}`, token, { fields: "id,text,timestamp,permalink,media_type" });
  }

  async permalink(mediaId: string, token: string): Promise<string | null> {
    return this.get<{ permalink?: string }>(`${V}/${mediaId}`, token, { fields: "permalink" })
      .then((r) => r.permalink ?? null)
      .catch(() => null);
  }
}
