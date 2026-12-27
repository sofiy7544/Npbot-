/**
 * Вхід у CRM і співробітники («Налаштування → Команда»).
 *
 *  - Власник: логін порожній або «owner», пароль = ADMIN_API_TOKEN (як і раніше, без змін).
 *  - Співробітники: логін + пароль (scrypt), ролі OWNER / MANAGER / VIEWER.
 *
 * Токени:
 *  - власник — «s1.owner.<exp>.<випадкова позначка>.<sig>» (HMAC-SHA256 ключем, похідним від ADMIN_API_TOKEN), як і раніше;
 *  - етап 9: співробітник — «s2.<id сесії>.<exp>.<відбиток пароля>.<sig>»; сесія — рядок CrmSession,
 *    її можна завершити (власник у «Команді», або «Вийти»). Старі токени співробітників «s1.<id>…»
 *    діють до кінця терміну, якщо власник не натиснув «Завершити всі сесії».
 * Зміна пароля або вимкнення співробітника одразу робить старі сесії недійсними.
 * Зміна ADMIN_API_TOKEN розлогінює всіх.
 *
 * Етап 9: блокування — після LOGIN_MAX_ATTEMPTS невдалих спроб поспіль логін блокується на LOGIN_LOCK_MINUTES
 * (для неіснуючих логінів — так само, щоб відповідь не видавала, чи є такий логін). Вхід власника не змінено
 * (його захищає ліміт запитів на /login).
 */
import type { PrismaClient, StaffRole, StaffUser } from "@prisma/client";
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number }) => Promise<Buffer>;

export const SESSION_TTL_MS = 30 * 86_400_000; // 30 днів
/** Setting: відкликані токени власника [{h: sha256(token), exp: мс}] (див. logout). */
export const OWNER_REVOKED_KEY = "auth.owner.revoked";
const SCRYPT_N = 16384;
/** Як часто оновлювати «востаннє активний» у сесії (щоб не писати в базу на кожен запит). */
const SEEN_EVERY_MS = 5 * 60_000;

export type Principal = {
  kind: "owner" | "staff";
  staffId: bigint | null;
  login: string;
  name: string;
  role: StaffRole;
  /** Етап 9: id сесії (для «Вийти» і списку сесій); null — токен власника або старий токен. */
  sessionId?: string | null;
};

export type LoginResult =
  | { ok: true; token: string; user: Principal }
  | { ok: false; locked: false }
  | { ok: false; locked: true; retryAfterSec: number };

export type LockoutPolicy = { maxAttempts: number; lockMinutes: number };

/** Як підписувати події в історії замовлення: "crm:owner", "crm:olena". Ім'я показує CRM (StaffService.names). */
export const actorOf = (p: Principal) => `crm:${p.login}`;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 32, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !n || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const got = await scrypt(pw, Buffer.from(salt, "base64url"), expected.length, { N: Number(n) });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const sha = (s: string) => createHash("sha256").update(s).digest();
const pwPrint = (passwordHash: string) => createHash("sha256").update(passwordHash).digest("base64url").slice(0, 12);

/** Етап 9: «хто зробив» для людей — ім'я замість службового id. */
export function describeActor(actor: string | null | undefined, names: ReadonlyMap<string, string>): string | null {
  if (!actor) return null;
  if (actor === "system:payment") return "автоматично після оплати";
  const crm = /^(?:crm|manager):(.+)$/.exec(actor);
  if (crm) {
    const who = crm[1]!;
    if (who === "owner") return "Власник";
    return names.get(who.toLowerCase()) ?? who;
  }
  const tg = /^telegram:(\d+)(?::(.+))?$/.exec(actor);
  if (tg) return tg[2] ? `${tg[2]} (Telegram)` : `Telegram ${tg[1]}`;
  return null;
}

