-- Автопілот: формат поста Threads (корисний / продаючий) і результат перевірки після публікації.
-- Лише додає поля (nullable) — наявні дані не змінюються. «9z_…» — після створення таблиць.
ALTER TABLE "ContentPost" ADD COLUMN IF NOT EXISTS "threadsFormat" TEXT;
ALTER TABLE "ContentPost" ADD COLUMN IF NOT EXISTS "checkNote" TEXT;
