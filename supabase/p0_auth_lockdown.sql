-- =============================================================================
--  P0 — إغلاق الوصول المجهول + RLS على أساس الهوية (auth.uid())
-- =============================================================================
--  بينفّذ المرحلة الثانية من add_server_auth_rls.sql، ويلغي كل سياسات
--  USING (true) اللي كانت بتخلي أي جهاز بالـ anon key يقرأ/يكتب كل البيانات.
--
--  ⚠️ اقرأ قبل التنفيذ:
--   1) خُد Backup كامل من Supabase (Database → Backups) + نسخة من users:
--        create table public.users_backup_pre_rls as select * from public.users;
--        create table public.auth_link_backup as
--          select id, username, email, auth_user_id, auth_email from public.users;
--   2) كل حساب نشط لازم يكون له حساب في Supabase Auth (Authentication → Users)
--      بنفس بريده، و auth_user_id مربوط. الملف بيرفض التنفيذ لو ده مش متحقق،
--      فالبيانات مش هتتقفل على الموظفين بالغلط.
--   3) نفّذ الملف كله مرة واحدة في SQL Editor. لو ظهر استثناء، اتعمل Rollback
--      كامل ومفيش أي تغيير (BEGIN/COMMIT + RAISE EXCEPTION).
--   4) بعد التنفيذ: الكلاينت الجديد (authService.ts) هو الوحيد اللي بيدخل؛
--      أي نسخة قديمة متثبتة على PWA مش هتقدر تقرأ البيانات → حدّث التطبيق.
--
--  الترتيب المقترح:
--     secure_user_credentials.sql  (يخفي/يلغي عمود password)
--     p0_auth_lockdown.sql         (الملف ده)
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 0) فحوصات ما قبل التنفيذ (تفشل بأمان قبل أي تغيير)
-- ---------------------------------------------------------------------------
do $$
declare
  missing_link integer;
  missing_column boolean;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'auth_user_id'
  ) into missing_column;

  if not missing_column then
    raise exception
      'STOP: users.auth_user_id غير موجود. نفّذ المرحلة الأولى من add_server_auth_rls.sql أولًا.';
  end if;

  select count(*) into missing_link
  from public.users
  where coalesce(is_active, true) = true
    and auth_user_id is null
    and coalesce(trim(email), '') <> '';

  if missing_link > 0 then
    raise exception
      'STOP: % حساب نشط مفيهوش auth_user_id. أنشئ حسابات Supabase Auth واربطها أولًا (شوف docs/P0_AUTH_ROLLOUT.md).', missing_link;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) دوال الهوية — تُقرأ من القاعدة نفسها، لا من المتصفح
-- ---------------------------------------------------------------------------
create or replace function public.app_user_row()
returns public.users
language sql
stable
security definer
set search_path = public
as $$
  select u.*
  from public.users u
  where u.auth_user_id = auth.uid()
  limit 1;
$$;

create or replace function public.app_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((public.app_user_row()).role, 'anonymous');
$$;

create or replace function public.app_is_privileged()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (public.app_user_row()).role in ('admin', 'developer')
    and coalesce((public.app_user_row()).is_active, false) = true,
    false
  );
$$;

