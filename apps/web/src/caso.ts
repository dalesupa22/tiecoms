/** Solo en la copia de pruebas (CH125): bandeja parecida a un día real, con datos inventados. */
import type { BootstrapDTO, ConversationDTO, MessageDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';
const M = 60_000, H = 60 * M, D = 24 * H, now = Date.now();
const iso = (ms: number) => new Date(now - ms).toISOString();
type Row = { id: string; ws?: string | null; kind?: string; name?: string | null; who?: string[]; ago: number; text: string; by?: string; unread?: number; at?: number; mute?: boolean; pin?: boolean; parent?: string; derive?: string; issues?: number };
const org = (id: string, name: string, mark: string, bg: string, fg: string) => ({ id, name, mark, colorBg: bg, colorFg: fg });
const P = (id: string, name: string, orgId: string, title: string) => ({ id, name, kind: 'human' as const, orgId, title, area: null, guest: false, guestUntil: null });

export function ampliar(data: BootstrapDTO, q: URLSearchParams): { data: BootstrapDTO; conversations: Record<string, any>; archived: string[] } {
  const orgs = [...data.organizations, org('andes', 'Universidad Andina', 'UA', '#c5d8ee', '#1f3a54'), org('kiggu', 'Kiggu', 'K', '#c9dcc9', '#263b29'), org('valle', 'Clínica del Valle', 'CV', '#ecc3d2', '#4d2338'), org('banco', 'Banco Central', 'BC', '#f0c6b4', '#5a2e1e')];
  const people = [...data.people, P('lorena', 'Lorena Tapias', 'xertify', 'Operaciones'), P('james', 'James Orozco', 'andes', 'Coordinador TI'), P('monica', 'Mónica Ríos', 'kiggu', 'Gerente de calidad'), P('andres', 'Andrés Cuervo', 'valle', 'Compras'), P('paola', 'Paola Mejía', 'valle', 'Jurídica'), P('felipe', 'Felipe Arango', 'kiggu', 'CTO'), P('camila', 'Camila Duarte', 'banco', 'Producto'), P('julian', 'Julián Peña', 'xertify', 'Desarrollo'), P('sara', 'Sara Mendoza', 'xertify', 'Diseño'), P('tomas', 'Tomás Rueda', 'andes', 'Registro')];
  const w = (id: string, name: string, other: string | null, members: string[]) => ({ id, name, department: null, glyph: null, owningOrgId: 'xertify', organizationIds: other ? ['xertify', other] : ['xertify'], memberIds: ['danny', ...members], myRole: 'lead' as const, createdAt: iso(40 * D), pinnedAt: null });
  const workspaces = [...data.workspaces.map((x) => (x.id === 'wsx' ? { ...x, memberIds: ['danny', 'laura', 'lorena', 'julian', 'sara'] } : x)), w('wandes', 'Credenciales', 'andes', ['james', 'tomas', 'lorena']), w('wkiggu', 'ISO 27001', 'kiggu', ['monica', 'felipe']), w('wvalle', 'Contratos', 'valle', ['andres', 'paola']), w('wbanco', 'Piloto', 'banco', ['camila'])];
  const rows: Row[] = [
    { id: 'andes-soporte', ws: 'wandes', name: 'Soporte credenciales', ago: 4 * M, by: 'james', text: '¿Ya se aplicó la recarga? Los estudiantes siguen sin ver el certificado', unread: 12 },
    { id: 'kiggu-audit', ws: 'wkiggu', name: 'Auditoría etapa 1', ago: 9 * M, by: 'monica', text: '@Danny Suárez ¿confirmas el martes a las 8?', unread: 3, at: 1 },
    { id: 'dm-lorena', kind: 'direct', ws: null, who: ['lorena'], ago: 14 * M, by: 'lorena', text: 'Te mandé el reporte de la mañana, ¿lo alcanzas a ver antes del comité?', unread: 2 },
    { id: 'dev', ws: 'wsx', name: 'Desarrollo', ago: 21 * M, by: 'julian', text: 'Subí el arreglo de las firmas, falta que alguien lo revise', unread: 7 },
    { id: 'valle-contrato', ws: 'wvalle', name: 'Contrato 2027', ago: 48 * M, by: 'paola', text: 'Quedó pendiente la cláusula de confidencialidad', unread: 1, issues: 2 },
    // Leído por completo, pero con 5 sin leer en un hilo suyo.
    { id: 'banco-piloto', ws: 'wbanco', name: 'Piloto certificados', ago: 5 * H, by: 'camila', text: 'Listo, gracias por la demo', unread: 0 },
    { id: 'banco-hilo', ws: 'wbanco', name: 'Hilo · formato del PDF', ago: 16 * M, by: 'camila', text: 'El banner sale cortado en el PDF', unread: 5, parent: 'banco-piloto', derive: 'same' },
    // Silenciados: uno sin mención y otro con mención.
    { id: 'alertas', ws: 'wsx', name: 'Alertas del servidor', ago: 2 * M, by: 'julian', text: 'CPU 71 % en worker-3', unread: 86, mute: true },
    { id: 'marketing', ws: 'wsx', name: 'Marketing', ago: 33 * M, by: 'sara', text: '@Danny Suárez ¿apruebas la portada?', unread: 9, at: 1, mute: true },
    // Archivado por mí (preferencia personal), con mensajes sin leer.
    { id: 'viejo', ws: 'wandes', name: 'Feria 2025 (archivado)', ago: 3 * H, by: 'tomas', text: 'Dejo aquí las fotos de la feria', unread: 6 },
    { id: 'dm-james', kind: 'direct', ws: null, who: ['james'], ago: 75 * M, by: 'danny', text: 'Va por correo en 5 minutos' },
    { id: 'dm-monica', kind: 'direct', ws: null, who: ['monica'], ago: 2 * H, by: 'monica', text: 'Perfecto, quedamos así', unread: 0 },
    { id: 'dm-julian', kind: 'direct', ws: null, who: ['julian'], ago: 3 * H, by: 'danny', text: '👍' },
    { id: 'andes-general', ws: 'wandes', name: 'General', ago: 3.2 * H, by: 'lorena', text: 'Reunión movida al jueves' },
    { id: 'producto', ws: 'wsx', name: 'Producto', ago: 4 * H, by: 'sara', text: 'Les dejo los bocetos de la nueva bandeja' },
    { id: 'kiggu-general', ws: 'wkiggu', name: 'General', ago: 6 * H, by: 'felipe', text: 'Acceso de solo lectura creado' },
    { id: 'multi-comite', kind: 'multi', ws: null, name: 'Comité jueves', who: ['lorena', 'julian', 'sara'], ago: 7 * H, by: 'sara', text: '¿Llevamos la demo o solo números?' },
    { id: 'dm-camila', kind: 'direct', ws: null, who: ['camila'], ago: 9 * H, by: 'camila', text: 'Gracias, lo comparto con el equipo' },
    { id: 'finanzas', ws: 'wsx', name: 'Finanzas', ago: 25 * H, by: 'lorena', text: 'Factura 1182 pagada' },
    { id: 'dm-paola', kind: 'direct', ws: null, who: ['paola'], ago: 27 * H, by: 'paola', text: '¿Tienes el modelo de NDA?' },
    { id: 'valle-general', ws: 'wvalle', name: 'General', ago: 30 * H, by: 'andres', text: 'Aprobado por compras' },
    { id: 'dm-sara', kind: 'direct', ws: null, who: ['sara'], ago: 2 * D, by: 'danny', text: 'Me gusta más la segunda' },
    { id: 'rrhh', ws: 'wsx', name: 'Personas', ago: 2.2 * D, by: 'lorena', text: 'Vacaciones de diciembre en el calendario' },
    { id: 'dm-felipe', kind: 'direct', ws: null, who: ['felipe'], ago: 3 * D, by: 'felipe', text: 'Listo el usuario de AWS' },
    { id: 'andes-diplomas', ws: 'wandes', name: 'Diplomas 2026-2', ago: 4 * D, by: 'tomas', text: 'Son 1.240 graduandos' },
    { id: 'kiggu-evidencias', ws: 'wkiggu', name: 'Evidencias', ago: 5 * D, by: 'monica', text: 'Subí la matriz de riesgos' },
    { id: 'dm-tomas', kind: 'direct', ws: null, who: ['tomas'], ago: 6 * D, by: 'tomas', text: 'Quedo atento' },
    { id: 'ventas', ws: 'wsx', name: 'Ventas', ago: 8 * D, by: 'sara', text: 'Nueva propuesta para revisar' },
  ];
  // ?extra=N agrega N chats leídos y viejos, para medir cuánto pesa una bandeja grande.
  for (let i = 0; i < Number(q.get('extra') ?? 0); i++) rows.push({ id: `x${i}`, ws: ['wsx', 'wandes', 'wkiggu', 'wvalle', 'wbanco'][i % 5]!, name: `Proyecto ${i + 1}`, ago: (9 + i / 6) * D, by: 'julian', text: 'Último avance del proyecto' });
  const parent = new Map(rows.map((r) => [r.id, r]));
  const convs = rows.map((r): ConversationDTO => {
    const members = r.who ? ['danny', ...r.who] : workspaces.find((x) => x.id === r.ws)!.memberIds;
    const last = 40 + (r.unread ?? 0);
    return {
      workspaceId: r.ws ?? null, kind: (r.kind ?? 'group') as never, level: r.ws ? 'operativo' : null, name: r.name ?? null, internalOrgId: null, memberIds: members, id: r.id,
      lastMessageSeq: last, lastEventSeq: last, lastMessageAt: iso(r.ago), lastMessagePreview: r.text, lastHumanPreview: { authorId: r.by ?? 'julian', body: r.text, createdAt: iso(r.ago), attachments: null, viewOnce: false },
      lastReadSeq: last - (r.unread ?? 0), unread: r.unread ?? 0, unreadMentions: r.at ?? 0, canPost: true, canManage: true, historyFromSeq: 0, parentId: r.parent ?? null, parentMessageId: r.parent ? `${r.parent}-m20` : null, parentMessageSeq: r.parent ? 20 : null,
      deriveKind: (r.derive ?? null) as never, deriveReason: null, returnedAt: null, openIssues: r.issues ?? 0, pinnedAt: r.pin ? iso(D) : null, mutedUntil: r.mute ? new Date(now + 30 * D).toISOString() : null,
    } as unknown as ConversationDTO;
  });
  void parent;
  // Mensajes de relleno, con largo y contenido variados.
  const TX = ['Listo, quedó.', '¿Alguien puede revisar el PR de firmas? Es urgente porque lo necesitan los de registro antes de las 5.', 'Perfecto 👍', 'Les dejo el resumen de la reunión: quedamos en cerrar la plantilla el jueves, validar los datos con la universidad y programar la carga para el lunes a primera hora.', 'Dale', 'https://docs.google.com/document/d/1abc', 'Ya hablé con ellos y dicen que el archivo está bien, que el error es del formato de la fecha. Mañana lo arreglan.', '¿A qué hora es la reunión?', 'A las 3', 'Pendientes:\n- Validar la plantilla\n- Subir el cronograma\n- Avisarle a Mateo'];
  const llenar = (cid: string, n: number, authors: string[], ago0: number): MessageDTO[] => Array.from({ length: n }, (_, i) => {
    const a = authors[Math.floor(i / 2) % authors.length]!;
    return { id: `${cid}-m${i + 1}`, conversationId: cid, seq: i + 1, authorId: a, clientMessageId: null, kind: 'text', body: TX[(i * 7) % TX.length]!, replyTo: i % 23 === 11 ? `${cid}-m${i - 4}` : null, mergedFrom: null, forwarded: null,
      createdAt: iso(ago0 + (n - 1 - i) * 7 * M), editedAt: null, deletedAt: null,
      ...(i % 9 === 4 ? { reactions: [{ emoji: '👍', userIds: [authors[0]!] }] } : {}) } as unknown as MessageDTO;
  });
  const conversations: Record<string, any> = {};
  for (const r of rows) {
    const c = convs.find((x) => x.id === r.id)!;
    const msgs = llenar(r.id, c.lastMessageSeq, c.memberIds.filter((x) => x !== 'danny').concat('danny'), r.ago);
    const lastM = msgs[msgs.length - 1]!; lastM.body = r.text; lastM.authorId = r.by ?? lastM.authorId;
    if (r.at) lastM.mentions = [{ userId: 'danny', start: 0, length: 13 }] as never;
    conversations[r.id] = { messages: msgs, lastEventSeq: c.lastEventSeq, hasMore: false, loaded: true, loading: false };
  }
  // Chats de medición: 50, 200 y 500 mensajes ya cargados.
  for (const n of [50, 200, 500]) {
    const id = `m${n}`;
    convs.push({ ...convs.find((x) => x.id === 'dev')!, id, name: `Medición ${n}`, lastMessageSeq: n, lastEventSeq: n, lastReadSeq: n, unread: 0, lastMessageAt: iso(20 * D), lastHumanPreview: null, lastMessagePreview: 'medición' });
    conversations[id] = { messages: llenar(id, n, ['julian', 'lorena', 'danny', 'sara'], 20 * D), lastEventSeq: n, hasMore: false, loaded: true, loading: false };
  }
  // Los chats del arnés que venían vacíos también se pueden abrir y leer.
  const listos = client.getState().conversations as Record<string, { messages?: unknown[] } | undefined>;
  const propios = data.conversations.map((c): ConversationDTO => {
    if (listos[c.id]?.messages?.length) return c;
    const n = 12 + c.unread, others = c.memberIds.filter((x) => x !== 'danny');
    const msgs = llenar(c.id, n, others.length ? others : ['danny'], 2 * H);
    if (c.lastMessagePreview) msgs[n - 1]!.body = c.lastMessagePreview;
    conversations[c.id] = { messages: msgs, lastEventSeq: n, hasMore: false, loaded: true, loading: false };
    return { ...c, lastMessageSeq: n, lastEventSeq: n, lastReadSeq: n - c.unread };
  });
  return { data: { ...data, organizations: orgs, people, workspaces, conversations: [...propios, ...convs] } as BootstrapDTO, conversations, archived: ['viejo'] };
}
