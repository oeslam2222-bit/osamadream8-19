import { idbGet, idbSet } from './storageService';
import { supabase } from './supabaseService';
import { UserRole } from '../types';

export const PERMISSIONS_STORAGE_KEY = 'tantawy_custom_permissions_v1';
const CLOUD_TABLE = 'user_tab_permissions';

export interface UserPermissionOverride {
  userId: string;
  allowedTabs: string[];
  updatedAt: string;
}

export interface PermissionDefaults {
  [role: string]: string[];
}

// Default tab sets per role (mirrors ROLE_ALLOWED_TABS in App.tsx)
export const DEFAULT_ROLE_TABS: PermissionDefaults = {
  developer: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'reps', 'customer_item_sales', 'dashboard', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'excel', 'users', 'guide', 'permissions', 'audit_log', 'pending_sync', 'd365_audit', 'd365_open'],
  admin: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'reps', 'customer_item_sales', 'dashboard', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'excel', 'users', 'guide', 'permissions', 'audit_log', 'pending_sync', 'd365_open'],
  // صفحة المستخدمين للإدارة والمطور/الدعم الفني فقط — مش لمدير الفرع أو المشرف.
  branch_manager: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'reps', 'customer_item_sales', 'dashboard', 'product_sales', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'guide', 'pending_sync', 'd365_open'],
  supervisor: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'reps', 'customer_item_sales', 'dashboard', 'product_sales', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'pending_sync', 'd365_open'],
  // المطور والدعم الفني مدمجين في دور واحد — نفس التابات.
  technical_support: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'reps', 'customer_item_sales', 'dashboard', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'excel', 'users', 'guide', 'permissions', 'audit_log', 'pending_sync', 'd365_audit', 'd365_open'],
  sales_rep: ['home', 'catalog', 'offers', 'all_customers', 'customers', 'customer_item_sales', 'targets', 'visits', 'returns', 'returns_customers', 'invoices', 'inventory', 'pending_sync', 'd365_open'],
  legal_advisor: ['home', 'legal_advisor', 'pending_sync'],
  // أمين المخزن بيجهّز ويغلّق الطلبيات من شاشة الفواتير — لازم تاب 'invoices'
  warehouse_keeper: ['home', 'invoices', 'returns', 'inventory', 'catalog', 'offers', 'guide', 'pending_sync'],
};

// All available tabs with labels
export const ALL_AVAILABLE_TABS: { id: string; label: string; icon?: string }[] = [
  { id: 'home', label: 'الرئيسية' },
  { id: 'catalog', label: 'كتالوج المنتجات' },
  { id: 'offers', label: 'العروض والخصومات' },
  { id: 'all_customers', label: 'العملاء' },
  { id: 'reps', label: 'المناديب' },
  { id: 'customer_item_sales', label: 'مبيعات الأصناف' },
  { id: 'dashboard', label: 'المتابعة والاعتماد' },
  { id: 'targets', label: 'الأهداف والأداء' },
  { id: 'visits', label: 'الزيارات الميدانية' },
  { id: 'returns', label: 'مرتجعات المخزن' },
  { id: 'returns_customers', label: 'عملاء المرتجعات' },
  { id: 'invoices', label: 'الفواتير' },
  { id: 'inventory', label: 'المخزون' },
  { id: 'excel', label: 'الإكسل والمزامنة' },
  { id: 'users', label: 'إدارة المستخدمين' },
  { id: 'pending_sync', label: 'مزامنة معلقة' },
  { id: 'guide', label: 'دليل النظام' },
  { id: 'permissions', label: 'الصلاحيات' },
  { id: 'audit_log', label: 'سجل التدقيق' },
  { id: 'legal_advisor', label: 'الشؤون القانونية' },
  { id: 'd365_audit', label: 'مطابقة Dynamics (للمطور)' },
  { id: 'd365_open', label: 'متابعة طلبيات Dynamics' },
];

