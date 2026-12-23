import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { MessageDTO } from '@tiecoms/contracts';
import { holding } from './leaving.ts';

/**
 * En qué grupos estoy escribiendo en anónimo (CH125). Se queda así hasta que yo lo cambie, también al recargar: lo peor
 * que puede pasar es creer que salgo con mi alias y que el mensaje salga con mi nombre. Por eso prenderlo en una pestaña
 * vale en todas y apagarlo no: en las demás sigo con el alias hasta que lo cambie ahí. En este dispositivo queda en cuáles
 * grupos lo prendí; nunca con qué alias ni qué escribí.
 */
const KEY = 'chaggu:anon-mode:';
const listeners = new Set<() => void>();
let account = '';
let on: ReadonlySet<string> = new Set();

function read(me: string): ReadonlySet<string> {
  try { const list: unknown = JSON.parse(localStorage.getItem(KEY + me) ?? '[]'); return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []); } catch { return new Set(); }
}
/** Cada cuenta lo suyo: quien entre después en este computador no hereda lo que prendió ni lo que empezó a escribir otra persona. Lo llama app-client.ts. */
export function anonModeOf(me: string | null) { account = me ?? ''; on = me ? read(me) : new Set(); drafts.clear(); outgoing.clear(); listeners.forEach((l) => l()); }

/** Borrados juntos quedan pegados en el historial del chat: mezclar mi nombre y un alias, o dos alias, dice que son la misma persona. */
export const tellsItIsMe = (mine: readonly Pick<MessageDTO, 'anon'>[]) => new Set(mine.map((m) => m.anon?.key ?? '')).size > 1;
export const writesAnon = (conversationId: string) => on.has(conversationId);
export function setWritesAnon(conversationId: string, yes: boolean) {
  if (yes === on.has(conversationId)) return;
  const change = (set: ReadonlySet<string>) => { const next = new Set(set); if (yes) next.add(conversationId); else next.delete(conversationId); return next; };
  on = change(on);
  // Otra pestaña pudo prenderlo en otro grupo: se guarda solo este cambio, para que allá no amanezca con mi nombre.
  const kept = change(read(account));
  try { if (kept.size) localStorage.setItem(KEY + account, JSON.stringify([...kept])); else localStorage.removeItem(KEY + account); } catch { /* sin almacenamiento: vale para esta visita */ }
  listeners.forEach((l) => l());
}
/** Trae lo que prendí en otra pestaña, y nunca lo que apagué allá. También se llama al abrir un chat: una pestaña dormida no se entera de nada. */
export function catchUpAnon() {
  const more = account ? [...read(account)].filter((id) => !on.has(id)) : [];
  if (!more.length) return;
  on = new Set([...on, ...more]);
  listeners.forEach((l) => l());
}
if (typeof addEventListener === 'function') for (const e of ['storage', 'focus', 'pageshow']) addEventListener(e, catchUpAnon);
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** En ese chat; o, si son varios (lo que se manda a varios a la vez), en alguno. */
export const useWritesAnon = (where: string | readonly string[]) => useSyncExternalStore(subscribe, () => [where].flat().some((id) => on.has(id)));

/**
 * Lo que dejé a medio escribir en anónimo, en un grupo (`key` es el chat) o comentando en una sala. Solo en memoria: guardado
 * en el dispositivo saldría en la lista como un «Borrador» mío y ahí ya no habría nada de anónimo.
 */
const drafts = new Map<string, string>();
export const anonDraft = (key: string) => drafts.get(key) ?? '';
export function keepAnonDraft(key: string, text: string) {
  if (text && account) { drafts.set(key, text); return; }
  drafts.delete(key);
  // Vaciar la caja cierra el intento que falló: si después escribo lo mismo, es otro mensaje.
  if (outgoing.get(key)?.busy === false) track(key, null);
}

// ---------- Lo que va saliendo ----------
/**
 * Lo último que mandé en anónimo en cada sitio, hasta que el servidor lo reciba: un mensaje, una publicación o un comentario.
 * Vive aquí, junto al borrador, y no en la caja: si me voy mientras sale y vuelvo, la caja nueva sabe que ya va en camino.
 */
export interface Outgoing { id: string; /** Qué lleva: el texto y, en una publicación, lo demás. */ what: string; text: string; quote: MessageDTO | null; busy: boolean; /** Por qué no salió. */ error: unknown }
const outgoing = new Map<string, Outgoing>();
// Nada de esto se guarda en el dispositivo: si la app se cierra ahora, se pierde.
holding.add(() => drafts.size > 0 || [...outgoing.values()].some((x) => x.busy));
const track = (key: string, x: Outgoing | null) => { if (x) outgoing.set(key, x); else outgoing.delete(key); listeners.forEach((l) => l()); };

/** Lo que queda en la caja cuando sale `sent`: nada, o lo que se siguió escribiendo después. */
export function unsent(now: string, sent: string): string {
  const said = sent.trim(), more = said && now.trimStart().startsWith(said) ? now.trimStart().slice(said.length) : null;
  return more === null || /^\S/.test(more) ? now : more.trimStart();
}
/**
 * Lo manda una sola vez. El mismo contenido lleva el mismo id y el servidor lo reconoce: volver a tocar «Enviar» porque se
 * perdió la respuesta no lo publica dos veces. Si ya va en camino, nada (null). Un «no» del servidor sí cierra ese intento.
 */
export async function sendOnce<T>(key: string, x: { what: string; text?: string; quote?: MessageDTO | null }, run: (id: string) => Promise<T>): Promise<T | null> {
  const before = outgoing.get(key), text = x.text ?? '';
  if (before?.busy) return null;
  const mine: Outgoing = { what: x.what, text, quote: x.quote ?? null, busy: true, error: null, id: before?.what === x.what ? before.id : globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` };
  // Mientras salía pudo entrar otra cuenta: lo de ella no se toca.
  const still = () => outgoing.get(key) === mine;
  track(key, mine);
  try {
    const r = await run(mine.id);
    if (still()) { const left = unsent(anonDraft(key), text); if (left !== anonDraft(key)) keepAnonDraft(key, left); track(key, null); }
    return r;
  } catch (error) {
    if (still()) track(key, { ...mine, busy: false, error, what: (error as { permanent?: boolean } | null)?.permanent ? '' : mine.what });
    throw error;
  }
}
/** Las cajas a la vista que dicen ahí mismo si algo no salió. Sin ninguna, lo dice un aviso (`told`). */
const telling = new Set<{ key: string }>();
export const told = (key: string) => [...telling].some((x) => x.key === key);
/** Cómo va ese envío. `accepted` corre cuando el servidor lo recibe, también en una caja que se abrió mientras salía. */
export function useOutgoing(key: string, accepted: (x: Outgoing) => void, tells = false): Outgoing | null {
  useEffect(() => { if (!tells) return; const me = { key }; telling.add(me); return () => { telling.delete(me); }; }, [key, tells]);
  const now = useSyncExternalStore(subscribe, () => outgoing.get(key) ?? null), last = useRef(now), run = useRef(accepted);
  run.current = accepted;
  useLayoutEffect(() => { const was = last.current; last.current = now; if (was?.busy && was.id !== now?.id) run.current(was); }, [now]);
  return now;
}
