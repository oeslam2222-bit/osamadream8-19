import {
  Building2,
  CloudLightning,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Server,
  ShieldCheck,
  ShoppingCart,
  UploadCloud,
  Users,
  Wifi,
  WifiOff,
  Zap
} from 'lucide-react';
import { Onboarding } from "./components/Onboarding";
import { SyncStatusCenter } from './components/SyncStatusCenter';
import { SplashScreen } from "./components/SplashScreen";
import { ToastProvider } from "./components/ui/Toast";
import React, { Component, ErrorInfo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DreamDeliveryDashboard } from './components/DreamDeliveryDashboard';
import { LoginPage } from './components/LoginPage';
import { UpdateRequiredGate } from './components/UpdateRequiredGate';
import { Navbar } from './components/Navbar';
import { DesktopSidebar } from './components/layout/DesktopSidebar';
import { AppProvider, useApp } from './context/AppContext';
import { useCart } from './context/cartContext';
import { ThemeProvider, useTheme } from './context/themeContext';
import { getUserAllowedTabs, getCustomPermissions, ALL_AVAILABLE_TABS, UserPermissionOverride } from './services/permissionService';
import { canSeeD365OpenSyncUI } from './services/d365FeatureFlags';
import { EncouragementProvider } from './components/EncouragementSystem';
import { InvoiceProvider } from './context/invoiceContext';
import { CustomerProvider } from './context/customerContext';
import { Customer, Invoice, UserRole } from './types';
import { buildOrderCreatedToastMessage } from './services/offlineSyncHelpers';

export const ROLE_ALLOWED_TABS: Record<UserRole, string[]> = {
  developer: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers', 'reps',
    'dashboard', 'product_sales', 'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers',
    'excel', 'users', 'guide', 'permissions', 'audit_log', 'legal_advisor', 'pending_sync', 'd365_audit', 'd365_open'
  ],
  admin: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers', 'reps',
    'dashboard', 'product_sales', 'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers',
    'users', 'guide', 'permissions', 'audit_log', 'legal_advisor', 'pending_sync', 'd365_open'
  ],
  // صفحة الفريق/المستخدمين مش من اختصاص مدير الفرع أو المشرف — للإدارة والمطور/الدعم الفني بس.
  branch_manager: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers', 'reps',
    'dashboard', 'product_sales', 'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers',
    'guide', 'pending_sync', 'd365_open'
  ],
  supervisor: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers', 'reps',
    'dashboard', 'product_sales', 'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers',
    'pending_sync', 'd365_open'
  ],
  sales_rep: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers',
    'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers', 'pending_sync', 'd365_open'
  ],
  // المطور والدعم الفني دور واحد مدمج — نفس التابات بالظبط.
  technical_support: [
    'home', 'catalog', 'offers', 'promotions', 'customer_item_sales', 'all_customers', 'customers', 'reps',
    'dashboard', 'product_sales', 'targets', 'collection', 'visits', 'invoices', 'returns', 'returns_customers',
    'excel', 'users', 'guide', 'permissions', 'audit_log', 'legal_advisor', 'pending_sync', 'd365_audit', 'd365_open'
  ],
  legal_advisor: ["home", "legal_advisor", "pending_sync"],
  // أمين المخزن: شاشة الفواتير للتجهيز والتسليم + المرتجعات
  warehouse_keeper: ["returns", "invoices"],
};

// Lightweight Skeleton for tab transitions
/**
 * هيكل التحميل بين التبويبات — كان سطح كحلي غامق ثابت، فكان بيلمع كحلي
 * في نص الشاشة الفاتحة مع كل تنقل. بقى نفس كارت التطبيق في الوضعين.
 */
const TabLoadingSkeleton = () => (
  <div className="rounded-[18px] border border-[var(--app-border)] bg-[var(--app-card)] p-8 shadow-[var(--app-shadow-card)] flex flex-col items-center justify-center min-h-[350px] space-y-4 animate-in fade-in">
    <div className="w-12 h-12 rounded-2xl bg-[var(--app-primary-tint)] text-[var(--app-primary-text)] ring-1 ring-[var(--app-border)] flex items-center justify-center animate-spin">
      <Loader2 className="w-6 h-6" />
    </div>
    <div className="text-center">
      <h3 className="font-black text-[var(--app-text)] text-sm">جاري تحميل البيانات...</h3>
      <p className="text-xs text-[var(--app-text-muted)] mt-1">يتم جلب محتويات القسم وتجهيزها بأعلى سرعة</p>
    </div>
  </div>
);

/**
 * أداة تحويل الاستيراد المسمّى (named export) إلى React.lazy.
 *
 * كل الصفحات الثقيلة (تحليلات/رسومات/Excel/PDF) كانت بتتحمّل في الحزمة
 * الرئيسية مع أول فتح، حتى لو الموظف داخل على الصفحة الرئيسية بس. التحميل
 * الكسول هنا بيقسّمها لحزم صغيرة بتتنزّل وقت فتح الصفحة فقط — أسرع دخول
 * و egress أولي أقل.
 */
function lazyNamed<
  K extends string,
  M extends Record<K, React.ComponentType<any>>
>(factory: () => Promise<M>, name: K): React.LazyExoticComponent<M[K]> {
  return React.lazy(async () => {
    const mod = await factory();
    return { default: mod[name] };
  });
}

