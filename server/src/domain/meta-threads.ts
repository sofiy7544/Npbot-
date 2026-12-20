/**
 * 18.12.2026: правила діалогів Meta (Instagram / Facebook) — чисті функції.
 *
 *  • Гілка коментарів під постом — окремий діалог з externalThreadId «comment:<id коментаря верхнього рівня>».
 *    ШІ туди не пише (відповіді публічні) — лише менеджер, і без 24-годинного вікна.
 *  • Особисті повідомлення: Meta дозволяє писати 24 год після останнього повідомлення клієнта;
 *    живий менеджер — до 7 днів із позначкою HUMAN_AGENT (потрібен дозвіл «Human Agent» у застосунку Meta).
 *  • Номер телефону в повідомленні — щоб зв'язати діалоги однієї людини з різних соцмереж.
 */
import { Phone } from "./value-objects/Phone.js";

export const COMMENT_PREFIX = "comment:";
export const DAY_MS = 24 * 60 * 60 * 1000;
export const HUMAN_AGENT_MS = 7 * DAY_MS;

export function commentThreadId(rootCommentId: string): string {
  return COMMENT_PREFIX + rootCommentId;
}
export function isCommentThread(externalThreadId: string): boolean {
  return externalThreadId.startsWith(COMMENT_PREFIX);
}
/** id коментаря верхнього рівня гілки, або null — це не гілка коментарів. */
export function commentRoot(externalThreadId: string): string | null {
  return isCommentThread(externalThreadId) ? externalThreadId.slice(COMMENT_PREFIX.length) || null : null;
}

export type SendMode = "standard" | "human_agent" | "closed";

/**
 * Як можна написати в особисті Meta зараз: звичайна відповідь (24 год), відповідь менеджера з HUMAN_AGENT
 * (до 7 днів) або ніяк.
 */
export function metaSendMode(lastIncomingAt: Date | null, isManager: boolean, now = new Date()): SendMode {
  if (!lastIncomingAt) return "closed";
  const age = now.getTime() - lastIncomingAt.getTime();
  if (age <= DAY_MS) return "standard";
  if (isManager && age <= HUMAN_AGENT_MS) return "human_agent";
  return "closed";
}

/** Українські номери з тексту повідомлення (нормалізовані +380…), без повторів. */
export function phonesInText(text: string): string[] {
  const out = new Set<string>();
  const re = /(?:\+?\s*3\s*8\s*)?\(?0\d{2}\)?[\s-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g;
  for (const m of text.match(re) ?? []) {
    const p = Phone.tryParse(m);
    if (p) out.add(p.value);
  }
  return [...out];
}
