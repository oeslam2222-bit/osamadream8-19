-- =============================================================================
-- تتبّع أمر البيع في Dynamics بعد الرفع (d365_status)
-- -----------------------------------------------------------------------------
-- بعد ما الـflow يرجّع رقم أمر البيع (SO...) بنخزّنه على الطلبية وفي الطابور.
-- اللي بيغيّر الحالة بعد كده هو **Dynamics نفسه** (تجهيز/تسليم/فوترة/إلغاء)،
-- وبيقراها فلو مجدول بيكتبها عن طريق Edge Function `d365-status-sync` بسر
-- مشترك — التطبيق **لا يلغي ولا يعدّل** أمر بيع في Dynamics.
--
--   open      → Open order / Backorder      → «تم الرفع · قيد التجهيز»
--   delivered → Delivered                   → «تم التسليم»
--   invoiced  → Invoiced                    → «تمت الفوترة»
--   canceled  → Canceled                    → «ملغاة في Dynamics» + فك الحجز المحلي
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
--
-- ترتيب التشغيل المفضّل:
--   1) add_d365_push_queue.sql      (بيعمل جدول d365_push_queue و can_read_order_dispatch)
--   2) add_order_lifecycle_columns.sql
--   3) الملف ده
-- الملف ده **بيشتغل برضه بدون خطوتين 1 و 2**: أي جزء معتمد على الطابور بيتخطّاه
-- برسالة NOTICE، وباقي الأعمدة على orders بتتنفّذ عادي. بعد ما تشغّل ملف
-- الطابور، أعد تشغيل الملف ده عشان يكمّل أعمدة الطابور والعرض.
-- =============================================================================

-- 1) الأعمدة على الطلبية -----------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS d365_status text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS d365_status_updated_at timestamptz;
-- علامة فك الحجز المحلي مرة واحدة فقط (الإلغاء ممكن يتبعت أكتر من مرة).
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS d365_reservation_released_at timestamptz;

-- 1ب) أعمدة بتستخدمها دالة فك الحجز (أصلها في add_order_lifecycle_columns.sql
--     و add_products_rich_columns.sql — مكرّرة هنا كاحتياط عشان الملف يشتغل لوحده).
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_status text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_order_no text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS branch_stock_reserved numeric;

-- 2) الأعمدة على الطابور (مرآة لآخر حالة مقروءة من Dynamics) -----------------
-- الطابور نفسه بيتعمل في add_d365_push_queue.sql — لو لسه مش موجود بنتخطّى.
DO $$
BEGIN
  IF to_regclass('public.d365_push_queue') IS NULL THEN
    RAISE NOTICE 'd365_push_queue مش موجود — شغّل supabase/add_d365_push_queue.sql بعدين أعد تشغيل الملف ده.';
  ELSE
    EXECUTE 'ALTER TABLE public.d365_push_queue ADD COLUMN IF NOT EXISTS d365_status text';
    EXECUTE 'ALTER TABLE public.d365_push_queue ADD COLUMN IF NOT EXISTS d365_status_updated_at timestamptz';
  END IF;
END $$;

-- 3) القيود (NULL مسموح للصفوف القديمة) --------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_d365_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_d365_status_check
      CHECK (d365_status IS NULL OR d365_status IN ('open', 'delivered', 'invoiced', 'canceled'));
  END IF;
  IF to_regclass('public.d365_push_queue') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'd365_push_queue_d365_status_check') THEN
    EXECUTE 'ALTER TABLE public.d365_push_queue ADD CONSTRAINT d365_push_queue_d365_status_check
      CHECK (d365_status IS NULL OR d365_status IN (''open'', ''delivered'', ''invoiced'', ''canceled''))';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_d365_status
  ON public.orders (d365_status)
  WHERE d365_status IS NOT NULL;

-- الفلو المجدول بيسأل: هات كل الفواتير المرفوعة اللي لسه مفتوحة.
DO $$
BEGIN
  IF to_regclass('public.d365_push_queue') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_d365_push_queue_sales_order
      ON public.d365_push_queue (sales_order) WHERE sales_order IS NOT NULL';
  END IF;
END $$;

COMMENT ON COLUMN public.orders.d365_status IS
  'حالة أمر البيع في Dynamics بعد الرفع: open / delivered / invoiced / canceled (يقرأها فلو مجدول — التطبيق لا يغيّرها).';
COMMENT ON COLUMN public.orders.d365_status_updated_at IS
  'آخر مرة اتقرأت فيها حالة الأمر من Dynamics.';
