/**
 * Social Engine — чисті правила (без БД і мережі).
 *
 * 1) Capability Engine: що реально працює в Instagram / Facebook / Threads і як саме.
 *    Статус «AVAILABLE» ставиться лише за ДОКАЗОМ (отримане/надіслане повідомлення за останні
 *    CONFIRM_DAYS днів), а не за наявністю коду чи ключа. Без доказу — LIMITED з поясненням.
 * 2) Ручні звернення: нормалізація ніка, id «ручного» діалогу, ключ дедуплікації, оцінка збігу з клієнтом.
 */
import { createHash } from "node:crypto";

export type SocialPlatform = "INSTAGRAM" | "FACEBOOK" | "THREADS";
export const SOCIAL_PLATFORMS: SocialPlatform[] = ["INSTAGRAM", "FACEBOOK", "THREADS"];

export type CapStatus = "AVAILABLE" | "LIMITED" | "USER_ASSISTED" | "IMPORT_ONLY" | "EXPERIMENTAL" | "UNAVAILABLE" | "DISABLED";
export type CapFeature = "messages" | "replies" | "comments" | "publishing" | "history" | "analytics";
export const CAP_FEATURES: CapFeature[] = ["messages", "replies", "comments", "publishing", "history", "analytics"];

/** Стан офіційного підключення (картка «Інтеграції»): ok | warn | off | bad. */
export type ApiState = "ok" | "warn" | "off" | "bad";

export type PlatformEvidence = {
  platform: SocialPlatform;
  api: ApiState;
  /** Пояснення з картки інтеграції (без секретів). */
  apiNote: string | null;
  /** Останнє вхідне повідомлення, що прийшло АВТОМАТИЧНО (вебхук / API), не вручну. */
  lastAutoIn: Date | null;
  /** Останнє вихідне повідомлення, яке реально надіслав сервер (не позначене «вручну»). */
  lastAutoOut: Date | null;
  /** Останнє звернення, додане менеджером вручну. */
  lastManual: Date | null;
  /** Останній імпорт історії (архів). */
  lastImport: Date | null;
};

export type CapabilityRow = {
  platform: SocialPlatform;
  feature: CapFeature;
  status: CapStatus;
  /** Як отримуємо: «вебхук Meta», «вручну в CRM», «імпорт архіву»… */
  method: string;
  /** Чому саме такий статус (для людини). */
  reason: string;
  /** Доказ роботи: коли востаннє реально спрацювало. null — не підтверджено. */
  confirmedAt: string | null;
  checkedAt: string;
  lastError: string | null;
};

export const CONFIRM_DAYS = 30;
const DAY = 86_400_000;

const fresh = (d: Date | null, now: Date): boolean => !!d && now.getTime() - d.getTime() <= CONFIRM_DAYS * DAY;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const OFFICIAL: Record<SocialPlatform, string> = {
  INSTAGRAM: "вебхук Meta (Instagram)",
  FACEBOOK: "вебхук Meta (Messenger)",
  THREADS: "офіційний Threads API",
};

/**
 * Матриця можливостей однієї платформи.
 * Правило: AVAILABLE — лише коли підключення «ok» І є свіжий доказ. Підключено без доказу — LIMITED.
 * Помилка підключення — lastError і запасний ручний шлях (USER_ASSISTED), а не «працює».
 */
export function capabilityMatrix(e: PlatformEvidence, now: Date = new Date()): CapabilityRow[] {
  const checkedAt = now.toISOString();
  const apiOk = e.api === "ok";
  const apiError = e.api === "bad" ? e.apiNote || "підключення з помилкою" : null;
  const row = (feature: CapFeature, status: CapStatus, method: string, reason: string, confirmed: Date | null = null): CapabilityRow => ({
    platform: e.platform,
    feature,
    status,
    method,
    reason,
    confirmedAt: iso(confirmed),
    checkedAt,
    lastError: apiError,
  });
  const manual = (feature: CapFeature, why: string): CapabilityRow =>
    row(feature, "USER_ASSISTED", "вручну в CRM", why, fresh(e.lastManual, now) ? e.lastManual : null);

  const rows: CapabilityRow[] = [];

  // Вхідні повідомлення (Direct / Messenger / відповіді в Threads)
  if (apiOk && fresh(e.lastAutoIn, now)) {
    rows.push(row("messages", "AVAILABLE", OFFICIAL[e.platform], "повідомлення надходять автоматично", e.lastAutoIn));
  } else if (apiOk) {
    rows.push(row("messages", "LIMITED", OFFICIAL[e.platform], `підключено, але за ${CONFIRM_DAYS} днів не надійшло жодного повідомлення — роботу не підтверджено`));
  } else {
    rows.push(manual("messages", e.api === "off" ? "автоматичного підключення немає — менеджер додає звернення сам" : "підключення не працює — додавайте звернення вручну"));
  }

  // Відповіді клієнту
  if (apiOk && fresh(e.lastAutoOut, now)) {
    rows.push(row("replies", "AVAILABLE", OFFICIAL[e.platform], "відповіді надсилаються з CRM", e.lastAutoOut));
  } else if (apiOk) {
    rows.push(row("replies", "LIMITED", OFFICIAL[e.platform], "надсилання з CRM ще не підтверджене жодною відповіддю"));
  } else {
    rows.push(manual("replies", "менеджер відповідає на самій платформі й зберігає текст відповіді в діалозі CRM"));
  }

  // Коментарі
  if (e.platform === "THREADS") {
    rows.push(apiOk ? row("comments", fresh(e.lastAutoIn, now) ? "AVAILABLE" : "LIMITED", OFFICIAL.THREADS, "коментарі під нашими постами", fresh(e.lastAutoIn, now) ? e.lastAutoIn : null) : manual("comments", "коментар додається вручну з посиланням"));
  } else {
    // Вебхук підписаний лише на messages — коментарі Meta автоматично не приходять.
    rows.push(manual("comments", "автоматично коментарі не надходять — додавайте вручну з посиланням на пост"));
  }

  // Публікації
  if (e.platform === "THREADS" && apiOk) rows.push(row("publishing", "LIMITED", OFFICIAL.THREADS, "публікація через API, кожен пост підтверджує людина"));
  else rows.push(row("publishing", "USER_ASSISTED", "вручну на платформі", "текст готується в CRM, публікує людина в застосунку"));

  // Історія
  rows.push(
    e.platform === "THREADS"
      ? row("history", "USER_ASSISTED", "пост за посиланням", "текст поста вставляє власник (Threads → «Додати пост»)")
      : row("history", "IMPORT_ONLY", "імпорт архіву «Завантажити ваші дані»", e.lastImport ? "архів уже імпортовано" : "архів ще не імпортовано", e.lastImport),
  );

  // Аналітика
  rows.push(row("analytics", "IMPORT_ONLY", "імпорт статистики (CSV / архів)", "охоплення й перегляди без API недоступні автоматично"));
  return rows;
}

