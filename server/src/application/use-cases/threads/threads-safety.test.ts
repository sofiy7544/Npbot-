/**
 * Threads: чий запит Meta на видалення даних (магазин чи інший користувач) і пауза пошуку після 403.
 *   npx tsx src/application/use-cases/threads/threads-safety.test.ts
 * Без бази й мережі. id — вигадані.
 */
import { deletionAlertText, deletionScope, maskThreadsId } from "./data-deletion.js";
import { SEARCH_PAUSE_MS, searchAllowed } from "./observer-rules.js";

let passed = 0, failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passed++; else { failed++; console.error(`✗ ${name}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`); }
}

const SHOP = "17841400000000001";
const OTHER = "17841400000000999";
const OLD = "17841400000000555";

// ── Видалення даних: стерти все й відключити — лише для акаунта магазину ──
eq("підключений акаунт магазину → shop", deletionScope(SHOP, { connected: true, connectedId: SHOP, lastId: SHOP }), "shop");
eq("інший користувач (тестер / Meta) → other", deletionScope(OTHER, { connected: true, connectedId: SHOP, lastId: SHOP }), "other");
eq("без user_id → other (нічого не стираємо)", deletionScope(undefined, { connected: true, connectedId: SHOP, lastId: SHOP }), "other");
eq("порожній user_id → other", deletionScope("", { connected: true, connectedId: SHOP, lastId: SHOP }), "other");
eq("не цифри → other", deletionScope("abc", { connected: true, connectedId: SHOP, lastId: SHOP }), "other");
eq("пробіли довкола id не заважають", deletionScope(` ${SHOP} `, { connected: true, connectedId: SHOP, lastId: SHOP }), "shop");
eq("підключено, але id не збережено → other", deletionScope(SHOP, { connected: true, connectedId: "", lastId: SHOP }), "other");
eq("підключено новий акаунт — запит про старий його не відключає", deletionScope(OLD, { connected: true, connectedId: SHOP, lastId: OLD }), "other");
eq("Threads відключено в CRM, запит від колишнього акаунта магазину → shop", deletionScope(SHOP, { connected: false, connectedId: "", lastId: SHOP }), "shop");
eq("Threads відключено, чужий id → other", deletionScope(OTHER, { connected: false, connectedId: "", lastId: SHOP }), "other");
eq("нічого не відомо → other", deletionScope(SHOP, { connected: false, connectedId: "", lastId: "" }), "other");

eq("id у сповіщенні — лише початок і кінець", maskThreadsId(SHOP), "1784…0001");
eq("короткий id не показуємо", maskThreadsId("12345"), "…");
eq("без id", maskThreadsId(undefined), "—");
const shopText = deletionAlertText("shop", SHOP);
const otherText = deletionAlertText("other", OTHER);
eq("сповіщення: повного id немає", !shopText.includes(SHOP) && !otherText.includes(OTHER), true);
eq("сповіщення магазину: Threads відключено + як підключити", shopText.includes("відключено") && shopText.includes("«Підключити Threads»"), true);
eq("сповіщення іншого: нічого не видалено, Threads працює", otherText.includes("нічого не видалено") && otherText.includes("працює"), true);
eq("сповіщення без HTML-спецсимволів (parse_mode HTML)", /[<>&]/.test(shopText + otherText), false);

// ── Пауза пошуку після 403 ──
const now = new Date("2026-12-19T12:00:00Z");
const until = now.getTime() + SEARCH_PAUSE_MS;
eq("пауза — доба", SEARCH_PAUSE_MS, 86_400_000);
eq("паузи немає → шукаємо", searchAllowed(null, now), true);
eq("на паузі → не шукаємо", searchAllowed(until, now), false);
eq("за хвилину до кінця паузи → ще ні", searchAllowed(until, new Date(until - 60_000)), false);
eq("пауза минула → одна нова спроба", searchAllowed(until, new Date(until)), true);
eq("старе значення «1» → пауза вже минула", searchAllowed(1, now), true);
eq("ручний запуск з CRM — пробує й на паузі", searchAllowed(until, now, true), true);
eq("сміття в ключі → шукаємо", searchAllowed(Number("abc"), now), true);

console.log(`\n${failed ? "❌" : "✅"} threads-safety: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
