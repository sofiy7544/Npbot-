> ⚠️ **Застарілий документ** (позначено 18.12.2026): описує старий бот `tg-ttn-bot/` / старий порядок. Актуальна будова проєкту й команди — у `CLAUDE.md` у корені репозиторію.

# server — stanley-hub

> **Зараз це не лише бот.** Тут живе весь хаб магазину: приймання замовлень із сайту (`POST /api/orders`),
> CRM (`/crm`), ТТН Нової Пошти з наложкою, автооновлення статусів і розсилка замовлень у Telegram-групи.
> Загальна схема, змінні й деплой — у [кореневому README](../README.md). Нижче — оригінальна інструкція
> до Telegram-бота (розбір текстових замовлень із чату), вона досі актуальна.

## Telegram-бот (tg-ttn-bot)

Telegram-бот, який ловить повідомлення у вашій групі, парсить замовлення (ПІБ, телефон, місто, відділення, сума), і одним кліком створює ТТН Нової Пошти.

---

## 🚀 Запуск за 5 хвилин

### 1. Створи бот

1. У Telegram знайди **@BotFather** → `/newbot` → дай ім'я і username
2. Отримай токен виду `123456789:AAE...`
3. Створи свою робочу групу і додай бота як учасника

### 2. Дізнайся `chat_id` групи

Додай у групу **@userinfobot** → він напише `Chat ID: -1001234567890`. Це число (з мінусом) — твій `ALLOWED_CHAT_IDS`.

Або: відправ боту `/whoami` в групі — він покаже ID.

### 3. Дістань NP API ключ + sender details

#### API key
- https://new.novaposhta.ua → Налаштування → Безпека → «Створити ключ»

#### Sender refs (UUID-и твого магазину як відправника)
Найпростіше — через curl-запити:

```bash
# 1. Знайди CityRef твого міста (наприклад Київ):
curl -X POST https://api.novaposhta.ua/v2.0/json/ \
  -H "Content-Type: application/json" \
  -d '{"apiKey":"YOUR_KEY","modelName":"Address","calledMethod":"getCities","methodProperties":{"FindByString":"Київ"}}' \
  | jq '.data[0].Ref'
# → "8d5a980d-391c-11dd-90d9-001a92567626"

# 2. Знайди WarehouseRef твого відділення:
curl -X POST https://api.novaposhta.ua/v2.0/json/ \
  -H "Content-Type: application/json" \
  -d '{"apiKey":"YOUR_KEY","modelName":"Address","calledMethod":"getWarehouses","methodProperties":{"CityRef":"<CityRef з кроку 1>","FindByString":"42"}}' \
  | jq '.data[0].Ref'

# 3. Знайди свій Counterparty Sender Ref:
curl -X POST https://api.novaposhta.ua/v2.0/json/ \
  -H "Content-Type: application/json" \
  -d '{"apiKey":"YOUR_KEY","modelName":"Counterparty","calledMethod":"getCounterparties","methodProperties":{"CounterpartyProperty":"Sender","Page":"1"}}' \
  | jq '.data[0].Ref'

# 4. Знайди ContactPerson Ref (з попереднього SenderRef):
curl -X POST https://api.novaposhta.ua/v2.0/json/ \
  -H "Content-Type: application/json" \
  -d '{"apiKey":"YOUR_KEY","modelName":"ContactPerson","calledMethod":"getContactPersonsList","methodProperties":{"Ref":"<SenderRef з кроку 3>","Page":"1"}}' \
  | jq '.data[0].Ref'
```

### 4. Налаштуй .env

```bash
cd tg-ttn-bot
cp .env.example .env
nano .env
```

Заповни:
- `TG_BOT_TOKEN` — з кроку 1
- `ALLOWED_CHAT_IDS` — з кроку 2 (можна кілька через кому)
- `NP_API_KEY`, `NP_SENDER_*` — з кроку 3
- `NP_SENDER_PHONE` — твій номер у форматі `+380...`

### 5. Встанови + запусти

```bash
npm install
npm run dev
```

Якщо все правильно — у консолі побачиш:
```
🤖 tg-ttn-bot starting…
   Allowed chats: -1001234567890
   NP API key: ✅ set
   NP sender: ✅ set
✅ Bot @your_bot_username is running (long-polling)
```

### 6. Перевір у групі

Відправ боту `/test` — він має відповісти `✅ Ключ працює. Знайшли: Київ`.

---

## 💬 Як використовувати

Відправ у групу будь-яке з:

**Формат 1 — багаторядково:**
```
Іванова Олена Петрівна
+380501234567
Київ, № 42
Сума: 2500
Quencher 40oz Cream
Накладений
```

