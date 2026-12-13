-- Етап 10 (лише додає): умови оплати як в Instagram (передоплата 200 ₴ для наложки, чек на перевірку),
-- воронка й передача менеджеру в діалогах, нагадування, база клієнтів (імпорт архіву, сегменти, аудиторія Meta),
-- лист очікування «Повідомити, коли з'явиться» і медіатека справжніх фото (байти в Postgres — диск Railway тимчасовий).
-- Наявні дані не змінюються: нові колонки nullable або з DEFAULT; старі замовлення мають prepayRequired = 0
-- (показуються й рахуються як раніше). Режими Telegram-чатів (Posta, Чеки, ПОСТАВКИ) ця міграція НЕ чіпає.

-- AlterTable
ALTER TABLE "ContentPost" ADD COLUMN     "mediaId" BIGINT;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "followUpAt" TIMESTAMP(3),
ADD COLUMN     "funnelAt" TIMESTAMP(3),
ADD COLUMN     "funnelStage" TEXT,
ADD COLUMN     "handoffAt" TIMESTAMP(3),
ADD COLUMN     "handoffReason" TEXT,
ADD COLUMN     "lossReason" TEXT,
ADD COLUMN     "optOut" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "receiptAt" TIMESTAMP(3),
ADD COLUMN     "requisitesSentAt" TIMESTAMP(3);

-- AlterTable: закреслена ціна прихована, доки власник не підтвердить її (oldPriceVerified = true)
ALTER TABLE "Product" ADD COLUMN     "oldPriceVerified" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "archiveOrders" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "favColors" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "firstContactAt" TIMESTAMP(3),
ADD COLUMN     "igLogin" TEXT,
ADD COLUMN     "igName" TEXT,
ADD COLUMN     "importedAt" TIMESTAMP(3),
ADD COLUMN     "lastContactAt" TIMESTAMP(3),
ADD COLUMN     "loginHint" TEXT,
ADD COLUMN     "lossReason" TEXT,
ADD COLUMN     "npBranch" TEXT,
ADD COLUMN     "optOut" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "phones" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "segments" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "segmentsAt" TIMESTAMP(3),
ADD COLUMN     "source" TEXT,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "prepayRequired" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "receiptAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WaitlistEntry" (
    "id" BIGSERIAL NOT NULL,
    "sku" TEXT NOT NULL,
    "productName" TEXT NOT NULL DEFAULT '',
    "color" TEXT,
    "tgChatId" BIGINT,
    "phone" TEXT,
    "name" TEXT,
    "source" TEXT NOT NULL,
    "conversationId" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "notifiedBy" TEXT,
    "error" TEXT,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaItem" (
    "id" BIGSERIAL NOT NULL,
    "data" BYTEA NOT NULL,
    "thumb" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "originalName" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "autopilot" BOOLEAN NOT NULL DEFAULT false,
    "site" BOOLEAN NOT NULL DEFAULT false,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WaitlistEntry_sku_notifiedAt_idx" ON "WaitlistEntry"("sku", "notifiedAt");

-- CreateIndex
CREATE INDEX "WaitlistEntry_createdAt_idx" ON "WaitlistEntry"("createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "MediaItem_hash_key" ON "MediaItem"("hash");

-- CreateIndex
CREATE INDEX "MediaItem_site_createdAt_idx" ON "MediaItem"("site", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "MediaItem_autopilot_idx" ON "MediaItem"("autopilot");

-- CreateIndex
CREATE INDEX "Conversation_funnelStage_followUpAt_idx" ON "Conversation"("funnelStage", "followUpAt");

-- CreateIndex
CREATE INDEX "Customer_source_idx" ON "Customer"("source");

