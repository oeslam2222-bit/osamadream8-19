import { describe, it, expect, vi, afterEach } from 'vitest';
import { isOutdatedVersionKey, isOtherUserScopedKey } from '../services/storageMaintenance';
import {
  idbDelete,
  idbSet,
  isStorageQuotaExceeded,
  resetStorageQuotaFlag,
  setQuotaReclaimer,
} from '../services/storageService';
import { STORAGE_KEYS } from '../context/appContextHelpers';

function installMockIndexedDb(options: { failPutWithQuota?: boolean }) {
  const store = new Map<string, unknown>();
  let putCalls = 0;

  const mockIndexedDB = {
    open: () => {
      const req: any = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction: (_name: string, _mode: string) => {
            const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null };
            const objStore = {
              put: (val: unknown, key: string) => {
                putCalls += 1;
                if (options.failPutWithQuota) {
                  tx.error = { name: 'QuotaExceededError', message: 'Quota exceeded' };
                  queueMicrotask(() => tx.onerror?.());
                  return {};
                }
                store.set(key, val);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
              delete: (key: string) => {
                store.delete(key);
                queueMicrotask(() => tx.oncomplete?.());
                return {};
              },
              getAllKeys: () => {
                const kReq: any = { result: [...store.keys()], onsuccess: null, onerror: null };
                queueMicrotask(() => kReq.onsuccess?.());
                return kReq;
              },
            };
            tx.objectStore = () => objStore;
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  vi.stubGlobal('indexedDB', mockIndexedDB);
  return { store, getPutCalls: () => putCalls };
}

describe('storageMaintenance — تنظيف المفاتيح القديمة ومستخدمين تانيين', () => {
  it('يكتشف مفاتيح الإصدارات القديمة ويحفظ الإصدار الحالي', () => {
    expect(isOutdatedVersionKey('dream_dist_customers_v8::u1::home')).toBe(true);
    expect(isOutdatedVersionKey(`${STORAGE_KEYS.CUSTOMERS}::u1::home`)).toBe(false);
    expect(isOutdatedVersionKey(STORAGE_KEYS.CART)).toBe(false);
  });

  it('يميز بيانات مستخدم تاني عن المستخدم الحالي بدون مسح المستخدم الحالي', () => {
    expect(isOtherUserScopedKey(`${STORAGE_KEYS.CUSTOMERS}::other-user::home`, 'me')).toBe(true);
    expect(isOtherUserScopedKey(`${STORAGE_KEYS.CUSTOMERS}::me::home`, 'me')).toBe(false);
    expect(isOtherUserScopedKey(`${STORAGE_KEYS.PRODUCTS}::home`, 'me')).toBe(false);
  });
});

describe('storageService — تفريغ السلة والحماية من QuotaExceededError', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setQuotaReclaimer(null);
    resetStorageQuotaFlag();
  });

  it('عند امتلاء المساحة: idbSet([]) يمسح المفتاح بـ idbDelete عشان السلة القديمة ما ترجعش', async () => {
    const { store } = installMockIndexedDb({ failPutWithQuota: true });
    store.set(STORAGE_KEYS.CART, [{ product: { id: 'p1' }, cartonCount: 1 }]);

    const ok = await idbSet(STORAGE_KEYS.CART, []);
    expect(ok).toBe(true);
    expect(store.has(STORAGE_KEYS.CART)).toBe(false);
    expect(isStorageQuotaExceeded()).toBe(true);
  });

  it('ينادي quotaReclaimer تلقائياً عند QuotaExceededError ويعيد الكتابة', async () => {
    let fail = true;
    const mockIndexedDB = {
      open: () => {
        const req: any = { result: null, onsuccess: null };
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            transaction: () => {
              const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null };
              tx.objectStore = () => ({
                put: () => {
                  if (fail) {
                    tx.error = { name: 'QuotaExceededError', message: 'Quota' };
                    queueMicrotask(() => tx.onerror?.());
                  } else {
                    queueMicrotask(() => tx.oncomplete?.());
                  }
                  return {};
                },
                delete: () => {
                  queueMicrotask(() => tx.oncomplete?.());
                  return {};
                },
              });
              return tx;
            },
          };
          req.onsuccess?.();
        });
        return req;
      },
    };
    vi.stubGlobal('indexedDB', mockIndexedDB);

    const reclaimFn = vi.fn(async () => {
      fail = false;
    });
    setQuotaReclaimer(reclaimFn);

    const ok = await idbSet('test_key', { a: 1 });
    expect(reclaimFn).toHaveBeenCalledTimes(1);
    expect(ok).toBe(true);
    expect(isStorageQuotaExceeded()).toBe(false);
  });

  it('idbDelete يمسح السلة بالكامل ويرجع true', async () => {
    const { store } = installMockIndexedDb({});
    store.set(STORAGE_KEYS.CART, [{ product: { id: 'p2' }, cartonCount: 2 }]);
    expect(await idbDelete(STORAGE_KEYS.CART)).toBe(true);
    expect(store.has(STORAGE_KEYS.CART)).toBe(false);
  });
});
