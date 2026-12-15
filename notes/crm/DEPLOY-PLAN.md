# План выкладки в production (подготовлен 2026-12-15)

## Что выкладывается
Ветка `dev/stansmay-crm`, 8 коммитов поверх production `046f765` (тег `production-2026-12-15`):
`e6f8479`, `0337510`, `abc765f`, `1563798`, `c846194`, `2a3eadd`, `a1b51f5`, `07fd667` (+ этот план).
Это перемотка вперёд (fast-forward): живая ветка `claude/pensive-wozniak-n1yc27` с тех пор не менялась.

## Проверено перед выкладкой
| Проверка | Результат |
|---|---|
| Сборка `tsc -p tsconfig.json` | ✅ без ошибок |
| `test:all` | ✅ 1332 / 1332 |
| Независимая приёмка `test:qa` | ✅ 49 / 49 |
| Новые миграции базы | нет — схема базы не меняется |
| Изменённая миграция `10_stock_flag` на базе, где она уже применена (симуляция с контрольной суммой production) | ✅ `prisma migrate deploy` → «No pending migrations», код выхода 0, сервер стартует |
| Копия базы production | ✅ `backups/db/prod-2026-12-15.dump` (47 МБ, pg_dump 18.7, права 600, sha256 рядом); восстановлена в локальную базу `restore_check`: 41 таблица, количество строк совпадает с production по всем 41 |

## Как снимается копия базы (с 2026-12-15)
У Postgres на Railway нет внешнего адреса (только внутренний `postgres.railway.internal`),
`railway ssh` требует SSH-ключ, автоматические бэкапы Railway — только на тарифе Pro.
Владелец выбрал вариант 1: ключ `~/.ssh/railway_stansmay` (имя в Railway `stansmay-crm-backup`).
Команда: `railway ssh -i ~/.ssh/railway_stansmay -s Postgres -- sh -c 'pg_dump -U "$PGUSER" -d "$PGDATABASE" -Fc | base64 -w0' | base64 -D > prod-<дата>.dump`.
Отозвать ключ: `railway ssh keys remove stansmay-crm-backup`. Варианты были:
1. Зарегистрировать SSH-ключ этого Mac в Railway → `pg_dump` внутри контейнера, файл скачивается сюда.
2. Временно включить TCP Proxy у сервиса Postgres → `pg_dump` отсюда → выключить прокси.
3. Тариф Pro → встроенные бэкапы Railway.

## Шаги выкладки (после «да» владельца)
1. ✅ Копия базы сделана и проверена (повторить, если с момента копии прошло больше часа).
2. Владелец входит в GitHub (`gh auth login`, вход в браузере — пароль вводит сам).
3. `git push origin dev/stansmay-crm` (рабочая ветка), затем
   `git push origin dev/stansmay-crm:claude/pensive-wozniak-n1yc27` — Railway собирает автоматически.
4. Проверка: статус деплоя SUCCESS, `/health` 200, логи без новых ошибок 15 минут, CRM открывается, вход работает.

## Откат
Railway → Npbot- → Deployments → деплой `046f765` → Redeploy (1–2 минуты, база не затрагивается).
В git: `git push -f origin production-2026-12-15:claude/pensive-wozniak-n1yc27` — только с согласия владельца.
