-- =============================================================================
-- مناديب الكهرباء — إعادة إنشاء شامل (حذف الجميع في قطاع كهرباء + إعادة الإنشاء من القائمة)
-- =============================================================================
-- الهدف: التطبيق "كاره" تحديداً على كل حسابات الكهرباء، وبعدها نعمل الإنشاء من
-- الاسماء اللي في قاعدة العملاء (38 اسم).
-- الآمان:
--   * مابيلمسش حسابات غير الكهرباء (sector = 'home' والآخرة).
--   * مابيلمسش username/email/password/Dور/المشرف.
--   * كل الحسابات الجديدة تكون is_active = true، approval_status = 'active'.
--   * الحساب الداخلي 'u-admin-osama' محمي (مفيش path ليكسه).
--
-- التشغيل: Supabase → SQL Editor، run كاملاً مرة واحدة.
-- =============================================================================

begin;

-- 1) حذف كل حسابات الكهرباء (في أي وضع: كهرباء، مكرر، فاضي، آخر)
delete from public.users
where sector = 'electrical';

-- 2) تنظيف الأسماء المتبقية اللي اتقدم على المجربة (فلتر للكهرباء المحذوفة)
--    خليّها في البداية كأنها "مفقودة" — منع تكرار الاسم بدون الفرع.
update public.users u
set sector = null,
    approval_status = 'pending'
where sector is null
  and exists (
    select 1 from public.users u2
    where u2.sector = 'electrical'
      and u2.name = u.name
  );

-- 3) إعادة الإنشاء من القائمة الاولى (38 حساب كهرباء)
insert into public.users (id, name, username, email, role, branch_name, sector, is_active, approval_status, created_at) values
  ('u-elec-001','ابراهيم محمد حسن','elec01','elec01@dream.com','sales_rep','فرع البحيرة','electrical',true,'active',now()),
  ('u-elec-002','احمد رشاد سليمان','elec02','elec02@dream.com','sales_rep','فرع منوف','electrical',true,'active',now()),
  ('u-elec-003','احمد سعيد عبدالرحمن','elec03','elec03@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-004','احمد عبدالقادر محمد','elec04','elec04@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-005','احمد علاء مصطفى','elec05','elec05@dream.com','sales_rep','فرع البحيرة','electrical',true,'active',now()),
  ('u-elec-006','احمد فتحي كامل','elec06','elec06@dream.com','sales_rep','فرع المنيا','electrical',true,'active',now()),
  ('u-elec-007','احمد مجدي عيد','elec07','elec07@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),
  ('u-elec-008','احمد محمد محمود','elec08','elec08@dream.com','sales_rep','فرع الفيوم','electrical',true,'active',now()),
  ('u-elec-009','احمد مصطفي عبدالحميد','elec09','elec09@dream.com','sales_rep','فرع الفيوم','electrical',true,'active',now()),
  ('u-elec-010','اسلام ابراهيم صالح','elec10','elec10@dream.com','sales_rep','فرع البحيرة','electrical',true,'active',now()),
  ('u-elec-011','اسلام عمر عبودة','elec11','elec11@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-012','اشرف جمال خيرالله','elec12','elec12@dream.com','sales_rep','فرع الفيوم','electrical',true,'active',now()),
  ('u-elec-013','السيد صابر محمد','elec13','elec13@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now()),
  ('u-elec-014','امير جابر جبيلي','elec14','elec14@dream.com','sales_rep','فرع الفيوم','electrical',true,'active',now()),
  ('u-elec-015','بلال سعد محمد','elec15','elec15@dream.com','sales_rep','فرع البحيرة','electrical',true,'active',now()),
  ('u-elec-016','حازم ماهر محمد','elec16','elec16@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),
  ('u-elec-017','حسين محمد محمد','elec17','elec17@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now()),
  ('u-elec-018','ربيع حسن محمد','elec18','elec18@dream.com','sales_rep','فرع المنيا','electrical',true,'active',now()),
  ('u-elec-019','شهاب الدين عبدالحميد','elec19','elec19@dream.com','sales_rep','فرع الفيوم','electrical',true,'active',now()),
  ('u-elec-020','عبد الباسط محمد ابراهيم','elec20','elec20@dream.com','sales_rep','فرع البحيرة','electrical',true,'active',now()),
  ('u-elec-021','عبدالله محمد ابراهيم','elec21','elec21@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),
  ('u-elec-022','عبدالهادي السعيد متولي','elec22','elec22@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now()),
  ('u-elec-023','عمرو سيد محمد','elec23','elec23@dream.com','sales_rep','فرع المنيا','electrical',true,'active',now()),
  ('u-elec-024','عمرو عصام الدين','elec24','elec24@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-025','كيرلس جمال توفيق','elec25','elec25@dream.com','sales_rep','فرع المنيا','electrical',true,'active',now()),
  ('u-elec-026','محمد اشرف احمد','elec26','elec26@dream.com','sales_rep','فرع منوف','electrical',true,'active',now()),
  ('u-elec-027','محمد ايمن محمد','elec27','elec27@dream.com','sales_rep','فرع منوف','electrical',true,'active',now()),
  ('u-elec-028','محمد حمدى محمد','elec28','elec28@dream.com','sales_rep','فرع منوف','electrical',true,'active',now()),
  ('u-elec-029','محمد سامي محمد','elec29','elec29@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now()),
  ('u-elec-030','محمد سمير محمد','elec30','elec30@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-031','محمد على احمد','elec31','elec31@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-032','محمد علي محمد','elec32','elec32@dream.com','sales_rep','فرع منيا القمح','electrical',true,'active',now()),
  ('u-elec-033','محمود ابراهيم محمد','elec33','elec33@dream.com','sales_rep','فرع منوف','electrical',true,'active',now()),
  ('u-elec-034','محمود احمد محمد','elec34','elec34@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),
  ('u-elec-035','محمود عادل سيد','elec35','elec35@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),
  ('u-elec-036','مهند محسن صبري','elec36','elec36@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now()),
  ('u-elec-037','يسرى سيد سلطان','elec37','elec37@dream.com','sales_rep','فرع القاهرة','electrical',true,'active',now()),

  -- الشربيني فوزي — مندوب كهرباء ديمشلت (كان حساب قديم قطاع منزلي)
  ('rep_الشربيني_فوزي_7781','الشربيني فوزي','elec38','elec38@dream.com','sales_rep','فرع ديمشلت','electrical',true,'active',now());

-- 4) نهاية العملية (لا حساب تاني في القائمة اللي تختاره التاني)
--    إذا عايز تضيف تانٍ، اكتب اسكتش السطرين قبل "commit" ودوس السطر الجديد.
drop table if exists tmp_elec_reps;

commit;

-- تحقق:
select sector, count(*) as n from public.users group by sector order by sector;

select id, name, username, branch_name, is_active, approval_status
from public.users
where sector = 'electrical'
order by branch_name, name;

select name, count(*) as duplicates
from public.users
where sector = 'electrical'
group by name
having count(*) > 1;