export class StaffService {
  private readonly key: Buffer | null;
  private readonly ownerDigest: Buffer | null;
  private readonly policy: LockoutPolicy;
  /** Невдалі спроби для логінів, яких немає в базі (щоб блокування не видавало, чи логін існує). */
  private readonly ghosts = new Map<string, { n: number; until: number }>();
  private namesCache: { at: number; map: Map<string, string> } | null = null;
  /**
   * Аудит 18.12.2026: відкликані токени власника (sha256 → термін дії, мс). Токен власника без стану,
   * тож «Вийти» раніше нічого не робило на сервері. Список — у Setting OWNER_REVOKED_KEY, у пам'яті — копія
   * (сервер завжди один екземпляр).
   */
  private ownerRevoked: Map<string, number> | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    adminToken: string,
    policy: Partial<LockoutPolicy> = {},
  ) {
    this.key = adminToken ? createHmac("sha256", adminToken).update("stanley-crm-session-v1").digest() : null;
    this.ownerDigest = adminToken ? sha(adminToken) : null;
    this.policy = { maxAttempts: policy.maxAttempts ?? 5, lockMinutes: policy.lockMinutes ?? 15 };
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  get lockout(): LockoutPolicy {
    return this.policy;
  }

  isOwnerToken(raw: string): boolean {
    return !!this.ownerDigest && timingSafeEqual(sha(raw), this.ownerDigest);
  }

  static owner(): Principal {
    return { kind: "owner", staffId: null, login: "owner", name: "Власник", role: "OWNER", sessionId: null };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.key!).update(body).digest("base64url");
  }

  /** Токен формату s1 (власник; для співробітників — лише сумісність зі старими токенами й тестами). */
  issue(p: Principal, passwordHash: string | null, now = Date.now()): string {
    const exp = Math.floor((now + SESSION_TTL_MS) / 1000);
    const sub = p.kind === "owner" ? "owner" : String(p.staffId);
    // Власнику — випадкова позначка замість «-»: кожен вхід дає окремий токен, і «Вийти» відкликає лише його.
    const mark = passwordHash ? pwPrint(passwordHash) : p.kind === "owner" ? randomBytes(6).toString("base64url") : "-";
    const body = `s1.${sub}.${exp}.${mark}`;
    return `${body}.${this.sign(body)}`;
  }

  /** Етап 9: нова сесія співробітника (рядок CrmSession) → токен s2. */
  private async openSession(u: StaffUser, meta: { ip?: string | null; userAgent?: string | null }, now: Date): Promise<{ token: string; sessionId: string }> {
    const sessionId = randomBytes(18).toString("base64url");
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await this.prisma.crmSession.create({
      data: {
        id: sessionId,
        staffId: u.id,
        ip: meta.ip?.slice(0, 64) ?? null,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
      },
    });
    const body = `s2.${sessionId}.${Math.floor(expiresAt.getTime() / 1000)}.${pwPrint(u.passwordHash)}`;
    return { token: `${body}.${this.sign(body)}`, sessionId };
  }

  /** Перевіряє Bearer-токен: сирий ADMIN_API_TOKEN (власник) або токен сесії. */
  async authenticate(raw: string, now = Date.now()): Promise<Principal | null> {
    if (!this.key) return null;
    if (this.isOwnerToken(raw)) return StaffService.owner();
    const parts = raw.split(".");
    if (parts.length !== 5 || (parts[0] !== "s1" && parts[0] !== "s2")) return null;
    const [ver, sub, exp, print, sig] = parts as [string, string, string, string, string];
    const expected = Buffer.from(this.sign(parts.slice(0, 4).join(".")));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    if (!/^\d+$/.test(exp) || Number(exp) * 1000 < now) return null;

    if (ver === "s2") {
      if (!/^[\w-]{10,40}$/.test(sub)) return null;
      const s = await this.prisma.crmSession.findUnique({ where: { id: sub }, include: { staff: true } });
      if (!s || s.revokedAt || s.expiresAt.getTime() < now) return null;
      const u = s.staff;
      if (!u.isActive || pwPrint(u.passwordHash) !== print) return null;
      if (u.sessionsRevokedAt && s.createdAt.getTime() < u.sessionsRevokedAt.getTime()) return null;
      if (now - s.lastSeenAt.getTime() > SEEN_EVERY_MS) {
        void this.prisma.crmSession.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } }).catch(() => undefined);
      }
      return { ...toPrincipal(u), sessionId: s.id };
    }

    if (sub === "owner") return (await this.isOwnerRevoked(raw, now)) ? null : StaffService.owner();
    if (!/^\d{1,18}$/.test(sub)) return null;
    const u = await this.prisma.staffUser.findUnique({ where: { id: BigInt(sub) } });
    if (!u || !u.isActive || pwPrint(u.passwordHash) !== print) return null;
    // Старий токен співробітника: «Завершити всі сесії» діє і на нього.
    const issuedAt = Number(exp) * 1000 - SESSION_TTL_MS;
    if (u.sessionsRevokedAt && issuedAt < u.sessionsRevokedAt.getTime()) return null;
    return toPrincipal(u);
  }

  /**
   * Вхід. Невірний логін і невірний пароль — однакова відповідь; після maxAttempts невдалих спроб поспіль —
   * блокування на lockMinutes (і для неіснуючого логіна теж).
   */
  async login(login: string, password: string, meta: { ip?: string | null; userAgent?: string | null } = {}, nowDate = new Date()): Promise<LoginResult> {
    if (!this.key) return { ok: false, locked: false };
    const now = nowDate.getTime();
    const l = login.trim().toLowerCase();
    if (!l || l === "owner") {
      if (!this.isOwnerToken(password)) return { ok: false, locked: false };
      const user = StaffService.owner();
      return { ok: true, token: this.issue(user, null, now), user };
    }
    const u = await this.prisma.staffUser.findUnique({ where: { login: l } });
    if (!u) {
      const g = this.ghosts.get(l);
      if (g && g.until > now) return { ok: false, locked: true, retryAfterSec: Math.ceil((g.until - now) / 1000) };
      // Хешуємо навіть для неіснуючого логіна — щоб час відповіді не видавав, чи є такий логін.
      await hashPassword(password);
      this.ghostFail(l, now);
      return { ok: false, locked: false };
    }
    if (u.lockedUntil && u.lockedUntil.getTime() > now) {
      return { ok: false, locked: true, retryAfterSec: Math.ceil((u.lockedUntil.getTime() - now) / 1000) };
    }
    const ok = await verifyPassword(password, u.passwordHash);
    if (!ok || !u.isActive) {
      if (!ok) await this.registerFailure(u, nowDate);
      return { ok: false, locked: false };
    }
    await this.prisma.staffUser.update({ where: { id: u.id }, data: { lastLoginAt: nowDate, failedLogins: 0, lockedUntil: null } });
    const { token, sessionId } = await this.openSession(u, meta, nowDate);
    return { ok: true, token, user: { ...toPrincipal(u), sessionId } };
  }

  private async registerFailure(u: StaffUser, now: Date): Promise<void> {
    const n = u.failedLogins + 1;
    const lock = n >= this.policy.maxAttempts;
    await this.prisma.staffUser.update({
      where: { id: u.id },
      data: lock ? { failedLogins: 0, lockedUntil: new Date(now.getTime() + this.policy.lockMinutes * 60_000) } : { failedLogins: n },
    });
  }

  private ghostFail(login: string, now: number): void {
    if (this.ghosts.size > 2000) this.ghosts.clear();
    const g = this.ghosts.get(login);
    // until = 0 — ще не блокували; минуле блокування — рахуємо з нуля.
    const n = (g && g.until === 0 ? g.n : 0) + 1;
    if (n >= this.policy.maxAttempts) this.ghosts.set(login, { n: 0, until: now + this.policy.lockMinutes * 60_000 });
    else this.ghosts.set(login, { n, until: 0 });
  }

  /**
   * «Вийти»: завершує поточну сесію. Токен власника (s1.owner…) потрапляє до списку відкликаних до кінця
   * свого терміну — вкрадений токен після «Вийти» більше не діє. Сирий ADMIN_API_TOKEN не відкликається
   * (це сам пароль власника — його міняють у Railway).
   */
  async logout(p: Principal, rawToken?: string, now = Date.now()): Promise<boolean> {
    if (p.kind === "owner") return rawToken ? this.revokeOwnerToken(rawToken, now) : false;
    if (!p.sessionId) return false;
    const r = await this.prisma.crmSession.updateMany({ where: { id: p.sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: "self" } });
    return r.count > 0;
  }

  private async loadOwnerRevoked(): Promise<Map<string, number>> {
    if (this.ownerRevoked) return this.ownerRevoked;
    const row = await this.prisma.setting.findUnique({ where: { key: OWNER_REVOKED_KEY } }).catch(() => null);
    const map = new Map<string, number>();
    const list = Array.isArray(row?.value) ? (row!.value as unknown[]) : [];
    for (const it of list) {
      const o = it as { h?: unknown; exp?: unknown };
      if (typeof o?.h === "string" && typeof o?.exp === "number") map.set(o.h, o.exp);
    }
    this.ownerRevoked = map;
    return map;
  }

  private async isOwnerRevoked(raw: string, now: number): Promise<boolean> {
    const map = await this.loadOwnerRevoked();
    if (!map.size) return false;
    const exp = map.get(createHash("sha256").update(raw).digest("base64url"));
    return exp !== undefined && exp > now;
  }

  private async revokeOwnerToken(raw: string, now: number): Promise<boolean> {
    const parts = raw.split(".");
    if (parts.length !== 5 || parts[0] !== "s1" || parts[1] !== "owner" || !/^\d+$/.test(parts[2]!)) return false;
    const exp = Number(parts[2]) * 1000;
    if (exp <= now) return false;
    const map = await this.loadOwnerRevoked();
    for (const [h, e] of map) if (e <= now) map.delete(h); // прострочені більше не потрібні
    map.set(createHash("sha256").update(raw).digest("base64url"), exp);
    const value = [...map].slice(-500).map(([h, e]) => ({ h, exp: e }));
    await this.prisma.setting.upsert({
      where: { key: OWNER_REVOKED_KEY },
      create: { key: OWNER_REVOKED_KEY, value, updatedBy: "owner" },
      update: { value, updatedBy: "owner" },
    });
    return true;
  }

  /** Активні сесії співробітника (для «Команди»). */
  async sessions(staffId: bigint, now = new Date()) {
    const u = await this.prisma.staffUser.findUnique({ where: { id: staffId }, select: { sessionsRevokedAt: true } });
    if (!u) return null;
    const rows = await this.prisma.crmSession.findMany({
      where: { staffId, revokedAt: null, expiresAt: { gt: now }, ...(u.sessionsRevokedAt ? { createdAt: { gte: u.sessionsRevokedAt } } : {}) },
      orderBy: { lastSeenAt: "desc" },
      take: 50,
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true },
    });
    return rows;
  }

  /** Завершити одну сесію (власник). */
  async revokeSession(sessionId: string, by: string): Promise<boolean> {
    const r = await this.prisma.crmSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: by } });
    return r.count > 0;
  }

  /** Завершити всі сесії співробітника — і нові (s2), і старі токени (s1). */
  async revokeAll(staffId: bigint, by: string, now = new Date()): Promise<number> {
    const exists = await this.prisma.staffUser.findUnique({ where: { id: staffId }, select: { id: true } });
    if (!exists) return -1;
    await this.prisma.staffUser.update({ where: { id: staffId }, data: { sessionsRevokedAt: now } });
    const r = await this.prisma.crmSession.updateMany({ where: { staffId, revokedAt: null }, data: { revokedAt: now, revokedBy: by } });
    return r.count;
  }

  /** Зняти блокування входу (власник). */
  async unlock(staffId: bigint): Promise<boolean> {
    const r = await this.prisma.staffUser.updateMany({ where: { id: staffId }, data: { failedLogins: 0, lockedUntil: null } });
    return r.count > 0;
  }

  list() {
    return this.prisma.staffUser.findMany({
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      select: { id: true, login: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true, lockedUntil: true, failedLogins: true },
    });
  }

  /** Етап 9: логін → ім'я (для журналів і «Діалогів»), кеш 30 с. */
  async names(): Promise<Map<string, string>> {
    if (this.namesCache && Date.now() - this.namesCache.at < 30_000) return this.namesCache.map;
    const rows = await this.prisma.staffUser.findMany({ select: { login: true, name: true } }).catch(() => []);
    const map = new Map(rows.map((r) => [r.login.toLowerCase(), r.name] as const));
    this.namesCache = { at: Date.now(), map };
    return map;
  }

  async create(input: { login: string; name: string; role: StaffRole; password: string }) {
    const login = input.login.trim().toLowerCase();
    if (login === "owner") throw new StaffError("Логін «owner» зарезервований для власника");
    const exists = await this.prisma.staffUser.findUnique({ where: { login } });
    if (exists) throw new StaffError("Такий логін уже є");
    const u = await this.prisma.staffUser.create({
      data: { login, name: input.name.trim(), role: input.role, passwordHash: await hashPassword(input.password) },
    });
    this.namesCache = null;
    return publicStaff(u);
  }

  async update(id: bigint, patch: { name?: string; role?: StaffRole; isActive?: boolean; password?: string }, by = "crm:owner") {
    const exists = await this.prisma.staffUser.findUnique({ where: { id } });
    if (!exists) return null;
    const u = await this.prisma.staffUser.update({
      where: { id },
      data: {
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...(patch.password ? { passwordHash: await hashPassword(patch.password), failedLogins: 0, lockedUntil: null } : {}),
      },
    });
    // Новий пароль або вимкнення — сесії вже недійсні (відбиток пароля / isActive); позначаємо їх завершеними для «Команди».
    if (patch.password || patch.isActive === false) {
      await this.prisma.crmSession.updateMany({ where: { staffId: id, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: by } });
    }
    this.namesCache = null;
    return publicStaff(u);
  }
}

export class StaffError extends Error {}

function toPrincipal(u: StaffUser): Principal {
  return { kind: "staff", staffId: u.id, login: u.login, name: u.name, role: u.role, sessionId: null };
}

function publicStaff(u: StaffUser) {
  const { passwordHash: _omit, ...rest } = u;
  return rest;
}
