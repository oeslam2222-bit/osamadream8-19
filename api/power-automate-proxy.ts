import type { IncomingMessage, ServerResponse } from 'node:http';

const ALLOWED_HOST_SUFFIXES = [
  '.logic.azure.com',
  '.powerplatform.com',
  '.flow.microsoft.com',
  '.azure-api.net',
  '.dynamics.com',
];

const PROXY_TIMEOUT_MS = 28000;
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15MB for base64 PDF + Excel payloads

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  // Reject bare IPv4 / IPv6 literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower) || lower.includes(':')) {
    return true;
  }
  return false;
}

export function validateMicrosoftWebhookUrl(rawUrl: unknown): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'الرابط المرسل فارغ.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { ok: false, reason: 'طول الرابط يتجاوز الحد المسموح.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'صيغة الرابط غير صالحة.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'يجب أن يبدأ الرابط ببروتوكول https://' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'الرابط يحتوي على بيانات اعتماد غير مسموحة.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isDisallowedHostname(host)) {
    return { ok: false, reason: 'عنوان الخادم غير مسموح.' };
  }

  if (host === 'make.powerautomate.com' || host === 'flow.microsoft.com') {
    return {
      ok: false,
      reason:
        'هذا رابط صفحة المتصفح في Power Automate وليس رابط HTTP POST URL. غيّر الـ Trigger إلى "When an HTTP request is received" وانسخ رابط الـ HTTP POST URL بعد الحفظ.',
    };
  }

  const isAllowed = ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!isAllowed) {
    return {
      ok: false,
      reason: 'النطاق غير مدعوم. مسموح فقط بروابط Microsoft Power Automate / Logic Apps / Dynamics.',
    };
  }

  return { ok: true, url: parsed };
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const json = JSON.stringify(data);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(json);
}

async function readRequestJson(req: IncomingMessage & { body?: unknown }): Promise<any> {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return JSON.parse(req.body);
  }

  const chunks: Buffer[] = [];
  let totalLength = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalLength += buf.length;
    if (totalLength > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export async function handlePowerAutomateProxy(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse
): Promise<void> {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  let body: any;
  try {
    body = await readRequestJson(req);
  } catch (err: any) {
    if (err?.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { ok: false, error: 'حجم البيانات المرسلة كبير جداً.' });
      return;
    }
    sendJson(res, 400, { ok: false, error: 'تعذر قراءة بيانات JSON المرسلة.' });
    return;
  }

  const validation = validateMicrosoftWebhookUrl(body?.url);
  if (validation.ok === false) {
    sendJson(res, 400, { ok: false, error: validation.reason });
    return;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  try {
    const upstream = await fetch(validation.url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
      },
      body: JSON.stringify(body?.payload ?? {}),
      redirect: 'manual',
      signal: controller.signal,
    });

    const rawText = await upstream.text().catch(() => '');
    let parsed: unknown = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    sendJson(res, 200, {
      ok: upstream.ok || upstream.status === 200 || upstream.status === 202,
      statusCode: upstream.status,
      contentType: upstream.headers.get('content-type') || '',
      body: rawText,
      parsed,
    });
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    sendJson(res, isTimeout ? 504 : 502, {
      ok: false,
      statusCode: isTimeout ? 504 : 502,
      error: isTimeout
        ? 'انتهت مهلة انتظار استجابة خادم مايكروسوفت Power Automate.'
        : 'تعذر الوصول إلى خادم مايكروسوفت Power Automate من السيرفر.',
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

export default async function handler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse
): Promise<void> {
  await handlePowerAutomateProxy(req, res);
}
