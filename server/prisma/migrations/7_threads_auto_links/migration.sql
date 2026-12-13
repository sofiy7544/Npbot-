-- Етап 8 (лише додає): авто-відповіді під нашими постами Threads (позначки чернеток)
-- і пости Threads за посиланням. Існуючі дані не змінюються.

-- AlterTable
ALTER TABLE "ReplyDraft" ADD COLUMN     "auto" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "confidence" DOUBLE PRECISION,
ADD COLUMN     "handoff" TEXT,
ADD COLUMN     "intent" TEXT;

-- CreateIndex
CREATE INDEX "ReplyDraft_auto_status_idx" ON "ReplyDraft"("auto", "status");

-- CreateTable
CREATE TABLE "ThreadsLink" (
    "id" BIGSERIAL NOT NULL,
    "url" TEXT NOT NULL,
    "shortcode" TEXT NOT NULL,
    "username" TEXT,
    "mediaId" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "strongReplies" TEXT[],
    "drafts" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'WAITING_TEXT',
    "skipReason" TEXT,
    "learned" INTEGER NOT NULL DEFAULT 0,
    "usedDraft" INTEGER,
    "usedVia" TEXT,
    "usedAt" TIMESTAMP(3),
    "usedBy" TEXT,
    "commentId" BIGINT,
    "source" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "tgChatId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ThreadsLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ThreadsLink_shortcode_idx" ON "ThreadsLink"("shortcode");

-- CreateIndex
CREATE INDEX "ThreadsLink_status_createdAt_idx" ON "ThreadsLink"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ThreadsLink_usedAt_idx" ON "ThreadsLink"("usedAt");

-- «Авто-відповіді під нашими постами» — увімкнено на прохання власника («сам отправляй ответ»).
-- Вимкнути: CRM → Маркетинг → Threads → перемикач або «⛔ Зупинити все». Якщо власник уже обрав — не чіпаємо.
INSERT INTO "Setting" ("key", "value", "updatedBy", "updatedAt")
VALUES ('threadsReplies.auto', 'true'::jsonb, 'migration:7_threads_auto_links', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
