/** Середовище для test:stage11: як stage10 (Нова Пошта — тестовий режим), реклама не підключена. */
import "./stage10.env.js";

process.env.ADMIN_API_TOKEN = "stage11-owner-password-123";
process.env.META_AD_ACCOUNT_ID = "";
process.env.META_ADS_TOKEN = "";
