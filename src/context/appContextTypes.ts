import type { SupabaseSyncStatus } from '../services/supabaseService';
import type { GlobalDataVersionMeta, SyncScope } from '../services/dataVersionService';
import type {
  AccountingSyncLog,
  AuditLog,
  Branch,
  CartItem,
  CloudinaryConfig,
  CompanyInfo,
  Customer,
  CustomerVisit,
  InstallPromptEvent,
  InventoryTransaction,
  Invoice,
  OrderStatus,
  Product,
  PromoAnnouncement,
  PromotionOffer,
  ReturnedItem,
  ReturnRecord,
  TargetRecord,
  CollectionForecastRecord,
  ForecastMonthPlan,
  CustomerCommentRecord,
  User,
  UserRole,
  VisitReviewStatus,
} from '../types';

export interface AppContextType {
  currentUser: User | null;
  isAuthenticated: boolean;
  users: User[];
  branches: Branch[];
  products: Product[];
  customers: Customer[];
  /** true أثناء تنزيل العملاء أول مرة (جهاز جديد/كاش ممسوح) — لعرض مؤشر تحميل بدل صفر مضلل. */
  customersBootLoading: boolean;
  visits: CustomerVisit[];
  invoices: Invoice[];
  cloudinaryConfig: CloudinaryConfig;
  saveCustomersToSupabase: (customers: Customer[]) => Promise<{ success: boolean; error?: string }>;
  accountingLogs: AccountingSyncLog[];
  auditLogs: AuditLog[];
  recordAuditLog: (logData: Omit<AuditLog, 'id' | 'timestamp' | 'formattedTime'>) => void;
  clearAuditLogs: () => void;
  isOffline: boolean;
  pendingInvoicesCount: number;
  offlineQueueCount: number;
  deadLetterCount: number;
  storageQuotaExceeded: boolean;
  flushOfflineQueue: () => Promise<{ success: boolean; syncedCount: number }>;
  flushPendingInvoices: () => Promise<{ success: boolean; syncedCount: number }>;
  getPendingInvoicesQueue: () => Promise<Invoice[]>;
  removePendingInvoices: (invoiceIds: string[]) => Promise<number>;
  clearPendingInvoicesQueue: () => Promise<void>;
  removeOfflineQueueItems: (mutationIds: string[]) => Promise<number>;
  retryOfflineQueueItems: (mutationIds: string[]) => Promise<number>;
  clearOfflineQueueItems: () => Promise<void>;
  selectedBranchFilter: string;
  setSelectedBranchFilter: (branch: string) => void;
  activeSectorFilter: 'home' | 'electrical';
  setActiveSectorFilter: (sector: 'home' | 'electrical') => void;
  /** true للإدارة والأدوار متعددة القطاعات — للتحكم في واجهات تبديل القطاع بين منزلي أو كهربائي. */
  canManageSectorGate: boolean;
  /** القطاع الفعلي بعد قواعد الأدوار — 'none' = محجوب عن القطاعين. */
  effectiveSectorFilter: 'home' | 'electrical' | 'none';
  refreshInvoicesNow: (force?: boolean) => Promise<{ success: boolean; count: number; message: string }>;
  
  // Supabase Sync
  supabaseStatus: SupabaseSyncStatus;
  isSupabaseSyncing: boolean;
  syncWithSupabase: (direction?: 'fetch' | 'push' | 'both') => Promise<{ success: boolean; message: string }>;
  checkDatabaseConnection: () => Promise<SupabaseSyncStatus>;
  loginAs: (userId: string) => void;

  // Privacy & Confidentiality Mode (سرية البيانات)
  isPrivacyMode: boolean;
  togglePrivacyMode: () => void;
  setPrivacyMode: (val: boolean) => void;
  formatConfidentialCurrency: (amount: number | undefined | null) => string;

  // Customer Management Actions
  addCustomer: (customer: Customer) => void;
  updateCustomer: (customer: Customer) => void;
  deleteCustomer: (customerId: string) => void;
  importCustomersList: (newCustomers: Customer[], mode?: 'merge' | 'replace' | 'upsert') => Promise<{ success: boolean; count: number; removed: number; message: string }>;
  cleanAndDeduplicateCustomers: () => { originalCount: number; deduplicatedCount: number; duplicatesRemoved: number };
  clearCustomersCacheAndReset: () => void;
  refreshCustomerRepLinks: () => {
    updatedCount: number;
    totalCustomers: number;
    linkedCustomersCount: number;
    unassignedCount: number;
    repBreakdown: { repName: string; branchName: string; customerCount: number; hasUserAccount: boolean; user?: User }[];
    unmatchedReps: string[];
  };
  autoCreateMissingRepsFromCustomers: () => { createdUsers: User[]; count: number; message: string };
  mergeDuplicateUsers: () => Promise<{
    success: boolean;
    message: string;
    mergedCount: number;
    details: string[];
  }>;

