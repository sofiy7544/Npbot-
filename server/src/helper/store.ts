/**
 * Локальне сховище помічника на комп'ютері менеджера.
 *  - config.json (адреса CRM + токен помічника) — права 600;
 *  - profiles/<uuid>/ — окремий профіль Chrome на кожен акаунт, права 700. Дані профілю шифрує сам Chrome
 *    ключем із Keychain macOS (ми НЕ вмикаємо --use-mock-keychain / --password-store=basic);
 *  - diagnostics/ — знімки екрана при помилці, лише локально.
 * Нічого з цього не надсилається на сервер.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export type HelperConfig = { crmUrl: string; token: string; name?: string };

export function helperHome(): string {
  if (process.env.STANSMAY_HELPER_HOME) return path.resolve(process.env.STANSMAY_HELPER_HOME);
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "StanSmay Helper")
    : path.join(os.homedir(), ".stansmay-helper");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Шлях профілю. Лише uuid — жодних «../», тож стерти можна тільки теку профілю всередині profiles/. */
export function profileDir(profileKey: string, home = helperHome()): string {
  if (!UUID.test(profileKey)) throw new Error("невірний ідентифікатор профілю");
  return path.join(home, "profiles", profileKey);
}

export async function ensureDirs(home = helperHome()) {
  for (const d of [home, path.join(home, "profiles"), path.join(home, "diagnostics")]) {
    await fs.mkdir(d, { recursive: true, mode: 0o700 });
    await fs.chmod(d, 0o700);
  }
}

export async function readConfig(home = helperHome()): Promise<HelperConfig | null> {
  try {
    const c = JSON.parse(await fs.readFile(path.join(home, "config.json"), "utf8")) as HelperConfig;
    return c.crmUrl && c.token ? c : null;
  } catch {
    return null;
  }
}

export async function writeConfig(c: HelperConfig, home = helperHome()) {
  await ensureDirs(home);
  const f = path.join(home, "config.json");
  await fs.writeFile(f, JSON.stringify(c, null, 2), { mode: 0o600 });
  await fs.chmod(f, 0o600);
}

/** Стерти профіль акаунта (і лише його). */
export async function deleteProfile(profileKey: string, home = helperHome()) {
  await fs.rm(profileDir(profileKey, home), { recursive: true, force: true });
}

export async function profileExists(profileKey: string, home = helperHome()) {
  return fs.stat(profileDir(profileKey, home)).then(() => true, () => false);
}
