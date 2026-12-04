// =============================================================================
//  Edge Function: inventory-sync — استقبال رصيد المخزون من Dynamics 365
// =============================================================================
//  الفلو المجدول (Power Automate) هو اللي:
//    1) يقرأ المخزون من D365 (InventWarehouseOnHandEntity / InventSum).
//    2) يحوّل الكميات للوحدة اللي التطبيق بيحسب بيها (كرتونة).
//    3) يبعت النتيجة هنا — **بسر مشترك في هيدر**، مفيش service_role في الفلو.
//
//  الاستخدام:
//    GET  /functions/v1/inventory-sync            → تشخيص: المخازن المتعرَّف عليها
//    POST /functions/v1/inventory-sync
//      x-inventory-sync-secret: <INVENTORY_SYNC_SECRET>
//      [ { "code": "1000067", "warehouse": "فرع القاهرة", "on_hand": 120, "reserved": 110 } ]
//    أو { "items": [ ... ] }  أو { "dry_run": true, "items": [ ... ] }
//
//  الأمان:
//    • السر في متغير بيئة سيرفر `INVENTORY_SYNC_SECRET` (Supabase → Secrets).
//      لو مش مضبوط الدالة بترفض (503) — مفيش وضع مفتوح.
//    • المتصفح مالوش أي وصول: الكتابة بـservice_role جوّه السيرفر بس.
//    • أرقام المخزون بس — لا فواتير ولا أوامر بيع ولا أسعار.
//
//  الوحدات: الأرقام بتتكتب زي ما هي (كرتونة) — التحويل من قطعة لكرتونة مسؤولية
//  الفلو (شوف docs/dynamics-365/inventory-sync.md).
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-inventory-sync-secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

/** المفتاح اللي التطبيق بيقرا بيه مخزن أكتوبر المركزي. */
const MAIN_WAREHOUSE_KEY = 'مخزون اكتوبر';

/** فروع الشركة كما التطبيق بيعرفها (src/components/catalog/warehouses.ts). */
const BRANCH_KEYS = [
  'القاهرة',
  'البحيرة',
  'الفيوم',
  'المنيا',
  'ديمشلت',
  'منوف',
  'منيا القمح',
] as const;

const MAX_ITEMS = 5000;
const RPC_CHUNK = 1000;
const MAX_REPORT_CODES = 200;

type Scope = 'branch' | 'main';
interface Resolved {
  scope: Scope;
  key: string;
}

/** تطبيع عربي موحّد: همزات/تاء مربوطة/ألف مقصورة/تشكيل/مسافات. */
function normalize(value: string): string {
  return String(value ?? '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * خريطة اختيارية لأسماء/أكواد مخازن D365 غير المطابقة للعربي:
 *   INVENTORY_WAREHOUSE_MAP = {"WH-CAI":"القاهرة","WH-6OCT":"main"}
 * (المفتاح بيتطبّع تلقائيًا؛ القيمة اسم فرع أو "main").
 */
function loadWarehouseMap(): Map<string, Resolved> {
  const map = new Map<string, Resolved>();
  const raw = (Deno.env.get('INVENTORY_WAREHOUSE_MAP') ?? '').trim();
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [rawKey, rawValue] of Object.entries(parsed)) {
      const value = String(rawValue ?? '').trim();
      if (!value) continue;
      if (normalize(value) === 'main') {
        map.set(normalize(rawKey), { scope: 'main', key: MAIN_WAREHOUSE_KEY });
        continue;
      }
      const branch = BRANCH_KEYS.find((b) => normalize(b) === normalize(value));
      if (branch) map.set(normalize(rawKey), { scope: 'branch', key: `فرع ${branch}` });
    }
  } catch {
    // خريطة غلط = صفر تأثير؛ المخازن العربية لسه بتتعرف تلقائيًا.
  }
  return map;
}

