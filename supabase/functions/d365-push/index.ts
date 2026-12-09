// =============================================================================
//  Edge Function: d365-push — طابور الإرسال إلى Dynamics 365 (المرحلة 2)
// =============================================================================
//  المندوب ← التطبيق ← **هذه الدالة** ← الـflow (HTTP POST) ← D365
//                              ↑                  │
//                              └──── الرد ─────────┘
//
//  المتصفح ما بيكلمش الـflow أبداً: رابط الفلو في سر السيرفر `D365_FLOW_URL`،
//  والباركود يقرأ من `product_barcodes` بـservice_role. لا باركود ولا رابط فلو
//  في أي رد أو سجل.
//
//  منع تكرار الأوامر (نقطة حرجة):
//   • كل إرسال يحمل `invoice_number`، والـflow بيحطه في هيدر الأوردر
//     `CustomersOrderReference` — فممكن نسأل D365: هل المرجع ده موجود؟
//   • **لا إعادة إرسال تلقائية بعد timeout أو 502 أو رد غير JSON**: الأوردر
//     ممكن يكون اتعمل فعلاً. الحالة تبقى `needs_review` لحد ما الإدارة تتأكد.
//   • `action: 'lookup_order'` يسأل فلو الفحص (`D365_LOOKUP_URL`) عن المرجع.
//   • `action: 'confirm_resend'` يرجع الصف لدور الإرسال **بعد** تأكيد الإدارة.
//
//  المتغيرات: D365_FLOW_URL (سر)، D365_LOOKUP_URL (اختياري)، D365_FLOW_MOCK=true.
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  validateOrderBarcodes,
  type OrderLineForBarcode,
  type RegisteredBarcode,
} from '../_shared/barcodeValidation.ts';
import {
  buildD365PushPayload,
  comparePrices,
  orderedQuantityFor,
  parseD365FlowResponse,
  resolveShippingDate,
  toSafeFlowResult,
  verifyD365FlowResponse,
  type D365FlowResponse,
  type SentLineForVerification,
} from '../_shared/d365Payload.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

/** مهلة استنى الرد من الـflow: دقيقتان. */
const FLOW_TIMEOUT_MS = 120_000;
/** قفل الصف أثناء المحاولة — يمنع إرسالين متوازيين لنفس الطلبية. */
const LOCK_MS = 180_000;
const MAX_ATTEMPTS = 3;
const LOOKUP_TIMEOUT_MS = 30_000;

