-- =============================================================================
--  فحص صحة الربط مع Dynamics + الصلاحيات — قراءة فقط، مبيغيّرش أي حاجة
-- =============================================================================
--  التشغيل: Supabase → SQL Editor → لصق الملف كله → Run.
--  النتيجة جدول واحد: كل سطر فحص، وعمود "status" فيه ✅ أو ⚠️، وعمود
--  "details" فيه التفاصيل. لو جدول ناقص بيتكتب كده بدل ما الفحص كله يقف.
--  (محرر Supabase بيعرض نتيجة آخر استعلام بس، عشان كده كله في استعلام واحد.)
-- =============================================================================

-- دالة مؤقتة (بتتمسح لوحدها مع نهاية الجلسة): تنفّذ استعلام وترجّع نتيجته JSON،
-- ولو الجدول مش موجود أو حصل خطأ ترجّع رسالة الخطأ بدل ما توقف الملف.
CREATE OR REPLACE FUNCTION pg_temp.hc_run(p_sql text)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_result jsonb;
BEGIN
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM (%s) x', p_sql)
    INTO v_result;
  RETURN v_result;
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLERRM);
END;
$$;

WITH checks(n, check_name, ok_when_empty, sql) AS (
  VALUES
  (1, 'جدول طابور Dynamics (d365_push_queue) موجود؟', false,
   $q$ SELECT 'موجود' AS table_status WHERE to_regclass('public.d365_push_queue') IS NOT NULL $q$),

  (2, 'صلاحيات مفتوحة (anon أو كتابة لأي موظف)', true,
   $q$ SELECT tablename, policyname, roles::text AS roles, cmd,
              CASE WHEN 'anon' = ANY(roles) THEN 'مفتوح من غير تسجيل دخول'
                   ELSE 'أي موظف مسجّل يقدر يكتب' END AS problem
         FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('products','orders','users','customers','visits','targets','invoices')
          AND ('anon' = ANY(roles)
               OR (cmd IN ('ALL','INSERT','UPDATE','DELETE')
                   AND tablename IN ('users','products')
                   AND (qual = 'true' OR with_check = 'true'))) $q$),

  (3, 'أرقام طلبيات متكررة في orders', true,
   $q$ SELECT invoice_number, count(*) AS orders_count, array_agg(id ORDER BY id) AS ids
         FROM public.orders
        WHERE coalesce(invoice_number, '') <> ''
        GROUP BY 1 HAVING count(*) > 1 $q$),

  (4, 'أرقام طلبيات متكررة في invoices', true,
   $q$ SELECT invoice_number, count(*) AS invoices_count, array_agg(id ORDER BY id) AS ids
         FROM public.invoices
        WHERE coalesce(invoice_number, '') <> ''
        GROUP BY 1 HAVING count(*) > 1 $q$),

  (5, 'حماية التكرار (trigger + فهرس فريد) متركّبة على orders؟', false,
   $q$ SELECT 'trigger' AS kind, tgname::text AS name FROM pg_trigger
        WHERE tgrelid = 'public.orders'::regclass AND tgname = 'trg_unique_invoice_number'
       UNION ALL
       SELECT 'index', indexname::text FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_orders_invoice_number' $q$),

  (6, 'طلبيات متسجّلة "اتبعتت" بأرقام تجريبية SO-MOCK (ما وصلتش Dynamics)', true,
   $q$ SELECT invoice_number, to_jsonb(o)->>'dynamics_order_no' AS sales_order,
              to_jsonb(o)->>'dynamics_status' AS dynamics_status
         FROM public.orders o
        WHERE to_jsonb(o)->>'dynamics_order_no' LIKE 'SO-MOCK-%' $q$),

  (7, 'الطلبيات المعتمدة نهائياً حسب حالة الإرسال لـ Dynamics', false,
   $q$ SELECT coalesce(to_jsonb(o)->>'dynamics_status', '(لم تُرسل)') AS dynamics_status,
              count(*) AS orders_count
         FROM public.orders o
        WHERE o.id NOT LIKE 'dream_%'
          AND (to_jsonb(o)->>'management_approved_at' IS NOT NULL
               OR o.status IN ('معتمدة','معتمدة ومصروفة من المخزن','تم التسليم','إغلاق الطلبية'))
        GROUP BY 1 ORDER BY 2 DESC $q$),

  (8, 'طابور Dynamics: طلبيات محتاجة مراجعة / فشلت', true,
   $q$ SELECT invoice_number, status, error_code, left(last_error, 200) AS last_error, updated_at
         FROM public.d365_push_queue
        WHERE status IN ('needs_review','failed','sending')
        ORDER BY updated_at DESC LIMIT 50 $q$),

  (9, 'مرتجعات على طلبيات ليها أمر بيع في Dynamics (لازم تتسجّل هناك يدوياً)', true,
   $q$ SELECT invoice_number, status AS app_status, to_jsonb(o)->>'dynamics_order_no' AS sales_order
         FROM public.orders o
        WHERE o.status IN ('مرتجع','مرتجع جزئي')
          AND coalesce(to_jsonb(o)->>'dynamics_order_no', '') <> ''
        LIMIT 100 $q$),

  (10, 'دالة سحب المخزون v2 متركّبة؟', false,
   $q$ SELECT proname::text FROM pg_proc
        WHERE proname = 'apply_inventory_snapshot'
          AND obj_description(oid, 'pg_proc') LIKE 'v2:%' $q$),

  (11, 'آخر تعديل في الأصناف + آخر رقم إصدار', false,
   $q$ SELECT (SELECT max(updated_at)::text FROM public.products) AS last_product_change,
              v.m->>'updatedBy' AS last_version_by,
              v.m->>'updatedAt' AS last_version_at,
              v.m->>'scope' AS scope
         FROM (SELECT CASE WHEN jsonb_typeof(to_jsonb(o)->'items') = 'string'
                           THEN (to_jsonb(o)->>'items')::jsonb ELSE to_jsonb(o)->'items' END AS m
                 FROM public.orders o
                WHERE o.id = 'dream_app_global_sync_version_v1') v $q$)
),
results AS (
  SELECT n, check_name, ok_when_empty, pg_temp.hc_run(sql) AS details FROM checks
)
SELECT n AS "#",
       check_name AS "الفحص",
       CASE
         WHEN jsonb_typeof(details) = 'object' AND details ? 'error' THEN '⚠️ ' || (details->>'error')
         WHEN ok_when_empty AND jsonb_array_length(details) = 0 THEN '✅ مفيش مشاكل'
         WHEN ok_when_empty THEN '⚠️ ' || jsonb_array_length(details) || ' حالة'
         WHEN jsonb_array_length(details) = 0 THEN '⚠️ مش موجود'
         ELSE '✅'
       END AS status,
       details
  FROM results
 ORDER BY n;