  // Auth actions
  login: (identifier: string, password: string) => Promise<{
    success: boolean;
    message: string;
    user?: User;
    errorType?: 'connection' | 'user_not_found' | 'wrong_password' | 'inactive' | 'no_password' | 'general';
  }>;
  register: (userData: {
    name: string;
    username: string;
    email: string;
    phone: string;
    branchName: string;
    role: UserRole;
    supervisorId?: string;
  }) => Promise<{ success: boolean; message: string }>;
  logout: () => void;
  updateCurrentUserAvatar: (avatarUrl: string) => Promise<boolean>;

  // وضع المصادقة — legacy (الوضع القديم) / hybrid (السيرفر الأول مع رجوع
  // تلقائي للقديم) / server (Supabase Auth بس). بيتقرأ من VITE_AUTH_MODE
  // ويمكن تغيّره من الديف من غير إعادة نشر.
  authMode: 'legacy' | 'hybrid' | 'server';
  serverAuthEnabled: boolean;
  serverAuthProbe: { checked: boolean; reachable: boolean; lastCheckedAt?: string };

  // Cart Actions بقت في CartContext المستقل — استخدم useCart() من
  // '../context/cartContext' بدل useApp() لأي حاجة متعلقة بالكارت.

  // Product & Inventory Actions
  inventoryLogs: InventoryTransaction[];
  addProduct: (product: Product) => void;
  updateProduct: (product: Product) => void;
  deleteProduct: (productId: string) => void;
  importProductsList: (
    newProducts: Product[],
    mode: 'merge' | 'replace'
  ) => Promise<{ success: boolean; error?: string }>;

  // Incremental cloud sync (يجلب فقط السجلات اللي اتعدلوا منذ آخر مزامنة)
  syncTargetsIncrementally: () => Promise<{ success: boolean; message?: string; added?: number; updated?: number }>;
  loadAllTargets: () => Promise<{ success: boolean; message?: string; count?: number }>;
  syncProductsIncrementally: () => Promise<{ success: boolean; message?: string; added?: number; updated?: number }>;
  syncCustomerItemSalesIncrementally: () => Promise<{ success: boolean; message?: string; added?: number; updated?: number }>;
  syncCustomersIncrementally: () => Promise<{ success: boolean; message?: string; added?: number; updated?: number }>;
  adjustStock: (productId: string, branchChange: number, mainWarehouseChange: number, reason?: string) => void;
  recordInventoryTransaction: (tx: Omit<InventoryTransaction, 'id' | 'timestamp' | 'date'>) => void;
  checkProductAvailability: (productId: string, requestedPieces: number) => { available: boolean; remainingPieces: number; message?: string };

