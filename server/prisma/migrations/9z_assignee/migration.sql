-- Етап 7: відповідальний менеджер у замовленні й клієнті. Лише додає поля (nullable) — наявні дані не змінюються.
-- Назва «9z_…»: Prisma застосовує папки за алфавітом, тож ця йде після «9_stage10» (таблиці вже існують).
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "assigneeId" BIGINT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "assigneeId" BIGINT;

CREATE INDEX IF NOT EXISTS "Order_assigneeId_idx" ON "Order"("assigneeId");
CREATE INDEX IF NOT EXISTS "Customer_assigneeId_idx" ON "Customer"("assigneeId");

ALTER TABLE "Order" ADD CONSTRAINT "Order_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
