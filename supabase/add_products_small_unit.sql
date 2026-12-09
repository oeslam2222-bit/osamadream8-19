-- =============================================================================
-- عمود "الوحدة الصغيرة" (الوحده 2) على جدول products (طقم / قطعة)
-- -----------------------------------------------------------------------------
-- السبب: في نظام الوحدتين (الوحده 1 + الوحده 2) مثل:
--   • كرتونة + طقم → الوحده 1 = كرتونة، الوحده 2 = طقم (السعر للقطعة/الطقم الأصغر،
--     والوحدة الأكبر = السعر × الشدة).
--   • طقم + قطعة  → الوحده 1 = طقم، الوحده 2 = قطعة.
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

ALTER TABLE products ADD COLUMN IF NOT EXISTS small_unit text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_small_unit_check'
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT products_small_unit_check
      CHECK (small_unit IS NULL OR small_unit IN ('طقم', 'قطعة'));
  END IF;
END $$;

COMMENT ON COLUMN products.small_unit IS
  'الوحدة الصغيرة للصنف (الوحده 2): طقم أو قطعة — NULL للصنف ذي الوحدة الواحدة';
