# Stanley Hub — сайт + Нова Пошта + CRM

Один проєкт для магазину термокухлів Stanley (stanleybrand.com.ua):

| Папка | Що це |
|---|---|
| [`docs/`](docs/) | **Сайт-магазин** (статичний, GitHub Pages). Оформлення замовлення, вибір міста/відділення НП зі списку. |
| [`server/`](server/) | **Хаб**: приймає замовлення з сайту, CRM (`/crm`), створення ТТН Нової Пошти з наложкою, автооновлення статусів, Telegram-бот і розсилка замовлень у Telegram-групи. |
| [`notes/`](notes/) | Нотатки й історія проєкту. |

## Як це працює

```
Покупець → сайт (shop.html, checkout)
              │  docs/order-api.js → POST /api/orders
              ▼
        server (stanley-hub) ── Postgres: замовлення, клієнти, історія
              │
              ├─► Telegram-групи (усі з ORDER_NOTIFY_CHAT_IDS): картка замовлення + кнопка «📦 Створити ТТН»
              ├─► CRM /crm: підтвердити, передоплата, ТТН, скасувати, нотатки, історія
              ├─► Нова Пошта: ТТН (наложка = сума − доставка − передоплата)
              └─► кожні 30 хв: статуси НП → «Прибуло», «Отримано», «Відмова», «Повернення» + сповіщення в групи
```

Статуси замовлення: Нове → Підтверджене → Відправлене → Доставлене / Відмова / Повернення / Скасоване.

## Локальний запуск

Потрібні Node 20, Postgres, Redis (або `docker compose up -d` у `server/`).

```bash
cd server
cp .env.example .env
```
У `.env` достатньо: `TG_BOT_DISABLED=true` (або справжній `TG_BOT_TOKEN`), `ADMIN_API_TOKEN` (≥16 символів —
це пароль до CRM), `DATABASE_URL`, `REDIS_URL`. Без `NP_API_KEY` Нова Пошта працює в **mock-режимі**
(фейкові ТТН `9999…`).

```bash
npm install
npx prisma migrate deploy
npm run dev
```
CRM: http://localhost:3001/crm · здоров'я: http://localhost:3001/health

Сайт локально (у `docs/site-config.js` вписати `window.STANLEY_API_BASE = "http://localhost:3001";`):
```bash
cd docs
python3 -m http.server 8000
```

Тести:
```bash
cd server
npx tsc --noEmit
npm run test:orders
npm run smoke:e2e
```

## Деплой (Railway)

1. Новий проєкт Railway → сервіс із цього репо, **Root Directory = `server`** (є `railway.json`: Dockerfile,
   старт `npm run start:migrate`, healthcheck `/health`).
2. Додати плагіни **Postgres** і **Redis** — `DATABASE_URL` / `REDIS_URL` підставляться самі.
3. Змінні (Variables):
   - `TG_BOT_TOKEN` — від @BotFather;
   - `ADMIN_API_TOKEN` — пароль CRM, ≥16 символів;
   - `ORDER_NOTIFY_CHAT_IDS` — id Telegram-груп для замовлень через кому (бот має бути в групі);
   - `ADMIN_TG_IDS` / `ALLOWED_CHAT_IDS` — хто може тиснути «Створити ТТН»;
   - `PUBLIC_URL` — https-адреса сервісу (для кнопки «Відкрити в CRM»);
   - `SITE_ORIGINS` — домени сайту (за замовчуванням stanleybrand.com.ua);
   - `NP_API_KEY`, `NP_SENDER_*` — ключ і дані відправника Нової Пошти (без них — mock).
4. Після деплою в `docs/site-config.js` вписати адресу сервісу:
   `window.STANLEY_API_BASE = "https://<сервіс>.up.railway.app";` і закомітити в гілку сайту.
   Поки там порожньо — сайт працює як раніше (замовлення лише в браузері).

Запускати **рівно один екземпляр** сервера (Telegram polling).

## Дорожня карта

- **Етап 1 (зроблено):** сайт → замовлення в БД → Telegram-групи → CRM → ТТН → статуси НП.
- **Етап 2:** AI-агент (Claude API), що сам веде переписку з клієнтами в Instagram Direct, Facebook Messenger,
  Threads і Telegram через Meta webhooks, оформлює замовлення і передає їх менеджеру та в групи.
  Таблиці `Conversation` / `Message` у БД уже є, у CRM — вкладка «Діалоги».
- **Етап 3:** аналітика ринку — ціни конкурентів, попит, звіти.

Також у планах: серверний каталог цін (зараз ціни приходять із сайту, сервер звіряє суму),
онлайн-оплата Monobank (стара реалізація є в історії git).

## Безпека

- **Ніколи не комітьте реальні токени.** У репозиторії лише `*.env.example` з плейсхолдерами.
- Деталі архітектури й конвенцій — у [`CLAUDE.md`](CLAUDE.md).
