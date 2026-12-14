# StanSmay CRM — резервні копії й відновлення

## Поточний стан (15.12.2026)

- **Резервних копій production-БД немає.** Railway-знімки томів доступні лише на тарифі Pro
  (`Manual backups and backup schedules are only available for Pro workspaces`).
- Код: повна копія всіх гілок — `~/StanSmay-CRM/backups/code/*.bundle` (перевірено `git bundle verify`).
- Налаштування Railway (сервіси, деплої, **лише назви** змінних) — `~/StanSmay-CRM/backups/config/`.

## Варіанти копії БД

| Варіант | Як | Плюси / мінуси |
|---|---|---|
| A. SSH-ключ Railway | `railway ssh -s Postgres -- pg_dump …` → файл на Mac | безкоштовно, production не змінюється; потрібно зареєструвати SSH-ключ в акаунті Railway (можна відкликати) |
| B. Тариф Pro | автоматичні знімки томів за розкладом | найпростіше на щодень; платно |
| C. Тимчасовий TCP-проксі | увімкнути публічний доступ до Postgres на час копії | змінює мережеві налаштування production — не рекомендовано |

Рекомендація: A зараз (разова копія + перевірка), потім B або щоденний `pg_dump` за розкладом.

## Відновлення (перевіряти після кожної копії)

```bash
source ~/StanSmay-CRM/tools/env.sh
createdb -h localhost -p 55432 -U stansmay restore_check
pg_restore -h localhost -p 55432 -U stansmay -d restore_check --no-owner <файл>.dump
# порівняти кількість рядків ключових таблиць з production (Order, Customer, Product, StockMovement)
```

Відновлення **з нуля** (нова БД без даних) — `npx prisma migrate deploy` (працює після виправлення `10_stock_flag`, `e6f8479`).

## Відкат коду

Railway → сервіс `Npbot-` → Deployments → попередній SUCCESS → Redeploy. Остання стабільна версія до робіт: `046f765`
(тег `production-2026-12-15` у локальному клоні).
