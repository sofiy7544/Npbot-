/** Середовище для тесту режимів Telegram-чатів: як stage5, але з (фейковим) токеном бота й групами зі змінних. */
import "./stage5.env.js";

// Підроблений токен правильного формату — мережу тест не чіпає (усі виклики перехоплено).
process.env.TG_BOT_TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
// Канал «Posta» навмисно і в ORDER_NOTIFY_CHAT_IDS: режим OBSERVE має бути сильнішим за змінні сервера.
process.env.ORDER_NOTIFY_CHAT_IDS = "-1002422353912,-1009990000001";
process.env.ALLOWED_CHAT_IDS = "";
