import { useSyncExternalStore } from 'react';

/** Lo que Grupos recuerda en este dispositivo (CH125): lo plegado, las tareas a la vista y la vista elegida. */
function store<T>(first: T, keep?: (v: T) => void) {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => { if (v === value) return; value = v; keep?.(v); listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}
type Store<T> = ReturnType<typeof store<T>>;
const useStore = <T>(st: Store<T>) => useSyncExternalStore(st.subscribe, st.get);
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, v: string) => { try { localStorage.setItem(key, v); } catch { /* sin almacenamiento */ } };

function keptSet(key: string) {
  let first = new Set<string>();
  try { first = new Set(JSON.parse(read(key) ?? '[]')); } catch { /* lo guardado no sirve */ }
  return store<ReadonlySet<string>>(first, (v) => write(key, JSON.stringify([...v])));
}
const flip = (st: Store<ReadonlySet<string>>, key: string) => { const n = new Set(st.get()); if (!n.delete(key)) n.add(key); st.set(n); };

/** Tarjetas plegadas, por la clave de su empresa o comunidad. `also:<clave>`: desplegados los que comparte con otras. */
const folds = keptSet('tiecoms:folded');
export const useFolds = () => useStore(folds);
export const toggleFold = (key: string) => flip(folds, key);
export const setFolds = (keys: Iterable<string>) => folds.set(new Set(keys));

// Tareas bajo cada grupo: contraídas por defecto; se recuerdan las que la persona abre.
const issuesOpen = keptSet('tiecoms:issuesOpen');
const toggleIssues = (id: string) => flip(issuesOpen, id);
/** Los chats con sus tareas a la vista. `toggle` es siempre la misma función: las filas no se vuelven a pintar por ella. */
export const useIssuesOpen = () => ({ open: useStore(issuesOpen), toggle: toggleIssues });

/** `list` son los recientes y `tree`, una tarjeta por empresa (los nombres con que ya estaba guardado). */
export type GroupsView = 'list' | 'tree';
const VIEW_KEY = 'chaggu:groupsView';
const view = store<GroupsView>(read(VIEW_KEY) === 'tree' ? 'tree' : 'list', (v) => write(VIEW_KEY, v));
export const useGroupsView = () => useStore(view);
export const setGroupsView = view.set;
