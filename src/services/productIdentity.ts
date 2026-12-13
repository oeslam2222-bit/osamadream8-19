import type { Product } from '../types';

/**
 * مفتاح هوية الصنف — **الكود لوحده**.
 *
 * الكود هو مفتاح العمل الحقيقي، وده مش قرار ours: جدول products على السيرفر
 * عليه `CREATE UNIQUE INDEX products_code_unique_idx ON products (lower(trim(code)))`
 * (supabase/production-hardening.sql). يعني قاعدة البيانات نفسها بتقول إن
 * الصنف = الكود، وإن صنفين بنفس الكود مستحيل وجودهم مع بعض.
 *
 * كان المفتاح `code + color + size`، وده كان سبب التكرار اللي المستخدم شايفه:
 * الشيت بيجيب نفس الكود بأكثر من صف، والصفوف دي بتختلف في اللون/الحجم فعلياً
 * (صف فاضي، صف فيه مسافة زيادة، صف بالحجم بس)، فالمفتاح المركّب كان بيعاملها
 * كأنها أصناف مختلفة — والكتالوج كان بيكبر بعد كل رفع بدل ما يدمج.
 *
 * اللون والحجم **attributes** للصنف مش جزء من هويته: لو اتغيّروا للصنف اللي
 * موجود، التحديث يغيّر الصنف نفسه — مش يعمل واحد جديد.
 *
 * الدالة دي **مرجع واحد** لكل حاجة بتهتم بهوية الصنف:
 *   - `deduplicateProductArray` (شيل التكرار بعد الاستيراد)
 *   - `sanitizeProducts` (اللي بيستدعيه فوق)
 *   - `importProductsList` في AppContext (مطابقة الشيت بالكتالوج الحالي)
 *
 * لازم يبقوا كلهم على نفس الدالة: لو الدمج استخدم مفتاح والفلترة استخدمت
 * تاني، الدمج بيعرف إن الصنف موجود والفلترة بتعتبره جديد، فالصف بيفضل في
 * الكتالوج من غير ما حد ياخد باله.
 */
export const normalizeProductCodeKey = (raw?: string | number | null): string => {
  if (raw === undefined || raw === null) return '';
  let value = String(raw).trim();
  if (!value) return '';
  // الأرقام العربية (٠-٩) → أرقام لاتينية. الشيت بيجيب أكواد بالكتابة دي،
  // وسطر واحد ممكن يكون لاتيني في شيت تاني — من غير التحويل دول هيبقى صنفين
  // مختلفين لنفس الصنف في نفس الكتالوج.
  value = value.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  // فواصل الآلاف والمسافات (شامل الـnon-breaking) جوّه الرقم.
  value = value.replace(/[,_\s\u00a0]/g, '');
  // إكسل بيكتب الأرقام العشرية .0 في آخر الكود.
  value = value.replace(/\.0+$/, '');
  // البادئة أو اللاحقة # اللي شيتات التصدير بتضيفها (مثل 1005741 # أو #1005741).
  value = value.replace(/^#+/, '').replace(/#+$/, '');
  return value.toLowerCase();
};

/**
 * مفتاح الكود الفرعي كما يأتي من الشيت، مع الحفاظ على علامة المتغير (#).
 *
 * مهم: `1000` و`1000#` ليسا نفس الصنف. الأول كود أساسي، والثاني متغير
 * تابع له. إزالة # هنا كانت تدمج المتغيرات الخمسة في صف واحد قبل أن تصل
 * لمرحلة التجميع، فتضيع الألوان والمقاسات والرصيد الخاص بكل متغير.
 */
export const normalizeVariantCodeKey = (raw?: string | number | null): string => {
  if (raw === undefined || raw === null) return '';
  let value = String(raw).trim();
  if (!value) return '';
  value = value.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  value = value.replace(/[,_\s\u00a0]/g, '');
  value = value.replace(/\.0+$/, '');
  return value.toLowerCase();
};

const normalizeTextKey = (value?: string | number | null): string =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u0640\u064B-\u0652]/g, '')
    .replace(/\s+/g, ' ');


