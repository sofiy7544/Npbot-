/** Середовище для test:stage3 — імпортується першим, до будь-якого модуля, що читає конфіг. */
import "./_guard-test-db.js"; // має бути першим: тести з базою — лише на локальній тестовій БД (аудит 19.12.2026)
process.env.TG_BOT_DISABLED = "true";
process.env.TG_BOT_TOKEN = "";
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "fatal";
process.env.ADMIN_API_TOKEN = "stage3-owner-password-123";
process.env.CATALOG_URL = ""; // каталог із docs/catalog-data.json, без мережі
process.env.ANTHROPIC_API_KEY = "";
process.env.ORDER_NOTIFY_CHAT_IDS = "-1009990001";
process.env.PUBLIC_URL = "https://hub.example.com";

