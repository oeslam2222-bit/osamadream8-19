import '../styles/customer-select.css';
import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Search, User, X } from 'lucide-react';
import type { Customer } from '../types';
import { useApp } from '../context/AppContext';
import { normalizeArabicText } from '../services/arabicMatchingService';
import {
  customerPickerOptions,
  filterCustomersByPicker,
  type CustomerSectorFilter,
} from '../services/customerPickerFilters';

/** تطبيع للبحث: همزات/تاء مربوطة/ى + أرقام عربية → إنجليزي، عشان «احمد» تلاقي «أحمد». */
const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
function normalizeSearch(value: unknown): string {
  const text = String(value ?? '').replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf));
  return normalizeArabicText(text);
}

/** اسم تكميلي من الاستيراد («عميل رقم CUST…» / «محل / سوبر ماركت …») — مش اسم حقيقي. */
export const isPlaceholderCustomerName = (n?: string | null): boolean => {
  const t = String(n || '').trim();
  return !t || t.startsWith('عميل رقم') || t.startsWith('محل / سوبر ماركت');
};

/** الاسم المعروض في المنتقي والبانر: الحقيقي أولًا، وإلا الكود وحده من غير تكرار. */
export const customerDisplayName = (c: Customer): string => {
  if (!isPlaceholderCustomerName(c.name)) return String(c.name).trim();
  if (!isPlaceholderCustomerName(c.storeName)) return String(c.storeName).trim();
  return c.code || 'عميل بدون اسم';
};

interface CustomerSearchSelectProps {
  customers: Customer[];
  valueId?: string | null;
  onSelect: (customer: Customer) => void;
  onClear?: () => void;
  placeholder?: string;
  showRepFilter?: boolean;
  showBranchFilter?: boolean;
  sortBy?: 'default' | 'balance_desc';
  maxResults?: number;
  className?: string;
  compact?: boolean;
  disabled?: boolean;
  label?: string;
  required?: boolean;
}

