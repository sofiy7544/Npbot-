# Stanley Hub — сайт + Нова Пошта + CRM

Один проєкт для магазину термокухлів Stanley (stanleybrand.com.ua):

| Папка | Що це |
|---|---|
| [`docs/`](docs/) | **Сайт-магазин** (статичний, GitHub Pages). Оформлення замовлення, вибір міста/відділення НП зі списку. |
| [`server/`](server/) | **Хаб**: приймає замовлення з сайту, CRM (`/crm`), створення ТТН Нової Пошти з наложкою, автооновлення статусів, Telegram-бот і розсилка замовлень у Telegram-групи, ІІ-асистент для Instagram / Facebook / Telegram. |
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

Етап 2 — переписка з клієнтами:
```
Клієнт пише в Instagram Direct / Facebook Messenger / Telegram (особисті боту)
              │  Meta → POST /webhooks/meta (перевірка підпису)   Telegram → бот
              ▼
        Діалог у БД (CRM → «Діалоги»)
              │
              ├─ є ANTHROPIC_API_KEY і ІІ увімкнений у діалозі →
              │     ІІ-асистент: каталог, пошук міста/відділення НП, підсумок → «так» → замовлення
              │     (те саме, що з сайту: Telegram-групи, CRM, ТТН) → відповідь клієнту
              │     опт / скарга / «покличте людину» / невпевненість → передає менеджеру
              └─ інакше → сповіщення в Telegram-групи, відповідає менеджер із CRM
```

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
npm run test:stage2      # Meta-вебхук + ІІ-асистент (потрібен Postgres)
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

## Етап 2 — ІІ-агент і Meta

Що вже працює на сервері:
- **Вебхук Meta** `GET/POST /webhooks/meta` — повідомлення з Facebook Messenger і Instagram Direct. Підпис
  `X-Hub-Signature-256` перевіряється; ехо, «прочитано», «доставлено» ігноруються; повтори відкидаються за `mid`.
