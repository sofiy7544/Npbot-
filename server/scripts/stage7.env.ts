/** Середовище для test:stage7: як stage6 (без ключів ІІ), Threads не підключено — тест підключає сам. */
import "./stage6.env.js";

process.env.THREADS_APP_ID = "";
process.env.THREADS_APP_SECRET = "";
process.env.THREADS_TOKEN = "";
process.env.THREADS_USER_ID = "";
process.env.THREADS_USERNAME = "";
process.env.THREADS_TOKEN_ISSUED = "";
process.env.THREADS_TOKEN_EXPIRES = "";
process.env.THREADS_POLL_MINUTES = "0";
process.env.THREADS_EXPECTED_USERNAME = "krismasdeyson";
