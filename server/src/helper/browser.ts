/**
 * Browser Manager: окремий постійний профіль Chrome (окремий каталог) на кожен акаунт.
 * Вікно завжди видиме — менеджер сам входить, проходить перевірки й надсилає повідомлення.
 * Без stealth, без підміни відбитка, без розв'язування CAPTCHA: Chrome показує банер автоматизації.
 * Помічник лише відкриває офіційні сторінки й ДИВИТЬСЯ на стан входу (наявність сесії, посилання на свій профіль).
 */
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { type BrowserPlatform, type PageProbe, type ProbeResult, HOME, allowedUrl, detectState } from "../domain/social-browser.js";
import { helperHome, profileDir } from "./store.js";

export type AccountRef = { id: string; platform: BrowserPlatform; username: string; profileKey: string; wasAuthenticated: boolean };
export type Observation = ProbeResult & { url: string; displayName?: string; avatarUrl?: string; profileUrl?: string };

const SESSION_COOKIE: Record<BrowserPlatform, { domain: RegExp; names: string[] }> = {
  INSTAGRAM: { domain: /instagram\.com$/, names: ["sessionid"] },
  FACEBOOK: { domain: /facebook\.com$/, names: ["c_user"] },
  THREADS: { domain: /threads\.(com|net)$/, names: ["sessionid"] },
};

export type LaunchOptions = { headless?: boolean; home?: string; channel?: string; timeoutMs?: number };

export class BrowserManager {
  private open = new Map<string, { ctx: BrowserContext; account: AccountRef }>();
  constructor(
    private readonly opts: LaunchOptions = {},
    private readonly onClosed: (accountId: string) => void = () => undefined,
  ) {}

  isOpen(accountId: string) {
    return this.open.has(accountId);
  }
  openIds() {
    return [...this.open.keys()];
  }

  private async context(a: AccountRef): Promise<BrowserContext> {
    const cur = this.open.get(a.id);
    if (cur) return cur.ctx;
    // Один профіль = один акаунт: один і той самий profileKey двічі не відкриваємо.
    for (const o of this.open.values()) if (o.account.profileKey === a.profileKey) throw new Error("профіль уже відкритий іншим вікном");
    const ctx = await chromium.launchPersistentContext(profileDir(a.profileKey, this.opts.home ?? helperHome()), {
      channel: this.opts.channel ?? "chrome",
      headless: this.opts.headless ?? false,
      viewport: null,
      // Дані профілю шифрує Chrome ключем Keychain — прибираємо типові прапорці Playwright, що це вимикають.
      ignoreDefaultArgs: ["--use-mock-keychain", "--password-store=basic"],
      args: ["--no-first-run", "--no-default-browser-check"],
      timeout: this.opts.timeoutMs ?? 60_000,
    });
    ctx.on("close", () => {
      this.open.delete(a.id);
      this.onClosed(a.id);
    });
    this.open.set(a.id, { ctx, account: a });
    return ctx;
  }

  private async page(ctx: BrowserContext): Promise<Page> {
    const pages = ctx.pages();
    return pages[0] ?? (await ctx.newPage());
  }

