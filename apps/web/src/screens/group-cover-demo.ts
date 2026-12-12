/**
 * Portada del grupo (CH098, prototipo de diseño). Datos fijos del kickoff ISO 27001 para comparar tres diseños
 * sin backend: solo existe en desarrollo y solo en el grupo de ejemplo del arnés (/c/iso27001).
 * El diseño se elige con el modo de Vite (--mode portada-1|2|3) o con ?portada=1|2|3.
 */
import { useSyncExternalStore } from 'react';

/** 4 = «Acta viva»: el resumen vive dentro del chat (tarjeta en la conversación + barra fija + hoja), sin taparlo. */
export type CoverVariant = 1 | 2 | 3 | 4;
export const COVER_CONV_ID = 'iso27001';

const env = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
// Se lee al cargar el módulo: el arnés reescribe la URL después y la consulta se pierde.
const asked = new URLSearchParams(location.search).get('portada') ?? /^portada-(\d)$/.exec(env?.MODE ?? '')?.[1] ?? '1';
export const COVER_VARIANT: CoverVariant = asked === '2' ? 2 : asked === '3' ? 3 : asked === '4' ? 4 : 1;
/** El mensaje del arnés que es el acta (variante 4). */
export const ACTA_MSG_ID = 'iso27001-m2';
export const COVER_ENABLED = env?.DEV === true;

export type CoverOrg = { id: string; name: string; bg: string; fg: string; dot: string };
export const ORGS: CoverOrg[] = [
  { id: 'xertify', name: 'Xertify', bg: 'var(--gc-0-bg)', fg: 'var(--gc-0-fg)', dot: 'var(--pc-0)' },
  { id: 'kiggu', name: 'Kiggu', bg: 'var(--gc-5-bg)', fg: 'var(--gc-5-fg)', dot: '#c9781a' },
  { id: 'cloudseguro', name: 'Cloudseguro', bg: 'var(--gc-3-bg)', fg: 'var(--gc-3-fg)', dot: 'var(--pc-3)' },
];
export const orgOf = (id: string | null | undefined) => ORGS.find((o) => o.id === id) ?? null;

export type CoverPerson = { id: string; name: string; orgId: string; role: string | null };
export const PEOPLE: CoverPerson[] = [
  { id: 'harold', name: 'Harold Huertas', orgId: 'xertify', role: 'Líder' },
  { id: 'fidel', name: 'Fidel Ramírez', orgId: 'xertify', role: 'Tecnología' },
  { id: 'felipe', name: 'Felipe Arenas', orgId: 'xertify', role: 'Operaciones' },
  { id: 'danny', name: 'Danny Suárez', orgId: 'xertify', role: null },
  { id: 'lorena', name: 'Lorena Huertas', orgId: 'xertify', role: null },
  { id: 'juansebastian', name: 'Juan Sebastián González', orgId: 'kiggu', role: 'Comercial' },
  { id: 'juana', name: 'Juana Carrillo', orgId: 'kiggu', role: 'Proyecto y seguimiento' },
  { id: 'santiago', name: 'Santiago Naranjo', orgId: 'cloudseguro', role: 'Líder del proceso' },
  { id: 'german', name: 'Germán Realpe', orgId: 'cloudseguro', role: null },
  { id: 'mafe', name: 'María Fernanda Laverde', orgId: 'cloudseguro', role: null },
];
export const ROLE_OPTIONS = ['Líder', 'Tecnología', 'Operaciones', 'Seguimiento', 'Comercial', 'Apoyo'];

export type CoverTask = {
  id: string; title: string; note?: string; due?: string;
  /** Empresa que tiene la pelota; null = nadie. */
  orgId: string | null; ownerId: string | null;
  withOrgId?: string; waitingOrgId?: string; dependsOn?: string; done: boolean;
};
const TASKS: CoverTask[] = [
  { id: 't1', title: 'Enviar a Los Andes el cronograma y la matriz con fechas', due: 'Mié 2 dic', orgId: null, ownerId: null, done: false },
  { id: 't2', title: 'Crear la carpeta de Drive y compartirla con Juana', due: 'Esta semana', orgId: 'xertify', ownerId: null, done: false },
  { id: 't3', title: 'Subir la documentación existente', note: 'Procesos, brochure, políticas y lo del año pasado.', orgId: 'xertify', ownerId: 'harold', done: false },
  { id: 't4', title: 'Revisar la documentación', due: 'Esta semana', orgId: 'cloudseguro', ownerId: null, dependsOn: 't3', done: false },
  { id: 't5', title: 'Enviar a Santiago los correos para crear los usuarios', note: 'Ya está el de Juana. Falta el de Xertify.', orgId: 'kiggu', ownerId: null, waitingOrgId: 'xertify', done: false },
  { id: 't6', title: 'Invitar a la sesión DOFA a los líderes de proceso, Fidel y Lorena', orgId: 'kiggu', ownerId: 'juana', done: false },
  { id: 't7', title: 'Definir la herramienta para documentar procesos', note: 'Se recomienda Notion o Figma.', orgId: null, ownerId: null, done: false },
  { id: 't8', title: 'Ponerse al día en seguridad con CertiFlow', orgId: 'xertify', ownerId: null, withOrgId: 'kiggu', done: false },
];