const ProductCatalog = lazyNamed(() => import('./components/ProductCatalog'), 'ProductCatalog');
const AllCustomersAnalyticsView = lazyNamed(() => import('./components/AllCustomersAnalyticsView'), 'AllCustomersAnalyticsView');
const SmartProfilePage = lazyNamed(() => import('./components/SmartProfilePage'), 'SmartProfilePage');
const TargetsDashboard = lazyNamed(() => import('./components/TargetsDashboard'), 'TargetsDashboard');
const SettingsCenterView = lazyNamed(() => import('./components/SettingsCenterView'), 'SettingsCenterView');
const UnifiedRepPerformanceView = lazyNamed(() => import('./components/UnifiedRepPerformanceView'), 'UnifiedRepPerformanceView');
const CustomerItemSalesView = lazyNamed(() => import('./components/CustomerItemSalesView'), 'CustomerItemSalesView');
const SupervisorDashboard = lazyNamed(() => import('./components/SupervisorDashboard'), 'SupervisorDashboard');
const OrdersPipelineView = lazyNamed(() => import('./components/OrdersPipelineView'), 'OrdersPipelineView');
const ExcelImportExport = lazyNamed(() => import('./components/ExcelImportExport'), 'ExcelImportExport');
const UserManager = lazyNamed(() => import('./components/UserManager'), 'UserManager');
const D365AuditPage = lazyNamed(() => import('./components/D365AuditPage'), 'D365AuditPage');
const D365OpenOrdersPage = lazyNamed(() => import('./components/D365OpenOrdersPage'), 'D365OpenOrdersPage');
const SystemWorkflowGuide = lazyNamed(() => import('./components/SystemWorkflowGuide'), 'SystemWorkflowGuide');
const VisitsDashboard = lazyNamed(() => import('./components/VisitsDashboard'), 'VisitsDashboard');
const CollectionCommandCenter = lazyNamed(() => import('./components/CollectionCommandCenter'), 'CollectionCommandCenter');
const AuditLogView = lazyNamed(() => import('./components/AuditLogView'), 'AuditLogView');
const LegalAdvisorDashboard = lazyNamed(() => import('./components/LegalAdvisorDashboard'), 'LegalAdvisorDashboard');
const RoleLimitedHome = lazyNamed(() => import('./components/RoleLimitedHome'), 'RoleLimitedHome');
const UnifiedReturnsView = lazyNamed(() => import('./components/UnifiedReturnsView'), 'UnifiedReturnsView');
const PermissionManagerModal = lazyNamed(() => import('./components/PermissionManagerModal'), 'PermissionManagerModal');
const OrderBuilderModal = lazyNamed(() => import('./components/OrderBuilderModal'), 'OrderBuilderModal');
const PromotionsOffersView = lazyNamed(() => import('./components/PromotionsOffersView'), 'PromotionsOffersView');
const ElectronicInvoiceModal = lazyNamed(() => import('./components/ElectronicInvoiceModal'), 'ElectronicInvoiceModal');
const PendingSyncView = lazyNamed(() => import('./components/PendingSyncView'), 'PendingSyncView');

/**
 * التبويبات الزائرة بتفضل في DOM مخفية بـ display:none بدل ما تتفكّك مع كل
 * تنقل — فالرجوع بيكون فوري وإعادة جلب البيانات بتتلغي للتوابيب الحديثة.
 * حد أقصى 5 تبويبات (الأحدث آخرًا) عشان الذاكرة والخلفية ما يزيدوش، والرئيسية
 * مثبّتة لأنها أكثر وجهة رجوع عند المندوبين.
 */
// 5 شاشات محفوظة: الرجوع لشاشة اتفتحت قبل كده فوري من غير إعادة تحميل وحساب.
// (تجربة 2 خلت كل تنقّل يبني الشاشة من الأول = بطء في التارجت/المناديب/العملاء.)
// الشاشات المخفية متجمّدة بـ TabPane (React.memo) فمش بتتعاد رسمها مع MainLayout.
const MOUNTED_TABS_LIMIT = 5;
const PINNED_TABS: readonly string[] = ['home'];
const ACTIVE_TAB_STORAGE_KEY = 'tantawy_active_tab';

// صفحات تقيلة ما نفتحهاش تلقائي أول ما التطبيق يقوم (لو الجهاز علّق عليها، الريستارت كان بيرجّعه لنفس الصفحة)
const HEAVY_START_TABS = new Set(['product_sales', 'customer_item_sales']);

function readSavedActiveTab(userId?: string, allowGlobalFallback = true): string {
  const safe = (t: string) => (HEAVY_START_TABS.has(t) ? 'home' : t);
  try {
    if (userId) {
      const userScoped = localStorage.getItem(`${ACTIVE_TAB_STORAGE_KEY}:${userId}`);
      if (userScoped && userScoped.trim()) return safe(userScoped.trim());
    }
    if (allowGlobalFallback) {
      const saved = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
      if (saved && saved.trim()) return safe(saved.trim());
    }
  } catch {}
  return 'home';
}

function persistActiveTab(tab: string, userId?: string): void {
  const clean = tab && tab.trim() ? tab.trim() : 'home';
  try {
    localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, clean);
    if (userId) {
      localStorage.setItem(`${ACTIVE_TAB_STORAGE_KEY}:${userId}`, clean);
    }
  } catch {}
}

/** غلاف تبويب: بيختفي بـ display:none وهو محفوظ، وبيظهر فورًا عند الرجوع. */
const TabPaneInner: React.FC<{ hidden: boolean; children: React.ReactNode }> = ({ hidden, children }) => (
  <div style={hidden ? { display: 'none' } : undefined}>{children}</div>
);
/**
 * الشاشة المخفية «متجمّدة»: لما MainLayout يتعاد رسمه، مابنعيدش رسم شاشة
 * مخفية كانت مخفية قبل كده. بترجع تتحدث أول ما تظهر.
 */