  /** Відкрити (або перевести вікно) на адресу платформи і подивитись на стан. */
  async openAt(a: AccountRef, url: string | null): Promise<Observation> {
    const target = allowedUrl(a.platform, url) ?? HOME[a.platform];
    const ctx = await this.context(a);
    const page = await this.page(ctx);
    let loadError: string | null = null;
    try {
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: this.opts.timeoutMs ?? 45_000 });
      await page.waitForTimeout(2500); // сторінки платформ домальовуються скриптами
    } catch (e) {
      loadError = shortErr(e);
    }
    await page.bringToFront().catch(() => undefined);
    return this.observe(a, page, loadError);
  }

  /** Перевірка: вікно відкрите — дивимось на поточну сторінку платформи без переходу; закрите — відкриваємо головну. */
  async check(a: AccountRef): Promise<Observation> {
    const cur = this.open.get(a.id);
    if (cur) {
      const page = await this.page(cur.ctx);
      if (allowedUrl(a.platform, page.url())) return this.observe(a, page, null);
      return this.openAt(a, HOME[a.platform]);
    }
    const o = await this.openAt(a, HOME[a.platform]);
    return o;
  }

  /** Тихе спостереження (раз на хвилину) лише за відкритими вікнами, без жодних переходів. */
  async peek(accountId: string): Promise<Observation | null> {
    const cur = this.open.get(accountId);
    if (!cur) return null;
    const page = cur.ctx.pages()[0];
    if (!page || !allowedUrl(cur.account.platform, page.url())) return null;
    return this.observe(cur.account, page, null);
  }

  async close(accountId: string) {
    const cur = this.open.get(accountId);
    if (cur) await cur.ctx.close().catch(() => undefined);
    this.open.delete(accountId);
  }

  async closeAll() {
    await Promise.all(this.openIds().map((id) => this.close(id)));
  }

  /** Діагностичний знімок — лише локально. */
  async screenshot(accountId: string): Promise<string | null> {
    const cur = this.open.get(accountId);
    const page = cur?.ctx.pages()[0];
    if (!page) return null;
    const f = path.join(this.opts.home ?? helperHome(), "diagnostics", `${accountId}-${Date.now()}.png`);
    await page.screenshot({ path: f }).catch(() => undefined);
    return f;
  }

  private async observe(a: AccountRef, page: Page, loadError: string | null): Promise<Observation> {
    const url = page.url();
    const sc = SESSION_COOKIE[a.platform];
    // Лише наявність cookie з потрібною назвою — значення не читаємо далі цього рядка й нікуди не передаємо.
    const cookies = await page.context().cookies().catch(() => []);
    const cookieSession = cookies.some((c) => sc.domain.test(c.domain.replace(/^\./, "")) && sc.names.includes(c.name) && !!c.value);
    const u = a.username.replace(/^@/, "");
    let ownProfileLink: boolean | null = null;
    if (u && a.platform === "FACEBOOK" && /^\d{5,20}$/.test(u)) {
      // Facebook: профіль за номером. Номер поточного користувача порівнюємо ЛИШЕ тут, на комп'ютері; нікуди не передаємо.
      const cu = cookies.find((c) => /facebook\.com$/.test(c.domain.replace(/^\./, "")) && c.name === "c_user");
      ownProfileLink = cu ? cu.value === u : false;
    } else if (u) {
      const sel =
        a.platform === "INSTAGRAM" ? `a[href="/${u}/"], a[href="https://www.instagram.com/${u}/"]`
          : a.platform === "THREADS" ? `a[href="/@${u}"], a[href="https://www.threads.com/@${u}"], a[href="https://www.threads.net/@${u}"]`
            : `a[href*="facebook.com/${u}"], a[href="/${u}"]`;
      ownProfileLink = (await page.locator(sel).count().catch(() => 0)) > 0;
    }
    const loginVisible = (await page.locator('input[type="password"]').count().catch(() => 0)) > 0;
    // Видно посилання на власний профіль — це теж ознака входу (назва cookie сесії в Threads може відрізнятися).
    const hasSession = cookieSession || ownProfileLink === true;
    const probe: PageProbe = { platform: a.platform, url, hasSession, ownProfileLink, loginVisible, loadError };
    const stored = this.open.get(a.id);
    const r = detectState(probe, a.wasAuthenticated || !!stored?.account.wasAuthenticated);
    if (r.status === "AUTHENTICATED" && stored) stored.account.wasAuthenticated = true;
    const extra: Partial<Observation> = {};
    if (r.status === "AUTHENTICATED" && a.platform === "INSTAGRAM" && u) {
      // Аватар: власне фото профілю в навігації (alt «<нік>'s profile picture»). Лише https-адреса картинки.
      const src = await page.locator(`img[alt^="${u}"]`).first().getAttribute("src", { timeout: 1000 }).catch(() => null);
      if (src && src.startsWith("https://")) extra.avatarUrl = src;
      extra.profileUrl = `https://www.instagram.com/${u}/`;
    }
    if (r.status === "AUTHENTICATED" && a.platform === "THREADS" && u) extra.profileUrl = `https://www.threads.com/@${u}`;
    return { ...r, url, ...extra };
  }
}

export function shortErr(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.split("\n")[0]!.replace(/\s+/g, " ").slice(0, 200);
}