// ---------- كاش محلي (IndexedDB): احتياطي لو النت قطع ----------
async function readLocal(): Promise<UserPermissionOverride[]> {
  try {
    const data = await idbGet<UserPermissionOverride[]>(PERMISSIONS_STORAGE_KEY);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function saveCustomPermissions(overrides: UserPermissionOverride[]): Promise<boolean> {
  try {
    return await idbSet(PERMISSIONS_STORAGE_KEY, overrides);
  } catch {
    return false;
  }
}

// ---------- المصدر الأساسي: Supabase (بيتشارك بين كل الأجهزة) ----------
/** الأدمن بيجيب صلاحيات الكل، والمستخدم العادي بيجيب صفه هو بس (RLS). لو السحابة مش متاحة نرجع للكاش. */
export async function getCustomPermissions(): Promise<UserPermissionOverride[]> {
  try {
    const { data, error } = await supabase.from(CLOUD_TABLE).select('user_id, allowed_tabs, updated_at');
    if (error) return readLocal();
    const rows: UserPermissionOverride[] = (data || []).map((r: any) => ({
      userId: String(r.user_id),
      allowedTabs: Array.isArray(r.allowed_tabs) ? r.allowed_tabs : [],
      updatedAt: r.updated_at || '',
    }));
    // نحدّث الكاش بآخر نسخة من السحابة (بدون مسح صفوف مستخدمين تانيين لو الصف الحالي بس هو اللي رجع)
    const local = await readLocal();
    const merged = [...rows, ...local.filter((l) => !rows.some((r) => r.userId === l.userId) && rows.length === 0)];
    saveCustomPermissions(rows.length ? rows : merged).catch(() => {});
    return rows;
  } catch {
    return readLocal();
  }
}

export async function getUserAllowedTabs(userId: string, role: UserRole): Promise<string[]> {
  const overrides = await getCustomPermissions();
  const override = overrides.find((o) => o.userId === userId);
  if (override) return override.allowedTabs;
  return DEFAULT_ROLE_TABS[role] || ['home'];
}

export async function setUserAllowedTabs(userId: string, tabs: string[], updatedBy?: string): Promise<boolean> {
  try {
    const { error } = await supabase.from(CLOUD_TABLE).upsert(
      { user_id: userId, allowed_tabs: tabs, updated_by: updatedBy || null, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' }
    );
    if (error) return false;
    const local = (await readLocal()).filter((o) => o.userId !== userId);
    local.push({ userId, allowedTabs: tabs, updatedAt: new Date().toISOString() });
    saveCustomPermissions(local).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function resetUserPermissions(userId: string): Promise<boolean> {
  try {
    const { error } = await supabase.from(CLOUD_TABLE).delete().eq('user_id', userId);
    if (error) return false;
    const local = (await readLocal()).filter((o) => o.userId !== userId);
    saveCustomPermissions(local).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** ينقل صلاحيات اتحفظت قبل كده على الجهاز ده لـ Supabase (مرة، للأدمن). بيرجّع عدد اللي اترفع. */
export async function syncLocalPermissionsToCloud(updatedBy?: string): Promise<number> {
  try {
    const local = await readLocal();
    if (!local.length) return 0;
    const { data, error } = await supabase.from(CLOUD_TABLE).select('user_id');
    if (error) return 0;
    const have = new Set((data || []).map((r: any) => String(r.user_id)));
    const missing = local.filter((o) => !have.has(o.userId) && Array.isArray(o.allowedTabs) && o.allowedTabs.length > 0);
    if (!missing.length) return 0;
    const { error: e2 } = await supabase.from(CLOUD_TABLE).upsert(
      missing.map((o) => ({ user_id: o.userId, allowed_tabs: o.allowedTabs, updated_by: updatedBy || null, updated_at: o.updatedAt || new Date().toISOString() })),
      { onConflict: 'user_id' }
    );
    return e2 ? 0 : missing.length;
  } catch {
    return 0;
  }
}

export function getDefaultTabsForRole(role: UserRole): string[] {
  return DEFAULT_ROLE_TABS[role] || ['home'];
}
