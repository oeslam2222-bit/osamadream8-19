-- =============================================================================
--  fix_unique_order_numbers — رقم الطلبية ما يتكررش أبداً
-- =============================================================================
--  المشكلة:
--    رقم الطلبية (DRM-2026-0042-0007) بيتولّد على موبايل المندوب من الطلبيات
--    المتحمّلة عليه، والقاعدة ما كانش فيها أي قيد. موبايل جديد / كاش اتمسح /
--    مندوبين آخر 4 أرقام في الـid بتاعهم واحدة → نفس الرقم لطلبيتين.
--    ورقم الطلبية هو المرجع اللي Dynamics بيستخدمه (CustomersOrderReference)
--    وهو مفتاح منع التكرار في طابور الإرسال — فالتكرار كان بيبوّظ الإرسال.
--
--  الحل (الشكل DRM-سنة-مندوب-مسلسل زي ما هو، مفيش تغيير في شكل المرجع):
--    1) الطلبيات المتكررة الموجودة حالياً: الأقدم (أو اللي اتبعتت لـ Dynamics)
--       بتحتفظ برقمها، والباقي بياخد المسلسل الفاضي اللي بعده لنفس المندوب.
--    2) Trigger: أي طلبية جديدة توصل برقم مستخدم → بتاخد المسلسل الفاضي اللي بعده.
--       لو موبايل رجع يبعت الرقم القديم لطلبية اترقّمت → السيرفر بيحتفظ برقمه.
--    3) فهرس UNIQUE: التكرار بقى مستحيل على مستوى القاعدة.
--    التطبيق (النسخة الجديدة) بيقرا الرقم النهائي من السيرفر بعد الحفظ ويعرضه.
--
--  التشغيل: Supabase → SQL Editor → لصق → Run. آمن يتشغّل أكتر من مرة.
--  ابدأ بالجزء (0) لوحده لو عايز تشوف المتكرر قبل أي تعديل.
-- =============================================================================

-- (0) معاينة فقط — الأرقام المتكررة حالياً
-- SELECT invoice_number, count(*), array_agg(id) FROM public.orders
--  WHERE coalesce(invoice_number,'') <> '' GROUP BY 1 HAVING count(*) > 1;

-- 1) أول رقم فاضي لنفس البادئة في جدول معيّن
CREATE OR REPLACE FUNCTION public.next_free_invoice_number(p_table regclass, p_number text, p_self_id text)
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_prefix    text;
  v_width     integer;
  v_max       bigint;
  v_candidate text;
  v_taken     boolean;
  v_suffix    integer := 2;
