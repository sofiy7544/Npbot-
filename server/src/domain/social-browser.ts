/**
 * Social Browser — чисті правила, спільні для сервера CRM і помічника на комп'ютері менеджера.
 *
 * - Статуси акаунта й визначення стану входу з того, що помічник бачить на сторінці (без приватних API).
 *   AUTHENTICATED — лише коли на сторінці підтверджено САМЕ цей акаунт (нік). Інакше LIMITED з поясненням.
 * - Дозволені адреси: помічник відкриває тільки офіційні домени платформи (https).
 * - Команди й переходи між станами.
 */
export type BrowserPlatform = "INSTAGRAM" | "FACEBOOK" | "THREADS";
export const BROWSER_PLATFORMS: BrowserPlatform[] = ["INSTAGRAM", "FACEBOOK", "THREADS"];

export type AccountStatus =
  | "NOT_CONNECTED"
  | "BROWSER_READY"
  | "LOGIN_REQUIRED"
  | "AUTHENTICATED"
  | "VERIFICATION_REQUIRED"
  | "LIMITED"
  | "SESSION_EXPIRED"
  | "DISCONNECTED"
  | "ERROR";
export const ACCOUNT_STATUSES: AccountStatus[] = [
  "NOT_CONNECTED", "BROWSER_READY", "LOGIN_REQUIRED", "AUTHENTICATED", "VERIFICATION_REQUIRED", "LIMITED", "SESSION_EXPIRED", "DISCONNECTED", "ERROR",
];

export type CommandKind = "open" | "check" | "close" | "delete_profile";
export const COMMAND_KINDS: CommandKind[] = ["open", "check", "close", "delete_profile"];

/** Команда, яку помічник не забрав за цей час, — «помічник не на зв'язку» (expired), а не вічна черга. */
export const COMMAND_TTL_MS = 2 * 60_000;
/** Помічник «онлайн», якщо звертався до CRM за останні 30 с (опитує кожні 2 с). */
export const HELPER_ONLINE_MS = 30_000;
/** Помічник опитує CRM з таким інтервалом. */
export const HELPER_POLL_MS = 2_000;

export const HOME: Record<BrowserPlatform, string> = {
  INSTAGRAM: "https://www.instagram.com/",
  FACEBOOK: "https://www.facebook.com/",
  THREADS: "https://www.threads.com/",
};

const DOMAINS: Record<BrowserPlatform, RegExp> = {
  INSTAGRAM: /^(www\.)?instagram\.com$/,
  FACEBOOK: /^(www\.|m\.|web\.|business\.)?facebook\.com$|^(www\.)?messenger\.com$/,
  THREADS: /^(www\.)?threads\.(com|net)$/,
};

/** Адреса дозволена для платформи: лише https і офіційний домен. Повертає нормалізований URL або null. */
export function allowedUrl(platform: BrowserPlatform, raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (!DOMAINS[platform].test(u.hostname.toLowerCase())) return null;
  return u.toString();
}

/** Швидкі переходи робочого простору (лише офіційні сторінки). */
export type Shortcut = "home" | "profile" | "direct" | "reels" | "stories" | "messenger" | "pages" | "activity";
export const SHORTCUTS: Record<BrowserPlatform, Shortcut[]> = {
  INSTAGRAM: ["home", "profile", "direct", "reels", "stories", "activity"],
  FACEBOOK: ["home", "profile", "messenger", "pages"],
  THREADS: ["home", "profile", "activity"],
};
export function shortcutUrl(platform: BrowserPlatform, s: Shortcut, username: string): string | null {
  const u = username.replace(/^@/, "");
  const map: Record<BrowserPlatform, Partial<Record<Shortcut, string>>> = {
    INSTAGRAM: {
      home: HOME.INSTAGRAM,
      profile: u ? `https://www.instagram.com/${u}/` : undefined,
      direct: "https://www.instagram.com/direct/inbox/",
      reels: "https://www.instagram.com/reels/",
      stories: u ? `https://www.instagram.com/stories/${u}/` : undefined,
      activity: "https://www.instagram.com/accounts/activity/",
    },
    FACEBOOK: {
      home: HOME.FACEBOOK,
      profile: "https://www.facebook.com/me",
      messenger: "https://www.facebook.com/messages/",
      pages: "https://www.facebook.com/pages/?category=your_pages",
    },
    THREADS: {
      home: HOME.THREADS,
      profile: u ? `https://www.threads.com/@${u}` : undefined,
      activity: "https://www.threads.com/activity",
    },
  };
  return map[platform][s] ?? null;
}

