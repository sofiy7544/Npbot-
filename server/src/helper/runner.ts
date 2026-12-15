/**
 * Цикл помічника: забирає команди з CRM (раз на 2 с), виконує по одній, звітує.
 * Раз на хвилину тихо дивиться на відкриті вікна (без переходів), щоб помітити кінець сесії.
 * Логи — без токенів і без вмісту сторінок.
 */
import type { CommandKind } from "../domain/social-browser.js";
import { HELPER_POLL_MS } from "../domain/social-browser.js";
import { BrowserManager, type AccountRef, type Observation, shortErr } from "./browser.js";
import { deleteProfile, type HelperConfig } from "./store.js";

export const HELPER_VERSION = "1.0.0";

type Command = { id: string; kind: CommandKind; url: string; account: AccountRef };
type Log = (msg: string) => void;

export class CrmClient {
  constructor(private readonly c: HelperConfig) {}
  async call<T>(method: "GET" | "POST", p: string, body?: unknown): Promise<T> {
    const res = await fetch(new URL("/api/helper" + p, this.c.crmUrl), {
      method,
      headers: { authorization: `Bearer ${this.c.token}`, "x-helper-version": HELPER_VERSION, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
    if (!res.ok || j.ok === false) {
      const e = new Error(j.error || `CRM відповіла ${res.status}`) as Error & { status?: number };
      e.status = res.status;
      throw e;
    }
    return j;
  }
}

const report = (o: Observation, browserOpen: boolean) => ({
  ok: o.status !== "ERROR",
  status: o.status,
  note: o.note,
  browserOpen,
  ...(o.avatarUrl ? { avatarUrl: o.avatarUrl } : {}),
  ...(o.profileUrl ? { profileUrl: o.profileUrl } : {}),
  ...(o.status === "ERROR" ? { error: o.note } : {}),
});

export class HelperRunner {
  private stopped = false;
  private last = new Map<string, string>();
  readonly browser: BrowserManager;
  constructor(
    private readonly crm: CrmClient,
    private readonly opts: { home?: string; headless?: boolean; log?: Log; pollMs?: number; peekMs?: number } = {},
  ) {
    this.browser = new BrowserManager({ home: opts.home, headless: opts.headless }, (id) => {
      // Менеджер закрив вікно сам — CRM має це знати.
      this.crm.call("POST", `/accounts/${id}/state`, { ok: true, browserOpen: false }).catch(() => undefined);
    });
  }
  private log(m: string) {
    (this.opts.log ?? ((x) => console.log(new Date().toISOString().slice(11, 19), x)))(m);
  }

  async execute(c: Command): Promise<void> {
    const a = c.account;
    this.log(`команда ${c.kind} → ${a.platform} @${a.username || "—"}`);
    try {
      if (c.kind === "open") {
        const o = await this.browser.openAt(a, c.url);
        if (o.status === "ERROR") await this.browser.screenshot(a.id);
        this.last.set(a.id, o.status);
        await this.crm.call("POST", `/commands/${c.id}/result`, report(o, this.browser.isOpen(a.id)));
      } else if (c.kind === "check") {
        const o = await this.browser.check(a);
        this.last.set(a.id, o.status);
        await this.crm.call("POST", `/commands/${c.id}/result`, report(o, this.browser.isOpen(a.id)));
      } else if (c.kind === "close") {
        await this.browser.close(a.id);
        await this.crm.call("POST", `/commands/${c.id}/result`, { ok: true, browserOpen: false });
      } else if (c.kind === "delete_profile") {
        await this.browser.close(a.id);
        await deleteProfile(a.profileKey, this.opts.home);
        await this.crm.call("POST", `/commands/${c.id}/result`, { ok: true, browserOpen: false });
      }
      this.log(`готово: ${c.kind}`);
    } catch (e) {
      const msg = shortErr(e);
      this.log(`помилка ${c.kind}: ${msg}`);
      await this.crm.call("POST", `/commands/${c.id}/result`, { ok: false, status: "ERROR", error: msg, browserOpen: this.browser.isOpen(a.id) }).catch(() => undefined);
    }
  }

  /** Один крок: забрати й виконати команду. true — була команда. */
  async tick(): Promise<boolean> {
    const r = await this.crm.call<{ command: Command | null }>("GET", "/commands/next");
    if (!r.command) return false;
    await this.execute(r.command);
    return true;
  }

  async peekAll() {
    for (const id of this.browser.openIds()) {
      const o = await this.browser.peek(id).catch(() => null);
      if (!o || this.last.get(id) === o.status) continue;
      this.last.set(id, o.status);
      this.log(`стан змінився: ${o.status}`);
      await this.crm.call("POST", `/accounts/${id}/state`, report(o, true)).catch(() => undefined);
    }
  }

  async run() {
    let backoff = 0;
    let lastPeek = Date.now();
    const pollMs = this.opts.pollMs ?? HELPER_POLL_MS;
    while (!this.stopped) {
      try {
        const had = await this.tick();
        backoff = 0;
        if (Date.now() - lastPeek > (this.opts.peekMs ?? 60_000)) {
          lastPeek = Date.now();
          await this.peekAll();
        }
        if (had) continue;
      } catch (e) {
        const st = (e as { status?: number }).status;
        if (st === 401) {
          this.log("CRM не приймає токен помічника (його відкликали?). Зупиняюсь — створіть нову пару в CRM.");
          break;
        }
        backoff = Math.min(backoff ? backoff * 2 : 2_000, 30_000);
        this.log(`CRM недоступна (${shortErr(e)}), повтор через ${backoff / 1000} с`);
      }
      await new Promise((r) => setTimeout(r, backoff || pollMs));
    }
    await this.browser.closeAll();
  }

  stop() {
    this.stopped = true;
  }
}
