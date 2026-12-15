# StanSmay CRM — журнал змін

## 2026-12-15 — гілка `dev/stansmay-crm` (не задеплоєно, чекає погодження)

| Коміт | Що | Чому | Файли | Тести |
|---|---|---|---|---|
| `e6f8479` | Міграція `10_stock_flag` під захистом `to_regclass`; тест порядку міграцій | БД не відновлювалась з нуля | `prisma/migrations/10_stock_flag/migration.sql`, `scripts/migrations-order.test.ts`, `package.json`, `CLAUDE.md` | `test:migrations` 58/58; порожня БД; копія стану production |
| `0337510` | `ThreadsService.guard()`; тести паузи Threads | пауза не мала тестів | `ThreadsService.ts`, `main.ts`, `scripts/threads-pause.test.ts`, `package.json` | `test:threads-pause` 20/20 |
| `abc765f` | fastify 5.12.9, find-my-way 9.10.2, fast-uri 3.1.9, fast-copy 3.1.0 | вразливості (`npm audit`) | `package-lock.json` | `test:all` 1304/1304 |
| `1563798` | Документація `notes/crm/` | аудит і план | `notes/crm/*.md` | — |
| `c846194` | Склад: CRM не продає понад вільний залишок без підтвердження; попередження в замовленні; «Виручка» без повернень і відмов; приймальний тест `test:qa` | QA: P-21, P-22 | `crm-routes.ts`, `StockService.ts`, `DashboardService.ts`, `public/crm/app.js`, `i18n.js`, `scripts/qa-acceptance.ts`, `package.json` | `test:all` 1304/1304; `test:qa` 47/47 |
| `2a3eadd` | Синхронізація НП не відкриває закрите замовлення | QA: P-20, подвійне списання складу | `domain/order-status.ts`, `SyncOrderStatusesUseCase.ts`, тести | `test:orders` 57/57; `test:all` 1332/1332; `test:qa` 48/48 |
| `a1b51f5` | Без «Очікує оплату» на закритих; ліміт спроб — українською | QA: P-26, P-27 | `public/crm/app.js`, `server.ts`, `scripts/qa-acceptance.ts` | `test:all` 1332/1332; `test:qa` 49/49 |

## 2026-12-14 — production

| Коміт | Що |
|---|---|
| `af0a774`, `046f765` | Threads: при недійсному токені фонові задачі стають на паузу, одне сповіщення адмінам; новий токен знімає паузу. Задеплоєно, `threads.paused` у логах 23:17:56, далі без фонових помилок |
| 2026-12-15 | feat(crm-ui) | Редизайн, кроки 1–3: дизайн-система v2 (світла/темна), бічна панель з групами й згортанням, нова головна: період 1/7/30/90 днів, 6 карток зі зміною до попереднього періоду й міні-графіками, графік продажів, «Залишки», пошук і дзвіночок «Потрібна дія». Сервер: `GET /api/crm/dashboard/period`, `dashboard-rules.ts` (+23 тести). Прибуток чесно не рахується без собівартості. | `server/public/crm/*`, `DashboardService.ts`, `dashboard-rules*.ts`, `crm-routes.ts`, `scripts/stage11.test.ts` | test:all 1355/1355, test:qa 49/49 (чиста база) |
| 2026-12-15 | feat(crm-ui) | Редизайн, кроки 4–6: замовлення — перемикач Список / Таблиця / Канбан на комп'ютері (канбан: Нові → В роботі → Відправлені → Отримані, статус лише кнопкою дії, бо вона резервує й списує склад); клієнти — таблиця з сортуванням усієї бази (`GET /clients?sort=`), хронологія в картці; товари — сітка карток із фото, стан «Вільно / мало / немає». Телефон — без змін. | `server/public/crm/*`, `ClientService.ts`, `stage10-routes.ts`, `client-sort.test.ts` | test:all 1366/1366, test:qa 49/49 (чиста база) |