export const CustomerSearchSelect: React.FC<CustomerSearchSelectProps> = ({
  customers,
  valueId,
  onSelect,
  onClear,
  placeholder = 'ابحث باسم العميل أو الكود أو الهاتف...',
  showRepFilter: showRepFilterProp = false,
  showBranchFilter: showBranchFilterProp = false,
  sortBy = 'default',
  maxResults = 50,
  className = '',
  compact = false,
  disabled = false,
  label,
  required,
}) => {
  const { currentUser } = useApp();
  // المندوب يشوف عملاءه بس — مفيش فلاتر مناديب/فروع
  const isRepUser = currentUser?.role === 'sales_rep';
  const showRepFilter = showRepFilterProp && !isRepUser;
  const showBranchFilter = showBranchFilterProp && !isRepUser;
  const [query, setQuery] = useState('');
  const [rep, setRep] = useState('all');
  const [branch, setBranch] = useState('all');

  const selected = useMemo(() => (valueId ? customers.find((c) => c.id === valueId) || null : null), [customers, valueId]);

  const [sector, setSector] = useState<CustomerSectorFilter>('all');

  // فلاتر متسلسلة: القطاع ← الفرع ← المندوب. اختيار فرع بيقصّر المناديب على
  // مناديب الفرع ده بس (كانت القايمة بتعرض كل مناديب كل الفروع).
  const pickerOptions = useMemo(
    () => customerPickerOptions(customers, {
      sector,
      branch: showBranchFilter ? branch : 'all',
      rep: 'all',
    }),
    [customers, sector, branch, showBranchFilter],
  );
  const showSectorFilter = showBranchFilter && pickerOptions.hasBothSectors;
  // مراجع ثابتة: مصفوفة جديدة كل render كانت بتشغّل الـeffects اللي تحت كل مرة.
  const repOptions = useMemo(() => (showRepFilter ? pickerOptions.reps : []), [showRepFilter, pickerOptions]);
  const branchOptions = useMemo(() => (showBranchFilter ? pickerOptions.branches : []), [showBranchFilter, pickerOptions]);

  // لو الاختيار الحالي مبقاش موجود بعد تغيير فلتر أعلى منه، يرجع «الكل».
  useEffect(() => {
    if (branch !== 'all' && !branchOptions.includes(branch)) setBranch('all');
  }, [branch, branchOptions]);
  useEffect(() => {
    if (rep !== 'all' && !repOptions.includes(rep)) setRep('all');
  }, [rep, repOptions]);

  // نص بحث مطبَّع لكل عميل، بيتحسب مرة واحدة لكل نسخة من قائمة العملاء (مش مع كل حرف).
  const searchIndex = useMemo(() => {
    const index = new WeakMap<Customer, string>();
    const names = new WeakMap<Customer, string>();
    for (const c of customers) {
      names.set(c, normalizeSearch(`${c.name || ''} ${c.storeName || ''} ${c.code || ''}`));
      index.set(
        c,
        normalizeSearch(
          [c.name, c.storeName, c.code, c.phone, c.branchName, c.salesRepName || c.repName, c.region]
            .filter(Boolean)
            .join(' | ')
        )
      );
    }
    return { get: (c: Customer) => index.get(c), nameOf: (c: Customer) => names.get(c) || '' };
  }, [customers]);
  const deferredQuery = useDeferredValue(query);

  const filtered = useMemo(() => {
    let list: Customer[] = filterCustomersByPicker(customers, {
      sector: showSectorFilter ? sector : 'all',
      branch: showBranchFilter ? branch : 'all',
      rep: showRepFilter ? rep : 'all',
    });
    const q = normalizeSearch(deferredQuery);
    if (q) {
      const compactQ = q.replace(/\s+/g, '');
      list = list.filter((c) => {
        const hay = searchIndex.get(c) || '';
        return hay.includes(q) || (compactQ.length >= 4 && hay.replace(/\s+/g, '').includes(compactQ));
      });
      // تطابق اسم العميل/كوده الأول، وبعده اللي اتلقى بالمندوب أو الفرع.
      const byName: Customer[] = [];
      const other: Customer[] = [];
      for (const c of list) (searchIndex.nameOf(c).includes(q) ? byName : other).push(c);
      list = byName.concat(other);
    }
    if (sortBy === 'balance_desc') {
      list = [...list].sort((a, b) => Number(b.currentBalance ?? b.balance ?? 0) - Number(a.currentBalance ?? a.balance ?? 0));
    }
    return list;
  }, [customers, searchIndex, deferredQuery, rep, branch, sector, showSectorFilter, showRepFilter, showBranchFilter, sortBy]);

  return (
    <div className={`csel space-y-2 ${className}`} dir="rtl">
      {label && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-black text-slate-700">{label}{required ? ' *' : ''}</span>
          {selected && onClear && !disabled && (
            <button type="button" onClick={onClear} className="csel-clear text-[11px] font-extrabold inline-flex items-center gap-1"><X size={12}/> تغيير</button>
          )}
        </div>
      )}

      {selected ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 flex items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#102b4e] text-white flex items-center justify-center font-black text-sm shrink-0">{(selected.name || 'ع').charAt(0)}</div>
            <div className="min-w-0">
              <div className="font-black text-slate-900 text-sm truncate">{selected.name}</div>
              <div className="text-[11px] font-bold text-slate-600 truncate">كود: {selected.code || '—'} · {selected.branchName || '—'}{(selected.salesRepName || selected.repName) ? ` · ${selected.salesRepName || selected.repName}` : ''}{selected.phone ? ` · ${selected.phone}` : ''}</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-1 rounded-lg bg-emerald-600 text-white shrink-0"><CheckCircle2 size={12}/> محدد</span>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative">
            <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={placeholder}
              disabled={disabled}
              className="w-full h-10 pr-9 pl-3 rounded-xl border border-slate-200 bg-white text-xs font-bold focus:outline-none focus:border-[#102b4e] disabled:opacity-60"
            />
          </div>
          {showSectorFilter && (
            <select value={sector} onChange={(e) => setSector(e.target.value as CustomerSectorFilter)} disabled={disabled} className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold focus:outline-none">
              <option value="all">كل القطاعات</option>
              <option value="home">منزلي</option>
              <option value="electrical">كهرباء</option>
            </select>
          )}
          {showBranchFilter && (
            <select value={branch} onChange={(e) => setBranch(e.target.value)} disabled={disabled} className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold focus:outline-none">
              <option value="all">كل المناطق / الفروع</option>
              {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          )}
          {showRepFilter && (
            <select value={rep} onChange={(e) => setRep(e.target.value)} disabled={disabled} className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold focus:outline-none">
              <option value="all">كل المناديب</option>
              {repOptions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
          <div className={`csel-list overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100 bg-white ${compact ? 'max-h-40' : 'max-h-56'}`}>
            {filtered.length === 0 ? (
              <div className="p-4 text-center text-xs font-bold text-slate-500">لا يوجد عملاء مطابقون للبحث</div>
            ) : filtered.slice(0, maxResults).map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={disabled}
                onClick={() => onSelect(c)}
                className="csel-row w-full text-right px-3 py-2.5 flex items-center justify-between gap-2 transition disabled:opacity-50"
              >
                <span className="min-w-0 flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 flex items-center justify-center shrink-0"><User size={14} /></span>
                  <span className="min-w-0">
                    <span className="block text-xs font-black text-slate-900 truncate">{customerDisplayName(c)}</span>
                    <span className="block text-[10px] font-bold text-slate-500 truncate">
                      {isPlaceholderCustomerName(c.name) && isPlaceholderCustomerName(c.storeName)
                        ? `بدون اسم مسجل · ${c.branchName || '—'}${(c.salesRepName || c.repName) ? ` · ${c.salesRepName || c.repName}` : ''}`
                        : `${c.code || 'بدون كود'} · ${c.branchName || '—'}${(c.salesRepName || c.repName) ? ` · ${c.salesRepName || c.repName}` : ''}`}
                    </span>
                  </span>
                </span>
                <span className="text-[10px] font-extrabold text-[var(--app-text)] shrink-0">اختيار</span>
              </button>
            ))}
          </div>
          {filtered.length > maxResults && (
            <p className="text-[10px] font-bold text-slate-500 text-center">يُعرض أول {maxResults} عميل — ضيّق البحث للوصول السريع</p>
          )}
        </div>
      )}
    </div>
  );
};

export default CustomerSearchSelect;
