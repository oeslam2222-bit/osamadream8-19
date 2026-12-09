import React, { useMemo } from 'react';
import {
  availableUnits,
  reconcileVariantSelection,
  variantColors,
  variantSizes,
  variantsForCode,
  type BarcodeVariantOption,
  type VariantSaleUnit,
  type VariantSelection,
} from '../services/variantSelection';

interface BarcodeVariantSelectorProps {
  /** كل صفوف الباركود المحمّلة (بدون باركود) — المكوّن بيفلتر بكود الصنف. */
  variants: BarcodeVariantOption[];
  code: string;
  value: VariantSelection;
  onChange: (next: VariantSelection) => void;
  /**
   * وحدات البيع من بيانات الصنف — تُستخدم لما مفيش صفوف باركود محمّلة،
   * عشان المندوب يختار الوحدة الصح اللي هتتبعت لـDynamics.
   */
  productUnits?: VariantSaleUnit[];
  /** شدة الكرتونة — تُعرض في تنبيه «الكرتونة = كام قطعة». */
  factor?: number;
}

const chipBase = 'px-2 py-0.5 rounded-lg text-[10px] font-black border transition';
const chipOn = 'bg-[#0f2b38] text-white border-[#0f2b38]';
const chipOff = 'bg-white text-slate-600 border-slate-200 hover:border-[#0D9488] dark:bg-slate-800 dark:text-slate-200 dark:border-slate-600';

/**
 * اختيار الوحدة/اللون/المقاس على كارت الصنف.
 * - وحدة واحدة → تظهر وحدها.
 * - أكثر من لون/مقاس → لازم اختيار صريح (مفيش «أول صف» بصمت).
 * - الباركود نفسه **لا يظهر** هنا ولا في أي مكان في الواجهة.
 */
export const BarcodeVariantSelector: React.FC<BarcodeVariantSelectorProps> = ({ variants, code, value, onChange, productUnits, factor }) => {
  const list = useMemo(() => variantsForCode(variants, code), [variants, code]);
  const fallbackUnits = useMemo(() => (Array.isArray(productUnits) ? productUnits : []), [productUnits]);

  const units = useMemo(
    () => (list.length > 0 ? availableUnits(list, value.color, value.size) : fallbackUnits),
    [list, value.color, value.size, fallbackUnits],
  );
  const colors = useMemo(() => variantColors(list), [list]);
  const sizes = useMemo(() => variantSizes(list, value.color), [list, value.color]);

  if (list.length === 0 && units.length === 0) return null;

  const emit = (patch: Partial<VariantSelection>) => {
    onChange(list.length > 0 ? reconcileVariantSelection(list, { ...value, ...patch }) : { ...value, ...patch });
  };

  return (
    <div className="space-y-1.5 rounded-xl border border-slate-200/70 dark:border-slate-700/60 bg-slate-50/60 dark:bg-slate-800/40 p-2">
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-[10px] font-black text-slate-500 dark:text-slate-400">الوحدة:</span>
        {units.length <= 1 ? (
          <span className={`${chipBase} ${chipOn}`}>{units[0] || value.saleUnit || '—'}</span>
        ) : (
          units.map((unit) => (
            <button
              key={unit}
              type="button"
              onClick={() => emit({ saleUnit: unit })}
              className={`${chipBase} ${value.saleUnit === unit ? chipOn : chipOff} cursor-pointer`}
            >
              {unit}
            </button>
          ))
        )}
      </div>

      {list.length === 0 && Number(factor) > 1 && (
        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
          الكرتونة = {Number(factor)} قطعة — اختار الوحدة اللي العميل طلبها.
        </div>
      )}

      {colors.length > 1 && (
        <label className="flex items-center gap-1.5 text-[10px] font-black text-slate-500 dark:text-slate-400">
          <span>اللون:</span>
          <select
            value={value.color || ''}
            onChange={(e) => emit({ color: e.target.value || undefined, size: undefined })}
            className="flex-1 min-w-0 rounded-lg px-2 py-1 text-[11px] font-bold text-[var(--app-ink)]"
          >
            <option value="">اختر اللون</option>
            {colors.map((color) => (
              <option key={color} value={color}>{color}</option>
            ))}
          </select>
        </label>
      )}

      {colors.length === 1 && (
        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
          اللون: <span className="font-black text-slate-800 dark:text-white">{colors[0]}</span>
        </div>
      )}

      {sizes.length > 1 && (
        <label className="flex items-center gap-1.5 text-[10px] font-black text-slate-500 dark:text-slate-400">
          <span>المقاس:</span>
          <select
            value={value.size || ''}
            onChange={(e) => emit({ size: e.target.value || undefined })}
            className="flex-1 min-w-0 rounded-lg px-2 py-1 text-[11px] font-bold text-[var(--app-ink)]"
          >
            <option value="">اختر المقاس</option>
            {sizes.map((size) => (
              <option key={size} value={size}>{size}</option>
            ))}
          </select>
        </label>
      )}

      {sizes.length === 1 && (
        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
          المقاس: <span className="font-black text-slate-800 dark:text-white">{sizes[0]}</span>
        </div>
      )}
    </div>
  );
};
