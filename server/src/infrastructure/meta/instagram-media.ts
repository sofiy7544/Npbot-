/** Останні пости нашого Instagram із лічильником коментарів (офіційний Graph API, досить instagram_basic). */
import type { IgMedia } from "../../domain/daily-tasks.js";
import type { MetaGraphClient } from "./MetaGraphClient.js";

type Raw = { id: string; permalink?: string; caption?: string; comments_count?: number; timestamp?: string };

/** null — Instagram не підключено (немає токена, відключено в CRM або не прив'язано до сторінки). */
export async function recentInstagramMedia(
  graph: Pick<MetaGraphClient, "get">,
  c: { pageToken: string; pageId: string; igUserId: string },
  limit = 30,
): Promise<IgMedia[] | null> {
  if (!c.pageToken || c.igUserId === "off") return null;
  const ig =
    c.igUserId ||
    (await graph.get<{ instagram_business_account?: { id: string } }>(c.pageId || "me", c.pageToken, { fields: "instagram_business_account" })).instagram_business_account?.id;
  if (!ig) return null;
  const r = await graph.get<{ data?: Raw[] }>(`${ig}/media`, c.pageToken, { fields: "id,permalink,caption,comments_count,timestamp", limit });
  return (r.data ?? []).map((m) => ({
    id: m.id,
    url: m.permalink ?? "",
    caption: m.caption ?? "",
    comments: m.comments_count ?? 0,
    at: new Date((m.timestamp ?? "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2") || 0),
  }));
}