  // Invoice / Order Actions & Approval Workflow
  createOrder: (orderData: Partial<Invoice> & { splitShortagesToBackorder?: boolean }) => Promise<{
    success: boolean;
    invoice?: Invoice;
    shortageInvoice?: Invoice;
    message?: string;
  }>;
  /** تبديل عميل طلبية معلّقة لعميل آخر (قبل اعتماد الإدارة والرفع فقط). */
  reassignInvoiceCustomer: (invoiceId: string, customer: Customer) => { success: boolean; message: string };
  /** نسخ طلبية معلّقة لعميل آخر برقم جديد (الأصلية لا تتغير). */
  duplicateInvoiceToCustomer: (invoiceId: string, customer: Customer) => { success: boolean; message: string; invoice?: Invoice };
  approveOrder: (invoiceId: string, notes?: string) => { success: boolean; message: string };
  resendInvoiceEmail: (invoiceId: string) => Promise<{ success: boolean; message: string }>;
  forwardOrderToManager: (invoiceId: string, notes?: string) => { success: boolean; message: string };
  rejectOrder: (invoiceId: string, reason: string) => { success: boolean; message: string };
  editPendingOrder: (invoice: Invoice) => { success: boolean; message: string; customer?: Customer | null };
  /** id الفاتورة المفتوحة للتعديل دلوقتي (null = مش في وضع تعديل). */
  editingInvoiceId: string | null;
  /** الكميات المحجوزة بطلبيات بعد آخر رفع رصيد (كل المناديب). */
  stockReservations: import('../services/stockReservation').StockReservations;
  refreshStockReservations: () => Promise<import('../services/stockReservation').StockReservations | null>;
  /** إلغاء وضع التعديل: يرجّع السلة اللي كانت قبل تحميل أصناف الفاتورة. */
  cancelOrderEditing: () => void;
  cancelPendingOrderByRep: (invoiceId: string, reason?: string) => { success: boolean; message: string };
  updateOrderStatus: (invoiceId: string, status: OrderStatus, reason?: string) => { success: boolean; message: string };
  requestOctoberSupplyForInvoice: (invoiceId: string) => { success: boolean; message: string };
  dispatchOctoberSupplyForInvoice: (invoiceId: string) => { success: boolean; message: string };
  bulkDispatchOctoberSupply: (invoiceIds: string[]) => { success: boolean; message: string; count: number };
  processOrderReturn: (
    invoiceId: string,
    returnedItems: ReturnedItem[],
    reason: string,
    restockToInventory?: boolean
  ) => { success: boolean; message: string; returnRecord?: ReturnRecord };
  /** تسجيل إن مرتجع طلبية مرفوعة على Dynamics اتعمل هناك يدوياً (برقم المرجع). */
  markReturnDoneInDynamics: (
    invoiceId: string,
    returnId: string,
    dynamicsRef: string
  ) => { success: boolean; message: string };
  // إذن مرتجع مستقل (بدون فاتورة) — الأصناف تُكتب يدوياً والربط بالفاتورة لاحقاً
  createStandaloneReturn: (payload: {
    customerName: string;
    customerCode?: string;
    branchName: string;
    repName: string;
    date: string;
    time: string;
    returnedItems: ReturnedItem[];
    totalRefundAmount: number;
    reason: string;
    handledBy: string;
    notes?: string;
  }) => { success: boolean; message: string; returnRecord?: ReturnRecord };
  deleteInvoice: (invoiceId: string) => Promise<void>;
  /** حذف نهائي مقيّد: إدارة/مشرف فقط، وقبل الرفع لـDynamics فقط. */
  permanentlyDeleteInvoice: (invoiceId: string) => Promise<{ success: boolean; message: string }>;
  /** حذف قسري تجريبي للمطور فقط: طلبية مرفوعة فعلًا لـDynamics (تنظيف تجارب). */
  forceDeleteDispatchedInvoice: (invoiceId: string) => Promise<{ success: boolean; message: string }>;
  syncToAccounting: (invoiceId: string) => Promise<boolean>;
  dispatchOrderToMicrosoft: (invoiceId: string) => Promise<{ success: boolean; message: string }>;
  updateBranchEmails: (branchId: string, email: string, notificationEmails: string[]) => void;

  // User Management & Approval Actions
  addUser: (user: User) => Promise<void>;
  updateUser: (user: User) => Promise<void>;
  deleteUser: (userId: string) => void;
  approveUser: (userId: string, supervisorId?: string, branchName?: string, role?: UserRole) => void;
  rejectUser: (userId: string) => void;
  assignSupervisor: (repId: string, supervisorId: string) => void;
  authTerminationNotice: string | null;
  clearAuthTerminationNotice: () => void;

  // Settings & App Extras
  companyInfo: CompanyInfo;
  branchCompanyInfo: Record<string, Partial<CompanyInfo>>;
  updateCompanyInfo: (newInfo: Partial<CompanyInfo>) => void;
  resetCompanyInfo: () => void;
  updateBranchCompanyInfo: (branchName: string, newInfo: Partial<CompanyInfo>) => void;
  resetBranchCompanyInfo: (branchName: string) => void;
  getCompanyInfoForBranch: (branchName?: string) => CompanyInfo;
  updateCloudinarySettings: (config: CloudinaryConfig) => void;
  saveMatchedProductImages: (updates: { id: string; imageUrl: string }[]) => void;
  clearAllAppData: (mode?: 'cache_only' | 'full_reset') => void;
  wipeAllProductsAndData: (options?: { wipeInvoices?: boolean }) => Promise<void>;
  dataSaverMode: boolean;
  setDataSaverMode: (enabled: boolean) => void;
  toggleDataSaverMode: () => void;
  installPromptEvent: InstallPromptEvent | null;
  canInstallPwa: boolean;
  triggerInstallPrompt: () => Promise<boolean>;
  isInstallModalOpen: boolean;
  setIsInstallModalOpen: (open: boolean) => void;
  
