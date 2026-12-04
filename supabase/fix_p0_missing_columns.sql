-- =============================================================================
--  إصلاح نواقص المخطط قبل تشغيل p0_auth_lockdown.sql
-- =============================================================================
--  1) users.sector مفقود — التطبيق بيطلبه في كل استعلام users
--     (USER_SELECT_BY_TABLE) و p0 بيطالبه في get_my_profile().
--     من غيره: 42703 في p0 + كل استعلام users بيرجع خطأ.
--
--  2) targets مفيهوش rep_id — سياسة targets_scoped في p0 بقت تعتمد على
--     rep_name + branch (نفس نمط customers) — التعديل ده اتعمل جوه
--     p0_auth_lockdown.sql نفسه، مفيش حاجة تانية مطلوبة منك له.
--
--  التنفيذ: SQL Editor → نفّذ الملف ده → بعدها أعد تشغيل p0_auth_lockdown.sql.
-- =============================================================================

alter table public.users add column if not exists sector text;

comment on column public.users.sector is
  'القطاع (home / electrical / both / all) — لعزل البيانات بين القطاعات';
