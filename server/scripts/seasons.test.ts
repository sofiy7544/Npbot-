/**
 * Сезонний ефект CRM (public/crm/seasons.js) — без бази й браузера:
 *  1. Дата → пора року за Києвом, на межах місяців (зимовий і літній час), «Авто» / ручний вибір / «Вимкнено», ліміти об'єктів.
 *  2. Особисті налаштування на сервері: season / seasonLevel проходять перевірку, сміття — ні, старі ключі не губляться.
 *  3. i18n.js: перемикачі «Сезонний ефект» / «Інтенсивність» синхронізуються, вибір зберігається локально, нові написи мають ru/en.
 *   npm run test:seasons
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { PrefsSchema, cleanPrefs } from "../src/presentation/http/crm-routes.js";

let passed = 0;
let failed = 0;
function assert(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`✅ ${label}`); } else {
    failed++;
    console.log(`❌ ${label}${detail !== undefined ? `\n   ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}
const read = (p: string) => readFileSync(resolve(import.meta.dirname, "..", "public/crm", p), "utf8");

type Seasons = { seasonOf: (d?: Date) => string; resolve: (p: string | null, d?: Date) => string | null; limit: (l: string | null, phone: boolean) => number };
function loadSeasons(): Seasons {
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(read("seasons.js"), vm.createContext(ctx));
  return ctx.CRM_SEASONS as Seasons;
}

// ── 1. Пори року ───────────────────────────────────────────
console.log("\n— Дата → пора року (Київ)");
const S = loadSeasons();
const at = (iso: string) => new Date(iso);
const cases: [string, string, string][] = [
  // UTC-момент, очікування, пояснення (взимку Київ = UTC+2, влітку = UTC+3)
  ["2026-02-28T21:59:59Z", "winter", "28 лютого 23:59:59 у Києві — ще зима"],
  ["2026-02-28T22:00:00Z", "spring", "1 березня 00:00 у Києві — весна (в UTC ще лютий)"],
  ["2026-05-31T20:59:59Z", "spring", "31 травня 23:59:59 (літній час) — ще весна"],
  ["2026-05-31T21:00:00Z", "summer", "1 червня 00:00 у Києві — літо"],
  ["2026-08-31T20:59:59Z", "summer", "31 серпня 23:59:59 — ще літо"],
  ["2026-08-31T21:00:00Z", "autumn", "1 вересня 00:00 — осінь"],
  ["2026-11-30T21:59:59Z", "autumn", "30 листопада 23:59:59 (зимовий час) — ще осінь"],
  ["2026-11-30T22:00:00Z", "winter", "1 грудня 00:00 — зима"],
  ["2026-12-31T22:00:00Z", "winter", "1 січня 2027 у Києві — зима"],
  ["2027-03-28T00:30:00Z", "spring", "ніч переходу на літній час — весна"],
  ["2026-10-25T00:30:00Z", "autumn", "ніч переходу на зимовий час — осінь"],
];
for (const [iso, want, why] of cases) assert(S.seasonOf(at(iso)) === want, why, { iso, got: S.seasonOf(at(iso)) });
const months = Array.from({ length: 12 }, (_, m) => S.seasonOf(at(`2026-${String(m + 1).padStart(2, "0")}-15T12:00:00Z`)));
assert(months.join() === "winter,winter,spring,spring,spring,summer,summer,summer,autumn,autumn,autumn,winter", "усі 12 місяців", months);

const jul = at("2026-07-10T12:00:00Z");
assert(S.resolve(null, jul) === "summer" && S.resolve("auto", jul) === "summer", "«Авто» (null) — за датою");
assert(S.resolve("winter", jul) === "winter" && S.resolve("autumn", jul) === "autumn", "ручний вибір сильніший за дату");
assert(S.resolve("off", jul) === null, "«Вимкнено» — ефекту немає");
assert(S.resolve("monsoon", jul) === "summer", "невідоме значення — як «Авто»");
assert(S.limit("normal", false) === 60 && S.limit("normal", true) === 25, "«Звичайно»: 60 на комп'ютері, 25 на телефоні");
assert(S.limit("subtle", false) === 30 && S.limit(null, true) === 12, "«Ледь помітно» (типово) — удвічі менше");

// ── 2. Сервер: /me/prefs ──────────────────────────────────
console.log("\n— Налаштування на сервері");
for (const v of ["winter", "spring", "summer", "autumn", "off", null]) assert(PrefsSchema.safeParse({ season: v }).success, `season=${v} приймається`);
assert(PrefsSchema.safeParse({ seasonLevel: "normal" }).success && PrefsSchema.safeParse({ seasonLevel: "subtle" }).success, "seasonLevel subtle/normal приймається");
assert(!PrefsSchema.safeParse({ season: "monsoon" }).success, "невідома пора року — відмова");
assert(!PrefsSchema.safeParse({ seasonLevel: "max" }).success, "невідома інтенсивність — відмова");
assert(!PrefsSchema.safeParse({ snow: true }).success, "чужі ключі, як і раніше, не приймаються");
const kept = cleanPrefs({ theme: "dark", lang: "en", season: "autumn", seasonLevel: "normal" });
assert(kept.theme === "dark" && kept.lang === "en" && kept.season === "autumn" && kept.seasonLevel === "normal", "усі чотири ключі читаються з бази", kept);
const legacy = cleanPrefs({ theme: "light", lang: "ru" });
assert(legacy.season === null && legacy.seasonLevel === null && legacy.theme === "light", "старі записи без сезону → «Авто» + «Ледь помітно»", legacy);

// ── 3. i18n.js ────────────────────────────────────────────
console.log("\n— Перемикачі й переклади");
type I18n = { applyPrefs: (p: Record<string, unknown>, persist?: boolean) => void; season: () => string | null; seasonLevel: () => string | null; pref: (k: string) => string; sync: () => void; dict: Record<string, Record<string, string>>; tr: (s: string) => string | null };
function loadI18n(stored: Record<string, string>) {
  const store = { ...stored };
  const ctx: Record<string, unknown> = {
    localStorage: { getItem: (k: string) => (k in store ? store[k] : null), setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; } },
  };
  ctx.window = ctx;
  vm.runInNewContext(read("i18n.js"), vm.createContext(ctx));
  return { I: ctx.CRM_I18N as I18n, store, ctx };
}
const fresh = loadI18n({});
assert(fresh.I.season() === null && fresh.I.pref("season") === "" && fresh.I.pref("seasonLevel") === "subtle", "типово: «Авто» + «Ледь помітно»");
const local = loadI18n({ stanley_crm_season: "winter", stanley_crm_season_level: "normal" });
assert(local.I.season() === "winter" && local.I.seasonLevel() === "normal", "вибір пам'ятається до відповіді сервера (без «стрибка»)");
local.I.applyPrefs({ season: null, seasonLevel: null });
assert(local.I.season() === null && !("stanley_crm_season" in local.store), "сервер сказав «Авто» → «Авто»");
const bad = loadI18n({ stanley_crm_season: "monsoon" });
assert(bad.I.season() === null, "сміття в localStorage — ігнорується");

const mkBtn = (v: string) => { const cls = new Set<string>(); const attrs: Record<string, string> = { "data-pref-val": v }; return { cls, attrs, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, x: string) => { attrs[k] = x; }, classList: { toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c)) } }; };
const segs = [["season", ["", "winter", "spring", "summer", "autumn", "off"]], ["seasonLevel", ["subtle", "normal"]], ["theme", ["", "light", "dark"]]].map(([kind, vals]) => {
  const btns = (vals as string[]).map(mkBtn);
  return { kind, btns, getAttribute: () => kind, querySelectorAll: () => btns };
});
let refreshed = 0;
fresh.ctx.CRM_SEASONS = { refresh: () => { refreshed++; } };
fresh.ctx.document = { documentElement: { lang: "", setAttribute: () => {}, removeAttribute: () => {} }, body: null, querySelectorAll: (sel: string) => (sel === "[data-pref-seg]" ? segs : []) };
fresh.I.applyPrefs({ season: "spring", seasonLevel: "normal" }, true);
const on = (k: string) => segs.find((s) => s.kind === k)!.btns.filter((b) => b.cls.has("is-active")).map((b) => b.attrs["data-pref-val"]);
assert(on("season").join() === "spring" && on("seasonLevel").join() === "normal" && on("theme").join() === "", "сегменти показують вибір (і тема не зачеплена)", { s: on("season"), l: on("seasonLevel"), t: on("theme") });
assert(fresh.store.stanley_crm_season === "spring" && fresh.store.stanley_crm_season_level === "normal", "вибір збережено локально", fresh.store);
assert(refreshed === 1, "ефект перезапускається після зміни", refreshed);
fresh.I.applyPrefs({ lang: "ru" });
assert(refreshed === 1, "зміна мови ефект не чіпає", refreshed);
fresh.I.applyPrefs({ theme: "dark" });
assert(refreshed === 2, "зміна теми перемальовує кольори ефекту", refreshed);

const phrases = ["Сезонний ефект", "Інтенсивність", "Зима", "Весна", "Літо", "Осінь", "Вимкнено", "Ледь помітно", "Звичайно", "Авто", "Ефект «Авто» — за порою року (за київським часом)."];
fresh.I.applyPrefs({ lang: "en" });
const untranslated = phrases.filter((p) => { const t = fresh.I.tr(p); return !t || t === p; });
assert(untranslated.length === 0, "усі нові написи перекладені (en)", untranslated);
fresh.I.applyPrefs({ lang: "ru" });
const ruMissing = phrases.filter((p) => !fresh.I.tr(p));
assert(ruMissing.length === 0, "усі нові написи мають ru", ruMissing);
const appJs = read("app.js");
assert(phrases.slice(0, 9).every((p) => appJs.includes(p)), "написи справді є в налаштуваннях app.js");
assert(/<script src="\/crm\/seasons\.js"><\/script>/.test(read("index.html")), "index.html підключає seasons.js");
const serverTs = readFileSync(resolve(import.meta.dirname, "..", "src/presentation/http/server.ts"), "utf8");
assert(/"seasons\.js": "application\/javascript/.test(serverTs), "seasons.js роздається через CRM_FILES");

// ── Сам ефект: воркер, шар, без зовнішніх адрес ──
const seasonsJs = read("seasons.js");
const wctx: Record<string, unknown> = { importScripts() {}, postMessage() {}, close() {}, Math, Date, Intl, Float32Array, Uint8Array, Uint8ClampedArray };
wctx.self = wctx;
let workerErr: unknown = null;
try { vm.runInNewContext(seasonsJs, vm.createContext(wctx)); } catch (e) { workerErr = e; }
assert(!workerErr && typeof wctx.onmessage === "function", "seasons.js стартує як Web Worker (той самий файл, без blob:)", workerErr);
assert(!/https?:\/\//.test(seasonsJs) && !/\bfetch\(|XMLHttpRequest|new Image\(/.test(seasonsJs), "seasons.js нічого не вантажить з інтернету й не має картинок");
assert(/prefers-reduced-motion/.test(seasonsJs) && /visibilitychange/.test(seasonsJs), "reduced-motion вимикає, прихована вкладка — пауза");
assert(/Math\.min\(lowEnd\(\) \? 1 : 2, root\.devicePixelRatio/.test(seasonsJs), "щільність пікселів не більше 2");
const css = read("app.css");
const layer = /\.seasons \{([^}]*)\}/.exec(css)?.[1] || "";
assert(/pointer-events:\s*none/.test(layer) && /position:\s*fixed/.test(layer), "шар ефекту не ловить кліки", layer);
const zOver = Number(/\.seasons--over \{ z-index: (\d+)/.exec(css)?.[1]);
const zNav = Number(/position: fixed; z-index: (\d+); top: 0; left: 0; right: 0;/.exec(css)?.[1]);
assert(zOver > 0 && zOver < zNav, "верхній шар — під панелями, аркушами й тостами", { zOver, zNav });

console.log(`\n${failed ? "❌" : "✅"} Сезонний ефект: ${passed} пройдено, ${failed} не пройдено`);
process.exit(failed ? 1 : 0);