const TabPane = React.memo(TabPaneInner, (prev, next) => prev.hidden && next.hidden);

const MainLayout: React.FC = () => {
  const { isDark } = useTheme();
  const [splashOpen, setSplashOpen] = useState(() => {
    try {
      return localStorage.getItem("tantawy_splash_seen") !== "true";
    } catch {
      return true;
    }
  });
  const {
    invoices, isOffline, currentUser, isAuthenticated, editPendingOrder,
    pendingInvoicesCount, flushPendingInvoices, offlineQueueCount, flushOfflineQueue,
  } = useApp();
  const { cart, getCartSummary } = useCart();

  const [activeTab, setActiveTabState] = useState<string>(() => readSavedActiveTab(currentUser?.id, false));
  const setActiveTab = useCallback((nextTab: React.SetStateAction<string>) => {
    setActiveTabState((prev) => {
      const resolved = typeof nextTab === 'function' ? nextTab(prev) : nextTab;
      const clean = resolved && resolved.trim() ? resolved.trim() : 'home';
      persistActiveTab(clean, currentUser?.id);
      return clean;
    });
  }, [currentUser?.id]);
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);
  const [orderInitialCustomer, setOrderInitialCustomer] = useState<Customer | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<Invoice | null>(null);
  const [appToastMsg, setAppToastMsg] = useState<string | null>(null);
  const [customerViewMode, setCustomerViewMode] = useState<'cards' | 'analytics'>('cards');
  /** مرجع عميل يُفتح بروفايله من شاشة التحليلات (مبيعات باليوم). */
  const [profileFocusCustomerId, setProfileFocusCustomerId] = useState<string | null>(null);

  // تم إهمال customerViewMode بعد دمج العملاء والتارجت في صفحة البروفايل الموحدة (SmartProfilePage)
  const [targetViewMode, setTargetViewMode] = useState<'cards' | 'dashboard'>('cards');

  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchSeq, setGlobalSearchSeq] = useState(0);
  /** جاري رفع الفواتير المعلقة (اللي اتحفظت أوفلاين) يدويًا من شريط الحالة */
  const [manualSyncRunning, setManualSyncRunning] = useState(false);
  /** مركز حالة المزامنة — تفاصيل الطابور المعلق والمزامنة اليدوية */
  const [syncCenterOpen, setSyncCenterOpen] = useState(false);
  const pendingTotal = (pendingInvoicesCount || 0) + (offlineQueueCount || 0);

  const handleManualFlush = async () => {
    if (manualSyncRunning || pendingTotal === 0) return;
    setManualSyncRunning(true);
    try {
      // الفواتير ليها طابور خاص، وباقي التغييرات (زيارات/عملاء/تارجت) في الـoutbox.
      await Promise.allSettled([flushPendingInvoices(), flushOfflineQueue()]);
    } catch {
      // الخطأ بيتسجل جوه الدالة نفسها — هنا مجرد مؤشر واجهة
    } finally {
      setManualSyncRunning(false);
    }
  };

  const [customPermissionOverrides, setCustomPermissionOverrides] = useState<UserPermissionOverride[]>([]);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);

  // Load custom permission overrides (admin-customized per user) once authenticated
  useEffect(() => {
    if (!isAuthenticated || !currentUser?.id) return;
    let active = true;
    const load = () =>
      getCustomPermissions().then((overrides) => {
        if (active) setCustomPermissionOverrides(overrides);
      }).catch(() => {}).finally(() => {
        if (active) setPermissionsLoaded(true);
      });
    load();
    // تحديث تلقائي: لما المستخدم يرجع للتطبيق، وكل 5 دقايق، عشان تعديل الأدمن يوصله من غير تسجيل خروج
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(load, 5 * 60 * 1000);
    return () => { active = false; document.removeEventListener('visibilitychange', onVisible); window.clearInterval(timer); };
  }, [isAuthenticated, currentUser?.id]);

  // تنقّل من مودال الفاتورة لصفحة مطابقة Dynamics (اختيار الطلبية بيتم عبر localStorage).
  useEffect(() => {
    const onNavAudit = () => setActiveTab('d365_audit');
    const onNavOrders = () => setActiveTab('invoices');
    window.addEventListener('tantawy:navigate-audit', onNavAudit as EventListener);
    window.addEventListener('tantawy:navigate-orders', onNavOrders as EventListener);
    return () => {
      window.removeEventListener('tantawy:navigate-audit', onNavAudit as EventListener);
      window.removeEventListener('tantawy:navigate-orders', onNavOrders as EventListener);
    };
  }, [setActiveTab]);

  const allowedTabs = useMemo(() => {
    if (!currentUser) return ['home'];
    // قفل صارم: تاب «الفريق/المستخدمين» للإدارة والمطور/الدعم الفني فقط —
    // حتى لو فيه override صلاحيات مخزّن بيمنحها لمدير فرع/مشرف، بتتشال هنا.
    const canSeeUsersTab =
      currentUser.role === 'admin' || currentUser.role === 'developer' || currentUser.role === 'technical_support';
    // تاب مطابقة Dynamics للمطور/الدعم الفني بس — حتى الأدمن ما يشوفوش.
    const canSeeAuditTab = currentUser.role === 'developer' || currentUser.role === 'technical_support';
    // متابعة طلبيات Dynamics المفتوحة: للأدوار التشغيلية الستة بس (مش مخزن/قانوني).
    // متابعة Dynamics مخفية مؤقتًا لحد اختبار دورة أمر بيع حقيقية — المطور بس (d365FeatureFlags).
    const canSeeOpenSyncTab = canSeeD365OpenSyncUI(currentUser.role);
    const stripUsersTab = (tabs: string[]): string[] =>
      tabs.filter((t) => (t !== 'users' || canSeeUsersTab) && (t !== 'd365_audit' || canSeeAuditTab) && (t !== 'd365_open' || canSeeOpenSyncTab));
    // شاشة الإعدادات متاحة لكل الأدوار (بيانات الحساب والفروع والإشعارات)
    if (currentUser.role === 'admin' || currentUser.role === 'developer') {
      // الإكسل/رفع البيانات للمطوّر والدعم الفني فقط — الإدارة بتتابع وتعتمد
      const tabs = currentUser.role === 'developer' ? ROLE_ALLOWED_TABS.developer : ROLE_ALLOWED_TABS.developer.filter((t) => t !== 'excel' && t !== 'd365_audit');
      return Array.from(new Set([...tabs, 'settings']));
    }
    // أمين المخزن: صفحة المرتجعات فقط (+ الإعدادات لبيانات الحساب). أي إضافة من مركز الصلاحيات بتتطبق ما عدا الرئيسية.
    if (currentUser.role === 'warehouse_keeper') {
      const ov = customPermissionOverrides.find((o) => o.userId === currentUser.id);
      const extra = ov && Array.isArray(ov.allowedTabs) ? ov.allowedTabs.filter((t) => t !== 'home' && t !== 'pending_sync') : [];
      return stripUsersTab(Array.from(new Set(['home', 'returns', 'settings', ...extra])));
    }
    const baseTabs = ROLE_ALLOWED_TABS[currentUser.role] || ROLE_ALLOWED_TABS.sales_rep || ['home'];
    const override = customPermissionOverrides.find((o) => o.userId === currentUser.id);
    if (override && Array.isArray(override.allowedTabs) && override.allowedTabs.length > 0) {
      // الشاشات اللي بتظهر في مركز الصلاحيات بتتحدد من تخصيص الأدمن بالكامل (تفعيل وإيقاف).
      // أي شاشة تانية مش في المركز (زي الإعدادات) بتفضل على حسب الدور.
      const managed = new Set(ALL_AVAILABLE_TABS.map((t) => t.id));
      const unmanaged = baseTabs.filter((t) => !managed.has(t));
      return stripUsersTab(Array.from(new Set([...unmanaged, ...override.allowedTabs, 'home', 'settings', 'pending_sync'])));
    }
    return stripUsersTab(Array.from(new Set([...baseTabs, 'settings', 'pending_sync'])));
  }, [currentUser, customPermissionOverrides]);

  // Restore user-scoped tab on account switch and keep localStorage synced
  const lastActiveTabUserIdRef = useRef<string | undefined>(currentUser?.id);
  useEffect(() => {
    if (currentUser?.id && lastActiveTabUserIdRef.current !== currentUser.id) {
      lastActiveTabUserIdRef.current = currentUser.id;
      const savedForUser = readSavedActiveTab(currentUser.id, false);
      persistActiveTab(savedForUser, currentUser.id);
      if (savedForUser !== activeTab) {
        setActiveTabState(savedForUser);
        return;
      }
    } else if (!currentUser?.id) {
      lastActiveTabUserIdRef.current = undefined;
    }

    if (currentUser && permissionsLoaded) {
      const allowed = allowedTabs.includes(activeTab);
      if (!allowed) {
        setActiveTab(currentUser.role === 'warehouse_keeper' ? 'returns' : 'home');
      } else {
        persistActiveTab(activeTab, currentUser.id);
      }
    }
  }, [currentUser?.id, currentUser?.role, activeTab, allowedTabs, permissionsLoaded, setActiveTab]);

  // تنقّل من شاشات تانية (مثلاً خطة الزيارات ← المرتجعات) بدون ما نمرر props
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const tab = (e as CustomEvent).detail?.tab as string | undefined;
      const customerId = (e as CustomEvent).detail?.customerId as string | undefined;
      // فتح بروفايل عميل من أي مكان (إشعار، بوب أوب الزيارة...)
      if (customerId) {
        const profileTab = allowedTabs.includes('customers') ? 'customers' : allowedTabs.includes('reps') ? 'reps' : null;
        if (profileTab) {
          setProfileFocusCustomerId(customerId);
          setActiveTab(profileTab);
        }
        return;
      }
      if (!tab) return;
      const target = allowedTabs.includes(tab)
        ? tab
        : tab === 'returns' && allowedTabs.includes('returns_customers')
        ? 'returns_customers'
        : null;
      if (target) setActiveTab(target);
    };
    window.addEventListener('dream:navigate', onNavigate);
    return () => window.removeEventListener('dream:navigate', onNavigate);
  }, [allowedTabs, setActiveTab]);

  /**
   * سجل التبويبات المحفوظة mounted (مخفية) — كل تبويب جديد بيتسجّل آخر القائمة
   * والقديم بيتفكّك لما يتجاوز الحد (LRU). تغيّر المستخدم بيمسح القائمة عشان
   * ما يفضلش محتوى الحساب القديم مخفيًا شغّال في الخلفية.
   */
  const lastMountedUserIdRef = useRef<string | undefined>(currentUser?.id);
  const [mountedTabs, setMountedTabs] = useState<string[]>(() =>
    activeTab && activeTab !== 'home' ? ['home', activeTab].slice(-MOUNTED_TABS_LIMIT) : ['home']
  );
  useEffect(() => {
    const userChanged = lastMountedUserIdRef.current !== currentUser?.id;
    lastMountedUserIdRef.current = currentUser?.id;
    setMountedTabs((prev) => {
      const source = userChanged ? [] : prev;
      const next = source.filter((t) => t !== activeTab);
      next.push(activeTab);
      while (next.length > MOUNTED_TABS_LIMIT) {
        const evictIndex = next.findIndex((t) => t !== activeTab && !PINNED_TABS.includes(t));
        if (evictIndex === -1) break;
        next.splice(evictIndex, 1);
      }
      if (next.length === prev.length && next.every((t, i) => t === prev[i])) return prev;
      return next;
    });
  }, [activeTab, currentUser?.id]);

  // التبويب النشط بيتسجّل فورًا في نفس الـrender (قبل ما الـeffect يشتغل) عشان
  // ما يظهرش إطار فاضي وقت التنقل.
  const openTabs = useMemo(() => new Set([...mountedTabs, activeTab]), [mountedTabs, activeTab]);

  // تسخين حزم الشاشات الميدانية الأساسية في الخلفية بعد الدخول (أونلاين فقط، وقت الخمول)
  // حتى تفتح شاشات الكتالوج والزيارات والمرتجعات والتحصيل والفواتير فوراً وتكون جاهزة أوفلاين
  useEffect(() => {
    if (!isAuthenticated || !currentUser || isOffline) return;
    let cancelled = false;
    const warmFieldChunks = () => {
      if (cancelled || navigator.onLine === false) return;
      const loaders: Array<() => Promise<unknown>> = [
        () => import('./components/ProductCatalog'),
        () => import('./components/VisitsDashboard'),
        () => import('./components/UnifiedReturnsView'),
        () => import('./components/CollectionCommandCenter'),
        () => import('./components/CollectionRecoveryDashboard'),
        () => import('./components/OrdersPipelineView'),
        () => import('./components/OrderBuilderModal'),
        () => import('./components/ElectronicInvoiceModal'),
        () => import('./components/SmartProfilePage'),
      ];
      let idx = 0;
      const step = () => {
        if (cancelled || idx >= loaders.length || navigator.onLine === false) return;
        loaders[idx++]().catch(() => {});
        window.setTimeout(step, 350);
      };
      step();
    };
    // على الشبكات الضعيفة/توفير البيانات منسخّنش حزم في الخلفية عشان ما نزاحمش
    // تحميل البيانات الأساسية؛ وعلى غير كده نبدأ أول ما المتصفح يفضى.
    const conn = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) {
      return () => { cancelled = true; };
    }
    const startWarm = () => {
      if (!cancelled) warmFieldChunks();
    };
    const scheduleIdle = (window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    });
    let timer: number | undefined;
    if (typeof scheduleIdle.requestIdleCallback === 'function') {
      const idleId = scheduleIdle.requestIdleCallback(startWarm, { timeout: 2500 });
      return () => {
        cancelled = true;
        scheduleIdle.cancelIdleCallback?.(idleId);
      };
    }
    timer = window.setTimeout(startWarm, 1600);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [isAuthenticated, currentUser?.id, isOffline]);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('tantawy_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleSidebar = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('tantawy_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
  };

  // If user is not logged in, show dedicated Login / Registration Page
  if (!isAuthenticated || !currentUser) {
    return <LoginPage />;
  }

  const cartSummary = getCartSummary();

  const handleOpenOrderForCustomer = (cust: Customer) => {
    setOrderInitialCustomer(cust);
    setActiveTab('catalog');
  };

  const handleEditInvoice = (invoice: Invoice) => {
    const res = editPendingOrder(invoice);
    if (res.success) {
      if (res.customer) {
        setOrderInitialCustomer(res.customer);
      }
      setIsOrderModalOpen(true);
    } else {
      setAppToastMsg(res.message || 'تعذر فتح أمر البيع للتعديل');
      setTimeout(() => setAppToastMsg(null), 4000);
    }
  };

  /**
   * أزرار الشاشة الرئيسية بتستخدم أسماء مختصرة، وكل اسم لازم يتحوّل
   * لتبويب حقيقي موجود في التطبيق. ولو التبويب مش مسموح لدور الموظف
   * نرجّعه للرئيسية بدل ما يفتح شاشة فاضية.
   */
  const handleDashboardNavigate = (tab: string) => {
    const tabAliases: Record<string, string> = {
      customers: 'all_customers',
      orders: 'invoices',
      collections: 'collection',
      reports: currentUser?.role === 'sales_rep' ? 'targets' : 'dashboard',
      settings: 'settings',
      sync: 'excel',
      promotions: 'offers',
    };
    const target = tabAliases[tab] || tab;
    const permitted = allowedTabs.includes(target);
    setActiveTab(permitted ? target : (currentUser?.role === 'warehouse_keeper' ? 'returns' : 'home'));
  };

  const handleGlobalNavigate = (tab: string, query?: string) => {
    const tabAliases: Record<string, string> = {
      customers: 'all_customers',
      orders: 'invoices',
      collections: 'collection',
      reports: currentUser?.role === 'sales_rep' ? 'targets' : 'dashboard',
      settings: 'settings',
      sync: 'excel',
      promotions: 'offers',
    };
    const target = tabAliases[tab] || tab;
    const permitted = allowedTabs.includes(target);
    setGlobalSearchQuery(query || '');
    setGlobalSearchSeq((s) => s + 1);
    setActiveTab(permitted ? target : (currentUser?.role === 'warehouse_keeper' ? 'returns' : 'home'));
  };

  return (
    <div data-role={currentUser.role} className={`tantawy-shell ${isSidebarCollapsed ? 'sidebar-collapsed' : ''} min-h-[100dvh] bg-[var(--app-bg)] grid grid-cols-1 lg:grid-cols-[258px_minmax(0,1fr)] gap-0 min-w-0 overflow-hidden text-[var(--app-text)] font-sans antialiased selection:bg-[var(--app-warn)] selection:text-slate-950`} dir="rtl">
      {/* Splash Screen - shown on first app load */}
      <div className="shell-overlay lg:col-span-2">
        <SplashScreen
          isOpen={splashOpen}
          onComplete={() => {
            setSplashOpen(false);
            try {
              localStorage.setItem("tantawy_splash_seen", "true");
            } catch {}
          }}
        />
      </div>
      
      {/* شريط حالة الاتصال والمزامنة — أوفلاين أو فيه فواتير/تغييرات معلّقة في انتظار الرفع */}
      {(isOffline || pendingTotal > 0) && (
        <div className={`shell-status lg:col-span-2 text-white text-[11px] sm:text-xs py-1 px-2.5 sm:px-4 font-bold flex items-center justify-center gap-1.5 sm:gap-2 shadow-inner flex-wrap text-center ${
            isOffline ? 'bg-[var(--app-warn)]' : 'bg-[var(--app-ok)]'
          }`} role="status">
          {isOffline ? <WifiOff className="w-3.5 h-3.5 shrink-0" /> : <Wifi className="w-3.5 h-3.5 shrink-0" />}
          {isOffline && (
            <span className="truncate max-w-[230px] sm:max-w-none">
              وضع عدم الاتصال — الحفظ محلي والرفع تلقائي
            </span>
          )}
          {pendingTotal > 0 && (
            <button
              type="button"
              onClick={() => setSyncCenterOpen(true)}
              className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10.5px] sm:text-[11px] font-black cursor-pointer hover:bg-white/30 transition"
            >
              {pendingTotal.toLocaleString('ar-EG-u-nu-latn')} عملية معلّقة
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('pending_sync')}
            className="hidden sm:inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-black cursor-pointer hover:bg-white/25 transition"
          >
            مزامنة معلقة
          </button>
          {!isOffline && pendingTotal > 0 && (
            <button
              type="button"
              onClick={handleManualFlush}
              disabled={manualSyncRunning}
              className="inline-flex items-center gap-1 rounded-full bg-white text-[var(--app-ok-text)] px-2 sm:px-2.5 py-0.5 text-[10.5px] sm:text-[11px] font-black cursor-pointer disabled:opacity-60 hover:opacity-90 transition"
            >
              {manualSyncRunning ? (
                <>
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  جاري الرفع...
                </>
              ) : (
                <>
                  <UploadCloud className="w-3 h-3" />
                  ارفع دلوقتي
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* مركز حالة المزامنة — تفاصيل الطابور المعلق والمزامنة اليدوية */}
      <SyncStatusCenter
        isOpen={syncCenterOpen}
        onClose={() => setSyncCenterOpen(false)}
        onOpenPendingSyncPage={() => {
          setSyncCenterOpen(false);
          setActiveTab('pending_sync');
        }}
      />

      {/* Main Responsive Navbar — هوية واحدة ثابتة لكل الصفحات */}
      <div className="shell-top lg:col-span-2">
        <Navbar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          onOpenCart={() => setIsOrderModalOpen(true)}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
          onGlobalNavigate={handleGlobalNavigate}
        />
      </div>

      {/* شريط sidebar الأيمن (ثابت داخل الجريد على الحافة اليمنى في الـRTL) */}
      <div className="shell-side lg:col-start-1">
        <DesktopSidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
        />
      </div>

      {/* Content Container - Fluid responsive container with min-w-0 to prevent overflow */}
      <main className="shell-main app-main min-w-0 overflow-x-hidden lg:col-start-2">
        <div className="mx-auto w-full max-w-full px-2 sm:px-2 py-2 sm:py-2">
          <Suspense fallback={<TabLoadingSkeleton />}>

          {openTabs.has('home') && allowedTabs.includes('home') && (
            <TabPane hidden={activeTab !== 'home'}>
              {currentUser?.role === 'legal_advisor' || currentUser?.role === 'warehouse_keeper' ? (
                <RoleLimitedHome onGoTab={(tab) => setActiveTab(tab)} />
              ) : (
                <DreamDeliveryDashboard
                  onNavigate={handleDashboardNavigate}
                  onNewOrder={() => setIsOrderModalOpen(true)}
                />
              )}
            </TabPane>
          )}
          {openTabs.has('catalog') && allowedTabs.includes('catalog') && (
            <TabPane hidden={activeTab !== 'catalog'}>
              <ProductCatalog
                onOpenCart={() => setIsOrderModalOpen(true)}
                selectedCustomer={orderInitialCustomer}
                onClearSelectedCustomer={() => setOrderInitialCustomer(null)}
                onNavigateToTab={(tab) => setActiveTab(tab)}
                initialSearchQuery={globalSearchQuery}
                searchSeq={globalSearchSeq}
                onNavigateToInvoices={() => {
                  setActiveTab('invoices');
                }}
              />
            </TabPane>
          )}

          {(openTabs.has('offers') || openTabs.has('promotions')) && (
            <TabPane hidden={activeTab !== 'offers' && activeTab !== 'promotions'}>
              <PromotionsOffersView
                onOpenProductInCatalog={(code) => {
                  setGlobalSearchQuery(code);
                  setGlobalSearchSeq((s) => s + 1);
                  setActiveTab('catalog');
                }}
              />
            </TabPane>
          )}

          {openTabs.has('customer_item_sales') && (allowedTabs.includes('customer_item_sales') || allowedTabs.includes('catalog')) && (
            <TabPane hidden={activeTab !== 'customer_item_sales'}>
              <CustomerItemSalesView />
            </TabPane>
          )}

          {openTabs.has('dashboard') && allowedTabs.includes('dashboard') && (
            <TabPane hidden={activeTab !== 'dashboard'}>
              <SupervisorDashboard
                onOpenNewOrder={() => setIsOrderModalOpen(true)}
                onNavigateToTab={(tab) => setActiveTab(tab)}
              />
            </TabPane>
          )}

          {openTabs.has('targets') && allowedTabs.includes('targets') && (
            <TabPane hidden={activeTab !== 'targets'}>
              <TargetsDashboard />
            </TabPane>
          )}

          {openTabs.has('collection') && allowedTabs.includes('collection') && (
            <TabPane hidden={activeTab !== 'collection'}>
              <CollectionCommandCenter />
            </TabPane>
          )}

          {openTabs.has('legal_advisor') && allowedTabs.includes('legal_advisor') && (
            <TabPane hidden={activeTab !== 'legal_advisor'}>
              <LegalAdvisorDashboard />
            </TabPane>
          )}

          {openTabs.has('visits') && allowedTabs.includes('visits') && (
            <TabPane hidden={activeTab !== 'visits'}>
              <VisitsDashboard />
            </TabPane>
          )}

          {openTabs.has('audit_log') && allowedTabs.includes('audit_log') && (
            <TabPane hidden={activeTab !== 'audit_log'}>
              <AuditLogView />
            </TabPane>
          )}
          {(openTabs.has('all_customers') || openTabs.has('customers')) && (allowedTabs.includes('all_customers') || allowedTabs.includes('customers')) && (
            <TabPane hidden={activeTab !== 'all_customers' && activeTab !== 'customers'}>
              <SmartProfilePage
                mode="customers"
                onOpenNewOrderForCustomer={(cust) => {
                  setOrderInitialCustomer(cust);
                  setActiveTab('catalog');
                }}
                focusCustomerId={profileFocusCustomerId}
                onFocusConsumed={() => setProfileFocusCustomerId(null)}
              />
            </TabPane>
          )}
          {openTabs.has('reps') && allowedTabs.includes('reps') && (
            <TabPane hidden={activeTab !== 'reps'}>
              <SmartProfilePage
                mode="reps"
                onOpenNewOrderForCustomer={(cust) => {
                  setOrderInitialCustomer(cust);
                  setActiveTab('catalog');
                }}
                focusCustomerId={profileFocusCustomerId}
                onFocusConsumed={() => setProfileFocusCustomerId(null)}
              />
            </TabPane>
          )}
          {(openTabs.has('returns') || openTabs.has('returns_customers')) && (allowedTabs.includes('returns') || allowedTabs.includes('returns_customers')) && (
            <TabPane hidden={activeTab !== 'returns' && activeTab !== 'returns_customers'}>
              <UnifiedReturnsView />
            </TabPane>
          )}

          {openTabs.has('invoices') && allowedTabs.includes('invoices') && (
            <TabPane hidden={activeTab !== 'invoices'}>
              <OrdersPipelineView
                onOpenNewOrder={() => setIsOrderModalOpen(true)}
                onViewInvoice={(invoice) => setViewingInvoice(invoice)}
                onEditInvoice={handleEditInvoice}
              />
            </TabPane>
          )}

          {openTabs.has('product_sales') && allowedTabs.includes('product_sales') && (
            <TabPane hidden={activeTab !== 'product_sales'}>
              <CustomerItemSalesView
                onOpenNewOrderForCustomer={(cust) => {
                  setOrderInitialCustomer(cust);
                  setActiveTab('catalog');
                }}
                onNavigateToExcel={() => setActiveTab('excel')}
              />
            </TabPane>
          )}

          {openTabs.has('excel') && allowedTabs.includes('excel') && (
            <TabPane hidden={activeTab !== 'excel'}>
              <ExcelImportExport onNavigateToItemSales={() => setActiveTab('customer_item_sales')} />
            </TabPane>
          )}

          {openTabs.has('users') && allowedTabs.includes('users') && (
            <TabPane hidden={activeTab !== 'users'}>
              <UserManager />
            </TabPane>
          )}

          {openTabs.has('d365_audit') && allowedTabs.includes('d365_audit') && (
            <TabPane hidden={activeTab !== 'd365_audit'}>
              <D365AuditPage />
            </TabPane>
          )}

          {openTabs.has('d365_open') && allowedTabs.includes('d365_open') && (
            <TabPane hidden={activeTab !== 'd365_open'}>
              <D365OpenOrdersPage />
            </TabPane>
          )}

          {openTabs.has('settings') && allowedTabs.includes('settings') && (
            <TabPane hidden={activeTab !== 'settings'}>
              <SettingsCenterView onNavigate={(tab) => setActiveTab(tab)} />
            </TabPane>
          )}

          {openTabs.has('guide') && allowedTabs.includes('guide') && (
            <TabPane hidden={activeTab !== 'guide'}>
              <SystemWorkflowGuide onNavigateToTab={(tab) => setActiveTab(tab)} />
            </TabPane>
          )}

          {openTabs.has('permissions') && allowedTabs.includes('permissions') && (
            <TabPane hidden={activeTab !== 'permissions'}>
              <PermissionManagerModal isOpen={true} onClose={() => setActiveTab('home')} />
            </TabPane>
          )}

          {openTabs.has('pending_sync') && allowedTabs.includes('pending_sync') && (
            <TabPane hidden={activeTab !== 'pending_sync'}>
              <PendingSyncView onNavigate={(tab) => setActiveTab(tab)} />
            </TabPane>
          )}

        </Suspense>
        </div>
      </main>

      {/* Lazy Modals with Suspense */}
      <Suspense fallback={null}>
        {/* Order & Cart Builder Modal */}
        {isOrderModalOpen && (
          <OrderBuilderModal
            isOpen={isOrderModalOpen}
            initialCustomer={orderInitialCustomer}
            onClose={() => {
              setIsOrderModalOpen(false);
              setOrderInitialCustomer(null);
            }}
            onInvoiceCreated={(inv) => {
              setIsOrderModalOpen(false);
              setOrderInitialCustomer(null);
              const isOnlineNow = !isOffline && (typeof navigator === 'undefined' || navigator.onLine !== false);
              setAppToastMsg(buildOrderCreatedToastMessage(inv.invoiceNumber, isOnlineNow));
              setTimeout(() => setAppToastMsg(null), 4500);
            }}
          />
        )}

        {viewingInvoice && (
          <ElectronicInvoiceModal
            isOpen={!!viewingInvoice}
            invoice={viewingInvoice}
            onClose={() => setViewingInvoice(null)}
            onEditInvoice={(inv) => {
              setViewingInvoice(null);
              handleEditInvoice(inv);
            }}
          />
        )}
      </Suspense>

      {/* Bottom Footer */}
      <div className="shell-foot lg:col-span-2">
        <footer className="border-t border-white/10 bg-[linear-gradient(180deg,_rgba(9,15,24,0.94),_rgba(15,23,42,0.98))] py-4 px-4 text-center text-xs text-slate-400 print:hidden mb-16 md:mb-0 shadow-[0_-10px_30px_rgba(2,6,23,0.2)]">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-black text-white">مجموعة الطنطاوي للتجارة والتوزيع (TANTAWY GROUP)</span>
            <span className="text-slate-400">|</span>
            <span className="text-slate-300">نظام إدارة المبيعات والمخازن والربط السحابي وتوفير الباقة</span>
          </div>
          <div className="text-[11px] text-slate-400">
            مستند للفاتورة الإلكترونية المصرية • يدعم العمل بدون إنترنت وتثبيت التطبيق PWA
          </div>
        </div>
      </footer>
      </div>

      {/* Floating Offline Success Toast Banner */}
      {appToastMsg && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-md w-[92%] bg-slate-900 dark:bg-[var(--app-ok)] text-white border-2 border-[var(--app-ok)] rounded-2xl p-3.5 shadow-2xl flex items-center justify-between gap-3 animate-in fade-in slide-in-from-bottom duration-300">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0 font-black shadow-xs">
              ✓
            </span>
            <p className="text-xs font-bold leading-snug">{appToastMsg}</p>
          </div>
          <button
            type="button"
            onClick={() => setAppToastMsg(null)}
            className="w-6 h-6 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer text-xs shrink-0"
          >
            ✕
          </button>
        </div>
      )}

    </div>
  );
};

// Class-based ErrorBoundary to catch any runtime exceptions on mobile browsers and prevent white screens
interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class MobileErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('App runtime error caught by MobileErrorBoundary:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center font-sans">
          <div className="w-16 h-16 rounded-2xl bg-[var(--app-warn)] text-slate-950 flex items-center justify-center font-black mb-4 shadow-xl">
            <Package className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-black text-[#d97706] mb-2">منظومة مجموعة الطنطاوي للتجارة والتوزيع</h2>
          <p className="text-sm text-slate-300 max-w-md mb-6 leading-relaxed">
            تم استعادة بيانات التطبيق بنجاح لمنع توقف الشاشة. اضغط على الزر أدناه لإعادة تشغيل الكتالوج.
          </p>
          <button
            onClick={() => {
              this.setState({ hasError: false, error: null });
              window.location.reload();
            }}
            className="bg-[var(--app-warn)] hover:bg-[var(--app-warn)] text-slate-950 font-black px-6 py-3 rounded-2xl text-sm shadow-lg transition cursor-pointer active:scale-95"
          >
             إعادة تشغيل التطبيق
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <MobileErrorBoundary>
      <InvoiceProvider>
        <CustomerProvider>
          <AppProvider>
            <ThemeProvider>
              <EncouragementProvider>
                {/* بوابة إصدار العميل: بتحجب التطبيق لو النسخة قديمة
                    أو لو السيرفر رفض القراءة (RLS) بدل الفشل الصامت. */}
                <UpdateRequiredGate>
                  <MainLayout />
                </UpdateRequiredGate>
              </EncouragementProvider>
            </ThemeProvider>
          </AppProvider>
        </CustomerProvider>
      </InvoiceProvider>
    </MobileErrorBoundary>
  );
}

export default App;