-- ملف صاحب الجلسة — يُستخدم في تسجيل الدخول واستعادة الجلسة.
-- security definer حتى يعمل أول دخول قبل ربط users.auth_user_id،
-- ويرجع أعمدة غير حساسة فقط (لا password).
create or replace function public.get_my_profile()
returns table (
  id text,
  name text,
  username text,
  email text,
  role text,
  branch_name text,
  sector text,
  supervisor_id text,
  phone text,
  commission_rate numeric,
  is_active boolean,
  approval_status text,
  auth_user_id uuid
)
language sql
stable
security definer
set search_path = public
as $$
  select u.id::text, u.name::text, u.username::text, u.email::text, u.role::text,
         u.branch_name::text, u.sector::text, u.supervisor_id::text, u.phone::text,
         u.commission_rate, u.is_active, u.approval_status, u.auth_user_id
  from public.users u
  where u.auth_user_id = auth.uid()
     or (
       u.auth_user_id is null
       and lower(coalesce(u.email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
     )
  limit 1;
$$;

revoke all on function public.get_my_profile() from anon;
grant execute on function public.get_my_profile() to authenticated;

revoke all on function public.app_user_row() from anon;
revoke all on function public.app_user_role() from anon;
revoke all on function public.app_is_privileged() from anon;
grant execute on function public.app_user_row() to authenticated;
grant execute on function public.app_user_role() to authenticated;
grant execute on function public.app_is_privileged() to authenticated;

-- ---------------------------------------------------------------------------
-- 2) تحويل اسم المستخدم/الهاتف → إيميل تسجيل الدخول
--    ترجع الإيميل فقط (لا كلمة مرور ولا بصمة)، للحسابات النشطة فقط.
--    مطلوبة قبل تسجيل الدخول، فيُنفّذها anon.
-- ---------------------------------------------------------------------------
create or replace function public.lookup_login_email(p_identifier text)
returns table (email text)
language sql
stable
security definer
set search_path = public
as $$
  with ident as (
    select
      lower(regexp_replace(coalesce(trim(p_identifier), ''), '\s+', '', 'g')) as clean,
      regexp_replace(coalesce(trim(p_identifier), ''), '\D', '', 'g') as digits
  )
  select u.email::text
  from public.users u, ident i
  where coalesce(u.is_active, true) = true
    and coalesce(u.approval_status, 'active') = 'active'
    and (
      lower(trim(u.email)) = i.clean
      or lower(regexp_replace(coalesce(u.username, ''), '\s+', '', 'g')) = i.clean
      or (length(i.digits) >= 7 and regexp_replace(coalesce(u.phone, ''), '\D', '', 'g') = i.digits)
    )
  limit 1;
$$;

grant execute on function public.lookup_login_email(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2.b) بوابة إصدار العميل (kill switch للتحديث الإجباري)
--      تُقرأ قبل تسجيل الدخول، فمسموح بها للـanon: نسخة نصية فقط، لا بيانات.
-- ---------------------------------------------------------------------------
create table if not exists public.app_release (
  id integer primary key default 1,
  min_client_version text not null default '1.0.0',
  updated_at timestamptz not null default now(),
  constraint app_release_single_row check (id = 1)
);

insert into public.app_release (id, min_client_version)
values (1, '1.0.0')
on conflict (id) do nothing;

alter table public.app_release enable row level security;

drop policy if exists app_release_read on public.app_release;
create policy app_release_read on public.app_release
  for select to anon, authenticated
  using (true);

grant select on public.app_release to anon, authenticated;

create or replace function public.required_client_version()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select min_client_version from public.app_release where id = 1 limit 1;
$$;

grant execute on function public.required_client_version() to anon, authenticated;

-- ⚠️ قبل تفعيل RLS: حدّث الحد الأدنى للإصدار هنا لنسخة العميل اللي تم نشرها
--    بالفعل ووصلت للموظفين (الافتراضي 1.0.0):
--      update public.app_release set min_client_version = '1.0.0', updated_at = now() where id = 1;

-- ---------------------------------------------------------------------------
-- 3) إزالة كل سياسات USING (true) القديمة
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  pol record;
begin
  foreach t in array array['users','customers','invoices','orders','visits','targets','products','app_users','profiles']
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    for pol in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t
        and (policyname like '%anon%' or policyname like '%authenticated_all%')
    loop
      execute format('drop policy if exists %I on public.%I', pol.policyname, t);
    end loop;
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4) سحب وصول anon نهائيًا + منع قراءة/تحديث عمود password
-- ---------------------------------------------------------------------------
revoke all on public.users from anon;
do $$
begin
  if to_regclass('public.app_users') is not null then
    revoke all on public.app_users from anon;
  end if;
  if to_regclass('public.profiles') is not null then
    revoke all on public.profiles from anon;
  end if;
end $$;
do $$
declare t text;
begin
  foreach t in array array['customers','invoices','orders','visits','targets','products',
                           'customer_item_sales','collection_forecasts',
                           'forecast_month_plans','customer_comments']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on public.%I from anon', t);
    end if;
  end loop;
end $$;

grant all on public.users to authenticated;
do $$
begin
  if to_regclass('public.app_users') is not null then
    grant all on public.app_users to authenticated;
  end if;
  if to_regclass('public.profiles') is not null then
    grant all on public.profiles to authenticated;
  end if;
