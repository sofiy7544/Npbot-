-- Етап 13: одноразова корекція наявності. Товари з обліком залишків і вільним залишком > 0,
-- у яких лишився знятий прапорець «в наявності» (з імпорту каталогу), знову доступні до продажу.
-- Схема не змінюється. Товари без обліку (stockQty IS NULL) і з нульовим залишком не чіпаємо.
--
-- Prisma сортує папки міграцій за алфавітом, тож «10_stock_flag» іде одразу після «0_init»,
-- ДО «2_control_center», де створюється таблиця "Product". На порожній базі (відновлення з нуля,
-- нове тестове середовище) звичайний UPDATE падав: relation "Product" does not exist.
-- Тому корекція виконується лише тоді, коли таблиця вже є (production, де її застосовано 13.12.2026).
-- На порожній базі вона нічого не робить — там і виправляти нічого.
DO $$
BEGIN
  IF to_regclass('"Product"') IS NOT NULL THEN
    UPDATE "Product"
    SET "inStock" = true, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "inStock" = false
      AND "stockQty" IS NOT NULL
      AND "stockQty" - "reservedQty" > 0;
  END IF;
END $$;
