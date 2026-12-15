# Social Intelligence Engine — аудит GitHub-репозиторіїв (фаза 1)

Дата: 2026-12-16. Метод: публічні метадані GitHub API, дерево файлів, LICENSE, README/STATUS,
вибіркове читання вихідного коду. **Нічого не встановлено і не запущено.**

> Місце файлу: `notes/`, а не `docs/` — тека `docs/` у цьому репозиторії публікується як сайт
> (GitHub Pages), тож внутрішній аудит туди класти не можна.

Рамка (з ТЗ): продукт не залежить від власного Meta Developer App; заборонені як основа —
приватні протоколи, обхід CAPTCHA/checkpoint/антифроду, емуляція пристроїв, warmup, прихована
автоматизація; паролі соцмереж і cookie-сесії не потрапляють на сервер CRM.

## Підсумок

| Репозиторій | Ліцензія | Активність | Тести | Рішення |
|---|---|---|---|---|
| subzeroid/instagrapi | MIT | висока (772 коміти за рік, реліз 3.2.26 від 04.12.2026) | є, включно з live-тестами на справжньому акаунті | **Не підключати.** Лише ідеї моделей даних і класифікації помилок |
| molkex/instagram-private-api | **«Commercial Evaluation & Research License» — комерційне використання заборонене** | низька (12 ★, 2 форки) | 10 юніт-тестів без мережі | **Відхилено повністю** (ліцензія + передає сесію стороннім) |
| yohannzapata/fca-unofficial | MIT | 3 коміти, 30.09–01.10.2026 | лише проти синтетичного шлюзу | **Не підключати.** Ідеї супервізора перепідключень і дедуплікації |
| thenavidm/instagram-mcp | MIT | помірна (0.5.0, 27.10.2026) | є (safety, store, tools) | **Головний архітектурний зразок** для нашого MCP; код не переносимо |

---

## 1. subzeroid/instagrapi

- **Призначення:** Python-клієнт до приватного мобільного API Instagram (вхід логіном/паролем,
  сесії, медіа, Stories, Reels, Direct, Insights, завантаження).
- **Технології:** Python, pydantic-моделі, mixin-архітектура `Client` (`instagrapi/mixins/*`), нативні
  компоненти (`instagrapi/native/*.go`), модуль `attestation.py`.
- **Ліцензія:** MIT (частина MQTT — похідна від instagram_mqtt, теж з копірайтом).
- **Залежності:** HTTP-клієнти з імітацією браузера (останній коміт: «SDK-owned curl adapter»), cryptography.
- **Підтверджене:** найбільш зріла бібліотека; є workflow `live-account-tests.yml`, тобто перевірки
  на справжньому акаунті.
- **Самі автори в README:** приватний API «fragile in production» (довіра до акаунта, проксі, стан
  пристрою, challenge, ліміти); для продакшну радять платний хостинг HikerAPI.
- **Ризики:** вхід паролем (ТЗ забороняє зберігати паролі), challenge/2FA-розв'язувачі (обхід
  захисту), імітація пристрою й TLS, ризик блокування акаунта магазину, порушення умов Meta.
- **Можна взяти (як ідеї, без коду):** форма моделей `User/Media/Comment/Story`, словник помилок
  (`login_required`, `challenge_required`, `feedback_required`, `please_wait_a_few_minutes`) — як
  класи помилок нашого Error Classification: побачили такий сигнал → коннектор зупиняється і
  чекає людину.
- **Не можна:** клієнт, вхід, challenge resolver, attestation, device/TLS-імітацію.

## 2. molkex/instagram-private-api

- **Призначення:** «Unofficial Instagram & Threads mobile API SDK» (Python + TypeScript), 60+ ендпойнтів.
- **Ліцензія:** не MIT. «Commercial deployment … or integration into commercial SaaS platforms
  requires an authorized commercial license from the author». Наша CRM — комерційна, тож **використання заборонене ліцензією**.
- **Критичне з коду:** `instagramflow/remote_signer.py` — кожен запит підписується на **чужому сервері**
  (`DEFAULT_SIGN_URL = https://sign.54-38-243-162.nip.io`), туди ж іде `session_token`. Тобто сесія
  акаунта магазину передається невідомій третій особі. Це витік доступу до акаунта.
- **Модулі, які ТЗ прямо забороняє:** `devices.py` (емуляція пристроїв), `modules/warmup.py`,
  TLS-імітація Chrome через curl_cffi, приклади `direct_message_outreach.py`, `auto_story_reactions.py`.
- **Тести:** 10 функцій у `tests/test_instagramflow.py`, перевіряють наявність методів і локальне
  збереження сесії, **жодної перевірки на живому сервісі**. Заяви в `STATUS.md` («✅ headless»,
  «verified via independent mobile proxy») кодом не підтверджені.
- **Рішення:** відхилено повністю. Не встановлювати, нічого не переносити.

