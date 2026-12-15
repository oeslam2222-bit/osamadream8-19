-- =============================================================================
-- باركود لكل وحدة (product_barcodes) — هوية الصنف في Dynamics 365
-- -----------------------------------------------------------------------------
-- السبب:
--   • D365 بيحدد المنتج من الباركود فقط ويتجاهل ItemNumber — باركود غلط ينزّل
--     منتج تاني. (اختبار حقيقي: كود شاي + باركود "0" نزّل "حلة ضغط".)
--   • الصنف الواحد ممكن يكون له أكتر من باركود (كرتونة / قطعة / طقم)، وجدول
--     products فيه عمود باركود واحد بس — مش كافي.
--   • الباركود **سري**: ممنوع يوصل للمتصفح (شاشة، PDF، إيميل، Network، console).
--     فهو مقفول تماماً عن anon/authenticated، ومقروء بـ service_role فقط
--     (Edge Function).
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

-- 1) جدول الباركود لكل وحدة -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.product_barcodes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_code  text NOT NULL,
  barcode       text NOT NULL,
  unit          text NOT NULL,
  product_name  text,
  is_active     boolean NOT NULL DEFAULT true,
  -- "0" باركود حقيقي لبعض الأصناف ومطابق لها في D365 — يُسمح به لهذا الصف وحده.
  allow_zero_barcode boolean NOT NULL DEFAULT false,
  source        text NOT NULL DEFAULT 'sheet',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  -- الباركود نص دايماً: الأصفار البادئة محفوظة (لا تحويل رقمي إطلاقاً).
  CONSTRAINT product_barcodes_barcode_not_blank CHECK (btrim(barcode) <> ''),
  -- وحدات البيع المعتمدة فقط — نفس قيد products.sale_unit.
  CONSTRAINT product_barcodes_unit_check CHECK (unit IN ('طقم', 'قطعة', 'كرتونة')),
  -- الباركود لا يخص صنفين مختلفين أبداً.
  CONSTRAINT product_barcodes_barcode_unique UNIQUE (barcode)
);

-- 1أ) اللون والمقاس ----------------------------------------------------------
-- كود الصنف واحد لكل الألوان/المقاسات. الباركود هو اللي يختلف، فصف الباركود
-- لازم يحمل اللون والمقاس (لو موجودين) عشان الاختيار يبقى محدد مش تخمين.
ALTER TABLE public.product_barcodes
  ADD COLUMN IF NOT EXISTS color text,
  ADD COLUMN IF NOT EXISTS size text;

COMMENT ON COLUMN public.product_barcodes.color IS
  'لون الباركود: يختلف لنفس كود الصنف. فاضي = الباركود مش مرتبط بلون معين.';
COMMENT ON COLUMN public.product_barcodes.size IS
  'المقاس/الحجم للباركود. فاضي = غير مرتبط بمقاس معين.';

-- 1ب) ترقية جدول موجود (لو الملف اتنفذ قبل كده)
-- "0" كان مرفوضاً بالقيد القديم؛ بقى مسموحاً **فقط** لو الصف معلَّم
-- allow_zero_barcode (الصنف اللي باركوده "0" فعلاً في D365).
ALTER TABLE public.product_barcodes
  ADD COLUMN IF NOT EXISTS allow_zero_barcode boolean NOT NULL DEFAULT false;

ALTER TABLE public.product_barcodes
  DROP CONSTRAINT IF EXISTS product_barcodes_barcode_not_zero;
ALTER TABLE public.product_barcodes
  DROP CONSTRAINT IF EXISTS product_barcodes_barcode_min_length;
ALTER TABLE public.product_barcodes
  DROP CONSTRAINT IF EXISTS product_barcodes_barcode_valid;

-- قاعدة واحدة: فاضي ممنوع؛ أقل من 4 خانات ممنوع إلا "0" بإذن صريح للصف.
-- UNIQUE(barcode) زي ما هو → "0" يخص صنفاً واحداً فقط.
ALTER TABLE public.product_barcodes
  ADD CONSTRAINT product_barcodes_barcode_valid CHECK (
    btrim(barcode) <> ''
    AND (
      char_length(btrim(barcode)) >= 4
      OR (allow_zero_barcode AND btrim(barcode) = '0')
    )
  );

-- 2) الفهارس ---------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_product_barcodes_product_code
  ON public.product_barcodes (product_code);

-- صنف + وحدة + لون + مقاس = باركود واحد فقط لكل صف نشط.
-- (الصنف الواحد له باركود كرتونة وباركود قطعة، ولكل لون باركوده.)
DROP INDEX IF EXISTS idx_product_barcodes_product_unit_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_barcodes_variant_active
  ON public.product_barcodes (
    product_code,
    unit,
    lower(btrim(coalesce(color, ''))),
    lower(btrim(coalesce(size, '')))
  )
  WHERE is_active;

