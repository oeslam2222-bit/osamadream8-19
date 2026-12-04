-- =============================================================================
--  fix_rls_lockdown — قفل الثغرات الخطيرة في الصلاحيات من غير ما يقف شغل التطبيق
-- =============================================================================
--  الوضع الحالي (لو add_data_isolation_rls.sql اتشغّل):
--    • policies باسم *_anon_all بتدّي **أي حد معاه مفتاح التطبيق العام** (موجود
--      في ملفات الموقع) صلاحية قراءة وكتابة الطلبيات والعملاء والمستخدمين والأصناف
--      من غير تسجيل دخول.
--    • users_authenticated_all: أي موظف مسجّل (حتى مندوب) يقدر يعدّل صفّه ويخلّي
--      نفسه admin، أو يضيف مستخدم admin.
--    • products_authenticated_all: أي مندوب يقدر يغيّر الأسعار والأرصدة.
--
--  الملف ده بيعمل 3 حاجات بس (ومش بيغيّر صلاحيات الشغل اليومي للمناديب والمشرفين):
--    (أ) يقفل الوصول من غير تسجيل دخول (anon) على 7 جداول.
--    (ب) users: القراءة زي ما هي، الكتابة للإدارة + مدير الفرع/المشرف لفرعه +
--        الموظف لصفّه — ومحدش غير الإدارة يقدر يدّي دور admin/developer أو يغيّر
--        دوره/تفعيله/فرعه بنفسه.
--    (ج) products: القراءة لكل الموظفين، الكتابة للإدارة ومدير الفرع بس.
--
--  شرط: دوال الهوية من p0_auth_lockdown.sql (app_user_row / app_user_role /
--  app_is_privileged) لازم تكون موجودة — الملف بيقف برسالة واضحة لو ناقصة.
--  التشغيل: Supabase → SQL Editor → لصق → Run. آمن يتشغّل أكتر من مرة.
--  بعد التشغيل: جرّب دخول مندوب + مشرف + أدمن وتأكد إن الطلبيات والاعتماد شغالين.
-- =============================================================================

-- 0) الشروط
DO $$
BEGIN
  IF to_regprocedure('public.app_user_row()') IS NULL
     OR to_regprocedure('public.app_user_role()') IS NULL
     OR to_regprocedure('public.app_is_privileged()') IS NULL THEN
    RAISE EXCEPTION 'STOP: دوال الهوية ناقصة. شغّل جزء (1) "دوال الهوية" من p0_auth_lockdown.sql الأول.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.users WHERE auth_user_id IS NOT NULL
      AND role IN ('admin','developer') AND coalesce(is_active, true)
  ) THEN
    RAISE EXCEPTION 'STOP: مفيش ولا حساب admin/developer مربوط بـ Supabase Auth — كده الإدارة نفسها هتتقفل. اربط حساب أدمن الأول.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- (أ) قفل الوصول من غير تسجيل دخول — مع الحفاظ على صلاحيات المسجّلين زي ما هي
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t   text;
  pol record;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','products','customers','targets','invoices','orders','visits'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;

    FOR pol IN
      SELECT policyname, cmd, roles, qual, with_check
        FROM pg_policies
       WHERE schemaname = 'public' AND tablename = t AND 'anon' = ANY(roles)
    LOOP
      -- policy كانت لـ anon و authenticated مع بعض: نعمل نسخة لـ authenticated بس
      -- قبل ما نشيلها، عشان المسجّلين ما يخسروش صلاحية.
      IF 'authenticated' = ANY(pol.roles) THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname || '_auth', t);
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR %s TO authenticated %s %s',
          pol.policyname || '_auth', t, pol.cmd,
          CASE WHEN pol.qual IS NOT NULL AND pol.cmd <> 'INSERT' THEN 'USING (' || pol.qual || ')' ELSE '' END,
          CASE WHEN pol.with_check IS NOT NULL AND pol.cmd IN ('ALL','INSERT','UPDATE') THEN 'WITH CHECK (' || pol.with_check || ')' ELSE '' END
        );
      END IF;
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
      RAISE NOTICE 'اتشالت صلاحية anon: %.%', t, pol.policyname;
    END LOOP;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- (ب) users
-- ---------------------------------------------------------------------------
-- الكتابة: الإدارة، أو الموظف لصفّه، أو مدير الفرع/المشرف لموظفين فرعه.
DO $$
DECLARE pol record;
BEGIN
  -- شيل أي policy كتابة مفتوحة على users (أي policy شرطها true وفيها كتابة)
  FOR pol IN
    SELECT policyname FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'users'
       AND cmd IN ('ALL','INSERT','UPDATE','DELETE')
       AND (coalesce(qual, 'true') = 'true' OR coalesce(with_check, 'true') = 'true')
       AND policyname NOT IN ('users_self_link')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.users', pol.policyname);
    RAISE NOTICE 'اتشالت policy كتابة مفتوحة على users: %', pol.policyname;
  END LOOP;
END $$;

DROP POLICY IF EXISTS users_read_all ON public.users;
CREATE POLICY users_read_all ON public.users
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS users_write_admin ON public.users;
CREATE POLICY users_write_admin ON public.users
  FOR ALL TO authenticated
  USING (public.app_is_privileged())
  WITH CHECK (public.app_is_privileged());

