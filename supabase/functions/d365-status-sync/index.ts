// =============================================================================
//  Edge Function: d365-status-sync — استقبال حالة أمر البيع من Dynamics
// =============================================================================
//  الفلو المجدول (Power Automate، كل 10–15 دقيقة، بيكتبه المستخدم) هو اللي:
//    1) يقرأ من Supabase الفواتير المرفوعة (sent + sales_order).
//    2) يقرأ حالة كل أمر من D365 (SalesOrderHeadersV2: SalesOrderStatus /
//       SalesOrderProcessingStatus).
//    3) يبعت النتيجة هنا — **بسر مشترك في هيدر**، مفيش service_role في الفلو.
//
//  الاستخدام:
//    POST /functions/v1/d365-status-sync
//    x-d365-sync-secret: <D365_STATUS_SYNC_SECRET>
//    [ { "sales_order": "SO022801", "status": "Invoiced" }, ... ]
//    أو { "updates": [ ... ] }
//
//  الأمان:
//    • السر في متغير بيئة سيرفر `D365_STATUS_SYNC_SECRET` (Supabase → Secrets).
//      لو مش مضبوط الدالة بترفض (503) — مفيش وضع مفتوح.
//    • مفيش أي صلاحية للمتصفح: الدالة بتقرا/تكتب بـservice_role جوّه السيرفر بس.
//    • لا إلغاء ولا تعديل لأوامر البيع هنا — قراءة/تسجيل حالة فقط.
//
//  الإلغاء (canceled): الحالة تتسجّل، والرصيد المحلي المحجوز بيتفك مرة واحدة
//  (دالة `release_order_reservation_for_cancel` — idempotent).
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-d365-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type D365OrderStatus = 'open' | 'delivered' | 'invoiced' | 'canceled';

const ALLOWED: readonly D365OrderStatus[] = ['open', 'delivered', 'invoiced', 'canceled'];
const RANK: Record<D365OrderStatus, number> = {
  open: 1,
  delivered: 2,
  invoiced: 3,
  canceled: 4,
};

/**
 * الحالات العربية اللي ينفع تتحول إلى «تم التسليم» لما Dynamics يقول delivered.
 * الحالات النهائية (ملغاة/مرتجع/إغلاق الطلبية) مستثناة — مصدر الحقيقة للحالة العربية
 * هو التطبيق، والدالة دي بتكمّل الفلو بس.
 */
const DELIVERABLE_STATUSES = [
  'معتمدة',
  'معتمدة ومصروفة من المخزن',
  'جاري التجهيز',
  'جاري تحضير المنتجات',
  'تم وصول المنتجات',
  'قيد التوصيل',
];

/** مقارنة ثابتة الزمن تقريباً — ما تكشفش طول السر بالفرق في التوقيت. */
function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** ترجمة قيم D365 (Open order / Backorder / Delivered / Invoiced / Canceled). */
function normalizeStatus(raw: unknown): D365OrderStatus | null {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (!s) return null;
  if (s === 'open' || s === 'openorder' || s === 'backorder') return 'open';
  if (s === 'delivered' || s === 'received') return 'delivered';
  if (s === 'invoiced' || s === 'invoice' || s === 'billed') return 'invoiced';
  if (s === 'canceled' || s === 'cancelled' || s === 'cancel') return 'canceled';
  return null;
}

function pickStatus(entry: Record<string, unknown>): unknown {
  return (
    entry.status ??
    entry.sales_order_status ??
    entry.salesOrderStatus ??
    entry.SalesOrderStatus ??
    entry.processing_status ??
    entry.SalesOrderProcessingStatus
  );
}

