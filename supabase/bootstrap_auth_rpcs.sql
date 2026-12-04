-- =============================================================================
--  Bootstrap — الدوال الضرورية لتسجيل الدخول فقط (بدون تغيير RLS)
-- =============================================================================
--  ليه الملف ده؟
--  لو `p0_auth_lockdown.sql` لسه ما اتنفّذش (أو وقف عند فحص ما قبل التنفيذ),
--  التطبيق بيرجع 404 على:
--      rpc/lookup_login_email
--      rpc/get_my_profile
--      rpc/required_client_version
--  والدخول بيرفض برسالة «خدمة المصادقة المركزية غير مكتملة الإعداد».
--
--  الملف ده بينشئ الدوال الثلاثة + جدول app_release فقط — idempotent
--  (create or replace / if not exists) وبدون أي فحوصات ما قبل التنفيذ،
--  فيتنفّذ بأمان في أي قاعدة.
--
--  ⚠️ هذا حل مؤقت للدخول. الأمان الكامل (RLS + سحب صلاحيات anon +
--     إخفاء عمود password) لسه مطلوب: نفّذ بعده supabase/p0_auth_lockdown.sql
--     بعد ما تجهّز شروطه (شوف docs/P0_AUTH_ROLLOUT.md).
--
--  الترتيب المقترح:
--     1) secure_user_credentials.sql   (إخفاء عمود password)
--     2) bootstrap_auth_rpcs.sql       (الملف ده — لإعادة الدخول فوراً)
--     3) p0_auth_lockdown.sql          (الإقفال الكامل)
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1) تحويل اسم المستخدم/الهاتف → إيميل تسجيل الدخول (نفس تعريف p0)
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

revoke all on function public.lookup_login_email(text) from public;
grant execute on function public.lookup_login_email(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2) ملف صاحب الجلسة — يُقرأ بعد نجاح signInWithPassword (نفس تعريف p0)
-- ---------------------------------------------------------------------------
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

revoke all on function public.get_my_profile() from public;
grant execute on function public.get_my_profile() to authenticated;

-- ---------------------------------------------------------------------------
-- 3) بوابة إصدار العميل + الدالة اللي بتجيب الحد الأدنى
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

revoke all on function public.required_client_version() from public;
grant execute on function public.required_client_version() to anon, authenticated;

commit;

-- =============================================================================
--  تحقق (قراءة فقط):
--    select proname from pg_proc p
--      join pg_namespace n on n.oid = p.pronamespace
--     where n.nspname = 'public'
--       and proname in ('lookup_login_email','get_my_profile','required_client_version');
--    المتوقع: 3 صفوف.
-- =============================================================================
