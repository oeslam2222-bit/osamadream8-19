-- =============================================================================
--  إصلاح: ربط حساب Supabase Auth بملف public.users بيرجع 403
-- =============================================================================
--  الخطأ:
--    PATCH /rest/v1/users?email=eq... → 403
--    "new row violates row-level security policy for table data_change_history"
--
--  السبب:
--    جدول data_change_history (من tamper_evidence.sql) عليه trigger بيحاكي كل
--    UPDATE/DELETE على جداول العمل. tamper_evidence.sql بيعطي GRANT INSERT،
--    لكن الـ grants بتعدي على RLS: الجدول عليه RLS من غير أي سياسة INSERT،
--    فلما trigger يحاول يكتب السجل بدور المستخدم → يترفض 42501 → يفشل الـUPDATE
--    كله على users (وأي جدول تاني فيه trigger).
--
--  الإصلاح: سياسة INSERT واحدة للمصادق فقط. القراءة مش محتاجة (التطبيق مش
--  بيقرا الجدول ده، وقراءة السجل من SQL Editor بتعدّي RLS أصلاً كـpostgres).
--
--  نفّذ الملف ده في Supabase SQL Editor. آمن للتكرار.
-- =============================================================================

-- (لو RLS مش مفعّل أصلاً، التفعيل هنا مش هيكسر حاجة — السياسة هتشتغل بعده)
alter table public.data_change_history enable row level security;

-- سجل الأحداث append-only: النسخة بتاعتنا للإضافة بس.
drop policy if exists data_change_history_insert on public.data_change_history;
create policy data_change_history_insert on public.data_change_history
  for insert to authenticated
  with check (true);

-- (ملاحظة: مفيش سياسة SELECT — يعني الأدوار العادية مش هتقدر تقرا سجل التغييرات.
--  القراءة للإدارة بتتعمل من SQL Editor مباشرة.)

-- تأكيد
select polname, polcmd, roles
  from pg_policies
 where schemaname = 'public'
   and tablename = 'data_change_history';