function pickSalesOrder(entry: Record<string, unknown>): string {
  return String(
    entry.sales_order ?? entry.salesOrder ?? entry.SalesOrderNumber ?? entry.sales_order_number ?? '',
  ).trim();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const expected = (Deno.env.get('D365_STATUS_SYNC_SECRET') ?? '').trim();
  if (!expected) {
    return json(
      { error: 'endpoint غير مهيأ: اضبط D365_STATUS_SYNC_SECRET في أسرار Supabase.' },
      503,
    );
  }
  const provided = (req.headers.get('x-d365-sync-secret') ?? '').trim();
  if (!safeEqual(provided, expected)) return json({ error: 'unauthorized' }, 401);

  const raw = await req.json().catch(() => null);
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as any)?.updates)
      ? (raw as any).updates
      : [];
  if (list.length === 0) {
    return json({ error: 'الصيغة المطلوبة: [{ sales_order, status }] — أو { updates: [...] }.' }, 400);
  }
  if (list.length > 500) return json({ error: 'الحد الأقصى 500 أمر في الطلب الواحد.' }, 413);

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, serviceKey);

  const now = new Date().toISOString();
  const results: Array<Record<string, unknown>> = [];
  let updated = 0;
  let released = 0;

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      results.push({ sales_order: null, ok: false, reason: 'صيغة غير صحيحة' });
      continue;
    }
    const entry = item as Record<string, unknown>;
    const salesOrder = pickSalesOrder(entry);
    const status = normalizeStatus(pickStatus(entry));
    if (!salesOrder) {
      results.push({ sales_order: null, ok: false, reason: 'sales_order مطلوب' });
      continue;
    }
    if (!status) {
      results.push({ sales_order: salesOrder, ok: false, reason: 'status غير معروف' });
      continue;
    }

    // صفوف الطابور: مصدر رقم أمر البيع والطلبية الداخلية.
    const { data: queueRows, error: queueErr } = await admin
      .from('d365_push_queue')
      .select('id, invoice_id, d365_status')
      .eq('sales_order', salesOrder);
    if (queueErr) {
      results.push({ sales_order: salesOrder, ok: false, reason: 'تعذر قراءة الطابور' });
      continue;
    }
    if (!queueRows || queueRows.length === 0) {
      results.push({ sales_order: salesOrder, ok: false, reason: 'الأمر غير موجود في طابور الإرسال' });
      continue;
    }

    const invoiceIds = Array.from(
      new Set(queueRows.map((row: any) => String(row.invoice_id ?? '').trim()).filter(Boolean)),
    );

    // ممنوع الرجوع للخلف: ملغاة نهائية، والحالة الأعلى ما تُنزلش.
    const current = normalizeStatus(queueRows[0]?.d365_status);
    if (current === status) {
      results.push({ sales_order: salesOrder, ok: true, status, unchanged: true });
      continue;
    }
    if (current && (current === 'canceled' || RANK[status] < RANK[current])) {
      results.push({
        sales_order: salesOrder,
        ok: true,
        status: current,
        kept: true,
        reason: `الحالة الحالية (${current}) أعلى من الواردة (${status})`,
      });
      continue;
    }

    const { error: queueUpdateErr } = await admin
      .from('d365_push_queue')
      .update({ d365_status: status, d365_status_updated_at: now })
      .in('id', queueRows.map((row: any) => row.id));
    if (queueUpdateErr) {
      results.push({ sales_order: salesOrder, ok: false, reason: 'تعذر تحديث الطابور' });
      continue;
    }

    let orderUpdated = 0;
    let deliveredOrders = 0;
    if (invoiceIds.length > 0) {
      const { data: orderRows, error: orderUpdateErr } = await admin
        .from('orders')
        .update({ d365_status: status, d365_status_updated_at: now })
        .in('id', invoiceIds)
        .select('id');
      if (orderUpdateErr) {
        results.push({ sales_order: salesOrder, ok: false, reason: 'تعذر تحديث الطلبية' });
        continue;
      }
      orderUpdated = orderRows?.length ?? 0;

      // Dynamics: delivered = الطلبية وصلت العميل → «تم التسليم» في التطبيق كمان.
      // بس للحالات اللي لسه في السكة؛ الأرشفة بتتم عند «إغلاق الطلبية» من التطبيق.
      if (status === 'delivered') {
        const { data: deliveredRows, error: deliveredErr } = await admin
          .from('orders')
          .update({ status: 'تم التسليم' })
          .in('id', invoiceIds)
          .in('status', DELIVERABLE_STATUSES)
          .select('id');
        if (deliveredErr) {
          console.warn('[d365-status-sync] delivered status update failed', { sales_order: salesOrder });
        } else {
          deliveredOrders = deliveredRows?.length ?? 0;
        }
      }
    }

    // الإلغاء في Dynamics → فك الحجز المحلي مرة واحدة + سطر في سجل الفاتورة.
    let releasedNow = 0;
    if (status === 'canceled') {
      for (const orderId of invoiceIds) {
        const { data: releaseData, error: releaseErr } = await admin.rpc(
          'release_order_reservation_for_cancel',
          { p_order_id: orderId },
        );
        if (releaseErr) {
          console.warn('[d365-status-sync] release reservation failed', { sales_order: salesOrder });
          continue;
        }
        const releasedQty = Number((releaseData as any)?.released ?? 0);
        if (releasedQty > 0) {
          releasedNow += releasedQty;
          released += releasedQty;
        }
      }
    }

    updated += 1;
    results.push({
      sales_order: salesOrder,
      ok: true,
      status,
      orders_updated: orderUpdated,
      ...(deliveredOrders > 0 ? { delivered_orders: deliveredOrders } : {}),
      ...(status === 'canceled' ? { released_qty: releasedNow } : {}),
    });
  }

  return json({ ok: true, updated, released_qty: released, results }, 200);
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