DROP POLICY IF EXISTS users_update_self ON public.users;
CREATE POLICY users_update_self ON public.users
  FOR UPDATE TO authenticated
  USING (id = (SELECT (public.app_user_row()).id))
  WITH CHECK (id = (SELECT (public.app_user_row()).id));

DROP POLICY IF EXISTS users_branch_staff_write ON public.users;
CREATE POLICY users_branch_staff_write ON public.users
  FOR ALL TO authenticated
  USING (
    public.app_user_role() IN ('branch_manager', 'supervisor')
    AND lower(coalesce(branch_name, '')) = lower(coalesce((SELECT (public.app_user_row()).branch_name), ''))
  )
  WITH CHECK (
    public.app_user_role() IN ('branch_manager', 'supervisor')
    AND lower(coalesce(branch_name, '')) = lower(coalesce((SELECT (public.app_user_row()).branch_name), ''))
  );

-- أول دخول: الموظف يربط صفّه بحساب الدخول (نفس p0)
DROP POLICY IF EXISTS users_self_link ON public.users;
CREATE POLICY users_self_link ON public.users
  FOR UPDATE TO authenticated
  USING (auth_user_id IS NULL AND lower(email) = lower(auth.jwt() ->> 'email'))
  WITH CHECK (auth_user_id = auth.uid());

-- حارس الأدوار: محدش غير الإدارة يدّي/ياخد دور admin أو developer، ولا يغيّر
-- دوره/تفعيله/فرعه/صلاحياته بنفسه. (القيم الحساسة بترجع لقيمتها القديمة.)
CREATE OR REPLACE FUNCTION public.guard_user_privileges()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me        text;
  v_old       jsonb;
  v_new       jsonb;
  v_patch     jsonb := '{}'::jsonb;
  k           text;
  c_sensitive constant text[] := ARRAY[
    'role','is_active','approval_status','branch_name','sector','sectors',
    'supervisor_id','permissions','custom_permissions','allowed_tabs','tab_grants'
  ];
BEGIN
  -- service_role (Edge Functions / لوحة Supabase) والإدارة: من غير قيود
  IF auth.uid() IS NULL OR public.app_is_privileged() THEN
    RETURN NEW;
  END IF;

  IF lower(coalesce(NEW.role, '')) IN ('admin', 'developer') THEN
    IF TG_OP = 'INSERT' OR lower(coalesce(OLD.role, '')) NOT IN ('admin', 'developer') THEN
      RAISE EXCEPTION 'غير مصرح: دور admin/developer تحدده الإدارة بس.';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);

    -- صف أدمن/مطوّر: غير الإدارة ما يغيّرش فيه أي حاجة حساسة
    -- والموظف ما يغيّرش الحاجات الحساسة في صفّه هو
    v_me := (SELECT (public.app_user_row()).id)::text;
    IF lower(coalesce(OLD.role, '')) IN ('admin', 'developer') OR OLD.id::text = v_me THEN
      FOREACH k IN ARRAY c_sensitive LOOP
        IF v_old ? k AND (v_new -> k) IS DISTINCT FROM (v_old -> k) THEN
          v_patch := v_patch || jsonb_build_object(k, v_old -> k);
        END IF;
      END LOOP;
      IF v_patch <> '{}'::jsonb THEN
        NEW := jsonb_populate_record(NEW, v_patch);
      END IF;
    END IF;

    -- الربط بحساب الدخول: مسموح بس من فاضي لحساب صاحب الجلسة
    IF (v_new -> 'auth_user_id') IS DISTINCT FROM (v_old -> 'auth_user_id')
       AND NOT (OLD.auth_user_id IS NULL AND NEW.auth_user_id = auth.uid()) THEN
      NEW.auth_user_id := OLD.auth_user_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_privileges ON public.users;
CREATE TRIGGER trg_guard_user_privileges
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_privileges();

-- ---------------------------------------------------------------------------
-- (ج) products: القراءة للكل، الكتابة للإدارة ومدير الفرع
-- ---------------------------------------------------------------------------
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'products'
       AND cmd IN ('ALL','INSERT','UPDATE','DELETE')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.products', pol.policyname);
    RAISE NOTICE 'اتشالت policy كتابة على products: %', pol.policyname;
  END LOOP;
END $$;

DROP POLICY IF EXISTS products_read_all ON public.products;
CREATE POLICY products_read_all ON public.products
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS products_write_staff ON public.products;
CREATE POLICY products_write_staff ON public.products
  FOR ALL TO authenticated
  USING (public.app_is_privileged() OR public.app_user_role() = 'branch_manager')
  WITH CHECK (public.app_is_privileged() OR public.app_user_role() = 'branch_manager');

-- ---------------------------------------------------------------------------
-- تحقق: القائمة النهائية — مفيش أي سطر فيه anon على الجداول دي
-- ---------------------------------------------------------------------------
SELECT tablename, policyname, roles::text, cmd
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('users','products','customers','targets','invoices','orders','visits')
 ORDER BY tablename, policyname;
