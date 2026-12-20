/**
 * 19.12.2026 (аудит автопілота) — без БД (Prisma — підробка в пам'яті, Meta — підробка):
 *   A) вимкнений автопілот не публікує свої пости з черги; вимкнули / «повністю сам» → «з підтвердженням» —
 *      заплановані пости автопілота назад у чернетки (ручні — не чіпаємо); «⛔ Зупинити всі публікації».
 *   B) акція / сума на картці ≠ поточній ціні → не публікуємо (і власниці — «Інший варіант»); картку товару
 *      перед виходом малюємо знову з поточною ціною.
 *   C) товар без фото: ШІ не викликається, товар на добу випадає з автопілота, сповіщення — раз на добу.
 *   D) «Опублікувати» / ✅ після помилки: спершу шукаємо, чи пост уже вийшов, і не задвоюємо.
 * Run: npx tsx src/application/use-cases/marketing/content-autopilot.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import sharp from "sharp";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentPost, Product } from "@prisma/client";
import { autopilotHold, ContentService, dueFilter, republishFields } from "./ContentService.js";
import { MediaStore } from "../../../infrastructure/media/ContentRenderer.js";
import { contentProblems, currentDiscount, mentionedDiscounts, saleProblem } from "../../../domain/content-quality.js";
import { SETTINGS_DEFAULTS, type Settings } from "../admin/SettingsService.js";

let passed = 0;
let failed = 0;
function check(label: string, cond: unknown, extra?: unknown) {
  if (cond) passed++;
  else {
    failed++;
    console.error("❌", label, extra ?? "");
  }
}

// ── Чисті правила ─────────────────────────────────────────
// A
check("автопілот вимкнули → назад у чернетки", autopilotHold({ enabled: true, mode: "auto" }, { enabled: false, mode: "auto" }) === "off");
check("вимкнули в режимі «з підтвердженням» → теж знімаємо з черги", autopilotHold({ enabled: true, mode: "approve" }, { enabled: false, mode: "approve" }) === "off");
check("«повністю сам» → «з підтвердженням» → на ✅", autopilotHold({ enabled: true, mode: "auto" }, { enabled: true, mode: "approve" }) === "approve");
check("«з підтвердженням» → «повністю сам» — нічого", autopilotHold({ enabled: true, mode: "approve" }, { enabled: true, mode: "auto" }) === null);
check("увімкнули — нічого", autopilotHold({ enabled: false, mode: "auto" }, { enabled: true, mode: "auto" }) === null);
check("перший прохід після запуску (стан невідомий) — нічого", autopilotHold(null, { enabled: false, mode: "auto" }) === null);
check("вимкнено → publishDue бере лише ручні пости та вже розпочаті повтори", JSON.stringify(dueFilter(false)) === JSON.stringify({ AND: [{ OR: [{ slotKey: null }, { attempts: { gt: 0 } }] }] }));
check("увімкнено → publishDue бере все", JSON.stringify(dueFilter(true)) === "{}");

// D
const now = new Date("2026-12-19T12:00:00Z");
const past = new Date("2026-12-19T09:00:00Z");
const future = new Date("2026-12-19T15:00:00Z");
let r = republishFields({ attempts: 3, scheduledAt: past }, now, "now");
check("після 3 спроб «Опублікувати» → attempts 1 (спершу пошук) і час слоту лишається", r.attempts === 1 && r.scheduledAt === past, r);
r = republishFields({ attempts: 2, scheduledAt: past }, now, "approve");
check("✅ після помилки → те саме", r.attempts === 1 && r.scheduledAt === past, r);
r = republishFields({ attempts: 0, scheduledAt: future }, now, "approve");
check("✅ чернетки без спроб → свій слот, attempts 0", r.attempts === 0 && r.scheduledAt === future, r);
r = republishFields({ attempts: 0, scheduledAt: past }, now, "approve");
check("✅ чернетки з минулим слотом → зараз", r.attempts === 0 && r.scheduledAt === now, r);
r = republishFields({ attempts: 0, scheduledAt: future }, now, "now");
check("«Опублікувати» без спроб → зараз", r.attempts === 0 && r.scheduledAt === now, r);

// B
check("знижки в тексті", JSON.stringify(mentionedDiscounts("Акція: −20% · знижка 15% · 30% знижки · -5 %")) === JSON.stringify([20, 15, 30, 5]));
check("«100% оригінал», «1–2 дні» — не знижка", mentionedDiscounts("100% оригінал, доставка 1–2 дні").length === 0);
check("поточна знижка як у шаблоні", currentDiscount({ price: 1199, oldPrice: 1499 }) === 20 && currentDiscount({ price: 1199, oldPrice: null }) === null);
check("акцію завершили → «Акція: −20%» на картці — проблема", !!saleProblem("Акція: −20%", "Картинка", { price: 1199, oldPrice: null }));
check("слово «знижка» без акції — проблема", !!saleProblem("Знижка тижня", "Картинка", { price: 1199, oldPrice: null }));
check("змінили ціну → інший відсоток — проблема", !!saleProblem("Акція: −20%", "Картинка", { price: 1299, oldPrice: 1499 }));
check("акція триває → гаразд", saleProblem("Акція: −20%", "Картинка", { price: 1199, oldPrice: 1499 }) === null);
check("звичайний заголовок без акції → гаразд", saleProblem("Тримає температуру годинами", "Картинка", { price: 1199, oldPrice: null }) === null);
const cardBase = { kind: "STORY" as const, channels: ["INSTAGRAM"], caption: "Stanley Quencher — 1199 ₴. Пишіть в Direct", generated: true };
check(
  "сума на картці ≠ ціні → проблема «Картинка»",
  contentProblems({ ...cardBase, card: { headline: "Лише 999 ₴", subline: "" }, product: { price: 1199, oldPrice: null } }).some((p) => p.startsWith("Картинка:")),
);
check(
  "акція на картці, а товар без знижки → проблема",
  contentProblems({ ...cardBase, card: { headline: "Акція: −20%", subline: "Quencher · 40oz" }, product: { price: 1199, oldPrice: null } }).some((p) => p.includes("без знижки")),
);
check("без картки (фото з медіатеки) — заголовок не звіряємо", contentProblems({ ...cardBase, card: null, product: { price: 1199, oldPrice: null } }).length === 0);

// ── ContentService з підробленою базою ─────────────────────
type Row = Record<string, any>;
const matches = (row: Row, where: Row | undefined): boolean => {
  for (const [k, v] of Object.entries(where ?? {})) {
    if (k === "OR") {
      if (!(v as Row[]).some((w) => matches(row, w))) return false;
    } else if (k === "AND") {
      if (!(v as Row[]).every((w) => matches(row, w))) return false;
    } else if (k === "attempts" && typeof v === "object" && "gt" in v) {
      if (!(row.attempts > v.gt)) return false;
    } else if (k === "id" || k === "status" || k === "slotKey" || k === "nextAttemptAt" || k === "sku") {
      if (v === null) {
        if (row[k] !== null) return false;
      } else if (typeof v === "object" && "not" in v) {
        if (row[k] === v.not) return false;
      } else if (typeof v === "object" && "in" in v) {
        if (!v.in.includes(row[k])) return false;
      } else if (typeof v === "object" && "lte" in v) {
        if (!(row[k] && row[k] <= v.lte)) return false;
      } else if (row[k] !== v) return false;
    } else if (k === "scheduledAt") {
      if (!(row.scheduledAt && row.scheduledAt <= v.lte)) return false;
    } else return false; // інші запити (історія, Threads, недавні) — порожньо
  }
  return true;
};

function fakeDb(products: Row[], posts: Row[]) {
  let nextId = 100n;
  const settingRows = new Map<string, Row>();
  return {
    product: {
      findUnique: async ({ where }: Row) => products.find((p) => p.sku === where.sku) ?? null,
      findMany: async ({ where }: Row) => products.filter((p) => p.isActive && p.inStock && (!where?.sku?.in || where.sku.in.includes(p.sku))),
    },
    orderItem: { groupBy: async () => [] },
    setting: {
      findUnique: async ({ where }: Row) => settingRows.get(where.key) ?? null,
      upsert: async ({ where, create, update }: Row) => {
        const row = { ...(settingRows.get(where.key) ?? create), ...update };
        settingRows.set(where.key, row);
        return row;
      },
    },
    contentPost: {
      findUnique: async ({ where }: Row) => posts.find((p) => p.id === where.id) ?? null,
      findFirst: async ({ where }: Row) => posts.find((p) => matches(p, where)) ?? null,
      findMany: async ({ where }: Row) => posts.filter((p) => matches(p, where)),
      count: async ({ where }: Row) => posts.filter((p) => matches(p, where)).length,
      create: async ({ data }: Row) => {
        const row = { id: nextId++, attempts: 0, externalIds: {}, tgMessages: [], createdAt: new Date(), nextAttemptAt: null, publishedAt: null, checkNote: null, ...data };
        posts.push(row);
        return row;
      },
      update: async ({ where, data }: Row) => {
        const row = posts.find((p) => p.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: Row) => {
        const rows = posts.filter((p) => matches(p, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      },
    },
  };
}

const product = (over: Partial<Product> = {}): Product =>
  ({
    id: 1n, sku: "TEST-SKU-1", name: "Stanley Quencher 40oz Test", model: "Quencher", volume: "40oz", color: "Cream", category: "tumbler",
    price: 1199, oldPrice: null, oldPriceVerified: false, inStock: true, stockQty: null, reservedQty: 0, lowStockThreshold: null, lowStockAlertedAt: null,
    isActive: true, imageUrl: null, desc: "", createdAt: now, updatedAt: now, ...over,
  }) as Product;

const post = (over: Partial<ContentPost> & { id: bigint }): Row => ({
  kind: "STORY", channels: ["INSTAGRAM"], productSku: "TEST-SKU-1", headline: "Тримає температуру годинами", subline: "Quencher · 40oz",
  caption: "Stanley Quencher — 1199 ₴. Пишіть в Direct", threadsCaption: null, threadsFormat: null, checkNote: null, imageFile: null, mediaId: null,
  status: "SCHEDULED", slotKey: null, scheduledAt: past, publishedAt: null, attempts: 0, nextAttemptAt: null, externalIds: {}, error: null,
  createdBy: "template", tgMessages: [], createdAt: past, updatedAt: past, ...over,
});

function settingsOf(s: Partial<Settings>) {
  const value: Settings = { ...SETTINGS_DEFAULTS, ...s };
  return { all: async () => value, get: async <K extends keyof Settings>(k: K) => value[k], value };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "content-autopilot-"));
  const media = new MediaStore(dir);
  try {
    // ── A: вимкнений автопілот, зміна режиму, «Зупинити всі» ──
    {
      const posts = [
        post({ id: 1n, slotKey: "STORY:2026-12-19T10:00" }),
        post({ id: 2n, slotKey: null, createdBy: "manager:test" }),
        post({ id: 3n, slotKey: "STORY:2026-12-19T13:00", scheduledAt: future }),
      ];
      const db = fakeDb([product()], posts);
      const settings = settingsOf({ "autopilot.enabled": false });
      const published: string[] = [];
      const asked: bigint[] = [];
      const svc = new ContentService({
        prisma: db as never,
        settings: settings as never,
        generator: null as never,
        publisher: { isMock: true, publish: async (v: { channels: string[] }) => (published.push(v.channels.join()), { results: Object.fromEntries(v.channels.map((c) => [c, { id: `m-${c}`, permalink: null, mock: true }])), errors: {} }) } as never,
        media,
        loadPhoto: async () => null,
        publicUrl: () => "https://hub.example.com",
        notifier: { requestApproval: async (p) => (asked.push(p.id), []), resolve: async () => undefined },
        now: () => now,
      });
      await media.saveAs("c-story-aaaaaaaaaaaa.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      posts.forEach((p) => (p.imageFile = "c-story-aaaaaaaaaaaa.jpg"));
      await svc.publishDue();
      check("автопілот вимкнено → його пост із черги НЕ вийшов", posts[0]!.status === "SCHEDULED", posts[0]!.status);
      check("… а ручний пост вийшов", posts[1]!.status === "PUBLISHED", posts[1]);

      // Вимкнули автопілот (було «повністю сам»): пости автопілота → чернетки, без карток у Telegram.
      posts[1]!.status = "SCHEDULED";
      const held = await svc.autopilotChanged({ enabled: true, mode: "auto" }, { enabled: false, mode: "auto" });
      check("вимкнули → 2 пости автопілота назад у чернетки", held === 2 && posts[0]!.status === "DRAFT" && posts[2]!.status === "DRAFT", posts.map((p) => p.status));
      check("… ручний пост лишився в черзі", posts[1]!.status === "SCHEDULED");
      check("… причина видна в CRM, на ✅ не надсилали", /Автопілот вимкнено/.test(posts[0]!.error) && asked.length === 0);

      // «повністю сам» → «з підтвердженням»: назад у чернетки + картки на ✅.
      posts[0]!.status = "SCHEDULED";
      const held2 = await svc.autopilotChanged({ enabled: true, mode: "auto" }, { enabled: true, mode: "approve" });
      check("«повністю сам» → «з підтвердженням» → чернетка й картка на ✅", held2 === 1 && posts[0]!.status === "DRAFT" && asked.includes(1n), asked);

      // tick помічає зміну, зроблену не через «Маркетинг» (CRM → Налаштування).
      settings.value["autopilot.enabled"] = true;
      settings.value["autopilot.mode"] = "auto";
      await svc.autopilotChanged(null, { enabled: true, mode: "auto" });
      posts[0]!.status = "SCHEDULED";
      posts[0]!.scheduledAt = future;
      settings.value["autopilot.enabled"] = false;
      await svc.tick();
      check("tick: автопілот вимкнули в іншому місці → пост автопілота знято з черги", posts[0]!.status === "DRAFT", posts[0]!.status);

      // «⛔ Зупинити всі публікації» — і ручні.
      posts[1]!.status = "SCHEDULED";
      posts[1]!.scheduledAt = future;
      const stopped = await svc.stopAll();
      check("«Зупинити всі публікації» → ручний пост теж у чернетки", stopped === 1 && posts[1]!.status === "DRAFT" && /Зупинено/.test(posts[1]!.error));
    }

    // ── B: картку перед виходом малюємо знову; стара акція на картці — не публікуємо ──
    {
      const alerts: string[] = [];
      const posts = [post({ id: 10n, imageFile: "c-story-bbbbbbbbbbbb.jpg" }), post({ id: 11n, headline: "Акція: −20%", imageFile: "c-story-cccccccccccc.jpg" })];
      await media.saveAs("c-story-bbbbbbbbbbbb.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      await media.saveAs("c-story-cccccccccccc.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      const db = fakeDb([product()], posts);
      let publishedCount = 0;
      const svc = new ContentService({
        prisma: db as never,
        settings: settingsOf({ "autopilot.enabled": true }) as never,
        generator: null as never,
        publisher: { isMock: true, publish: async (v: { channels: string[] }) => (publishedCount++, { results: Object.fromEntries(v.channels.map((c) => [c, { id: `m-${c}`, permalink: null, mock: true }])), errors: {} }) } as never,
        media,
        loadPhoto: async () => null,
        publicUrl: () => "https://hub.example.com",
        notifier: null,
        alert: async (h) => void alerts.push(h),
        now: () => now,
      });
      await svc.publishOne(10n);
      const redrawn = await media.read(posts[0]!.imageFile);
      check(
        "перед виходом картку перемальовано з поточною ціною (під новим ім'ям, старий файл прибрано)",
        posts[0]!.status === "PUBLISHED" && posts[0]!.imageFile !== "c-story-bbbbbbbbbbbb.jpg" && !!redrawn && redrawn.length > 1000 && !(await media.exists("c-story-bbbbbbbbbbbb.jpg")),
        [posts[0]!.status, posts[0]!.imageFile, redrawn?.length, posts[0]!.error],
      );
      await svc.publishOne(11n);
      check("«Акція: −20%» на картці, а акції вже немає → не публікуємо", posts[1]!.status === "FAILED" && publishedCount === 1 && /Картинка/.test(posts[1]!.error), posts[1]!.error);
      check("… адмінам — повідомлення з порадою «Інший варіант»", /Інший варіант/.test(alerts.at(-1) ?? ""), alerts.at(-1));
    }

    // ── C: товар без фото — без ШІ, добу пропускаємо, одне повідомлення ──
    {
      const alerts: string[] = [];
      let llmCalls = 0;
      const posts: Row[] = [];
      const db = fakeDb([product({ sku: "TEST-NOPHOTO", oldPrice: 1499, oldPriceVerified: true }), product({ sku: "TEST-PHOTO", imageUrl: "ok.jpg" })], posts);
      let clock = now;
      const generator = {
        generate: async () => (llmCalls++, { text: { headline: "Тримає температуру годинами", subline: "", caption: "Stanley Quencher — 1199 ₴. Пишіть в Direct" }, by: "ai" as const }),
        threadsCaption: async () => {
          throw new Error("не потрібно");
        },
      };
      const svc = new ContentService({
        prisma: db as never,
        settings: settingsOf({ "autopilot.enabled": true, "autopilot.skus": ["TEST-NOPHOTO"] }) as never,
        generator: generator as never,
        publisher: { isMock: true } as never,
        media,
        loadPhoto: async (url) => (url ? Buffer.from([1, 2, 3]) : null),
        publicUrl: () => "https://hub.example.com",
        notifier: null,
        alert: async (h) => void alerts.push(h),
        requireProductPhoto: true,
        now: () => clock,
      });
      let err = "";
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] }).catch((e) => (err = String(e)));
      check("товар без фото → помилка ДО виклику ШІ", /фото товару/.test(err) && llmCalls === 0, { err, llmCalls });
      check("… адмінам одне повідомлення", alerts.length === 1 && /TEST-NOPHOTO/.test(alerts[0]!), alerts);
      err = "";
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] }).catch((e) => (err = String(e)));
      check("наступні проходи: товар пропускаємо (без ШІ і без нових повідомлень)", /з фото/.test(err) && llmCalls === 0 && alerts.length === 1, { err, alerts: alerts.length });
      await svc.create({ kind: "STORY", sku: "TEST-NOPHOTO", by: "manager:test", channels: ["INSTAGRAM"] }).catch(() => undefined);
      check("явний запит того самого товару в ту ж добу — без повторного повідомлення", alerts.length === 1 && llmCalls === 0);
      clock = new Date(now.getTime() + 25 * 3_600_000);
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] }).catch(() => undefined);
      check("через добу — нова спроба і (якщо фото досі немає) ще одне повідомлення", alerts.length === 2 && llmCalls === 0, alerts.length);
    }

    // ── D: «Опублікувати» після помилки — спершу пошук, публікуємо лише туди, де ще немає ──
    {
      const posts = [post({ id: 20n, channels: ["INSTAGRAM", "FACEBOOK"], status: "FAILED", attempts: 3, imageFile: "c-story-dddddddddddd.jpg", externalIds: { FACEBOOK: { id: "fb-1", permalink: null } } })];
      await media.saveAs("c-story-dddddddddddd.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      const db = fakeDb([product()], posts);
      const pub = { found: 0, published: [] as string[] };
      const svc = new ContentService({
        prisma: db as never,
        settings: settingsOf({ "autopilot.enabled": true }) as never,
        generator: null as never,
        publisher: {
          isMock: false,
          findRecent: async () => (pub.found++, { id: "ig-already", permalink: null }),
          publish: async (v: { channels: string[] }) => (pub.published.push(...v.channels), { results: {}, errors: {} }),
        } as never,
        media,
        loadPhoto: async () => null,
        publicUrl: () => "https://hub.example.com",
        notifier: null,
        now: () => now,
      });
      const p = await svc.publishNow(20n, "crm:owner");
      check("після таймауту пост уже вийшов в Instagram → не публікуємо вдруге", p.status === "PUBLISHED" && pub.found === 1 && pub.published.length === 0, { pub, status: p.status });
      check("Facebook (уже був) не чіпаємо, Instagram — знайдений", (p.externalIds as Row).FACEBOOK?.id === "fb-1" && (p.externalIds as Row).INSTAGRAM?.recovered === true, p.externalIds);
    }
    // ── E (20.12.2026): автопілот — лише живі фото; намальовану картку не робимо й не публікуємо ──
    {
      const alerts: string[] = [];
      let llmCalls = 0;
      const posts: Row[] = [post({ id: 30n, productSku: "NO-LIVE", createdBy: "ai", imageFile: "c-story-eeeeeeeeeeee.jpg", slotKey: "STORY:2026-12-21T10:00" })];
      await media.saveAs("c-story-eeeeeeeeeeee.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      const db = fakeDb([product({ sku: "NO-LIVE", imageUrl: "ok.jpg" }), product({ sku: "LIVE", imageUrl: "ok.jpg", color: "Rose" })], posts);
      const withPhoto = new Set<string>();
      const livePhoto = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c99" } }).jpeg().toBuffer();
      let publishedCount = 0;
      const generator = {
        generate: async () => (llmCalls++, { text: { headline: "Тримає холод", subline: "", caption: "Stanley Quencher — 1199 ₴. Пишіть в Direct" }, by: "ai" as const }),
        threadsCaption: async () => {
          throw new Error("не потрібно");
        },
      };
      const svc = new ContentService({
        prisma: db as never,
        settings: settingsOf({ "autopilot.enabled": true }) as never,
        generator: generator as never,
        publisher: { isMock: true, publish: async (v: { channels: string[] }) => (publishedCount++, { results: Object.fromEntries(v.channels.map((c) => [c, { id: `m-${c}`, permalink: null, mock: true }])), errors: {} }) } as never,
        media,
        loadPhoto: async () => Buffer.from([1, 2, 3]),
        publicUrl: () => "https://hub.example.com",
        notifier: null,
        alert: async (h) => void alerts.push(h),
        livePhotoOnly: true,
        library: {
          pickForAutopilot: async (p) => (p && withPhoto.has(p.sku ?? "") ? { id: 7n, data: livePhoto } : null),
          bytes: async () => null,
          markUsed: async () => undefined,
          skusWithPhoto: async (ps) => new Set(ps.map((p) => p.sku).filter((k) => withPhoto.has(k))),
        },
        now: () => now,
      });
      let err = "";
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM", "FACEBOOK"] }).catch((e) => (err = String(e)));
      check("немає жодного живого фото → поста немає, ШІ не викликали", /живого фото/.test(err) && llmCalls === 0 && posts.length === 1, { err, llmCalls });
      check("… адмінам одне нагадування про медіатеку", alerts.length === 1 && /Медіатека/.test(alerts[0]!), alerts);
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] }).catch(() => undefined);
      check("… повторно в ту ж добу — без нового нагадування", alerts.length === 1, alerts.length);
      // 20.12.2026: після перезапуску сервера (пам'ять порожня) — теж без нового нагадування в ту ж добу.
      (svc as unknown as { livePhotoReminderAt: number }).livePhotoReminderAt = 0;
      await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] }).catch(() => undefined);
      check("… і після перезапуску в ту ж добу — без нового нагадування", alerts.length === 1, alerts.length);
      await svc.publishOne(30n);
      check("вже заплановану картку автопілота (без живого фото) не публікуємо", posts[0]!.status === "FAILED" && publishedCount === 0 && /живого фото/.test(posts[0]!.error), posts[0]!.error);
      check("… порада — додати фото в медіатеку", /Медіатека/.test(alerts.at(-1) ?? ""), alerts.at(-1));
      withPhoto.add("LIVE");
      const created = await svc.create({ kind: "STORY", by: "autopilot", channels: ["INSTAGRAM"] });
      check("є живе фото одного товару → автопілот бере саме його і фото з медіатеки", created.productSku === "LIVE" && created.mediaId === 7n, [created.productSku, created.mediaId]);
      const manual = await svc.create({ kind: "STORY", sku: "NO-LIVE", by: "manager:test", channels: ["INSTAGRAM"], text: "Свій текст" }).catch((e) => String(e));
      const mgr = await svc.create({ kind: "STORY", sku: "NO-LIVE", by: "manager:test", channels: ["INSTAGRAM"] }).catch((e) => String(e));
      check("менеджер у CRM генерує пост сам (бачить і підтверджує) — як раніше", typeof mgr === "object" && (mgr as Row).createdBy === "manager:test", mgr);
      check("ручний пост менеджера з власним текстом — як раніше (картка дозволена)", typeof manual === "object" && (manual as Row).productSku === "NO-LIVE", manual);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main()
  .catch((e) => {
    failed++;
    console.error("💥", e);
  })
  .finally(() => {
    console.log(`${failed ? "❌" : "✅"} content-autopilot: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
