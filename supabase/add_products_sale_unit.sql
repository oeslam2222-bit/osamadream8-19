-- =============================================================================
-- عمود "وحدة البيع" على جدول products (طقم / قطعة / كرتونة)
-- -----------------------------------------------------------------------------
-- السبب: كل صنف ليه وحدة بيع محددة، والوحدة دي لازم:
--   1) تتعرض للمستخدم في الكتالوج ونموذج التعديل.
--   2) تتبعت لـ Dynamics كـ SalesUnitSymbol في سطر أمر البيع.
--   3) تتحط تلقائيًا "كرتونة" لو الشيت الجديد مفيهوش قيمة للوحدة.
--
-- المعادلة مش بتتغير: سعر القطعة × الشدة = سعر الوحدة (طقم أو كرتونة).
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

ALTER TABLE products ADD COLUMN IF NOT EXISTS sale_unit text;

-- القيمة الافتراضية للصفوف القديمة: كرتونة (نفس منطق التطبيق).
UPDATE products
SET sale_unit = 'كرتونة'
WHERE sale_unit IS NULL OR TRIM(sale_unit) = '';

-- قيد اختياري: يمنع قيم غريبة غير الثلاث المسموحة.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'products_sale_unit_check'
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT products_sale_unit_check
      CHECK (sale_unit IS NULL OR sale_unit IN ('طقم', 'قطعة', 'كرتونة'));
  END IF;
END $$;

COMMENT ON COLUMN products.sale_unit IS
  'وحدة البيع للصنف: طقم / قطعة / كرتونة — تُرسل لـDynamics كـ SalesUnitSymbol';