**Формат 2 — одним рядком:**
```
Іванова О. +380501234567 Київ № 42 сума 2500 термокухоль
```

**Формат 3 — з лейблами:**
```
ПІБ: Іванова Олена
Тел: +380501234567
Місто: Київ
Відділення: 42
Сума: 2500
Опис: Quencher 40oz Cream
```

**Формат 4 — поштомат:**
```
Олена +380501234567 Київ поштомат 5 сума 2500
```

**Формат 5 — кур'єр:**
```
Олена Іванова +380501234567 Київ кур'єр Хрещатик 1 кв 5 сума 2500
```

Бот reply'не з preview:
```
📋 Перевір замовлення перед створенням ТТН

👤 ПІБ: Іванова Олена Петрівна
📞 Тел: +380501234567
📦 Відділення №42
📍 Місто: Київ
💰 Сума: 2500 ₴
⚖ Вага: 0.6 кг
📝 Опис: Quencher 40oz Cream
💳 Оплата: Накладений · оплачує одержувач

[✅ Створити ТТН]  [❌ Скасувати]
```

Натиск `✅` → бот за 2-5 сек відповість:
```
✅ ТТН створено!

📋 20450012345678
👤 Іванова Олена Петрівна
📍 Київ · Відділення №42
💰 Вартість доставки: 80 ₴
📅 Очікувана дата: 23.05.2026

🔗 Трекінг НП
```

---

## ⚙ Команди бота

Меню команд налаштовується автоматично при кожному запуску бота (назва, опис і фото не змінюються).

| Хто бачить | Команда | Що робить |
|---|---|---|
| усі (uk / ru / en за мовою Telegram) | `/start` | Привітання, посилання на сайт; далі будь-яке повідомлення — ІІ-продавцю |
| усі | `/catalog` | Хіти в наявності з цінами + кнопки на сайт |
| усі | `/order` | Мої замовлення (за Telegram або телефоном — бот попросить поділитися контактом) |
| усі | `/help` | Доставка, оплата, контакти |
| адміни (`ADMIN_TG_IDS`) і групи | `/test` | Перевіряє NP API key (запит на пошук «Київ») |
| адміни і групи | `/whoami` | Показує `chat_id` поточного чату |
| адміни і групи | `/stats` | Замовлення за сьогодні |
| адміни і групи | `/register` | Підключити групу до сповіщень |

