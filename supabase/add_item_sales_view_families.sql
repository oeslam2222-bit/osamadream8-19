-- ==============================================================================
-- TANTAWY GROUP — إضافة عائلة الصنف لفيو مبيعات الأصناف
--
-- ليه؟ الفيو القديم كان بيرجّع item_group بس، واللي غالباً «عام». المشرف
-- والمندوب بيقروا من الفيو ده، فالعائلة كانت بتظهر «عام». الأعمدة الحقيقية
-- (التعريفات + عائلة الصنف) موجودة في جدول customer_item_sales، بنضيفها للفيو.
--
-- التنفيذ: Supabase Dashboard → SQL Editor → الصق الملف كله → Run.
-- آمن: CREATE OR REPLACE VIEW بيضيف الأعمدة الجديدة في آخر الفيو من غير
-- ما يمسح البيانات. الكود بيشتغل قبل وبعد التنفيذ (بيرجع للفيو القديم لوحده).
-- ==============================================================================

CREATE OR REPLACE VIEW public.view_customer_monthly_item_sales AS
SELECT
    customer_account,
    invoicing_name,
    rep_name,
    warehouse,
    month,
    item_code,
    item_name,
    item_group,
    SUM(quantity) AS total_quantity,
    SUM(amount) AS total_amount,
    COUNT(DISTINCT sales_order) AS total_orders,
    MAX(definitions) AS definitions,
    MAX(family_dimension) AS family_dimension
FROM public.customer_item_sales
GROUP BY customer_account, invoicing_name, rep_name, warehouse, month, item_code, item_name, item_group;

GRANT SELECT ON public.view_customer_monthly_item_sales TO authenticated, anon;

-- ملاحظة: لو الأعمدة definitions/family_dimension فاضية في الجدول، الفيو مش
-- هيزوّد حاجة. الحل ساعتها إعادة استيراد شيت المبيعات بأعمدة التعريفات
-- وعائلة الصنف من شاشة «شيتات الإكسل».
