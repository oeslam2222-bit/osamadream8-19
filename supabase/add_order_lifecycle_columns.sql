-- =============================================================================
-- دورة حياة أمر البيع + الاعتماد المزدوج + الحجز + نتيجة Dynamics
-- -----------------------------------------------------------------------------
-- جدول orders الحالي فيه 83 عمود (منهم dynamics_status / dynamics_order_no /
-- dynamics_error) لكنه **مش بيسجّل**:
--   • مين اعتمد المرحلة 1 ومين اعتمد النهائي وامتى بالظبط.
--   • سجل الاعتماد الكامل (_approval_trail) — المطلوب في سياسة الحوكمة.
--   • حالة الحجز الفعلي ورقمه ومخزنه (حجز Dynamics، مش قراءة AvailableStock).
--   • request_id الثابت اللي بيمنع تكرار أمر البيع في Dynamics عند إعادة المحاولة.
--   • الإجمالي النهائي المقروء من Dynamics (المصدر النهائي للسعر) + رقم الفاتورة
--     وتواريخها ورابط الـPDF.
--
-- كل الأعمدة `IF NOT EXISTS` → التشغيل idempotent ومش بيأثر على أي عمود قائم.
-- RLS: مفيش سياسات جديدة — سياسات orders القائمة بتغطيها (نفس الجدول).
--
-- التشغيل: Supabase Dashboard → SQL Editor → لصق الملف → Run.
-- التطبيق بيفحص الأعمدة قبل الكتابة/القراءة، فالملف ده اختياري لكن من غيره
-- البيانات الجديدة هتتسجّل محلياً وبس (Supabase مش هياخدها).
-- =============================================================================

-- 1) دورة الحياة ------------------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS lifecycle_state text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS lifecycle_updated_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS request_id text;

-- 2) المرحلة الأولى: المشرف أو مدير الفرع -----------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS supervisor_approved_by text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS supervisor_approved_by_name text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS supervisor_approved_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS supervisor_approval_note text;

-- 3) المرحلة الثانية: الإدارة (admin / developer) ----------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS management_approved_by text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS management_approved_by_name text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS management_approved_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS management_approval_note text;

-- 4) سجل الاعتماد الكامل: مصفوفة JSON (stage / decision / by / at / note) ----
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS approval_trail jsonb;

-- 5) التحقق من المخزون والحجز الفعلي ----------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS stock_check_status text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS stock_check_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_status text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_no text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_qty numeric;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_warehouse text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reservation_error text;

-- 6) نتيجة قراءة Dynamics (المصدر النهائي للسعر والإجمالي) ------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_grand_total numeric;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_price_source text; -- 'reference' | 'dynamics'
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_error_code text;

-- 7) الفاتورة الصادرة فعلياً من Dynamics ------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_invoice_no text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_invoice_date text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_invoice_amount numeric;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dynamics_invoice_pdf_url text;