/** Підсумок платформи для картки: найкращий статус вхідних повідомлень. */
export function platformSummary(rows: CapabilityRow[]): CapStatus {
  return rows.find((r) => r.feature === "messages")?.status ?? "UNAVAILABLE";
}

// ───────────────────────── Ручні звернення ─────────────────────────

export type SocialKind = "dm" | "comment" | "mention";
export const SOCIAL_KINDS: SocialKind[] = ["dm", "comment", "mention"];

/** Префікс id діалогу, доданого вручну. Такі діалоги ніколи не надсилаються сервером. */
export const MANUAL_THREAD_PREFIX = "manual:";
export const isManualThread = (externalThreadId: string): boolean => externalThreadId.startsWith(MANUAL_THREAD_PREFIX);

/**
 * Нік / ім'я → стабільний ключ. Instagram і Threads: логін (a-z 0-9 . _), без @ і без посилання.
 * Facebook: ім'я профілю (у нижньому регістрі, пробіли стиснуті). Порожньо → null.
 */
export function normalizeHandle(platform: SocialPlatform, raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (platform !== "FACEBOOK") {
    const m = s.match(/(?:instagram\.com|threads\.(?:net|com))\/@?([A-Za-z0-9._]+)/i);
    if (m) s = m[1];
    s = s.replace(/^@+/, "").toLowerCase();
    if (!/^[a-z0-9._]{1,30}$/.test(s)) return null;
    return s;
  }
  const m = s.match(/facebook\.com\/([A-Za-z0-9.]+)/i);
  if (m && m[1] !== "profile.php") return m[1].toLowerCase();
  s = s.replace(/\s+/g, " ").toLowerCase();
  return s.length <= 80 ? s : s.slice(0, 80);
}

export const manualThreadId = (handle: string): string => `${MANUAL_THREAD_PREFIX}${handle}`;

/** Ключ дедуплікації: той самий текст того самого виду з тим самим посиланням додається один раз. */
export function manualMessageKey(i: { kind: SocialKind; text: string; url?: string | null }): string {
  const body = `${i.kind}|${(i.url ?? "").trim()}|${i.text.trim().replace(/\s+/g, " ")}`;
  return `manual:${createHash("sha256").update(body).digest("hex").slice(0, 32)}`;
}

export type MatchCandidate = {
  id: string;
  fullName: string | null;
  phone: string | null;
  igLogin: string | null;
  igName: string | null;
  phones: string[];
};
export type MatchResult = { id: string; score: number; reasons: string[] };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** Імовірність, що це той самий клієнт (0–1), з причинами. */
export function scoreMatch(input: { platform: SocialPlatform; handle: string | null; name?: string | null; phone?: string | null }, c: MatchCandidate): MatchResult {
  const reasons: string[] = [];
  let score = 0;
  if (input.phone && (c.phone === input.phone || c.phones.includes(input.phone))) {
    score = Math.max(score, 0.99);
    reasons.push("той самий телефон");
  }
  if (input.platform !== "FACEBOOK" && input.handle && norm(c.igLogin) === input.handle) {
    score = Math.max(score, 0.95);
    reasons.push("той самий нік Instagram");
  }
  const name = norm(input.name ?? (input.platform === "FACEBOOK" ? input.handle : null));
  if (name && (norm(c.fullName) === name || norm(c.igName) === name)) {
    score = Math.max(score, 0.6);
    reasons.push("збігається ім'я");
  }
  return { id: c.id, score, reasons };
}

/** Автоматично прив'язуємо лише за впевненого і ЄДИНОГО збігу. */
export const AUTO_LINK_SCORE = 0.9;
export function autoLink(matches: MatchResult[]): string | null {
  const strong = matches.filter((m) => m.score >= AUTO_LINK_SCORE);
  return strong.length === 1 ? strong[0].id : null;
}
