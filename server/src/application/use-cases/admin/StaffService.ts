/**
 * Вхід у CRM і співробітники.
 *
 *  - Власник: логін порожній або «owner», пароль = ADMIN_API_TOKEN (як і раніше).
 *  - Співробітники: логін + пароль (scrypt), ролі OWNER / MANAGER / VIEWER.
 *
 * Після входу видається підписаний токен сесії (HMAC-SHA256 ключем, похідним від
 * ADMIN_API_TOKEN), живе SESSION_TTL. Токен співробітника містить відбиток його пароля:
 * зміна пароля або вимкнення співробітника одразу робить старі сесії недійсними.
 * Зміна ADMIN_API_TOKEN розлогінює всіх.
 */
import type { PrismaClient, StaffRole, StaffUser } from "@prisma/client";
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number }) => Promise<Buffer>;

export const SESSION_TTL_MS = 30 * 86_400_000; // 30 днів
const SCRYPT_N = 16384;

export type Principal = {
  kind: "owner" | "staff";
  staffId: bigint | null;
  login: string;
  name: string;
  role: StaffRole;
};

/** Як підписувати події в історії замовлення: "crm:owner", "crm:olena". */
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

export class StaffService {
  private readonly key: Buffer | null;
  private readonly ownerDigest: Buffer | null;

  constructor(
    private readonly prisma: PrismaClient,
    adminToken: string,
  ) {
    this.key = adminToken ? createHmac("sha256", adminToken).update("stanley-crm-session-v1").digest() : null;
    this.ownerDigest = adminToken ? sha(adminToken) : null;
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  isOwnerToken(raw: string): boolean {
    return !!this.ownerDigest && timingSafeEqual(sha(raw), this.ownerDigest);
  }

  static owner(): Principal {
    return { kind: "owner", staffId: null, login: "owner", name: "Власник", role: "OWNER" };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.key!).update(body).digest("base64url");
  }

  issue(p: Principal, passwordHash: string | null, now = Date.now()): string {
    const exp = Math.floor((now + SESSION_TTL_MS) / 1000);
    const sub = p.kind === "owner" ? "owner" : String(p.staffId);
    const body = `s1.${sub}.${exp}.${passwordHash ? pwPrint(passwordHash) : "-"}`;
    return `${body}.${this.sign(body)}`;
  }

  /** Перевіряє Bearer-токен: сирий ADMIN_API_TOKEN (власник) або токен сесії. */
  async authenticate(raw: string, now = Date.now()): Promise<Principal | null> {
    if (!this.key) return null;
    if (this.isOwnerToken(raw)) return StaffService.owner();
    const parts = raw.split(".");
    if (parts.length !== 5 || parts[0] !== "s1") return null;
    const [, sub, exp, print, sig] = parts as [string, string, string, string, string];
    const expected = Buffer.from(this.sign(parts.slice(0, 4).join(".")));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    if (!/^\d+$/.test(exp) || Number(exp) * 1000 < now) return null;
    if (sub === "owner") return StaffService.owner();
    if (!/^\d{1,18}$/.test(sub)) return null;
    const u = await this.prisma.staffUser.findUnique({ where: { id: BigInt(sub) } });
    if (!u || !u.isActive || pwPrint(u.passwordHash) !== print) return null;
    return toPrincipal(u);
  }

  /** Вхід: повертає токен сесії або null (однакова відповідь на невірний логін і пароль). */
  async login(login: string, password: string): Promise<{ token: string; user: Principal } | null> {
    if (!this.key) return null;
    const l = login.trim().toLowerCase();
    if (!l || l === "owner") {
      if (!this.isOwnerToken(password)) return null;
      const user = StaffService.owner();
      return { token: this.issue(user, null), user };
    }
    const u = await this.prisma.staffUser.findUnique({ where: { login: l } });
    // Хешуємо навіть для неіснуючого логіна — щоб час відповіді не видавав, чи є такий логін.
    const ok = u ? await verifyPassword(password, u.passwordHash) : (await hashPassword(password), false);
    if (!u || !ok || !u.isActive) return null;
    await this.prisma.staffUser.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
    const user = toPrincipal(u);
    return { token: this.issue(user, u.passwordHash), user };
  }

  list() {
    return this.prisma.staffUser.findMany({
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      select: { id: true, login: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
    });
  }

  async create(input: { login: string; name: string; role: StaffRole; password: string }) {
    const login = input.login.trim().toLowerCase();
    if (login === "owner") throw new StaffError("Логін «owner» зарезервований для власника");
    const exists = await this.prisma.staffUser.findUnique({ where: { login } });
    if (exists) throw new StaffError("Такий логін уже є");
    const u = await this.prisma.staffUser.create({
      data: { login, name: input.name.trim(), role: input.role, passwordHash: await hashPassword(input.password) },
    });
    return publicStaff(u);
  }

  async update(id: bigint, patch: { name?: string; role?: StaffRole; isActive?: boolean; password?: string }) {
    const exists = await this.prisma.staffUser.findUnique({ where: { id } });
    if (!exists) return null;
    const u = await this.prisma.staffUser.update({
      where: { id },
      data: {
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...(patch.password ? { passwordHash: await hashPassword(patch.password) } : {}),
      },
    });
    return publicStaff(u);
  }
}

export class StaffError extends Error {}

function toPrincipal(u: StaffUser): Principal {
  return { kind: "staff", staffId: u.id, login: u.login, name: u.name, role: u.role };
}

function publicStaff(u: StaffUser) {
  const { passwordHash: _omit, ...rest } = u;
  return rest;
}
