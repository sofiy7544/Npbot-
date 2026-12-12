-- CreateEnum
CREATE TYPE "ContentKind" AS ENUM ('STORY', 'POST');

-- CreateEnum
CREATE TYPE "ContentStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'REJECTED');

-- AlterTable
ALTER TABLE "TelegramChat" ADD COLUMN     "notifyContent" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ContentPost" (
    "id" BIGSERIAL NOT NULL,
    "kind" "ContentKind" NOT NULL,
    "channels" TEXT[],
    "productSku" TEXT,
    "headline" TEXT NOT NULL DEFAULT '',
    "subline" TEXT NOT NULL DEFAULT '',
    "caption" TEXT NOT NULL,
    "imageFile" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "slotKey" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "externalIds" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "createdBy" TEXT NOT NULL,
    "tgMessages" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdSpendDaily" (
    "accountId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "spend" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'UAH',
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "results" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdSpendDaily_pkey" PRIMARY KEY ("accountId","day")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContentPost_slotKey_key" ON "ContentPost"("slotKey");

-- CreateIndex
CREATE INDEX "ContentPost_status_scheduledAt_idx" ON "ContentPost"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "ContentPost_createdAt_idx" ON "ContentPost"("createdAt" DESC);

