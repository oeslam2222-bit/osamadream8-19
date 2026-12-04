-- =============================================================================
-- طابور الإرسال إلى Dynamics 365 (d365_push_queue)
-- -----------------------------------------------------------------------------
-- السبب:
--   • المتصفح كان بيبعت مباشرة لرابط Power Automate (فيه sig سري) => الرابط
--     مكشوف لكل جهاز. بقى الإرسال من Edge Function فقط، والرابط في سر سيرفر
--     `D365_FLOW_URL`.
--   • الـpayload فيه الباركود (سري) — فممنوع يوصل للمتصفح. الجدول مقفول
--     تماماً عن anon/authenticated، والقراءة/الكتابة بـ service_role فقط.
--   • `invoice_number UNIQUE` = طلبية واحدة = صف واحد = إرسال واحد
--     (Idempotency: إعادة الضغط ما تنشئش أمر بيع مكرر).
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run (idempotent).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.d365_push_queue (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- الطلبية نفسها (orders.id) + رقمها. رقم الطلبية هو مفتاح التكرار.
  invoice_id      text NOT NULL,
  invoice_number  text NOT NULL,
  request_id      text,

  -- الحمولة الثابتة المُرسلة للـflow — **فيها باركود**: لا تُقرأ من المتصفح أبداً.
  payload         jsonb NOT NULL,

  status          text NOT NULL DEFAULT 'pending',

  attempt_count   integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 3,
  -- قفل المحاولة: يمنع إرسالين متوازيين لنفس الطلبية.
  locked_until    timestamptz,

  last_error      text,
  error_code      text,

  -- نتيجة الـflow
  sales_order     text,
  order_total     numeric,
  response        jsonb,

  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,

  CONSTRAINT d365_push_queue_invoice_number_unique UNIQUE (invoice_number),
  CONSTRAINT d365_push_queue_status_check CHECK (
    status IN ('pending', 'sending', 'processing', 'sent', 'failed', 'needs_review', 'cancelled')
  )
);

-- ترقية لقيد الحالة لو الجدول موجود من نسخة سابقة:
--   sending      = جاري الإرسال (الدالة كتبته قبل ما تستدعي الفلو)
--   needs_review = الإرسال انقطع بعد احتمال إنشاء الأوردر → مراجعة يدوية،
--                  **ممنوع إعادة الإرسال التلقائي** (يمنع أمر بيع مكرر).
ALTER TABLE public.d365_push_queue DROP CONSTRAINT IF EXISTS d365_push_queue_status_check;
ALTER TABLE public.d365_push_queue
  ADD CONSTRAINT d365_push_queue_status_check CHECK (
    status IN ('pending', 'sending', 'processing', 'sent', 'failed', 'needs_review', 'cancelled')
  );

COMMENT ON TABLE public.d365_push_queue IS
  'طابور إرسال أوامر البيع إلى Dynamics — سري (فيه باركود): service_role فقط.';
COMMENT ON COLUMN public.d365_push_queue.invoice_number IS
  'رقم الطلبية الداخلي — UNIQUE: طلبية واحدة لا تُرسل مرتين.';
COMMENT ON COLUMN public.d365_push_queue.payload IS
  'الحمولة الثابتة للـflow (customer_code, invoice_number, requested_shipping_date, items[{item_number,barcode,ordered_sales_quantity}]).';

CREATE INDEX IF NOT EXISTS idx_d365_push_queue_status
  ON public.d365_push_queue (status, created_at);

CREATE INDEX IF NOT EXISTS idx_d365_push_queue_invoice_id
  ON public.d365_push_queue (invoice_id);

-- updated_at تلقائي
CREATE OR REPLACE FUNCTION public.touch_d365_push_queue_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_d365_push_queue_updated_at ON public.d365_push_queue;
CREATE TRIGGER trg_d365_push_queue_updated_at
  BEFORE UPDATE ON public.d365_push_queue
  FOR EACH ROW EXECUTE FUNCTION public.touch_d365_push_queue_updated_at();

-- القفل الكامل: مفيش أي policy → anon/authenticated ممنوعين.
ALTER TABLE public.d365_push_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.d365_push_queue FROM anon, authenticated;

-- =============================================================================
-- عرض آمن للقراءة من التطبيق (realtime/polling)
-- -----------------------------------------------------------------------------
-- الجدول نفسه مقفول تماماً (فيه payload/باركود). العرض ده يعرض **الحالة فقط**
-- (بلا باركود ولا حمولة ولا رابط فلو)، ومفلتر بمن يملك رؤية الطلبية نفسها.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.can_read_order_dispatch(p_order_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.orders o
    JOIN public.users u ON u.auth_user_id = auth.uid()
    WHERE o.id = p_order_id
      AND coalesce(u.is_active, true)
      AND (
        u.role IN ('admin', 'developer', 'supervisor', 'branch_manager')
        OR o.rep_id = u.id
        OR (u.branch_name IS NOT NULL AND o.branch_name = u.branch_name)
      )
  );
$$;

REVOKE ALL ON FUNCTION public.can_read_order_dispatch(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_order_dispatch(text) TO authenticated;

CREATE OR REPLACE VIEW public.d365_push_status AS
SELECT
  q.invoice_id,
  q.invoice_number,
  q.status,
  q.sales_order,
  q.order_total,
  q.error_code,
  left(coalesce(q.last_error, ''), 500) AS last_error,
  q.attempt_count,
  q.updated_at,
  q.processed_at,
  q.response -> 'lines' AS lines,
  q.response -> 'price_differences' AS price_differences
FROM public.d365_push_queue q
WHERE public.can_read_order_dispatch(q.invoice_id);

REVOKE ALL ON public.d365_push_status FROM anon;
GRANT SELECT ON public.d365_push_status TO authenticated;

-- تحقق بعد التشغيل (اختياري):
-- select status, count(*) from public.d365_push_queue group by 1;
