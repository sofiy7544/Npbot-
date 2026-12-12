/**
 * Публікація сторіс і постів через Graph API (перевірено за документацією Meta, грудень 2026):
 *
 *   Instagram (Content Publishing):
 *     POST /{ig-user-id}/media   image_url, caption | media_type=STORIES   → контейнер { id }
 *     GET  /{container-id}?fields=status_code                              → FINISHED / IN_PROGRESS / ERROR
 *     POST /{ig-user-id}/media_publish  creation_id                        → { id } опублікованого медіа
 *   Facebook-сторінка:
 *     пост:    POST /{page-id}/photos  url, caption                        → { id, post_id }
 *     сторіс:  POST /{page-id}/photos  url, published=false                → { id } (фото)
 *              POST /{page-id}/photo_stories  photo_id                     → { post_id }
 *
 * Канали публікуються незалежно: якщо Instagram вийшов, а Facebook ні — повтор торкнеться лише Facebook.
 * Без токена сторінки — mock: нічого не надсилає, повертає фейкові id (видно в CRM як «тест»).
 */
import { type MetaGraphClient, explainMetaError } from "./MetaGraphClient.js";
import { makeLogger } from "../../shared/logger.js";

const log = makeLogger("content.publish");

export type PublishChannel = "INSTAGRAM" | "FACEBOOK";
export type PublishedRef = { id: string; permalink?: string | null; mock?: boolean };
export type PublishCreds = { pageToken: string; pageId: string; igUserId: string };

export type PublishInput = {
  kind: "STORY" | "POST";
  caption: string;
  imageUrl: string;
  channels: PublishChannel[];
  /** Що вже опубліковано минулими спробами — не дублюємо. */
  done: Partial<Record<PublishChannel, PublishedRef>>;
};

export type PublishResult = {
  results: Partial<Record<PublishChannel, PublishedRef>>;
  errors: Partial<Record<PublishChannel, string>>;
};

export class ContentPublisher {
  constructor(
    private readonly graph: MetaGraphClient,
    private readonly creds: () => PublishCreds,
    private readonly opts: { pollIntervalMs?: number; pollAttempts?: number; sleep?: (ms: number) => Promise<void> } = {},
  ) {}

  get isMock(): boolean {
    return !this.creds().pageToken;
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const out: PublishResult = { results: {}, errors: {} };
    for (const ch of input.channels) {
      if (input.done[ch]) continue;
      try {
        out.results[ch] = this.isMock ? mockRef(ch) : ch === "INSTAGRAM" ? await this.instagram(input) : await this.facebook(input);
        log.info({ channel: ch, kind: input.kind, id: out.results[ch]!.id, mock: this.isMock }, "content.published");
      } catch (e) {
        out.errors[ch] = explainMetaError(e);
        log.warn({ channel: ch, kind: input.kind, err: out.errors[ch] }, "content.publish_failed");
      }
    }
    return out;
  }

  private detectedIg: { pageId: string; ig: string } | null = null;

  /** META_IG_USER_ID або Instagram, прив'язаний до сторінки (визначаємо один раз). */
  private async igId(): Promise<string> {
    const c = this.creds();
    if (c.igUserId === "off") throw new Error("Instagram відключено в CRM → «Налаштування»");
    if (c.igUserId) return c.igUserId;
    if (this.detectedIg?.pageId === c.pageId) return this.detectedIg.ig;
    const p = await this.graph
      .get<{ instagram_business_account?: { id: string } }>(c.pageId || "me", c.pageToken, { fields: "instagram_business_account" })
      .catch(() => ({}) as { instagram_business_account?: { id: string } });
    const ig = p.instagram_business_account?.id;
    if (!ig) throw new Error("До сторінки не прив'язано Instagram — перевірте «Маркетинг → Сторінки»");
    this.detectedIg = { pageId: c.pageId, ig };
    return ig;
  }

  private async instagram(input: PublishInput): Promise<PublishedRef> {
    const { pageToken } = this.creds();
    const ig = await this.igId();
    const container = await this.graph.post<{ id: string }>(`${ig}/media`, pageToken, {
      image_url: input.imageUrl,
      ...(input.kind === "STORY" ? { media_type: "STORIES" } : { caption: input.caption }),
    });
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const attempts = this.opts.pollAttempts ?? 12;
    let status = "IN_PROGRESS";
    for (let i = 0; i < attempts; i++) {
      const s = await this.graph.get<{ status_code?: string }>(container.id, pageToken, { fields: "status_code" });
      status = s.status_code ?? "FINISHED";
      if (status === "FINISHED") break;
      if (status === "ERROR" || status === "EXPIRED") throw new Error(`Instagram не прийняв картинку (статус ${status}). Перевірте, що PUBLIC_URL відкривається з інтернету.`);
      await sleep(this.opts.pollIntervalMs ?? 3000);
    }
    if (status !== "FINISHED") throw new Error("Instagram надто довго обробляє картинку — спробуємо ще раз пізніше");
    const media = await this.graph.post<{ id: string }>(`${ig}/media_publish`, pageToken, { creation_id: container.id });
    const permalink = await this.graph
      .get<{ permalink?: string }>(media.id, pageToken, { fields: "permalink" })
      .then((r) => r.permalink ?? null)
      .catch(() => null);
    return { id: media.id, permalink };
  }

  private async facebook(input: PublishInput): Promise<PublishedRef> {
    const { pageToken, pageId } = this.creds();
    if (!pageId) throw new Error("Не задано Facebook-сторінку (META_PAGE_ID)");
    if (input.kind === "POST") {
      const r = await this.graph.post<{ id: string; post_id?: string }>(`${pageId}/photos`, pageToken, { url: input.imageUrl, caption: input.caption });
      const postId = r.post_id ?? r.id;
      return { id: postId, permalink: `https://www.facebook.com/${postId}` };
    }
    const photo = await this.graph.post<{ id: string }>(`${pageId}/photos`, pageToken, { url: input.imageUrl, published: false });
    const story = await this.graph.post<{ post_id?: string; success?: boolean }>(`${pageId}/photo_stories`, pageToken, { photo_id: photo.id });
    return { id: story.post_id ?? photo.id, permalink: null };
  }
}

function mockRef(ch: PublishChannel): PublishedRef {
  return { id: `mock-${ch === "INSTAGRAM" ? "ig" : "fb"}-${Date.now().toString(36)}`, permalink: null, mock: true };
}
