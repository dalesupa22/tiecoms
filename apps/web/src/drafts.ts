import { useSyncExternalStore } from 'react';
import type { AskInput, MessageDTO } from '@tiecoms/contracts';

/**
 * Lo que dejaste a medio escribir en cada chat. Se guarda en este dispositivo (igual que antes) y ahora la lista lo
 * muestra como «Borrador: …», para que un mensaje empezado no se quede olvidado (CH125). Es de cada cuenta: quien entre
 * después en este computador no ve lo que otra persona dejó empezado en un chat que comparten.
 */
const PREFIX = 'tiecoms:draft:';
interface Prefill { id: string; text: string; mentions: { userId: string; label: string }[]; about?: MessageDTO }
let owner = '', waiting: Prefill | null = null;
const keyOf = (conversationId: string) => `${PREFIX}${owner}:${conversationId}`;

let all: ReadonlyMap<string, string> | null = null;
const listeners = new Set<() => void>();

/** Cambió la cuenta (o se cerró la sesión, con `null`). Lo llama app-client.ts. */
export function draftsOf(me: string | null) {
  owner = me ?? ''; all = null; waiting = null;
  if (me) try {
    // Los de antes no decían de quién eran: quedan a nombre de la cuenta que está abierta.
    for (const key of Object.keys(localStorage)) {
      const id = key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '';
      if (id && !id.includes(':')) { if (!localStorage.getItem(keyOf(id))) localStorage.setItem(keyOf(id), localStorage.getItem(key) ?? ''); localStorage.removeItem(key); }
    }
  } catch { /* sin almacenamiento: no hay borradores */ }
  listeners.forEach((l) => l());
}
/** De quién son los borradores ahora. Una caja que siguió abierta mientras entraba otra persona no puede guardarle lo suyo. */
export const draftAccount = () => owner;
/** Tal como quedó, con sus espacios, para seguir escribiendo. */
export function draftOf(conversationId: string): string { try { return (owner && localStorage.getItem(keyOf(conversationId))) || ''; } catch { return ''; } }

function read(): ReadonlyMap<string, string> {
  const out = new Map<string, string>(), mine = keyOf('');
  if (owner) try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(mine)) { const text = localStorage.getItem(key)?.trim(); if (text) out.set(key.slice(mine.length), text); }
    }
  } catch { /* sin almacenamiento: no hay borradores */ }
  return out;
}
const current = () => (all ??= read());

export function saveDraft(conversationId: string, text: string) {
  // Sin cuenta (la caja se cierra al salir) no hay de quién guardarlo.
  if (!owner) return;
  try { if (text) localStorage.setItem(keyOf(conversationId), text); else localStorage.removeItem(keyOf(conversationId)); } catch { /* lleno o bloqueado */ }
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

/** Dos textos en la misma caja: uno debajo del otro, sin tocar lo que ya tenía si el otro está vacío. */
export const joined = (first: string, then: string) => (!first.trim() ? then : !then.trim() ? first : `${first.trimEnd()}\n${then}`);

// ---------- Devolver lo que no salió ----------
/** Lo que vuelve a la caja: un envío programado que se deshizo o que no se pudo programar. */
export interface Unsent { text: string; mentions: Prefill['mentions']; quote: MessageDTO | null; ask: AskInput | null | undefined }
const boxes = new Set<(conversationId: string, x: Unsent) => boolean>();
/** Una caja a la vista. Dice si lo recibió: en anónimo no, porque iba a salir con mi nombre. */
export const onGiveBack = (take: (conversationId: string, x: Unsent) => boolean) => { boxes.add(take); return () => { boxes.delete(take); }; };
/** Va junto a lo que ya haya escrito en ese chat, nunca encima. Si su caja no está a la vista, queda de borrador (y contesta `false`). */
export function giveBack(conversationId: string, x: Unsent): boolean {
  if ([...boxes].some((take) => take(conversationId, x))) return true;
  saveDraft(conversationId, joined(x.text, draftOf(conversationId)));
  return false;
}

// ---------- Dejar un mensaje listo ----------
/** Deja un mensaje listo en la caja de ese chat, con sus menciones, para revisarlo y enviarlo. No se envía solo. `about`: sale citando ese mensaje y sin pedir otra respuesta. */
export function prefill(id: string, text: string, mentions: Prefill['mentions'] = [], about?: MessageDTO) {
  waiting = { id, text, mentions, about };
  dispatchEvent(new Event('chaggu:prefill'));
}
export function takePrefill(id: string): Prefill | null {
  if (waiting?.id !== id) return null;
  const mine = waiting; waiting = null;
  return mine;
}

// Otra pestaña con la misma cuenta escribió o envió: se vuelve a leer.
if (typeof addEventListener === 'function') addEventListener('storage', (e) => { if (!e.key || e.key.startsWith(PREFIX)) { all = null; listeners.forEach((l) => l()); } });
