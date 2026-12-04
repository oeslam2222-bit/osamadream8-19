-- =============================================================================
--  apply_inventory_snapshot (v2) — كتابة رصيد المخزون الجاي من Dynamics 365
-- =============================================================================
--  بيستبدل الدالة اللي في apply_inventory_snapshot.sql. نفس الاسم ونفس المدخلات،
--  فالـEdge Function `inventory-sync` والفلو مش محتاجين أي تعديل.
--
--  التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (آمن يتشغّل أكتر من مرة).
--
--  الإصلاحات عن النسخة الأولى:
--
--  1) الموبايلات ما كانتش بتشوف الرصيد الجديد.
--     التطبيق ما بيسحبش الأصناف إلا لما "رقم الإصدار العام"
--     (orders.id = 'dream_app_global_sync_version_v1') يتغيّر، والدالة القديمة
--     كانت بتكتب في products بس. دلوقتي لو فيه صنف رصيده اتغيّر فعلاً، الدالة
--     بترفع رقم الإصدار (scope = products, forcePurge = false) فالأجهزة المفتوحة
--     بتسحب الأصناف المتغيّرة بس في خلال ثواني (realtime)، والباقي أول ما يفتح.
--
--  2) رصيد الفرع ما كانش بيظهر في الكتالوج.
--     الشيت بيكتب الفرع باسمين («فرع القاهرة» و«القاهرة»)، والدالة القديمة كانت
--     بتحدّث «فرع القاهرة» بس — وشاشة الكتالوج بتقرا «القاهرة» الأول، فكانت
--     بتعرض رقم الشيت القديم. دلوقتي الاسمين بيتحدّثوا. وأكتوبر: كل الأسماء
--     اللي الشيت بيكتبها بتتحدّث مع main_warehouse_actual.
--
--  3) الصنف اللي له أكتر من صف بنفس الكود (مقاسات/ألوان/صف لكل فرع):
--     القديمة كانت بتقرر "الصف ده بتاع الفرع ده؟" من أول صف بس وتطبّق القرار
--     على كل الصفوف، فرصيد فرع ممكن يتكتب في صف فرع تاني. ونفس الحكاية مع
--     شدة الكرتونة. دلوقتي القرار والشدة لكل صف لوحده.
--
--  4) الصف اللي رصيده ما اتغيّرش ما بيتكتبش، فـ"updated" في الرد = أصناف
--     اتغيّرت فعلاً، ورقم الإصدار ما بيتغيّرش على الفاضي كل تشغيل للفلو.
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_products_code ON public.products (code);