end $$;
do $$
declare t text;
begin
  foreach t in array array['customers','invoices','orders','visits','targets','products',
                           'customer_item_sales','collection_forecasts',
                           'forecast_month_plans','customer_comments']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('grant all on public.%I to authenticated', t);
    end if;
  end loop;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'password'
  ) then
    revoke select (password) on public.users from anon, authenticated;
    revoke update (password) on public.users from anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5) سياسات users — كل مستخدم يشوف صفّه، والإدارة فقط تكتب
-- ---------------------------------------------------------------------------
drop policy if exists users_select_self_or_admin on public.users;
create policy users_select_self_or_admin on public.users
  for select to authenticated
  using (id = (select (public.app_user_row()).id) or public.app_is_privileged());

-- أول دخول فقط: الموظف يربط صفّه بـ auth.uid() بتاعه (لو لسه غير مربوط).
drop policy if exists users_self_link on public.users;
create policy users_self_link on public.users
  for update to authenticated
  using (auth_user_id is null and lower(email) = lower(auth.jwt() ->> 'email'))
  with check (auth_user_id = auth.uid());

drop policy if exists users_write_admin on public.users;
create policy users_write_admin on public.users
  for all to authenticated
  using (public.app_is_privileged())
  with check (public.app_is_privileged());

-- ---------------------------------------------------------------------------
-- 6) سياسات العملاء — الإدارة / مدير الفرع / المشرف / المندوب صاحب العميل
-- ---------------------------------------------------------------------------
drop policy if exists customers_read_scoped on public.customers;
create policy customers_read_scoped on public.customers
  for select to authenticated
  using (
    public.app_is_privileged()
    or (
      public.app_user_role() in ('branch_manager', 'supervisor')
      and lower(coalesce(branch_name, '')) = lower(coalesce((public.app_user_row()).branch_name, ''))
    )
    or lower(coalesce(rep_name, '')) = lower(coalesce((public.app_user_row()).name, ''))
  );

drop policy if exists customers_write_scoped on public.customers;
create policy customers_write_scoped on public.customers
  for all to authenticated
  using (
    public.app_is_privileged()
    or (
      public.app_user_role() in ('branch_manager', 'supervisor')
      and lower(coalesce(branch_name, '')) = lower(coalesce((public.app_user_row()).branch_name, ''))
    )
    or lower(coalesce(rep_name, '')) = lower(coalesce((public.app_user_row()).name, ''))
  )
  with check (
    public.app_is_privileged()
    or (
      public.app_user_role() in ('branch_manager', 'supervisor')
      and lower(coalesce(branch_name, '')) = lower(coalesce((public.app_user_row()).branch_name, ''))
    )
    or lower(coalesce(rep_name, '')) = lower(coalesce((public.app_user_row()).name, ''))
  );

-- ---------------------------------------------------------------------------
-- 7) الفواتير والطلبات — صاحبها أو الإدارة
-- ---------------------------------------------------------------------------
drop policy if exists invoices_scoped on public.invoices;
create policy invoices_scoped on public.invoices
  for all to authenticated
  using (public.app_is_privileged() or rep_id = (select (public.app_user_row()).id))
  with check (public.app_is_privileged() or rep_id = (select (public.app_user_row()).id));

-- orders: عمود rep_id غير مؤكد في المخطط، فنتعامل مع الحالتين بأمان.
-- لو موجود → كل مندوب صفوفه. لو غير موجود → الإدارة فقط (مفيش وصول مجهول).
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'orders' and column_name = 'rep_id'
  ) then
    execute 'drop policy if exists orders_scoped on public.orders';
    execute 'create policy orders_scoped on public.orders
      for all to authenticated
      using (public.app_is_privileged() or rep_id = (select (public.app_user_row()).id))
      with check (public.app_is_privileged() or rep_id = (select (public.app_user_row()).id))';
  else
    execute 'drop policy if exists orders_admin_only on public.orders';
    execute 'create policy orders_admin_only on public.orders
      for all to authenticated
      using (public.app_is_privileged())
      with check (public.app_is_privileged())';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 8) الزيارات — كل مندوب زياراته، والمشرف/مدير الفرع زيارات فرعه
-- ---------------------------------------------------------------------------
drop policy if exists visits_scoped on public.visits;
create policy visits_scoped on public.visits
  for all to authenticated
  using (
    public.app_is_privileged()
    or rep_id = (select (public.app_user_row()).id)
    or (
      public.app_user_role() in ('branch_manager', 'supervisor')
      and rep_id in (
        select u2.id from public.users u2
        where lower(coalesce(u2.branch_name, '')) = lower(coalesce((public.app_user_row()).branch_name, ''))
      )
    )
  )
  with check (
    public.app_is_privileged()
    or rep_id = (select (public.app_user_row()).id)
  );

