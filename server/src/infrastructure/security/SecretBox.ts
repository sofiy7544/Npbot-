/**
 * Шифрування токенів, введених у CRM: AES-256-GCM (автентифіковане — підміну шифротексту видно).
 *
 * Ключ:
 *   - SECRETS_KEY (рекомендовано на Railway): base64 32 байти, 64 hex-символи або будь-який довгий рядок
 *     (тоді ключ = SHA-256 від нього);
 *   - інакше — файл DATA_DIR/secrets.key (створюється сам, права 600). На Railway диск тимчасовий:
 *     після передеплою файлу не буде, тож CRM попереджає й пропонує скопіювати ключ у SECRETS_KEY.
 *
 * Формат значення: v1.<iv>.<tag>.<шифротекст> (base64url). У браузер ключ і значення не потрапляють —
 * лише «хвіст» ••••a1b2 (див. RuntimeConfig.mask).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type KeySource = "env" | "file" | "generated";

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function parseKey(raw: string): Buffer {
  const s = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) return b;
  }
  return createHash("sha256").update(s, "utf8").digest();
}

export class SecretBox {
  readonly keyId: string;

  constructor(
    private readonly key: Buffer,
    readonly source: KeySource,
    readonly keyFile: string | null = null,
  ) {
    if (key.length !== 32) throw new Error("secret key must be 32 bytes");
    this.keyId = createHash("sha256").update(key).digest("hex").slice(0, 12);
  }

  static fromConfig(cfg: { SECRETS_KEY: string; DATA_DIR: string }): SecretBox {
    if (cfg.SECRETS_KEY.trim()) return new SecretBox(parseKey(cfg.SECRETS_KEY), "env");
    const dir = isAbsolute(cfg.DATA_DIR) ? cfg.DATA_DIR : resolve(SERVER_ROOT, cfg.DATA_DIR);
    const file = resolve(dir, "secrets.key");
    if (existsSync(file)) return new SecretBox(parseKey(readFileSync(file, "utf8")), "file", file);
    const key = randomBytes(32);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, key.toString("base64") + "\n", { mode: 0o600 });
      chmodSync(file, 0o600);
    } catch {
      // Немає запису на диск — ключ живе лише в памʼяті до перезапуску (CRM про це попередить).
    }
    return new SecretBox(key, "generated", file);
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
  }

  /** Кидає помилку, якщо значення пошкоджене або зашифроване іншим ключем. */
  decrypt(box: string): string {
    const [v, iv, tag, data] = box.split(".");
    if (v !== "v1" || !iv || !tag || data === undefined) throw new Error("bad secret format");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
  }

  /** Ключ для змінної SECRETS_KEY — показується власнику лише на явний запит (і пишеться в журнал). */
  exportKey(): string {
    return this.key.toString("base64");
  }
}