export const PHASES: { title: string; note?: string }[] = [
  { title: 'Alcance y DOFA', note: 'Sesión el jue 10 dic, 2:30 a 5:00 p. m.' },
  { title: 'Documentación', note: 'Procesos: Xertify. Seguridad, políticas y procedimientos: Cloudseguro.' },
  { title: 'Auditoría' },
  { title: 'Visita del ente certificador', note: 'Hacia el 15 de febrero.' },
];
/** `pub`: lo que el grupo deja ver en la página de avance que se comparte hacia afuera. */
export const DATES: { when: string; what: string; pub: boolean }[] = [
  { when: 'Mié 2 dic', what: 'Cronograma a Los Andes', pub: false },
  { when: 'Jue 10 dic', what: 'Sesión de alcance y DOFA', pub: true },
  { when: '28 dic a 8 ene', what: 'Vacaciones Xertify. Cloudseguro sigue con la documentación.', pub: false },
  { when: 'Enero', what: 'Pentesting de caja negra con Kiggu', pub: true },
  { when: 'Hacia el 15 feb', what: 'Visita del ente certificador', pub: true },
  { when: '1.ª semana de marzo', what: 'Certificación', pub: true },
];
export const COVER = {
  goal: 'Certificación ISO 27001 en la primera semana de marzo',
  scope: 'Cubre Xertify, CertiFlow y los productos futuros. Sirve para Los Andes y para todos los clientes.',
  kickoff: 'Kickoff · 1 dic 2026',
  keeper: 'Juana Carrillo',
  outside: 'Xertify trabaja con Kiggu y Cloudseguro en la preparación y tendrá la certificación ISO 27001 en marzo.',
  nextSession: { when: 'Jue 10 dic, 2:30 p. m.', what: 'Alcance y DOFA, hasta las 5:00 p. m.' },
};
const DAY = 86_400_000;
export const daysTo = (y: number, m: number, d: number) => Math.max(0, Math.ceil((new Date(y, m - 1, d).getTime() - Date.now()) / DAY));

/** Lo que el acta va dejando en el chat (variante 4): «Danny tomó…», «Harold marcó listo…». */
export type CoverLog = { id: number; who: string; text: string; at: number; icon: string };
export type CoverState = { roles: Record<string, string | null>; tasks: CoverTask[]; going: boolean; log: CoverLog[] };
let state: CoverState = { roles: Object.fromEntries(PEOPLE.map((p) => [p.id, p.role])), tasks: TASKS, going: false, log: [] };
const subs = new Set<() => void>();
const set = (next: Partial<CoverState>) => { state = { ...state, ...next }; subs.forEach((f) => f()); };
const patchTask = (id: string, patch: Partial<CoverTask>) => set({ tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) });

export const coverActions = {
  setRole: (personId: string, role: string | null) => set({ roles: { ...state.roles, [personId]: role } }),
  toggleDone: (id: string) => patchTask(id, { done: !state.tasks.find((t) => t.id === id)?.done }),
  take: (id: string, personId: string) => patchTask(id, { ownerId: personId, orgId: PEOPLE.find((p) => p.id === personId)?.orgId ?? null }),
  pass: (id: string, orgId: string, ownerId: string | null) => patchTask(id, { orgId, ownerId, waitingOrgId: undefined }),
  /** La empresa que se esperaba ya hizo su parte: el pendiente sigue, pero ya no espera a nadie. */
  unwait: (id: string) => patchTask(id, { waitingOrgId: undefined }),
  setGoing: (going: boolean) => set({ going }),
  log: (who: string, text: string, icon = '✓') => set({ log: [...state.log, { id: state.log.length + 1, who, text, at: Date.now(), icon }] }),
};
export const useCoverState = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