/**
 * مفتاح **تنظيف التكرار** — بيتجاهل ضوضاء صيغة الكود الموحد.
 *
 * السبب الحقيقي للتكرار اللي المستخدم شايفه اتكتشف على بيانات الإنتاج نفسها:
 * الجدول فيه جولتين من الرفع (25 نوفمبر و27 نوفمبر) بنفس الأصناف بالظبط،
 * لكن `unified_code` اتغيّر شكله بينهم: `#1000063` صار `1000063`،
 * و`1005379# 42` صار `1005379_#_42`.
 *
 * لأن الـ id كان مبني على `unifiedCode || code`، تغيّر الصيغة = id جديد = صف
 * جديد على السيرفر، والصف القديم ما بتمسحش (RPC المسح مش موجود → 404).
 * المفتاح ده بيجمّع الصفين لأنهم نفس الصنف فعليًا:
 *
 *   - الكود الأساسي (بعد تحويل الأرقام العربية وإزالة # والفواصل)
 *   - اللون والمقاس (دي بتفرّق المتغيرات الحقيقية لنفس الكود)
 *   - القطاع (نفس الكود في قطاعين = صنفين مختلفين، مش تكرار)
 *
 * fallback من غير كود: الاسم + اللون + المقاس + الباركود.
 */
export const productDedupeKey = (p: Product): string => {
  if (!p) return '';
  const sector = p.sector === 'electrical' ? 'electrical' : p.sector === 'both' || p.sector === 'all' ? 'both' : 'home';
  const color = normalizeTextKey(p.color);
  const size = normalizeTextKey(p.size);
  const code = normalizeProductCodeKey(p.code);
  const unified = normalizeProductCodeKey(p.unifiedCode);
  const base = code || unified;
  if (base) return `c:${base}|${color}|${size}|${sector}`;
  return `n:${normalizeTextKey(p.name)}|${color}|${size}|${normalizeTextKey(p.barcode)}|${sector}`;
};

/**
 * هل صنفان هما نفس بند السلة؟ نفس المتغير فقط (نفس الموحّد، أو نفس الكود
 * واللون والمقاس بعد إعادة تسمية الشيت). لون مختلف بكود أساسي واحد =
 * بند مختلف — لكل لون باركوده الخاص الذي يتبعت لـDynamics.
 */
export const isSameCartLine = (a: Product, b: Product): boolean => {
  if (!a || !b) return false;
  if (String(a.id || '') && a.id === b.id) return true;
  const codeA = normalizeProductCodeKey(a.code);
  const codeB = normalizeProductCodeKey(b.code);
  const uniA = normalizeProductCodeKey(a.unifiedCode);
  const uniB = normalizeProductCodeKey(b.unifiedCode);
  if (uniA && uniB) return uniA === uniB && (!codeA || !codeB || codeA === codeB);
  if (codeA && codeB) {
    return (
      codeA === codeB &&
      normalizeTextKey(a.color) === normalizeTextKey(b.color) &&
      normalizeTextKey(a.size) === normalizeTextKey(b.size)
    );
  }
  return false;
};

/**
 * إزالة تكرار الهوية بعد الدمج التدريجي — اللاحق بيغلب (أحدث صف من السيرفر).
 * خفيف: Map واحدة بلا إعادة تطبيع أسعار/أسماء زي `sanitizeProducts` —
 * للمسارات اللي الطرفين فيها متنضفين أصلًا. بيلمّ صفوف جولتين رفع بنفس
 * الصنف لكن IDs مختلفة (صيغة الموحد اتغيرت بين الجولات).
 *
 * الكود الموحد هو المعرّف الفريد للصنف (مع الباركود على السيرفر): نفس
 * الموحد + اللون + المقاس + القطاع = نفس الصنف مهما اختلف الكود الأساسي
 * بين الصفوف — ممنوع يظهر مرتين. من غير موحد بنرجع لهوية التنظيف العادية.
 */
export const deduplicateByDedupeKey = (list: Product[]): Product[] => {
  if (!Array.isArray(list) || list.length < 2) return list;
  const byKey = new Map<string, Product>();
  list.forEach((p) => {
    if (!p) return;
    const unified = normalizeProductCodeKey(p.unifiedCode);
    const k = unified
      ? `u:${unified}|${normalizeTextKey(p.color)}|${normalizeTextKey(p.size)}|${p.sector === 'electrical' ? 'electrical' : p.sector === 'both' || p.sector === 'all' ? 'both' : 'home'}`
      : productDedupeKey(p);
    byKey.set(k || `__row_${byKey.size}`, p);
  });
  return byKey.size === list.length ? list : Array.from(byKey.values());
};

