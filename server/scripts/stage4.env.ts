/** Середовище для test:stage4 — імпортується першим, до будь-якого модуля, що читає конфіг. */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TG_BOT_DISABLED = "true";
process.env.TG_BOT_TOKEN = "";
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "fatal";
process.env.ADMIN_API_TOKEN = "stage4-owner-password-123";
process.env.CATALOG_URL = ""; // каталог із docs/catalog-data.json, без мережі
process.env.ANTHROPIC_API_KEY = "";
process.env.ORDER_NOTIFY_CHAT_IDS = "-1009990001";
process.env.PUBLIC_URL = "https://hub.example.com";
process.env.META_PAGE_ACCESS_TOKEN = "";
process.env.META_AD_ACCOUNT_ID = "";
process.env.META_ADS_TOKEN = "";
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "stage4-media-"));
process.env.MARKETING_TICK_MINUTES = "0";
