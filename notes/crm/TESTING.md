# StanSmay CRM — тестування

Тести — це **скрипти tsx**, не vitest (`npm test` нічого не знаходить — так задумано, див. `CLAUDE.md`).
Потрібні тестові Postgres і Redis; production-база й реальні API (Threads, Telegram, НП, OpenAI) не викликаються — лише заглушки.

## Команди (`server/`)

```bash
npx tsc --noEmit                 # типи
npm run test:all                 # усе (починається з test:migrations)
npm run test:migrations          # порядок міграцій, без БД
npm run test:threads-pause       # пауза Threads при недійсному токені
npm run test:stage9              # будь-який окремий набір
npm run test:parser:legacy       # парсер текстових замовлень
```

Локальне середовище на Mac — `~/StanSmay-CRM/docs/ENVIRONMENT.md`.

## Останній прогін — 15.12.2026, гілка `dev/stansmay-crm` (`abc765f`)

| Перевірка | Результат |
|---|---|
| TypeScript | 0 помилок |
| Збірка `tsc` | OK |
| `test:all` (16 наборів) | **1304 пройдено, 0 провалено** |
| Парсер (legacy) | OK |
| Локальний сервер | `/health` ok (Postgres + Redis), `/crm` 200, `/tg/` 200, `/api/catalog` 200, CRM API: 401 без токена, 200 з токеном власника |
| Міграції на порожній БД | OK, схема = `schema.prisma` (`prisma migrate diff`: No difference) |
| Міграції на копії стану production | без повторного застосування, `Database schema is up to date` |
| Негативні перевірки | `test:migrations` падає на старому `10_stock_flag`; `test:threads-pause` падає, якщо прибрати перевірку паузи |

## Чого ще немає

Лінтер (ESLint у проєкті не налаштований), E2E-тести інтерфейсу CRM у браузері, навантажувальні тести,
перевірка відновлення з реальної копії production-БД (чекає T-03), тести на тестовому середовищі Railway (T-09).