## 3. yohannzapata/fca-unofficial

- **Призначення:** неофіційний клієнт Facebook Messenger для Node.js (TypeScript), лише читання.
- **Стан за README самого автора:** «Early development … **has not yet been verified against live
  Messenger**». Відправлення повідомлень — **not supported**. Наскрізно шифровані чати (а це
  особисті чати Messenger за замовчуванням) — not supported.
- **Вхід:** експорт cookies `c_user`, `xs`, `datr` з браузера → локальний файл сесії. ТЗ забороняє
  імпорт cookie-сесій на сервер CRM.
- **Тести:** інтеграційні, але проти **синтетичного** шлюзу (`tests/helpers/dgw-test-server.ts`,
  `synthetic-page.ts`), не проти Facebook.
- **Корисні ідеї (з `src/lifecycle/*`, `src/pipeline/*`, `src/util/bounded-cache.ts`):** явна машина
  станів з'єднання, backoff з jitter і скасуванням, супервізор, дедуплікація подій через обмежений кеш,
  доставка «at-least-once» з позначкою `recovered`, редагування секретів у логах (`logging/redact.ts`).
  Усе це — загальні патерни, ми реалізуємо їх самі для наших черг і коннекторів.
- **Рішення:** не підключати. Готового production Messenger API цей проєкт не дає.

## 4. thenavidm/instagram-mcp

- **Призначення:** MCP-сервер Instagram для Claude/агентів, 47 інструментів, три рівні доступу.
- **Залежності:** `mcp`, `httpx2`, `pydantic`. instagrapi — лише **опційний** extra `unofficial`,
  за замовчуванням не встановлюється («someone who runs the plain package cannot reach it even by
  passing the flag»).
- **Рівні:** офіційний Graph API (токен через Graph API Explorer — тобто все одно потрібен доступ
  розробника Meta), публічний рівень і вимкнений за замовчуванням неофіційний (instagrapi).
- **Що беремо як архітектуру (самі пишемо на TypeScript):**
  - кожна відповідь має поле `source` — який рівень/джерело відповів (= наш Capability Engine);
  - незворотні дії вимагають `confirm: true`; без нього — відмова з кодом (= наші Write tools);
  - `safety.py` (перевірки перед записом), `store.py` (локальне сховище аналітики), окремий
    `unofficial_status`, що чесно каже, що свідомо не реалізовано;
  - коди виходу CLI: «write refused (read-only, or no --confirm)», «nothing configured»;
  - токени прибрані з логів (CHANGELOG 0.4.0).
- **Не беремо:** неофіційний рівень; офіційний рівень нам недоступний без Meta-доступу, який зараз
  заблоковано SMS-підтвердженням.

---

## Що вже є в нашій CRM (не дублювати)

| Потрібне за ТЗ | Вже є |
|---|---|
| Unified Inbox | `Conversation` / `Message`, канали `SITE, TELEGRAM, INSTAGRAM, FACEBOOK, THREADS`, вкладка «Діалоги» |
| Клієнти, дедуплікація за телефоном | `Customer`, `ClientService` (імпорт ≤5000, ідемпотентно за телефоном, сегменти) |
| AI-агент продажів | `SalesAgent` (Claude, 9 інструментів: каталог, НП, створення замовлення, передача менеджеру) |
| Чернетки відповідей, передача менеджеру | `ReplyDraft`, `handoff`, сповіщення адміну |
| Instagram/Facebook вебхук | `infrastructure/meta/webhook.ts` — працює **лише з Meta App**, зараз не підключено |
| Threads | `ThreadsClient` (офіційний API) — токен недійсний, відкладено власником |
| Контент | `ContentPost`, `MediaLibrary`, `ContentService` |
| Права доступу | власник / менеджер, `OWNER_ONLY` |

## Реальні межі без Meta Developer App

| Платформа / функція | Статус | Як отримуємо |
|---|---|---|
| Instagram Direct, коментарі | USER_ASSISTED / IMPORT_ONLY | менеджер вставляє або пересилає; імпорт офіційного архіву «Завантажити ваші дані» |
| Instagram публікації, аналітика | IMPORT_ONLY | той самий архів; CSV зі статистики |
| Facebook сторінки, Messenger | USER_ASSISTED / IMPORT_ONLY | архів Facebook, ручне додавання |
| Threads публічні пости | USER_ASSISTED | посилання + текст, який вставляє власник (як уже зроблено в `ThreadsLinks`) |
| Відправка відповіді | USER_ASSISTED | AI готує текст → менеджер копіює і надсилає сам на платформі |
| Будь-яке автоматичне отримання Direct/Messenger | UNAVAILABLE | без Meta App законного способу немає |
| Будь-що, коли Meta-доступ з'явиться | AVAILABLE | наявний вебхук + `MetaGraphSender` вмикаються без переробки |
