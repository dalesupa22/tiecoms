/** CH102 Comunicados: qué mostrar y cuándo (lógica pura, probada en announcement-logic.test.ts). */
import type { AnnouncementDTO } from '@tiecoms/contracts';

const KNOWN_SCENES = new Set(['christmas']);
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const live = (a: AnnouncementDTO, now = Date.now()) => new Date(a.startsAt).getTime() <= now && new Date(a.endsAt).getTime() > now;
export const showable = (a: AnnouncementDTO) => a.kind === 'html' ? !!a.frameUrl : !!a.scene && KNOWN_SCENES.has(a.scene);

/** Decide si toca mostrarlo según su frecuencia (y lo marca como visto). Exportado para las pruebas. */
export function dueAndMark(a: AnnouncementDTO, get: (k: string) => string | null = read, set: (k: string, v: string) => void = write, day = today()) {
  const key = `chaggu.ann.${a.id}.${a.revision}`;
  const seen = get(key);
  const due = a.frequency === 'every_open' || (a.frequency === 'once' ? !seen : seen !== day);
  if (due) set(key, a.frequency === 'once' ? '1' : day);
  return due;
}

/** Elige el primero que este cliente sabe mostrar (una escena desconocida es de una versión más nueva: se salta). */
export function pickAnnouncement(list: AnnouncementDTO[], now = Date.now()) {
  return list.filter((a) => live(a, now) && showable(a)).sort((a, b) => b.priority - a.priority)[0] ?? null;
}

