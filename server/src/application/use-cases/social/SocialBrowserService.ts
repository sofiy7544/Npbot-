/**
 * Social Browser — облік браузерних робочих місць соцмереж і черга команд помічнику.
 *
 * Сервер НЕ запускає браузер і не бачить паролів, cookies чи вмісту профілів. Він:
 *  - веде акаунти (платформа, нік, статус, журнал, збережені посилання);
 *  - видає помічнику токен «пари» (показується один раз, у базі — sha256);
 *  - ставить команди open / check / close / delete_profile; помічник забирає кожну рівно раз (умовний claim);
 *  - приймає звіт помічника про стан (перевірені правила domain/social-browser.ts).
 * Акаунт прив'язується до помічника, що першим відкрив його профіль: команди цього акаунта іде лише туди.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, SocialAccount } from "@prisma/client";
import {
  type AccountStatus,
  type BrowserPlatform,
  type CommandKind,
  type Shortcut,
  ACCOUNT_STATUSES,
  COMMAND_TTL_MS,
  HELPER_ONLINE_MS,
  HOME,
  allowedUrl,
  commandAllowed,
  normalizeUsername,
  shortcutUrl,
} from "../../../domain/social-browser.js";
import { makeLogger } from "../../../shared/logger.js";

const log = makeLogger("social-browser");

export class SocialBrowserError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const clip = (s: unknown, n: number): string | null => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : null);
const httpsOrNull = (s: unknown): string | null => {
  const v = clip(s, 1000);
  if (!v) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
};

export type HelperView = { id: string; name: string; online: boolean; lastSeenAt: string | null; version: string | null; createdBy: string; revoked: boolean };

export type HelperReport = {
  ok: boolean;
  status?: string;
  note?: string;
  displayName?: string;
  avatarUrl?: string;
  profileUrl?: string;
  browserOpen?: boolean;
  error?: string;
};

export class SocialBrowserService {
  constructor(private readonly d: { prisma: PrismaClient; now?: () => Date }) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }

  private async event(accountId: bigint, kind: string, actor: string, detail: Record<string, unknown> = {}, tx: Prisma.TransactionClient | PrismaClient = this.d.prisma) {
    await tx.socialAccountEvent.create({ data: { accountId, kind, actor, detail: detail as Prisma.InputJsonValue } });
  }

  private async account(id: bigint): Promise<SocialAccount> {
    const a = await this.d.prisma.socialAccount.findUnique({ where: { id } });
    if (!a || a.deletedAt) throw new SocialBrowserError(404, "Акаунт не знайдено");
    return a;
  }

  // ───────────────────────── Помічники (лише власник) ─────────────────────────

  /** Новий помічник. Токен повертається ОДИН раз — у базі лише його хеш. */
  async pairHelper(name: string, actor: string): Promise<{ id: string; token: string }> {
    const n = clip(name, 60);
    if (!n) throw new SocialBrowserError(400, "Назвіть комп'ютер, напр. «MacBook Софії»");
    const token = "shp_" + randomBytes(32).toString("base64url");
    const h = await this.d.prisma.socialHelper.create({ data: { name: n, tokenHash: hashToken(token), createdBy: actor } });
    log.info({ helperId: String(h.id), actor }, "social.helper_paired");
    return { id: String(h.id), token };
  }

  async helpers(): Promise<HelperView[]> {
    const now = this.now().getTime();
    const rows = await this.d.prisma.socialHelper.findMany({ orderBy: { createdAt: "asc" } });
    return rows.map((h) => ({
      id: String(h.id),
      name: h.name,
      online: !h.revokedAt && !!h.lastSeenAt && now - h.lastSeenAt.getTime() <= HELPER_ONLINE_MS,
      lastSeenAt: h.lastSeenAt?.toISOString() ?? null,
      version: h.version,
      createdBy: h.createdBy,
      revoked: !!h.revokedAt,
    }));
  }

  /** Відкликати помічника: його токен більше не діє, черга його команд скасовується. */
  async revokeHelper(id: bigint, actor: string): Promise<void> {
    const h = await this.d.prisma.socialHelper.findUnique({ where: { id } });
    if (!h) throw new SocialBrowserError(404, "Помічника не знайдено");
    await this.d.prisma.$transaction([
      this.d.prisma.socialHelper.update({ where: { id }, data: { revokedAt: h.revokedAt ?? this.now() } }),
      this.d.prisma.socialCommand.updateMany({ where: { helperId: id, status: { in: ["queued", "taken"] } }, data: { status: "expired", doneAt: this.now() } }),
      this.d.prisma.socialAccount.updateMany({ where: { helperId: id, deletedAt: null }, data: { browserOpen: false } }),
    ]);
    log.info({ helperId: String(id), actor }, "social.helper_revoked");
  }

  // ───────────────────────── Акаунти ─────────────────────────

  async create(i: { platform: BrowserPlatform; label: string; username?: string | null }, actor: string) {
    const username = normalizeUsername(i.platform, i.username);
    if (username === null) throw new SocialBrowserError(400, i.platform === "FACEBOOK" ? "Нік Facebook: латиниця, цифри, крапка" : "Вкажіть нік (латиниця, цифри, крапка, _) — без нього вхід неможливо підтвердити");
    const label = clip(i.label, 60) || (username ? `@${username}` : i.platform);
    const dup = username ? await this.d.prisma.socialAccount.findFirst({ where: { platform: i.platform, username, deletedAt: null } }) : null;
    if (dup) throw new SocialBrowserError(409, "Такий акаунт уже додано");
    const a = await this.d.prisma.socialAccount.create({ data: { platform: i.platform, label, username, profileKey: randomUUID(), createdBy: actor } });
    await this.event(a.id, "created", actor, { platform: i.platform, username });
    return this.view(a);
  }

  async rename(id: bigint, label: string, actor: string) {
    const a = await this.account(id);
    const l = clip(label, 60);
    if (!l) throw new SocialBrowserError(400, "Порожня назва");
    const u = await this.d.prisma.socialAccount.update({ where: { id }, data: { label: l } });
    await this.event(id, "renamed", actor, { from: a.label, to: l });
    return this.view(u);
  }

  /**
   * Видалити робоче місце. Якщо профіль уже є на комп'ютері помічника — спершу помічник стирає його
   * (команда delete_profile), і лише після звіту акаунт зникає. Профілю ніде немає — видаляємо одразу.
   */
  async remove(id: bigint, actor: string): Promise<{ pending: boolean }> {
    const a = await this.account(id);
    if (!a.helperId) {
      await this.d.prisma.socialAccount.update({ where: { id }, data: { deletedAt: this.now(), status: "DISCONNECTED", browserOpen: false } });
      await this.event(id, "deleted", actor, { profile: "не створювався" });
      return { pending: false };
    }
    const h = await this.d.prisma.socialHelper.findUnique({ where: { id: a.helperId } });
    if (!h || h.revokedAt) {
      // Комп'ютер відкликано — стерти профіль ми вже не можемо. Чесно записуємо це в журнал.
      await this.d.prisma.socialAccount.update({ where: { id }, data: { deletedAt: this.now(), status: "DISCONNECTED", browserOpen: false } });
      await this.event(id, "deleted", actor, { profile: "лишився на відкликаному комп'ютері — видаліть теку профілю вручну", profileId: a.profileKey.slice(0, 8) });
      return { pending: false };
    }
    await this.enqueue(a, "delete_profile", null, actor);
    return { pending: true };
  }

  private async expireStale() {
    await this.d.prisma.socialCommand.updateMany({
      where: { status: "queued", createdAt: { lt: new Date(this.now().getTime() - COMMAND_TTL_MS) } },
      data: { status: "expired", doneAt: this.now() },
    });
  }

  private async enqueue(a: SocialAccount, kind: CommandKind, url: string | null, actor: string) {
    await this.expireStale();
    // Та сама команда вже чекає — не дублюємо (подвійне натискання).
    const same = await this.d.prisma.socialCommand.findFirst({ where: { accountId: a.id, kind, url, status: { in: ["queued", "taken"] } } });
    if (same) return same;
    const c = await this.d.prisma.socialCommand.create({ data: { accountId: a.id, kind, url, helperId: a.helperId, createdBy: actor } });
    await this.event(a.id, "command", actor, { kind, url, commandId: String(c.id) });
    return c;
  }

  /** Команда з CRM. url або shortcut — куди перейти (лише офіційні сторінки платформи). */
  async command(id: bigint, kind: CommandKind, opts: { url?: string | null; shortcut?: Shortcut | null }, actor: string) {
    const a = await this.account(id);
    const platform = a.platform as BrowserPlatform;
    const why = commandAllowed(kind, { status: a.status as AccountStatus, deleted: !!a.deletedAt });
    if (why) throw new SocialBrowserError(409, why);
    let url: string | null = null;
    if (kind === "open") {
      if (opts.url) {
        url = allowedUrl(platform, opts.url);
        if (!url) throw new SocialBrowserError(400, `Посилання має вести на офіційний сайт (${new URL(HOME[platform]).hostname})`);
      } else if (opts.shortcut) {
        url = shortcutUrl(platform, opts.shortcut, a.username);
        if (!url) throw new SocialBrowserError(400, "Цей перехід недоступний для акаунта (немає ніка)");
      }
    }
    const c = await this.enqueue(a, kind, url, actor);
    const helpers = await this.helpers();
    const target = a.helperId ? helpers.find((h) => h.id === String(a.helperId)) : helpers.find((h) => h.online && !h.revoked);
    return { commandId: String(c.id), status: c.status, helperOnline: !!target?.online, helperName: target?.name ?? null };
  }

  async commandStatus(commandId: bigint) {
    await this.expireStale();
    const c = await this.d.prisma.socialCommand.findUnique({ where: { id: commandId } });
    if (!c) throw new SocialBrowserError(404, "Команду не знайдено");
    return { id: String(c.id), kind: c.kind, status: c.status, result: c.result, doneAt: c.doneAt?.toISOString() ?? null };
  }

  async saveLink(id: bigint, i: { url: string; note?: string | null }, actor: string) {
    const a = await this.account(id);
    const url = allowedUrl(a.platform as BrowserPlatform, i.url);
    if (!url) throw new SocialBrowserError(400, "Посилання має вести на сайт цієї платформи (https)");
    await this.event(id, "link", actor, { url, note: clip(i.note, 300) });
    await this.d.prisma.socialAccount.update({ where: { id }, data: { lastActivityAt: this.now() } });
    return { url };
  }

  view(a: SocialAccount, helpers?: HelperView[]) {
    const h = a.helperId && helpers ? helpers.find((x) => x.id === String(a.helperId)) : null;
    return {
      id: String(a.id),
      platform: a.platform,
      label: a.label,
      username: a.username,
      displayName: a.displayName,
      profileUrl: a.profileUrl ?? (a.username ? shortcutUrl(a.platform as BrowserPlatform, "profile", a.username) : null),
      avatarUrl: a.avatarUrl,
      profileId: a.profileKey.slice(0, 8),
      status: a.status,
      statusNote: a.statusNote,
      browserOpen: a.browserOpen,
      lastCheckAt: a.lastCheckAt?.toISOString() ?? null,
      lastActivityAt: a.lastActivityAt?.toISOString() ?? null,
      lastError: a.lastError,
      helper: h ? { id: h.id, name: h.name, online: h.online } : null,
      createdAt: a.createdAt.toISOString(),
    };
  }

  async list() {
    const [rows, helpers] = await Promise.all([
      this.d.prisma.socialAccount.findMany({ where: { deletedAt: null }, orderBy: [{ platform: "asc" }, { createdAt: "asc" }] }),
      this.helpers(),
    ]);
    return { items: rows.map((a) => this.view(a, helpers)), helpers };
  }

  async get(id: bigint) {
    const a = await this.account(id);
    const [events, helpers, pending] = await Promise.all([
      this.d.prisma.socialAccountEvent.findMany({ where: { accountId: id }, orderBy: { at: "desc" }, take: 100 }),
      this.helpers(),
      this.d.prisma.socialCommand.findMany({ where: { accountId: id, status: { in: ["queued", "taken"] } }, orderBy: { createdAt: "asc" } }),
    ]);
    return {
      account: this.view(a, helpers),
      events: events.map((e) => ({ id: String(e.id), kind: e.kind, actor: e.actor, at: e.at.toISOString(), detail: e.detail })),
      links: events.filter((e) => e.kind === "link").map((e) => ({ at: e.at.toISOString(), actor: e.actor, ...(e.detail as Record<string, unknown>) })),
      pending: pending.map((c) => ({ id: String(c.id), kind: c.kind, status: c.status, createdAt: c.createdAt.toISOString() })),
    };
  }

  // ───────────────────────── API помічника ─────────────────────────

  async authHelper(token: string | null | undefined, version?: string | null) {
    if (!token || !token.startsWith("shp_")) throw new SocialBrowserError(401, "Невірний токен помічника");
    const h = await this.d.prisma.socialHelper.findUnique({ where: { tokenHash: hashToken(token) } });
    if (!h || h.revokedAt) throw new SocialBrowserError(401, "Помічника відключено або токен невірний");
    await this.d.prisma.socialHelper.update({ where: { id: h.id }, data: { lastSeenAt: this.now(), ...(version ? { version: version.slice(0, 40) } : {}) } });
    return h;
  }

  /** Забрати наступну команду (рівно раз). Акаунт без помічника прив'язується до того, хто забрав. */
  async poll(helperId: bigint) {
    await this.expireStale();
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await this.d.prisma.socialCommand.findFirst({
        where: {
          status: "queued",
          OR: [{ helperId }, { helperId: null, account: { helperId: null } }, { helperId: null, account: { helperId } }],
          account: { OR: [{ deletedAt: null }] },
        },
        orderBy: { createdAt: "asc" },
        include: { account: true },
      });
      if (!next) return null;
      const claimed = await this.d.prisma.socialCommand.updateMany({ where: { id: next.id, status: "queued" }, data: { status: "taken", helperId, takenAt: this.now() } });
      if (claimed.count !== 1) continue; // інший помічник встиг — беремо наступну
      if (!next.account.helperId) {
        const bound = await this.d.prisma.socialAccount.updateMany({ where: { id: next.accountId, helperId: null }, data: { helperId } });
        if (bound.count !== 1) {
          // Акаунт щойно прив'язався до іншого комп'ютера — команда не наша.
          await this.d.prisma.socialCommand.update({ where: { id: next.id }, data: { status: "queued", helperId: null, takenAt: null } });
          continue;
        }
        await this.event(next.accountId, "helper", "helper:" + helperId, { bound: String(helperId) });
      }
      const a = next.account;
      return {
        id: String(next.id),
        kind: next.kind as CommandKind,
        url: next.url ?? HOME[a.platform as BrowserPlatform],
        account: { id: String(a.id), platform: a.platform as BrowserPlatform, username: a.username, profileKey: a.profileKey, wasAuthenticated: a.status === "AUTHENTICATED" },
      };
    }
    return null;
  }

  private stateData(r: HelperReport) {
    const status = r.status && (ACCOUNT_STATUSES as string[]).includes(r.status) ? (r.status as AccountStatus) : null;
    return {
      ...(status ? { status, lastCheckAt: this.now() } : {}),
      ...(r.note !== undefined ? { statusNote: clip(r.note, 300) } : {}),
      ...(r.displayName !== undefined ? { displayName: clip(r.displayName, 120) } : {}),
      ...(r.avatarUrl !== undefined ? { avatarUrl: httpsOrNull(r.avatarUrl) } : {}),
      ...(r.profileUrl !== undefined ? { profileUrl: httpsOrNull(r.profileUrl) } : {}),
      ...(r.browserOpen !== undefined ? { browserOpen: !!r.browserOpen } : {}),
      lastError: r.ok ? null : clip(r.error, 300) || "помилка помічника",
      lastActivityAt: this.now(),
    };
  }

  /** Звіт про виконання команди. Лише той помічник, що її забрав. */
  async report(helperId: bigint, commandId: bigint, r: HelperReport) {
    const c = await this.d.prisma.socialCommand.findUnique({ where: { id: commandId }, include: { account: true } });
    if (!c || c.helperId !== helperId) throw new SocialBrowserError(404, "Команду не знайдено");
    const done = await this.d.prisma.socialCommand.updateMany({
      where: { id: commandId, status: "taken" },
      data: { status: r.ok ? "done" : "failed", doneAt: this.now(), result: { status: r.status ?? null, note: clip(r.note, 300), error: clip(r.error, 300) } as Prisma.InputJsonValue },
    });
    if (done.count !== 1) return { duplicate: true };
    const actor = "helper:" + helperId;
    if (c.kind === "delete_profile" && r.ok) {
      await this.d.prisma.socialAccount.update({ where: { id: c.accountId }, data: { deletedAt: this.now(), status: "DISCONNECTED", browserOpen: false, helperId: null } });
      await this.event(c.accountId, "deleted", actor, { profile: "стерто на комп'ютері помічника" });
      return { duplicate: false };
    }
    const data = this.stateData(r);
    if (c.kind === "close" && r.ok) Object.assign(data, { browserOpen: false });
    await this.d.prisma.socialAccount.update({ where: { id: c.accountId }, data });
    await this.event(c.accountId, "status", actor, { command: c.kind, ok: r.ok, status: data.status ?? null, note: data.statusNote ?? null, error: data.lastError });
    return { duplicate: false };
  }

  /** Помічник сам помітив зміну (вікно закрили, сесія злетіла). Лише для акаунтів, прив'язаних до нього. */
  async observe(helperId: bigint, accountId: bigint, r: HelperReport) {
    const a = await this.d.prisma.socialAccount.findUnique({ where: { id: accountId } });
    if (!a || a.deletedAt || a.helperId !== helperId) throw new SocialBrowserError(404, "Акаунт не прив'язаний до цього помічника");
    const data = this.stateData(r);
    await this.d.prisma.socialAccount.update({ where: { id: accountId }, data });
    if (data.status && data.status !== a.status) {
      await this.event(accountId, "status", "helper:" + helperId, { observed: true, from: a.status, status: data.status, note: data.statusNote ?? null });
    }
  }

  /** Акаунти, профілі яких лежать на цьому помічнику (для фонової перевірки й прибирання). */
  async helperAccounts(helperId: bigint) {
    const rows = await this.d.prisma.socialAccount.findMany({ where: { helperId, deletedAt: null } });
    return rows.map((a) => ({ id: String(a.id), platform: a.platform as BrowserPlatform, username: a.username, profileKey: a.profileKey, status: a.status }));
  }

  /** Відключити: закрити вікно, статус DISCONNECTED. Профіль лишається на комп'ютері (повторне «Відкрити» поверне). */
  async disconnect(id: bigint, actor: string) {
    const a = await this.account(id);
    if (a.helperId && a.browserOpen) await this.enqueue(a, "close", null, actor);
    await this.d.prisma.socialAccount.update({ where: { id }, data: { status: "DISCONNECTED", statusNote: "відключено в CRM" } });
    await this.event(id, "disconnected", actor);
  }
}
