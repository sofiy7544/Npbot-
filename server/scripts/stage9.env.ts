/** Середовище для test:stage9: як stage8 (адміни 6967457696, 6194446543), Нова Пошта — тестовий режим без мережі. */
import "./stage8.env.js";

process.env.ADMIN_API_TOKEN = "stage9-owner-password-123";
process.env.NP_MOCK_MODE = "true";
process.env.LOGIN_MAX_ATTEMPTS = "5";
process.env.LOGIN_LOCK_MINUTES = "15";
process.env.WAREHOUSE_TICK_MINUTES = "0";
process.env.TG_BOT_USERNAME = "StanSmayBot";