COMMENT ON COLUMN public.orders.d365_reservation_released_at IS
  'وقت فك الحجز المحلي بعد إلغاء الأمر في Dynamics — يمنع فك الحجز مرتين.';

-- =============================================================================
-- 4) فك الحجز المحلي عند الإلغاء في Dynamics
-- -----------------------------------------------------------------------------
-- بترجّع الكميات المحجوزة (branch_stock_reserved) لأصناف الطلبية، وتعلّم
-- الصف إن الحجز اتفك، وتسجّل سطر في ملاحظات الطلبية (سجل الفاتورة).
-- idempotent: لو العلامة موجودة ما بتعملش حاجة.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.release_order_reservation_for_cancel(p_order_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order   public.orders%ROWTYPE;
  v_items   jsonb;
  v_item    jsonb;
  v_qty     numeric;
  v_released numeric := 0;
  v_note    text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_order.d365_reservation_released_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already_released', true, 'released', 0);
  END IF;

  BEGIN
    v_items := coalesce(v_order.items::jsonb, '[]'::jsonb);
  EXCEPTION WHEN others THEN
    v_items := '[]'::jsonb;
  END;

  IF jsonb_typeof(v_items) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) LOOP
      v_qty := coalesce((v_item->>'cartonCount')::numeric, 0);
      IF v_qty > 0 THEN
        UPDATE public.products p
           SET branch_stock_reserved = greatest(0, coalesce(p.branch_stock_reserved, 0) - v_qty)
         WHERE lower(trim(p.code)) = lower(trim(coalesce(v_item->>'productCode', '')))
            OR (coalesce(v_item->>'productId', '') <> '' AND p.id::text = v_item->>'productId');
        v_released := v_released + v_qty;
      END IF;
    END LOOP;
  END IF;

  v_note := 'Dynamics: أُلغي أمر البيع ' || coalesce(v_order.dynamics_order_no, '')
            || ' — تم فك حجز ' || v_released || ' كرتونة محلياً.';

  UPDATE public.orders
     SET reservation_status = CASE WHEN reservation_status = 'reserved' THEN 'released' ELSE reservation_status END,
         d365_reservation_released_at = now(),
         notes = CASE WHEN coalesce(notes, '') = '' THEN v_note ELSE notes || ' | ' || v_note END
   WHERE id = p_order_id;

  RETURN jsonb_build_object('ok', true, 'already_released', false, 'released', v_released);
END;
$$;

-- الدالة للـservice_role فقط (الفلو المجدول بيكتب عن طريق Edge Function).
REVOKE ALL ON FUNCTION public.release_order_reservation_for_cancel(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_order_reservation_for_cancel(text) TO service_role;

-- =============================================================================
-- 5) عرض الحالة الآمن — نضيف حالة Dynamics (بلا باركود ولا حمولة)
-- =============================================================================
-- العرض محتاج جدول الطابور ودالة can_read_order_dispatch — بنتخطّاه لو لسه مش موجودين.
DO $$
BEGIN
  IF to_regclass('public.d365_push_queue') IS NULL
     OR to_regprocedure('public.can_read_order_dispatch(text)') IS NULL THEN
    RAISE NOTICE 'اتخطّى عرض d365_push_status — شغّل supabase/add_d365_push_queue.sql بعدين أعد تشغيل الملف ده.';
    RETURN;
  END IF;

  -- العرض القديم (من add_d365_push_queue.sql) مفيهوش d365_status، و
  -- CREATE OR REPLACE مش بيسمح بترتيب/تسمية أعمدة مختلفة (42P16) — فبنعيد إنشاءه.
  EXECUTE 'DROP VIEW IF EXISTS public.d365_push_status';

  EXECUTE $view$
CREATE OR REPLACE VIEW public.d365_push_status AS
SELECT
  q.invoice_id,
  q.invoice_number,
  q.status,
  q.sales_order,
  q.order_total,
  q.d365_status,
  q.d365_status_updated_at,
  q.error_code,
  left(coalesce(q.last_error, ''), 500) AS last_error,
  q.attempt_count,
  q.updated_at,
  q.processed_at,
  q.response -> 'lines' AS lines,
  q.response -> 'price_differences' AS price_differences
FROM public.d365_push_queue q
WHERE public.can_read_order_dispatch(q.invoice_id)
$view$;

  EXECUTE 'REVOKE ALL ON public.d365_push_status FROM anon';
  EXECUTE 'GRANT SELECT ON public.d365_push_status TO authenticated';
END $$;

-- تحقق بعد التشغيل:
--   select d365_status, count(*) from public.orders group by 1;
