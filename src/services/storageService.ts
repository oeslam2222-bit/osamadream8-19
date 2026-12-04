// Robust, high-capacity client storage using IndexedDB with fallback to safe localStorage

const DB_NAME = 'DreamDistributionDB';
const DB_VERSION = 1;
const STORE_NAME = 'app_state_store';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      return reject(new Error('IndexedDB not supported'));
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbGetStrict<T>(key: string): Promise<T | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    let result: T | undefined;

    req.onsuccess = () => {
      result = req.result as T | undefined;
    };
    req.onerror = () => reject(req.error || new Error(`IndexedDB read failed for "${key}"`));
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error(`IndexedDB transaction failed for "${key}"`));
    tx.onabort = () => reject(tx.error || new Error(`IndexedDB transaction aborted for "${key}"`));
  });
}

export async function idbGet<T>(key: string): Promise<T | null> {
  try {
    return (await idbGetStrict<T>(key)) ?? null;
  } catch {
    return null;
  }
}

let _idbQuotaExceeded = false;
// Circuit breaker: after a quota failure, skip big writes for a while.
// store.put() structured-clones the whole value on the main thread BEFORE the
// quota error appears, so retrying a 5MB write on every load froze the page.
let _idbQuotaTrippedAt = 0;
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000;
const SMALL_WRITE_CHARS = 20000;
function tripQuota(): void { _idbQuotaExceeded = true; _idbQuotaTrippedAt = Date.now(); }
function quotaCooling(): boolean {
  return _idbQuotaExceeded && Date.now() - _idbQuotaTrippedAt < QUOTA_COOLDOWN_MS;
}
function isBigValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 200;
  if (value && typeof value === 'object') return Object.keys(value as object).length > 200;
  if (typeof value === 'string') return value.length > SMALL_WRITE_CHARS;
  return false;
}
export function isStorageQuotaExceeded(): boolean { return _idbQuotaExceeded; }
export function resetStorageQuotaFlag(): void { _idbQuotaExceeded = false; _idbQuotaTrippedAt = 0; }

export async function idbSet<T>(key: string, value: T): Promise<boolean> {
  if (quotaCooling() && isBigValue(value)) return false;
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => {
        const err = tx.error;
        if (err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''))) {
          tripQuota();
          console.warn('[storage] IndexedDB quota exceeded while writing', key);
        }
        resolve(false);
      };
      tx.onabort = () => {
        const err = tx.error;
        if (err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''))) {
          tripQuota();
          console.warn('[storage] IndexedDB quota exceeded (abort) while writing', key);
        }
        resolve(false);
      };
    });
  } catch (err: any) {
    if (err && (err?.name === 'QuotaExceededError' || /quota/i.test(err?.message || ''))) {
      tripQuota();
      console.warn('[storage] IndexedDB quota exceeded while opening/writing', key);
    }
    return false;
  }
}

export async function idbDelete(key: string): Promise<boolean> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function idbClear(): Promise<boolean> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

interface PendingIdbWrite {
  timer: ReturnType<typeof setTimeout> | undefined;
  cancel: () => void;
}

const pendingIdbWrites = new Map<string, PendingIdbWrite>();

/**
 * Debounced IndexedDB write. Batches rapid state changes (keystrokes, filters,
 * re-renders) into a single write after the data settles. Without this, a
 * 5000-row customer table (~5MB) was written to IDB on every keystroke,
 * blocking the main thread and making the app feel sluggish.
 *
 * مهم: الإلغاء بيشتغل حتى **بعد ما الـtimer يشوف** (في فترة الـidle callback):
 * الكتابة القديمة كانت بتكتب فوق الأحدث لو لغيتها بعد ما الـtimer اشتعل.
 */
export function debouncedIdbSet<T>(key: string, value: T, delay = 1800): () => void {
  pendingIdbWrites.get(key)?.cancel();

  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const entry: PendingIdbWrite = {
    get timer() {
      return timer;
    },
    set timer(v) {
      timer = v;
    },
    cancel: () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (pendingIdbWrites.get(key) === entry) pendingIdbWrites.delete(key);
    },
  };

  const runWrite = () => {
    if (cancelled) return;
    const execute = () => {
      if (cancelled) return;
      if (pendingIdbWrites.get(key) === entry) pendingIdbWrites.delete(key);
      idbSet(key, value).catch(() => {});
    };
    if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
      (window as any).requestIdleCallback(execute, { timeout: 2500 });
    } else {
      execute();
    }
  };

  timer = setTimeout(runWrite, delay);
  pendingIdbWrites.set(key, entry);

  return () => entry.cancel();
}

/**
 * يلغي فورًا أي كتابة معلّقة للمفتاح — سواء الـtimer لسه شغال أو الـidle
 * callback مستني. بيستخدم في مسح السلة: التفريغ لازم يوصل التخزين فورًا
 * وإلا الكتابة القديمة (أو غياب الكتابة) كان بيرجّع السلة في الجلسة الجاية.
 */
export function cancelPendingIdbWrite(key: string): void {
  pendingIdbWrites.get(key)?.cancel();
}

/**
 * Safely writes to localStorage with quota protection and auto-cleanup.
 * Large collections (products, invoices, customers) are stored in IndexedDB.
 */
export function safeLocalStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err: any) {
    // LocalStorage quota exceeded (typical 5MB limit).
    // The data is safely persisted in IndexedDB, so we clean up the failed large key from localStorage.
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}
