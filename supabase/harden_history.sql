-- =============================================================================
--  تشديد أمن سجل التغييرات (data_change_history)
-- =============================================================================
--  الجدول فيه ~280 سجل تغييرات حساس (قيم قديمة للعملاء/المستخدمين).
--  الـanon لازم ما يقدرش يقرأه ولا يكتبه نهائياً — القراءة للإدارة بس.
--  آمن للتكرار.
-- =============================================================================

-- 1) تأكد RLS مفعّل
alter table public.data_change_history enable row level security;

-- 2) امنع أي وصول للـanon (عادة نمنح GRANT SELECT Archived — نلغيه)
revoke all on public.data_change_history from anon;

-- 3) الـauthenticated: قراءة للإدارة فقط، وإضافة عبر الـtriggers (service)
drop policy if exists dch_no_anon_select on public.data_change_history;
drop policy if exists dch_insert on public.data_change_history;
drop policy if exists data_change_history_insert on public.data_change_history;

-- لا توجد سياسة SELECT للـauthenticated العادي → ما حدش يقرأ السجل غير الإدارة (service_role يتجاوز RLS)
create policy dch_insert on public.data_change_history
  for insert to authenticated
  with check (true);

-- 4) صلاحيات الجدول: INSERT للـauthenticated (للـtriggers)، SELECT مرفوض للعامة
grant insert on public.data_change_history to authenticated;
revoke select on public.data_change_history from authenticated;

-- تحقق (قراءة فقط):
--   select polname, polcmd, roles from pg_policies where tablename='data_change_history';
