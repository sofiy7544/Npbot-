/** Середовище для test:stage10: як stage9 (адміни 6967457696, 6194446543), Нова Пошта — тестовий режим без мережі. */
import "./stage9.env.js";

process.env.ADMIN_API_TOKEN = "stage10-owner-password-123";
process.env.ORDER_RATE_LIMIT_PER_MIN = "500";
