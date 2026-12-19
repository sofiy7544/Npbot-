/**
 * Аудит 19.12.2026: запобіжник для тестів, що пишуть у базу (deleteMany / тестові дані).
 * Імпортується ПЕРШИМ у тестових скриптах з базою (або в їхніх *.env.ts). Якщо DATABASE_URL дивиться не на локальну
 * базу (localhost / 127.0.0.1 / ::1 / unix-сокет / хост *.local) — тест зупиняється з кодом 1, нічого не чіпаючи.
 * Свідомо запустити на іншій тестовій базі: ALLOW_TEST_DB=1. Пароль і повна адреса бази в консоль не виводяться.
 */
import { config as loadDotenv } from "dotenv";
import { fileURLToPath } from "node:url";

// Як shared/config.ts: DATABASE_URL з server/.env, але вже задані змінні середовища (напр. від `railway run`) мають перевагу.
// .env читаємо в окремий об'єкт — process.env не змінюємо (інакше *.env.ts тестів побачили б значення раніше, ніж звикли).
const fileEnv: Record<string, string> = {};
// server/.env — за розташуванням цього файлу (Prisma теж читає саме його, звідки б не запускали), потім .env поточної папки.
loadDotenv({ path: fileURLToPath(new URL("../.env", import.meta.url)), processEnv: fileEnv });
loadDotenv({ processEnv: fileEnv });

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!h || h.startsWith("/")) return true; // порожній хост або шлях — unix-сокет на цій машині
  return LOCAL_NAMES.has(h) || /^127\.\d+\.\d+\.\d+$/.test(h) || h.endsWith(".local") || h.endsWith(".localhost");
}

/** null — базу можна використовувати в тестах; інакше — пояснення, чому ні (без пароля). */
export function testDbRefusal(url: string, allow: string | undefined): string | null {
  if (allow === "1") return null;
  const u = url.trim();
  if (!u) return null; // не задано — shared/config.ts бере локальну базу за замовчуванням
  let parsed: URL;
  try {
    // «user:pass@/db?host=/шлях» (unix-сокет без хоста) URL не розбирає — підставляємо localhost, ?host= перевіряємо нижче.
    parsed = new URL(u.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#@]*@)\//i, "$1localhost/"));
  } catch {
    return "DATABASE_URL не вдалося розібрати — не схоже на локальну тестову базу";
  }
  const hosts = [parsed.hostname];
  // Prisma/libpq: ?host=/var/run/postgresql (сокет) або ?host=інший-сервер — перевіряємо і його.
  const qHost = parsed.searchParams.get("host");
  if (qHost !== null) hosts.push(qHost);
  const bad = hosts.find((h) => !isLocalHost(h));
  return bad === undefined ? null : `DATABASE_URL дивиться не на локальну базу (хост «${bad}»)`;
}

// `railway run npm test` (змінні Railway) — це майже напевно робоча база, навіть через локальний тунель.
const onRailway = Object.keys(process.env).some((k) => k.startsWith("RAILWAY_"));
const why =
  onRailway && process.env.ALLOW_TEST_DB !== "1"
    ? "тест запущено зі змінними Railway (RAILWAY_*)"
    : testDbRefusal(process.env.DATABASE_URL ?? fileEnv.DATABASE_URL ?? "", process.env.ALLOW_TEST_DB);
if (why) {
  console.error(`⛔ Тест зупинено: ${why}. Тести видаляють і перезаписують дані — запускайте лише на локальній тестовій базі.`);
  console.error("   Якщо це точно окрема тестова база — запустіть з ALLOW_TEST_DB=1.");
  process.exit(1);
}
