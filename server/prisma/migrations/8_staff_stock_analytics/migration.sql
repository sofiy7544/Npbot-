-- Етап 9 (лише додає): логіни менеджерів (блокування після невдалих спроб, сесії, які можна завершити),
-- склад (резерв, поріг «мало», рух товару, інвентаризація) і ціни конкурентів для «Аналітики».
-- Наявні дані не змінюються: нові колонки nullable або з DEFAULT; прапорець inStock і stockQty працюють як раніше.
-- Режими Telegram-чатів (Posta, Чеки, ПОСТАВКИ — «Спостереження») ця міграція НЕ чіпає.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "stockState" TEXT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "lowStockAlertedAt" TIMESTAMP(3),
ADD COLUMN     "lowStockThreshold" INTEGER,
ADD COLUMN     "reservedQty" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "StaffUser" ADD COLUMN     "failedLogins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "sessionsRevokedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CrmSession" (
    "id" TEXT NOT NULL,
    "staffId" BIGINT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "CrmSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" BIGSERIAL NOT NULL,
    "productId" BIGINT NOT NULL,
    "sku" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "stockAfter" INTEGER,
    "reservedAfter" INTEGER NOT NULL DEFAULT 0,
    "orderId" BIGINT,
    "inventoryId" BIGINT,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "actorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryCount" (
    "id" BIGSERIAL NOT NULL,
    "key" TEXT,
    "period" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "source" TEXT NOT NULL,
    "deliveredTo" JSONB NOT NULL DEFAULT '[]',
    "createdBy" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "report" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryLine" (
    "id" BIGSERIAL NOT NULL,
    "inventoryId" BIGINT NOT NULL,
    "productId" BIGINT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" INTEGER NOT NULL DEFAULT 0,
    "expected" INTEGER,
    "counted" INTEGER,
    "diff" INTEGER,
    "countedBy" TEXT,
    "countedAt" TIMESTAMP(3),

    CONSTRAINT "InventoryLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitorOffer" (
    "id" BIGSERIAL NOT NULL,
    "competitor" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,
    "productSku" TEXT,
    "title" TEXT,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitorOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmSession_staffId_revokedAt_idx" ON "CrmSession"("staffId", "revokedAt");

-- CreateIndex
CREATE INDEX "StockMovement_productId_createdAt_idx" ON "StockMovement"("productId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_orderId_idx" ON "StockMovement"("orderId");

-- CreateIndex
CREATE INDEX "StockMovement_kind_createdAt_idx" ON "StockMovement"("kind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryCount_key_key" ON "InventoryCount"("key");

-- CreateIndex
CREATE INDEX "InventoryCount_status_createdAt_idx" ON "InventoryCount"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryLine_inventoryId_productId_key" ON "InventoryLine"("inventoryId", "productId");

-- CreateIndex
CREATE INDEX "CompetitorOffer_productSku_idx" ON "CompetitorOffer"("productSku");

-- CreateIndex
CREATE INDEX "CompetitorOffer_seenAt_idx" ON "CompetitorOffer"("seenAt");

-- AddForeignKey
ALTER TABLE "CrmSession" ADD CONSTRAINT "CrmSession_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryLine" ADD CONSTRAINT "InventoryLine_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "InventoryCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Резерв під відкриті замовлення (Нові / Підтверджені), які вже є в базі: щоб «Вільно» на складі було правдивим
-- з першого дня. Лише запис у журнал руху й лічильник reservedQty; stockQty (фізичний залишок) не змінюється.
INSERT INTO "StockMovement" ("productId", "sku", "kind", "qty", "reserved", "stockAfter", "reservedAfter", "orderId", "reason", "actor", "actorName")
SELECT p."id", p."sku", 'reserve', 0, SUM(i."qty")::int, p."stockQty", 0, o."id", 'Резерв під відкрите замовлення (міграція етапу 9)', 'system:migration', 'Система'
FROM "OrderItem" i
JOIN "Order" o ON o."id" = i."orderId"
JOIN "Product" p ON p."sku" = i."sku"
WHERE o."status" IN ('NEW', 'CONFIRMED') AND o."stockState" IS NULL
GROUP BY p."id", p."sku", p."stockQty", o."id";

UPDATE "Product" p SET "reservedQty" = r.total
FROM (
  SELECT "productId", SUM("reserved")::int AS total FROM "StockMovement" WHERE "actor" = 'system:migration' GROUP BY "productId"
) r
WHERE p."id" = r."productId";

UPDATE "StockMovement" m SET "reservedAfter" = p."reservedQty"
FROM "Product" p
WHERE m."productId" = p."id" AND m."actor" = 'system:migration';

UPDATE "Order" SET "stockState" = 'RESERVED' WHERE "status" IN ('NEW', 'CONFIRMED') AND "stockState" IS NULL;
