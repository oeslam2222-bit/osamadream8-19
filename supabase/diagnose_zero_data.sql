-- =============================================================================
-- تشخيص: البيانات ظاهرة صفر / مشاكل الحسابات
-- =============================================================================
-- كل الاستعلامات هنا قراءة فقط (SELECT). شغّلها في Supabase → SQL Editor.
-- نفّذها كلها مرة واحدة، وشوف النتائج.
-- =============================================================================

-- 1) توزيع الحسابات على الدور والقطاع
SELECT
  coalesce(role, '(فاضي)')      AS role,
  coalesce(sector, '(فاضي)')    AS sector,
  count(*)                      AS users
FROM public.users
GROUP BY 1, 2
ORDER BY users DESC;

-- 2) حسابات ناقصة بيانات مهمة (دي أشهر سبب لتصفير البيانات)
SELECT id, name, username, role, branch_name, sector, supervisor_id,
       is_active, approval_status, auth_user_id
FROM public.users
WHERE coalesce(trim(branch_name), '') = ''
   OR coalesce(trim(sector), '') = ''
   OR coalesce(trim(supervisor_id), '') = ''
ORDER BY role, name;

-- 3) مشرفين معندهمش ولا مندوب مربوط بيهم (بيشوفوا صفر)
SELECT s.id, s.name, s.username, s.role, s.branch_name, s.sector,
       count(r.id) AS linked_reps
FROM public.users s
LEFT JOIN public.users r ON r.supervisor_id = s.id
WHERE s.role IN ('supervisor', 'branch_manager')
GROUP BY s.id, s.name, s.username, s.role, s.branch_name, s.sector
ORDER BY linked_reps, s.name;

-- 4) مناديب مربوطين بمشرف مش موجود
SELECT r.id, r.name, r.username, r.supervisor_id, r.branch_name, r.sector
FROM public.users r
WHERE coalesce(trim(r.supervisor_id), '') <> ''
  AND NOT EXISTS (SELECT 1 FROM public.users s WHERE s.id = r.supervisor_id);

-- 5) أسماء فيها «مشرف» أو «مدير» ودورها مسجل مندوب
SELECT id, name, username, role, branch_name, sector
FROM public.users
WHERE role = 'sales_rep'
  AND (name ILIKE '%مشرف%' OR name ILIKE '%مدير%')
ORDER BY name;

-- 6) تكرار اسم المستخدم أو الإيميل
SELECT lower(coalesce(username, '')) AS username, count(*) AS n, array_agg(id) AS ids
FROM public.users
GROUP BY 1 HAVING count(*) > 1
UNION ALL
SELECT lower(coalesce(email, '')) AS email, count(*) AS n, array_agg(id) AS ids
FROM public.users
GROUP BY 1 HAVING count(*) > 1;

-- 7) حسابات مش مربوطة بحساب دخول (auth_user_id فاضي)
SELECT id, name, username, email, role, branch_name, sector, auth_user_id
FROM public.users
WHERE auth_user_id IS NULL
ORDER BY role, name;

-- 8) حجم البيانات الفعلي وعدد الصفوف اللي قطاعها فاضي
SELECT 'customers' AS tbl, count(*) AS rows,
       count(*) FILTER (WHERE sector IS NULL) AS sector_null
FROM public.customers
UNION ALL
SELECT 'invoices', count(*), count(*) FILTER (WHERE sector IS NULL) FROM public.invoices
UNION ALL
SELECT 'visits', count(*), count(*) FILTER (WHERE sector IS NULL) FROM public.visits
UNION ALL
SELECT 'products', count(*), count(*) FILTER (WHERE sector IS NULL) FROM public.products;

-- 9) إجمالي العملاء/الفواتير لكل قطاع
SELECT 'customers' AS tbl, coalesce(sector, '(فاضي)') AS sector, count(*) FROM public.customers GROUP BY 2
UNION ALL
SELECT 'invoices', coalesce(sector, '(فاضي)'), count(*) FROM public.invoices GROUP BY 2
ORDER BY 1, 3 DESC;

-- 10) عملاء اسم المندوب بتاعهم مش مطابق لأي مستخدم (المندوب بيشوف صفر)
SELECT c.rep_name, count(*) AS customers
FROM public.customers c
WHERE coalesce(trim(c.rep_name), '') <> ''
  AND NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE trim(u.name) = trim(c.rep_name)
  )
GROUP BY c.rep_name
ORDER BY customers DESC
LIMIT 50;

-- 12) حساب واحد بالتفصيل (غيّر الإيميل لو محتاج)
SELECT id, name, username, email, role, branch_name, sector, supervisor_id,
       is_active, approval_status, auth_user_id,
       (auth_user_id IS NULL) AS not_linked_to_auth
FROM public.users
WHERE lower(email) = lower('heshamabd11@dream.com');

-- 12ب) المناديب المربوطين بالحساب ده
SELECT r.id, r.name, r.username, r.role, r.branch_name, r.sector
FROM public.users r
WHERE r.supervisor_id = (SELECT id FROM public.users WHERE lower(email) = lower('heshamabd11@dream.com'));

-- 12ج) عدد الحسابات المشاركة في نفس الفرع والقطاع
SELECT role, count(*) AS users
FROM public.users
WHERE lower(coalesce(branch_name, '')) = (
        SELECT lower(coalesce(branch_name, '')) FROM public.users
        WHERE lower(email) = lower('heshamabd11@dream.com')
      )
  AND coalesce(sector, '') = (
        SELECT coalesce(sector, '') FROM public.users
        WHERE lower(email) = lower('heshamabd11@dream.com')
      )
GROUP BY role;

-- 11) فروع الفواتير اللي مش مطابقة لفرع أي مستخدم (فلتر الفرع بيرجّع صفر)
SELECT i.branch_name, count(*) AS invoices
FROM public.invoices i
WHERE coalesce(trim(i.branch_name), '') <> ''
  AND NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE trim(u.branch_name) = trim(i.branch_name)
  )
GROUP BY i.branch_name
ORDER BY invoices DESC
LIMIT 50;
