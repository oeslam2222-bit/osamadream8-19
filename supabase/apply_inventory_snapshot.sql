-- =============================================================================
--  apply_inventory_snapshot — كتابة رصيد المخزون الجاي من Dynamics 365
-- =============================================================================
--  الفلو المجدول (Power Automate) بيقرأ المخزون من D365 وبيبعت للـEdge Function
--  `inventory-sync`، والدالة دي هي اللي بتكتب الأرقام فعليًا في `products`.
--
--  ليه دالة SQL مكان تحديث صف صف من الـEdge Function؟
--    الدفعة ممكن تكون آلاف الأصناف × 8 مخازن. تحديث صف صف من الـJS = آلاف
--    الـround trips. الدالة دي بتاخد الدفعة كلها في نداء واحد.
--
--  بنية كل عنصر (الـEdge Function هي اللي بتطبّع اسم المخزن قبل ما تنادي):
--    {
--      "code": "1000067",              -- products.code
--      "scope": "branch" | "main",     -- فرع عادي / المخزن المركزي
--      "warehouse_key": "فرع القاهرة", -- مفتاح المخزن كما التطبيق بيقرأه
--      "on_hand": 120,                 -- الرصيد الفعلي
--      "reserved": 110,                -- المتاح للطلب (اختياري → يساوي on_hand)
--      "unit": "carton" | "piece"      -- الوحدة (اختياري → carton)
--    }
--
--  الوحدة: لو الفلو بعت "piece"، القيمة بتتقسم على شدة الكرتونة
--  (`products.carton_quantity`) قبل الحفظ — فالتطبيق بيحسب بالكرتونة دايمًا.
--
--  التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

-- 1) فهرس على الكود — الدالة بتدوّر بالكود لكل صنف.
CREATE INDEX IF NOT EXISTS idx_products_code ON public.products (code);

-- 2) الدالة
CREATE OR REPLACE FUNCTION public.apply_inventory_snapshot(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item        jsonb;
  v_code        text;
  v_scope       text;
  v_key         text;
  v_on_hand     numeric;
  v_reserved    numeric;
  v_unit        text;
  v_factor      numeric;
  v_is_own_row  boolean;
  v_rows        integer;
  v_updated     integer := 0;
  v_missing     jsonb := '[]'::jsonb;
  v_missing_cnt integer := 0;
  v_max_report  constant integer := 200;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items لازم يكون JSON array';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_code     := btrim(coalesce(v_item ->> 'code', ''));
    v_scope    := lower(btrim(coalesce(v_item ->> 'scope', '')));
    v_key      := btrim(coalesce(v_item ->> 'warehouse_key', ''));
    v_unit     := lower(btrim(coalesce(v_item ->> 'unit', 'carton')));
    v_on_hand  := greatest(0, coalesce(nullif(v_item ->> 'on_hand', '')::numeric, 0));
    v_reserved := nullif(v_item ->> 'reserved', '')::numeric;
    IF v_reserved IS NOT NULL THEN
      v_reserved := greatest(0, v_reserved);
    END IF;

    -- بيانات ناقصة → تتسجّل في التقرير وما تتكتبش.
    IF v_code = '' OR v_key = '' OR v_scope NOT IN ('branch', 'main') THEN
      IF v_missing_cnt < v_max_report THEN
        v_missing := v_missing || to_jsonb(coalesce(nullif(v_code, ''), '(بدون كود)'));
        v_missing_cnt := v_missing_cnt + 1;
      END IF;
      CONTINUE;
    END IF;

    -- هل الصف ده بيخص نفس الفرع؟ (الصفوف ممكن تكون لكل فرع، أو صف واحد
    -- لكل كود وبيقرا من branch_stocks — الحالتين مدعومتين)
    SELECT btrim(coalesce(branch_name, '')) <> ''
           AND (
             btrim(branch_name) = v_key
             OR btrim(replace(branch_name, 'فرع ', '')) = btrim(replace(v_key, 'فرع ', ''))
           ),
           coalesce(nullif(carton_quantity, 0), 1)
      INTO v_is_own_row, v_factor
      FROM products
     WHERE code = v_code
     LIMIT 1;

    -- الصنف مش موجود في الكتالوج → تقرير (مش خطأ يوقف الدفعة)
    IF v_is_own_row IS NULL THEN
      IF v_missing_cnt < v_max_report THEN
        v_missing := v_missing || to_jsonb(v_code);
        v_missing_cnt := v_missing_cnt + 1;
      END IF;
      CONTINUE;
    END IF;

    -- الوحدة: القطعة بتتقسم على شدة الكرتونة قبل الحفظ.
    IF v_unit IN ('piece', 'pieces', 'pcs', 'unit', 'قطعة', 'قطعه') AND v_factor > 1 THEN
      v_on_hand  := round(v_on_hand / v_factor, 2);
      v_reserved := round(v_reserved / v_factor, 2);
    END IF;

    IF v_scope = 'main' THEN
      -- المخزن المركزي (أكتوبر): عمودين مخصّصين + خريطة الفروع
      UPDATE products
         SET main_warehouse_actual   = v_on_hand,
             main_warehouse_reserved = coalesce(v_reserved, v_on_hand),
             branch_stocks           = jsonb_set(
                                          coalesce(branch_stocks, '{}'::jsonb),
                                          ARRAY[v_key],
                                          to_jsonb(v_on_hand),
                                          true
                                        ),
             updated_at              = now()
       WHERE code = v_code;
    ELSE
      -- فرع: خريطة الفروع دايمًا، والأعمدة المفردة للصف اللي بيخص الفرع ده
      UPDATE products
         SET branch_stocks = jsonb_set(
                               coalesce(branch_stocks, '{}'::jsonb),
                               ARRAY[v_key],
                               to_jsonb(v_on_hand),
                               true
                             ),
             branch_stock_actual   = CASE WHEN v_is_own_row THEN v_on_hand ELSE branch_stock_actual END,
             branch_stock_reserved = CASE
                                       WHEN v_is_own_row THEN coalesce(v_reserved, v_on_hand)
                                       ELSE branch_stock_reserved
                                     END,
             stock                 = CASE WHEN v_is_own_row THEN v_on_hand ELSE stock END,
             updated_at            = now()
       WHERE code = v_code;
    END IF;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows > 0 THEN
      v_updated := v_updated + v_rows;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'updated', v_updated,
    'missing_codes', v_missing,
    'missing_count', v_missing_cnt
  );
END;
$$;

-- 3) الصلاحيات: السيرفر بس (service_role). مفيش وصول من المتصفح.
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.apply_inventory_snapshot(jsonb) TO service_role;

COMMENT ON FUNCTION public.apply_inventory_snapshot(jsonb) IS
  'يكتب رصيد المخزون الوارد من Dynamics 365 في products (فرع/مركزي) — service_role فقط.';