/**
 * id ثابت مبني على محتوى الصنف نفسه (مش على رقم الصف في الشيت ولا على صيغة
 * الكود الموحد). نفس الصنف في أي رفع = نفس الـid = upsert بيحدّث نفس الصف
 * بدل ما يزوّد صف جديد.
 */
export const makeStableProductId = (p: Product, fallbackIndex = 0): string => {
  if (!p) return `prod-row-${fallbackIndex + 1}`;
  const slug = (v?: string | number | null) =>
    String(v ?? '').replace(/[^a-zA-Z0-9\u0600-\u06FF_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 60);
  const base =
    slug(normalizeProductCodeKey(p.code)) ||
    slug(String(p.code ?? '').trim()) ||
    slug(String(p.unifiedCode ?? '').trim()) ||
    slug(p.name);
  const variant = [slug(p.color), slug(p.size)].filter(Boolean).join('_');
  if (!base) return `prod-row-${fallbackIndex + 1}`;
  return variant ? `prod-${base}__${variant}` : `prod-${base}`;
};

/**
 * البحث عن صنف في الكتالوج **بالهوية مش بالـid فقط**.
 *
 * السبب: `id` الصنف مبني على الكود + اللون + المقاس (`makeStableProductId`)،
 * يعني لو الشيت الجديد غيّر صيغة اللون/المقاس (أو صف اتشال) الـid بيتغيّر،
 * والسلة القديمة بتفضل ماسكة الـid القديم → `createOrder` كان بيرمي
 * «أحد الأصناف لم يعد موجوداً في النظام» والصنف موجود أصلًا.
 *
 * الترتيب: الـid مباشرة → الكود (وهو مفتاح التفرد الحقيقي في القاعدة) →
 * الكود الموحد → هوية الكود+اللون+المقاس → الاسم.
 * بيرجع `undefined` لو الصنف فعلاً اتشال من الكتالوج.
 */
export const findProductByIdentity = (
  list: Product[],
  target?: Product | null
): Product | undefined => {
  if (!target) return undefined;
  const id = String(target.id || '').trim();
  if (id) {
    const byId = list.find((p) => p && p.id === id);
    if (byId) return byId;
  }

  const code = normalizeProductCodeKey(target.code);
  if (code) {
    const byCode = list.find((p) => normalizeProductCodeKey(p.code) === code);
    if (byCode) return byCode;
  }

  const unified = normalizeProductCodeKey(target.unifiedCode);
  if (unified) {
    const byUnified = list.find((p) => normalizeProductCodeKey(p.unifiedCode) === unified);
    if (byUnified) return byUnified;
  }

  const identity = productIdentityKey(target);
  if (identity) {
    const byIdentity = list.find((p) => productIdentityKey(p) === identity);
    if (byIdentity) return byIdentity;
  }

  const name = normalizeTextKey(target.name);
  if (name) {
    const targetCode = normalizeProductCodeKey(target.code);
    const targetUnified = normalizeProductCodeKey(target.unifiedCode);
    const color = normalizeTextKey(target.color);
    const size = normalizeTextKey(target.size);
    return list.find((p) => {
      if (normalizeTextKey(p.name) !== name) return false;
      if (normalizeTextKey(p.color) !== color || normalizeTextKey(p.size) !== size) return false;
      // ممنوع الدمج لما الطرفين عندهم أكواد **مختلفة**: الكود هو هوية الصنف
      // الحقيقية (unique index على الكود في القاعدة) والاسم ممكن يتكرر بين
      // أصناف مستقلة — كان هيدّي صنف غلط بدل "غير موجود".
      const pCode = normalizeProductCodeKey(p.code);
      if (targetCode && pCode && targetCode !== pCode) return false;
      const pUnified = normalizeProductCodeKey(p.unifiedCode);
      if (targetUnified && pUnified && targetUnified !== pUnified) return false;
      return true;
    });
  }
  return undefined;
};

export const productIdentityKey = (p: Product): string => {
  // هوية الصنف = الكود الأساسي + الكود الموحد.
  // الكود الأساسي قد يتكرر 10 مرات بنفس الاسم ولكن بكود موحد / لون / حجم / مخزون مختلف.
  // كل صف في الشيت يبقى صنف مستقل في الكتالوج — لا دمج، لا حذف.
  const code = normalizeVariantCodeKey(p.code);
  const unified = normalizeVariantCodeKey(p.unifiedCode);
  if (code && unified) return `c:${code}|u:${unified}`;
  if (code && !unified) return `c:${code}|u:none`;
  if (!code && unified) return `c:none|u:${unified}`;

  // مفيش كود أساس ولا كود موحد: نرجع للون + الحجم + الاسم كهوية.
  const color = normalizeTextKey(p.color);
  const size = normalizeTextKey(p.size);
  const name = normalizeTextKey(p.name);
  const barcode = normalizeTextKey(p.barcode);
  return `c:none|u:none|${name}|${color}|${size}|${barcode}`;
};

/**
 * عدّ الصفوف المكرّرة في قائمة منتجات، بنفس تعريف الدمج.
 *
 * بيستخدمه الاستيراد عشان يقدر يقول للمستخدم «اتقرأ 5,800 صف ودمجناهم في
 * 4,508 صنف» — بدل ما الرقم الكبير يخلّيه يفتكر إن التطبيق ضاع منه حاجة.
 */
export function countDuplicateProductRows(products: Product[]): {
  duplicateRows: number;
  uniqueCount: number;
} {
  const seen = new Set<string>();
  let duplicateRows = 0;
  products.forEach((p) => {
    if (!p) return;
    const key = productIdentityKey(p);
    if (seen.has(key)) duplicateRows += 1;
    else seen.add(key);
  });
  return { duplicateRows, uniqueCount: seen.size };
}

export const deduplicateProductArray = (list: Product[]): Product[] => {
  const map = new Map<string, number>();
  const distinct: Product[] = [];
  list.forEach((p) => {
    if (!p) return;
    const key = productIdentityKey(p);
    const existingIdx = map.get(key);
    if (existingIdx === undefined) {
      map.set(key, distinct.length);
      distinct.push(p);
    } else {
      const existing = distinct[existingIdx];
      distinct[existingIdx] = {
        ...existing,
        ...p,
        id: existing.id || p.id,
        branchStockReserved: existing.branchStockReserved,
        mainWarehouseReserved: existing.mainWarehouseReserved,
        branchStocks: existing.branchStocks,
        branchStockActual: existing.branchStockActual,
        mainWarehouseActual: existing.mainWarehouseActual,
      };
    }
  });
  return distinct;
};

/**
 * دeduplicate منتجات بناءً على الكود الموحد (unifiedCode) أولاً.
 * لو نفس الكود الموحد بألوان/أحجام مختلفة → تدمج كمنتج واحد مع تعدد الألوان.
 * لو مفيش كود موحد → ترجع للكود العادي (code).
 */
export const deduplicateProductsByUnifiedCode = (list: Product[]): Product[] => {
  if (!Array.isArray(list)) return [];

  const byUnifiedCode = new Map<string, Product[]>();
  const noUnifiedCode: Product[] = [];

  list.forEach((p) => {
    if (!p) return;
    const uCode = normalizeProductCodeKey(p.unifiedCode);
    if (uCode) {
      const arr = byUnifiedCode.get(uCode) || [];
      arr.push(p);
      byUnifiedCode.set(uCode, arr);
    } else {
      noUnifiedCode.push(p);
    }
  });

  const result: Product[] = [];

  // كل مجموعة ذات كود موحد واحد → منتج واحد مع تعدد الألوان/المقاسات
  byUnifiedCode.forEach((products, uCode) => {
    const first = products[0];
    const merged: Product = {
      ...first,
      unifiedCode: uCode,
      // نجمع الألوان والمقاسات المختلفة في notas أو نتركها كما هي
      // هنا نأخذ أول صنف كنموذج ونحدث معلوماته من باقي الصفوف
    };

    // دمج الألوان والمقاسات المختلفة في notas إذا كانت مختلفة
    const colors = new Set(products.map((p) => p.color).filter(Boolean));
    const sizes = new Set(products.map((p) => p.size).filter(Boolean));
    if (colors.size > 1 || sizes.size > 1) {
      merged.color = [...colors].join('، ');
      merged.size = [...sizes].join('، ');
    }

    result.push(merged);
  });

  // المنتجات اللي مفيش لها كود موحد → نطبق عليها الدالة العادية
  if (noUnifiedCode.length > 0) {
    result.push(...deduplicateProductArray(noUnifiedCode));
  }

  return result;
};