-- ---------------------------------------------------------------------------
-- 9) التارجت — المندوب صفوفه، والإدارة الكل
--    (targets مفيهوش rep_id — الملكية بالاسم rep_name + الفرع branch،
--     نفس نمط customers)
-- ---------------------------------------------------------------------------
drop policy if exists targets_scoped on public.targets;
create policy targets_scoped on public.targets
  for all to authenticated
  using (
    public.app_is_privileged()
    or lower(coalesce(rep_name, '')) = lower(coalesce((public.app_user_row()).name, ''))
    or (
      public.app_user_role() in ('branch_manager', 'supervisor')
      and lower(coalesce(branch, '')) = lower(coalesce((public.app_user_row()).branch_name, ''))
    )
  )
  with check (
    public.app_is_privileged()
    or lower(coalesce(rep_name, '')) = lower(coalesce((public.app_user_row()).name, ''))
  );

-- ---------------------------------------------------------------------------
-- 10) الكتالوج — قراءة لكل الموظفين، كتابة للإدارة فقط
-- ---------------------------------------------------------------------------
drop policy if exists products_read_all on public.products;
create policy products_read_all on public.products
  for select to authenticated
  using (true);

drop policy if exists products_write_admin on public.products;
create policy products_write_admin on public.products
  for all to authenticated
  using (public.app_is_privileged())
  with check (public.app_is_privileged());

-- ---------------------------------------------------------------------------
-- 11) جداول التحليلات/التوقعات/الملاحظات — مقفولة على المجهول،
--     والقراءة لكل الموظفين (بيانات داخلية غير شخصية)، والكتابة للمصرح لهم.
--     (الكتابة المقيدة بالمندوب تحتاج تأكيد أعمدة الملكية قبل تفعيلها.)
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['customer_item_sales','collection_forecasts','forecast_month_plans','customer_comments']
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on public.%I', t || '_read_authenticated', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read_authenticated', t
    );
    execute format('drop policy if exists %I on public.%I', t || '_write_privileged', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.app_is_privileged()) with check (public.app_is_privileged())',
      t || '_write_privileged', t
    );
  end loop;
end $$;

commit;

-- =============================================================================
--  تحقق بعد التنفيذ (قراءة فقط — نفّذها في SQL Editor)
-- =============================================================================
-- 1) مفيش سياسة مفتوحة للمجهول:
--    select tablename, policyname, roles from pg_policies
--     where schemaname='public' and 'anon' = any(roles);
--    المتوقع: صف واحد فقط (lookup_login_email مش policy، فهنا لازم صفر صفوف).
--
-- 2) كل جدول عليه RLS:
--    select relname, relrowsecurity from pg_class
--     where relnamespace='public'::regnamespace and relkind='r'
--       and relname in ('users','customers','invoices','orders','visits','targets','products');
--
-- 3) anon مالوش جداول:
--    select table_name from information_schema.role_table_grants
--     where grantee='anon' and table_schema='public';
--
-- 4) عمود password غير مقروء:
--    select grantee, privilege_type from information_schema.column_privileges
--     where table_name='users' and column_name='password';
--
-- =============================================================================
--  Rollback سريع (لو احتجت ترجع للخلف في نفس اليوم)
-- =============================================================================
--   begin;
--     drop policy if exists users_select_self_or_admin on public.users;
--     drop policy if exists users_self_link on public.users;
--     drop policy if exists users_write_admin on public.users;
--     drop policy if exists customers_read_scoped on public.customers;
--     drop policy if exists customers_write_scoped on public.customers;
--     drop policy if exists invoices_scoped on public.invoices;
--     drop policy if exists orders_scoped on public.orders;
--     drop policy if exists orders_admin_only on public.orders;
--     drop policy if exists visits_scoped on public.visits;
--     drop policy if exists targets_scoped on public.targets;
--     drop policy if exists products_read_all on public.products;
--     drop policy if exists products_write_admin on public.products;
--     grant all on all tables in schema public to anon;
--   commit;
--   (ثم أعِد تشغيل add_data_isolation_rls.sql لو رجعت لنسخة قديمة من التطبيق)
