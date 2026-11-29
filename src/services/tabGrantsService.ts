import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabaseService';

export const AREA_ANALYTICS_TAB = 'area_analytics';
const DEFAULT_ROLES = ['supervisor', 'branch_manager', 'admin', 'developer'];
const ALWAYS_ROLES = ['admin', 'developer'];

export interface TabGrant {
  user_id: string;
  tab: string;
  allowed: boolean;
}

export const canManageTabGrants = (role?: string) => role === 'admin' || role === 'developer';

/** هل المستخدم يشوف التبويب؟ القاعدة الافتراضية للدور، وصف في tab_grants بيغلبها (إلا الأدمن/المطور دايماً يشوفوا). */
export function resolveTabAccess(role: string | undefined, grant: boolean | undefined): boolean {
  if (role && ALWAYS_ROLES.includes(role)) return true;
  if (grant !== undefined) return grant;
  return !!role && DEFAULT_ROLES.includes(role);
}

export function defaultTabAccess(role?: string): boolean {
  return !!role && DEFAULT_ROLES.includes(role);
}

export function useAreaAnalyticsAccess(userId?: string, role?: string): boolean {
  const [grant, setGrant] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    supabase
      .from('tab_grants')
      .select('allowed')
      .eq('user_id', userId)
      .eq('tab', AREA_ANALYTICS_TAB)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!alive) return;
        // لو الجدول لسه ما اتعملش أو فيه خطأ: نرجع للافتراضي حسب الدور
        setGrant(error || !data ? undefined : !!(data as any).allowed);
      });
    return () => { alive = false; };
  }, [userId]);
  return resolveTabAccess(role, grant);
}

export function useTabGrantsAdmin() {
  const [grants, setGrants] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    const { data, error: err } = await supabase.from('tab_grants').select('user_id, allowed').eq('tab', AREA_ANALYTICS_TAB);
    if (err) {
      setError('جدول الصلاحيات لسه ما اتعملش. شغّل سكريبت tab_grants.sql في Supabase.');
      return;
    }
    setError(null);
    const m: Record<string, boolean> = {};
    (data || []).forEach((r: any) => { m[r.user_id] = !!r.allowed; });
    setGrants(m);
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const setGrant = async (userId: string, allowed: boolean | null, byId?: string) => {
    if (allowed === null) {
      const { error: err } = await supabase.from('tab_grants').delete().eq('user_id', userId).eq('tab', AREA_ANALYTICS_TAB);
      if (err) { setError('تعذر حفظ الصلاحية.'); return; }
    } else {
      const { error: err } = await supabase.from('tab_grants').upsert(
        { user_id: userId, tab: AREA_ANALYTICS_TAB, allowed, updated_by: byId || null, updated_at: new Date().toISOString() },
        { onConflict: 'user_id,tab' }
      );
      if (err) { setError('تعذر حفظ الصلاحية.'); return; }
    }
    await reload();
  };
  return { grants, error, setGrant };
}
