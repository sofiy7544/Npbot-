/**
 * Тонкий клієнт Graph API для маркетингу (реклама, сторінки, публікації).
 * Токен передається в кожен виклик — так він може змінюватися без перезапуску (CRM → «Налаштування»).
 * fetch підміняється в тестах.
 */
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("meta.graph");

export class MetaApiError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    readonly subcode: number | null = null,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "MetaApiError";
  }

  /** Токен прострочений/відкликаний (190) або немає прав (10, 200–299). */
  get isAuth(): boolean {
    return this.code === 190 || this.code === 10 || (this.code !== null && this.code >= 200 && this.code < 300);
  }
}

type Params = Record<string, string | number | boolean | undefined | null>;

export type GraphFetch = typeof fetch;

export class MetaGraphClient {
  constructor(
    private readonly version: () => string,
    private readonly fetchImpl: GraphFetch = fetch,
  ) {}

  private url(path: string, params?: Params): string {
    const u = new URL(`https://graph.facebook.com/${this.version()}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    return u.toString();
  }

  async get<T = unknown>(path: string, token: string, params?: Params): Promise<T> {
    return this.call<T>("GET", this.url(path, params), token);
  }

  async post<T = unknown>(path: string, token: string, params?: Params): Promise<T> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null) body.set(k, String(v));
    return this.call<T>("POST", this.url(path), token, body);
  }

  private async call<T>(method: "GET" | "POST", url: string, token: string, body?: URLSearchParams): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
        body,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new MetaApiError(`Meta недоступна: ${e instanceof Error ? e.message : String(e)}`);
    }
    const json = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_user_title?: string };
    };
    if (!res.ok || json.error) {
      const e = json.error ?? {};
      const msg = e.error_user_msg || e.message || `HTTP ${res.status}`;
      log.warn({ method, path: new URL(url).pathname, status: res.status, code: e.code, sub: e.error_subcode, msg }, "meta.graph_error");
      throw new MetaApiError(msg, e.code ?? null, e.error_subcode ?? null, res.status);
    }
    return json as T;
  }
}

/** Зрозуміле пояснення помилки Meta для CRM. */
export function explainMetaError(e: unknown): string {
  if (e instanceof MetaApiError) {
    if (e.code === 190) return `Токен Meta недійсний або прострочений — перепідключіть Meta. (${e.message})`;
    if (e.code === 10 || (e.code !== null && e.code >= 200 && e.code < 300)) {
      return `Токену бракує дозволів — додайте їх у застосунку Meta й перевидайте токен. (${e.message})`;
    }
    if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613) return `Meta тимчасово обмежила запити — спробуйте за кілька хвилин. (${e.message})`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
