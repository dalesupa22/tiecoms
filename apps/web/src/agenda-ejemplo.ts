import type { BootstrapDTO, CalendarEventDTO, ConversationDTO, EventCommentDTO, IssueDTO, Rsvp } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { poner } from './gg-ejemplo.ts';

/**
 * SOLO para el arnés: reuniones, tareas, roles y participantes de ejemplo que se pueden cambiar de verdad mientras la página
 * esté abierta. Nada de esto se importa desde la app: allá responde el servidor.
 */
type Json = Record<string, any>;
const MIN = 60_000, D = 86_400_000;
const at = (h: number, m = 0, day = 0) => { const x = new Date(); x.setDate(x.getDate() + day); x.setHours(h, m, 0, 0); return x.getTime(); };
const cerca = (min: number) => Math.round((Date.now() + min * MIN) / (5 * MIN)) * 5 * MIN;
const fecha = (n: number) => { const x = new Date(Date.now() + n * D); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const uid = () => Math.random().toString(36).slice(2, 10);
const now = () => new Date().toISOString();
const st = () => client.getState() as any;
const set = (x: Json) => (client as any).set(x);
/** Cuántos días faltan para ese día de la semana (0 = domingo), sin contar hoy. */
const hasta = (dow: number) => ((dow - new Date().getDay() + 7) % 7) || 7;

/** «danny:yes mateo:maybe ana» → invitados con su respuesta. */
const van = (x: string) => x.split(' ').map((y) => { const [userId, r] = y.split(':'); return { userId: userId!, rsvp: (r ?? 'pending') as Rsvp }; });
const MEET = 'https://meet.google.com/abc-defg-hij';
type Fila = [id: string, conv: string, titulo: string, inicio: number, minutos: number, organiza: string, invitados: string, lugar?: string | null, extra?: Partial<CalendarEventDTO>];

export function reunionesDeEjemplo(): Record<string, CalendarEventDTO> {
  const filas: Fila[] = [
    ['ev-daily', 'dev', 'Daily de desarrollo', cerca(-10), 30, 'julian', 'danny:yes julian:yes sara:yes laura:maybe lorena', MEET],
    ['ev-prep', 'kiggu-audit', 'Preparar la auditoría ISO 27001', cerca(35), 45, 'monica', 'danny monica:yes felipe:yes', MEET, { description: 'Repasamos la matriz de riesgos y quién muestra cada evidencia.', commentCount: 2 }],
    ['ev-firmas', 'dev', 'Revisión de firmas', at(9), 30, 'danny', 'danny:yes julian:yes', MEET],
    ['ev-recarga', 'andes-soporte', 'Recarga de créditos UniAndes', at(9, 0, 1), 30, 'lorena', 'danny lorena:yes james:yes tomas:maybe', MEET],
    ['ev-1a1', 'dm-lorena', '1 a 1 con Lorena', at(10, 0, 1), 30, 'danny', 'danny:yes lorena:yes', 'Café del primer piso'],
    ['ev-audit', 'kiggu-audit', 'Auditoría ISO 27001 · etapa 1', at(8, 0, 2), 240, 'monica', 'danny:yes monica:yes felipe:yes laura', 'Oficina Kiggu, piso 4'],
    ['ev-contrato', 'valle-contrato', 'Cláusula de confidencialidad', at(10, 30, 2), 45, 'paola', 'danny paola:yes andres:no', MEET],
    ['ev-portada', 'marketing', 'Aprobar la portada de enero', at(14, 0, 2), 30, 'sara', 'danny:maybe sara:yes', null],
    ['ev-demo', 'banco-piloto', 'Demo del piloto con el banco', at(11, 0, 3), 60, 'camila', 'danny camila:yes julian:yes', MEET, { description: 'Emisión en vivo de 20 certificados y revisión del PDF.' }],
    ['ev-comite', 'multi-comite', 'Comité', at(16, 0, hasta(4)), 60, 'sara', 'danny:yes sara:yes julian:maybe lorena:yes', 'Sala grande'],
    ['ev-cafe', 'producto', 'Café con el equipo', at(17, 0, 1), 30, 'sara', 'danny:yes sara:yes laura:yes', null, { cancelledAt: now() }],
    ['ev-navidad', 'rrhh', 'Navidad: no hay oficina', at(0, 0, Math.max(1, 25 - new Date().getDate())), 24 * 60, 'lorena', 'danny:yes lorena:yes julian:yes sara:yes laura:yes', null],
    ['ev-plan', 'producto', 'Planear enero', at(9, 30, hasta(1) + 7), 90, 'danny', 'danny:yes sara julian laura:yes', MEET],
    ['ev-ventas', 'ventas', 'Propuesta para la clínica', at(15, 0, hasta(1)), 45, 'sara', 'danny:yes sara:yes', MEET],
    // Ya pasaron.
    ['ev-p1', 'dev', 'Daily de desarrollo', at(9, 0, -1), 30, 'julian', 'danny:yes julian:yes sara:yes laura:yes', MEET],
    ['ev-p2', 'dm-lorena', '1 a 1 con Lorena', at(10, 0, -6), 30, 'danny', 'danny:yes lorena:yes', null],
    ['ev-p3', 'kiggu-audit', 'Kick-off de la auditoría', at(8, 0, -8), 60, 'monica', 'danny:yes monica:yes felipe:yes', MEET],
    ['ev-p4', 'general', 'Revisión semanal con Estudio Norte', at(10, 0, -7), 60, 'danny', 'danny:yes mateo:yes ana:yes laura:yes', MEET],
  ];
  return Object.fromEntries(filas.map(([id, conversationId, title, startsAt, min, organizerId, inv, location = null, extra]) => [id, {
    id, workspaceId: null, conversationId, originMessageId: null, title, description: null, location, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(startsAt + min * MIN).toISOString(),
    timezone: 'America/Bogota', organizerId, invitees: van(inv), cancelledAt: null, updatedAt: now(), ...extra,
  } as unknown as CalendarEventDTO]));
}

export function tareasDeEjemplo(base: IssueDTO): Record<string, IssueDTO> {
  const filas: [id: string, conv: string, titulo: string, quien: string, creo: string, vence: number | null, estado?: IssueDTO['status']][] = [
    ['t-pr', 'dev', 'Revisar el PR de firmas', 'danny', 'julian', 0, 'open'],
    ['t-job', 'dev', 'Apagar el job de las 10:00', 'julian', 'danny', 2, 'in_progress'],
    ['t-bocetos', 'producto', 'Bocetos de la nueva bandeja', 'sara', 'danny', 3, 'in_progress'],
    ['t-portada', 'marketing', 'Aprobar la portada de enero', 'danny', 'sara', 1, 'open'],
    ['t-recarga', 'andes-soporte', 'Aplicar la recarga de créditos', 'lorena', 'danny', -1, 'open'],
    ['t-lista', 'andes-soporte', 'Mandar la lista de graduandos', 'james', 'lorena', 2, 'waiting'],
    ['t-riesgos', 'kiggu-audit', 'Llevar la matriz de riesgos', 'danny', 'monica', 1, 'in_progress'],
    ['t-aws', 'kiggu-audit', 'Usuarios de solo lectura en AWS', 'felipe', 'danny', 4, 'open'],
    ['t-nda', 'valle-contrato', 'Cláusula de confidencialidad', 'paola', 'danny', 1, 'open'],
    ['t-compras', 'valle-contrato', 'Aprobación de compras', 'andres', 'paola', null, 'waiting'],
    ['t-pdf', 'banco-hilo', 'Corregir el banner del PDF', 'julian', 'camila', 1, 'open'],
    ['t-reporte', 'dm-lorena', 'Leer el reporte de la mañana', 'danny', 'lorena', 0, 'open'],
  ];
  return Object.fromEntries(filas.map(([id, conversationId, title, ownerId, createdBy, vence, status = 'open']) => [id, { ...base, id, conversationId, workspaceId: null, title, ownerId, assigneeIds: [ownerId], createdBy, requestedBy: createdBy, status,
    dueDate: vence == null ? null : fecha(vence), parentIssueId: null, originMessageId: null, originMessageSeq: null, visibility: 'all', viewerIds: [], closedAt: null, commentCount: 0 } as unknown as IssueDTO]));
}

export const ROLES: Record<string, Record<string, string>> = {
  general: { laura: 'Pruebas y soporte', mateo: 'Dirige el proyecto', ana: 'Diseña la plantilla' },
  dev: { julian: 'Backend', sara: 'Diseño de producto', lorena: 'Operaciones' },
  'andes-soporte': { james: 'Coordina la plataforma', tomas: 'Registro académico', lorena: 'Atiende a los estudiantes' },
  'kiggu-audit': { monica: 'Auditora líder', felipe: 'Infraestructura AWS' },
  'banco-piloto': { camila: 'Dueña del piloto' },
  'valle-contrato': { paola: 'Revisa el contrato', andres: 'Aprueba compras' },
  marketing: { sara: 'Portadas y redes', danny: 'Aprueba lo que sale' },
  m50: { julian: 'Backend', sara: 'Diseño de producto' }, m200: { julian: 'Backend', sara: 'Diseño de producto' }, m500: { julian: 'Backend', sara: 'Diseño de producto' },
};
/** Rol, quién creó el grupo y quién lo administra. */
export const conRoles = (c: ConversationDTO): ConversationDTO => (c.kind === 'direct' ? c : { ...c, memberTags: ROLES[c.id] ?? {}, createdBy: c.createdBy ?? 'danny', adminIds: c.adminIds?.length ? c.adminIds : ['danny', c.memberIds.find((x) => x !== 'danny')].filter(Boolean) } as ConversationDTO);

export function vidaDeEjemplo() {
  const comentarios: Record<string, EventCommentDTO[]> = {};
  const c = (eventId: string, authorId: string, body: string, ago: number) => { (comentarios[eventId] ??= []).push({ id: uid(), eventId, authorId, body, createdAt: new Date(Date.now() - ago).toISOString() } as unknown as EventCommentDTO); };
  c('ev-prep', 'felipe', 'Ya creé los usuarios de solo lectura.', 50 * MIN); c('ev-prep', 'monica', 'Perfecto. Traigan la matriz actualizada.', 20 * MIN);
  const conv = (id: string) => (st().data as BootstrapDTO).conversations.find((x) => x.id === id);
  const cambiar = (id: string, f: (c: any) => any) => { const s = st(); set({ data: { ...s.data, conversations: s.data.conversations.map((x: any) => (x.id === id ? { ...x, ...f(x) } : x)) } }); };
  const evento = (id: string, f: (e: CalendarEventDTO) => Partial<CalendarEventDTO>) => { const e = st().events[id] as CalendarEventDTO; const n = { ...e, ...f(e), updatedAt: now() }; set({ events: { ...st().events, [id]: n } }); return n; };
  const tarjeta = (conversationId: string, body: Json) => poner({ conversationId, authorId: 'danny', kind: 'system', body: JSON.stringify(body) } as never);

  /** Devuelve `undefined` cuando la ruta no es de aquí. */
  return async function atender(path: string, init: Json = {}): Promise<any> {
    const j = init.json ?? {}, method = init.method ?? 'GET', me = 'danny';
    const [, a, id, b, x, y] = path.split('?')[0]!.split('/').map(decodeURIComponent) as [string, string, string, string, string, string];
    // ---------- Reuniones ----------
    if (a === 'events') {
      if (!id) {
        const q = new URLSearchParams(path.split('?')[1]);
        const from = Date.parse(q.get('from')!), to = Date.parse(q.get('to')!), only = q.get('conversationId');
        return { events: (Object.values(st().events) as CalendarEventDTO[]).filter((e) => Date.parse(e.endsAt) > from && Date.parse(e.startsAt) < to && (!only || e.conversationId === only)) };
      }
      if (b === 'rsvp') return evento(id, (e) => ({ invitees: e.invitees.map((i) => (i.userId === me ? { ...i, rsvp: j.rsvp } : i)) }));
      if (b === 'comments') {
        if (method === 'GET') return { comments: comentarios[id] ?? [] };
        c(id, me, j.body, 0);
        const list = comentarios[id]!;
        return { comment: list.at(-1), event: evento(id, () => ({ commentCount: list.length, lastComments: list.slice(-2) }) as never) };
      }
      if (method === 'GET') { const e = st().events[id]; if (!e) throw new Error('No encontré esa reunión'); return e; }
      if (method === 'DELETE') return evento(id, () => ({ cancelledAt: now() }));
      if (method === 'PATCH') { const { inviteeIds, ...rest } = j; return evento(id, (e) => ({ ...rest, ...(inviteeIds ? { invitees: inviteeIds.map((u: string) => e.invitees.find((i) => i.userId === u) ?? { userId: u, rsvp: 'pending' }) } : {}) })); }
    }
    if (a === 'rooms' && method === 'POST') return { id: uid(), code: 'ejemplo', title: j.title ?? '', url: 'https://app.chaggu.com/sala/ejemplo', live: false, guests: 0, createdAt: now() };
    if (a === 'directs' && method === 'POST') {
      const hay = (st().data as BootstrapDTO).conversations.find((k) => k.kind === 'direct' && k.memberIds.length === 2 && k.memberIds.includes(j.userId));
      if (hay) return { id: hay.id };
      const s = st(), nuevo = `dm-${j.userId}`, modelo = s.data.conversations.find((k: any) => k.kind === 'direct');
      set({ data: { ...s.data, conversations: [...s.data.conversations, { ...modelo, id: nuevo, memberIds: [me, j.userId], lastMessageSeq: 0, lastEventSeq: 0, lastReadSeq: 0, unread: 0, unreadMentions: 0, openIssues: 0, lastMessagePreview: null, lastHumanPreview: null, lastMessageAt: now() }] },
        conversations: { ...s.conversations, [nuevo]: { messages: [], lastEventSeq: 0, hasMore: false, loaded: true, loading: false } } });
      return { id: nuevo };
    }
    if (a === 'issues' && id) {
      const i = st().issues[id] as IssueDTO | undefined;
      if (i && method === 'GET' && !b) return { issue: i, events: [], children: (Object.values(st().issues) as IssueDTO[]).filter((k) => k.parentIssueId === id) };
      if (i && method === 'PATCH') return { ...i, ...j, ...(j.assigneeIds ? { ownerId: j.assigneeIds[0] ?? null } : {}), ...(j.status ? { statusSince: now(), closedAt: ['done', 'cancelled'].includes(j.status) ? now() : null } : {}), updatedAt: now() };
      if (i && b === 'comments' && method === 'POST') return { ...i, commentCount: i.commentCount + 1, updatedAt: now() };
    }
    if (a === 'issues' && !id && method === 'GET') return { issues: Object.values(st().issues) };
    if (a !== 'conversations' || !conv(id)) return undefined;
    if (b === 'events' && method === 'POST') {
      const { inviteeIds = [], ...rest } = j, nuevo = `ev-${uid()}`;
      const e = { id: nuevo, workspaceId: null, conversationId: id, organizerId: me, cancelledAt: null, updatedAt: now(), description: null, location: null, ...rest, invitees: inviteeIds.map((u: string) => ({ userId: u, rsvp: u === me ? 'yes' : 'pending' })) };
      set({ events: { ...st().events, [nuevo]: e } });
      tarjeta(id, { k: 'event.created', eventId: nuevo });
      return e;
    }
    if (b === 'issues' && method === 'POST') {
      const owners = j.assigneeIds ?? (j.ownerId ? [j.ownerId] : []), nuevo = `t-${uid()}`;
      const i = { ...(Object.values(st().issues)[0] as IssueDTO), id: nuevo, conversationId: id, title: j.title, status: 'open', ownerId: owners[0] ?? null, assigneeIds: owners, createdBy: me, requestedBy: null, dueDate: j.dueDate ?? null, originMessageId: j.originMessageId ?? null,
        parentIssueId: null, waitingOnOrgId: null, commentCount: 0, createdAt: now(), updatedAt: now(), statusSince: now(), closedAt: null, visibility: j.visibility ?? 'all', viewerIds: [], topicId: j.topicId ?? null };
      set({ issues: { ...st().issues, [nuevo]: i } });
      tarjeta(id, { k: 'issue.created', issueId: nuevo });
      return i;
    }
    if (b === 'name' && method === 'PUT') { cambiar(id, () => ({ name: j.name })); return { name: j.name }; }
    if (b === 'avatar') { const avatarUrl = method === 'POST' ? URL.createObjectURL(init.body as Blob) : null; cambiar(id, () => ({ avatarUrl })); return { avatarUrl }; }
    if (b === 'prefs' && method === 'PUT') return { ok: true };
    if (b === 'members') {
      if (!x && method === 'POST') { cambiar(id, (k) => ({ memberIds: [...new Set([...k.memberIds, ...j.userIds])] })); return { added: j.userIds }; }
      if (y === 'tag') { cambiar(id, (k) => { const tags = { ...k.memberTags }; if (j.tag) tags[x] = j.tag; else delete tags[x]; return { memberTags: tags }; }); return { memberTags: (conv(id) as any).memberTags }; }
      if (y === 'admin') { cambiar(id, (k) => ({ adminIds: j.admin ? [...new Set([...(k.adminIds ?? []), x])] : (k.adminIds ?? []).filter((u: string) => u !== x) })); return { adminIds: (conv(id) as any).adminIds }; }
      if (x && !y && method === 'DELETE') { cambiar(id, (k) => ({ memberIds: k.memberIds.filter((u: string) => u !== x) })); return { ok: true }; }
    }
    return undefined;
  };
}
