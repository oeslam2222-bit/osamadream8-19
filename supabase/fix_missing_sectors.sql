-- إصلاح الحسابات اللي قطاعها أو فرعها فاضي (اللي بتشوف بيانات صفر).
-- شغّل الملف كله في Supabase → SQL Editor.
-- كل خطوة بتعدّل الحسابات الفاضية بس، ومش بتلمس أي حساب عنده قطاع.
-- الأفضل تاخد نسخة احتياطية من جدول users قبل التشغيل، أو تشغّل الملف كله
-- بين BEGIN و ROLLBACK الأول وتشوف الأرقام.

-- 0) معاينة: مين ناقصه قطاع أو فرع؟
SELECT id, name, email, role, branch_name, sector, supervisor_id,
       (auth_user_id IS NULL) AS not_linked_to_auth
FROM public.users
WHERE coalesce(btrim(sector), '') = ''
   OR coalesce(btrim(branch_name), '') = ''
ORDER BY role, branch_name, name;

BEGIN;

-- 1) فرع المندوب/المشرف من اسمه في جدول العملاء (لو الفرع فاضي)
WITH rep_branch AS (
  SELECT btrim(c.rep_name) AS rep_name,
         min(btrim(c.branch_name)) AS branch_name
  FROM public.customers c
  WHERE coalesce(btrim(c.rep_name), '') <> ''
    AND coalesce(btrim(c.branch_name), '') <> ''
  GROUP BY 1
)
UPDATE public.users u
SET branch_name = rb.branch_name
FROM rep_branch rb
WHERE coalesce(btrim(u.branch_name), '') = ''
  AND u.role IN ('sales_rep', 'supervisor')
  AND btrim(u.name) = rb.rep_name;

-- 2) قطاع المشرف من قطاع أغلب مناديبـه
WITH rep_sector AS (
  SELECT supervisor_id,
         sector,
         count(*) AS n,
         row_number() OVER (
           PARTITION BY supervisor_id
           ORDER BY count(*) DESC, sector
         ) AS rn
  FROM public.users
  WHERE supervisor_id IS NOT NULL
    AND coalesce(btrim(sector), '') <> ''
  GROUP BY supervisor_id, sector
)
UPDATE public.users u
SET sector = rs.sector
FROM rep_sector rs
WHERE u.id = rs.supervisor_id
  AND rs.rn = 1
  AND coalesce(btrim(u.sector), '') = '';

-- 3) قطاع المندوب من قطاع مشرفه
UPDATE public.users u
SET sector = s.sector
FROM public.users s
WHERE u.supervisor_id = s.id
  AND coalesce(btrim(u.sector), '') = ''
  AND coalesce(btrim(s.sector), '') <> '';

-- 4) قطاع الحساب من اسم الفرع (كهرباء / منزلي)
UPDATE public.users
SET sector = CASE
    WHEN branch_name ILIKE '%كهرب%'
      OR branch_name ILIKE '%electric%'
      OR branch_name ILIKE '%لمب%'
      OR branch_name ILIKE '%كابل%' THEN 'electrical'
    ELSE 'home'
  END
WHERE coalesce(btrim(sector), '') = ''
  AND (
    branch_name ILIKE '%كهرب%'
    OR branch_name ILIKE '%electric%'
    OR branch_name ILIKE '%لمب%'
    OR branch_name ILIKE '%كابل%'
    OR branch_name ILIKE '%منزل%'
    OR branch_name ILIKE '%home%'
    OR branch_name LIKE '%16%'
    OR branch_name LIKE '%46%'
    OR branch_name LIKE '%56%'
    OR branch_name LIKE '%66%'
    OR branch_name LIKE '%76%'
    OR branch_name LIKE '%91%'
    OR branch_name LIKE '%96%'
  );

-- 5) اللي فضل فاضي — لازم يتظبط باليد
SELECT id, name, email, role, branch_name, sector, supervisor_id
FROM public.users
WHERE coalesce(btrim(sector), '') = ''
   OR coalesce(btrim(branch_name), '') = ''
ORDER BY role, name;

COMMIT;

-- 5ب) الحسابات المعروفة اللي فضلت فاضية (كلها فروع منزلية)
UPDATE public.users
SET sector = 'home'
WHERE coalesce(btrim(sector), '') = ''
  AND id IN (
    'u-rep-037-ahmdfthy',      -- ahmdfthy — فرع الفيوم
    'u-1790766234314',         -- ahmed samir — فرع القاهرة
    'u-1791465034858',         -- ELsharbeny Khalifa — فرع ديمشلت
    'u-1788775214010',         -- eslam omar — فرع منيا القمح
    'u-1791642482160',         -- Mahmoud Elgrasy — فرع البحيرة
    'rep_محمد_قاسم_7784',      -- محمد قاسم — فرع البحيرة
    'u-1790159395495',         -- Ahmed Lasheen — فرع ديمشلت
    'u-1790161816568',         -- mohamed saadon — فرع ديمشلت
    'u-1791461337837'          -- taha — فرع ديمشلت
  );

-- 6) تحقق بعد التشغيل
SELECT coalesce(nullif(btrim(sector), ''), '(فاضي)') AS sector,
       role,
       count(*) AS users
FROM public.users
GROUP BY 1, 2
ORDER BY 1, 2;