Групи й канали мають режим (CRM → Налаштування → Telegram-групи): **Активний** — відповіді й сповіщення;
**Спостереження** — бот лише зберігає повідомлення (`ObservedMessage`) і нічого не пише, команди теж ігнорує;
**Вимкнено** — нова група, бот мовчить (крім `/register` від адміна). Детально — [`INTEGRATIONS.md`](INTEGRATIONS.md#режими-telegram-чатів-активний--спостереження--вимкнено).
`GET /api/crm/telegram/observed?chatId=&limit=&before=` (лише власник) — збережені повідомлення, найновіші спочатку.

---

## 🌐 API для сайту (етап 5)

Сайт (`docs/`) звертається до сервера за адресою з `window.STANLEY_API_BASE` у `site-config.js`
(для продакшну — `https://npbot-production.up.railway.app`). CORS дозволено доменам із `SITE_ORIGINS`
(змінюються в CRM → Налаштування → Сайт без перезапуску). Без cookies і без персональних даних.

### `GET /api/public/catalog` — ціни, наявність, видимість

Кеш 60 с (`Cache-Control: public, max-age=60`), ліміт 120 запитів/хв з однієї IP.

```json
{
  "ok": true,
  "updatedAt": "2026-12-12T20:00:00.000Z",
  "items": [
    { "id": "q40-ash", "slug": "q40-ash", "price": 2200, "oldPrice": 2599, "inStock": true, "visible": true }
  ]
}
```

| Поле | Значення |
|---|---|
| `id`, `slug` | Однакові: артикул товару в CRM = поле `id` у `docs/catalog-data.json` |
| `price` | Ціна, ₴ (ціле) |
| `oldPrice` | Закреслена ціна, ₴, або `null` (лише якщо більша за `price`) |
| `inStock` | `false` — «немає в наявності / під замовлення» |
| `visible` | `false` — товар приховано в CRM: на сайті не показувати |

Товару, якого немає у відповіді, в CRM ще немає — сайт показує його за своїми даними. Помилка мережі → сайт
працює як без сервера (тихо).

### `POST /api/public/track` — анонімна статистика

Тіло — JSON; `Content-Type: text/plain` (зручно для `navigator.sendBeacon`, без preflight) або `application/json`.

```json
{ "e": "product_view", "sid": "3f9c1a7b2d4e6f80a1b2c3d4", "p": "/product.html", "sku": "q40-ash" }
```

| Поле | Обовʼязкове | Правило |
|---|---|---|
| `e` | так | `page_view` \| `product_view` \| `add_to_cart` \| `checkout_start` \| `order_sent` |
| `sid` | так | Випадковий id сесії, `^[A-Za-z0-9_-]{8,40}$`; зберігати в `sessionStorage` (не cookie) |
| `p` | ні | Шлях сторінки без query: `^/[\w\-./%]*$`, до 200 символів |
| `sku` | ні | Артикул (`id` з catalog-data.json), `^[\w.-]+$`, до 80 символів |

Інші поля заборонені (400). Відповіді: `204` — прийнято; `400` — невірне тіло; `429` — понад 120 запитів/хв з IP.
Понад 60 подій/хв з однієї сесії мовчки ігноруються (теж 204). Результат — у CRM: «Огляд → Сайт сьогодні» і «Схема»:
відвідувачі онлайн (5 хв), перегляди, воронка перегляди → кошик → оформлення → замовлення (унікальні сесії за день, Київ).

### Перевірка з CRM

CRM → Налаштування → Сайт → «Перевірити» читає `<SITE_URL>/site-config.js` і порівнює `window.STANLEY_API_BASE` з
`PUBLIC_URL` сервера, перевіряє CORS для домену сайту й проганяє пробне замовлення через ту саму валідацію, що й
`POST /api/orders` (нічого не зберігає).

---

## 🏗 Архітектура

```
src/
  index.ts      ← entry point, bot init, .env load
  handlers.ts   ← message → preview, callback → TTN
  parser.ts     ← парсинг вільного тексту (regex bank)
  np-client.ts  ← мінімальний клієнт Nova Poshta API
  state.ts     ← in-memory store of pending drafts (10 min TTL)
  format.ts     ← HTML templates для повідомлень
```

**Залежності:** grammy (Telegram framework), dotenv. Все.

---

## 🧪 Перевірити, що все працює

```bash
npm run smoke:e2e     # потрібні запущені Postgres + Redis
```

Проганяє справжнє замовлення через реальні обробчики бота: preview → кнопка
«Створити ТТН» → фейковий ТТН `9999…` → записи в базі. У Telegram нічого не
йде — усі виклики API перехоплюються, токен не потрібен.

---

## ☁ Production у хмарі (24/7)

Щоб бот не залежав від домашнього ПК — **[`DEPLOY-CLOUD.md`](DEPLOY-CLOUD.md)**:
покроковий Railway (Postgres + Redis + два сервіси з одного образу), а також
Render і Fly.io. Там же — граблі: webhook-режим не реалізований, бот має бути
рівно в одному екземплярі, міграції накочуються командою старту.

---

## 🚀 Production на VPS

```bash
# 1. Скопіюй папку на сервер
scp -r tg-ttn-bot user@server:/home/user/

# 2. Встановити Node 22 (20 теж працює) і PM2 (якщо ще немає)
ssh user@server
cd /home/user/tg-ttn-bot
npm install
nano .env  # заповнити real values

# 3. Запустити через PM2
mkdir -p logs
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup  # один раз — щоб після reboot бот сам стартував
```

Перевірити логи: `pm2 logs tg-ttn-bot`

---

## 🔒 Безпека

- **`ALLOWED_CHAT_IDS`** — обов'язково для production. Без нього бот реагує у будь-якому чаті куди його додадуть.
- **`.env`** — не комітити в git (вже в .gitignore через шаблон). Сторонні не повинні мати доступу.
- **NP_API_KEY** — якщо втік, перевипусти в кабінеті NP.

---

## 🐞 Troubleshooting

### Бот не реагує на повідомлення
- Перевір `pm2 logs tg-ttn-bot` — чи стартував
- Перевір `ALLOWED_CHAT_IDS` — твій chat_id має бути в списку
- У групі: send `/whoami` — має відповісти. Якщо ні — бот не доданий або не має прав

### `/test` повертає помилку
- API key недійсний — перевипусти в кабінеті NP
- Або у тебе обмежений тариф NP (рідкісно)

### «Поштомат №X не знайдено в Y»
- Перевір правильність назви міста (cyrillic «Київ», не «Kyiv»)
- Перевір що № існує в твоєму місті (у Києві поштоматів зараз ~200)

### «Sender details not configured»
- Не всі `NP_SENDER_*` у `.env`
- Перезапусти бот після зміни `.env`: `pm2 restart tg-ttn-bot`

---

Це бот працює окремо від основного сайту (`stanley-brand-ua/`). Якщо хочеш єдину систему — використовуй основний сайт + admin → settings → NP integration.