- **ІІ-асистент продажів** (Claude). Відповідає українською на «Ви», ціни й наявність бере лише з каталогу
  (`catalog-data.json` сайту, оновлюється щогодини), сам шукає місто й відділення НП, перед замовленням надсилає
  підсумок і чекає «так». Замовлення створюється так само, як із сайту: номер SB-…, картка в Telegram-групах,
  CRM, ТТН. Ціни й доставку рахує сервер (80 ₴ / кур'єр 120 ₴ / безкоштовно від 5000 ₴, наложка +20 ₴).
  Опт і ЄДРПОУ, скарги, повернення, «покличте людину» або будь-яка невпевненість — **передача менеджеру**:
  ІІ у діалозі вимикається, у групи приходить сповіщення з кнопкою «Відкрити діалог у CRM».
- **CRM → «Діалоги»**: усі переписки, непрочитані, відповідь менеджера, перемикач «ІІ відповідає», закрити
  діалог, посилання на замовлення з цього діалогу. Коли менеджер відповідає сам, ІІ в діалозі вимикається.
- **Telegram**: якщо `TG_CUSTOMER_CHAT=true`, клієнти, які пишуть боту в особисті, теж отримують ІІ-асистента.
  Адміни (`ADMIN_TG_IDS`) і чати операторів (`ALLOWED_CHAT_IDS`) працюють як раніше — розбір замовлень і ТТН.
- Без ключа Claude або без токена Meta нічого не ламається: повідомлення зберігаються в CRM, менеджери
  отримують сповіщення, відповіді з CRM зберігаються (у канал не відправляються, поки немає токена).

### 1. Ключ Claude
console.anthropic.com → API Keys → створити ключ → змінна `ANTHROPIC_API_KEY`. Модель за замовчуванням —
`claude-opus-5-5` (`AI_MODEL`), глибина міркувань `AI_EFFORT=medium`. Системний промпт і каталог кешуються, тож
повторні запити в розмові дешевші.

### 2. Meta for Developers — що налаштувати
Підготовка:
1. Instagram — **професійний акаунт** (Business або Creator), прив'язаний до **Facebook-сторінки** магазину.
2. У застосунку Instagram: Налаштування → Повідомлення → Підключені інструменти → **«Дозволити доступ до повідомлень»**.
3. Ви — адміністратор сторінки, а сторінка — в Meta Business Suite (business.facebook.com) вашої компанії.

Застосунок (developers.facebook.com → My Apps → Create App):
1. Тип застосунку — **Business**, прив'язати до свого бізнес-портфоліо.
2. Додати продукти **Messenger** і **Instagram** (Instagram API з входом через Facebook Login).
3. Settings → Basic → **App Secret** → змінна `META_APP_SECRET`. Там же заповнити Privacy Policy URL
   (наприклад, сторінка політики на сайті) — без неї застосунок не перевести в режим Live.
4. Придумати довгий випадковий рядок (`openssl rand -hex 24`) → `META_VERIFY_TOKEN`.
5. **Webhooks**:
   - Messenger → Settings → Webhooks: Callback URL `https://<ваш-сервер>/webhooks/meta`, Verify token = `META_VERIFY_TOKEN`
     → Verify and Save. Підписати сторінку на поля **`messages`** і **`messaging_postbacks`**.
   - Instagram → Webhooks: той самий Callback URL і Verify token, поля **`messages`** і **`messaging_postbacks`**.
   Сервер має бути вже задеплоєний із цими змінними — Meta перевіряє адресу одразу.
6. **Токен сторінки**: Messenger → Settings → Access Tokens → обрати сторінку → Generate token → `META_PAGE_ACCESS_TOKEN`.
   Для постійної роботи потрібен довгостроковий токен сторінки (через довгостроковий токен користувача або
   системного користувача в Business Settings → System users) — короткий токен живе ~1 год.
7. `META_PAGE_ID` — ID сторінки (Сторінка → Про сторінку / Page transparency). `META_IG_USER_ID` — ID Instagram-акаунта:
   Graph API Explorer → `GET /<PAGE_ID>?fields=instagram_business_account`.
8. **Дозволи**: `pages_messaging`, `pages_manage_metadata`, `pages_show_list`, `instagram_basic`,
   `instagram_manage_messages` (часто ще `pages_read_engagement`, `business_management`).
9. **Перевірка бізнесу** (Business Settings → Security Center) і **App Review** — запросити Advanced Access для
   дозволів вище, з відео, як асистент відповідає в Direct/Messenger. Поки ревʼю не пройдено, застосунок бачить лише
   повідомлення від людей із ролями в застосунку (admin / developer / tester) — так зручно тестувати.
10. Перевести застосунок у режим **Live**.

Змінні на сервері: `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_PAGE_ACCESS_TOKEN`, `META_PAGE_ID`, `META_IG_USER_ID`,
`META_GRAPH_VERSION` (за замовчуванням `v21.0`), `ANTHROPIC_API_KEY`, за бажанням `TG_CUSTOMER_CHAT=true`,
`PUBLIC_URL` (для кнопки «Відкрити діалог у CRM»). Повний список з поясненнями — у `server/.env.example`.

Обмеження Meta:
- **Вікно 24 години**: відповідати можна лише протягом 24 год після останнього повідомлення клієнта. Пізніше ІІ не
  пише, діалог позначається для менеджера, а CRM попереджає й не дає надіслати.
- **Threads API не має особистих повідомлень** — лише публікації та відповіді на них, тому діалоги з Threads
  неможливі; пізніше можна додати відповіді на коментарі.

## Дорожня карта

- **Етап 1 (зроблено):** сайт → замовлення в БД → Telegram-групи → CRM → ТТН → статуси НП.
- **Етап 2 (зроблено в коді, потрібні ключі Meta і Claude):** ІІ-асистент у Instagram Direct, Facebook Messenger
  і Telegram оформлює замовлення і передає складні випадки менеджеру; CRM «Діалоги». Деталі — розділ вище.
- **Етап 3:** аналітика ринку — ціни конкурентів, попит, звіти.

Також у планах: перевірка цін замовлень із сайту за каталогом (ІІ-асистент уже бере ціни лише з каталогу),
онлайн-оплата Monobank (стара реалізація є в історії git).

## Безпека

- **Ніколи не комітьте реальні токени.** У репозиторії лише `*.env.example` з плейсхолдерами.
- Деталі архітектури й конвенцій — у [`CLAUDE.md`](CLAUDE.md).
