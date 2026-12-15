/**
 * Головна панель (редизайн, крок 3): періоди, порівняння, кошики графіків.
 *   npx tsx src/application/use-cases/admin/dashboard-rules.test.ts
 */
import { avgCheck, bucketKeys, deltaPct, fillSeries, periodWindows } from "./dashboard-rules.js";

let passed = 0, failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passed++; else { failed++; console.error(`✗ ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`); }
}

// Київ, 15.12.2026 14:30 (UTC+2) → 12:30Z; початок доби — 14.12 22:00Z.
const now = new Date("2026-12-15T12:30:00Z");
const today = new Date("2026-12-14T22:00:00Z");

// Сьогодні: порівнюємо з учора до того ж часу, а не з цілою добою.
const w1 = periodWindows(1, now, today);
eq("today cur.from", w1.cur.from.toISOString(), "2026-12-14T22:00:00.000Z");
eq("today prev.from", w1.prev.from.toISOString(), "2026-12-13T22:00:00.000Z");
eq("today prev.to = yesterday same time", w1.prev.to.toISOString(), "2026-12-14T12:30:00.000Z");

const w7 = periodWindows(7, now, today);
eq("7d cur.from = 00:00 Kyiv 6 days ago (same as chart)", w7.cur.from.toISOString(), "2026-12-08T22:00:00.000Z");
eq("7d prev.from", w7.prev.from.toISOString(), "2026-12-01T22:00:00.000Z");
eq("7d prev.to = same time 7 days ago", w7.prev.to.toISOString(), "2026-12-08T12:30:00.000Z");
eq("7d windows do not overlap", w7.prev.to.getTime() <= w7.cur.from.getTime(), true);
const w30 = periodWindows(30, now, today);
eq("30d cur.from", w30.cur.from.toISOString(), "2026-11-15T22:00:00.000Z");
eq("chart first bucket = window start", bucketKeys(7, now, today)[0], "2026-12-09");

eq("delta up", deltaPct(150, 100), 50);
eq("delta down", deltaPct(50, 100), -50);
eq("delta rounding", deltaPct(1, 3), -67);
eq("delta from zero = null (not +∞)", deltaPct(5, 0), null);
eq("delta zero/zero = null", deltaPct(0, 0), null);
eq("delta to zero", deltaPct(0, 4), -100);

eq("avg no orders", avgCheck(0, 0), 0);
eq("avg rounded", avgCheck(1000, 3), 333);

const h = bucketKeys(1, now, today);
eq("today buckets 00..14", [h.length, h[0], h[h.length - 1]], [15, "00", "14"]);
const d7 = bucketKeys(7, now, today);
eq("7d buckets end today (Kyiv)", [d7.length, d7[0], d7[6]], [7, "2026-12-09", "2026-12-15"]);
eq("30d bucket count", bucketKeys(30, now, today).length, 30);
// Перехід на літній час не дублює й не губить дня.
const spring = bucketKeys(7, new Date("2026-03-31T10:00:00Z"), new Date("2026-03-30T21:00:00Z"));
eq("DST week distinct days", new Set(spring).size, 7);
eq("DST week range", [spring[0], spring[6]], ["2026-03-25", "2026-03-31"]);

eq("fillSeries fills gaps", fillSeries(["a", "b", "c"], [{ k: "b", n: 2 }], { n: 0 }), [{ k: "a", n: 0 }, { k: "b", n: 2 }, { k: "c", n: 0 }]);

console.log(`dashboard-rules: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