-- 3) updated_at تلقائي ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.touch_product_barcodes_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_product_barcodes_updated_at ON public.product_barcodes;
CREATE TRIGGER trg_product_barcodes_updated_at
  BEFORE UPDATE ON public.product_barcodes
  FOR EACH ROW EXECUTE FUNCTION public.touch_product_barcodes_updated_at();

-- 4) القفل: لا وصول للمتصفح ------------------------------------------------
ALTER TABLE public.product_barcodes ENABLE ROW LEVEL SECURITY;

-- مفيش أي policy → anon/authenticated ممنوعين تماماً. service_role بيتخطى RLS.
REVOKE ALL ON public.product_barcodes FROM anon, authenticated;

COMMENT ON TABLE public.product_barcodes IS
  'باركود لكل وحدة بيع — سري: service_role فقط. المصدر الوحيد لهوية الصنف في Dynamics.';
COMMENT ON COLUMN public.product_barcodes.product_code IS
  'ItemNumber في Dynamics (products.code).';
COMMENT ON COLUMN public.product_barcodes.barcode IS
  'الباركود كنص — الأصفار البادئة محفوظة. لا يُعاد للمتصفح أبداً.';
COMMENT ON COLUMN public.product_barcodes.unit IS
  'وحدة الباركود نفسه: طقم / قطعة / كرتونة.';
COMMENT ON COLUMN public.product_barcodes.allow_zero_barcode IS
  'true = باركود هذا الصف هو "0" فعلاً ومطابق لصنفه في D365 — يسمح به التحقق. أي صنف آخر بباركود "0" يفضل مرفوض.';

-- 5) علم للعميل بدل الباركود نفسه ------------------------------------------
-- المتصفح كان بيقرأ products.barcode كامل. بقى بيقرأ has_barcode (true/false)
-- بس، عشان الباركود ما يظهرش في Network tab ولا في الـ bundle.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS has_barcode boolean
  GENERATED ALWAYS AS (
    barcode IS NOT NULL AND btrim(barcode) <> ''
  ) STORED;

COMMENT ON COLUMN public.products.has_barcode IS
  'true لو للصنف باركود مسجّل (بما فيه "0" الحقيقي) — للعرض فقط. الباركود نفسه لا يُرسل للمتصفح، وقبول "0" أو رفضه يحسمه allow_zero_barcode في product_barcodes على السيرفر.';

-- 6) دالة آمنة للمتصفح: ترجع وحدات البيع المسجّلة لكل كود صنف فقط — بدون أي باركود
CREATE OR REPLACE FUNCTION public.get_active_barcode_units()
RETURNS TABLE (
  product_code text,
  units text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    pc.product_code,
    ARRAY(
      SELECT u.unit
      FROM public.product_barcodes u
      WHERE btrim(u.product_code) = pc.product_code
        AND u.is_active = true
      GROUP BY u.unit
      ORDER BY
        CASE u.unit WHEN 'طقم' THEN 1 WHEN 'كرتونة' THEN 2 WHEN 'قطعة' THEN 3 ELSE 4 END
    ) AS units
  FROM (
    SELECT DISTINCT btrim(pb.product_code) AS product_code
    FROM public.product_barcodes pb
    WHERE pb.is_active = true
      AND btrim(coalesce(pb.product_code, '')) <> ''
  ) AS pc;
$$;

REVOKE ALL ON FUNCTION public.get_active_barcode_units() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_barcode_units() TO authenticated;

-- 6ب) نفس الفكرة لكن بالتفصيل: وحدة + لون + مقاس لكل كود صنف — بدون باركود
-- الواجهة بتعرض الوحدات/الألوان/المقاسات المتاحة للمندوب والعميل، والاختيار
-- اللي بيتحدد هنا هو اللي بيتبعت للسيرفر عشان يجيب الباركود الصح.
CREATE OR REPLACE FUNCTION public.get_active_barcode_variants()
RETURNS TABLE (
  product_code text,
  unit text,
  color text,
  size text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT product_code, unit, color, size
  FROM (
    SELECT DISTINCT
      btrim(pb.product_code) AS product_code,
      pb.unit::text AS unit,
      nullif(btrim(coalesce(pb.color, '')), '') AS color,
      nullif(btrim(coalesce(pb.size, '')), '') AS size
    FROM public.product_barcodes pb
    WHERE pb.is_active = true
      AND btrim(coalesce(pb.product_code, '')) <> ''
  ) AS t
  ORDER BY
    product_code,
    CASE unit WHEN 'طقم' THEN 1 WHEN 'كرتونة' THEN 2 WHEN 'قطعة' THEN 3 ELSE 4 END,
    color NULLS LAST,
    size NULLS LAST;
$$;

REVOKE ALL ON FUNCTION public.get_active_barcode_variants() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_barcode_variants() TO authenticated;

-- 7) تحقق بعد التشغيل (اختياري — اقرأ النتيجة فقط) ---------------------------
-- select count(*) as barcode_rows, count(distinct product_code) as products from public.product_barcodes;
-- select product_code, unit, count(*) from public.product_barcodes
--   group by 1, 2 having count(*) > 1;
