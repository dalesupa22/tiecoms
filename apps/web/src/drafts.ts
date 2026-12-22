import { useSyncExternalStore } from 'react';

/**
 * Lo que dejaste a medio escribir en cada chat. Se guarda en este dispositivo (igual que antes) y ahora la lista lo
 * muestra como «Borrador: …», para que un mensaje empezado no se quede olvidado (CH125).
 */
const PREFIX = 'tiecoms:draft:';
export const draftKey = (conversationId: string) => `${PREFIX}${conversationId}`;

let all: ReadonlyMap<string, string> | null = null;
const listeners = new Set<() => void>();

function read(): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) { const text = localStorage.getItem(key)?.trim(); if (text) out.set(key.slice(PREFIX.length), text); }
    }
  } catch { /* sin almacenamiento: no hay borradores */ }
  return out;
}
const current = () => (all ??= read());

export function saveDraft(conversationId: string, text: string) {
  try { if (text) localStorage.setItem(draftKey(conversationId), text); else localStorage.removeItem(draftKey(conversationId)); } catch { /* lleno o bloqueado */ }
  const shown = text.trim(), before = current().get(conversationId) ?? '';
  if (shown === before) return;
  const next = new Map(current());
  if (shown) next.set(conversationId, shown); else next.delete(conversationId);
  all = next;
  listeners.forEach((l) => l());
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** El borrador de un chat, o ''. Solo se vuelve a pintar quien muestra ese chat. */
export const useDraftOf = (conversationId: string) => useSyncExternalStore(subscribe, () => current().get(conversationId) ?? '');

// ---------- Dejar un mensaje listo ----------
interface Prefill { id: string; text: string; mentions: { userId: string; label: string }[] }
let waiting: Prefill | null = null;
/** Deja un mensaje listo en la caja de ese chat, con sus menciones, para revisarlo y enviarlo. No se envía solo. */
export function prefill(id: string, text: string, mentions: Prefill['mentions'] = []) {
  waiting = { id, text, mentions };
  dispatchEvent(new Event('chaggu:prefill'));
}
export function takePrefill(id: string): Prefill | null {
  if (waiting?.id !== id) return null;
  const mine = waiting; waiting = null;
  return mine;
}

// Otra pestaña con la misma cuenta escribió o envió: se vuelve a leer.
if (typeof addEventListener === 'function') addEventListener('storage', (e) => { if (!e.key || e.key.startsWith(PREFIX)) { all = null; listeners.forEach((l) => l()); } });
