/* Stanley CRM — мови (uk типова, ru, en) і оформлення (авто за системою, світле, темне).
 * Етап 11: колишня тема «Stanley» більше не існує — збережене значення переходить у «Темна».
 *
 * Два шари перекладу:
 *  - K: ключі для нового коду — t("ig.save");
 *  - P: фрази інтерфейсу. Код CRM пише українською, а цей файл перекладає готовий DOM
 *    (текст, placeholder, title) за точним збігом; «{}» — змінна частина (число, назва).
 * Дані клієнтів (повідомлення, імена, підписи постів) не перекладаються: [translate="no"], .msg тощо.
 * Відповіді ШІ клієнтам від мови CRM не залежать.
 * Кожен запис — [uk, ru, en], тож набори ключів у трьох мовах однакові за побудовою (перевіряє test:stage5).
 */
(function (root) {
  "use strict";
  var LANGS = ["uk", "ru", "en"];
  var LOCALE = { uk: "uk-UA", ru: "ru-UA", en: "en-GB" };
  var THEMES = ["light", "dark"];
  var LEGACY_THEME = { stanley: "dark" }; // етап 11: три теми → авто / світла / темна

  var K = {
    "common.loading": ["Завантажую…", "Загружаю…", "Loading…"],
    // 19.12.2026: monobank — виписка ФОП
    "mst.title": ["monobank — виписка ФОП", "monobank — выписка ФОП", "monobank — FOP statement"],
    "mst.sub": ["Сервер раз на 5 хвилин читає виписку рахунку ФОП і сам записує оплату переказом за реквізитами, коли впевнений: лише одне замовлення чекає рівно таку суму і в платежі є номер замовлення або прізвище клієнта. Інакше менеджери отримають у Telegram повідомлення «схоже на SB-…, перевірте». Оплати карткою за посиланням Mono (еквайринг) тут не дублюються.", "Сервер раз в 5 минут читает выписку счёта ФОП и сам записывает оплату переводом по реквизитам, когда уверен: только один заказ ждёт ровно такую сумму и в платеже есть номер заказа или фамилия клиента. Иначе менеджеры получат в Telegram сообщение «похоже на SB-…, проверьте». Оплаты картой по ссылке Mono (эквайринг) здесь не дублируются.", "Every 5 minutes the server reads the FOP account statement and records a bank-transfer payment by itself only when it is sure: exactly one order awaits exactly this amount and the payment mentions the order number or the customer's last name. Otherwise managers get a Telegram message «looks like SB-…, please check». Mono link (acquiring) payments are not duplicated here."],
    "mst.how": ["Як підключити: відкрийте api.monobank.ua на комп'ютері → відскануйте QR-код у застосунку monobank (власника ФОП) → скопіюйте токен → вставте сюди → «Зберегти». Токен дає лише перегляд (не платежі); зберігається зашифровано, назад видно лише перші 4 символи. Увага: сервер читає лише рахунок ФОП, але токен відкриває перегляд УСІХ ваших рахунків monobank — нікому його не передавайте.", "Как подключить: откройте api.monobank.ua на компьютере → отсканируйте QR-код в приложении monobank (владельца ФОП) → скопируйте токен → вставьте сюда → «Сохранить». Токен даёт только просмотр (не платежи); хранится зашифрованно, обратно видны только первые 4 символа. Внимание: сервер читает только счёт ФОП, но токен открывает просмотр ВСЕХ ваших счетов monobank — никому его не передавайте.", "How to connect: open api.monobank.ua on a computer → scan the QR code in the monobank app (the FOP owner's) → copy the token → paste it here → «Save». The token only allows reading (no payments); it is stored encrypted, only the first 4 characters are shown back. Warning: the server reads only the FOP account, but the token can view ALL your monobank accounts — never share it."],
    "mst.ph": ["Особистий токен monobank (api.monobank.ua)", "Личный токен monobank (api.monobank.ua)", "monobank personal token (api.monobank.ua)"],
    "mst.check": ["Перевірити зараз", "Проверить сейчас", "Check now"],
    "mst.delete": ["Видалити токен", "Удалить токен", "Delete token"],
    "mst.confirmDelete": ["Видалити токен monobank? Сервер перестане бачити перекази на рахунок ФОП.", "Удалить токен monobank? Сервер перестанет видеть переводы на счёт ФОП.", "Delete the monobank token? The server will stop seeing transfers to the FOP account."],
    "mst.deleted": ["Токен monobank видалено", "Токен monobank удалён", "monobank token deleted"],
    "mst.empty": ["Вставте токен", "Вставьте токен", "Paste the token"],
    "mst.savedToast": ["Токен monobank збережено — перша перевірка за кілька хвилин", "Токен monobank сохранён — первая проверка через несколько минут", "monobank token saved — the first check runs in a few minutes"],
    "mst.off": ["Не підключено — перекази на рахунок ФОП менеджери позначають вручну.", "Не подключено — переводы на счёт ФОП менеджеры отмечают вручную.", "Not connected — managers mark transfers to the FOP account by hand."],
    "mst.unreadable": ["Не вдалося розшифрувати токен (змінився ключ шифрування) — вставте його знову.", "Не удалось расшифровать токен (сменился ключ шифрования) — вставьте его снова.", "Could not decrypt the token (the encryption key changed) — paste it again."],
    "mst.on": ["Підключено", "Подключено", "Connected"],
    "mst.paused": ["Зупинено: банк не приймає токен", "Остановлено: банк не принимает токен", "Stopped: the bank rejects the token"],
    "mst.saved": ["(перші 4 символи) збережено", "(первые 4 символа) сохранено", "(first 4 characters) saved"],
    "mst.accounts": ["Рахунки ФОП:", "Счета ФОП:", "FOP accounts:"],
    "mst.accountsUnknown": ["ще не перевіряли", "ещё не проверяли", "not checked yet"],
    "mst.lastCheck": ["Остання перевірка:", "Последняя проверка:", "Last check:"],
    "mst.lastError": ["Помилка:", "Ошибка:", "Error:"],
    "mst.stats": ["Записано автоматично: {r} · повідомлень менеджерам: {n}", "Записано автоматически: {r} · сообщений менеджерам: {n}", "Recorded automatically: {r} · messages to managers: {n}"],
    "mst.checking": ["Перевіряю…", "Проверяю…", "Checking…"],
    "mst.wait": ["monobank дозволяє 1 запит на хвилину — спробуйте через {s} с.", "monobank разрешает 1 запрос в минуту — попробуйте через {s} с.", "monobank allows 1 request per minute — try again in {s} s."],
    "mst.busy": ["Перевірка вже йде — зачекайте хвилину.", "Проверка уже идёт — подождите минуту.", "A check is already running — wait a minute."],
    "mst.done": ["Перевірено операцій: {c} · записано: {r} · повідомлень: {n}", "Проверено операций: {c} · записано: {r} · сообщений: {n}", "Operations checked: {c} · recorded: {r} · messages: {n}"],
    "mst.err.bad_token": ["банк не приймає токен — створіть новий на api.monobank.ua", "банк не принимает токен — создайте новый на api.monobank.ua", "the bank rejects the token — create a new one at api.monobank.ua"],
    "mst.err.no_fop": ["рахунку ФОП у гривнях не знайдено (токен не власника ФОП?)", "счёт ФОП в гривнах не найден (токен не владельца ФОП?)", "no UAH FOP account found (token not from the FOP owner?)"],
    "mst.err.rate_limit": ["забагато запитів — monobank просить зачекати", "слишком много запросов — monobank просит подождать", "too many requests — monobank asks to wait"],
    "mst.err.network": ["monobank не відповідає", "monobank не отвечает", "monobank does not respond"],
    "mst.err.notify_failed": ["Telegram не прийняв повідомлення менеджерам — сервер повторить сам", "Telegram не принял сообщение менеджерам — сервер повторит сам", "Telegram did not accept a message to managers — the server will retry"],
    "mst.err.item_failed": ["не вдалося обробити надходження — сервер повторить, після 3 спроб напише менеджерам", "не удалось обработать поступление — сервер повторит, после 3 попыток напишет менеджерам", "could not process an incoming payment — the server will retry and message managers after 3 attempts"],
    "mst.err.no_token": ["токен не задано", "токен не задан", "no token set"],
    "mst.err.paused": ["перевірки на паузі — банк не приймав токен", "проверки на паузе — банк не принимал токен", "checks are paused — the bank rejected the token"],
    "mst.err.token_changed": ["токен щойно змінили — перевірте ще раз", "токен только что сменили — проверьте ещё раз", "the token was just changed — check again"],
    "mst.err.other": ["помилка monobank (код {code})", "ошибка monobank (код {code})", "monobank error (code {code})"],
    "ig.h": ["Інтеграції", "Интеграции", "Integrations"],
    "ig.sub": ["Підключення сервісів прямо з CRM. Токени зберігаються зашифровано; у браузері видно лише кілька символів. Значення з CRM мають пріоритет над змінними сервера.", "Подключение сервисов прямо из CRM. Токены хранятся зашифрованно; в браузере видны только несколько символов. Значения из CRM важнее переменных сервера.", "Connect services right from the CRM. Tokens are stored encrypted; the browser only ever sees a few characters. CRM values take priority over server variables."],
    "ig.telegram.title": ["Telegram-бот", "Telegram-бот", "Telegram bot"],
    "ig.facebook.title": ["Facebook-сторінка", "Facebook-страница", "Facebook Page"],
    "ig.instagram.title": ["Instagram", "Instagram", "Instagram"],
    "ig.threads.title": ["Threads", "Threads", "Threads"],
    "ig.threads.appId": ["Threads App ID (App settings → Basic)", "Threads App ID (App settings → Basic)", "Threads App ID (App settings → Basic)"],
    "ig.threads.appSecret": ["Threads App Secret", "Threads App Secret", "Threads App Secret"],
    "ig.threads.redirect": ["Redirect Callback URL (Use cases → Access the Threads API → Settings):", "Redirect Callback URL (Use cases → Access the Threads API → Settings):", "Redirect Callback URL (Use cases → Access the Threads API → Settings):"],
    "ig.meta.resub": ["Оновити підписки", "Обновить подписки", "Update subscriptions"],
    "ig.meta.resubHint": ["Підписати вебхук на ваші відповіді в Instagram / Business Suite, коментарі й прихід з реклами — без повторного входу", "Подписать вебхук на ваши ответы в Instagram / Business Suite, комментарии и приход из рекламы — без повторного входа", "Subscribe the webhook to your replies in Instagram / Business Suite, comments and ad referrals — without logging in again"],
    "ig.meta.resubOk": ["Підписано:", "Подписано:", "Subscribed:"],
    "ig.meta.resubNo": ["Meta не дозволила:", "Meta не разрешила:", "Meta refused:"],
    "ig.meta.resubDone": ["Підписки Meta оновлено", "Подписки Meta обновлены", "Meta subscriptions updated"],
    "ig.meta.comments": ["Разом із коментарями (дозволи instagram_manage_comments, pages_manage_engagement, pages_read_user_content мають бути увімкнені в застосунку Meta)", "Вместе с комментариями (разрешения instagram_manage_comments, pages_manage_engagement, pages_read_user_content должны быть включены в приложении Meta)", "Including comments (instagram_manage_comments, pages_manage_engagement, pages_read_user_content must be enabled in the Meta app)"],
    "ig.threads.oauth": ["Підключити Threads", "Подключить Threads", "Connect Threads"],
    "ig.threads.needApp": ["Спершу збережіть Threads App ID і Secret (і PUBLIC_URL має бути https).", "Сначала сохраните Threads App ID и Secret (и PUBLIC_URL должен быть https).", "Save the Threads App ID and Secret first (PUBLIC_URL must be https)."],
    "ig.threads.scopes": ["Дозволи:", "Разрешения:", "Scopes:"],
    "ig.threads.searchScope": ["Для спостерігача (пошук чужих постів) окремо потрібне схвалення Meta:", "Для наблюдателя (поиск чужих постов) отдельно нужно одобрение Meta:", "The observer (searching others' posts) also needs Meta approval for:"],
    "ig.threads.review": ["+ дозволи для App Review (спершу додайте їх у Use case):", "+ разрешения для App Review (сначала добавьте их в Use case):", "+ App Review permissions (add them to the use case first):"],
    "ig.threads.manual": ["Вставити токен вручну", "Вставить токен вручную", "Paste a token manually"],
    "ig.threads.token": ["Токен доступу Threads (TH…)", "Токен доступа Threads (TH…)", "Threads access token (TH…)"],
    "ig.threads.ok": ["Threads підключено", "Threads подключён", "Threads connected"],
    "ig.threads.followers": ["Підписників:", "Подписчиков:", "Followers:"],
    "ig.threads.wrong": ["Підключено інший акаунт. Очікується", "Подключён другой аккаунт. Ожидается", "A different account is connected. Expected"],
    "ig.threads.expected": ["Підключайте акаунт", "Подключайте аккаунт", "Connect the account"],
    "ig.threads.lastPost": ["Останній пост:", "Последний пост:", "Last post:"],
    "ig.threads.expires": ["Токен дійсний до", "Токен действует до", "Token valid until"],
    "ig.threads.links": ["Посилання для біо профілю Threads:", "Ссылки для био профиля Threads:", "Links for the Threads profile bio:"],
    "ig.ads.title": ["Meta Ads", "Meta Ads", "Meta Ads"],
    "ig.np.title": ["Нова Пошта", "Новая Почта", "Nova Poshta"],
    "ig.ai.title": ["ШІ-продавець (GPT / Claude)", "ИИ-продавец (GPT / Claude)", "AI seller (GPT / Claude)"],
    "ig.site.title": ["Сайт", "Сайт", "Website"],
    "ig.groups.title": ["Telegram-групи", "Telegram-группы", "Telegram groups"],
    "ig.src.unreadable": ["не читається", "не читается", "unreadable"],
    "ig.src.crm": ["з CRM", "из CRM", "from CRM"],
    "ig.src.env": ["зі змінних сервера", "из переменных сервера", "from server variables"],
    "ig.src.none": ["не задано", "не задано", "not set"],
    "ig.keepSecret": ["порожньо — залишити як є", "пусто — оставить как есть", "empty — keep current"],
    "ig.save": ["Зберегти", "Сохранить", "Save"],
    "ig.connect": ["Підключити", "Подключить", "Connect"],
    "ig.reconnect": ["Перепідключити", "Переподключить", "Reconnect"],
    "ig.test": ["Перевірити", "Проверить", "Test"],
    "ig.testing": ["Перевіряю…", "Проверяю…", "Testing…"],
    "ig.disconnect": ["Відключити", "Отключить", "Disconnect"],
    "ig.disconnected": ["Відключено", "Отключено", "Disconnected"],
    "ig.reset": ["Змінні сервера", "Переменные сервера", "Server variables"],
    "ig.resetHint": ["Видалити значення з CRM і повернутися до змінних сервера (Railway)", "Удалить значения из CRM и вернуться к переменным сервера (Railway)", "Remove the CRM values and fall back to server variables (Railway)"],
    "ig.resetDone": ["Повернено змінні сервера", "Возвращены переменные сервера", "Back to server variables"],
    "ig.confirmOff": ["Відключити", "Отключить", "Disconnect"],
    "ig.confirmReset": ["Видалити значення з CRM і використовувати змінні сервера?", "Удалить значения из CRM и использовать переменные сервера?", "Remove the CRM values and use server variables?"],
    "ig.saved": ["Збережено", "Сохранено", "Saved"],
    "ig.telegram.token": ["Токен бота", "Токен бота", "Bot token"],
    "ig.telegram.how": ["@BotFather → /mybots → бот → API Token. Після збереження бот перезапуститься сам — без передеплою.", "@BotFather → /mybots → бот → API Token. После сохранения бот перезапустится сам — без передеплоя.", "@BotFather → /mybots → your bot → API Token. The bot restarts by itself after saving — no redeploy."],
    "ig.telegram.ok": ["Бот підключено:", "Бот подключён:", "Bot connected:"],
    "ig.telegram.admins": ["Адмінів (ADMIN_TG_IDS):", "Админов (ADMIN_TG_IDS):", "Admins (ADMIN_TG_IDS):"],
    "ig.meta.redirect": ["OAuth Redirect URI (Facebook Login → Settings):", "OAuth Redirect URI (Facebook Login → Settings):", "OAuth Redirect URI (Facebook Login → Settings):"],
    "ig.meta.oauth": ["Підключити через Facebook", "Подключить через Facebook", "Connect with Facebook"],
    "ig.meta.pick": ["Обрати сторінку", "Выбрать страницу", "Choose page"],
    "ig.meta.needApp": ["Спершу збережіть App ID і App Secret (developers.facebook.com → ваш застосунок → Settings → Basic). Потрібен https PUBLIC_URL.", "Сначала сохраните App ID и App Secret (developers.facebook.com → ваше приложение → Settings → Basic). Нужен https PUBLIC_URL.", "Save the App ID and App Secret first (developers.facebook.com → your app → Settings → Basic). An https PUBLIC_URL is required."],
    "ig.meta.manual": ["Вставити токен вручну", "Вставить токен вручную", "Paste a token manually"],
    "ig.meta.token": ["Токен сторінки або користувача", "Токен страницы или пользователя", "Page or user token"],
    "ig.meta.webhook": ["Вебхук для Meta:", "Вебхук для Meta:", "Meta webhook:"],
    "ig.meta.showVerify": ["Показати Verify token", "Показать Verify token", "Show verify token"],
    "ig.meta.noVerify": ["Verify token ще не задано", "Verify token ещё не задан", "No verify token yet"],
    "ig.meta.noPages": ["Цей акаунт не адмініструє жодної сторінки", "Этот аккаунт не администрирует ни одной страницы", "This account manages no pages"],
    "ig.meta.as": ["Увійшли як", "Вошли как", "Signed in as"],
    "ig.meta.noIg": ["без Instagram", "без Instagram", "no Instagram"],
    "ig.meta.withIg": ["Підключити й Instagram цієї сторінки", "Подключить и Instagram этой страницы", "Also connect this page's Instagram"],
    "ig.meta.noAds": ["— без реклами —", "— без рекламы —", "— no ads —"],
    "ig.meta.connectPage": ["Підключити сторінку", "Подключить страницу", "Connect page"],
    "ig.meta.userSaved": ["Токен користувача збережено — оберіть сторінку", "Токен пользователя сохранён — выберите страницу", "User token saved — choose a page"],
    "ig.meta.pageSaved": ["Підключено сторінку", "Подключена страница", "Page connected"],
    "ig.meta.subscribed": ["вебхук підписано", "вебхук подписан", "webhook subscribed"],
    "ig.meta.notSubscribed": ["вебхук не підписався — перевірте права pages_manage_metadata", "вебхук не подписался — проверьте права pages_manage_metadata", "webhook not subscribed — check pages_manage_metadata"],
    "ig.meta.loggedIn": ["Вхід через Facebook успішний — оберіть сторінку", "Вход через Facebook успешен — выберите страницу", "Signed in with Facebook — choose a page"],
    "ig.ads.account": ["Рекламний акаунт", "Рекламный аккаунт", "Ad account"],
    "ig.np.key": ["API-ключ Нової Пошти", "API-ключ Новой Почты", "Nova Poshta API key"],
    "ig.np.loadSenders": ["Завантажити відправників", "Загрузить отправителей", "Load senders"],
    "ig.np.sender": ["Відправник", "Отправитель", "Sender"],
    "ig.np.contact": ["Контактна особа", "Контактное лицо", "Contact person"],
    "ig.np.city": ["Місто відправки", "Город отправки", "Dispatch city"],
    "ig.np.cityPh": ["Почніть вводити…", "Начните вводить…", "Start typing…"],
    "ig.np.wh": ["Відділення відправки", "Отделение отправки", "Dispatch branch"],
    "ig.np.cityFirst": ["спершу оберіть місто", "сначала выберите город", "choose a city first"],
    "ig.np.whq": ["Пошук відділення", "Поиск отделения", "Find a branch"],
    "ig.np.whqPh": ["номер або вулиця, напр. 141", "номер или улица, напр. 141", "number or street, e.g. 141"],
    "ig.np.whNone": ["нічого не знайдено — змініть пошук", "ничего не найдено — измените поиск", "nothing found — change the search"],
    "ig.np.phone": ["Телефон відправника", "Телефон отправителя", "Sender phone"],
    "ig.np.noSenders": ["У кабінеті немає відправників", "В кабинете нет отправителей", "No senders in this account"],
    "ig.ai.key": ["Ключ Claude (Anthropic)", "Ключ Claude (Anthropic)", "Claude API key (Anthropic)"],
    "ig.ai.model": ["Модель", "Модель", "Model"],
    "ig.ai.effort": ["Ретельність", "Тщательность", "Effort"],
    "ig.ai.effort.low": ["низька — швидко й дешево", "низкая — быстро и дёшево", "low — fast and cheap"],
    "ig.ai.effort.medium": ["середня (рекомендовано)", "средняя (рекомендуется)", "medium (recommended)"],
    "ig.ai.effort.high": ["висока", "высокая", "high"],
    "ig.ai.effort.xhigh": ["дуже висока", "очень высокая", "extra high"],
    "ig.ai.effort.max": ["максимальна", "максимальная", "max"],
    "ig.ai.how": ["Ключ перевіряється дешевим запитом (без генерації тексту). Мова відповідей клієнтам від мови CRM не залежить.", "Ключ проверяется дешёвым запросом (без генерации текста). Язык ответов клиентам не зависит от языка CRM.", "The key is checked with a cheap request (no text generation). Customer replies don't depend on the CRM language."],
    "ig.ai.ok": ["ШІ підключено:", "ИИ подключён:", "AI connected:"],
    "ig.ai.provider": ["Хто відповідає клієнтам", "Кто отвечает клиентам", "Who answers customers"],
    "ig.ai.openaiKey": ["Ключ OpenAI", "Ключ OpenAI", "OpenAI API key"],
    "ig.ai.fast": ["швидше й дешевше", "быстрее и дешевле", "faster and cheaper"],
    "ig.ai.recommended": ["рекомендовано", "рекомендуется", "recommended"],
    "ig.ai.modelsLoad": ["Завантажити моделі", "Загрузить модели", "Load models"],
    "ig.ai.modelsReload": ["Оновити список", "Обновить список", "Refresh list"],
    "ig.ai.modelsCount": ["моделей GPT: {n}", "моделей GPT: {n}", "GPT models: {n}"],
    "ig.ai.howOpenai": ["«Перевірити» робить найдешевший виклик моделі (кілька токенів). Тексти для сторіс і постів пише той самий ШІ. Мова відповідей клієнтам від мови CRM не залежить.", "«Проверить» делает самый дешёвый вызов модели (несколько токенов). Тексты для сторис и постов пишет тот же ИИ. Язык ответов клиентам не зависит от языка CRM.", "«Check» makes the cheapest model call (a few tokens). Story and post captions use the same AI. Customer replies don't depend on the CRM language."],
    "ig.site.url": ["Адреса сайту", "Адрес сайта", "Website URL"],
    "ig.site.origins": ["Дозволені домени (CORS), через кому", "Разрешённые домены (CORS), через запятую", "Allowed origins (CORS), comma-separated"],
    "ig.site.originsHint": ["Зміни діють одразу, без перезапуску сервера.", "Изменения действуют сразу, без перезапуска сервера.", "Changes apply immediately, no server restart."],
    "ig.site.apiBase": ["У site-config.js сайту має бути:", "В site-config.js сайта должно быть:", "The site's site-config.js must contain:"],
    "ig.site.ordersToday": ["Замовлень з сайту сьогодні:", "Заказов с сайта сегодня:", "Site orders today:"],
    "ig.site.lastOrder": ["останнє", "последний", "last"],
    "ig.site.online": ["Зараз на сайті:", "Сейчас на сайте:", "On the site now:"],
    "ig.secrets.warn": ["Ключ шифрування створено автоматично й він зникне після передеплою на Railway — збережені токени доведеться вводити знову. Скопіюйте ключ у Railway → Variables як SECRETS_KEY.", "Ключ шифрования создан автоматически и исчезнет после передеплоя на Railway — сохранённые токены придётся вводить заново. Скопируйте ключ в Railway → Variables как SECRETS_KEY.", "The encryption key was generated automatically and will be lost on the next Railway redeploy — saved tokens would have to be re-entered. Copy it to Railway → Variables as SECRETS_KEY."],
    "ig.secrets.reveal": ["Показати ключ", "Показать ключ", "Show key"],
    "ig.secrets.confirm": ["Показати ключ шифрування? Скопіюйте його в Railway → Variables і нікому не пересилайте.", "Показать ключ шифрования? Скопируйте его в Railway → Variables и никому не пересылайте.", "Show the encryption key? Copy it to Railway → Variables and never share it."],
    "ig.secrets.unreadable": ["Ці значення зашифровані іншим ключем (змінився SECRETS_KEY) і не діють — підключіть їх заново:", "Эти значения зашифрованы другим ключом (сменился SECRETS_KEY) и не действуют — подключите их заново:", "These values were encrypted with another key (SECRETS_KEY changed) and are ignored — reconnect them:"],
    "ig.groups.manage": ["Керувати групами ↓", "Управлять группами ↓", "Manage groups ↓"],
    "site.h": ["Сайт сьогодні", "Сайт сегодня", "Website today"],
    "site.views": ["перегляди", "просмотры", "views"],
    "site.carts": ["кошик", "корзина", "cart"],
    "site.checkouts": ["оформлення", "оформление", "checkout"],
    "site.orders": ["замовлення", "заказы", "orders"],
    "site.funnelHint": ["Перегляди — усі сторінки; далі — унікальні відвідувачі. Без персональних даних.", "Просмотры — все страницы; дальше — уникальные посетители. Без персональных данных.", "Views count all pages; the rest are unique visitors. No personal data."],
    "schema.connecting": ["Підключаюсь…", "Подключаюсь…", "Connecting…"],
    "schema.reconnecting": ["Немає зв'язку — перепідключаюсь…", "Нет связи — переподключаюсь…", "Connection lost — reconnecting…"],
    "schema.live": ["Наживо", "В эфире", "Live"],
    "schema.hint": ["Натисніть на вузол — останні події", "Нажмите на узел — последние события", "Click a node for its latest events"],
    "schema.feed": ["Стрічка подій", "Лента событий", "Event feed"],
    "schema.noEvents": ["Подій ще немає", "Событий ещё нет", "No events yet"],
    "schema.never": ["подій не було", "событий не было", "no events"],
    "schema.secAgo": ["{n} с тому", "{n} с назад", "{n}s ago"],
    "schema.minAgo": ["{n} хв тому", "{n} мин назад", "{n} min ago"],
    "schema.today": ["сьогодні", "сегодня", "today"],
    "schema.last": ["остання:", "последнее:", "last:"],
    "schema.online": ["У CRM зараз:", "В CRM сейчас:", "In the CRM now:"],
    "schema.configure": ["Налаштувати", "Настроить", "Configure"],
    "node.site": ["Сайт", "Сайт", "Website"],
    "node.instagram": ["Instagram", "Instagram", "Instagram"],
    "node.facebook": ["Facebook", "Facebook", "Facebook"],
    "node.tgbot": ["Telegram-бот", "Telegram-бот", "Telegram bot"],
    "node.tggroups": ["Telegram-групи", "Telegram-группы", "Telegram groups"],
    "node.ai": ["ШІ-продавець", "ИИ-продавец", "AI seller"],
    "node.api": ["Сервер / API", "Сервер / API", "Server / API"],
    "node.postgres": ["Postgres", "Postgres", "Postgres"],
    "node.redis": ["Redis / черги", "Redis / очереди", "Redis / queues"],
    "node.np": ["Нова Пошта", "Новая Почта", "Nova Poshta"],
    "node.ads": ["Meta Ads", "Meta Ads", "Meta Ads"],
    "node.autopilot": ["Автопілот контенту", "Автопилот контента", "Content autopilot"],
    "node.threads": ["Threads", "Threads", "Threads"],
    "node.crm": ["CRM (менеджери)", "CRM (менеджеры)", "CRM (staff)"],
  };

  // Фрази інтерфейсу (DOM). Ключ — український текст.
  var P = [
    // Екран входу (Swarm Rebuild)
    ["З поверненням", "С возвращением", "Welcome back"],
    ["Увійдіть до свого акаунта", "Войдите в свой аккаунт", "Sign in to your account"],
    ["Логін (власнику — порожньо)", "Логин (владельцу — пусто)", "Login (owner — leave empty)"],
    ["Пароль", "Пароль", "Password"],
    ["Забули пароль?", "Забыли пароль?", "Forgot password?"],
    ["Увійти", "Войти", "Sign in"],
    ["Немає акаунта?", "Нет аккаунта?", "No account?"],
    ["Створити акаунт", "Создать аккаунт", "Create account"],
    ["Пропустити", "Пропустить", "Skip"],
    ["Показати пароль", "Показать пароль", "Show password"],
    ["Сховати пароль", "Скрыть пароль", "Hide password"],
    ["Введіть пароль", "Введите пароль", "Enter your password"],
    ["Пароль менеджера скидає власник: Налаштування → Команда → «Новий пароль». Пароль власника задається на сервері (ADMIN_API_TOKEN).", "Пароль менеджера сбрасывает владелец: Настройки → Команда → «Новый пароль». Пароль владельца задаётся на сервере (ADMIN_API_TOKEN).", "A manager's password is reset by the owner: Settings → Team → “New password”. The owner's password is set on the server (ADMIN_API_TOKEN)."],
    ["Акаунти менеджерів створює власник: Налаштування → Команда → додати співробітника. Самостійної реєстрації немає — так ніхто сторонній не потрапить у CRM.", "Аккаунты менеджеров создаёт владелец: Настройки → Команда → добавить сотрудника. Самостоятельной регистрации нет — так посторонний не попадёт в CRM.", "Manager accounts are created by the owner: Settings → Team → add a staff member. There is no self sign-up, so no outsider can get into the CRM."],
    // Social Browser — підключені акаунти
    ["Підключені акаунти", "Подключённые аккаунты", "Connected accounts"],
    ["Не підключено", "Не подключено", "Not connected"],
    ["Браузер готовий", "Браузер готов", "Browser ready"],
    ["Потрібен вхід", "Нужен вход", "Login required"],
    ["Вхід підтверджено", "Вход подтверждён", "Login confirmed"],
    ["Потрібне підтвердження", "Нужно подтверждение", "Verification required"],
    ["Сесія закінчилась", "Сессия истекла", "Session expired"],
    ["Відключено", "Отключено", "Disconnected"],
    ["Відкрити", "Открыть", "Open"],
    ["Перевірити", "Проверить", "Check"],
    ["Закрити", "Закрыть", "Close"],
    ["Деталі", "Детали", "Details"],
    ["вікно відкрите", "окно открыто", "window open"],
    ["Додати акаунт", "Добавить аккаунт", "Add account"],
    ["Назва в CRM", "Название в CRM", "Name in CRM"],
    ["Додати", "Добавить", "Add"],
    ["Комп'ютери з помічником", "Компьютеры с помощником", "Computers with the helper"],
    ["Підключити комп'ютер", "Подключить компьютер", "Connect a computer"],
    ["Відкликати", "Отозвать", "Revoke"],
    ["Копіювати", "Копировать", "Copy"],
    ["← Усі акаунти", "← Все аккаунты", "← All accounts"],
    ["Відкрити браузер", "Открыть браузер", "Open browser"],
    ["Відкрити знову", "Открыть снова", "Reopen"],
    ["Перевірити акаунт", "Проверить аккаунт", "Check account"],
    ["Закрити браузер", "Закрыть браузер", "Close browser"],
    ["Відключити", "Отключить", "Disconnect"],
    ["Перейменувати", "Переименовать", "Rename"],
    ["Видалити робоче місце", "Удалить рабочее место", "Delete workspace"],
    ["Перейти у вікні", "Перейти в окне", "Go to in the window"],
    ["Відкрити у вікні", "Открыть в окне", "Open in the window"],
    ["Зберегти в CRM", "Сохранить в CRM", "Save to CRM"],
    ["Збережені посилання", "Сохранённые ссылки", "Saved links"],
    ["Журнал дій", "Журнал действий", "Activity log"],
    ["Профіль браузера", "Профиль браузера", "Browser profile"],
    ["Комп'ютер", "Компьютер", "Computer"],
    ["Вікно", "Окно", "Window"],
    ["Остання перевірка", "Последняя проверка", "Last check"],
    ["Остання активність", "Последняя активность", "Last activity"],
    ["Остання помилка", "Последняя ошибка", "Last error"],
    ["Акаунтів ще немає.", "Аккаунтов ещё нет.", "No accounts yet."],
    ["Ще жодного.", "Пока ни одного.", "None yet."],
    ["Головна", "Главная", "Home"],
    ["Профіль", "Профиль", "Profile"],
    ["Активність", "Активность", "Activity"],
    ["Сторінки", "Страницы", "Pages"],
    ["Коли", "Когда", "When"],
    ["Що", "Что", "What"],
    ["Хто", "Кто", "Who"],
    ["Порожньо", "Пусто", "Empty"],
    ["Напр.: MacBook Софії", "Напр.: MacBook Софии", "E.g.: Sofia's MacBook"],
    ["Посилання на пост, діалог чи профіль цієї платформи", "Ссылка на пост, диалог или профиль этой платформы", "Link to a post, chat or profile on this platform"],
    ["Кожен акаунт відкривається в окремому вікні Chrome з власним профілем на комп'ютері менеджера. Ви входите самі на сайті платформи — CRM не бачить і не зберігає паролі. Повідомлення надсилаєте ви, вручну.", "Каждый аккаунт открывается в отдельном окне Chrome со своим профилем на компьютере менеджера. Вы входите сами на сайте платформы — CRM не видит и не хранит пароли. Сообщения отправляете вы, вручную.", "Each account opens in its own Chrome window with its own profile on the manager's computer. You log in yourself on the platform's site — the CRM never sees or stores passwords. You send messages yourself, by hand."],
    // Шапка, вкладки, вхід
    ["Огляд", "Обзор", "Overview"], ["Замовлення", "Заказы", "Orders"], ["Діалоги", "Диалоги", "Dialogs"], ["Клієнти", "Клиенты", "Customers"],
    ["Товари", "Товары", "Products"], ["Маркетинг", "Маркетинг", "Marketing"], ["Схема", "Схема", "Live map"], ["Налаштування", "Настройки", "Settings"],
    ["Вийти", "Выйти", "Log out"], ["Мова", "Язык", "Language"], ["Тема", "Тема", "Theme"], ["Авто", "Авто", "Auto"], ["Світла", "Светлая", "Light"], ["Темна", "Тёмная", "Dark"],
    // Сезонний ефект (seasons.js)
    ["Сезонний ефект", "Сезонный эффект", "Seasonal effect"], ["Зима", "Зима", "Winter"], ["Весна", "Весна", "Spring"], ["Літо", "Лето", "Summer"], ["Осінь", "Осень", "Autumn"],
    ["Інтенсивність", "Интенсивность", "Intensity"], ["Ледь помітно", "Едва заметно", "Subtle"], ["Звичайно", "Обычно", "Normal"],
    ["Ефект «Авто» — за порою року (за київським часом).", "Эффект «Авто» — по времени года (по киевскому времени).", "The “Auto” effect follows the season (Kyiv time)."],
    ["Замовлення, діалоги, товари й налаштування магазину в одному місці", "Заказы, диалоги, товары и настройки магазина в одном месте", "Orders, dialogs, products and shop settings in one place"],
    ["Логін", "Логин", "Login"], ["(власнику — залишити порожнім)", "(владельцу — оставить пустым)", "(owner — leave empty)"], ["Пароль", "Пароль", "Password"], ["Увійти", "Войти", "Sign in"],
    ["Не вдалося увійти", "Не удалось войти", "Sign-in failed"], ["Потрібен вхід", "Нужен вход", "Sign-in required"], ["Власник", "Владелец", "Owner"],
    ["власник", "владелец", "owner"], ["менеджер", "менеджер", "manager"], ["перегляд", "просмотр", "viewer"], ["{} · власник", "{} · владелец", "{} · owner"], ["{} · менеджер", "{} · менеджер", "{} · manager"], ["{} · перегляд", "{} · просмотр", "{} · viewer"],
    // Статуси
    ["Нові", "Новые", "New"], ["Підтверджені", "Подтверждённые", "Confirmed"], ["Відправлені", "Отправленные", "Shipped"], ["Отримані", "Полученные", "Delivered"],
    ["Відмова", "Отказ", "Refused"], ["Повернення", "Возврат", "Returned"], ["Скасовані", "Отменённые", "Cancelled"], ["Усі", "Все", "All"],
    ["Нове", "Новый", "New"], ["Підтверджене", "Подтверждён", "Confirmed"], ["Відправлене", "Отправлен", "Shipped"], ["Отримане", "Получен", "Delivered"], ["Скасоване", "Отменён", "Cancelled"],
    ["ТТН створено", "ТТН создана", "Waybill created"], ["У дорозі", "В пути", "In transit"], ["У відділенні", "В отделении", "At branch"], ["Отримана", "Получена", "Received"],
    ["Скасована", "Отменена", "Cancelled"], ["Невідомо", "Неизвестно", "Unknown"],
    ["НП · відділення", "НП · отделение", "NP · branch"], ["НП · поштомат", "НП · почтомат", "NP · parcel locker"], ["НП · кур'єр", "НП · курьер", "NP · courier"],
    ["Позначку знято — далі знову відповідає ШІ", "Отметка снята — дальше снова отвечает ИИ", "Flag cleared — the AI replies again"],
    ["200 ₴ зараз, решта на пошті", "200 ₴ сейчас, остальное на почте", "200 ₴ now, the rest on pickup"], ["Уся сума одразу", "Вся сумма сразу", "Full amount now"],
    // 26.12.2026: пакет «Екран CRM» (діалоги, нотатка, запит на ТТН, токен Mono, автопілот).
    ["Нотатку не збережено. Закрити без збереження?", "Заметка не сохранена. Закрыть без сохранения?", "The note is not saved. Close without saving?"],
    ["ТТН чекає в Posta", "ТТН ждёт в Posta", "Waybill waits in Posta"],
    ["⏳ ТТН чекає підтвердження в Posta", "⏳ ТТН ждёт подтверждения в Posta", "⏳ Waybill is waiting for approval in Posta"],
    ["⌛ Запит на ТТН застарів (минула доба) — натисніть «Створити ТТН» ще раз", "⌛ Запрос на ТТН устарел (прошли сутки) — нажмите «Создать ТТН» ещё раз", "⌛ The waybill request expired (24 h) — press “Create waybill” again"],
    ["❌ Запит на ТТН скасували в Posta", "❌ Запрос на ТТН отменили в Posta", "❌ The waybill request was cancelled in Posta"],
    ["Запит на ТТН у Posta", "Запрос на ТТН в Posta", "Waybill requested in Posta"], ["ТТН підтверджено в Posta", "ТТН подтверждена в Posta", "Waybill approved in Posta"],
    ["ТТН скасовано в Posta", "ТТН отменена в Posta", "Waybill cancelled in Posta"], ["Запит на ТТН не надіслано", "Запрос на ТТН не отправлен", "Waybill request not sent"], ["Прив'язано до діалогу", "Привязано к диалогу", "Linked to a chat"],
    ["Покупець не отримав посилання на оплату — надішліть його («💳 Посилання на оплату»)", "Покупатель не получил ссылку на оплату — отправьте её («💳 Ссылка на оплату»)", "The buyer got no payment link — send it (“💳 Payment link”)"],
    ["Поле порожнє — вставте токен. Чинний токен не змінено.", "Поле пустое — вставьте токен. Действующий токен не изменён.", "The field is empty — paste a token. The current token is unchanged."],
    ["Вимкнути оплату Mono", "Отключить оплату Mono", "Turn off Mono payments"], ["Токен Mono видалено", "Токен Mono удалён", "Mono token deleted"],
    ["Видалити токен Mono? Покупці на сайті й у боті більше не отримають посилання на оплату. Повернути можна лише новим токеном із кабінету Mono.", "Удалить токен Mono? Покупатели на сайте и в боте больше не получат ссылку на оплату. Вернуть можно только новым токеном из кабинета Mono.", "Delete the Mono token? Buyers on the site and in the bot will no longer get a payment link. Only a new token from the Mono account restores it."],
    ["Публікацію вже підтверджено. Без часу вона вийде за кілька хвилин:", "Публикация уже подтверждена. Без времени она выйдет через несколько минут:", "The post is already approved. With no time set it goes out in a few minutes:"],
    ["Продовжити?", "Продолжить?", "Continue?"], ["Опублікувати зараз для всіх?", "Опубликовать сейчас для всех?", "Publish now for everyone?"],
    ["Клієнт сплатив усю суму", "Клиент оплатил всю сумму", "Did the customer pay the full amount of"], ["Зараз записано лише", "Сейчас записано только", "Currently recorded only"],
    ["Накладений платіж", "Наложенный платёж", "Cash on delivery"], ["Передоплата", "Предоплата", "Prepayment"], ["Онлайн", "Онлайн", "Online"],
    ["сайт", "сайт", "website"], ["вручну", "вручную", "manual"],
    ["Замовлення створено", "Заказ создан", "Order created"], ["Зміна статусу", "Смена статуса", "Status change"], ["Нотатка", "Заметка", "Note"], ["Змінено дані", "Данные изменены", "Details edited"],
    ["Оплата", "Оплата", "Payment"], ["Створено ТТН", "Создана ТТН", "Waybill created"], ["Помилка ТТН", "Ошибка ТТН", "Waybill error"], ["Статус НП", "Статус НП", "NP status"], ["Увага", "Внимание", "Warning"],
    ["Сума на сайті не збігається з перерахунком", "Сумма на сайте не совпадает с пересчётом", "Site total doesn't match the recalculation"],
    ["Телефон не схожий на український мобільний", "Телефон не похож на украинский мобильный", "Phone doesn't look like a Ukrainian mobile"],
    ["Є товар без ціни — перевірте суму", "Есть товар без цены — проверьте сумму", "An item has no price — check the total"],
    // Огляд
    ["Потрібна дія", "Нужно действие", "Needs action"], ["нових замовлень — підтвердити", "новых заказов — подтвердить", "new orders — confirm"],
    ["підтверджені без ТТН — відправити", "подтверждённые без ТТН — отправить", "confirmed without waybill — ship"],
    ["посилок чекають у відділенні — нагадати клієнту", "посылок ждут в отделении — напомнить клиенту", "parcels waiting at branch — remind customer"],
    ["діалогів з непрочитаними", "диалогов с непрочитанными", "dialogs with unread messages"], ["Продажі", "Продажи", "Sales"],
    ["сьогодні", "сегодня", "today"], ["за 7 днів", "за 7 дней", "last 7 days"], ["за 30 днів", "за 30 дней", "last 30 days"], ["середній чек (30 дн.)", "средний чек (30 дн.)", "avg. order (30 d)"],
    ["викуп (30 дн.)", "выкуп (30 дн.)", "buyout (30 d)"], ["{} отриманих замовл.", "{} полученных зак.", "{} delivered orders"], ["{} замовл.", "{} зак.", "{} orders"], ["{} отримано · {} відмов/повернень", "{} получено · {} отказов/возвратов", "{} delivered · {} refused/returned"],
    ["Замовлення за 14 днів", "Заказы за 14 дней", "Orders, last 14 days"], ["Висота — сума замовлень за день (без скасувань і повернень), число — кількість", "Высота — сумма заказов за день (без отмен и возвратов), число — количество", "Height is the day's order total (excl. cancellations and returns), the number is the count"],
    ["Звідки замовлення (30 дн.)", "Откуда заказы (30 дн.)", "Order sources (30 d)"], ["Останні замовлення", "Последние заказы", "Latest orders"], ["Непрочитані діалоги", "Непрочитанные диалоги", "Unread dialogs"],
    ["Топ товарів (30 дн.)", "Топ товаров (30 дн.)", "Top products (30 d)"], ["Ще немає продажів", "Ещё нет продаж", "No sales yet"], ["Поки порожньо", "Пока пусто", "Nothing yet"],
    ["Усі повідомлення прочитані 👌", "Все сообщения прочитаны 👌", "All messages read 👌"], ["Замовлень за 30 днів ще немає", "Заказов за 30 дней ещё нет", "No orders in 30 days yet"],
    ["{} у продажу · {} немає в наявності · {} приховано", "{} в продаже · {} нет в наличии · {} скрыто", "{} on sale · {} out of stock · {} hidden"], ["Керувати товарами →", "Управлять товарами →", "Manage products →"],
    ["{} шт", "{} шт", "{} pcs"], ["реклама сьогодні", "реклама сегодня", "ads today"], ["реклама сьогодні (демо)", "реклама сегодня (демо)", "ads today (demo)"],
    ["чекають підтвердження публікації", "ждут подтверждения публикации", "posts awaiting approval"], ["заплановано публікацій", "запланировано публикаций", "posts scheduled"], ["публікацій з помилкою", "публикаций с ошибкой", "failed posts"],
    // Замовлення
    ["Пошук: №, телефон, прізвище, місто, ТТН", "Поиск: №, телефон, фамилия, город, ТТН", "Search: #, phone, surname, city, waybill"], ["Завантажити поточний список у таблицю", "Скачать текущий список в таблицу", "Download the current list as a spreadsheet"],
    ["+ Замовлення", "+ Заказ", "+ Order"], ["Замовлень не знайдено", "Заказов не найдено", "No orders found"], ["Замовлень немає", "Заказов нет", "No orders"],
    ["№", "№", "#"], ["Дата", "Дата", "Date"], ["Клієнт", "Клиент", "Customer"], ["Телефон", "Телефон", "Phone"], ["Доставка", "Доставка", "Delivery"], ["Сума", "Сумма", "Total"], ["Статус", "Статус", "Status"],
    ["Джерело", "Источник", "Source"], ["ТТН", "ТТН", "Waybill"], ["Товар", "Товар", "Item"], ["Ціна", "Цена", "Price"], ["Разом", "Итого", "Total"], ["Знижка", "Скидка", "Discount"],
    ["Отримувач", "Получатель", "Recipient"], ["Місто", "Город", "City"], ["Відділення", "Отделение", "Branch"], ["Поштомат", "Почтомат", "Parcel locker"], ["Коментар", "Комментарий", "Comment"],
    ["Коментар клієнта", "Комментарий клиента", "Customer comment"], ["Нотатка менеджера", "Заметка менеджера", "Manager note"], ["Зберегти нотатку", "Сохранить заметку", "Save note"], ["Нотатку збережено", "Заметка сохранена", "Note saved"],
    ["Історія", "История", "History"], ["Посилка", "Посылка", "Parcel"], ["ТТН ще немає", "ТТН ещё нет", "No waybill yet"], ["📦 Створити ТТН", "📦 Создать ТТН", "📦 Create waybill"], ["Створити ТТН", "Создать ТТН", "Create waybill"],
    ["🔄 Оновити статус", "🔄 Обновить статус", "🔄 Refresh status"], ["Оновити статус", "Обновить статус", "Refresh status"], ["💰 Позначити оплаченим", "💰 Отметить оплаченным", "💰 Mark as paid"], ["Позначити оплаченим", "Отметить оплаченным", "Mark as paid"],
    ["💰 Передоплату отримано", "💰 Предоплата получена", "💰 Prepayment received"], ["Передоплату отримано", "Предоплата получена", "Prepayment received"],
    ["✅ Оплачено повністю", "✅ Оплачено полностью", "✅ Paid in full"], ["Оплачено повністю", "Оплачено полностью", "Paid in full"],
    ["⚠️ Наложку позначено «оплачено», але сплачено лише {} із {}", "⚠️ Наложка отмечена «оплачено», но оплачено только {} из {}", "⚠️ COD order marked paid, but only {} of {} was paid"],
    ["ТТН без наложки не створиться: НП не зібрала б {}. Зніміть «оплачено» — тоді на пошті буде {}.", "ТТН без наложки не создастся: НП не собрала бы {}. Снимите «оплачено» — тогда на почте будет {}.", "No TTN without COD: Nova Poshta would not collect {}. Unmark paid — then {} is collected at the post office."],
    ["⏳ Замовлення з сайту: спершу оплата — чекаємо передоплату {}", "⏳ Заказ с сайта: сначала оплата — ждём предоплату {}", "⏳ Site order: payment first — waiting for {} prepayment"],
    ["⏳ Замовлення з сайту: спершу оплата — чекаємо оплату {}", "⏳ Заказ с сайта: сначала оплата — ждём оплату {}", "⏳ Site order: payment first — waiting for {} payment"],
    ["Оплата карткою за посиланням monobank підтвердить замовлення сама. Якщо оплату отримано інакше — звірте її й натисніть кнопку оплати вище. До оплати підтвердити й створити ТТН не можна.", "Оплата картой по ссылке monobank подтвердит заказ сама. Если оплата получена иначе — сверьте её и нажмите кнопку оплаты выше. До оплаты подтвердить и создать ТТН нельзя.", "A card payment via the monobank link confirms the order by itself. If the payment came another way — check it and press the payment button above. Until paid, the order cannot be confirmed or shipped."],
    ["💳 Посилання на оплату", "💳 Ссылка на оплату", "💳 Payment link"], ["Посилання на оплату", "Ссылка на оплату", "Payment link"],
    ["Посилання скопійовано — надішліть його клієнту", "Ссылка скопирована — отправьте её клиенту", "Link copied — send it to the customer"], ["Посилання створено", "Ссылка создана", "Link created"],
    ["🗑 Видалити ТТН", "🗑 Удалить ТТН", "🗑 Delete waybill"], ["Видалити ТТН", "Удалить ТТН", "Delete waybill"], ["ТТН видалено", "ТТН удалена", "Waybill deleted"], ["позначку «оплачено» знято", "отметка «оплачено» снята", "«paid» mark removed"],
    ["Лише поки посилку не передано Новій Пошті. Замовлення повернеться в «Підтверджене», потім можна створити нову ТТН.", "Только пока посылку не передали Новой Почте. Заказ вернётся в «Подтверждён», потом можно создать новую ТТН.", "Only before the parcel is handed to Nova Poshta. The order goes back to «Confirmed»; you can then create a new waybill."],
    ["ТТН видалена", "ТТН удалена", "Waybill deleted"], ["Не вдалося видалити ТТН", "Не удалось удалить ТТН", "Waybill deletion failed"],
    ["Оплати", "Оплаты", "Payments"], ["завжди", "всегда", "always"], ["Кожна отримана оплата: дата, передоплата, наложка", "Каждая полученная оплата: дата, предоплата, наложка", "Every payment received: date, prepayment, COD"],
    ["↩︎ Зняти «оплачено»", "↩︎ Снять «оплачено»", "↩︎ Unmark paid"],["Позначено оплаченим", "Отмечено оплаченным", "Marked as paid"], ["Оплату знято", "Оплата снята", "Payment unmarked"], ["Оплачено", "Оплачено", "Paid"], ["оплачено", "оплачено", "paid"],
    ["Скасувати замовлення", "Отменить заказ", "Cancel order"], ["Замовлення відновлено", "Заказ восстановлен", "Order restored"], ["Відновити", "Восстановить", "Restore"], ["Статус оновлено", "Статус обновлён", "Status updated"],
    ["Виправити доставку / отримувача", "Исправить доставку / получателя", "Fix delivery / recipient"], ["Зберегти зміни", "Сохранить изменения", "Save changes"], ["Дані збережено", "Данные сохранены", "Details saved"], ["Закрити", "Закрыть", "Close"],
    ["Прізвище", "Фамилия", "Surname"], ["Ім'я", "Имя", "First name"], ["По батькові", "Отчество", "Middle name"], ["Спосіб", "Способ", "Method"], ["Номер", "Номер", "Number"], ["Відділення / поштомат", "Отделение / почтомат", "Branch / locker"],
    ["Адреса для кур'єра", "Адрес для курьера", "Courier address"], ["№ відділення / поштомату", "№ отделения / почтомата", "Branch / locker #"], ["до сплати", "к оплате", "to pay"], ["Передоплата, ₴", "Предоплата, ₴", "Prepayment, ₴"],
    ["Передоплату збережено", "Предоплата сохранена", "Prepayment saved"], ["Комісія наложки", "Комиссия наложки", "COD fee"], ["наложка", "наложка", "COD"], ["Доставка, ₴", "Доставка, ₴", "Shipping, ₴"], ["Знижка, ₴", "Скидка, ₴", "Discount, ₴"],
    ["Ціна за шт", "Цена за шт", "Unit price"], ["Нове замовлення", "Новый заказ", "New order"], ["Замовлення з діалогу", "Заказ из диалога", "Order from dialog"], ["Створити замовлення", "Создать заказ", "Create order"], ["Створюю…", "Создаю…", "Creating…"],
    ["Додайте товари", "Добавьте товары", "Add products"], ["Додайте хоча б один товар", "Добавьте хотя бы один товар", "Add at least one product"], ["Оберіть товар зі списку", "Выберите товар из списка", "Pick a product from the list"],
    ["Почніть вводити назву або колір…", "Начните вводить название или цвет…", "Start typing a name or colour…"], ["Почніть вводити…", "Начните вводить…", "Start typing…"], ["— оберіть —", "— выберите —", "— choose —"],
    ["Нова Пошта не відповідає — введіть № вручну", "Новая Почта не отвечает — введите № вручную", "Nova Poshta isn't responding — enter the # manually"], ["або введіть № вручну", "или введите № вручную", "or enter the # manually"],
    ["Вкажіть відділення або поштомат", "Укажите отделение или почтомат", "Choose a branch or locker"], ["спершу оберіть місто зі списку", "сначала выберите город из списка", "choose a city from the list first"], ["Одразу підтвердити", "Сразу подтвердить", "Confirm immediately"],
    ["Домовленості з клієнтом, нагадування…", "Договорённости с клиентом, напоминания…", "Agreements with the customer, reminders…"], ["ТТН 9999…", "ТТН 9999…", "Waybill 9999…"],
    ["Змінили місто/відділення вручну — старі Ref із довідника більше не дійсні", "Изменили город/отделение вручную — старые Ref из справочника больше не действуют", "City/branch changed manually — old directory refs are no longer valid"],
    // Клієнти, діалоги
    ["Пошук: телефон, ім'я, місто", "Поиск: телефон, имя, город", "Search: phone, name, city"], ["Клієнтів поки немає", "Клиентов пока нет", "No customers yet"], ["Замовлень", "Заказов", "Orders"], ["Останнє", "Последний", "Last"],
    ["Пошук: ім'я, текст повідомлення", "Поиск: имя, текст сообщения", "Search: name, message text"], ["Оберіть діалог зліва", "Выберите диалог слева", "Choose a dialog on the left"], ["← Діалоги", "← Диалоги", "← Dialogs"],
    ["Відкриті", "Открытые", "Open"], ["Закриті", "Закрытые", "Closed"], ["Діалог відкрито", "Диалог открыт", "Dialog reopened"], ["Діалог закрито", "Диалог закрыт", "Dialog closed"], ["Відкрити", "Открыть", "Open"], ["Повідомлень немає", "Сообщений нет", "No messages"],
    ["Діалогів поки немає. Тут з'явиться листування з Instagram, Facebook і Telegram", "Диалогов пока нет. Здесь появятся переписки из Instagram, Facebook и Telegram", "No dialogs yet. Instagram, Facebook and Telegram chats will appear here"],
    ["Діалогів поки немає. Тут з’явиться листування з Instagram, Facebook і Telegram", "Диалогов пока нет. Здесь появятся переписки из Instagram, Facebook и Telegram", "No dialogs yet. Instagram, Facebook and Telegram chats will appear here"],
    ["Відповідь клієнту…", "Ответ клиенту…", "Reply to customer…"], ["Надіслати", "Отправить", "Send"], ["Enter — надіслати", "Enter — отправить", "Enter — send"], ["ШІ відповідає", "ИИ отвечает", "AI replies"],
    ["ШІ вимкнено — відповідаєте Ви", "ИИ выключен — отвечаете Вы", "AI off — you reply"], ["ШІ знову відповідає в цьому діалозі", "ИИ снова отвечает в этом диалоге", "AI replies in this dialog again"], ["ШІ не налаштований на сервері", "ИИ не настроен на сервере", "AI isn't configured on the server"],
    ["ШІ-асистент вимкнений у Налаштуваннях — на всі повідомлення відповідає менеджер", "ИИ-ассистент выключен в Настройках — на все сообщения отвечает менеджер", "The AI assistant is off in Settings — staff answer every message"],
    ["Коли Ви відповідаєте, ШІ в цьому діалозі вимикається — увімкніть перемикач «ШІ відповідає», щоб повернути автовідповіді", "Когда Вы отвечаете, ИИ в этом диалоге выключается — включите переключатель «ИИ отвечает», чтобы вернуть автоответы", "When you reply, AI turns off in this dialog — switch «AI replies» back on to restore auto-replies"],
    ["Минуло понад 24 години від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише", "Прошло более 24 часов с последнего сообщения клиента — Meta не позволяет писать первыми. Дождитесь, пока клиент напишет", "More than 24 hours since the customer's last message — Meta doesn't allow messaging first. Wait for the customer to write"],
    ["Канал не налаштований — повідомлення збережене лише в CRM", "Канал не настроен — сообщение сохранено только в CRM", "Channel not configured — message saved in the CRM only"], ["🧾 Оформити замовлення", "🧾 Оформить заказ", "🧾 Create order"],
    ["ШІ пропонує, можна додати в замовлення", "ИИ предлагает, можно добавить в заказ", "AI suggests, can be added to the order"], ["Ви", "Вы", "You"], ["ШІ", "ИИ", "AI"], ["👤 Менеджер", "👤 Менеджер", "👤 Staff"],
    // Товари
    ["Пошук: назва, колір, артикул", "Поиск: название, цвет, артикул", "Search: name, colour, SKU"], ["Додати товари, які є на сайті, але ще не в CRM", "Добавить товары, которые есть на сайте, но ещё не в CRM", "Add products that are on the site but not in the CRM yet"],
    ["⟳ Нові з сайту", "⟳ Новые с сайта", "⟳ New from site"], ["+ Товар", "+ Товар", "+ Product"], ["У продажу", "В продаже", "On sale"], ["Немає в наявності", "Нет в наличии", "Out of stock"], ["Приховані", "Скрытые", "Hidden"],
    ["Ціни й наявність звідси використовують ШІ-асистент і ручні замовлення. Зміни діють одразу", "Цены и наличие отсюда используют ИИ-ассистент и ручные заказы. Изменения действуют сразу", "The AI assistant and manual orders use these prices and stock. Changes apply immediately"],
    ["Товари ще не завантажені в базу — натисніть «⟳ Нові з сайту»", "Товары ещё не загружены в базу — нажмите «⟳ Новые с сайта»", "Products aren't in the database yet — click «⟳ New from site»"], ["Товарів не знайдено", "Товаров не найдено", "No products found"],
    ["Фото", "Фото", "Photo"], ["Назва", "Название", "Name"], ["Артикул", "Артикул", "SKU"], ["Модель", "Модель", "Model"], ["Колір", "Цвет", "Colour"], ["Категорія", "Категория", "Category"], ["Залишок", "Остаток", "Stock"],
    ["В наявності", "В наличии", "In stock"], ["Стара ціна", "Старая цена", "Old price"], ["Стара", "Старая", "Old"], ["Ціна, ₴", "Цена, ₴", "Price, ₴"], ["Залишок, шт", "Остаток, шт", "Stock, pcs"], ["Показувати", "Показывать", "Visible"],
    ["Опис для ШІ-асистента", "Описание для ИИ-ассистента", "Description for the AI assistant"], ["Новий товар", "Новый товар", "New product"], ["Товар збережено", "Товар сохранён", "Product saved"], ["Змін немає", "Изменений нет", "No changes"], ["Товар додано", "Товар добавлен", "Product added"],
    ["Нових товарів на сайті немає", "Новых товаров на сайте нет", "No new products on the site"], ["Термокухлі", "Термокружки", "Tumblers"], ["немає в наявності", "нет в наличии", "out of stock"], ["немає картинки", "нет картинки", "no image"], ["приховано", "скрыто", "hidden"],
    ["порожньо — облік не ведеться", "пусто — учёт не ведётся", "empty — not tracked"], ["облік не ведеться", "учёт не ведётся", "not tracked"], ["Додати", "Добавить", "Add"], ["Видалити", "Удалить", "Delete"], ["Прибрати", "Убрать", "Remove"], ["Зберегти", "Сохранить", "Save"], ["Збережено", "Сохранено", "Saved"],
    ["Скасувати", "Отмена", "Cancel"], ["Завантажую…", "Загружаю…", "Loading…"], ["Оновлюю…", "Обновляю…", "Refreshing…"], ["⟳ Оновити", "⟳ Обновить", "⟳ Refresh"], ["Оновити", "Обновить", "Refresh"], ["Помилка", "Ошибка", "Error"], ["так", "да", "yes"], ["ні", "нет", "no"], ["немає", "нет", "none"],
    ["URL або шлях на сайті, напр. img/q40-ash-front.webp", "URL или путь на сайте, напр. img/q40-ash-front.webp", "URL or site path, e.g. img/q40-ash-front.webp"],
    // Налаштування
    ["ШІ-асистент", "ИИ-ассистент", "AI assistant"], ["ШІ відповідає клієнтам в увімкнених каналах (зараз — Telegram; Налаштування → «Діалоги: канали»)", "ИИ отвечает клиентам во включённых каналах (сейчас — Telegram; Настройки → «Диалоги: каналы»)", "AI replies to customers in enabled channels (now Telegram; Settings → “Chats: channels”)"],
    ["Додаткові вказівки для ШІ (акції, тон, що не обіцяти). Діють з наступного повідомлення", "Дополнительные указания для ИИ (акции, тон, что не обещать). Действуют со следующего сообщения", "Extra instructions for the AI (promotions, tone, what not to promise). Apply from the next message"],
    ["Напр.: До неділі на всі Quencher 40oz знижка 10%. Звертайся на «Ви». Не обіцяй доставку в день замовлення", "Напр.: До воскресенья на все Quencher 40oz скидка 10%. Обращайся на «Вы». Не обещай доставку в день заказа", "E.g.: 10% off all Quencher 40oz until Sunday. Be polite. Don't promise same-day delivery"],
    ["Сповіщати групи про кожне повідомлення клієнта (а не лише про перше непрочитане)", "Уведомлять группы о каждом сообщении клиента (а не только о первом непрочитанном)", "Notify groups about every customer message (not just the first unread)"], ["Налаштування ШІ збережено", "Настройки ИИ сохранены", "AI settings saved"],
    ["Telegram-групи", "Telegram-группы", "Telegram groups"], ["Група", "Группа", "Group"], ["Контент", "Контент", "Content"], ["Тест", "Тест", "Test"], ["Відключити", "Отключить", "Disconnect"], ["Повернути", "Вернуть", "Restore"],
    ["Сторіс і пости автопілота на підтвердження", "Сторис и посты автопилота на подтверждение", "Autopilot stories and posts for approval"], ["Груп поки немає", "Групп пока нет", "No groups yet"], ["без назви", "без названия", "untitled"], ["бота видалено", "бот удалён", "bot removed"],
    ["Назва (необов'язково)", "Название (необязательно)", "Title (optional)"], ["chat id, напр. -1001234567890", "chat id, напр. -1001234567890", "chat id, e.g. -1001234567890"], ["Додати групу", "Добавить группу", "Add group"], ["Групу додано", "Группа добавлена", "Group added"],
    ["Тестове повідомлення надіслано — перевірте групу", "Тестовое сообщение отправлено — проверьте группу", "Test message sent — check the group"],
    ["Співробітники", "Сотрудники", "Staff"], ["Хто", "Кто", "Who"], ["Роль", "Роль", "Role"], ["Останній вхід", "Последний вход", "Last sign-in"], ["Вхід", "Вход", "Sign-in"], ["ще не входив", "ещё не входил", "never signed in"], ["Новий пароль", "Новый пароль", "New password"],
    ["Вимкнути", "Выключить", "Disable"], ["Увімкнути", "Включить", "Enable"], ["Логін (латиницею)", "Логин (латиницей)", "Login (Latin letters)"], ["Пароль (від 10 символів)", "Пароль (от 10 символов)", "Password (10+ characters)"], ["Додати співробітника", "Добавить сотрудника", "Add staff member"],
    ["Власник входить без логіна — паролем ADMIN_API_TOKEN. Менеджер: замовлення, діалоги, клієнти, товари. Перегляд: лише читання", "Владелец входит без логина — паролем ADMIN_API_TOKEN. Менеджер: заказы, диалоги, клиенты, товары. Просмотр: только чтение", "The owner signs in without a login using ADMIN_API_TOKEN. Manager: orders, dialogs, customers, products. Viewer: read-only"],
    ["Роль змінено", "Роль изменена", "Role changed"], ["Доступ увімкнено", "Доступ включён", "Access enabled"], ["Доступ вимкнено — сесії завершено", "Доступ выключен — сессии завершены", "Access disabled — sessions ended"],
    ["Пароль змінено, старі сесії завершено", "Пароль изменён, старые сессии завершены", "Password changed, old sessions ended"], ["Новий пароль (від 10 символів):", "Новый пароль (от 10 символов):", "New password (10+ characters):"],
    ["Додано: {}. Передайте логін і пароль співробітнику", "Добавлено: {}. Передайте логин и пароль сотруднику", "Added: {}. Give the login and password to the staff member"],
    ["Також із змінних сервера (ORDER_NOTIFY_CHAT_IDS):", "Также из переменных сервера (ORDER_NOTIFY_CHAT_IDS):", "Also from server variables (ORDER_NOTIFY_CHAT_IDS):"], ["— отримують усе", "— получают всё", "— receive everything"],
    // Картки інтеграцій (тексти з сервера)
    ["не підключено", "не подключено", "not connected"], ["токен задано", "токен задан", "token set"], ["відключено", "отключено", "disconnected"], ["не підключено (демо-дані)", "не подключено (демо-данные)", "not connected (demo data)"],
    ["тестовий режим (без ключа)", "тестовый режим (без ключа)", "test mode (no key)"], ["ключ і відправник задані", "ключ и отправитель заданы", "key and sender set"], ["ключ задано, відправника ні", "ключ задан, отправителя нет", "key set, no sender"],
    ["жодна група не отримує сповіщень", "ни одна группа не получает уведомлений", "no group receives notifications"], ["{} груп отримують сповіщення", "{} групп получают уведомления", "{} groups receive notifications"], ["{} група отримує сповіщення", "{} группа получает уведомления", "{} group receives notifications"], ["{} групи отримують сповіщення", "{} группы получают уведомления", "{} groups receive notifications"],
    ["сторінка {}", "страница {}", "page {}"], ["акаунт {}", "аккаунт {}", "account {}"], ["привʼязаний до сторінки (знайдеться сам)", "привязан к странице (найдётся сам)", "linked to the page (detected automatically)"],
    ["Вставте токен бота з @BotFather", "Вставьте токен бота из @BotFather", "Paste the bot token from @BotFather"], ["Бот запускається…", "Бот запускается…", "Bot is starting…"],
    ["TG_BOT_DISABLED=true — бот не приймає повідомлень, лише надсилає сповіщення", "TG_BOT_DISABLED=true — бот не принимает сообщения, только отправляет уведомления", "TG_BOT_DISABLED=true — the bot doesn't receive messages, it only sends notifications"],
    ["Натисніть «Підключити через Facebook» або вставте токен сторінки", "Нажмите «Подключить через Facebook» или вставьте токен страницы", "Click «Connect with Facebook» or paste a page token"],
    ["Вкажіть App ID і App Secret застосунку Meta, потім «Підключити через Facebook»", "Укажите App ID и App Secret приложения Meta, затем «Подключить через Facebook»", "Enter the Meta app's App ID and App Secret, then «Connect with Facebook»"],
    ["Без App Secret сервер не приймає вебхук (повідомлення з Direct/Messenger)", "Без App Secret сервер не принимает вебхук (сообщения из Direct/Messenger)", "Without the App Secret the server rejects the webhook (Direct/Messenger messages)"], ["Немає Verify token для вебхука", "Нет Verify token для вебхука", "No verify token for the webhook"],
    ["Instagram підключається разом зі сторінкою Facebook", "Instagram подключается вместе со страницей Facebook", "Instagram is connected together with the Facebook page"], ["Увімкніть, обравши сторінку з Instagram", "Включите, выбрав страницу с Instagram", "Enable it by choosing a page with Instagram"],
    ["Оберіть рекламний акаунт після входу через Facebook або вкажіть його номер", "Выберите рекламный аккаунт после входа через Facebook или укажите его номер", "Choose an ad account after signing in with Facebook or enter its number"], ["Немає токена з правом ads_read", "Нет токена с правом ads_read", "No token with the ads_read permission"],
    ["Ключ: особистий кабінет НП → Налаштування → Безпека → API-ключ", "Ключ: личный кабинет НП → Настройки → Безопасность → API-ключ", "Key: NP account → Settings → Security → API key"],
    ["Оберіть відправника, місто й відділення — без них ТТН не створюються", "Выберите отправителя, город и отделение — без них ТТН не создаются", "Choose the sender, city and branch — waybills can't be created without them"],
    ["Ключ Claude: console.anthropic.com → API Keys", "Ключ Claude: console.anthropic.com → API Keys", "Claude key: console.anthropic.com → API Keys"], ["Ключ OpenAI: platform.openai.com → API keys", "Ключ OpenAI: platform.openai.com → API keys", "OpenAI key: platform.openai.com → API keys"],
    ["ШІ-асистент не підключений (CRM → Налаштування → ШІ) — на всі повідомлення відповідає менеджер", "ИИ-ассистент не подключён (CRM → Настройки → ИИ) — на все сообщения отвечает менеджер", "The AI assistant is not connected (CRM → Settings → AI) — staff answer every message"],
    ["Задайте PUBLIC_URL сервера (https://…) — його вписують у site-config.js сайту", "Задайте PUBLIC_URL сервера (https://…) — его вписывают в site-config.js сайта", "Set the server's PUBLIC_URL (https://…) — it goes into the site's site-config.js"],
    ["Додайте бота в групу й увімкніть її нижче, у «Telegram-групи»", "Добавьте бота в группу и включите её ниже, в «Telegram-группы»", "Add the bot to a group and enable it below under «Telegram groups»"], ["Токен не задано", "Токен не задан", "Token not set"],
    ["Ключ не задано — ШІ не відповідає, повідомлення йдуть менеджерам", "Ключ не задан — ИИ не отвечает, сообщения идут менеджерам", "No key — AI doesn't reply, messages go to staff"], ["Ключ не задано — працює тестовий режим (ТТН не створюються)", "Ключ не задан — работает тестовый режим (ТТН не создаются)", "No key — test mode (no waybills are created)"],
    ["Ключ працює, модель {}", "Ключ работает, модель {}", "Key works, model {}"], ["Ключ працює. Відправник: {}", "Ключ работает. Отправитель: {}", "Key works. Sender: {}"], ["Ключ працює (відправників: {}). Оберіть відправника", "Ключ работает (отправителей: {}). Выберите отправителя", "Key works ({} senders). Choose a sender"],
    ["@{} відповідає", "@{} отвечает", "@{} responds"], ["@{} відповідає, бот працює", "@{} отвечает, бот работает", "@{} responds, bot running"], ["Групи перевіряються кнопкою «Тест» у списку нижче", "Группы проверяются кнопкой «Тест» в списке ниже", "Groups are tested with the «Test» button in the list below"],
    ["Сайт надсилає замовлення на цей сервер", "Сайт отправляет заказы на этот сервер", "The site sends orders to this server"], ["Пробне замовлення пройшло перевірку (нічого не збережено)", "Пробный заказ прошёл проверку (ничего не сохранено)", "Test order passed validation (nothing saved)"],
    ["Сайт відповів {} на site-config.js", "Сайт ответил {} на site-config.js", "The site answered {} for site-config.js"],
    // «Схема» (тексти з сервера)
    ["{} на сайті зараз", "{} на сайте сейчас", "{} on the site now"], ["працює {} хв", "работает {} мин", "up {} min"], ["база відповідає", "база отвечает", "database responds"], ["база не відповідає", "база не отвечает", "database not responding"],
    ["кеш і черги працюють", "кэш и очереди работают", "cache and queues OK"], ["Redis не відповідає", "Redis не отвечает", "Redis not responding"], ["вимкнено", "выключено", "off"], ["ніхто не онлайн", "никого нет онлайн", "nobody online"], ["онлайн: {}", "онлайн: {}", "online: {}"],
    ["Ключ є, але ШІ вимкнено в налаштуваннях", "Ключ есть, но ИИ выключен в настройках", "Key is set, but AI is off in settings"], ["повністю сам · у черзі {}, чекають {}", "полностью сам · в очереди {}, ждут {}", "fully automatic · {} queued, {} waiting"],
    ["з підтвердженням · у черзі {}, чекають {}", "с подтверждением · в очереди {}, ждут {}", "with approval · {} queued, {} waiting"], ["Відключено", "Отключено", "Disconnected"], ["Повернено змінні сервера", "Возвращены переменные сервера", "Back to server variables"],
    // Маркетинг
    ["📈 Реклама", "📈 Реклама", "📈 Ads"], ["🔗 Сторінки", "🔗 Страницы", "🔗 Pages"], ["🤖 Автопілот", "🤖 Автопилот", "🤖 Autopilot"], ["Реклама", "Реклама", "Ads"], ["Сторінки", "Страницы", "Pages"], ["Автопілот", "Автопилот", "Autopilot"],
    ["Сьогодні", "Сегодня", "Today"], ["7 днів", "7 дней", "7 days"], ["30 днів", "30 дней", "30 days"], ["Кампанія", "Кампания", "Campaign"], ["Кампанії", "Кампании", "Campaigns"], ["Кампаній немає", "Кампаний нет", "No campaigns"], ["Бюджет/день", "Бюджет/день", "Budget/day"], ["Бюджет", "Бюджет", "Budget"],
    ["Витрачено", "Потрачено", "Spent"], ["витрачено", "потрачено", "spent"], ["Кліки", "Клики", "Clicks"], ["кліки", "клики", "clicks"], ["покази", "показы", "impressions"], ["охоплення", "охват", "reach"], ["ціна кліку", "цена клика", "cost per click"], ["Результати", "Результаты", "Results"],
    ["Активна", "Активна", "Active"], ["На паузі", "На паузе", "Paused"], ["⏸ Пауза", "⏸ Пауза", "⏸ Pause"], ["▶︎ Увімкнути", "▶︎ Включить", "▶︎ Enable"], ["Кампанію поставлено на паузу", "Кампания поставлена на паузу", "Campaign paused"], ["Кампанію увімкнено", "Кампания включена", "Campaign enabled"],
    ["Поставити кампанію на паузу? Реклама перестане показуватись", "Поставить кампанию на паузу? Реклама перестанет показываться", "Pause the campaign? The ads will stop showing"], ["Завантажую дані реклами…", "Загружаю данные рекламы…", "Loading ad data…"], ["Рекламний акаунт", "Рекламный аккаунт", "Ad account"], ["Акаунт", "Аккаунт", "Account"],
    ["Результати — листування в Direct/Messenger, заявки й покупки, які рахує Meta. Паузу ставить лише власник", "Результаты — переписки в Direct/Messenger, заявки и покупки, которые считает Meta. Паузу ставит только владелец", "Results are Direct/Messenger chats, leads and purchases counted by Meta. Only the owner can pause"],
    ["CTR — клікають з показів", "CTR — кликают из показов", "CTR — clicks per impression"], ["реклама на 1 замовлення", "реклама на 1 заказ", "ad spend per order"], ["замовлень з Instagram / Facebook", "заказов из Instagram / Facebook", "orders from Instagram / Facebook"], ["переписок у Direct", "переписок в Direct", "Direct chats"],
    ["повідомлень і заявок", "сообщений и заявок", "messages and leads"], ["виручки", "выручки", "revenue"], ["демо-дані", "демо-данные", "demo data"], ["демо", "демо", "demo"], ["оновлюються раз на 10 хв", "обновляются раз в 10 мин", "refreshed every 10 min"], ["підписників", "подписчиков", "followers"], ["Підписників", "Подписчиков", "Followers"], ["Публікацій", "Публикаций", "Posts"],
    ["Facebook-сторінка", "Facebook-страница", "Facebook Page"], ["Meta не віддала дані", "Meta не отдала данные", "Meta returned no data"], ["Токен сторінки Meta ще не задано — показано приклад. Після підключення тут будуть ваші сторінки", "Токен страницы Meta ещё не задан — показан пример. После подключения здесь будут ваши страницы", "No Meta page token yet — showing an example. Your pages will appear here once connected"],
    ["рекламний акаунт ще не підключено. Задайте META_AD_ACCOUNT_ID і токен з правом ads_read — і тут будуть ваші справжні цифри", "рекламный аккаунт ещё не подключён. Задайте META_AD_ACCOUNT_ID и токен с правом ads_read — и здесь будут ваши настоящие цифры", "no ad account connected yet. Set META_AD_ACCOUNT_ID and a token with ads_read to see your real numbers"],
    ["Черга", "Очередь", "Queue"], ["Режим", "Режим", "Mode"], ["Повністю сам", "Полностью сам", "Fully automatic"], ["З підтвердженням", "С подтверждением", "With approval"], ["Постів на тиждень", "Постов в неделю", "Posts per week"], ["Сторіс на день", "Сторис в день", "Stories per day"],
    ["Публікувати з … до …", "Публиковать с … до …", "Publish from … to …"], ["Вказівки для ШІ: тон, акції, про що писати", "Указания для ИИ: тон, акции, о чём писать", "Instructions for the AI: tone, promotions, topics"], ["Напр.: до неділі −10% на Quencher 40oz", "Напр.: до воскресенья −10% на Quencher 40oz", "E.g.: −10% on Quencher 40oz until Sunday"],
    ["Автопілот увімкнено — сам готує сторіс і пости на 2 дні вперед", "Автопилот включён — сам готовит сторис и посты на 2 дня вперёд", "Autopilot is on — it prepares stories and posts 2 days ahead"], ["Згенерувати зараз", "Сгенерировать сейчас", "Generate now"], ["Готую…", "Готовлю…", "Preparing…"], ["Готово — дивіться в черзі", "Готово — смотрите в очереди", "Done — see the queue"],
    ["Черга порожня. Увімкніть автопілот або натисніть «Згенерувати зараз»", "Очередь пуста. Включите автопилот или нажмите «Сгенерировать сейчас»", "The queue is empty. Turn on the autopilot or click «Generate now»"], ["Ще нічого не опубліковано", "Ещё ничего не опубликовано", "Nothing published yet"],
    ["Сторіс", "Сторис", "Story"], ["Пост", "Пост", "Post"], ["📱 Сторіс", "📱 Сторис", "📱 Story"], ["🖼 Пост", "🖼 Пост", "🖼 Post"], ["Заплановано", "Запланировано", "Scheduled"], ["Чекає підтвердження", "Ждёт подтверждения", "Awaiting approval"], ["Публікується", "Публикуется", "Publishing"], ["Опубліковано", "Опубликовано", "Published"],
    ["Пропущено", "Пропущено", "Skipped"], ["Пропустити", "Пропустить", "Skip"], ["✅ Підтвердити", "✅ Подтвердить", "✅ Approve"], ["Підтверджено", "Подтверждено", "Approved"], ["🔄 Інший варіант", "🔄 Другой вариант", "🔄 Another version"], ["Новий варіант готовий", "Новый вариант готов", "New version ready"], ["🚀 Зараз", "🚀 Сейчас", "🚀 Now"], ["🕒 Час", "🕒 Время", "🕒 Time"],
    ["Час змінено", "Время изменено", "Time changed"], ["Коли опублікувати? Формат: РРРР-ММ-ДД ГГ:ХХ", "Когда опубликовать? Формат: ГГГГ-ММ-ДД ЧЧ:ММ", "When to publish? Format: YYYY-MM-DD HH:MM"], ["Не зрозумів дату", "Не понял дату", "Couldn't parse the date"], ["Видалити цю публікацію?", "Удалить эту публикацию?", "Delete this post?"], ["Видалено", "Удалено", "Deleted"],
    ["Публікую…", "Публикую…", "Publishing…"], ["Не вдалося — спробуємо ще раз автоматично", "Не удалось — попробуем ещё раз автоматически", "Failed — will retry automatically"], ["Оберіть хоча б одну мережу", "Выберите хотя бы одну сеть", "Choose at least one network"], ["тексти пише ШІ", "тексты пишет ИИ", "AI writes the texts"], ["тексти за шаблоном", "тексты по шаблону", "template texts"],
    ["тестовий режим: публікація лише в CRM", "тестовый режим: публикация только в CRM", "test mode: published in the CRM only"], ["публікує в Instagram / Facebook", "публикует в Instagram / Facebook", "publishes to Instagram / Facebook"], ["опубліковано сьогодні", "опубликовано сегодня", "published today"], ["заплановано", "запланировано", "scheduled"], ["чекають підтвердження", "ждут подтверждения", "awaiting approval"],
    ["Сторіс 1080×1920, пост 1080×1350. Кнопки ✅ / 🔄 / ❌ приходять у Telegram-групи з галочкою «Контент»", "Сторис 1080×1920, пост 1080×1350. Кнопки ✅ / 🔄 / ❌ приходят в Telegram-группы с галочкой «Контент»", "Story 1080×1920, post 1080×1350. ✅ / 🔄 / ❌ buttons go to Telegram groups with «Content» ticked"],
    ["Відкрити «Маркетинг» →", "Открыть «Маркетинг» →", "Open «Marketing» →"], ["Відкрити ↗", "Открыть ↗", "Open ↗"], ["Оновлено", "Обновлено", "Updated"], ["⟳ Перевірити зараз", "⟳ Проверить сейчас", "⟳ Check now"], ["Перевіряю підключення…", "Проверяю подключение…", "Checking the connection…"], ["Є проблеми", "Есть проблемы", "Issues found"],
    // Складені фрази (знайдені перевіркою в браузері)
    ["{} шт · {}", "{} шт · {}", "{} pcs · {}"], ["{} · джерело: {}", "{} · источник: {}", "{} · source: {}"], ["{} розмова в Direct", "{} переписка в Direct", "{} Direct chat"], ["{} розмови в Direct", "{} переписки в Direct", "{} Direct chats"], ["{} розмов у Direct", "{} переписок в Direct", "{} Direct chats"],
    ["{} замовл. · отримано на {}", "{} зак. · получено на {}", "{} orders · {} received"], ["{} виручки", "{} выручки", "{} revenue"], ["{}: {} замовл., {}", "{}: {} зак., {}", "{}: {} orders, {}"],
    ["демо · дані на {} (оновлюються раз на 10 хв)", "демо · данные на {} (обновляются раз в 10 мин)", "demo · data as of {} (refreshed every 10 min)"], ["дані на {} (оновлюються раз на 10 хв)", "данные на {} (обновляются раз в 10 мин)", "data as of {} (refreshed every 10 min)"],
    ["тексти за шаблоном (ШІ не підключено)", "тексты по шаблону (ИИ не подключён)", "template texts (AI not connected)"], ["тестовий режим: публікація лише в CRM (немає токена сторінки)", "тестовый режим: публикация только в CRM (нет токена страницы)", "test mode: published in the CRM only (no page token)"],
    // Режими Telegram-чатів і «Спостереження»
    ["Як додати групу: додайте бота в групу → вона з'явиться тут у режимі «Вимкнено»; оберіть «Активний» і галочки. Або адмін пише в групі", "Как добавить группу: добавьте бота в группу → она появится здесь в режиме «Выключено»; выберите «Активный» и галочки. Или админ пишет в группе", "To add a group: add the bot to it → it appears here as «Off»; choose «Active» and tick the boxes. Or an admin sends"],
    ["Або вкажіть chat id вручну", "Или укажите chat id вручную", "in the group. Or enter the chat id manually"],
    ["Режими: «Активний» — сповіщення й відповіді бота; «Спостереження» — бот лише читає й зберігає повідомлення, нічого не пише; «Вимкнено» — бот мовчить. Щоб бот бачив усі повідомлення групи (а не лише команди), зробіть його адміністратором групи", "Режимы: «Активный» — уведомления и ответы бота; «Наблюдение» — бот только читает и сохраняет сообщения, ничего не пишет; «Выключено» — бот молчит. Чтобы бот видел все сообщения группы (а не только команды), сделайте его администратором группы", "Modes: «Active» — notifications and bot replies; «Observe» — the bot only reads and stores messages, never writes; «Off» — the bot stays silent. For the bot to see every group message (not only commands), make it a group admin"],
    ["Активний", "Активный", "Active"], ["Спостереження", "Наблюдение", "Observe"], ["Переглянути повідомлення", "Посмотреть сообщения", "View messages"], ["Переглянути повідомлення ({})", "Посмотреть сообщения ({})", "View messages ({})"],
    ["Повідомлення", "Сообщения", "Messages"], ["Бот лише читає цей чат і нічого туди не пише. Найновіші — зверху", "Бот только читает этот чат и ничего туда не пишет. Новые — сверху", "The bot only reads this chat and never writes there. Newest first"],
    ["Повідомлень ще немає. Якщо це група і бот не адміністратор, він бачить лише команди — зробіть його адміністратором", "Сообщений пока нет. Если это группа и бот не администратор, он видит только команды — сделайте его администратором", "No messages yet. If this is a group and the bot is not an admin, it only sees commands — make it an admin"],
    ["(без тексту)", "(без текста)", "(no text)"], ["редаговано", "отредактировано", "edited"], ["пост", "пост", "post"], ["пост, редаговано", "пост, отредактировано", "post, edited"], ["фото", "фото", "photo"], ["Ще", "Ещё", "More"],
    ["Бот зможе писати в цей чат (сповіщення, відповіді на команди). Увімкнути?", "Бот сможет писать в этот чат (уведомления, ответы на команды). Включить?", "The bot will be able to write to this chat (notifications, command replies). Turn on?"], ["Режим змінено", "Режим изменён", "Mode changed"],
    ["Чат у режимі «Спостереження»: бот сюди нічого не пише", "Чат в режиме «Наблюдение»: бот сюда ничего не пишет", "The chat is in «Observe» mode: the bot never writes here"],
    ["Чат вимкнено (режим «Вимкнено»): увімкніть «Активний», щоб надсилати", "Чат выключен (режим «Выключено»): включите «Активный», чтобы отправлять", "The chat is off («Off» mode): switch to «Active» to send"],
    ["Як додати групу: додайте бота в групу → вона з'явиться тут, увімкніть галочки. Або адмін пише в групі", "Как добавить группу: добавьте бота в группу → она появится здесь, включите галочки. Или админ пишет в группе", "To add a group: add the bot to it → it appears here, tick the boxes. Or an admin sends"],
    ["Або вкажіть chat id вручну (бот підкаже його командою", "Или укажите chat id вручную (бот подскажет его командой", "in the group. Or enter the chat id manually (the bot shows it with"],
    ["Напр.: до неділі −10% на Quencher 40oz; більше про IceFlow; без слова «дешево»", "Напр.: до воскресенья −10% на Quencher 40oz; больше про IceFlow; без слова «дёшево»", "E.g.: −10% on Quencher 40oz until Sunday; more about IceFlow; never say «cheap»"],
    ["Демо-акаунт (підключіть свій)", "Демо-аккаунт (подключите свой)", "Demo account (connect yours)"], ["Акаунт не підключено — показуються демо-дані", "Аккаунт не подключён — показаны демо-данные", "No account connected — showing demo data"], ["Токен сторінки не задано", "Токен страницы не задан", "No page token"], ["Не підключено", "Не подключено", "Not connected"],
    ["Демо: задайте META_PAGE_ACCESS_TOKEN і META_PAGE_ID на сервері", "Демо: подключите страницу в Настройках → Интеграции", "Demo: connect a page in Settings → Integrations"], ["Демо: підключіть сторінку в Налаштуваннях → Інтеграції", "Демо: подключите страницу в Настройках → Интеграции", "Demo: connect a page in Settings → Integrations"], ["Задайте META_AD_ACCOUNT_ID (номер з Ads Manager) і токен з ads_read", "Подключите рекламный аккаунт в Настройках → Интеграции", "Connect an ad account in Settings → Integrations"], ["Підключіть рекламний акаунт у Налаштуваннях → Інтеграції", "Подключите рекламный аккаунт в Настройках → Интеграции", "Connect an ad account in Settings → Integrations"],
    ["ШІ візьме товар (акції й хіти — першими), напише текст і зробить картинку. Публікація чекатиме вашого підтвердження", "ИИ возьмёт товар (акции и хиты — первыми), напишет текст и сделает картинку. Публикация будет ждать вашего подтверждения", "The AI picks a product (deals and bestsellers first), writes the text and makes the image. Publishing waits for your approval"],
    ["ШІ-асистент вимкнений (на сервері не задано ANTHROPIC_API_KEY) — на всі повідомлення відповідає менеджер", "ИИ-ассистент выключен (на сервере не задан ANTHROPIC_API_KEY) — на все сообщения отвечает менеджер", "The AI assistant is off (no ANTHROPIC_API_KEY) — staff answer every message"],
    ["Автоматично (акції й хіти)", "Автоматически (акции и хиты)", "Automatic (deals and bestsellers)"], ["Артикул (як на сайті)", "Артикул (как на сайте)", "SKU (as on the site)"], ["Вимкнено", "Выключено", "Off"], ["Увімкнено", "Включено", "On"], ["Доставка {}", "Доставка {}", "Shipping {}"],
    ["З підтвердженням (кнопки в Telegram і тут)", "С подтверждением (кнопки в Telegram и здесь)", "With approval (buttons in Telegram and here)"], ["Залишок, шт (порожньо — облік не ведеться)", "Остаток, шт (пусто — учёт не ведётся)", "Stock, pcs (empty — not tracked)"], ["Комісія наложки {}", "Комиссия наложки {}", "COD fee {}"],
    ["Куди", "Куда", "To"], ["Кур'єр", "Курьер", "Courier"], ["Накладений платіж ({})", "Наложенный платёж ({})", "Cash on delivery ({})"], ["Передоплата ({})", "Предоплата ({})", "Prepayment ({})"], ["{} → {}", "{} → {}", "{} → {}"], ["Об'єм", "Объём", "Volume"], ["Отримано на", "Получено на", "Received at"],
    ["Показувати (ШІ пропонує, можна додати в замовлення)", "Показывать (ИИ предлагает, можно добавить в заказ)", "Visible (AI offers it, can be added to orders)"], ["Разом {}", "Итого {}", "Total {}"], ["Стара (закреслена) ціна, ₴", "Старая (зачёркнутая) цена, ₴", "Old (struck-through) price, ₴"],
    ["Сторіс 1080×1920, пост 1080×1350. Кнопки ✅ / 🔄 / ❌ приходять у Telegram-групи з галочкою «Контент» (якщо таких немає — адмінам в особисті; у Posta — ніколи)", "Сторис 1080×1920, пост 1080×1350. Кнопки ✅ / 🔄 / ❌ приходят в Telegram-группы с галочкой «Контент» (если таких нет — админам в личку; в Posta — никогда)", "Story 1080×1920, post 1080×1350. ✅ / 🔄 / ❌ buttons go to Telegram groups with «Content» ticked (if none — to admins privately; never to Posta)"],
    ["Фото (URL або шлях на сайті, напр. img/q40-ash-front.webp)", "Фото (URL или путь на сайте, напр. img/q40-ash-front.webp)", "Photo (URL or site path, e.g. img/q40-ash-front.webp)"], ["Це", "Это", "This"], ["Чекаємо клієнта", "Ждём клиента", "Waiting for customer"],
    ["Черга порожня. Увімкніть автопілот або натисніть «+ Сторіс»", "Очередь пуста. Включите автопилот или нажмите «+ Сторис»", "The queue is empty. Turn on the autopilot or click «+ Story»"], ["+ Сторіс", "+ Сторис", "+ Story"], ["+ Пост", "+ Пост", "+ Post"],
    ["Що підключено до CRM і чи все працює. Зелене — гаразд, червоне — підказка, що зробити", "Что подключено к CRM и всё ли работает. Зелёное — в порядке, красное — подсказка, что сделать", "What's connected to the CRM and whether it works. Green is fine, red tells you what to do"],
    ["автопілот · {}", "автопилот · {}", "autopilot · {}"], ["з підтвердженням", "с подтверждением", "with approval"], ["повністю сам", "полностью сам", "fully automatic"], ["замовлень: {}", "заказов: {}", "orders: {}"], ["окупність ×{}", "окупаемость ×{}", "ROAS ×{}"], ["охоплення {}", "охват {}", "reach {}"], ["публікацій", "публикаций", "posts"],
    ["Каталог", "Каталог", "Catalogue"], ["Нова Пошта", "Новая Почта", "Nova Poshta"], ["Сайт", "Сайт", "Website"], ["Інтеграції", "Интеграции", "Integrations"], ["Термокухлі", "Термокружки", "Tumblers"],
    // Етап 8: Threads — авто-відповіді, «потрібен менеджер», пости за посиланням
    ["потрібен менеджер", "нужен менеджер", "needs a manager"], ["ШІ (авто)", "ИИ (авто)", "AI (auto)"], ["🤖 ШІ (авто)", "🤖 ИИ (авто)", "🤖 AI (auto)"],
    ["🤖 Авто-відповіді під нашими постами", "🤖 Автоответы под нашими постами", "🤖 Auto-replies under our posts"],
    ["ШІ сам відповідає на коментарі під нашими постами (у «Діалогах» — «ШІ (авто)»)", "ИИ сам отвечает на комментарии под нашими постами (в «Диалогах» — «ИИ (авто)»)", "AI replies to comments under our posts by itself (shown as “AI (auto)” in Dialogs)"],
    ["ШІ пропонує · авто — за правилами", "ИИ предлагает · авто — по правилам", "AI suggests · auto — by the rules"],
    ["🔗 Додати пост", "🔗 Добавить пост", "🔗 Add a post"], ["Посилання на пост", "Ссылка на пост", "Post link"], ["👁 Показати пост", "👁 Показать пост", "👁 Show the post"],
    ["Текст поста (скопіюйте з Threads)", "Текст поста (скопируйте из Threads)", "Post text (copy it from Threads)"],
    ["Круті коментарі під постом (кожен — окремим абзацом; необов'язково)", "Крутые комментарии под постом (каждый — отдельным абзацем; необязательно)", "Strong replies under the post (one per paragraph; optional)"],
    ["Додати й підготувати коментарі", "Добавить и подготовить комментарии", "Add and draft comments"],
    ["📋 Скопіювати + відкрити пост", "📋 Скопировать + открыть пост", "📋 Copy + open the post"], ["🚀 Відправити", "🚀 Отправить", "🚀 Send"],
    ["🧠 Додати", "🧠 Добавить", "🧠 Add"], ["Крутий коментар під цим постом — вивчу прийом", "Крутой комментарий под этим постом — изучу приём", "A strong reply under this post — I'll learn the technique"],
    ["Зберегти текст і підготувати коментарі", "Сохранить текст и подготовить комментарии", "Save the text and draft comments"],
    ["Чекає текст поста", "Ждёт текст поста", "Waiting for the post text"], ["Є варіанти", "Есть варианты", "Drafts ready"], ["Використано", "Использовано", "Used"], ["Не коментуємо", "Не комментируем", "Not commenting"],
    ["Пости", "Посты", "Posts"], ["Ще нічого не додано", "Ещё ничего не добавлено", "Nothing added yet"], ["використано", "использовано", "used"],
    ["Threads не підключено — «Відправити» недоступне, але копіювати можна", "Threads не подключён — «Отправить» недоступно, но копировать можно", "Threads is not connected — “Send” is unavailable, but you can copy"],    // Етап 9: команда, склад, інвентаризація, аналітика
    ["Аналітика", "Аналитика", "Analytics"], ["Команда", "Команда", "Team"], ["📋 Каталог", "📋 Каталог", "📋 Catalogue"], ["📦 Склад", "📦 Склад", "📦 Stock"], ["🧮 Інвентаризація", "🧮 Инвентаризация", "🧮 Stocktake"],
    ["Сесії", "Сессии", "Sessions"], ["Завершити всі сесії", "Завершить все сессии", "End all sessions"], ["Завершити", "Завершить", "End"], ["Розблокувати", "Разблокировать", "Unlock"], ["Перейменувати", "Переименовать", "Rename"],
    ["заблоковано до {}", "заблокирован до {}", "locked until {}"], ["Сесії: {}", "Сессии: {}", "Sessions: {}"], ["Активних сесій немає", "Активных сессий нет", "No active sessions"], ["Вхід", "Вход", "Signed in"], ["Остання активність", "Последняя активность", "Last activity"], ["Пристрій", "Устройство", "Device"],
    ["Сесію завершено", "Сессия завершена", "Session ended"], ["Вхід розблоковано", "Вход разблокирован", "Sign-in unlocked"], ["Ім'я змінено", "Имя изменено", "Name changed"], ["Сесій завершено: {}", "Сессий завершено: {}", "Sessions ended: {}"],
    ["Нове ім'я співробітника:", "Новое имя сотрудника:", "New staff member name:"], ["Завершити всі сесії цього співробітника? Йому доведеться увійти знову.", "Завершить все сессии этого сотрудника? Ему придётся войти снова.", "End all of this person's sessions? They will have to sign in again."],
    ["Власник входить без логіна — паролем ADMIN_API_TOKEN. Менеджер: замовлення, діалоги, клієнти, склад товарів, підтвердження контенту; без налаштувань, інтеграцій, витрат на рекламу й аналітики. Перегляд: лише читання.", "Владелец входит без логина — паролем ADMIN_API_TOKEN. Менеджер: заказы, диалоги, клиенты, склад товаров, подтверждение контента; без настроек, интеграций, расходов на рекламу и аналитики. Просмотр: только чтение.", "The owner signs in without a login, using ADMIN_API_TOKEN. Manager: orders, dialogs, customers, stock and content approvals; no settings, integrations, ad spend or analytics. Viewer: read-only."],
    ["Кожен менеджер входить своїм логіном і паролем; у журналі замовлень і в «Діалогах» видно його ім'я. Після кількох невдалих спроб вхід блокується на деякий час. «Вимкнути» або новий пароль одразу завершують усі сесії.", "Каждый менеджер входит своим логином и паролем; в журнале заказов и в «Диалогах» видно его имя. После нескольких неудачных попыток вход блокируется на время. «Отключить» или новый пароль сразу завершают все сессии.", "Each manager signs in with their own login and password; their name shows in the order log and in Dialogs. After several failed attempts sign-in is locked for a while. Disabling or a new password ends all sessions at once."],
    ["Причина зміни залишку (для журналу складу):", "Причина изменения остатка (для журнала склада):", "Reason for the stock change (for the stock log):"], ["Перерахунок", "Пересчёт", "Recount"],
    ["Менеджер змінює лише залишок і «В наявності». Ціни, назви й видимість — власник.", "Менеджер меняет только остаток и «В наличии». Цены, названия и видимость — владелец.", "Managers change only stock and “In stock”. Prices, names and visibility are for the owner."],
    ["Мало", "Мало", "Low"], ["Дозамовити", "Дозаказать", "Reorder"], ["Без обліку", "Без учёта", "Untracked"], ["Журнал руху", "Журнал движения", "Stock log"], ["Журнал руху складу", "Журнал движения склада", "Stock movement log"],
    ["шт на складі", "шт на складе", "units in stock"], ["у резерві під замовлення", "в резерве под заказы", "reserved for orders"], ["вартість складу", "стоимость склада", "stock value"], ["мало на складі", "мало на складе", "low stock"], ["варто дозамовити", "стоит дозаказать", "worth reordering"],
    ["На складі", "На складе", "In stock"], ["Резерв", "Резерв", "Reserved"], ["Вільно", "Свободно", "Available"], ["Поріг «мало»", "Порог «мало»", "Low threshold"], ["Продано за 30 дн", "Продано за 30 дн", "Sold in 30 days"], ["Вистачить на", "Хватит на", "Lasts"],
    ["{} дн", "{} дн", "{} days"], ["~{} шт", "~{} шт", "~{} pcs"], ["мало", "мало", "low"], ["облік не ведеться", "учёт не ведётся", "untracked"], ["± Залишок", "± Остаток", "± Stock"], ["Історія", "История", "History"],
    ["Вільно = на складі − резерв. Нове замовлення резервує товар, скасування знімає резерв, відправка (ТТН) списує, «Повернення» повертає на склад. «Дозамовити» — запас на 30 днів продажів + 7 днів на поставку. Поріг «мало» — сповіщення адмінам в особисті.", "Свободно = на складе − резерв. Новый заказ резервирует товар, отмена снимает резерв, отправка (ТТН) списывает, «Возврат» возвращает на склад. «Дозаказать» — запас на 30 дней продаж + 7 дней на поставку. Порог «мало» — уведомление админам в личные.", "Available = in stock − reserved. A new order reserves stock, cancelling releases it, shipping (waybill) writes it off, a return puts it back. “Reorder” covers 30 days of sales + 7 days lead time. The low threshold DMs the admins."],
    ["Склад: {}", "Склад: {}", "Stock: {}"], ["Дія", "Действие", "Action"], ["Додати / списати (±)", "Добавить / списать (±)", "Add / remove (±)"], ["Встановити точний залишок", "Установить точный остаток", "Set exact stock"], ["Не вести облік", "Не вести учёт", "Stop tracking"],
    ["Кількість, шт", "Количество, шт", "Quantity, pcs"], ["Причина (обов'язково)", "Причина (обязательно)", "Reason (required)"], ["Напр.: прихід від постачальника, брак, знайшли на складі", "Напр.: приход от поставщика, брак, нашли на складе", "E.g. supplier delivery, damaged, found in the warehouse"],
    ["Рухів ще не було", "Движений ещё не было", "No movements yet"], ["Коли", "Когда", "When"], ["Що", "Что", "What"], ["Причина", "Причина", "Reason"], ["Хто", "Кто", "Who"], ["Поріг збережено", "Порог сохранён", "Threshold saved"], ["Залишок збережено: {}", "Остаток сохранён: {}", "Stock saved: {}"], ["Вкажіть кількість", "Укажите количество", "Enter a quantity"],
    ["Резерв під замовлення", "Резерв под заказ", "Reserved for order"], ["Знято резерв", "Снят резерв", "Reservation released"], ["Відвантажено", "Отгружено", "Shipped"], ["Повернення на склад", "Возврат на склад", "Returned to stock"], ["Скасовано відправку", "Отправка отменена", "Shipment cancelled"], ["Ручна корекція", "Ручная корректировка", "Manual correction"], ["Інвентаризація", "Инвентаризация", "Stocktake"],
    ["⚠️ Бот не може написати адміну в особисті", "⚠️ Бот не может написать админу в личные", "⚠️ The bot can't DM an admin"], ["Натисніть Start у @{} з акаунта {}", "Нажмите Start в @{} с аккаунта {}", "Press Start in @{} from account {}"],
    ["Поки адмін не натисне Start, сповіщення складу й інвентаризації йому не приходять.", "Пока админ не нажмёт Start, уведомления склада и инвентаризации ему не приходят.", "Until the admin presses Start, stock and stocktake messages can't reach them."],
    ["Відкрита", "Открыта", "Open"], ["Закрита", "Закрыта", "Closed"], ["Скасована", "Отменена", "Cancelled"], ["щомісячна", "ежемесячная", "monthly"], ["вручну", "вручную", "manual"],
    ["Інвентаризація {}", "Инвентаризация {}", "Stocktake {}"], ["Пораховано {} з {}", "Посчитано {} из {}", "Counted {} of {}"], ["У системі", "В системе", "In system"], ["Пораховано", "Посчитано", "Counted"], ["Різниця", "Разница", "Difference"], ["збіг", "совпало", "match"], ["не вівся", "не вёлся", "untracked"],
    ["Закрити й застосувати", "Закрыть и применить", "Close and apply"], ["Почати інвентаризацію", "Начать инвентаризацию", "Start a stocktake"], ["Відкритої інвентаризації немає.", "Открытой инвентаризации нет.", "No open stocktake."], ["Попередні", "Предыдущие", "Previous"], ["Період", "Период", "Period"], ["Підсумок", "Итог", "Summary"],
    ["Щомісяця 1-го о 10:00 (Київ) бот сам надсилає адмінам в особисті список залишків і просить порахувати. Можна почати й зараз.", "Ежемесячно 1-го в 10:00 (Киев) бот сам присылает админам в личные список остатков и просит посчитать. Можно начать и сейчас.", "On the 1st of every month at 10:00 (Kyiv) the bot DMs the admins the stock list and asks for counts. You can also start now."],
    ["Порахуйте, скільки ФІЗИЧНО на складі (разом із відкладеним під замовлення). Можна вносити тут або відповіддю боту в особистих: «q40-cream 5», а потім «готово». Після «Закрити» різниця застосується до залишків із записом у журнал. Непораховані товари не змінюються.", "Посчитайте, сколько ФИЗИЧЕСКИ на складе (вместе с отложенным под заказы). Можно вносить здесь или ответом боту в личных: «q40-cream 5», а потом «готово». После «Закрыть» разница применится к остаткам с записью в журнал. Непосчитанные товары не меняются.", "Count what is PHYSICALLY in stock (including items set aside for orders). Enter it here or reply to the bot in DMs: “q40-cream 5”, then “готово”. Closing applies the difference to stock with a log entry. Uncounted items stay unchanged."],
    ["Щомісячний запит також у групу ПОСТАВКИ", "Ежемесячный запрос также в группу ПОСТАВКИ", "Also post the monthly request to the ПОСТАВКИ group"],
    ["Інвентаризацію відкрито", "Инвентаризация открыта", "Stocktake opened"], ["Закрити інвентаризацію й застосувати різницю до залишків?", "Закрыть инвентаризацию и применить разницу к остаткам?", "Close the stocktake and apply the differences to stock?"], ["Скасувати інвентаризацію? Залишки не зміняться.", "Отменить инвентаризацию? Остатки не изменятся.", "Cancel the stocktake? Stock won't change."],
    ["пораховано", "посчитано", "counted"], ["збіглось", "совпало", "matched"], ["надлишок", "излишек", "surplus"], ["нестача", "недостача", "shortage"], ["різниця", "разница", "difference"], ["Розбіжностей немає.", "Расхождений нет.", "No differences."],
    ["7 днів", "7 дней", "7 days"], ["90 днів", "90 дней", "90 days"], ["Рік", "Год", "Year"], ["замовлень", "заказов", "orders"], ["сума замовлень", "сумма заказов", "order total"], ["середній чек", "средний чек", "average order"], ["штук продано", "штук продано", "units sold"], ["витрати на рекламу", "расходы на рекламу", "ad spend"], ["викуп наложки", "выкуп наложки", "COD buyout"],
    ["Продажі по днях", "Продажи по дням", "Sales by day"], ["За моделлю", "По модели", "By model"], ["За кольором", "По цвету", "By colour"], ["Модель", "Модель", "Model"], ["Колір", "Цвет", "Colour"], ["Замовлень", "Заказов", "Orders"], ["Штук", "Штук", "Units"], ["Виручка", "Выручка", "Revenue"],
    ["Воронка сайту", "Воронка сайта", "Site funnel"], ["Відвідали сайт", "Посетили сайт", "Visited the site"], ["Дивились товар", "Смотрели товар", "Viewed a product"], ["Додали в кошик", "Добавили в корзину", "Added to cart"], ["Почали оформлення", "Начали оформление", "Started checkout"], ["Надіслали замовлення", "Отправили заказ", "Sent an order"], ["{} від попереднього", "{} от предыдущего", "{} of previous step"],
    ["Джерела й реклама", "Источники и реклама", "Sources and ads"], ["Джерело", "Источник", "Source"], ["Сума", "Сумма", "Total"], ["Викуплено", "Выкуплено", "Bought out"], ["Викуп наложки", "Выкуп наложки", "COD buyout"], ["utm_source / кампанія", "utm_source / кампания", "utm_source / campaign"],
    ["Топ товарів", "Топ товаров", "Top products"], ["Застоялись на складі", "Залежались на складе", "Slow movers"], ["Продано", "Продано", "Sold"], ["Заморожено", "Заморожено", "Tied up"], ["Повернення й відмови", "Возвраты и отказы", "Returns and refusals"], ["Коли замовляють (день тижня × година, Київ)", "Когда заказывают (день недели × час, Киев)", "When people order (weekday × hour, Kyiv)"],
    ["Ціни конкурентів", "Цены конкурентов", "Competitor prices"], ["Вносите вручну — що бачили в конкурента (назва, посилання, ціна, дата). Сервер ці сторінки не відкриває й нічого не збирає.", "Вносите вручную — что видели у конкурента (название, ссылка, цена, дата). Сервер эти страницы не открывает и ничего не собирает.", "Enter by hand what you saw at a competitor (name, link, price, date). The server never opens these pages or collects anything."],
    ["Конкурент", "Конкурент", "Competitor"], ["Посилання", "Ссылка", "Link"], ["Їхня ціна, ₴", "Их цена, ₴", "Their price, ₴"], ["Їхня ціна", "Их цена", "Their price"], ["Дата", "Дата", "Date"], ["Наш товар", "Наш товар", "Our product"], ["Ми дорожчі на", "Мы дороже на", "We are pricier by"], ["Нотатка", "Заметка", "Note"], ["Записів ще немає.", "Записей ещё нет.", "No entries yet."], ["Видалити запис?", "Удалить запись?", "Delete the entry?"],
    ["Рахую аналітику…", "Считаю аналитику…", "Crunching analytics…"], ["Завантажую склад…", "Загружаю склад…", "Loading stock…"], ["Завантажую інвентаризацію…", "Загружаю инвентаризацию…", "Loading the stocktake…"], ["Немає даних сайту.", "Нет данных сайта.", "No site data."], ["Продажів за період немає.", "Продаж за период нет.", "No sales in this period."],
    ["Забагато невдалих спроб. Спробуйте через {} хв.", "Слишком много неудачных попыток. Попробуйте через {} мин.", "Too many failed attempts. Try again in {} min."],
    // Етап 10
    ["Реквізити ФОП", "Реквизиты ФОП", "FOP payment details"], ["Зберегти реквізити", "Сохранить реквизиты", "Save payment details"],
    ["Пошук: телефон, ім'я, Instagram", "Поиск: телефон, имя, Instagram", "Search: phone, name, Instagram"], ["Усі сегменти", "Все сегменты", "All segments"], ["Будь-яка причина", "Любая причина", "Any reason"],
    ["Місто", "Город", "City"], ["Колір", "Цвет", "Colour"], ["Лише покупці", "Только покупатели", "Buyers only"], ["⬆︎ Імпорт архіву", "⬆︎ Импорт архива", "⬆︎ Import archive"], ["⬇︎ Аудиторія Meta", "⬇︎ Аудитория Meta", "⬇︎ Meta audience"],
    ["Сегменти", "Сегменты", "Segments"], ["Міста", "Города", "Cities"], ["Кольори", "Цвета", "Colours"], ["Чому не купили", "Почему не купили", "Why they didn't buy"], ["Останній контакт", "Последний контакт", "Last contact"],
    ["потрібен менеджер", "нужен менеджер", "manager needed"], ["🧾 чек отримано — перевірити", "🧾 чек получен — проверить", "🧾 receipt received — check it"], ["✓ Вирішено", "✓ Решено", "✓ Resolved"], ["✓ Чек перевірено", "✓ Чек проверен", "✓ Receipt checked"],
    ["Вставити у відповідь", "Вставить в ответ", "Insert into reply"], ["Медіатека — справжні фото StanSmay", "Медиатека — настоящие фото StanSmay", "Media library — real StanSmay photos"],
    ["для автопілота", "для автопилота", "for autopilot"], ["показувати на сайті", "показывать на сайте", "show on the site"], ["Пост з цим фото", "Пост с этим фото", "Post with this photo"],
    ["Свій текст / фото з медіатеки", "Свой текст / фото из медиатеки", "Own text / library photo"], ["лише текст (Threads)", "только текст (Threads)", "text only (Threads)"],
    ["Перевірити наявність зараз", "Проверить наличие сейчас", "Check stock now"], ["✓ Повідомили", "✓ Сообщили", "✓ Notified"], ["Поки ніхто не чекає.", "Пока никто не ждёт.", "Nobody is waiting yet."],
    ["Стара ціна підтверджена (показувати закресленою)", "Старая цена подтверждена (показывать зачёркнутой)", "Old price confirmed (show crossed out)"], ["підтверджена", "подтверждена", "confirmed"],
    // Етап 11: iOS-оформлення — навігація, «Потрібна дія», аркуші, сегменти.
    ["Склад", "Склад", "Stock"], ["Медіа", "Медиа", "Media"], ["Розділи", "Разделы", "Sections"], ["Мова й оформлення", "Язык и оформление", "Language & appearance"],
    ["власнику — залишити порожнім", "владельцу — оставить пустым", "owner — leave empty"], ["Пошук замовлень", "Поиск заказов", "Search orders"], ["Фільтри", "Фильтры", "Filters"],
    ["Фільтри клієнтів", "Фильтры клиентов", "Customer filters"], ["Пошук клієнтів", "Поиск клиентов", "Search customers"], ["Сегмент", "Сегмент", "Segment"], ["Розділ", "Раздел", "Section"],
    ["Пошук товарів", "Поиск товаров", "Search products"], ["Фільтр", "Фильтр", "Filter"], ["Розділ маркетингу", "Раздел маркетинга", "Marketing section"], ["Пошук діалогів", "Поиск диалогов", "Search dialogs"],
    ["Статус діалогів", "Статус диалогов", "Dialog status"], ["Вкладки", "Вкладки", "Tabs"], ["Деталі", "Детали", "Details"], ["Потрібна дія", "Нужно действие", "Needs action"],
    ["Нові замовлення", "Новые заказы", "New orders"], ["Без ТТН", "Без ТТН", "No waybill"], ["Чекають у відділенні", "Ждут в отделении", "Waiting at the branch"], ["Непрочитані діалоги", "Непрочитанные диалоги", "Unread dialogs"],
    ["Чек отримано — перевірити", "Чек получен — проверить", "Receipt received — check it"], ["Заявки «Передзвонити»", "Заявки «Перезвонить»", "“Call back” requests"], ["Передзвонити", "Перезвонить", "Call back"],
    ["Середній чек", "Средний чек", "Average order"], ["Реклама / ROAS", "Реклама / ROAS", "Ads / ROAS"], ["Реклама сьогодні", "Реклама сегодня", "Ads today"], ["Викуп (30 дн.)", "Выкуп (30 дн.)", "Buyout (30 d)"],
    ["Реклама не підключена", "Реклама не подключена", "Ads not connected"], ["Підключити", "Подключить", "Connect"], ["Підключити →", "Подключить →", "Connect →"],
    ["Підключити в Налаштуваннях", "Подключить в Настройках", "Connect in Settings"], ["В роботі", "В работе", "In progress"], ["Звідки", "Откуда", "Source"], ["Усі джерела", "Все источники", "All sources"],
    ["Показати лише", "Показать только", "Show only"], ["Готово", "Готово", "Done"], ["Скинути", "Сбросить", "Reset"], ["Позначити відправленим", "Отметить отправленным", "Mark as shipped"],
    ["Позначено відправленим", "Отмечено отправленным", "Marked as shipped"], ["Позначити отриманим", "Отметить полученным", "Mark as received"], ["Позначено отриманим", "Отмечено полученным", "Marked as received"], ["Запит на ТТН уже чекає підтвердження в Posta", "Запрос на ТТН уже ждёт подтверждения в Posta", "The waybill request is already waiting in Posta"], ["Запит на ТТН надіслано в Posta — підтвердіть там", "Запрос на ТТН отправлен в Posta — подтвердите там", "Waybill request sent to Posta — confirm it there"], ["створено", "создана", "created"], ["ТТН лише після підтвердження в групі Posta (коли група Posta активна)", "ТТН только после подтверждения в группе Posta (когда группа Posta активна)", "Waybills only after confirmation in the Posta group (when Posta is active)"], ["Підтвердити", "Подтвердить", "Confirm"], ["Відправлено", "Отправлено", "Shipped"], ["Надіслано", "Отправлено", "Sent"],
    ["Чернетка ШІ · потрібен менеджер", "Черновик ИИ · нужен менеджер", "AI draft · manager needed"], ["Змінити", "Изменить", "Edit"], ["Пропозиція ШІ", "Предложение ИИ", "AI suggestion"],
    ["Текст чернетки", "Текст черновика", "Draft text"], ["Відповідь клієнту", "Ответ клиенту", "Reply to customer"], ["Назад до діалогів", "Назад к диалогам", "Back to dialogs"], ["Ctrl+Enter — надіслати", "Ctrl+Enter — отправить", "Ctrl+Enter — send"],
    ["Непрочитані: {}", "Непрочитанные: {}", "Unread: {}"], ["Покупці", "Покупатели", "Buyers"], ["Показати ще", "Показать ещё", "Show more"], ["Клієнтів не знайдено.", "Клиенты не найдены.", "No customers found."],
    ["Контакти", "Контакты", "Contacts"], ["Покупки", "Покупки", "Purchases"], ["Теги", "Теги", "Tags"], ["Інший телефон", "Другой телефон", "Other phone"], ["Дані", "Данные", "Data"],
    ["Не писати клієнту", "Не писать клиенту", "Don't message the customer"], ["Без нагадувань і без аудиторії Meta", "Без напоминаний и без аудитории Meta", "No reminders and no Meta audience"],
    ["JSON-масив клієнтів (архів Instagram)", "JSON-массив клиентов (архив Instagram)", "JSON array of customers (Instagram archive)"], ["CSV для Meta Custom Audience", "CSV для Meta Custom Audience", "CSV for Meta Custom Audience"],
    ["Київ", "Киев", "Kyiv"], ["рожевий", "розовый", "pink"], ["теги: q40-rose, рожевий", "теги: q40-rose, розовый", "tags: q40-rose, pink"], ["архів", "архив", "archive"],
    ["Показ", "Показ", "Visibility"], ["Опис", "Описание", "Description"], ["Стара ціна перевірена", "Старая цена проверена", "Old price verified"], ["Стара, ₴", "Старая, ₴", "Old, ₴"],
    ["Без цього закреслена ціна ніде не показується (сайт, бот, картки автопілота)", "Без этого зачёркнутая цена нигде не показывается (сайт, бот, карточки автопилота)", "Without this the crossed-out price is not shown anywhere (site, bot, autopilot cards)"],
    ["Показувати на сайті", "Показывать на сайте", "Show on the site"], ["Порожньо — облік не ведеться", "Пусто — учёт не ведётся", "Empty — stock not tracked"], ["облік не ведеться", "учёт не ведётся", "not tracked"],
    ["Причина обов'язкова — вона потрапляє в журнал складу.", "Причина обязательна — она попадает в журнал склада.", "A reason is required — it goes into the stock log."],
    ["Кожна зміна залишку пишеться в журнал складу з причиною.", "Каждое изменение остатка пишется в журнал склада с причиной.", "Every stock change is logged with a reason."],
    ["Напр.: прихід від постачальника, брак", "Напр.: приход от поставщика, брак", "E.g.: supplier delivery, defect"], ["Напр.: прихід, перерахунок, брак", "Напр.: приход, пересчёт, брак", "E.g.: delivery, recount, defect"],
    ["Зараз", "Сейчас", "Now"], ["Змінити залишок", "Изменить остаток", "Change stock"], ["Зберегти залишок", "Сохранить остаток", "Save stock"], ["У резерві", "В резерве", "Reserved"],
    ["Сповістити, коли вільно ≤", "Уведомить, когда свободно ≤", "Notify when free ≤"], ["Порожньо — без сповіщень", "Пусто — без уведомлений", "Empty — no alerts"], ["Фільтр складу", "Фильтр склада", "Stock filter"],
    ["Відкрита інвентаризація", "Открытая инвентаризация", "Open stock count"], ["Менше", "Меньше", "Less"], ["Більше", "Больше", "More"], ["Немає", "Нет", "None"], ["є", "есть", "yes"],
    ["вільно", "свободно", "free"], ["резерв", "резерв", "reserved"], ["продано", "продано", "sold"], ["отримано", "получено", "delivered"], ["викуп", "выкуп", "buyout"], ["вистачить на", "хватит на", "lasts for"],
    ["без скасованих", "без отменённых", "excluding cancelled"], ["без скасувань і повернень", "без отмен и возвратов", "excluding cancellations and returns"], ["Недостатньо на складі — продано більше, ніж є", "Недостаточно на складе — продано больше, чем есть", "Not enough stock — sold more than available"], ["Велике замовлення без входу — товар зарезервується після підтвердження", "Крупный заказ без входа — товар зарезервируется после подтверждения", "Large guest order — stock is reserved once confirmed"], ["Оплата Mono менша, ніж треба сплатити", "Оплата Mono меньше, чем нужно оплатить", "Mono payment is less than the amount due"], ["Попередня сторінка", "Предыдущая страница", "Previous page"], ["Наступна сторінка", "Следующая страница", "Next page"],
    ["Додати фото", "Добавить фото", "Add photos"], ["Вибрати фото…", "Выбрать фото…", "Choose photos…"], ["Видалити фото", "Удалить фото", "Delete photo"], ["Фото #{}", "Фото #{}", "Photo #{}"],
    ["Теги фото", "Теги фото", "Photo tags"], ["Теги — через кому.", "Теги — через запятую.", "Tags — comma-separated."], ["На сайті", "На сайте", "On the site"], ["Для автопілота", "Для автопилота", "For autopilot"],
    ["Заплановано публікацій", "Запланировано публикаций", "Scheduled posts"], ["Публікацій з помилкою", "Публикаций с ошибкой", "Failed posts"], ["Чекають підтвердження публікації", "Ждут подтверждения публикации", "Awaiting post approval"],
    ["за сьогодні", "за сегодня", "today"], ["у публікаціях:", "в публикациях:", "in posts:"], ["· у публікаціях:", "· в публикациях:", "· in posts:"], ["Джерела", "Источники", "Sources"],
    ["Підключення", "Подключения", "Connections"], ["Продажі й контент", "Продажи и контент", "Sales & content"], ["Оформлення", "Оформление", "Appearance"], ["Магазин", "Магазин", "Shop"],
    ["Маркетинг і дані", "Маркетинг и данные", "Marketing & data"], ["Лист очікування", "Лист ожидания", "Waiting list"],
    ["Очікує передоплату {} грн", "Ждёт предоплату {} грн", "Awaiting {} UAH prepayment"], ["Очікує оплату {} грн", "Ждёт оплату {} грн", "Awaiting {} UAH payment"],
    ["Передоплату отримано · наложка {} грн", "Предоплата получена · наложка {} грн", "Prepayment received · COD {} UAH"], ["передзвонити", "перезвонить", "call back"],
    ["Передзвонити, уточнити доставку", "Перезвонить, уточнить доставку", "Call back to confirm delivery"],
    ["«Авто» — як у системі телефону чи комп'ютера.", "«Авто» — как в системе телефона или компьютера.", "“Auto” follows your phone or computer setting."],
    ["карткою онлайн · на пошті", "картой онлайн · на почте", "by card online · at the post office"],
    ["+ комісія НП 20 грн + 2% · доставка за тарифами НП", "+ комиссия НП 20 грн + 2% · доставка по тарифам НП", "+ NP fee 20 UAH + 2% · delivery at NP rates"],
    // Редизайн, кроки 1–3: бічна панель і головна панель
    ["Керування", "Управление", "Management"], ["Згорнути меню", "Свернуть меню", "Collapse sidebar"], ["Розгорнути меню", "Развернуть меню", "Expand sidebar"],
    ["Доброї ночі", "Доброй ночи", "Good night"], ["Доброго ранку", "Доброе утро", "Good morning"], ["Добрий день", "Добрый день", "Good afternoon"], ["Добрий вечір", "Добрый вечер", "Good evening"],
    ["Доброї ночі, {}", "Доброй ночи, {}", "Good night, {}"], ["Доброго ранку, {}", "Доброе утро, {}", "Good morning, {}"], ["Добрий день, {}", "Добрый день, {}", "Good afternoon, {}"], ["Добрий вечір, {}", "Добрый вечер, {}", "Good evening, {}"],
    ["Знайти замовлення: №, телефон, прізвище, ТТН", "Найти заказ: №, телефон, фамилия, ТТН", "Find an order: no., phone, surname, waybill"], ["Знайти замовлення", "Найти заказ", "Find an order"],
    ["Порівняння з учора", "Сравнение со вчера", "Compared with yesterday"], ["Порівняння з попер. {} дн.", "Сравнение с пред. {} дн.", "Compared with previous {} d"],
    ["Нові клієнти", "Новые клиенты", "New customers"], ["Повернення й відмови", "Возвраты и отказы", "Returns & refusals"], ["Прибуток", "Прибыль", "Profit"],
    ["було {}", "было {}", "was {}"], ["раніше 0", "ранее 0", "was 0"], ["Потрібна собівартість товарів", "Нужна себестоимость товаров", "Product cost prices needed"],
    ["сьогодні по годинах", "сегодня по часам", "today by hour"], ["за {} дн. по днях", "за {} дн. по дням", "{} d by day"], ["Виручка за період", "Выручка за период", "Revenue for the period"],
    ["Залишки", "Остатки", "Stock levels"], ["Усе в нормі", "Всё в порядке", "All good"], ["Немає товарів на межі", "Нет товаров на грани", "Nothing running low"],
    ["склад {} · резерв {} · поріг {}", "склад {} · резерв {} · порог {}", "stock {} · reserved {} · threshold {}"], ["склад {} · резерв {}", "склад {} · резерв {}", "stock {} · reserved {}"], ["вільно {}", "свободно {}", "{} free"],
    ["Сума замовлень за період без скасованих, відмов і повернень. Це не гроші на рахунку: оплату видно в замовленні.", "Сумма заказов за период без отменённых, отказов и возвратов. Это не деньги на счёте: оплату видно в заказе.", "Order value for the period excluding cancelled, refused and returned orders. Not money received: payment is shown on each order."],
    ["Кількість замовлень за період без скасованих, відмов і повернень.", "Количество заказов за период без отменённых, отказов и возвратов.", "Number of orders for the period excluding cancelled, refused and returned."],
    ["Виручка ÷ кількість замовлень за період.", "Выручка ÷ количество заказов за период.", "Revenue ÷ number of orders for the period."],
    ["Клієнти, чий перший контакт з магазином припав на період.", "Клиенты, чей первый контакт с магазином пришёлся на период.", "Customers whose first contact with the shop fell in the period."],
    ["Замовлення, закриті за період як «Відмова» або «Повернення».", "Заказы, закрытые за период как «Отказ» или «Возврат».", "Orders closed in the period as refused or returned."],
    ["Прибуток не рахуємо без собівартості: у товарів її ще не вказано. Жодних вигаданих цифр.", "Прибыль не считаем без себестоимости: у товаров её ещё не указали. Никаких выдуманных цифр.", "Profit is not calculated without cost prices, which are not set yet. No made-up numbers."],
    // Редизайн, кроки 4–6: замовлення (таблиця, канбан), клієнти (таблиця, хронологія), товари (картки)
    ["Список", "Список", "List"], ["Таблиця", "Таблица", "Table"], ["Канбан", "Канбан", "Board"], ["Вигляд", "Вид", "View"], ["Порожньо", "Пусто", "Empty"], ["Ще {} →", "Ещё {} →", "{} more →"],
    ["Статус змінюється кнопкою дії: вона ж резервує й списує склад.", "Статус меняется кнопкой действия: она же резервирует и списывает склад.", "Status changes via the action button, which also reserves and deducts stock."],
    ["Сума покупок", "Сумма покупок", "Total spent"], ["Остання покупка", "Последняя покупка", "Last purchase"], ["Хронологія", "Хронология", "Timeline"],
    ["Перший контакт", "Первый контакт", "First contact"], ["Перший контакт · {}", "Первый контакт · {}", "First contact · {}"], ["Діалог · {}", "Диалог · {}", "Conversation · {}"],
    ["Є · без обліку", "Есть · без учёта", "In stock · not tracked"], ["Немає вільних", "Нет свободных", "None free"], ["Вільно {}", "Свободно {}", "{} free"],
    ["склад {}", "склад {}", "stock {}"], ["{} шт · {}", "{} шт · {}", "{} pcs · {}"],
    // Етап 7: покрокове створення замовлення, масові дії, відповідальні менеджери
    ["Підтвердження", "Подтверждение", "Confirmation"],
    ["Знайти клієнта", "Найти клиента", "Find customer"],
    ["Телефон, ім'я або Instagram", "Телефон, имя или Instagram", "Phone, name or Instagram"],
    ["Email", "Email", "Email"],
    ["Немає в базі — просто заповніть поля: клієнт з'явиться разом із замовленням.", "Нет в базе — просто заполните поля: клиент появится вместе с заказом.", "Not in the database — just fill in the fields: the customer is created with the order."],
    ["Вже сплачено (передоплата), ₴", "Уже оплачено (предоплата), ₴", "Already paid (prepayment), ₴"],
    ["Доставка Новою Поштою", "Доставка Новой Почтой", "Nova Poshta delivery"],
    ["Отримувач — клієнт із кроку 1. ТТН створюється після замовлення кнопкою «Створити ТТН» (з перевіркою Нової Пошти).", "Получатель — клиент из шага 1. ТТН создаётся после заказа кнопкой «Создать ТТН» (с проверкой Новой Почты).", "Recipient is the customer from step 1. The waybill is created after the order with “Create waybill” (checked by Nova Poshta)."],
    ["Перевірте замовлення", "Проверьте заказ", "Review the order"],
    ["Відповідальний", "Ответственный", "Assignee"],
    ["— без менеджера —", "— без менеджера —", "— no manager —"],
    ["Одразу підтвердити (клієнт усе погодив)", "Сразу подтвердить (клиент всё согласовал)", "Confirm right away (customer agreed)"],
    ["Назад", "Назад", "Back"],
    ["Далі", "Далее", "Next"],
    ["Менеджер", "Менеджер", "Manager"],
    ["Мої", "Мои", "Mine"],
    ["Лише замовлення, де я відповідальний", "Только заказы, где я ответственный", "Only orders assigned to me"],
    ["Вибрано: {}", "Выбрано: {}", "Selected: {}"],
    ["Призначити менеджера…", "Назначить менеджера…", "Assign manager…"],
    ["— зняти менеджера —", "— снять менеджера —", "— unassign —"],
    ["тег (напр. опт)", "тег (напр. опт)", "tag (e.g. опт)"],
    ["+ Тег", "+ Тег", "+ Tag"],
    ["− Тег", "− Тег", "− Tag"],
    ["Зняти виділення", "Снять выделение", "Clear selection"],
    ["Вибрати", "Выбрать", "Select"],
    ["Вибрати всі на сторінці", "Выбрать все на странице", "Select all on page"],
    ["Масові дії", "Массовые действия", "Bulk actions"],
    ["Відповідальний менеджер", "Ответственный менеджер", "Assigned manager"],
    ["Не знайдено — заповніть поля нижче.", "Не найдено — заполните поля ниже.", "Not found — fill in the fields below."],
    ["✓ Обрано: {}", "✓ Выбрано: {}", "✓ Selected: {}"],
    ["⚠️ вільно лише {}", "⚠️ свободно только {}", "⚠️ only {} free"],
    ["без обліку складу", "без учёта склада", "stock not tracked"],
    ["Деяких товарів менше, ніж у замовленні. Під час створення CRM попросить підтвердити продаж понад залишок.", "Некоторых товаров меньше, чем в заказе. При создании CRM попросит подтвердить продажу сверх остатка.", "Some items are short. On create, the CRM will ask to confirm selling beyond stock."],
    ["Сплачено −{}", "Оплачено −{}", "Paid −{}"],
    ["До сплати {}", "К оплате {}", "Due {}"],
    ["Призначено: {}", "Назначено: {}", "Assigned: {}"],
    ["Менеджера знято", "Менеджер снят", "Unassigned"],
    ["Доставка — за тарифом НП, платить отримувач", "Доставка — по тарифу НП, платит получатель", "Delivery — Nova Poshta rate, paid by recipient"],
    ["(порожньо — платить отримувач за тарифом НП)", "(пусто — платит получатель по тарифу НП)", "(empty — recipient pays the Nova Poshta rate)"],
    ["без менеджера", "без менеджера", "no manager"],
    ["працівник #{}", "сотрудник #{}", "staff #{}"],
    // Фінанси
    ["Фінанси", "Финансы", "Finance"],
    ["Цей місяць", "Этот месяц", "This month"],
    ["Минулий місяць", "Прошлый месяц", "Last month"],
    ["Свій період", "Свой период", "Custom range"],
    ["Показати", "Показать", "Show"],
    ["Рахую фінанси…", "Считаю финансы…", "Calculating finance…"],
    ["Гроші", "Деньги", "Money"],
    ["Собівартість", "Себестоимость", "Cost of goods"],
    ["Валовий прибуток", "Валовая прибыль", "Gross profit"],
    ["Витрати", "Расходы", "Expenses"],
    ["Чистий прибуток", "Чистая прибыль", "Net profit"],
    ["Рентабельність", "Рентабельность", "Net margin"],
    ["Надійшло", "Поступило", "Received"],
    ["Рух коштів", "Движение денег", "Cash flow"],
    ["Очікуємо наложку", "Ожидаем наложку", "COD in transit"],
    ["Чекають оплати", "Ждут оплаты", "Awaiting payment"],
    ["Оборот замовлень", "Оборот заказов", "Order turnover"],
    ["бракує даних", "не хватает данных", "data missing"],
    ["потрібна собівартість", "нужна себестоимость", "cost needed"],
    ["не вистачає даних", "не хватает данных", "not enough data"],
    ["валовий − витрати", "валовая − расходы", "gross − expenses"],
    ["чистий прибуток ÷ виручка", "чистая прибыль ÷ выручка", "net profit ÷ revenue"],
    ["внесені вручну", "внесены вручную", "entered manually"],
    ["усі витрати, із закупівлею", "все расходы, с закупкой", "all expenses incl. purchasing"],
    ["надійшло − витрачено", "поступило − потрачено", "received − spent"],
    ["По днях", "По дням", "By day"],
    ["виручка й витрати", "выручка и расходы", "revenue and expenses"],
    ["Витрати за категоріями", "Расходы по категориям", "Expenses by category"],
    ["Витрат за період немає.", "Расходов за период нет.", "No expenses in this period."],
    ["Витрат за період ще немає.", "Расходов за период ещё нет.", "No expenses in this period yet."],
    ["* лише гроші, не зменшує прибуток", "* только деньги, не уменьшает прибыль", "* cash only, does not reduce profit"],
    ["Meta Ads (автоматично)", "Meta Ads (автоматически)", "Meta Ads (automatic)"],
    ["Сума, ₴", "Сумма, ₴", "Amount, ₴"],
    ["напр. реклама у блогера", "напр. реклама у блогера", "e.g. blogger ad"],
    ["Додати витрату", "Добавить расход", "Add expense"],
    ["Видалити витрату", "Удалить расход", "Delete expense"],
    ["Витрату додано", "Расход добавлен", "Expense added"],
    ["Витрату видалено", "Расход удалён", "Expense deleted"],
    ["Собівартість товарів", "Себестоимость товаров", "Product costs"],
    ["усі активні товари заповнено", "все активные товары заполнены", "all active products filled"],
    ["Пошук товару", "Поиск товара", "Search products"],
    ["лише без собівартості", "только без себестоимости", "only without cost"],
    ["Собівартість, ₴", "Себестоимость, ₴", "Cost, ₴"],
    ["Націнка", "Наценка", "Markup"],
    ["Маржа", "Маржа", "Margin"],
    ["не вказано", "не указано", "not set"],
    ["Нічого не знайдено.", "Ничего не найдено.", "Nothing found."],
    ["прихований", "скрыт", "hidden"],
    ["Вказати собівартість", "Указать себестоимость", "Set costs"],
    ["Як рахуються цифри", "Как считаются цифры", "How the numbers work"],
    ["Собівартість — ціле число гривень", "Себестоимость — целое число гривен", "Cost must be a whole number of hryvnias"],
    ["Сума — ціле число гривень, більше 0", "Сумма — целое число гривен, больше 0", "Amount must be a whole number above 0"],
    ["Перевірте дати періоду", "Проверьте даты периода", "Check the period dates"],
    ["Видно лише власнику", "Видно только владельцу", "Owner only"],
    ["Відкрийте «Фінанси»", "Откройте «Финансы»", "Open Finance"],
    ["Реклама в іншій валюті", "Реклама в другой валюте", "Ads in another currency"],
    ["Не вистачає даних", "Не хватает данных", "Not enough data"],
    ["чистий", "чистая", "net"],
    ["Реклама (інша, не Meta Ads)", "Реклама (другая, не Meta Ads)", "Ads (other than Meta Ads)"],
    ["Доставка за наш рахунок", "Доставка за наш счёт", "Delivery at our cost"],
    ["Пакування", "Упаковка", "Packaging"],
    ["Зарплата", "Зарплата", "Salaries"],
    ["Оренда", "Аренда", "Rent"],
    ["Сервіси й підписки", "Сервисы и подписки", "Services and subscriptions"],
    ["Комісії банку / еквайрингу", "Комиссии банка / эквайринга", "Bank / acquiring fees"],
    ["Податки", "Налоги", "Taxes"],
    ["Інше", "Другое", "Other"],
    ["Закупівля товару (лише гроші)", "Закупка товара (только деньги)", "Stock purchase (cash only)"],
    ["Повернення коштів клієнтам (лише гроші)", "Возврат денег клиентам (только деньги)", "Customer refunds (cash only)"],
    ["Від", "От", "From"],
    ["До", "До", "To"],
    ["маржа {} %", "маржа {} %", "margin {} %"],
    ["з них Meta Ads {}", "из них Meta Ads {}", "incl. Meta Ads {}"],
    ["{} посилка в дорозі", "{} посылка в пути", "{} parcel in transit"], ["{} посилки в дорозі", "{} посылки в пути", "{} parcels in transit"], ["{} посилок у дорозі", "{} посылок в пути", "{} parcels in transit"],
    ["{} замовл. з передоплатою", "{} зак. с предоплатой", "{} prepaid orders"],
    ["{} за період", "{} за период", "{} in period"],
    ["без собівартості: {}", "без себестоимости: {}", "without cost: {}"],
    ["рентабельність {} %", "рентабельность {} %", "net margin {} %"],
    ["Немає собівартості: {} тов.", "Нет себестоимости: {} тов.", "No cost: {} products"],
    ["Собівартість збережено: {}", "Себестоимость сохранена: {}", "Cost saved: {}"],
    ["немає виручки", "нет выручки", "no revenue"],
    ["Щоденний звіт власнику в Telegram о 21:00 (продажі, що потребує дії, залишки)", "Ежедневный отчёт владельцу в Telegram в 21:00 (продажи, что требует действия, остатки)", "Daily owner report in Telegram at 21:00 (sales, what needs action, stock)"],
    // Закупівлі
    ["Закупівлі", "Закупки", "Purchases"],
    ["Соцмережі", "Соцсети", "Social"],
    ["Додати звернення", "Добавить обращение", "Add a message"],
    ["Коментар", "Комментарий", "Comment"],
    ["Згадка", "Упоминание", "Mention"],
    ["Нік або посилання на профіль", "Ник или ссылка на профиль", "Username or profile link"],
    ["Ім'я або посилання на профіль", "Имя или ссылка на профиль", "Name or profile link"],
    ["Ім'я (необовʼязково)", "Имя (необязательно)", "Name (optional)"],
    ["Телефон (необовʼязково)", "Телефон (необязательно)", "Phone (optional)"],
    ["Посилання на пост / коментар (необовʼязково)", "Ссылка на пост / комментарий (необязательно)", "Link to the post / comment (optional)"],
    ["Що написав клієнт", "Что написал клиент", "What the customer wrote"],
    ["Знайти клієнта", "Найти клиента", "Find customer"],
    ["Додати в «Діалоги»", "Добавить в «Диалоги»", "Add to Dialogs"],
    ["Відкрити діалог", "Открыть диалог", "Open dialog"],
    ["Стан підключень", "Состояние подключений", "Connection status"],
    ["Можливість", "Возможность", "Capability"],
    ["Стан", "Состояние", "Status"],
    ["Як", "Как", "How"],
    ["Пояснення", "Пояснение", "Explanation"],
    ["Підтверджено", "Подтверждено", "Confirmed"],
    ["Вхідні повідомлення", "Входящие сообщения", "Incoming messages"],
    ["Відповіді клієнту", "Ответы клиенту", "Replies to customers"],
    ["Коментарі", "Комментарии", "Comments"],
    ["Публікації", "Публикации", "Publishing"],
    ["Статистика", "Статистика", "Statistics"],
    ["Працює", "Работает", "Working"],
    ["Обмежено", "Ограничено", "Limited"],
    ["Вручну", "Вручную", "Manual"],
    ["Лише імпорт", "Только импорт", "Import only"],
    ["Експеримент", "Эксперимент", "Experimental"],
    ["Недоступно", "Недоступно", "Unavailable"],
    ["Вимкнено", "Выключено", "Disabled"],
    ["Схожі клієнти:", "Похожие клиенты:", "Similar customers:"],
    ["Схожих клієнтів не знайдено.", "Похожих клиентов не найдено.", "No similar customers found."],
    ["Створити нового клієнта", "Создать нового клиента", "Create a new customer"],
    ["Без клієнта (прив'язати пізніше)", "Без клиента (привязать позже)", "No customer (link later)"],
    ["Це звернення вже є в діалозі", "Это обращение уже есть в диалоге", "This message is already in the dialog"],
    ["Додано, створено клієнта", "Добавлено, клиент создан", "Added, customer created"],
    ["Додано в «Діалоги»", "Добавлено в «Диалоги»", "Added to Dialogs"],
    ["Що Ви відповіли на платформі", "Что Вы ответили на платформе", "What you replied on the platform"],
    ["Повідомлення, коментар або згадка з Instagram, Facebook чи Threads потрапить у «Діалоги» і прив'яжеться до клієнта. Нікому нічого не надсилається.", "Сообщение, комментарий или упоминание из Instagram, Facebook или Threads попадёт в «Диалоги» и привяжется к клиенту. Никому ничего не отправляется.", "A message, comment or mention from Instagram, Facebook or Threads goes to Dialogs and is linked to a customer. Nothing is sent to anyone."],
    ["Діалог додано вручну: CRM нічого не надсилає сама. Надішліть відповідь на платформі, а тут збережіть її текст — це історія для команди.", "Диалог добавлен вручную: CRM ничего не отправляет сама. Отправьте ответ на платформе, а здесь сохраните его текст — это история для команды.", "Dialog added manually: the CRM sends nothing itself. Send the reply on the platform and save its text here for the team."],
    ["Нова закупівля", "Новая закупка", "New purchase"],
    ["+ Нова закупівля", "+ Новая закупка", "+ New purchase"],
    ["Постачальник", "Поставщик", "Supplier"],
    ["Постачальники", "Поставщики", "Suppliers"],
    ["Додати товар", "Добавить товар", "Add product"],
    ["— оберіть товар —", "— выберите товар —", "— choose a product —"],
    ["Ціна закупівлі, ₴", "Цена закупки, ₴", "Purchase price, ₴"],
    ["Зберегти чернетку", "Сохранить черновик", "Save draft"],
    ["Чернетка", "Черновик", "Draft"],
    ["Чернетки", "Черновики", "Drafts"],
    ["Замовлено", "Заказано", "Ordered"],
    ["Замовлені", "Заказанные", "Ordered"],
    ["Прийнято", "Принято", "Received"],
    ["Прийняті", "Принятые", "Received"],
    ["Скасовано", "Отменено", "Cancelled"],
    ["Скасувати замовлення {}", "Отменить заказ {}", "Cancel order {}"], ["Причина", "Причина", "Reason"],
    ["Передумав", "Передумал", "Changed their mind"], ["Купив в іншому місці", "Купил в другом месте", "Bought elsewhere"],
    ["Не відповідає", "Не отвечает", "Not answering"], ["Дубль замовлення", "Дубль заказа", "Duplicate order"],
    ["Немає в наявності", "Нет в наличии", "Out of stock"], ["Інше", "Другое", "Other"], ["Своя причина", "Своя причина", "Your reason"],
    ["Резерв повернеться на склад", "Резерв вернётся на склад", "The reserved stock returns to the warehouse"],
    ["Не скасовувати", "Не отменять", "Keep order"],
    ["Коментар під постом", "Комментарий под постом", "Post comment"], ["Відповідь під коментарем", "Ответ под комментарием", "Reply under the comment"],
    ["Відповісти в особисті (Direct / Messenger), а не під постом", "Ответить в личные (Direct / Messenger), а не под постом", "Reply privately (Direct / Messenger) instead of under the post"],
    ["Ця людина також пише", "Этот человек также пишет", "This person also writes"], ["коментар", "комментарий", "comment"], ["особисті", "личные", "direct"],
    ["Менеджер · в Instagram", "Менеджер · в Instagram", "Manager · on Instagram"], ["Менеджер · у Facebook", "Менеджер · в Facebook", "Manager · on Facebook"],
    ["Минуло понад 7 днів від останнього повідомлення клієнта — Meta не дозволяє писати першими. Дочекайтесь, поки клієнт напише", "Прошло более 7 дней с последнего сообщения клиента — Meta не разрешает писать первыми. Дождитесь, пока клиент напишет", "More than 7 days since the customer's last message — Meta does not allow writing first. Wait for the customer to write"],
    ["Минуло понад 24 години — ШІ вже не може відповісти. Ваша відповідь піде з позначкою «живий менеджер» (Meta дозволяє до 7 днів)", "Прошло более 24 часов — ИИ уже не может ответить. Ваш ответ уйдёт с отметкой «живой менеджер» (Meta разрешает до 7 дней)", "More than 24 hours passed — the AI can no longer reply. Your reply goes out tagged as a human agent (Meta allows up to 7 days)"],
    ["Відповідь видно всім під постом. Ціни й домовленості краще писати в особисті — позначте галочку вище (Meta дозволяє одне особисте повідомлення на коментар протягом 7 днів)", "Ответ видят все под постом. Цены и договорённости лучше писать в личные — отметьте галочку выше (Meta разрешает одно личное сообщение на комментарий в течение 7 дней)", "Everyone sees the reply under the post. Prices and agreements are better sent privately — tick the box above (Meta allows one private message per comment within 7 days)"],
    ["Позначити «Замовлено»", "Отметить «Заказано»", "Mark as ordered"],
    ["Прийняти на склад", "Принять на склад", "Receive into stock"],
    ["Записати оплату", "Записать оплату", "Record payment"],
    ["Оплатити, ₴", "Оплатить, ₴", "Pay, ₴"],
    ["Відкриті закупівлі", "Открытые закупки", "Open purchases"],
    ["чернетки й замовлені", "черновики и заказанные", "drafts and ordered"],
    ["Борг постачальникам", "Долг поставщикам", "Owed to suppliers"],
    ["сума − оплати", "сумма − оплаты", "total − payments"],
    ["Що дозамовити", "Что дозаказать", "What to reorder"],
    ["за швидкістю продажів", "по скорости продаж", "by sales speed"],
    ["Рекомендовано", "Рекомендовано", "Suggested"],
    ["Вистачить", "Хватит", "Lasts"],
    ["Закупівлі", "Закупки", "Purchases"],
    ["Закупівель ще немає.", "Закупок ещё нет.", "No purchases yet."],
    ["Постачальників ще немає.", "Поставщиков ещё нет.", "No suppliers yet."],
    ["Додати постачальника", "Добавить поставщика", "Add supplier"],
    ["В архів", "В архив", "Archive"],
    ["Закупівель", "Закупок", "Purchases"],
    ["На суму", "На сумму", "Total"],
    ["Борг", "Долг", "Owed"],
    ["Спочатку додайте постачальника нижче.", "Сначала добавьте поставщика ниже.", "Add a supplier below first."],
    ["Додайте товари: вручну або «Заповнити з рекомендацій».", "Добавьте товары: вручную или «Заполнить из рекомендаций».", "Add products manually or use “Fill from suggestions”."],
    ["Постачальника додано", "Поставщик добавлен", "Supplier added"],
    ["Прийнято на склад", "Принято на склад", "Received into stock"],
    ["Закупівлю скасовано", "Закупка отменена", "Purchase cancelled"],
    ["Оплату записано (видно у «Фінансах»)", "Оплата записана (видно в «Финансах»)", "Payment recorded (see Finance)"],
    ["Оберіть постачальника", "Выберите поставщика", "Choose a supplier"],
    // 18.12.2026: «Діалоги» — які канали увімкнені (Налаштування → Діалоги: канали)
    ["Діалоги: канали", "Диалоги: каналы", "Chats: channels"],
    ["Telegram-бот (@StanSmayBot)", "Telegram-бот (@StanSmayBot)", "Telegram bot (@StanSmayBot)"],
    ["Facebook (Messenger)", "Facebook (Messenger)", "Facebook (Messenger)"],
    ["Threads (коментарі під нашими постами)", "Threads (комментарии под нашими постами)", "Threads (comments under our posts)"],
    ["Які канали показуються в «Діалогах» і де працює ШІ-продавець. Вимкнений канал нічого не видаляє: нові повідомлення тихо зберігаються, але їх не видно, ШІ не відповідає, нагадування й сповіщення не надсилаються, авто-відповіді Threads стоять. Повернути — поставити галочку.",
      "Какие каналы показываются в «Диалогах» и где работает ИИ-продавец. Выключенный канал ничего не удаляет: новые сообщения тихо сохраняются, но их не видно, ИИ не отвечает, напоминания и уведомления не отправляются, автоответы Threads стоят. Вернуть — поставить галочку.",
      "Which channels appear in Chats and where the AI seller works. Turning a channel off deletes nothing: new messages are saved quietly but hidden, the AI does not reply, no reminders or alerts are sent, Threads auto-replies pause. To bring it back, tick it again."],
    ["Публікації автопілота й реклама від цього не залежать.", "Публикации автопилота и реклама от этого не зависят.", "Autopilot posts and ads are not affected."],
    ["Оберіть хоча б один канал", "Выберите хотя бы один канал", "Choose at least one channel"],
    ["Канали «Діалогів» збережено", "Каналы «Диалогов» сохранены", "Chat channels saved"],
    ["Канал вимкнено в налаштуваннях.", "Канал выключен в настройках.", "This channel is turned off in Settings."],
    ["Канал вимкнено в налаштуваннях (CRM → Налаштування → Діалоги)", "Канал выключен в настройках (CRM → Настройки → Диалоги)", "This channel is turned off in Settings (CRM → Settings → Chats)"],
    ["Листування збережено, але поки канал вимкнено, його не видно, ШІ тут не відповідає, а нагадування й сповіщення не надсилаються. Увімкнути: Налаштування → Діалоги: канали.",
      "Переписка сохранена, но пока канал выключен, её не видно, ИИ здесь не отвечает, а напоминания и уведомления не отправляются. Включить: Настройки → Диалоги: каналы.",
      "The conversation is saved, but while the channel is off it stays hidden, the AI does not reply here, and no reminders or alerts are sent. Turn it on: Settings → Chats: channels."],
    ["Листування збережено, але поки канал вимкнено, його не видно, ШІ тут не відповідає, а нагадування й сповіщення не надсилаються. Увімкнути може власник у Налаштуваннях.",
      "Переписка сохранена, но пока канал выключен, её не видно, ИИ здесь не отвечает, а напоминания и уведомления не отправляются. Включить может владелец в Настройках.",
      "The conversation is saved, but while the channel is off it stays hidden, the AI does not reply here, and no reminders or alerts are sent. The owner can turn it on in Settings."],
    ["Відкрити налаштування каналів", "Открыть настройки каналов", "Open channel settings"],
    ["Діалогів поки немає. Тут з’явиться листування з Telegram-ботом.", "Диалогов пока нет. Здесь появятся переписки с Telegram-ботом.", "No chats yet. Conversations with the Telegram bot will appear here."],
    ["Threads вимкнено в «Діалогах» (Налаштування → Діалоги: канали) — авто-відповіді не надсилаються, хоч перемикач і увімкнено.",
      "Threads выключен в «Диалогах» (Настройки → Диалоги: каналы) — автоответы не отправляются, хотя переключатель и включён.",
      "Threads is off in Chats (Settings → Chats: channels) — auto-replies are not sent even though the switch is on."],
  ];

  // ── Збірка словників ──────────────────────────────────────
  var dict = { uk: {}, ru: {}, en: {} };
  Object.keys(K).forEach(function (k) { LANGS.forEach(function (l, i) { dict[l][k] = K[k][i]; }); });
  var phrase = { ru: {}, en: {} }, patterns = [];
  var escRe = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };
  P.forEach(function (p) {
    var key = p[0];
    LANGS.forEach(function (l, i) { if (!(key in dict[l]) || dict.uk[key] === key) dict[l][key] = p[i]; });
    if (key.indexOf("{}") >= 0) patterns.push({ re: new RegExp("^" + key.split("{}").map(escRe).join("(.+?)") + "$"), p: p });
    else { phrase.ru[key] = p[1]; phrase.en[key] = p[2]; }
  });

  // ── Стан ──────────────────────────────────────────────────
  var store = {
    get: function (k) { try { return root.localStorage ? root.localStorage.getItem(k) : null; } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) root.localStorage.removeItem(k); else root.localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  };
  var lang = LANGS.indexOf(store.get("stanley_crm_lang")) >= 0 ? store.get("stanley_crm_lang") : "uk";
  var storedTheme = store.get("stanley_crm_theme");
  if (LEGACY_THEME[storedTheme]) { storedTheme = LEGACY_THEME[storedTheme]; store.set("stanley_crm_theme", storedTheme); }
  var theme = THEMES.indexOf(storedTheme) >= 0 ? storedTheme : null;
  // Сезонний ефект: null = «Авто», "off" = вимкнено; інтенсивність null = «Ледь помітно» (subtle).
  var SEASON_PREFS = ["winter", "spring", "summer", "autumn", "off"], SEASON_LEVELS = ["subtle", "normal"];
  var season = SEASON_PREFS.indexOf(store.get("stanley_crm_season")) >= 0 ? store.get("stanley_crm_season") : null;
  var seasonLevel = SEASON_LEVELS.indexOf(store.get("stanley_crm_season_level")) >= 0 ? store.get("stanley_crm_season_level") : null;

  function t(key, vars) {
    var s = (dict[lang] && dict[lang][key]) || dict.uk[key] || key;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? String(vars[k]) : m; });
    return s;
  }

  // ── Переклад DOM ─────────────────────────────────────────
  var LEAD = /^[\s←-⯿✀-➿️‍\u{1f000}-\u{1faff}+!·.:—]+/u;
  var TRAIL = /[\s.:…!?→↗·]+$/;
  function lookup(core) {
    var m = phrase[lang][core];
    if (m != null) return m;
    for (var i = 0; i < patterns.length; i++) {
      var r = patterns[i].re.exec(core);
      if (r) {
        var out = patterns[i].p[LANGS.indexOf(lang)], j = 1;
        return out.replace(/\{\}/g, function () { var g = r[j++]; return tr(g) || g; });
      }
    }
    return null;
  }
  /** Переклад одного рядка інтерфейсу; null — перекладу немає. */
  function tr(text) {
    if (lang === "uk" || !text || !/[А-ЯЄІЇҐа-яєіїґ]/.test(text)) return null;
    var s = text.trim();
    var hit = lookup(s);
    if (hit != null) return text.replace(s, hit);
    var lead = (LEAD.exec(s) || [""])[0], rest = s.slice(lead.length);
    var trail = (TRAIL.exec(rest) || [""])[0], core = rest.slice(0, rest.length - trail.length);
    if (!core) return null;
    hit = lookup(core);
    return hit == null ? null : text.replace(s, lead + hit + trail);
  }
  var SKIP = 'script,style,textarea,code,.mono,[translate="no"],.msg,.dlg__last,.cp__cap,.li__main,.suggest__text,.ava';
  var orig = typeof WeakMap === "function" ? new WeakMap() : null; // текстовий вузол → { src, out }
  var ATTRS = ["placeholder", "title", "aria-label"];
  function translateText(node) {
    var rec = orig.get(node), cur = node.nodeValue;
    if (!rec || (cur !== rec.out && cur !== rec.src)) rec = { src: cur, out: cur };
    var next = lang === "uk" ? rec.src : tr(rec.src) || rec.src;
    rec.out = next;
    orig.set(node, rec);
    if (cur !== next) node.nodeValue = next;
  }
  function translateAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute(a)) continue;
      var key = "data-i18n-" + a, cur = el.getAttribute(a), src = el.getAttribute(key);
      if (src == null || (cur !== src && cur !== el.getAttribute(key + "-out"))) { src = cur; el.setAttribute(key, src); }
      var next = lang === "uk" ? src : tr(src) || src;
      el.setAttribute(key + "-out", next);
      if (cur !== next) el.setAttribute(a, next);
    }
  }
  function translate(rootEl) {
    if (!orig || !rootEl) return;
    if (rootEl.nodeType === 3) { if (!rootEl.parentElement || !rootEl.parentElement.closest(SKIP)) translateText(rootEl); return; }
    if (rootEl.nodeType !== 1 || rootEl.closest(SKIP)) return;
    translateAttrs(rootEl);
    var w = document.createTreeWalker(rootEl, 5 /* елементи + текст */, {
      acceptNode: function (n) {
        if (n.nodeType !== 1 || !n.matches(SKIP)) return 1;
        if (n.tagName === "TEXTAREA") translateAttrs(n); // placeholder перекладаємо, вміст — ні
        return 2; /* REJECT */
      },
    });
    var n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) translateText(n);
      else translateAttrs(n);
    }
  }
  var pending = [], scheduled = false, observer = null;
  function flush() {
    scheduled = false;
    var list = pending;
    pending = [];
    if (observer) observer.disconnect();
    list.forEach(translate);
    if (observer) observer.observe(document.body, OBS);
  }
  var OBS = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS };
  function startObserver() {
    if (!root.MutationObserver || observer) return;
    observer = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === "childList") for (var j = 0; j < m.addedNodes.length; j++) pending.push(m.addedNodes[j]);
        else pending.push(m.target);
      }
      if (!scheduled) { scheduled = true; Promise.resolve().then(flush); }
    });
    observer.observe(document.body, OBS);
  }

  // Діалоги браузера теж перекладаються.
  ["alert", "confirm", "prompt"].forEach(function (fn) {
    var native = root[fn];
    if (typeof native !== "function") return;
    root[fn] = function (msg) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof msg === "string") args[0] = tr(msg) || msg;
      return native.apply(root, args);
    };
  });

  // ── Мова й тема ──────────────────────────────────────────
  function applyTheme(v) {
    if (LEGACY_THEME[v]) v = LEGACY_THEME[v];
    theme = THEMES.indexOf(v) >= 0 ? v : null;
    if (root.document) {
      if (theme) document.documentElement.setAttribute("data-theme", theme);
      else document.documentElement.removeAttribute("data-theme");
    }
  }
  function syncSelects() {
    if (!root.document) return;
    document.querySelectorAll('[data-pref="lang"]').forEach(function (s) { s.value = lang; });
    document.querySelectorAll('[data-pref="theme"]').forEach(function (s) { s.value = theme || ""; });
    // Етап 11: сегментовані перемикачі «UA · RU · EN» і «Авто · Світла · Темна».
    document.querySelectorAll("[data-pref-seg]").forEach(function (seg) {
      var cur = prefValue(seg.getAttribute("data-pref-seg"));
      seg.querySelectorAll("[data-pref-val]").forEach(function (b) {
        var on = b.getAttribute("data-pref-val") === cur;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    });
  }
  /** Поточне значення перемикача `data-pref-seg` (порожній рядок = «Авто»). */
  function prefValue(kind) {
    if (kind === "lang") return lang;
    if (kind === "season") return season || "";
    if (kind === "seasonLevel") return seasonLevel || "subtle";
    return theme || "";
  }
  /** p = { lang?, theme?, season?, seasonLevel? }; persist — вибір користувача (зберегти локально). Значення null/відсутнє — без змін (тема: null = авто). */
  function applyPrefs(p, persist) {
    p = p || {};
    if (p.lang && LANGS.indexOf(p.lang) >= 0 && p.lang !== lang) {
      lang = p.lang;
      store.set("stanley_crm_lang", lang);
      if (root.document) { document.documentElement.lang = lang; translate(document.body); }
    }
    if ("theme" in p && (persist || p.theme)) {
      applyTheme(p.theme);
      store.set("stanley_crm_theme", theme);
    }
    // Сезонний ефект зберігається лише для входу в CRM, тож значення із сервера (і null = «Авто») — головне.
    var fx = false;
    if ("season" in p) { var sv = SEASON_PREFS.indexOf(p.season) >= 0 ? p.season : null; fx = fx || sv !== season; season = sv; store.set("stanley_crm_season", season); }
    if ("seasonLevel" in p) { var lv = SEASON_LEVELS.indexOf(p.seasonLevel) >= 0 ? p.seasonLevel : null; fx = fx || lv !== seasonLevel; seasonLevel = lv; store.set("stanley_crm_season_level", seasonLevel); }
    if ("theme" in p) fx = true; // кольори ефекту залежать від теми
    syncSelects();
    if (fx && root.CRM_SEASONS && root.CRM_SEASONS.refresh) root.CRM_SEASONS.refresh();
  }

  applyTheme(theme);
  if (root.document) {
    document.documentElement.lang = lang;
    var boot = function () { syncSelects(); translate(document.body); startObserver(); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }

  root.CRM_I18N = {
    langs: LANGS,
    themes: THEMES,
    dict: dict,
    t: t,
    tr: tr,
    translate: translate,
    applyPrefs: applyPrefs,
    sync: syncSelects,
    legacyTheme: LEGACY_THEME,
    lang: function () { return lang; },
    theme: function () { return theme; },
    season: function () { return season; },
    seasonLevel: function () { return seasonLevel; },
    pref: prefValue,
    locale: function () { return LOCALE[lang]; },
  };
})(typeof window !== "undefined" ? window : globalThis);
