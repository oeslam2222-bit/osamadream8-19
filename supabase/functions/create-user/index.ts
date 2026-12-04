// =============================================================================
//  Edge Function: create-user
// =============================================================================
//  تنشئ مستخدم كامل: حساب Supabase Auth + صف في public.users، في طلب واحد.
//  الـservice_role key يفضل على السيرفر (SUPABASE_SERVICE_ROLE_KEY).
//  تتحقق إن المتصل admin/developer قبل أي إنشاء.
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    // 1) تحقق من جلسة المتصل عبر الـtoken المرسل
    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'missing token' }, 401);

    const caller = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: { user: callerAuth }, error: authErr } = await caller.auth.getUser(token);
    if (authErr || !callerAuth) return json({ error: 'invalid session' }, 401);

    // 2) صلاحية المتصل: admin أو developer فقط
    const admin = createClient(url, serviceKey);
    const { data: callerRow } = await admin
      .from('users')
      .select('role')
      .eq('auth_user_id', callerAuth.id)
      .maybeSingle();
    if (!callerRow || !['admin', 'developer'].includes(callerRow.role)) {
      return json({ error: 'forbidden: admin/developer only' }, 403);
    }

    // 3) قراءة بيانات المستخدم الجديد
    const body = await req.json();
    const { name, username, email, phone, branchName, role, sector, supervisorId, password } = body;
    if (!name || !username || !email || !password) {
      return json({ error: 'name, username, email, password are required' }, 400);
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanUsername = String(username).trim().toLowerCase();

    // 4) منع التكرار
    const { data: dup } = await admin.from('users').select('id')
      .or(`email.eq.${cleanEmail},username.eq.${cleanUsername}`).limit(1);
    if (dup && dup.length) return json({ error: 'user already exists' }, 409);

    // 5) إنشاء حساب Auth
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: cleanEmail,
      password: String(password),
      email_confirm: true,
      user_metadata: { name, role: role || 'sales_rep', sector: sector || 'home' },
    });
    if (createErr) return json({ error: createErr.message }, 400);

    // 6) إنشاء صف users مرتبط
    const id = `u-${crypto.randomUUID()}`;
    const { error: insertErr } = await admin.from('users').insert({
      id,
      name: String(name).trim(),
      username: cleanUsername,
      email: cleanEmail,
      auth_user_id: created.user.id,
      auth_email: cleanEmail,
      phone: phone || null,
      branch_name: branchName || 'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
      role: role || 'sales_rep',
      sector: sector || 'home',
      supervisor_id: supervisorId || null,
      is_active: true,
      approval_status: 'active',
      created_at: new Date().toISOString(),
    });
    if (insertErr) {
      // تراجع: احذف حساب Auth لو فشل إدراج الصف
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: 'users insert failed: ' + insertErr.message }, 500);
    }

    return json({ ok: true, id, email: cleanEmail, username: cleanUsername });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