BEGIN
  -- DRM-2026-0042-0007 → البادئة DRM-2026-0042- والمسلسل 0007
  v_prefix := substring(p_number FROM '^(.*-)[0-9]+$');

  IF v_prefix IS NOT NULL THEN
    v_width := greatest(4, length(substring(p_number FROM '([0-9]+)$')));
    EXECUTE format(
      'SELECT coalesce(max(substring(invoice_number FROM $2)::bigint), 0)
         FROM %s
        WHERE left(invoice_number, length($1)) = $1
          AND substring(invoice_number FROM length($1) + 1) ~ ''^[0-9]+$''',
      p_table
    ) INTO v_max USING v_prefix, length(v_prefix) + 1;

    LOOP
      v_max := v_max + 1;
      v_candidate := v_prefix || lpad(v_max::text, v_width, '0');
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE invoice_number = $1 AND id::text <> $2)', p_table)
        INTO v_taken USING v_candidate, coalesce(p_self_id, '');
      EXIT WHEN NOT v_taken;
    END LOOP;
    RETURN v_candidate;
  END IF;

  -- رقم بشكل غير معروف → نضيف -2، -3، …
  LOOP
    v_candidate := p_number || '-' || v_suffix;
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE invoice_number = $1 AND id::text <> $2)', p_table)
      INTO v_taken USING v_candidate, coalesce(p_self_id, '');
    EXIT WHEN NOT v_taken;
    v_suffix := v_suffix + 1;
  END LOOP;
  RETURN v_candidate;
END;
$$;

-- 2) الـtrigger
CREATE OR REPLACE FUNCTION public.ensure_unique_invoice_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_table regclass := format('%I.%I', TG_TABLE_SCHEMA, TG_TABLE_NAME)::regclass;
  v_taken boolean;
  v_self_exists boolean;
BEGIN
  IF NEW.invoice_number IS NULL OR btrim(NEW.invoice_number) = '' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.invoice_number IS NOT DISTINCT FROM OLD.invoice_number THEN
    RETURN NEW;
  END IF;

  -- طلبيتين بنفس الرقم في نفس اللحظة: واحدة بس تكمّل الفحص في المرة
  PERFORM pg_advisory_xact_lock(hashtext('invoice_number:' || v_table::text));

  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE invoice_number = $1 AND id::text <> $2)', v_table)
    INTO v_taken USING NEW.invoice_number, NEW.id::text;
  IF NOT v_taken THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- الموبايل بيعيد إرسال رقم قديم لطلبية السيرفر رقّمها → السيرفر يحتفظ برقمه
    NEW.invoice_number := OLD.invoice_number;
    RETURN NEW;
  END IF;

  -- INSERT … ON CONFLICT (id) DO UPDATE: لو الطلبية نفسها موجودة، ده تحديث مش
  -- طلبية جديدة — نسيب الحكم لـ trigger الـUPDATE (اللي هيحتفظ برقم السيرفر)
  -- بدل ما نولّد رقم جديد مع كل حفظ.
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE id::text = $1)', v_table)
    INTO v_self_exists USING NEW.id::text;
  IF v_self_exists THEN
    RETURN NEW;
  END IF;

  NEW.invoice_number := public.next_free_invoice_number(v_table, NEW.invoice_number, NEW.id::text);
  RETURN NEW;
END;
$$;

-- 3) تطبيق على orders (وعلى invoices لو موجود)
DO $$
DECLARE
  v_table   text;
  v_dup     record;
  v_row     record;
  v_new     text;
  v_has_q   boolean := to_regclass('public.d365_push_queue') IS NOT NULL;
  v_renamed integer := 0;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['orders', 'invoices'] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'invoice_number'
    ) THEN CONTINUE; END IF;

    -- (أ) فك التكرار الموجود
    FOR v_dup IN EXECUTE format(
      'SELECT invoice_number FROM public.%I
        WHERE coalesce(invoice_number, '''') <> ''''
        GROUP BY invoice_number HAVING count(*) > 1', v_table)
    LOOP
      -- اللي يحتفظ بالرقم: اللي اتبعتت لـ Dynamics، وإلا الأقدم
      FOR v_row IN EXECUTE format(
        'SELECT t.id::text AS id
           FROM public.%I t
          WHERE t.invoice_number = $1
          ORDER BY %s
                   coalesce(to_jsonb(t)->>''created_at'', '''') ASC,
                   t.id::text ASC
          OFFSET 1',
        v_table,
        CASE WHEN v_has_q
             THEN '(EXISTS (SELECT 1 FROM public.d365_push_queue q WHERE q.invoice_id = t.id::text)) DESC,'
             ELSE '' END)
        USING v_dup.invoice_number
      LOOP
        v_new := public.next_free_invoice_number(('public.' || v_table)::regclass, v_dup.invoice_number, v_row.id);
        EXECUTE format('UPDATE public.%I SET invoice_number = $1 WHERE id::text = $2', v_table)
          USING v_new, v_row.id;
        v_renamed := v_renamed + 1;
        RAISE NOTICE '% : % → % (id %)', v_table, v_dup.invoice_number, v_new, v_row.id;
      END LOOP;
    END LOOP;

    -- (ب) الـtrigger
    EXECUTE format('DROP TRIGGER IF EXISTS trg_unique_invoice_number ON public.%I', v_table);
    EXECUTE format(
      'CREATE TRIGGER trg_unique_invoice_number
         BEFORE INSERT OR UPDATE OF invoice_number ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.ensure_unique_invoice_number()', v_table);

    -- (ج) الفهرس الفريد
    EXECUTE format(
      'CREATE UNIQUE INDEX IF NOT EXISTS %I ON public.%I (invoice_number)
        WHERE invoice_number IS NOT NULL AND invoice_number <> ''''',
      'uq_' || v_table || '_invoice_number', v_table);
  END LOOP;

  RAISE NOTICE 'طلبيات اترقّمت من جديد: %', v_renamed;
END $$;

-- 4) تحقق: لازم يرجع 0 صفوف
SELECT invoice_number, count(*) FROM public.orders
 WHERE coalesce(invoice_number, '') <> ''
 GROUP BY 1 HAVING count(*) > 1;