CREATE OR REPLACE FUNCTION public.apply_inventory_snapshot(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- أسماء مخزن أكتوبر اللي الشيت والتطبيق بيستخدموها في branch_stocks
  c_october_keys constant text[] := ARRAY[
    'مخزون اكتوبر',
    'مخزون أكتوبر',
    'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
    'فرع أكتوبر',
    'أكتوبر'
  ];
  c_version_id  constant text := 'dream_app_global_sync_version_v1';
  c_max_report  constant integer := 200;

  v_item        jsonb;
  v_code        text;
  v_scope       text;
  v_key         text;
  v_branch      text;
  v_on_hand     numeric;
  v_reserved    numeric;
  v_is_piece    boolean;
  v_rows        integer;
  v_updated     integer := 0;
  v_missing     jsonb := '[]'::jsonb;
  v_missing_cnt integer := 0;

  v_prev_version numeric;
  v_next_version numeric;
  v_items_type   text;
  v_meta         jsonb;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items لازم يكون JSON array';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_code     := btrim(coalesce(v_item ->> 'code', ''));
    v_scope    := lower(btrim(coalesce(v_item ->> 'scope', '')));
    v_key      := btrim(coalesce(v_item ->> 'warehouse_key', ''));
    v_is_piece := lower(btrim(coalesce(v_item ->> 'unit', 'carton')))
                    IN ('piece', 'pieces', 'pcs', 'unit', 'قطعة', 'قطعه');
    v_on_hand  := greatest(0, coalesce(nullif(v_item ->> 'on_hand', '')::numeric, 0));
    v_reserved := nullif(v_item ->> 'reserved', '')::numeric;
    IF v_reserved IS NOT NULL THEN
      v_reserved := greatest(0, v_reserved);
    END IF;

    -- بيانات ناقصة → تقرير، من غير كتابة
    IF v_code = '' OR v_key = '' OR v_scope NOT IN ('branch', 'main') THEN
      IF v_missing_cnt < c_max_report THEN
        v_missing := v_missing || to_jsonb(coalesce(nullif(v_code, ''), '(بدون كود)'));
        v_missing_cnt := v_missing_cnt + 1;
      END IF;
      CONTINUE;
    END IF;

    -- الصنف مش في الكتالوج → تقرير (مش خطأ يوقف الدفعة)
    IF NOT EXISTS (SELECT 1 FROM products WHERE code = v_code) THEN
      IF v_missing_cnt < c_max_report THEN
        v_missing := v_missing || to_jsonb(v_code);
        v_missing_cnt := v_missing_cnt + 1;
      END IF;
      CONTINUE;
    END IF;

    IF v_scope = 'main' THEN
      -- ── المخزن المركزي (أكتوبر) ──────────────────────────────────────────
      UPDATE products p
         SET main_warehouse_actual   = c.oh,
             main_warehouse_reserved = c.rs,
             branch_stocks           = coalesce(p.branch_stocks, '{}'::jsonb) || c.patch,
             updated_at              = now()
        FROM (
          SELECT r.id, x.oh, x.rs,
                 (SELECT jsonb_object_agg(k, x.oh) FROM unnest(c_october_keys) AS k) AS patch
            FROM products r
            CROSS JOIN LATERAL (
              SELECT
                CASE WHEN v_is_piece AND coalesce(nullif(r.carton_quantity, 0), 1) > 1
                     THEN round(v_on_hand / r.carton_quantity, 2) ELSE v_on_hand END AS oh,
                CASE WHEN v_reserved IS NULL THEN NULL
                     WHEN v_is_piece AND coalesce(nullif(r.carton_quantity, 0), 1) > 1
                     THEN round(v_reserved / r.carton_quantity, 2) ELSE v_reserved END AS rs_raw
            ) x0
            CROSS JOIN LATERAL (SELECT x0.oh, coalesce(x0.rs_raw, x0.oh) AS rs) x
           WHERE r.code = v_code
        ) c
       WHERE p.id = c.id
         AND (
               p.main_warehouse_actual   IS DISTINCT FROM c.oh
            OR p.main_warehouse_reserved IS DISTINCT FROM c.rs
            OR NOT (coalesce(p.branch_stocks, '{}'::jsonb) @> c.patch)
         );
    ELSE
      -- ── فرع ──────────────────────────────────────────────────────────────
      -- الـEdge Function بتبعت «فرع القاهرة»؛ بنكتب «فرع القاهرة» و«القاهرة» الاتنين.
      v_branch := btrim(regexp_replace(v_key, '^فرع\s+', ''));

      UPDATE products p
         SET branch_stocks         = coalesce(p.branch_stocks, '{}'::jsonb) || c.patch,
             branch_stock_actual   = CASE WHEN c.own THEN c.oh ELSE p.branch_stock_actual END,
             branch_stock_reserved = CASE WHEN c.own THEN c.rs ELSE p.branch_stock_reserved END,
             stock                 = CASE WHEN c.own THEN c.oh ELSE p.stock END,
             updated_at            = now()
        FROM (
          SELECT r.id, x.oh, x.rs,
                 jsonb_build_object('فرع ' || v_branch, x.oh, v_branch, x.oh) AS patch,
                 -- الصف ده نفسه بتاع الفرع ده؟ (لكل صف لوحده)
                 (btrim(coalesce(r.branch_name, '')) <> ''
                  AND btrim(regexp_replace(r.branch_name, '^فرع\s+', '')) = v_branch) AS own
            FROM products r
            CROSS JOIN LATERAL (
              SELECT
                CASE WHEN v_is_piece AND coalesce(nullif(r.carton_quantity, 0), 1) > 1
                     THEN round(v_on_hand / r.carton_quantity, 2) ELSE v_on_hand END AS oh,
                CASE WHEN v_reserved IS NULL THEN NULL
                     WHEN v_is_piece AND coalesce(nullif(r.carton_quantity, 0), 1) > 1
                     THEN round(v_reserved / r.carton_quantity, 2) ELSE v_reserved END AS rs_raw
            ) x0
            CROSS JOIN LATERAL (SELECT x0.oh, coalesce(x0.rs_raw, x0.oh) AS rs) x
           WHERE r.code = v_code
        ) c
       WHERE p.id = c.id
         AND (
               NOT (coalesce(p.branch_stocks, '{}'::jsonb) @> c.patch)
            OR (c.own AND (
                    p.branch_stock_actual   IS DISTINCT FROM c.oh
                 OR p.branch_stock_reserved IS DISTINCT FROM c.rs
               ))
         );
    END IF;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_updated := v_updated + v_rows;
  END LOOP;

  -- ── تنبيه الأجهزة: رفع رقم الإصدار العام لو فيه تغيير حقيقي ──────────────
  IF v_updated > 0 THEN
    -- قفل قصير عشان دفعتين في نفس اللحظة ما ياخدوش نفس الرقم
    PERFORM pg_advisory_xact_lock(hashtext(c_version_id));

    SELECT greatest(
             coalesce(o.total::numeric, 0),
             coalesce(nullif((CASE WHEN jsonb_typeof(to_jsonb(o.items)) = 'string'
                                   THEN (to_jsonb(o.items) #>> '{}')::jsonb
                                   ELSE to_jsonb(o.items) END) ->> 'version', '')::numeric, 0)
           )
      INTO v_prev_version
      FROM orders o
     WHERE o.id = c_version_id;

    v_next_version := greatest(coalesce(v_prev_version, 100), 100) + 1;

    v_meta := jsonb_build_object(
      'id',         c_version_id,
      'version',    v_next_version,
      'updatedAt',  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'updatedBy',  'مزامنة المخزون (Dynamics 365)',
      'scope',      'products',
      'forcePurge', false,
      'notes',      format('تحديث رصيد %s صنف من Dynamics 365', v_updated)
    );

    -- نوع عمود items (json / jsonb / text) — بنكتب بنفس النوع اللي التطبيق بيستخدمه
    SELECT format_type(a.atttypid, a.atttypmod)
      INTO v_items_type
      FROM pg_attribute a
     WHERE a.attrelid = 'public.orders'::regclass
       AND a.attname = 'items'
       AND NOT a.attisdropped;

    EXECUTE format(
      'INSERT INTO public.orders (id, status, total, items)
         VALUES ($1, %L, $2, $3::%s)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status,
             total  = EXCLUDED.total,
             items  = EXCLUDED.items',
      'global_data_version_stamp',
      coalesce(v_items_type, 'jsonb')
    )
    USING c_version_id, v_next_version, v_meta::text;
  END IF;

  RETURN jsonb_build_object(
    'updated',        v_updated,
    'missing_codes',  v_missing,
    'missing_count',  v_missing_cnt,
    'version_bumped', v_updated > 0,
    'version',        v_next_version
  );
END;
$$;

-- السيرفر بس (service_role). مفيش وصول من المتصفح.
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.apply_inventory_snapshot(jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.apply_inventory_snapshot(jsonb) TO service_role;

COMMENT ON FUNCTION public.apply_inventory_snapshot(jsonb) IS
  'v2: يكتب رصيد D365 في products (كل أسماء الفرع/أكتوبر)، يتخطى الصفوف اللي ما اتغيّرتش، ويرفع رقم الإصدار العام عشان الأجهزة تسحب — service_role فقط.';
