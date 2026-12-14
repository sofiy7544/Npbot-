# StanSmay CRM — журнал змін

## 2026-12-15 — гілка `dev/stansmay-crm` (не задеплоєно, чекає погодження)

| Коміт | Що | Чому | Файли | Тести |
|---|---|---|---|---|
| `e6f8479` | Міграція `10_stock_flag` під захистом `to_regclass`; тест порядку міграцій | БД не відновлювалась з нуля | `prisma/migrations/10_stock_flag/migration.sql`, `scripts/migrations-order.test.ts`, `package.json`, `CLAUDE.md` | `test:migrations` 58/58; порожня БД; копія стану production |
| `0337510` | `ThreadsService.guard()`; тести паузи Threads | пауза не мала тестів | `ThreadsService.ts`, `main.ts`, `scripts/threads-pause.test.ts`, `package.json` | `test:threads-pause` 20/20 |
| `abc765f` | fastify 5.12.9, find-my-way 9.10.2, fast-uri 3.1.9, fast-copy 3.1.0 | вразливості (`npm audit`) | `package-lock.json` | `test:all` 1304/1304 |

## 2026-12-14 — production

| Коміт | Що |
|---|---|
| `af0a774`, `046f765` | Threads: при недійсному токені фонові задачі стають на паузу, одне сповіщення адмінам; новий токен знімає паузу. Задеплоєно, `threads.paused` у логах 23:17:56, далі без фонових помилок |
