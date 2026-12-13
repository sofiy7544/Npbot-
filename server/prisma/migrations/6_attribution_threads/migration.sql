-- Етап 7 (лише додає): джерело TIKTOK, utm/landing/callback у замовленнях, підпис Threads,
-- чернетки відповідей, «Threads-спостерігач» (знайдені пости, пам'ять, наші коментарі).
-- Існуючі дані не змінюються.

-- AlterEnum
ALTER TYPE "OrderSource" ADD VALUE 'TIKTOK';

-- AlterTable
ALTER TABLE "ContentPost" ADD COLUMN     "threadsCaption" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "callback" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "landing" TEXT,
ADD COLUMN     "utm" JSONB;

-- CreateTable
CREATE TABLE "ReplyDraft" (
    "id" BIGSERIAL NOT NULL,
    "conversationId" BIGINT NOT NULL,
    "replyToId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "sentId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ThreadsObserved" (
    "id" BIGSERIAL NOT NULL,
    "mediaId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'POST',
    "rootId" TEXT,
    "parentId" TEXT,
    "username" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "permalink" TEXT,
    "postedAt" TIMESTAMP(3),
    "topic" TEXT,
    "rank" INTEGER,
    "hasReplies" BOOLEAN NOT NULL DEFAULT false,
    "likes" INTEGER,
    "replies" INTEGER,
    "audience" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "skipReason" TEXT,
    "analyzedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ThreadsObserved_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ThreadsInsight" (
    "id" BIGSERIAL NOT NULL,
    "pattern" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "example" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[],
    "score" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "sources" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ThreadsInsight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ThreadsComment" (
    "id" BIGSERIAL NOT NULL,
    "observedId" BIGINT,
    "targetId" TEXT NOT NULL,
    "rootId" TEXT NOT NULL,
    "targetUsername" TEXT NOT NULL,
    "targetText" TEXT NOT NULL DEFAULT '',
    "targetLink" TEXT,
    "lang" TEXT,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "insightIds" TEXT[],
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "mediaId" TEXT,
    "permalink" TEXT,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "replies" INTEGER NOT NULL DEFAULT 0,
    "metricsAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "error" TEXT,
    "tgMessages" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ThreadsComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReplyDraft_conversationId_status_idx" ON "ReplyDraft"("conversationId", "status");

-- CreateIndex
CREATE INDEX "ReplyDraft_status_createdAt_idx" ON "ReplyDraft"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ThreadsObserved_mediaId_key" ON "ThreadsObserved"("mediaId");

-- CreateIndex
CREATE INDEX "ThreadsObserved_status_createdAt_idx" ON "ThreadsObserved"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ThreadsObserved_rootId_idx" ON "ThreadsObserved"("rootId");

-- CreateIndex
CREATE INDEX "ThreadsObserved_kind_analyzedAt_idx" ON "ThreadsObserved"("kind", "analyzedAt");

-- CreateIndex
CREATE INDEX "ThreadsInsight_enabled_score_idx" ON "ThreadsInsight"("enabled", "score");

-- CreateIndex
CREATE INDEX "ThreadsComment_status_createdAt_idx" ON "ThreadsComment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ThreadsComment_targetUsername_publishedAt_idx" ON "ThreadsComment"("targetUsername", "publishedAt");

-- CreateIndex
CREATE INDEX "ThreadsComment_rootId_idx" ON "ThreadsComment"("rootId");

-- CreateIndex
CREATE INDEX "Order_source_createdAt_idx" ON "Order"("source", "createdAt");

-- CreateIndex
CREATE INDEX "Order_callback_createdAt_idx" ON "Order"("callback", "createdAt");

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

