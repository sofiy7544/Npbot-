-- Social Browser: лише нові таблиці. Наявні дані не змінюються.
CREATE TABLE IF NOT EXISTS "SocialHelper" (
    "id" BIGSERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "version" TEXT,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "SocialHelper_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SocialHelper_tokenHash_key" ON "SocialHelper"("tokenHash");

CREATE TABLE IF NOT EXISTS "SocialAccount" (
    "id" BIGSERIAL NOT NULL,
    "platform" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "username" TEXT NOT NULL DEFAULT '',
    "displayName" TEXT,
    "profileUrl" TEXT,
    "avatarUrl" TEXT,
    "profileKey" TEXT NOT NULL,
    "helperId" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
    "statusNote" TEXT,
    "browserOpen" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckAt" TIMESTAMP(3),
    "lastActivityAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "SocialAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SocialAccount_profileKey_key" ON "SocialAccount"("profileKey");
CREATE INDEX IF NOT EXISTS "SocialAccount_platform_deletedAt_idx" ON "SocialAccount"("platform", "deletedAt");

CREATE TABLE IF NOT EXISTS "SocialCommand" (
    "id" BIGSERIAL NOT NULL,
    "accountId" BIGINT NOT NULL,
    "helperId" BIGINT,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "result" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "takenAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    CONSTRAINT "SocialCommand_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SocialCommand_status_createdAt_idx" ON "SocialCommand"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "SocialCommand_accountId_createdAt_idx" ON "SocialCommand"("accountId", "createdAt");

CREATE TABLE IF NOT EXISTS "SocialAccountEvent" (
    "id" BIGSERIAL NOT NULL,
    "accountId" BIGINT NOT NULL,
    "kind" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "actor" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SocialAccountEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SocialAccountEvent_accountId_at_idx" ON "SocialAccountEvent"("accountId", "at");

DO $$ BEGIN
  ALTER TABLE "SocialCommand" ADD CONSTRAINT "SocialCommand_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SocialAccountEvent" ADD CONSTRAINT "SocialAccountEvent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
