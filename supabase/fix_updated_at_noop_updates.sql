-- =============================================================================
-- FIX: updated_at triggers must ignore no-op updates
-- =============================================================================
-- شغّل مرة واحدة في Supabase Dashboard -> SQL Editor -> Run.
-- آمن ومتكرر التشغيل (idempotent): بيستبدل الدالة في مكانها، والـ triggers
-- الموجودة على الجداول بتاخذ النسخة الجديدة تلقائيًا من غير إعادة إنشاء.
--
-- المشكلة:
--   الدالة القديمة كانت بتحدّث updated_at مع أي UPDATE حتى لو مفيش عمود واحد
--   اتغيّر فعلاً. التطبيقات بتعمل upsert كامل للعملاء (12 طلب ورا بعض مثلًا)
--   مع كل مزامنة، فكل الصفوف بتاخد updated_at جديد → باقي الأجهزة تشوف
--   "الجدول كله اتغيّر" وتنزّله بالكامل وترجع ترفعه → حلقة egress + realtime
--   لا نهائية بتصرف الاستضافة وبتلخبط التقل (delta sync).
--
-- الحل:
--   UPDATE اللي محتواه مطابق للصف القديم (باستثناء updated_at نفسه) بيحتفظ
--   بـ updated_at القديم. أي تغيير حقيقي زي ما هو بيتمّ updated_at جديد.
--
-- ملاحظة: الدالة بتشتغل على عمودين text و timestamptz، فمش محتاج تختار نوع
-- العمود — نفس ملف supabase/egress_cleanup_and_indexes.sql قسم (2).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_row_unchanged boolean;
BEGIN
  -- No-op UPDATE: same row content apart from updated_at itself → keep the old stamp.
  v_row_unchanged := TG_OP = 'UPDATE'
    AND (to_jsonb(NEW) - 'updated_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updated_at');

  IF pg_typeof(NEW.updated_at)::text IN ('text', 'character varying') THEN
    IF v_row_unchanged THEN
      -- Keep the previous stamp; only fill it when the row never had one.
      NEW.updated_at := COALESCE(
        NULLIF(trim(OLD.updated_at::text), ''),
        to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
    ELSIF TG_OP = 'UPDATE' OR NEW.updated_at IS NULL OR trim(NEW.updated_at::text) = '' THEN
      NEW.updated_at := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    END IF;
    -- else: INSERT carrying an explicit non-empty stamp → keep it (as before).
  ELSE
    IF v_row_unchanged THEN
      NEW.updated_at := COALESCE(OLD.updated_at, now());
    ELSIF TG_OP = 'UPDATE' OR NEW.updated_at IS NULL THEN
      NEW.updated_at := now();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
