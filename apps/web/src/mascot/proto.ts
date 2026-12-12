/**
 * CH097 · Prototipo «avatar animado»: tres conceptos para ver a gg como personaje dentro de los chats.
 * Solo interfaz: nada de aquí llama al servidor. El concepto se elige en el panel del arnés (o con
 * localStorage chaggu.proto.mascot = a | b | c | d); apagado, la app queda exactamente como estaba.
 */
import { useSyncExternalStore } from 'react';

export type MascotConcept = 'off' | 'a' | 'b' | 'c' | 'd';

const KEY = 'chaggu.proto.mascot';
const read = (): MascotConcept => {
  try { const v = localStorage.getItem(KEY); return v === 'a' || v === 'b' || v === 'c' || v === 'd' ? v : 'off'; } catch { return 'off'; }
};

let concept: MascotConcept = read();
/** Sube al elegir concepto o con «Repetir»: cada concepto vuelve a empezar su demostración. */
let run = 0;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function setMascotConcept(c: MascotConcept) {
  concept = c; run++;
  try { if (c === 'off') localStorage.removeItem(KEY); else localStorage.setItem(KEY, c); } catch { /* sin almacenamiento: vale solo en esta pestaña */ }
  notify();
}
export function replayMascot() { run++; notify(); }
export const mascotConcept = () => concept;
export const useMascotConcept = () => useSyncExternalStore(subscribe, () => concept);
export const useMascotRun = () => useSyncExternalStore(subscribe, () => run);

/**
 * Lo que el prototipo necesita que «pase» en los datos lo pide por aquí y lo resuelve quien tenga
 * los datos (hoy, el arnés): la interfaz del personaje no escribe en el estado del cliente.
 */
export type MascotEvent =
  | { type: 'gg-say'; convId: string; text: string }
  | { type: 'simulate-incoming'; convId: string | null };

const listeners = new Set<(e: MascotEvent) => void>();
export const onMascotEvent = (f: (e: MascotEvent) => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** Devuelve si alguien lo atendió (sin arnés nadie escucha y el personaje se queda con lo suyo en pantalla). */
export const emitMascotEvent = (e: MascotEvent) => { listeners.forEach((f) => f(e)); return listeners.size > 0; };