const FINAL_APPROVED_STATUSES = [
  'معتمدة',
  'معتمدة ومصروفة من المخزن',
  'تم التسليم',
  'إغلاق الطلبية',
];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const url = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // ── 1) الجلسة والدور ────────────────────────────────────────────────────
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'missing token' }, 401);

  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: { user: callerAuth }, error: authErr } = await caller.auth.getUser(token);
  if (authErr || !callerAuth) return json({ error: 'invalid session' }, 401);

  const admin = createClient(url, serviceKey);
  const { data: callerRow } = await admin
    .from('users')
    .select('id, name, role')
    .eq('auth_user_id', callerAuth.id)
    .maybeSingle();
  if (!callerRow || !['admin', 'developer'].includes(String(callerRow.role))) {
    return json({ error: 'forbidden: admin/developer only' }, 403);
  }

  const flowUrl = (Deno.env.get('D365_FLOW_URL') ?? '').trim();
  const lookupUrl = (Deno.env.get('D365_LOOKUP_URL') ?? '').trim();
  // الوضع التجريبي **بس** لما D365_FLOW_MOCK=true صراحةً. قبل كده غياب D365_FLOW_URL
  // كان بيشغّل الوضع التجريبي من غير ما حد ياخد باله: الطلبية بتتسجّل "اتبعتت"
  // برقم SO-MOCK-… وإجماليها بيتكتب غلط، وبعدها الإرسال الحقيقي بيترفض كـ"مكرر".
  const mockMode = (Deno.env.get('D365_FLOW_MOCK') ?? '').trim().toLowerCase() === 'true';

  // ── حالة الطلبية في الطابور (GET) ──────────────────────────────────────
  if (req.method === 'GET') {
    const orderId = String(new URL(req.url).searchParams.get('order_id') ?? '').trim();
    if (!orderId) {
      return json({ ok: true, flow_configured: Boolean(flowUrl), lookup_configured: Boolean(lookupUrl), mock: mockMode });
    }
    const { data, error } = await admin
      .from('d365_push_queue')
      .select('status, attempt_count, sales_order, order_total, last_error, error_code, updated_at')
      .eq('invoice_id', orderId)
      .maybeSingle();
    if (error) return json({ error: 'تعذر قراءة الطابور: شغّل supabase/add_d365_push_queue.sql.' }, 503);
    return json({ queue: data ?? null, mock: mockMode });
  }

  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // ── 2) الطلبية + الاعتماد النهائي ──────────────────────────────────────
  const body = await req.json().catch(() => ({}));
  const orderId = String((body as any)?.order_id ?? '').trim();
  const action = String((body as any)?.action ?? 'push').trim().toLowerCase();
  if (!orderId) return json({ error: 'order_id مطلوب' }, 400);
  if (!['push', 'lookup_order', 'confirm_resend'].includes(action)) {
    return json({ error: 'action غير معروف' }, 400);
  }
  if (action !== 'lookup_order' && !flowUrl && !mockMode) {
    return json(
      {
        error:
          'رابط فلو Dynamics مش مضبوط على السيرفر (D365_FLOW_URL) — الطلبية ما اتبعتتش. ' +
          'اضبطه من Supabase → Edge Functions → Secrets.',
        code: 'FLOW_NOT_CONFIGURED',
      },
      503,
    );
  }

  const { data: order, error: orderErr } = await admin.from('orders').select('*').eq('id', orderId).maybeSingle();
  if (orderErr) return json({ error: 'تعذر قراءة الطلبية.' }, 500);
  if (!order) return json({ error: 'الطلبية غير موجودة.' }, 404);

  const invoiceNumber = String((order as any).invoice_number ?? '').trim();
  if (!invoiceNumber) return json({ error: 'رقم الطلبية مفقود.' }, 400);

  const arabicStatus = String((order as any).status ?? '').trim();
  const approved =
    Boolean((order as any).management_approved_at) ||
    FINAL_APPROVED_STATUSES.includes(arabicStatus) ||
    Boolean((order as any).management_approved_by);
  if (!approved) {
    return json(
      { error: 'اعتماد الإدارة غير مسجّل — لا إرسال إلى Dynamics قبل الاعتماد النهائي.' },
      422,
    );
  }
  if (['ملغاة', 'مرفوضة / ملغاة', 'مرتجع', 'مرتجع جزئي'].includes(arabicStatus)) {
    return json({ error: `الطلبية ${arabicStatus} — لا تُرسل إلى Dynamics.` }, 422);
  }

  // ── 3) صف الطابور الحالي ───────────────────────────────────────────────
  const { data: existingRow, error: queueReadErr } = await admin
    .from('d365_push_queue')
    .select('*')
    .eq('invoice_number', invoiceNumber)
    .maybeSingle();
  if (queueReadErr) {
    return json({ error: 'تعذر قراءة الطابور — شغّل supabase/add_d365_push_queue.sql.' }, 503);
  }
  let existing: any = existingRow ?? null;

  const updateOrderState = async (patch: Record<string, unknown>) => {
    const { error } = await admin.from('orders').update(patch).eq('id', orderId);
    if (error) console.warn('[d365-push] orders update skipped', { invoice_number: invoiceNumber });
  };

  /** تحديث أسعار D365 على الطلبية — عمودان قد لا يكونا موجودين بعد الترقية. */
  const updateOrderPrices = async (total: number | undefined) => {
    if (total === undefined) return;
    const { error } = await admin
      .from('orders')
      .update({ dynamics_grand_total: total, dynamics_price_source: 'dynamics' })
      .eq('id', orderId);
    if (error) console.warn('[d365-push] price columns skipped', { invoice_number: invoiceNumber });
  };

  const finalizeQueue = async (patch: Record<string, unknown>) => {
    if (!existing?.id) return;
    const { error } = await admin
      .from('d365_push_queue')
      .update({ ...patch, locked_until: null })
      .eq('id', existing.id);
    if (error) console.warn('[d365-push] queue finalize failed', { invoice_number: invoiceNumber });
  };

  /**
   * بعد نجاح الإرسال أمر البيع بيبدأ في Dynamics بحالة Open order.
   * أعمدة `d365_status` اختيارية (تحتاج supabase/add_d365_status_tracking.sql):
   * بنكتبها منفصلة عن تسجيل الإرسال عشان نقص العمود ما يضيّعش حالة `sent`.
   */
  const markD365Open = async () => {
    const patch = { d365_status: 'open', d365_status_updated_at: new Date().toISOString() };
    if (existing?.id) {
      const { error } = await admin.from('d365_push_queue').update(patch).eq('id', existing.id);
      if (error) console.warn('[d365-push] d365_status skipped (queue)', { invoice_number: invoiceNumber });
    }
    const { error } = await admin.from('orders').update(patch).eq('id', orderId);
    if (error) console.warn('[d365-push] d365_status skipped (orders)', { invoice_number: invoiceNumber });
  };

  const safeResponseOf = (row: any) => ({
    status: row?.status ?? 'failed',
    invoice_number: invoiceNumber,
    sales_order: row?.sales_order ?? null,
    order_total: row?.order_total ?? null,
    lines: row?.response?.lines ?? [],
    price_differences: row?.response?.price_differences ?? null,
    errors: row?.last_error ? [row.last_error] : [],
    error_code: row?.error_code ?? null,
    attempt_count: row?.attempt_count ?? 0,
  });

  /** يسأل فلو الفحص: هل يوجد أوردر بنفس CustomersOrderReference؟ */
  const lookupExistingOrder = async (): Promise<
    { ok: true; found: boolean; salesOrder?: string } | { ok: false; message: string }
  > => {
    if (!lookupUrl) {
      return { ok: false, message: 'فحص الوجود غير مهيأ (D365_LOOKUP_URL) — راجع Dynamics يدوياً أولاً.' };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    try {
      const response = await fetch(lookupUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoice_number: invoiceNumber,
          customers_order_reference: invoiceNumber,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        return { ok: false, message: `فحص الوجود في الـflow فشل (HTTP ${response.status}).` };
      }
      const data: any = await response.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        return { ok: false, message: 'فلو الفحص رجّع رداً غير مقروء.' };
      }
      const salesOrder = String(
        data.sales_order ?? data.salesOrder ?? data.order_number ?? '',
      ).trim();
      const found = Boolean(data.found ?? data.exists ?? salesOrder);
      return { ok: true, found, salesOrder: salesOrder || undefined };
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        message: isTimeout ? 'انتهت مهلة فحص الوجود في الـflow.' : 'تعذر الاتصال بفلو فحص الوجود.',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const markFoundInDynamics = async (salesOrder?: string) => {
    if (!existing?.id) {
      // مفيش إرسال سابق متسجّل: مفيش صف نحدّثه — لا ندّعي نجاحاً بلا سجل.
      return json(
        { error: 'لا يوجد إرسال سابق لهذه الطلبية في الطابور — سجّلها يدوياً بعد المراجعة.' },
        409,
      );
    }
    await finalizeQueue({
      status: 'sent',
      error_code: null,
      last_error: null,
      sales_order: salesOrder ?? existing?.sales_order ?? null,
      processed_at: new Date().toISOString(),
    });
    await markD365Open();
    await updateOrderState({
      dynamics_status: 'sent',
      dynamics_order_no: salesOrder ?? existing?.sales_order ?? null,
      dynamics_sent_at: new Date().toISOString(),
      dynamics_sent_by: callerRow?.name || 'الإدارة',
      dynamics_error: null,
    });
    const { data: refreshed } = await admin
      .from('d365_push_queue')
      .select('*')
      .eq('invoice_number', invoiceNumber)
      .maybeSingle();
    return json({ ...safeResponseOf(refreshed ?? existing), status: 'sent', recovered: true }, 200);
  };

  // ── 4) إجراءات الإدارة ─────────────────────────────────────────────────
  if (existing?.status === 'sent' && action === 'push') {
    if (
      existing.sales_order &&
      ((order as any).dynamics_status !== 'sent' || !(order as any).dynamics_order_no)
    ) {
      await updateOrderState({
        dynamics_status: 'sent',
        dynamics_order_no: existing.sales_order,
        dynamics_sent_at: existing.processed_at || new Date().toISOString(),
        dynamics_sent_by: callerRow?.name || 'الإدارة',
        dynamics_error: null,
      });
      await updateOrderPrices(
        existing.order_total !== null && existing.order_total !== undefined
          ? Number(existing.order_total)
          : undefined,
      );
      await markD365Open();
    }
    return json({ ...safeResponseOf(existing), status: 'sent', duplicate: true }, 200);
  }

  if (action === 'lookup_order') {
    const lookup = await lookupExistingOrder();
    if (!lookup.ok) return json({ error: lookup.message }, 400);
    if (lookup.found) return await markFoundInDynamics(lookup.salesOrder);
    return json(
      {
        ...safeResponseOf(existing),
        status: 'failed',
        verified: false,
        found: false,
        errors: ['لا يوجد أوردر في Dynamics بالمرجع ده — يمكن للإدارة تأكيد إعادة الإرسال.'],
      },
      200,
    );
  }

  let resetApproved = false;
  if (action === 'confirm_resend') {
    if (existing?.status === 'sent') {
      return json({ ...safeResponseOf(existing), status: 'sent', duplicate: true }, 200);
    }
    // لو فيه فلو فحص: نتأكد الأول إن الأوردر غير موجود قبل أي إرسال جديد.
    const lookup = await lookupExistingOrder();
    if (lookup.ok && lookup.found) return await markFoundInDynamics(lookup.salesOrder);
    if (!lookup.ok && lookupUrl) return json({ error: lookup.message }, 409);

    const { error } = await admin
      .from('d365_push_queue')
      .update({
        status: 'pending',
        attempt_count: 0,
        last_error: null,
        error_code: null,
        locked_until: null,
      })
      .eq('invoice_number', invoiceNumber);
    if (error) return json({ error: 'تعذر إعادة فتح الطلبية في الطابور.' }, 503);
    if (existing) {
      existing.status = 'pending';
      existing.attempt_count = 0;
    }
    resetApproved = true;
  }

  // ⛔ ممنوع إعادة الإرسال التلقائي: الأوردر قد يكون موجوداً في D365.
  if (existing && !resetApproved) {
    if (String(existing.status) === 'needs_review') {
      return json({ ...safeResponseOf(existing), status: 'needs_review', needs_review: true }, 200);
    }
    // محاولة سابقة ما خلصتش (الدالة اتقطعت مثلاً): مش معروف إذا الـflow اتنفذ.
    if (['sending', 'processing'].includes(String(existing.status))) {
      const locked = existing.locked_until && new Date(existing.locked_until).getTime() > Date.now();
      if (locked) {
        return json(
          {
            ...safeResponseOf(existing),
            status: 'sending',
            message: 'الطلبية بتتبعت بالفعل — استنى نتيجة المحاولة الحالية.',
          },
          202,
        );
      }
      await finalizeQueue({
        status: 'needs_review',
        error_code: 'INTERRUPTED',
        last_error: `المحاولة السابقة انقطعت — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`,
        processed_at: new Date().toISOString(),
      });
      const { data: refreshed } = await admin
        .from('d365_push_queue')
        .select('*')
        .eq('invoice_number', invoiceNumber)
        .maybeSingle();
      return json({ ...safeResponseOf(refreshed ?? existing), status: 'needs_review', needs_review: true }, 200);
    }
  }

  const attempt = Number(existing?.attempt_count ?? 0);
  if (existing && attempt >= Number(existing.max_attempts ?? MAX_ATTEMPTS) && !resetApproved) {
    return json(
      {
        ...safeResponseOf(existing),
        status: 'failed',
        errors: [existing.last_error || 'تم استهلاك عدد المحاولات المسموح — راجع الإدارة.'],
      },
      409,
    );
  }

  // ── 5) السطور + سجل الباركود ───────────────────────────────────────────
  let items = (order as any).items;
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  if (!Array.isArray(items) || items.length === 0) {
    return json({ error: 'الطلبية بلا أصناف — لا يمكن إنشاء أمر بيع.' }, 422);
  }

  const lines: OrderLineForBarcode[] = items.map((item: any, index: number) => ({
    itemNumber: String(item?.productCode || item?.unifiedCode || '').trim(),
    quantity: orderedQuantityFor(item),
    unit: String(item?.saleUnit ?? item?.product?.saleUnit ?? 'كرتونة').trim() || 'كرتونة',
    // كود الصنف واحد لكل الألوان/المقاسات — الباركود يختلف، فاللون والمقاس
    // لازم يمشوا مع السطر عشان نختار الباركود الصح مش أول صف.
    color: String(item?.color ?? item?.product?.color ?? '').trim() || null,
    size: String(item?.size ?? item?.product?.size ?? '').trim() || null,
    productName: String(item?.productName || item?.product?.name || '').trim(),
    lineNo: index + 1,
  }));

  const codes = Array.from(new Set(lines.map((line) => line.itemNumber).filter(Boolean)));
  const loadRegistry = (columns: string) =>
    admin.from('product_barcodes').select(columns).eq('is_active', true).in('product_code', codes);

  let registryRes: any = await loadRegistry('product_code, barcode, unit, color, size, product_name, allow_zero_barcode');
  if (registryRes.error) {
    // عمود/عمودين لسه ما اتنفذوش في قاعدة البيانات — نقرأ اللي متاح.
    registryRes = await loadRegistry('product_code, barcode, unit, product_name, allow_zero_barcode');
  }
  if (registryRes.error && /allow_zero_barcode/i.test(registryRes.error.message || '')) {
    // العمود الجديد لسه ما اتنفذش — نقرأ بدونه و"0" يبقى مرفوضاً (fail closed).
    registryRes = await loadRegistry('product_code, barcode, unit, product_name');
  }
  if (registryRes.error) {
    return json(
      { error: 'تعذر قراءة سجل الباركود — شغّل supabase/add_product_barcodes.sql أولاً.' },
      503,
    );
  }

  const registry: RegisteredBarcode[] = (registryRes.data || []).map((row: any) => ({
    productCode: String(row.product_code ?? '').trim(),
    barcode: String(row.barcode ?? ''),
    unit: row.unit,
    color: row.color ?? null,
    size: row.size ?? null,
    productName: row.product_name ?? null,
    allowZeroBarcode: row.allow_zero_barcode === true,
  }));

  const validation = validateOrderBarcodes(lines, registry);
  if (!validation.ok) {
    // رسائل عربية باسم الصنف فقط — بلا أي باركود.
    return json({ status: 'rejected', errors: validation.errors.map((e) => e.message) }, 422);
  }

  let customerCode = String((order as any).customer_code ?? '').trim();
  if (!customerCode) {
    const custId = String((order as any).customer_id ?? '').trim();
    const custName = String((order as any).customer_name ?? '').trim();
    const branchName = String((order as any).branch_name ?? '').trim();
    if (custId) {
      const { data: custById } = await admin
        .from('customers')
        .select('code')
        .eq('id', custId)
        .maybeSingle();
      if (custById?.code) customerCode = String(custById.code).trim();
    }
    if (!customerCode && custName) {
      let q = admin.from('customers').select('code').eq('name', custName);
      if (branchName) q = q.eq('branch_name', branchName);
      const { data: custMatches } = await q.limit(2);
      if (Array.isArray(custMatches) && custMatches.length === 1 && custMatches[0]?.code) {
        customerCode = String(custMatches[0].code).trim();
      }
    }
    if (customerCode) {
      await updateOrderState({ customer_code: customerCode });
    }
  }

  const built = buildD365PushPayload({
    customerCode,
    invoiceNumber,
    requestedShippingDate: resolveShippingDate(
      (order as any).requested_shipping_date || (order as any).date || (order as any).created_at,
    ),
    lines: validation.lineBarcodes.map((line) => ({
      itemNumber: line.itemNumber,
      barcode: line.barcode,
      quantity: line.quantity,
    })),
  });
  if (!built.ok) return json({ status: 'rejected', errors: built.problems }, 422);

  // ── وضع تجريبي: نرجّع شكل الرد بس، ومن غير ما نلمس الطابور ولا الطلبية ─────
  //    (تسجيله كـ"sent" كان بيقفل الطلبية عن الإرسال الحقيقي للأبد).
  if (mockMode) {
    return json(
      {
        status: 'mock',
        mock: true,
        invoice_number: invoiceNumber,
        sales_order: null,
        would_send_lines: built.payload.items.length,
        errors: ['وضع تجريبي (D365_FLOW_MOCK=true) — ما اتبعتش حاجة لـ Dynamics وما اتسجّلش أي إرسال.'],
      },
      200,
    );
  }

  // ── 6) حجز الصف في الطابور (sending) ───────────────────────────────────
  const claim = {
    invoice_id: orderId,
    invoice_number: invoiceNumber,
    request_id: (order as any).request_id ?? null,
    payload: built.payload,
    status: 'sending',
    attempt_count: attempt + 1,
    max_attempts: MAX_ATTEMPTS,
    locked_until: new Date(Date.now() + LOCK_MS).toISOString(),
    last_error: null,
    error_code: null,
    created_by: callerAuth.id,
  };

  if (existing?.id) {
    const { error } = await admin.from('d365_push_queue').update(claim).eq('id', existing.id);
    if (error) return json({ error: 'تعذر تحديث الطابور.' }, 503);
    existing.status = 'sending';
    existing.attempt_count = claim.attempt_count;
  } else {
    const { data: inserted, error } = await admin.from('d365_push_queue').insert(claim).select('*').single();
    if (error) {
      // طلبان متوازيان لنفس الطلبية: UNIQUE(invoice_number) منع التكرار.
      if (/duplicate key|23505/i.test(error.message || '')) {
        return json({ status: 'sending', message: 'الطلبية دخلت الطابور بالفعل.' }, 202);
      }
      return json({ error: 'تعذر إدخال الطلبية في الطابور.' }, 503);
    }
    existing = inserted;
  }

  const sentLines: SentLineForVerification[] = validation.lineBarcodes.map((line) => ({
    itemNumber: line.itemNumber,
    barcode: line.barcode,
    quantity: line.quantity,
    productName: line.productName,
  }));

  /** حالة «محتاجة مراجعة»: الإرسال انقطع بعد احتمال إنشاء الأوردر. */
  const markNeedsReview = async (errorCode: string, message: string) => {
    await finalizeQueue({
      status: 'needs_review',
      error_code: errorCode,
      last_error: message,
      processed_at: new Date().toISOString(),
    });
    await updateOrderState({ dynamics_status: 'needs_review', dynamics_error: message.slice(0, 500) });
    console.warn('[d365-push] needs review', { invoice_number: invoiceNumber, error_code: errorCode });
    return json(
      {
        status: 'needs_review',
        needs_review: true,
        invoice_number: invoiceNumber,
        sales_order: existing?.sales_order ?? null,
        order_total: existing?.order_total ?? null,
        lines: [],
        price_differences: null,
        errors: [message],
        error_code: errorCode,
      },
      200,
    );
  };

  // ── 7) الإرسال (بلا أي إعادة تلقائية) ──────────────────────────────────
  let parsed: D365FlowResponse;
  let priceComparison = null as ReturnType<typeof comparePrices> | null;

  {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FLOW_TIMEOUT_MS);
    let httpStatus = 0;
    let bodyText = '';

    try {
      const response = await fetch(flowUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
        signal: controller.signal,
      });
      httpStatus = response.status;
      bodyText = await response.text();
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      return await markNeedsReview(
        isTimeout ? 'TIMEOUT_AFTER_SEND' : 'NETWORK_ERROR_AFTER_SEND',
        isTimeout
          ? `انتهت مهلة الاتصال بالـflow بعد ${FLOW_TIMEOUT_MS / 1000} ثانية — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`
          : `انقطع الاتصال بالـflow — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`,
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (httpStatus < 200 || httpStatus >= 300) {
      const secretTokens = sentLines
        .map((line) => String(line.barcode ?? '').trim())
        .filter((token) => token.length >= 4);
      const cleanText = (raw: string) => {
        let out = String(raw ?? '').replace(/https?:\/\/\S+/gi, '[url]');
        for (const secret of secretTokens) {
          if (secret) out = out.split(secret).join('[***]');
        }
        return out.replace(/\s+/g, ' ').trim().slice(0, 280);
      };

      let parsedErrBody: any = null;
      try {
        parsedErrBody = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        parsedErrBody = null;
      }

      if (parsedErrBody && typeof parsedErrBody === 'object') {
        const structured = parseD365FlowResponse(parsedErrBody);
        if (
          (httpStatus === 400 || httpStatus === 422) &&
          structured.status === 'failed' &&
          !structured.salesOrder &&
          structured.errors.length > 0
        ) {
          const reason = cleanText(structured.errors.join(' | '));
          await finalizeQueue({
            status: 'failed',
            error_code: 'HEADER_CREATION_FAILED',
            last_error: reason,
            response: toSafeFlowResult(structured),
            processed_at: new Date().toISOString(),
          });
          await updateOrderState({ dynamics_status: 'failed', dynamics_error: reason });
          return json(
            {
              ...toSafeFlowResult(structured),
              status: 'failed',
              invoice_number: invoiceNumber,
              errors: [reason],
              code: 'HEADER_CREATION_FAILED',
              mock: mockMode,
            },
            200,
          );
        }
      }

      const rawErrDetail = parsedErrBody
        ? parseD365FlowResponse(parsedErrBody).errors.join(' | ') ||
          String((parsedErrBody as any)?.error?.message ?? (parsedErrBody as any)?.message ?? '')
        : bodyText;
      const sanitizedDetail = cleanText(rawErrDetail);
      const detailSuffix = sanitizedDetail ? ` (${sanitizedDetail})` : '';

      return await markNeedsReview(
        httpStatus === 429 || httpStatus === 408 ? 'FLOW_UNAVAILABLE' : 'GATEWAY_ERROR',
        `الـflow رجّع HTTP ${httpStatus}${detailSuffix} — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`,
      );
    }

    try {
      parsed = parseD365FlowResponse(bodyText ? JSON.parse(bodyText) : {});
    } catch {
      // رد غير JSON (صفحة HTML من بوابة، قطع في النص…) = مش مؤكد.
      return await markNeedsReview(
        'INVALID_RESPONSE',
        `رد الـflow غير قابل للقراءة — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`,
      );
    }

    if (parsed.status === 'unknown') {
      return await markNeedsReview(
        'INVALID_RESPONSE',
        `رد الـflow بلا حالة معروفة — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة رقم ${invoiceNumber} قبل أي إعادة إرسال.`,
      );
    }

    priceComparison = comparePrices(
      items.map((item: any, index: number) => ({
        itemNumber: lines[index]?.itemNumber || '',
        estimatedTotal: Number(item?.netTotal ?? item?.totalPrice ?? item?.totalBeforeTax ?? 0) || 0,
      })),
      parsed,
    );
  }

  // ── 8) التحقق (وصف كل سطر + باركود "0" + الأسعار) ─────────────────────
  const verification = verifyD365FlowResponse(sentLines, parsed);
  const safe = {
    ...toSafeFlowResult(parsed),
    description_mismatches: verification.descriptionMismatches,
    price_differences: priceComparison ?? null,
  };

  if (!verification.ok) {
    const message = verification.problems.join(' | ').slice(0, 1000) || 'التحقق من أمر البيع فشل.';
    const hasOrder = Boolean(parsed.salesOrder);

    if (hasOrder) {
      // فيه رقم SO: ممنوع أي إعادة إرسال — مراجعة يدوية.
      await finalizeQueue({
        status: 'needs_review',
        error_code: verification.zeroMismatch.length ? 'PRODUCT_MISMATCH' : 'VERIFICATION_FAILED',
        last_error: message,
        sales_order: parsed.salesOrder,
        order_total: parsed.orderTotal ?? null,
        response: safe,
        processed_at: new Date().toISOString(),
      });
      await updateOrderState({
        dynamics_status: 'needs_review',
        dynamics_order_no: parsed.salesOrder,
        dynamics_error: message.slice(0, 500),
      });
      return json(
        {
          ...safe,
          status: 'needs_review',
          needs_review: true,
          invoice_number: invoiceNumber,
          errors: verification.problems,
          code: verification.zeroMismatch.length ? 'PRODUCT_MISMATCH' : 'VERIFICATION_FAILED',
          mock: mockMode,
        },
        200,
      );
    }

    await finalizeQueue({
      status: 'failed',
      error_code: 'HEADER_CREATION_FAILED',
      last_error: message,
      response: safe,
      processed_at: new Date().toISOString(),
    });
    await updateOrderState({ dynamics_status: 'failed', dynamics_error: message.slice(0, 500) });
    return json(
      {
        ...safe,
        status: 'failed',
        invoice_number: invoiceNumber,
        errors: verification.problems,
        code: 'HEADER_CREATION_FAILED',
        mock: mockMode,
      },
      200,
    );
  }

  // ── 9) نجاح مؤكد ───────────────────────────────────────────────────────
  await finalizeQueue({
    status: 'sent',
    error_code: null,
    last_error: null,
    sales_order: parsed.salesOrder,
    order_total: parsed.orderTotal ?? null,
    response: safe,
    processed_at: new Date().toISOString(),
  });
  await updateOrderState({
    dynamics_status: 'sent',
    dynamics_order_no: parsed.salesOrder,
    dynamics_sent_at: new Date().toISOString(),
    dynamics_sent_by: callerRow?.name || 'الإدارة',
    dynamics_error: null,
  });
  await updateOrderPrices(parsed.orderTotal);
  await markD365Open();

  return json(
    {
      ...safe,
      status: 'sent',
      invoice_number: invoiceNumber,
      mock: mockMode,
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
