/**
 * صيانة مساحة التخزين على الجهاز (IndexedDB + Cache API).
 *
 * سبب QuotaExceededError في التطبيق:
 *  1. كاش الصور كان بيتملى بردود "opaque" (fetch بـ mode: 'no-cors'). كروم بيحسب
 *     كل رد opaque بحوالي 7MB من الـquota مهما كان حجم الصورة الحقيقي.
 *  2. نسخ كاملة من العملاء/الطلبيات/الزيارات/التارجت متخزنة لكل مستخدم دخل
 *     على نفس الجهاز ومحدش بيمسحها.
 *  3. مفاتيح بإصدارات قديمة (_v8 وغيرها) فاضلة بعد ما الإصدار اتغير.
 *
 * كل اللي بيتمسح هنا نسخة كاش من بيانات موجودة على السيرفر. الطابور الأوفلاين
 * والطلبيات المعلقة (PENDING_INVOICES / offline queue) عمرها ما بتتلمس.
 */
import { idbDelete, idbKeys } from './storageService';
import { IMAGE_CACHE_NAME } from './imageCacheService';
import { STORAGE_KEYS } from '../context/appContextHelpers';

const LEGACY_CACHE_NAMES = ['dream-tantawy-images-v1'];
const MAX_IMAGE_CACHE_ENTRIES = 400;

const USER_SCOPED_BASES = [
  STORAGE_KEYS.CUSTOMERS,
  STORAGE_KEYS.INVOICES,
  STORAGE_KEYS.VISITS,
  STORAGE_KEYS.TARGETS,
];

const PROTECTED_PREFIXES = [
  STORAGE_KEYS.PENDING_INVOICES,
  'dream_dist_offline_queue',
  STORAGE_KEYS.DELETED_INVOICE_IDS,
  STORAGE_KEYS.DELETED_VISIT_IDS,
  STORAGE_KEYS.CART,
];

const isProtected = (key: string) => PROTECTED_PREFIXES.some((p) => key.startsWith(p));

const VERSIONED = /^(.*)_v(\d+)$/;

function currentVersions(): Map<string, string> {
  const map = new Map<string, string>();
  for (const v of Object.values(STORAGE_KEYS)) {
    const m = VERSIONED.exec(v);
    if (m) map.set(m[1], v);
  }
  return map;
}

export function isOutdatedVersionKey(key: string, versions = currentVersions()): boolean {
  const head = key.split('::')[0];
  const m = VERSIONED.exec(head);
  if (!m) return false;
  const current = versions.get(m[1]);
  return !!current && current !== head;
}

export function isOtherUserScopedKey(key: string, currentUserId: string | null): boolean {
  const parts = key.split('::');
  if (parts.length !== 3) return false;
  if (!USER_SCOPED_BASES.includes(parts[0])) return false;
  return parts[1] !== (currentUserId || 'anon');
}

async function purgeImageCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  for (const name of LEGACY_CACHE_NAMES) {
    await caches.delete(name).catch(() => false);
  }
  if (!(await caches.has(IMAGE_CACHE_NAME).catch(() => false))) return;
  const cache = await caches.open(IMAGE_CACHE_NAME);
  const requests = await cache.keys();
  const kept: Request[] = [];
  for (const req of requests) {
    const res = await cache.match(req);
    if (!res || res.type === 'opaque' || res.status === 0) {
      await cache.delete(req);
    } else {
      kept.push(req);
    }
  }
  const overflow = kept.length - MAX_IMAGE_CACHE_ENTRIES;
  for (let i = 0; i < overflow; i++) await cache.delete(kept[i]);
}

async function purgeStaleWorkboxCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const names = await caches.keys().catch(() => [] as string[]);
  for (const name of names) {
    if (name.startsWith('workbox-precache')) continue;
    if (name === IMAGE_CACHE_NAME) continue;
    if (/workbox|runtime|api|supabase/i.test(name)) await caches.delete(name).catch(() => false);
  }
}

export interface MaintenanceOptions {
  currentUserId: string | null;
  aggressive?: boolean;
}

export async function runStorageMaintenance({ currentUserId, aggressive = false }: MaintenanceOptions): Promise<{ deletedKeys: string[] }> {
  const deletedKeys: string[] = [];
  const versions = currentVersions();
  for (const key of await idbKeys()) {
    if (isProtected(key)) continue;
    if (isOutdatedVersionKey(key, versions) || isOtherUserScopedKey(key, currentUserId)) {
      if (await idbDelete(key)) deletedKeys.push(key);
    }
  }
  await purgeImageCaches().catch((e) => console.warn('[storage] image cache purge failed', e));
  if (aggressive) await purgeStaleWorkboxCaches();
  if (deletedKeys.length) console.info('[storage] freed IndexedDB keys:', deletedKeys);
  return { deletedKeys };
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function logStorageEstimate(): Promise<void> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota) {
      const pct = ((e.usage || 0) / e.quota) * 100;
      console.info(`[storage] using ${((e.usage || 0) / 1e6).toFixed(1)}MB of ${(e.quota / 1e6).toFixed(0)}MB (${pct.toFixed(1)}%)`);
    }
  } catch {
    /* ignore */
  }
}
