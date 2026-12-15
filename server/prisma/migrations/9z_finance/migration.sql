-- Фінанси: собівартість (історія) і витрати. Лише нові таблиці — наявні дані не змінюються.
CREATE TABLE IF NOT EXISTS "ProductCostChange" (
    "id" BIGSERIAL NOT NULL,
    "sku" TEXT NOT NULL,
    "cost" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "actor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductCostChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ProductCostChange_sku_createdAt_idx" ON "ProductCostChange"("sku", "createdAt");

CREATE TABLE IF NOT EXISTS "Expense" (
    "id" BIGSERIAL NOT NULL,
    "day" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "actor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Expense_deletedAt_day_idx" ON "Expense"("deletedAt", "day");