-- =============================================================================
-- قيود اختيارية (آمنة: بتقبل NULL عشان الصفوف القديمة)
-- =============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_lifecycle_state_check'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_lifecycle_state_check
      CHECK (
        lifecycle_state IS NULL OR lifecycle_state IN (
          'Draft', 'Submitted', 'PendingSupervisorApproval', 'PendingManagementApproval',
          'ManagementApproved', 'CheckingInventory', 'StockReserved', 'WaitingForStock',
          'PartiallyAvailable', 'D365OrderCreated', 'InvoicePending', 'Invoiced',
          'Completed', 'Rejected', 'SyncFailed', 'Cancelled'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_reservation_status_check'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_reservation_status_check
      CHECK (reservation_status IS NULL OR reservation_status IN ('none', 'reserved', 'failed', 'released'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_stock_check_status_check'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_stock_check_status_check
      CHECK (stock_check_status IS NULL OR stock_check_status IN ('checking', 'ok', 'partial', 'waiting'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_dynamics_price_source_check'
  ) THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_dynamics_price_source_check
      CHECK (dynamics_price_source IS NULL OR dynamics_price_source IN ('reference', 'dynamics'));
  END IF;
END $$;

-- =============================================================================
-- فهارس (الاستعلامات الفعلية: لوحة الإدارة + قائمة أوامر المندوب + Idempotency)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_orders_lifecycle_state
  ON public.orders (lifecycle_state);

CREATE INDEX IF NOT EXISTS idx_orders_management_approved_at
  ON public.orders (management_approved_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_orders_supervisor_approved_at
  ON public.orders (supervisor_approved_at DESC NULLS LAST);

-- Idempotency: نفس الطلبية = نفس request_id في كل محاولة، ومفيش طلبين
-- بيتشاركوا نفس المعرّف (بيمنع تكرار Header في Dynamics).
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_request_id
  ON public.orders (request_id)
  WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_dynamics_order_no
  ON public.orders (dynamics_order_no)
  WHERE dynamics_order_no IS NOT NULL;

-- =============================================================================
-- تعبئة اختيارية للصفوف القديمة (فقط لو الحقل فاضي) — نفس منطق deriveLifecycle
-- في src/services/orderLifecycle.ts. لو معملتش ده، التطبيق بيقدر يشتق الحالة
-- من `status` القديمة في كل الأحوال.
-- =============================================================================
UPDATE public.orders
SET lifecycle_state = CASE
  WHEN status IN ('ملغاة') THEN 'Cancelled'
  WHEN status IN ('مرفوضة / ملغاة') THEN 'Rejected'
  WHEN status IN ('تم التسليم', 'إغلاق الطلبية', 'مرتجع', 'مرتجع جزئي') THEN 'Completed'
  WHEN status IN ('مسودة') THEN 'Draft'
  WHEN status IN ('قيد مراجعة المشرف', 'معلقة بانتظار اعتماد الفرع', 'قيد المراجعة')
    THEN 'PendingSupervisorApproval'
  WHEN status = 'في انتظار اعتماد الإدارة' THEN 'PendingManagementApproval'
  WHEN status IN ('معتمدة', 'معتمدة ومصروفة من المخزن') THEN 'ManagementApproved'
  WHEN status IN ('جاري التجهيز', 'جاري تحضير المنتجات', 'تم وصول المنتجات')
    THEN 'CheckingInventory'
  WHEN status = 'قيد التوصيل' THEN 'D365OrderCreated'
  ELSE lifecycle_state
END
WHERE lifecycle_state IS NULL
  AND id NOT LIKE 'dream_%'
  AND status NOT LIKE 'catalog_sync%'
  AND status <> 'signal';

-- =============================================================================
-- تعليقات توثيقية (بتظهر في Dashboard → Database → Columns)
-- =============================================================================
COMMENT ON COLUMN public.orders.lifecycle_state IS
  'دورة حياة أمر البيع (16 حالة) — مصدر الحقيقة لمنطق التكامل مع Dynamics';
COMMENT ON COLUMN public.orders.approval_trail IS
  'سجل الاعتماد الكامل: مصفوفة JSON فيها كل قرار (مرحلة، قرار، المعتمد، الدور، الوقت، الملاحظة)';
COMMENT ON COLUMN public.orders.request_id IS
  'معرّف الطلب الفريد الثابت في كل محاولة إرسال — يمنع تكرار أمر البيع في Dynamics';
COMMENT ON COLUMN public.orders.reservation_status IS
  'حجز المخزون الفعلي: none لم يبدأ / reserved محجوز فعلاً في Dynamics / failed فشل / released حُرّر';
COMMENT ON COLUMN public.orders.dynamics_price_source IS
  'مصدر السعر المعروض: reference = تقديري من التطبيق / dynamics = معتمد من Dynamics (المصدر النهائي)';
COMMENT ON COLUMN public.orders.dynamics_grand_total IS
  'إجمالي أمر البيع كما رجّعه Dynamics بعد الخصومات والضرائب والمصاريف';