/** يحدد المخزن: مركزي (أكتوبر) أو فرع من فروع الشركة. */
function resolveWarehouse(rawWarehouse: string, map: Map<string, Resolved>): Resolved | null {
  const key = normalize(rawWarehouse);
  if (!key) return null;

  const mapped = map.get(key);
  if (mapped) return mapped;

  if (key.includes('اكتوبر') || key.includes('october') || /\boct\b/.test(key)) {
    return { scope: 'main', key: MAIN_WAREHOUSE_KEY };
  }

  // الأطول الأول: "منيا القمح" قبل "المنيا" لو حصل تداخل.
  const ordered = [...BRANCH_KEYS].sort((a, b) => b.length - a.length);
  for (const branch of ordered) {
    if (key.includes(normalize(branch))) return { scope: 'branch', key: `فرع ${branch}` };
  }
  return null;
}

/** مقارنة ثابتة الزمن تقريباً — ما تكشفش طول السر بالفرق في التوقيت. */
function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function pickString(entry: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = entry[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function pickNumber(entry: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = entry[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.replace(/,/g, ''));
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const expected = (Deno.env.get('INVENTORY_SYNC_SECRET') ?? '').trim();
  if (!expected) {
    return json(
      { error: 'endpoint غير مهيأ: اضبط INVENTORY_SYNC_SECRET في أسرار Supabase.' },
      503,
    );
  }
  const provided = (req.headers.get('x-inventory-sync-secret') ?? '').trim();
  if (!safeEqual(provided, expected)) return json({ error: 'unauthorized' }, 401);

  const warehouseMap = loadWarehouseMap();

  // ── تشخيص (GET): إيه اللي الدالة بتعرَف تحوّله ─────────────────────────
  if (req.method === 'GET') {
    return json(
      {
        ok: true,
        main_warehouse: MAIN_WAREHOUSE_KEY,
        branches: BRANCH_KEYS.map((b) => `فرع ${b}`),
        mapped_warehouses: Array.from(warehouseMap.entries()).map(([from, to]) => ({
          d365: from,
          app: to.key,
          scope: to.scope,
        })),
        units: 'كرتونة',
        max_items: MAX_ITEMS,
      },
      200,
    );
  }

  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // ── قراءة الجسم ────────────────────────────────────────────────────────
  const raw = await req.json().catch(() => null);
  const isObject = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  const dryRun = isObject && (raw as any).dry_run === true;
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as any)?.items)
      ? (raw as any).items
      : Array.isArray((raw as any)?.updates)
        ? (raw as any).updates
        : [];

  if (list.length === 0) {
    return json(
      {
        error:
          'الصيغة المطلوبة: [{ code, warehouse, on_hand, reserved }] — أو { items: [...] }.',
      },
      400,
    );
  }
  if (list.length > MAX_ITEMS) {
    return json({ error: `الحد الأقصى ${MAX_ITEMS} صنف في الطلب الواحد.` }, 413);
  }

  // ── تطبيع العناصر ─────────────────────────────────────────────────────
  const unknownWarehouses = new Set<string>();
  const invalid: Array<Record<string, unknown>> = [];
  const warehouseSummary = new Map<string, { scope: Scope; key: string; items: number }>();
  /** مفتاح الـdedupe: نفس الصنف/المخزن مرتين → آخر قيمة هي الصح. */
  const prepared = new Map<string, Record<string, unknown>>();

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') {
      if (invalid.length < MAX_REPORT_CODES) invalid.push({ reason: 'صيغة غير صحيحة' });
      continue;
    }
    const item = entry as Record<string, unknown>;
    const code = pickString(item, ['code', 'item_code', 'item', 'item_number', 'ItemNumber']);
    const warehouseRaw = pickString(item, [
      'warehouse',
      'warehouse_code',
      'warehouse_name',
      'warehouse_id',
      'site',
      'Warehouse',
    ]);
    const onHand = pickNumber(item, [
      'on_hand',
      'onhand',
      'available',
      'avail_physical',
      'qty',
      'quantity',
      'physical',
      'OnHandQuantity',
    ]);

    if (!code || !warehouseRaw || onHand === null) {
      if (invalid.length < MAX_REPORT_CODES) {
        invalid.push({
          code: code || null,
          warehouse: warehouseRaw || null,
          reason: !code ? 'code مطلوب' : !warehouseRaw ? 'warehouse مطلوب' : 'on_hand مطلوب',
        });
      }
      continue;
    }

    const resolved = resolveWarehouse(warehouseRaw, warehouseMap);
    if (!resolved) {
      unknownWarehouses.add(warehouseRaw);
      if (invalid.length < MAX_REPORT_CODES) {
        invalid.push({ code, warehouse: warehouseRaw, reason: 'مخزن غير معروف' });
      }
      continue;
    }

    // المتاح للطلب: لو الفلو ما بعتوش، بنعتبره مساوي للرصيد الفعلي.
    const rawReserved = pickNumber(item, [
      'reserved',
      'available_to_promise',
      'avail',
      'reserved_qty',
      'AvailPhysical',
    ]);
    const reserved = rawReserved === null ? onHand : Math.max(0, rawReserved);

    // الوحدة: "piece" معناها إن الرقم بالقطعة → السيرفر بيقسم على شدة الكرتونة.
    const unitRaw = pickString(item, ['unit', 'uom', 'unit_symbol', 'inventory_unit']);
    const unit = normalize(unitRaw);
    const unitOut = ['piece', 'pieces', 'pcs', 'unit', 'قطعه'].includes(unit) ? 'piece' : 'carton';

    const key = `${code}|${resolved.key}`;
    prepared.set(key, {
      code,
      scope: resolved.scope,
      warehouse_key: resolved.key,
      on_hand: Math.max(0, onHand),
      reserved,
      unit: unitOut,
    });

    const summaryKey = `${resolved.scope}|${resolved.key}`;
    const current = warehouseSummary.get(summaryKey);
    if (current) current.items += 1;
    else warehouseSummary.set(summaryKey, { scope: resolved.scope, key: resolved.key, items: 1 });
  }

  const items = Array.from(prepared.values());
  const baseReport = {
    received: list.length,
    rejected: invalid.length,
    invalid: invalid.slice(0, MAX_REPORT_CODES),
    unknown_warehouses: Array.from(unknownWarehouses).slice(0, MAX_REPORT_CODES),
    warehouses: Array.from(warehouseSummary.values()).map((info) => ({
      warehouse: info.key,
      scope: info.scope,
      items: info.items,
    })),
    units: 'كرتونة',
  };

  // ── تجربة بدون كتابة (dry_run) ────────────────────────────────────────
  if (dryRun) {
    return json(
      { ok: true, dry_run: true, would_write: items.length, ...baseReport },
      200,
    );
  }

  if (items.length === 0) {
    // مفيش حاجة صالحة تتكتب — 422 عشان الفلو يبان فاشل بوضوح.
    return json({ ok: false, updated: 0, ...baseReport }, 422);
  }

  // ── الكتابة ───────────────────────────────────────────────────────────
  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, serviceKey);

  let updated = 0;
  const missing = new Set<string>();

  for (let i = 0; i < items.length; i += RPC_CHUNK) {
    const chunk = items.slice(i, i + RPC_CHUNK);
    const { data, error } = await admin.rpc('apply_inventory_snapshot', { p_items: chunk });
    if (error) {
      const missingFunction = /could not find the function|does not exist|schema cache/i.test(
        error.message || '',
      );
      return json(
        {
          ok: false,
          updated,
          ...baseReport,
          error: missingFunction
            ? 'دالة قاعدة البيانات مش موجودة — شغّل supabase/apply_inventory_snapshot.sql أولاً.'
            : 'تعذر تحديث المخزون في قاعدة البيانات.',
        },
        503,
      );
    }
    const result = (data ?? {}) as any;
    updated += Number(result.updated ?? 0);
    for (const code of Array.isArray(result.missing_codes) ? result.missing_codes : []) {
      if (missing.size < MAX_REPORT_CODES) missing.add(String(code));
    }
  }

  return json(
    {
      ok: true,
      updated,
      would_write: items.length,
      missing_codes: Array.from(missing),
      ...baseReport,
    },
    200,
  );
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
