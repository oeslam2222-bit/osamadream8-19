-- =============================================================================
-- اعتماد باركود الصنف (products.barcode_approved)
-- -----------------------------------------------------------------------------
-- السبب: الباركود هو هوية الصنف في Dynamics 365 — الطلب من صنف بلا باركود
-- معتمد بينهزم أصلاً عند بوابة الإرسال (Barcode Mismatch/Missing) قبل أي
-- اتصال. فبنمنع المشكلة من عند الكتالوج:
--   • المندوب لا يرى الصنف «جاهزاً للطلب» بلا باركود معتمد
--     (isProductOrderable في src/services/barcodeGuard.ts).
--   • الصنف اللي `barcode_approved = false` (الإدارة ألغت اعتماده) ممنوع
--     مهما كان.
--
-- منطق القيم:
--   • TRUE  = معتمد (يُطلب).
--   • FALSE = غير معتمد (لا يُطلب) — INCLUDING صفحات جديدة أُضيفت باركودها
--             بعد تنفيذ الملف ده من غير ما تتعتمد.
--   • العمود ناقص أصلاً (الملف ده ما اتنفذش) → التطبيق يعامل كل صنف له
--             باركود كمعتمد (سلوك اليوم) — يعني تشغيل الملف ده اختياري لكن
--             من غيره مفيش أي بوابة جديدة.
--
-- التعبئة: كل الأصناف اللي ليها باركود فعلاً النهاردة تتعتبر معتمدة (الإدارة
-- شغّالة بيها دلوقتي) — محدش هيقف عن البيع. الأصناف بلا باركود تفضل FALSE
-- (أصلًا هتتقفل من بوابة "لا باركود").
--
-- RLS: مفيش سياسات جديدة — نفس جدول products وسياساته القائمة.
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode_approved boolean;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode_approved_at timestamptz;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode_approved_by text;

-- تعبئة ما قبل التشغيل: كل صنف ليه باركود مسجّل النهاردة = معتمد
-- (يعني: تشغيل الملف ده ما يوقفش أي بيع قائم).
UPDATE public.products
SET barcode_approved = true,
    barcode_approved_at = COALESCE(updated_at, now())
WHERE (barcode IS NOT NULL AND TRIM(barcode) <> '' AND barcode <> '0')
  AND barcode_approved IS NULL;

-- كل صنف بلا باركود (أو باركود placeholder "0") = غير معتمد صراحةً.
UPDATE public.products
SET barcode_approved = false
WHERE (barcode IS NULL OR TRIM(barcode) = '' OR barcode = '0')
  AND barcode_approved IS NULL;

COMMENT ON COLUMN public.products.barcode_approved IS
  'TRUE = باركود معتمد يُطلب للمندوب / FALSE = ممنوع الطلب / NULL = لم يُقيَّم';
COMMENT ON COLUMN public.products.barcode_approved_at IS
  'آخر وقت لاعتماد (أو إلغاء اعتماد) الباركود';
COMMENT ON COLUMN public.products.barcode_approved_by IS
  'اسم/معرّف من اعتمد الباركود آخر مرة';

-- فهرس صغير للإدارة: الأصناف اللي ليها باركود وما زالت غير معتمدة
-- (اللي المشرفين لازم يراجعوها) — استعلام الاعتماد من الكتالوج الإداري.
CREATE INDEX IF NOT EXISTS idx_products_barcode_pending_approval
  ON public.products (id)
  WHERE barcode IS NOT NULL AND barcode_approved IS DISTINCT FROM TRUE;