  // Helpers for RBAC
  getVisibleInvoices: (includeArchived?: boolean) => Invoice[];
  getVisibleProducts: () => Product[];
  getVisibleCustomers: () => Customer[];
  getVisibleVisits: () => CustomerVisit[];
  /** Memoized result of getVisibleVisits, for pages that want a stable array to depend on. */
  visibleVisits: CustomerVisit[];
  addVisit: (visit: Omit<CustomerVisit, 'id' | 'createdAt' | 'createdBy'>) => { success: boolean; message: string; visit?: CustomerVisit };
  addImportedVisits: (
    visits: Array<Omit<CustomerVisit, 'id' | 'createdAt' | 'createdBy' | 'customerName' | 'customerCode' | 'syncStatus'>>,
    onProgress?: (processed: number, total: number) => void
  ) => Promise<{ success: boolean; added: number; duplicates: number; queued: boolean; failed: string[] }>;
  updateVisit: (visit: CustomerVisit) => { success: boolean; message: string };
  toggleArchiveVisit: (visitId: string, isArchived: boolean) => Promise<{ success: boolean; message: string }>;
  reviewVisit: (visitId: string, status: Extract<VisitReviewStatus, 'approved' | 'needs_fix'>, note?: string) => { success: boolean; message: string };
  deleteVisit: (visitId: string) => Promise<{ success: boolean; message: string }>;
  syncVisitsWithDatabase: () => Promise<{ success: boolean; message: string; count: number }>;
  getCustomerVisitSummary: (customerId: string, month?: string) => { total: number; completed: number; scheduled: number; lastVisit?: string; nextVisit?: string };
  getSupervisorsInBranch: (branchName?: string) => User[];
  getSalesRepsForSupervisor: (supervisorId: string) => User[];

  // Targets & KPIs Dashboard
  targets: TargetRecord[];
  forecasts: CollectionForecastRecord[];
  loadForecastsForMonth: (monthKey: string) => Promise<void>;
  loadForecastsForYear: (year: number) => Promise<void>;
  forecastPlans: ForecastMonthPlan[];
  customerComments: CustomerCommentRecord[];
  loadCustomerComments: () => Promise<void>;
  saveForecast: (record: CollectionForecastRecord) => Promise<void>;
  saveForecastBatch: (records: CollectionForecastRecord[]) => Promise<void>;
  deleteForecast: (id: string) => Promise<void>;
  deleteCustomerForecasts: (customerId: string, monthKey: string) => Promise<void>;
  submitForecastWeek: (monthKey: string, weekIndex: number, repId: string) => Promise<number>;
  approveForecastWeek: (monthKey: string, weekIndex: number, repId: string, customerIds?: string[]) => Promise<number>;
  approveForecastBatch: (monthKey: string, approvals: Array<{ weekIndex: number; repId: string; customerIds: string[] }>) => Promise<number>;
  requestForecastChange: (monthKey: string, weekIndex: number, repId: string, note: string) => Promise<number>;
  saveForecastPlan: (plan: ForecastMonthPlan) => Promise<void>;
  saveCustomerComment: (comment: CustomerCommentRecord) => Promise<void>;
  toggleArchiveCustomerComment: (commentId: string, isArchived: boolean) => Promise<{ success: boolean; message: string }>;
  deleteCustomerComment: (id: string) => Promise<void>;
  getVisibleTargets: () => TargetRecord[];
  importTargetsFromExcel: (file: File) => Promise<{ success: boolean; count: number; message: string }>;
  importTargetsFromGoogleSheet: (url: string) => Promise<{ success: boolean; count: number; message: string }>;
  exportTargetsReport: () => void;
  resetTargetsToDefault: () => void;
  addOrUpdateTargetRecord: (record: TargetRecord) => void;
  deleteTargetRecord: (id: string) => void;

  // Data Version Sync (إصدار التحديثات ومسح الكاش التلقائي لضمان عدم التدبيل)
  globalDataVersion: GlobalDataVersionMeta | null;
  isVersionSyncing: boolean;
  lastVersionSyncNotice: string | null;
  clearVersionSyncNotice: () => void;
  checkAndSyncDataVersion: (force?: boolean) => Promise<{ updated: boolean; version?: number; message: string }>;
  publishDataVersionUpdate: (params: {
    scope?: SyncScope;
    notes?: string;
    forcePurge?: boolean;
  }) => Promise<{ success: boolean; version: number; message: string }>;
  forcePurgeCacheAndReload: (scope?: SyncScope) => Promise<void>;

  // Promotions & Announcements (Cloud-Synced across all devices)
  promotions: PromotionOffer[];
  saveAndSyncPromotions: (nextPromotions: PromotionOffer[], customAnnouncements?: PromoAnnouncement[]) => Promise<{ success: boolean }>;
  announcements: PromoAnnouncement[];
  saveAndSyncAnnouncements: (nextAnnouncements: PromoAnnouncement[]) => Promise<{ success: boolean }>;
}
