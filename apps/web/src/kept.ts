import { useCallback, useSyncExternalStore } from 'react';
import { onOtherAccount } from './app-client.ts';

/**
 * Lo escrito en un formulario largo, que no se pierde al cambiar de pestaña o de pantalla (CH125): vive con la cuenta, no con el
 * componente. Una foto que termina de subir después también llega.
 */
const kept = new Map<string, unknown>(), listeners = new Set<() => void>(), tell = () => listeners.forEach((l) => l());
const listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
onOtherAccount(() => { if (kept.size) { kept.clear(); tell(); } });

export function useKept<T>(key: string, first: () => T): [T, (next: (was: T) => T) => T] {
  if (!kept.has(key)) kept.set(key, first());
  const now = useSyncExternalStore(listen, () => kept.get(key) as T);
  const put = useCallback((next: (was: T) => T) => {
    const was = kept.get(key) as T | undefined;
    // Ya entró otra cuenta: lo que venía en camino no es suyo.
    if (was === undefined) return was as T;
    const value = next(was);
    if (value !== was) { kept.set(key, value); tell(); }
    return value;
  }, [key]);
  return [now, put];
}
