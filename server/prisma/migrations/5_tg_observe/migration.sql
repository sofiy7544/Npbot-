-- Етап 5: режими Telegram-чатів (OFF | OBSERVE | ACTIVE) і журнал спостереження.
-- Лише додає тип, колонку й таблицю; наявні дані не видаляються.

-- CreateEnum
CREATE TYPE "TgChatMode" AS ENUM ('OFF', 'OBSERVE', 'ACTIVE');

-- AlterTable: нові чати — OFF (як і раніше: сповіщення вимкнені, доки власник не ввімкне).
ALTER TABLE "TelegramChat" ADD COLUMN "mode" "TgChatMode" NOT NULL DEFAULT 'OFF';
-- Для чого чат (на майбутнє): shipping — ТТН із постів, payments — чеки, supplies — склад.
ALTER TABLE "TelegramChat" ADD COLUMN "purpose" TEXT;

-- Групи, у яких бот уже є, працюють як до міграції.
UPDATE "TelegramChat" SET "mode" = 'ACTIVE' WHERE "isActive" = true;

-- Робочі чати магазину: лише спостереження («поки що не пиши в групи, тільки вивчай»).
-- Канал «Posta», група «Чеки(контроль оплаты)», супергрупа «ПОСТАВКИ». Сповіщення в них вимкнено.
INSERT INTO "TelegramChat" ("chatId", "title", "type", "isActive", "mode", "purpose", "addedBy", "updatedAt")
VALUES
  (-1002422353912, 'Posta', 'channel', true, 'OBSERVE', 'shipping', 'migration:5_tg_observe', CURRENT_TIMESTAMP),
  (-4855060591, 'Чеки(контроль оплаты)', 'group', true, 'OBSERVE', 'payments', 'migration:5_tg_observe', CURRENT_TIMESTAMP),
  (-1002611951728, 'ПОСТАВКИ', 'supergroup', true, 'OBSERVE', 'supplies', 'migration:5_tg_observe', CURRENT_TIMESTAMP)
ON CONFLICT ("chatId") DO UPDATE SET
  "mode" = 'OBSERVE',
  "purpose" = EXCLUDED."purpose",
  "notifyOrders" = false,
  "notifyDialogs" = false,
  "notifyContent" = false,
  "updatedAt" = CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "ObservedMessage" (
    "id" BIGSERIAL NOT NULL,
    "chatId" BIGINT NOT NULL,
    "messageId" INTEGER NOT NULL,
    "editDate" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "fromId" BIGINT,
    "fromName" TEXT,
    "authorSignature" TEXT,
    "text" TEXT,
    "caption" TEXT,
    "hasPhoto" BOOLEAN NOT NULL DEFAULT false,
    "raw" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ObservedMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ObservedMessage_chatId_messageId_editDate_key" ON "ObservedMessage"("chatId", "messageId", "editDate");

-- CreateIndex
CREATE INDEX "ObservedMessage_chatId_id_idx" ON "ObservedMessage"("chatId", "id");
