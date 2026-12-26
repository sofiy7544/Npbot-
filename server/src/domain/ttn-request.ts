/**
 * 26.12.2026: запит на ТТН, що чекає «✅» у групі Posta, — щоб CRM показувала його, а не ще одну кнопку «Створити ТТН».
 * Чисте правило за журналом замовлення (ttn_requested → ttn_approved / ttn_rejected).
 */
/** Запит, на який ніхто не відповів за цей час, не діє: у CRM натискають «Створити ТТН» ще раз. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
export const TTN_REQUEST_EVENTS = ["ttn_requested", "ttn_approved", "ttn_rejected"] as const;

export type TtnRequestState = { state: "pending" | "expired" | "rejected"; at: Date };

export function ttnRequestState(events: ReadonlyArray<{ id: bigint; type: string; createdAt: Date }>, now: Date): TtnRequestState | null {
  let last: { id: bigint; type: string; createdAt: Date } | null = null;
  for (const e of events) if ((TTN_REQUEST_EVENTS as readonly string[]).includes(e.type) && (!last || e.id > last.id)) last = e;
  if (!last || last.type === "ttn_approved") return null;
  if (last.type === "ttn_rejected") return { state: "rejected", at: last.createdAt };
  return { state: now.getTime() - last.createdAt.getTime() > REQUEST_TTL_MS ? "expired" : "pending", at: last.createdAt };
}
