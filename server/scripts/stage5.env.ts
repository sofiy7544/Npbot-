/** Середовище для test:stage5 — імпортується першим, до будь-якого модуля, що читає конфіг. */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TG_BOT_DISABLED = "true";
process.env.TG_BOT_TOKEN = "";
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "fatal";
process.env.ADMIN_API_TOKEN = "stage5-owner-password-123";
process.env.ADMIN_TG_IDS = "111111111,222222222";
process.env.CATALOG_URL = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.ORDER_NOTIFY_CHAT_IDS = "";
process.env.PUBLIC_URL = "https://hub.example.com";
process.env.SITE_URL = "https://shop.example.com";
process.env.SITE_ORIGINS = "https://shop.example.com";
// Тестові значення (не справжні): ключ шифрування й «ключ НП зі змінних сервера».
process.env.SECRETS_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.NP_API_KEY = "e".repeat(32);
process.env.META_APP_ID = "";
process.env.META_APP_SECRET = "";
process.env.META_PAGE_ACCESS_TOKEN = "";
process.env.META_PAGE_ID = "";
process.env.META_IG_USER_ID = "";
process.env.META_AD_ACCOUNT_ID = "";
process.env.META_ADS_TOKEN = "";
process.env.META_VERIFY_TOKEN = "";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "stage5-data-"));
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "stage5-media-"));
process.env.MARKETING_TICK_MINUTES = "0";
