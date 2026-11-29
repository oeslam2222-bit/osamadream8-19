import { useRef } from 'react';

/** يرجّع نفس مرجع المصفوفة لو محتواها ما اتغيرش، لمنع إعادة حسابات ثقيلة مع كل مزامنة. */
export function useStableList<T>(list: T[] | undefined | null): T[] {
  const ref = useRef<{ sig: string; list: T[] } | null>(null);
  const arr = Array.isArray(list) ? list : [];
  let sig = String(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const it: any = arr[i];
    sig += '|' + (it?.id ?? i) + ':' + (it?.updatedAt ?? it?.updated_at ?? '');
  }
  if (ref.current && ref.current.sig === sig) return ref.current.list;
  ref.current = { sig, list: arr };
  return arr;
}
