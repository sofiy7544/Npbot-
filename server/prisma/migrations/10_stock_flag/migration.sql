-- Етап 13: одноразова корекція наявності. Товари з обліком залишків і вільним залишком > 0,
-- у яких лишився знятий прапорець «в наявності» (з імпорту каталогу), знову доступні до продажу.
-- Схема не змінюється. Товари без обліку (stockQty IS NULL) і з нульовим залишком не чіпаємо.
UPDATE "Product"
SET "inStock" = true, "updatedAt" = CURRENT_TIMESTAMP
WHERE "inStock" = false
  AND "stockQty" IS NOT NULL
  AND "stockQty" - "reservedQty" > 0;
