/**
 * «Пам'ять Threads» (ThreadsInsight) — спільна для всіх, хто пише в Threads:
 *   - спостерігач і пости за посиланням (коментарі під чужими постами),
 *   - авто-відповіді під нашими постами,
 *   - автопілот (тексти постів для Threads).
 * Лише увімкнені записи; спершу ті, чиї теги збігаються з темою, далі — найвища оцінка.
 */
import type { PrismaClient, ThreadsInsight } from "@prisma/client";

export async function pickInsights(prisma: PrismaClient, topics: string[], limit = 8): Promise<ThreadsInsight[]> {
  const tags = topics.map((t) => t.toLowerCase()).filter(Boolean);
  const all = await prisma.threadsInsight.findMany({ where: { enabled: true }, orderBy: { score: "desc" }, take: 60 });
  const matching = all.filter((i) => i.tags.some((t) => tags.some((x) => x.includes(t) || t.includes(x))));
  return [...matching, ...all.filter((i) => !matching.includes(i))].slice(0, limit);
}

/** Рядки для системного промпту: «[id] прийом — чому (напр.: …)». Порожньо — пам'ять порожня. */
export function formatInsights(list: ThreadsInsight[]): string {
  return list.map((i) => `[${i.id}] ${i.pattern} — ${i.why}${i.example ? ` (напр.: ${i.example})` : ""}`).join("\n");
}

/** Готовий блок пам'яті для промпту (або порожній рядок). */
export async function memoryPrompt(prisma: PrismaClient, topics: string[], limit = 6): Promise<string> {
  const list = await pickInsights(prisma, topics, limit).catch(() => [] as ThreadsInsight[]);
  return list.length ? `Пам'ять Threads (прийоми, що працюють; використовуй, якщо пасують):\n${formatInsights(list)}` : "";
}
