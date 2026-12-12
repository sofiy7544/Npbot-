-- AlterTable
ALTER TABLE "StaffUser" ADD COLUMN     "prefs" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "IntegrationSecret" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationSecret_pkey" PRIMARY KEY ("key")
);


-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "tgUserId" BIGINT;

-- CreateIndex
CREATE UNIQUE INDEX "Customer_tgUserId_key" ON "Customer"("tgUserId");