/** Що помічник побачив на сторінці (без cookies і без вмісту переписки). */
export type PageProbe = {
  platform: BrowserPlatform;
  url: string;
  /** Є сесія платформи в профілі (наявність, не значення). */
  hasSession: boolean;
  /** На сторінці є посилання на профіль саме цього ніка. null — нік акаунта невідомий. */
  ownProfileLink: boolean | null;
  /** На сторінці видно форму або кнопку входу. */
  loginVisible: boolean;
  /** Сторінка не завантажилась (мережа, таймаут). */
  loadError?: string | null;
};

export type ProbeResult = { status: AccountStatus; note: string };

const VERIFY_PATH: Record<BrowserPlatform, RegExp> = {
  INSTAGRAM: /\/(challenge|checkpoint|accounts\/suspended|accounts\/disabled|two_factor)/i,
  FACEBOOK: /\/(checkpoint|two_step_verification|two_factor)/i,
  THREADS: /\/(challenge|checkpoint)/i,
};
const LOGIN_PATH: Record<BrowserPlatform, RegExp> = {
  INSTAGRAM: /\/accounts\/login/i,
  FACEBOOK: /\/login/i,
  THREADS: /\/login/i,
};

/**
 * Стан за спостереженням.
 * wasAuthenticated — акаунт раніше був AUTHENTICATED: тоді вихід із сесії = SESSION_EXPIRED, а не просто «потрібен вхід».
 */
export function detectState(p: PageProbe, wasAuthenticated = false): ProbeResult {
  if (p.loadError) return { status: "ERROR", note: `сторінка не відкрилась: ${p.loadError}` };
  let path = "";
  try {
    path = new URL(p.url).pathname;
  } catch {
    return { status: "ERROR", note: "невідома адреса сторінки" };
  }
  if (VERIFY_PATH[p.platform].test(path)) return { status: "VERIFICATION_REQUIRED", note: "платформа просить підтвердження — пройдіть його у вікні браузера самостійно" };
  const onLogin = LOGIN_PATH[p.platform].test(path) || (p.loginVisible && !p.hasSession);
  if (onLogin || !p.hasSession) {
    return wasAuthenticated
      ? { status: "SESSION_EXPIRED", note: "сесія закінчилась — увійдіть знову у вікні браузера" }
      : { status: "LOGIN_REQUIRED", note: "увійдіть в акаунт у вікні браузера (пароль вводите лише на сайті платформи)" };
  }
  if (p.ownProfileLink === true) return { status: "AUTHENTICATED", note: "вхід підтверджено: на сторінці ваш профіль" };
  if (p.ownProfileLink === null) return { status: "LIMITED", note: "сесія є, але нік акаунта не вказано — неможливо підтвердити, що це потрібний акаунт" };
  return { status: "LIMITED", note: "сесія є, але не видно посилання на ваш профіль — можливо, увійшли в інший акаунт або сторінка змінилась" };
}

/** Які команди дозволені в поточному стані. */
export function commandAllowed(kind: CommandKind, a: { status: AccountStatus; deleted: boolean }): string | null {
  if (a.deleted) return "акаунт видалено";
  if (kind === "delete_profile") return null;
  if (a.status === "DISCONNECTED" && kind !== "open") return "акаунт відключено — спершу «Відкрити знову»";
  return null;
}

/** Нік: без @ і посилання; Instagram/Threads — латиниця, цифри, . і _. Facebook — може бути порожнім. */
export function normalizeUsername(platform: BrowserPlatform, raw: string | null | undefined): string | null {
  let s = (raw ?? "").trim();
  if (!s) return platform === "FACEBOOK" ? "" : null;
  const m = s.match(/(?:instagram\.com|threads\.(?:net|com)|facebook\.com)\/@?([A-Za-z0-9._]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, "");
  if (platform === "FACEBOOK") return /^[A-Za-z0-9.]{1,80}$/.test(s) ? s.toLowerCase() : null;
  s = s.toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(s) ? s : null;
}
