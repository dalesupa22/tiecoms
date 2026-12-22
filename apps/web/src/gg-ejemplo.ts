import type { AssistantActionDTO, BootstrapDTO, CalendarEventDTO, MessageDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { GG_ID, conversationTitle, personById } from './ui.tsx';

/**
 * SOLO para el arnés (harness.tsx): un gg de mentira que contesta con lo que de verdad dice cada chat de ejemplo,
 * y el envío de mensajes. Nada de esto se importa desde la app ni llega a producción: allá responde el servidor.
 */
type Json = Record<string, any>;
interface Linea { id: string; mia: boolean; autor: string; texto: string }
interface Borrador { style: 'short' | 'warm' | 'action'; text: string; action?: { kind: 'task' | 'reminder'; title: string; assigneeName?: string | null; due?: string | null } }

const D = 86_400_000;
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dia = (n: number) => new Date(Date.now() + n * D).toISOString().slice(0, 10);
const primero = (x: string) => x.replace(/^~/, '').split(' ')[0]!;
const corto = (x: string, n = 110) => { const s = x.replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s; };
const uid = () => Math.random().toString(36).slice(2);
const datos = () => client.getState().data as BootstrapDTO;

/** Qué se contesta a cada clase de mensaje de los ejemplos: [corta, cálida, con acción, título de la acción, otra corta]. */
const SABE: [RegExp, [string, string, string, string, string]][] = [
  [/resumen de la reuni[oó]n/i, ['Recibido, gracias por el resumen.', '¡Gracias, {n}! Todo claro: plantilla el jueves y carga el lunes a primera hora.', 'Perfecto. Yo valido los datos con la universidad antes del jueves.', 'Validar los datos con la universidad', 'De acuerdo con todo. ¿Quién cierra la plantilla?']],
  [/confirmas el martes/i, ['Confirmado, martes a las 8.', '¡Hola, {n}! Sí, confirmado el martes a las 8. Nos vemos.', 'Confirmo el martes a las 8. Llevo lista la matriz de riesgos.', 'Preparar la matriz de riesgos', '¿Puede ser 8:30? Si no, a las 8 está bien.']],
  [/apruebas la portada/i, ['Aprobada 👍', '¡Quedó muy bien, {n}! Aprobada, publícala.', 'Aprobada. Reviso la versión de celular y te confirmo mañana.', 'Revisar la portada en celular', 'Me gusta, pero cambiaría el título por uno más corto.']],
  [/aplic[oó] la recarga/i, ['Lo reviso ya y te confirmo.', 'Hola, {n}. Lo estoy revisando ya; en un momento te confirmo si quedó la recarga.', 'Lo reviso ya. Si falta, la aplico hoy mismo y te aviso.', 'Revisar la recarga de créditos', '¿Me confirmas la cuenta para verificarla?']],
  [/alcanzas a ver antes del comit/i, ['Sí, lo veo antes del comité.', '¡Claro, {n}! Lo leo ahora y te escribo antes del comité.', 'Lo reviso antes del comité y te dejo mis comentarios en el documento.', 'Leer el reporte antes del comité', '¿A qué hora es el comité? Lo leo antes.']],
  [/revisar? el PR|alguien lo revise/i, ['Yo lo reviso ahora.', 'Tranquilo, {n}, yo lo tomo. Te aviso apenas quede aprobado.', 'Yo lo reviso hoy antes de las 5 y te confirmo.', 'Revisar el PR de firmas', 'Estoy en reunión; lo reviso en una hora.']],
  [/banner sale cortado/i, ['Gracias por avisar, lo revisamos.', 'Gracias, {n}. Ya veo el corte; lo corregimos hoy y te mando el PDF de nuevo.', 'Lo corregimos hoy. Te mando el PDF nuevo para que lo valides.', 'Corregir el banner del PDF', '¿Me compartes el PDF donde lo viste?']],
  [/cl[aá]usula de confidencialidad/i, ['Lo reviso con legal hoy.', 'Gracias, {n}. Lo hablo hoy con legal y te mando la cláusula lista.', 'Se la pido a legal hoy y te la mando mañana en la mañana.', 'Pedir la cláusula de confidencialidad a legal', '¿Usamos la misma del contrato pasado?']],
  [/integraci[oó]n queda para el viernes/i, ['Sí, queda para el viernes.', '¡Claro, {n}! El viernes la tenemos lista.', 'Queda para el viernes. Mañana valido el formato con Ana.', 'Validar el formato con Ana', 'Vamos bien; te confirmo el jueves en la tarde.']],
  [/a qu[eé] hora es/i, ['A las 3.', '¡Hola, {n}! Es a las 3; ya te mando el enlace.', 'A las 3. Te mando la invitación al calendario.', 'Mandar la invitación de la reunión', 'Creo que a las 3, déjame confirmar.']],
  [/job de las 10/i, ['Gracias, mándame el log.', '¡Gracias, {n}! Mándame el log y lo miro de una.', 'Mándame el log. Apago el job mientras lo reviso.', 'Revisar el job de las 10:00', '¿Desde cuándo está pasando?']],
];
const PREGUNTA: [string, string, string, string, string] = ['Déjame confirmar y te cuento hoy.', '¡Hola, {n}! Buena pregunta; lo confirmo y te escribo hoy mismo.', 'Lo confirmo y te respondo hoy antes de las 6.', 'Responderle a {n}', '¿Me das un poco más de contexto?'];
const AVISO: [string, string, string, string, string] = ['Listo, gracias.', '¡Gracias por avisar, {n}! Quedo pendiente.', 'Perfecto. Lo reviso y te confirmo mañana.', 'Revisar lo que mandó {n}', 'Recibido 👍'];

function redactar(linea: Linea | undefined, tone?: string): Borrador[] {
  const n = primero(linea?.autor ?? ''), texto = linea?.texto ?? '';
  const [c, k, a, tarea, otra] = (SABE.find(([re]) => re.test(texto))?.[1] ?? (/[¿?]/.test(texto) ? PREGUNTA : AVISO)).map((x) => x.replaceAll('{n}', n)) as [string, string, string, string, string];
  const frase = (x: string) => x.split(/(?<=[.!?])\s/)[0]!;
  const bajo = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
  const action = { kind: 'task' as const, title: tarea, assigneeName: 'Danny', due: dia(1) };
  const t3 = (x: string, y: string, z: string): Borrador[] => [{ style: 'short', text: x }, { style: 'warm', text: y }, { style: 'action', text: z, action }];
  if (tone === 'shorter') return t3(frase(c), frase(k.replace(/^[^,]*,\s[^.!]*[.!]\s/, '')), frase(a));
  if (tone === 'formal') return t3(`Buenas tardes, ${n}. ${c}`, `Buenas tardes, ${n}. ${c} Quedo atento a cualquier inquietud.`, `Buenas tardes, ${n}. ${a}`);
  if (tone === 'me') return t3(`dale, ${bajo(c)}`, `listo ${n}, ${bajo(c)} 🙌`, `de una. ${a}`);
  if (tone === 'more') return t3(otra, `Hola, ${n}. ${otra}`, a);
  return t3(c, k, a);
}

/** Lo que espera algo de mí: me mencionan o preguntan, después de lo último que escribí. */
function pendientes(lineas: Linea[]) {
  const desde = lineas.findLastIndex((l) => l.mia);
  return lineas.slice(desde + 1).filter((l) => /[¿?]|@Danny|falta que|urgente/i.test(l.texto)).slice(-4)
    .map((l) => ({ text: `${primero(l.autor)}: ${corto(l.texto.replace(/@Danny( Suárez)?\s*/i, ''), 90)}`, messageId: l.id }));
}
const resumen = (lineas: Linea[]) => {
  const vistos = new Set<string>();
  const buenas = lineas.filter((l) => l.texto.length > 18 && !vistos.has(l.texto) && vistos.add(l.texto)).slice(-4);
  return buenas.length ? `Lo último de este chat:\n${buenas.map((l) => `- **${primero(l.autor)}:** ${corto(l.texto)}`).join('\n')}` : 'Este chat casi no tiene mensajes todavía.';
};

/** Un mensaje nuevo en un chat de ejemplo. Los de texto míos los agrega el cliente con lo que devuelve el envío. */
export const poner = (m: Partial<MessageDTO> & { conversationId: string; authorId: string; body: string }) => {
  const s = client.getState() as any, local = s.conversations[m.conversationId], conv = s.data.conversations.find((c: any) => c.id === m.conversationId);
  const seq = Math.max(conv?.lastMessageSeq ?? 0, ...(local?.messages ?? []).map((x: any) => x.seq)) + 1;
  const dto = { id: `${m.conversationId}-n${seq}-${uid()}`, seq, clientMessageId: null, kind: 'text', replyTo: null, mergedFrom: null, forwarded: null, createdAt: new Date().toISOString(), editedAt: null, deletedAt: null, ...m } as unknown as MessageDTO;
  const mio = m.authorId === s.data.me.id && dto.kind === 'text';
  (client as any).set({
    data: { ...s.data, conversations: s.data.conversations.map((c: any) => (c.id !== m.conversationId ? c : { ...c, lastMessageSeq: seq, lastEventSeq: seq, lastReadSeq: seq, unread: 0, lastMessageAt: dto.createdAt,
      ...(dto.kind === 'text' ? { lastMessagePreview: dto.body, lastHumanPreview: { authorId: m.authorId, body: dto.body, createdAt: dto.createdAt, attachments: null, viewOnce: false } } : {}) })) },
    // El propio lo agrega el cliente con lo que devuelve el envío; aquí solo entran los que llegan solos.
    ...(local && !mio ? { conversations: { ...s.conversations, [m.conversationId]: { ...local, messages: [...local.messages, dto], lastEventSeq: seq } } } : {}),
  });
  return dto;
};

export function ggDeEjemplo(base: (path: string, init?: any) => Promise<any>) {
  const hilos: Record<string, Json[]> = {};
  const decir = (role: 'user' | 'gg', body: string, extra: Json | null = null, quoted: unknown = null) => ({ id: `gs-${uid()}`, role, body, extra, quoted, createdAt: new Date().toISOString() });
  const permiso = () => { if (!datos().me.aiConsent) throw Object.assign(new Error('Autoriza el uso de IA'), { status: 403, code: 'ai_consent_required' }); };

  async function leer(source: string): Promise<Linea[]> {
    const d = datos();
    if (source.startsWith('c:')) {
      const id = source.slice(2);
      return (client.getState().conversations[id]?.messages ?? []).filter((m) => m.kind === 'text' && !m.deletedAt && m.body)
        .map((m) => ({ id: m.id, mia: m.authorId === d.me.id, autor: personById(d, m.authorId)?.name ?? 'Alguien', texto: m.displayBody ?? m.body }));
    }
    const [, acc, ...jid] = source.split(':');
    const r = await base(`/whatsapp/chats/${acc}/${encodeURIComponent(jid.join(':'))}/messages?limit=60`).catch(() => null);
    return ((r?.messages ?? []) as Json[]).filter((m) => m.body).map((m) => ({ id: m.id, mia: !!m.fromMe, autor: m.author ?? 'Alguien', texto: m.body }));
  }

  // ---------- El chat general con gg ----------
  const porLeer = () => {
    const d = datos();
    return d.conversations.filter((c) => c.unread && c.id !== 'viejo' && (!c.mutedUntil || c.unreadMentions)).sort((a, b) => (b.unreadMentions ?? 0) - (a.unreadMentions ?? 0) || b.unread - a.unread);
  };
  const deHoy = () => (Object.values(client.getState().events) as CalendarEventDTO[]).filter((e) => !e.cancelledAt && new Date(e.startsAt).toDateString() === new Date().toDateString()).sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  /** Lo último escrito en un chat. Si me mencionan, ese mensaje; las tarjetas y los adjuntos sin texto no cuentan. */
  const ultimoTexto = (c: { id: string; unreadMentions?: number; lastHumanPreview?: { body: string } | null }) => {
    const textos = (client.getState().conversations[c.id]?.messages ?? []).filter((m) => m.kind === 'text' && m.body);
    return (c.unreadMentions ? textos.findLast((m) => m.mentions?.some((x) => x.userId === datos().me.id))?.body : undefined) ?? c.lastHumanPreview?.body ?? textos.at(-1)?.body ?? '';
  };
  function responder(q: string): { reply: string; actions: AssistantActionDTO[]; suggestions: string[] } {
    const d = datos(), actions: AssistantActionDTO[] = [];
    const hora = (iso: string) => new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
    const manda = q.match(/(?:escr[ií]b(?:e|ele|irle)|dile|m[aá]ndale|av[ií]sale)\s+(?:un mensaje\s+)?(?:a\s+)?([A-ZÁÉÍÓÚa-záéíóúñ]+)\s*(?:que|:|,)?\s*(.*)$/i);
    if (manda) {
      const quien = d.people.find((p) => p.id !== d.me.id && primero(p.name).localeCompare(manda[1]!, 'es', { sensitivity: 'base' }) === 0);
      if (!quien) return { reply: `No encontré a ${manda[1]} en tu directorio. ¿Me dices el nombre completo?`, actions, suggestions: ['¿Qué tengo pendiente?'] };
      const texto = manda[2]?.trim() || '¿Tienes 5 minutos para revisar un tema?';
      actions.push({ id: uid(), kind: 'send_message', status: 'pending', target: quien.name, text: texto.charAt(0).toUpperCase() + texto.slice(1), token: uid() });
      return { reply: `Te dejé listo el mensaje para ${primero(quien.name)}. No sale hasta que lo confirmes.`, actions, suggestions: ['Hazlo más formal', '¿Qué tengo pendiente?'] };
    }
    if (/agenda|reuni[oó]n|evento|hoy tengo|calendario/i.test(q)) {
      const hoy = deHoy();
      return { reply: hoy.length ? `Hoy tienes ${hoy.length === 1 ? 'una reunión' : `${hoy.length} reuniones`}:\n${hoy.map((e) => `- **${hora(e.startsAt)}** ${e.title}`).join('\n')}` : 'Hoy no tienes reuniones.', actions, suggestions: ['¿Qué tengo pendiente?', 'Resúmeme lo de hoy'] };
    }
    if (/resum|qu[eé] pas[oó]|al d[ií]a/i.test(q)) {
      return { reply: `Lo más reciente en tus chats:\n${porLeer().slice(0, 5).map((c) => `- **${conversationTitle(d, c)}:** ${corto(ultimoTexto(c).replace(/@Danny( Suárez)?\s*/i, ''), 80)}`).join('\n')}`, actions, suggestions: ['¿Qué es lo urgente?', '¿Qué tengo hoy en la agenda?'] };
    }
    if (/pendient|urgent|sin leer|falta|primero|debo/i.test(q)) {
      const men = porLeer().filter((c) => c.unreadMentions), dm = porLeer().filter((c) => c.kind === 'direct');
      const linea = (c: (typeof men)[number]) => `- **${conversationTitle(d, c)}:** ${corto(ultimoTexto(c).replace(/@Danny( Suárez)?\s*/i, ''), 80)}`;
      return { reply: `Esto espera algo de ti.\n\nTe mencionaron:\n${men.map(linea).join('\n') || '- Nadie por ahora'}\n\nTe escribieron directo:\n${dm.map(linea).join('\n') || '- Nadie por ahora'}`, actions, suggestions: ['Resúmeme lo de hoy', 'Escríbele a Lorena que ya lo reviso', '¿Qué tengo hoy en la agenda?'] };
    }
    return { reply: 'Esta es la versión de prueba y solo sé de los chats de ejemplo. Puedo decirte qué tienes pendiente, resumir lo de hoy, mostrarte la agenda o dejarte listo un mensaje.', actions, suggestions: ['¿Qué tengo pendiente?', 'Resúmeme lo de hoy', 'Escríbele a Lorena que ya lo reviso'] };
  }
  const GG_CHAT = 'gg-chat';
  async function contestar(q: string) {
    await espera(900);
    const r = responder(q);
    poner({ conversationId: GG_CHAT, authorId: GG_ID, body: r.reply });
    poner({ conversationId: GG_CHAT, authorId: GG_ID, kind: 'system', body: JSON.stringify({ k: 'gg.actions', forUserId: datos().me.id, actions: r.actions, suggestions: r.suggestions }) } as never);
  }
  function abrirGg() {
    const s = client.getState() as any;
    if (!s.data.conversations.some((c: any) => c.id === GG_CHAT)) {
      const modelo = s.data.conversations.find((c: any) => c.kind === 'direct');
      const people = s.data.people.some((p: any) => p.id === GG_ID) ? s.data.people : [...s.data.people, { id: GG_ID, name: 'gg', kind: 'agent', orgId: null, title: 'Asistente', area: null, guest: false, guestUntil: null }];
      (client as any).set({
        data: { ...s.data, people, conversations: [...s.data.conversations, { ...modelo, id: GG_CHAT, name: null, memberIds: [s.data.me.id, GG_ID], lastMessageSeq: 0, lastEventSeq: 0, lastReadSeq: 0, unread: 0, unreadMentions: 0, pinnedAt: null, mutedUntil: null, openIssues: 0, lastMessagePreview: null, lastHumanPreview: null }] },
        conversations: { ...s.conversations, [GG_CHAT]: { messages: [], lastEventSeq: 0, hasMore: false, loaded: true, loading: false } },
      });
      poner({ conversationId: GG_CHAT, authorId: GG_ID, body: `Hola, ${primero(s.data.me.name)}. Leo tus chats, tus tareas y tu agenda. ¿Qué necesitas?` });
      poner({ conversationId: GG_CHAT, authorId: GG_ID, kind: 'system', body: JSON.stringify({ k: 'gg.actions', forUserId: s.data.me.id, actions: [], suggestions: ['¿Qué tengo pendiente?', 'Resúmeme lo de hoy', '¿Qué tengo hoy en la agenda?'] }) } as never);
    }
    return { id: GG_CHAT };
  }

  /** Devuelve `undefined` cuando la ruta no es de aquí. */
  return async function atender(path: string, init: Json = {}): Promise<any> {
    const j = init.json ?? {};
    // ---------- Enviar un mensaje ----------
    const envio = path.match(/^\/conversations\/([^/]+)\/messages$/);
    if (envio && init.method === 'POST') {
      await espera(180);
      const me = datos().me.id, id = envio[1]!;
      const m = poner({ conversationId: id, authorId: me, body: j.body, clientMessageId: j.clientMessageId, replyTo: j.replyTo ?? null, ...(j.mentions ? { mentions: j.mentions } : {}), ...(j.topicId ? { topicId: j.topicId } : {}) } as never);
      if (id === GG_CHAT) void contestar(j.body);
      return { message: m };
    }
    // ---------- gg de un chat ----------
    if (path.startsWith('/gg/side')) {
      if (path.startsWith('/gg/side/pending/refresh')) return { source: j.source, pending: pendientes(await leer(j.source)).length, recalculated: true };
      if (path.startsWith('/gg/side/pending')) { const src = decodeURIComponent(path.split('sources=')[1] ?? '').split(','); return Object.fromEntries(await Promise.all(src.map(async (s) => [s, pendientes(await leer(s)).length]))); }
      if (path.startsWith('/gg/side?')) { const s = decodeURIComponent(path.split('source=')[1]!); return { session: 1, messages: hilos[s] ?? [], pending: pendientes(await leer(s)).length }; }
      if (path === '/gg/side/new') { hilos[j.source] = []; return { session: 2 }; }
      permiso();
      const lineas = await leer(j.source), hilo = (hilos[j.source] ??= []);
      const citadas = lineas.filter((l) => (j.quotedMessageIds ?? j.messageIds ?? []).includes(l.id));
      const quoted = citadas.length ? citadas.map((l) => ({ id: l.id, author: l.mia ? 'Tú' : l.autor, text: l.texto })) : null;
      if (path === '/gg/side/open') {
        await espera(500);
        const p = pendientes(lineas);
        const m = decir('gg', p.length ? `Leí este chat. ${p.length === 1 ? 'Hay una cosa que espera' : `Hay ${p.length} cosas que esperan`} algo de ti:` : 'Leí este chat. No veo nada pendiente para ti.', { pending: p, followUps: ['¿Qué acordamos?', 'Resúmeme'] });
        hilo.push(m); return { message: m };
      }
      if (path === '/gg/side/reply-for-me') {
        await espera(700);
        const drafts = redactar(citadas.at(-1) ?? lineas.findLast((l) => !l.mia), j.tone);
        hilo.push(decir('gg', 'Te propongo estas respuestas. Elige una y edítala antes de enviar.', { drafts }, quoted));
        return { drafts };
      }
      if (path === '/gg/side/suggest') {
        await espera(500);
        const ids = citadas.map((l) => l.id), [corta, , accion] = redactar(citadas.at(-1));
        const suggestions = [
          { id: uid(), kind: 'reply', title: 'Responder por mí', draft: corta!.text, forMessageIds: ids },
          { id: uid(), kind: 'task', title: `Crear tarea: ${accion!.action!.title}`, params: { assigneeName: 'Danny', due: dia(1) }, forMessageIds: ids },
          { id: uid(), kind: 'reminder', title: `Recordatorio: ${accion!.action!.title}`, params: { due: dia(1) }, forMessageIds: ids },
          { id: uid(), kind: 'summary', title: 'Resumir', forMessageIds: ids },
        ];
        hilo.push(decir('gg', `Esto puedo hacer con ${ids.length === 1 ? 'este mensaje' : `estos ${ids.length} mensajes`}:`, { suggestions }, quoted));
        return { suggestions };
      }
      if (path === '/gg/side' && init.method === 'POST') {
        hilo.push(decir('user', j.text, null, quoted));
        await espera(700);
        const q = String(j.text), de = citadas.length ? citadas : lineas, p = pendientes(lineas);
        const acuerdos = de.filter((l) => /quedamos|quedó|cerrar|confirmad|listo|movida|a las \d/i.test(l.texto)).slice(-3);
        const body = /resum/i.test(q) ? resumen(de)
          : /falta|pendient|responder/i.test(q) ? (p.length ? `Esto espera algo de ti:\n${p.map((x) => `- ${x.text}`).join('\n')}` : 'Nada: ya respondiste lo último que te pidieron.')
          : /acord|qued/i.test(q) ? (acuerdos.length ? `Esto quedó acordado:\n${acuerdos.map((l) => `- **${primero(l.autor)}:** ${corto(l.texto)}`).join('\n')}` : 'No veo ningún acuerdo claro en este chat.')
          : resumen(de);
        const m = decir('gg', body, { followUps: ['Responder por mí', '¿Qué me falta responder?', '¿Qué acordamos?'].filter((x) => x !== q) });
        hilo.push(m); return { message: m };
      }
      return undefined;
    }
    // ---------- gg general ----------
    if (path === '/assistant/chat') return abrirGg();
    if (path === '/assistant/consent') { const s = client.getState() as any; (client as any).set({ data: { ...s.data, me: { ...s.data.me, aiConsent: !!j.on } } }); return { aiConsent: !!j.on }; }
    if (path === '/assistant/turn') { await espera(900); return responder(String(j.messages?.at(-1)?.content ?? '')); }
    if (path.startsWith('/assistant/transcribe')) { await espera(600); return { text: '¿Qué tengo pendiente?' }; }
    if (path === '/assistant/run') { await espera(300); return { id: uid(), status: 'done', undoToken: uid(), link: null }; }
    if (path === '/assistant/actions/discard') return { ok: true };
    return undefined;
  };
}
