# HANDOFF — حالة الشغل (لم يُرفع بعد)

> اقرأ الملف ده في أول أي محادثة جديدة قبل أي تعديل. أي شات جديد يفتح نفس المجلد ويشوف نفس التعديلات.

## آخر طلب للمستخدم
تحسين التهنيج وتقليل egress في تطبيق مبيعات عربي (كتالوج / كاشير / مندوب / عملاء / تارجت) على الموبايل والويب — **بدون كسر أي شاشة أو الديزاين أو هوية اللون**.

## اللي خلص (كله uncommitted في الشغّال)
1. **فصل الكارت عن AppContext**
   - ملف جديد: `src/context/cartContext.tsx` (`CartContext`, `useCart`, `CartSummary`, fallback آمن لو الـprovider مش موجود).
   - حالة `cart` نفسها **فضلت في `AppProvider`** (مصدر واحد) — الفصل في التوزيع بس، لتقليل المخاطرة.
   - شيل `cart/addToCart/updateCartItem/removeFromCart/clearCart/getCartSummary` من `appContextTypes.ts` و`contextValue`/deps في `AppContext.tsx`، ولف الـchildren بـ`<CartContext.Provider value={cartValue}>`.
   - 9 ملفات اتحولت لـ`useCart()`: `App.tsx`, `Navbar.tsx`, `Sidebar.tsx`, `ModernCartDrawer.tsx`, `PosCashierSidebar.tsx`, `OrderBuilderModal.tsx`, `ProductCatalog.tsx`, `ProductCodeInspectorModal.tsx`, `ProductVariantModal.tsx`.
   - **بدون `useMemo`** على قيمة الكارت (stale closures كانت هتضيّع تعديل الكمية).
2. **فهرس فلترة الكتالوج** في `ProductCatalog.tsx`: `catalogFilterIndex` (name/code/unified/barcode/dept/brand جاهزة lowercase) + `nameCollator` واحد بدل `localeCompare` لكل مقارنة.
3. **تقليل egress**:
   - `AppContext.tsx`: حذف `FULL_REFRESH_FALLBACK_MS` (كان بيعمل تنزيل كامل دوري عند فشل البصمة). التنزيل الكامل مسموح فقط عند: `force` / تغيّر ختم إصدار منشور / مفيش بيانات محلية.
   - `supabaseService.ts`: 8 بصمات اتحولت من `count: 'exact'` إلى `select('updated_at')` (customers/products/targets/visits/invoices/forecast month/forecast plans/customer comments). المتبقي 3 `head: true` بس.
   - `areContentStampsEqual` بقت تقارن على `maxUpdatedAt` فقط؛ ~30 موضع في `AppContext.tsx` اتحدّث (unchanged / canIncremental / countStillShort).
   - `empty?: boolean` اتضاف للبصمات بديلًا عن `count === 0` (مع إبقاء `count` كـ`null` للتوافق مع البصمات القديمة).
   - سقف الصفحات: `MAX_CUSTOMER_PAGES` و`MAX_VISIT_PAGES` من 5 → 10 (5,000 → 10,000) + تحذير في الكونسول عند الوصول للسقف.
4. **ديزاين/موبايل**: `brand-v2.css` بلوكات v2.3–v2.9 (KPI، درج التنقل، شبكات، 10px، أبعاد كروت 16px)، تباين أزرار emerald/amber/teal/blue من 500→700 في 11 ملف، `ProductImage.tsx` مقاسات 420/200/800 (كانت 550/220/950)، `line-clamp-2` في `catalog/ProductCard.tsx`، `visits` useMemo في `DashboardHome.tsx`، stepper `blue-700` + `truncate` في `OrderBuilderModal.tsx`.
5. **`.gitignore`** أعيدت كتابته (قواعد `*-passwords.csv`, `*-accounts.csv`, `*.apk`, `node-compile-cache/`, `*_tmp_*.cjs/.mjs`, `build-output.txt` …) وتحقّق بـ`git check-ignore -v --no-index`.

## التحقق اللي اتعمل
`bun` **غير مثبت** — استخدم:
```
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build
node node_modules/vitest/vitest.mjs run      # لا تستخدم --reporter=basic (يفشل في vitest 5)
```
آخر نتيجة: tsc = 0، build = 0 (`✓ built in ~16.6s`، precache 111 entry / 5865 KiB)، vitest 3 ملفات / 9 اختبارات ناجحة.

## ⚠️ مفتوح / لازم قبل أي commit أو push
- **138 ملف لسه staged** وفيهم أسرار: `auth-temp-passwords.csv`, `auth-email-changes.csv`, `electrical-reps-accounts.csv`, `new-reps-to-create.csv`, `public/tantawy-sales.apk` (7.8MB), `node-compile-cache/`, `_tmp_*.cjs/.mjs`, `build_run*.txt`, `_/workspace/...` — لازم `git restore --staged` عليهم الأول. إجمالي الشغّال دلوقتي: 235 ملف.
- **فحص بصري لم يتم** (التطبيق وراء تسجيل دخول Supabase): الكاشير (زيادة كمية / حذف صنف / فاتورة) والكتالوج (بحث / فلتر / ترتيب) محتاجين عين المستخدم.
- `package.json` فيه سكربتان مكسوران بيشاورا على مجلد `scripts/` المحذوف: `auth:create-users`, `nace:smoke`.
- غير متحقق: إن عمود `updated_at` موجود ومفهرس على الجداول الثمانية في Supabase (محتاج صلاحية DB).

## ملاحظات مهمة
- `index.html` بيشاور على `/src/main.tsx`. ملفات الجذر `App.tsx` / `main.tsx` / `index.css` (47KB) **نسخ قديمة غير مستخدمة** — متعدّلهمش.
- ترتيب CSS في `src/main.tsx`: index → tailwind-utilities → missing-utilities → theme-tokens → mobile-styles → beautiful-cards → app-shell → identity → brand-v2 → electronic-invoice → item-sales-page → theme-consistency → customer-card → fonts.
- حرب `!important`: brand-v2=273، theme-consistency=251، app-shell=179، identity=52 (~755)، و`theme-consistency` بيتحمّل بعد `brand-v2` (بيغلبه).
- `public/` = 26MB و`dist/tantawy-sales.apk` = 7.8MB بيترفعوا مع كل deploy؛ `vite.config.ts` `globIgnores` بتستثنيهم من precache.
- مقاسات سابقة: dist = 32MB، JS/CSS خام 6.17MB، entry 1,346.98 kB / 379.92 gz.
- **لم يتم فصل `products`** عن AppContext (بتتغير نادرًا وقت المزامنة، والفصل كان هيلمس عشرات الملفات بلا مكسب مقيس).
