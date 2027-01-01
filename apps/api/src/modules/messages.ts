import { ANON_USER_ID, askMine, pollText, type AnonAliasDTO, type ConversationEvent, type EventsPage, type ForwardedInfo, type MessageDTO, type SendMessageInput } from '@tiecoms/contracts';
import { conversationAccess, sinceEntered } from '../access.ts';
import { enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFound, viewOnceConflict } from '../errors.ts';
import { sha256 } from '../security.ts';
import { claimForMessage, hideForMessage, linkToMessage } from './attachments.ts';
import { withPoster } from './video-poster.ts';
import { maybeQueue as ggQueue } from './gg.ts';
import { queueAgentEvents } from './agents.ts';
import { markMentionsRead, normalizeMentions, saveMentions, unreadMentionsCount } from './mentions.ts';
import { dropLinks, indexLinks } from './links.ts';
import { normalizeRefs } from './refs.ts';
import { doneBy, draftAsk, dropAsk, ensureEditable, freshAsk, myAskStates, requireAnswered, saveAsk, seenBy, unseenAsks } from './asks.ts';
import { draftPoll, emptyPoll, myVotes, savePoll } from './polls.ts';

/** Si el texto trae un enlace, el worker arma su vista previa (fuera de la transacción del envío). */
export async function queuePreview(c: Tx, messageId: string, body: string) {
  if (/\bhttps?:\/\//i.test(body)) await c.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('link.preview', $1, 2)", [JSON.stringify({ messageId })]);
}

/** Push de un mensaje nuevo: solo si alguien más de la conversación tiene un dispositivo registrado. */
async function queuePush(c: Tx, messageId: string, conversationId: string, authorId: string) {
  await c.query(
    `INSERT INTO jobs (kind, payload, max_attempts)
     SELECT 'push.message', $1, 2 WHERE EXISTS (
       SELECT 1 FROM conversation_memberships cm
         JOIN sessions s ON s.user_id = cm.user_id AND s.revoked_at IS NULL AND s.expires_at > now()
         JOIN push_subscriptions ps ON ps.session_id = s.id AND ps.provider IN ('apns', 'fcm')
        WHERE cm.conversation_id = $2 AND cm.removed_at IS NULL AND cm.user_id <> $3)`,
    [JSON.stringify({ messageId }), conversationId, authorId],
  );
}

/** Eventos más antiguos que esto obligan al cliente a pedir un snapshot nuevo. */
const MAX_CATCHUP_EVENTS = 5000;

/**
 * CH125 Con qué alias se escribió. Las versiones anteriores de la web y del escritorio no conocen `anon`, pero sí
 * `historicalAuthor`: con él muestran el alias y no ofrecen escribirle en privado.
 */
export const withAlias = (anon: AnonAliasDTO) => ({ anon, historicalAuthor: { id: ANON_USER_ID, name: anon.name, kind: 'agent' as const } });

export function toMessageDTO(r: any): MessageDTO {
  const deleted = r.deleted_at !== null && r.deleted_at !== undefined;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    seq: r.seq,
    authorId: r.author_id,
    ...(r.historical_author_name ? { historicalAuthor: { id:r.author_id, name:r.historical_author_name, kind:'agent' } } : {}),
    ...(r.anon ? withAlias(r.anon) : {}),
    // De uno anónimo no viaja: la forma del id dice desde qué aplicación se escribió.
    clientMessageId: r.anon ? null : r.client_message_id,
    kind: r.kind,
    body: deleted ? '' : r.body,
    ...(!r.view_once && !deleted && r.display_body!==null && r.display_body!==undefined ? { displayBody:r.display_body } : {}),
    replyTo: r.reply_to,
    mergedFrom: r.merged_from_conversation_id ?? null,
    ...(r.merged_kind ? { mergedKind: r.merged_kind } : {}),
    forwarded: r.forwarded ?? null,
    linkPreview: deleted ? null : r.link_preview ?? null,
    linkPreviews: deleted ? [] : r.link_previews ?? (r.link_preview ? [r.link_preview] : []),
    reactions: deleted ? [] : r.reactions ?? [],
    attachments: deleted ? [] : (r.attachments ?? []).map(withPoster),
    mentions: deleted ? [] : r.mentions ?? [],
    topicId: deleted ? null : r.topic_id ?? null,
    topicBy: deleted ? null : r.topic_by ?? null,
    ...(!deleted && r.refs?.length ? { refs: r.refs } : {}),
    ...(!deleted && r.poll ? { poll: r.poll } : {}),
    ...(!deleted && r.ask ? { ask: r.ask } : {}),
    // Una sola vista: la fila ya guarda body '' y adjuntos sin URL; el estado personal lo pone forViewer.
    ...(r.view_once ? { viewOnce: true, viewOnceState: 'unopened' as const, openedBy: r.view_once_opened ?? [] } : {}),
    createdAt: new Date(r.created_at).toISOString(),
    editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
    deletedAt: deleted ? new Date(r.deleted_at).toISOString() : null,
  };
}

/** Estado de una sola vista para esta persona: 'sent' si es su autor, 'opened' si ya lo abrió. */
export function forViewer(m: MessageDTO, userId: string): MessageDTO {
  if (!m.viewOnce) return m;
  const state = m.authorId === userId ? 'sent' : (m.openedBy ?? []).some((o) => o.userId === userId) ? 'opened' : 'unopened';
  return { ...m, viewOnceState: state };
}

/**
 * Lo que depende de quién pide y no viaja en vivo: qué elegí en una encuesta y en qué voy con lo que me piden. Solo se
 * consulta lo que no se puede saber por los nombres que ya trae el mensaje.
 */
export async function withMine(db: Db, userId: string, messages: MessageDTO[]): Promise<MessageDTO[]> {
  if (!messages.some((m) => m.poll || m.ask)) return messages;
  const named = (m: MessageDTO) => m.poll!.options.some((o) => o.voterIds);
  const [votes, states] = await Promise.all([
    myVotes(db, userId, messages.flatMap((m) => (m.poll && !named(m) ? [m.poll] : []))),
    myAskStates(db, userId, messages.flatMap((m) => (m.ask && !m.ask.people && m.authorId !== userId ? [m.id] : []))),
  ]);
  return messages.map((m) => ({
    ...m,
    ...(m.poll ? { poll: { ...m.poll, mine: votes.get(m.poll.id) ?? m.poll.options.filter((o) => o.voterIds?.includes(userId)).map((o) => o.id) } } : {}),
    ...(m.ask ? { ask: { ...m.ask, mine: states.get(m.id) ?? askMine(m.ask, m.authorId, userId) } } : {}),
  }));
}

/** Adjunto de una sola vista tal como lo ven todos: sin URL, nombre, onda ni transcripción. */
export const sealAttachment = (a: import('@tiecoms/contracts').AttachmentDTO): import('@tiecoms/contracts').AttachmentDTO => ({
  ...a, name: '', url: '', thumbUrl: null, provenance: null, ...(a.kind === 'voice' ? { waveform: null, transcript: null } : {}),
});

/** Reserva el siguiente event_seq. La fila de la conversación queda bloqueada hasta el commit. */
export async function appendEvent(c: Tx, conversationId: string, event: Omit<ConversationEvent, 'eventSeq'> & Record<string, unknown>, messageId: string | null = null) {
  const { rows } = await c.query(
    'UPDATE conversations SET last_event_seq = last_event_seq + 1 WHERE id = $1 RETURNING last_event_seq',
    [conversationId],
  );
  const eventSeq: number = rows[0].last_event_seq;
  const full = { ...event, eventSeq } as ConversationEvent;
  await c.query(
    'INSERT INTO conversation_events (conversation_id, event_seq, type, message_id, payload) VALUES ($1,$2,$3,$4,$5)',
    [conversationId, eventSeq, event.type, messageId, JSON.stringify(full)],
  );
  await enqueueOutbox(c, 'conv.event', full);
  return full;
}

/**
 * Inserta un mensaje dentro de una transacción ya autorizada (ver
 * migrations/002): seq bajo bloqueo de fila, evento durable, cursor y outbox en un viaje.
 */
export async function appendMessage(c: Tx, p: {
  conversationId: string; authorId: string; body: string; kind?: 'text' | 'system';
  clientMessageId?: string | null; replyTo?: string | null; mergedFrom?: string | null; forwarded?: ForwardedInfo | null;
  attachments?: import('@tiecoms/contracts').AttachmentDTO[] | null; hash?: Buffer | null; mentions?: import('@tiecoms/contracts').MentionDTO[] | null;
  topicId?: string | null; refs?: import('@tiecoms/contracts').MessageRefDTO[] | null;
  /** Una sola vista: el contenido real (body queda ''). */
  viewOnceBody?: string | null; displayBody?: string | null;
  /** CH125 Encuesta, petición de respuesta y alias: van en la fila y en el evento. */
  extra?: Pick<MessageDTO, 'poll' | 'ask' | 'anon'> | null;
}): Promise<MessageDTO> {
  const { rows } = await c.query('SELECT tiecoms_append_message($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) AS m', [
    p.conversationId, p.authorId, p.clientMessageId ?? null, p.kind ?? 'text', p.body, p.replyTo ?? null, p.mergedFrom ?? null,
    p.forwarded ? JSON.stringify(p.forwarded) : null, p.attachments?.length ? JSON.stringify(p.attachments) : null, p.hash ?? null,
    p.mentions?.length ? JSON.stringify(p.mentions) : null, p.topicId ?? null,
    p.refs?.length ? JSON.stringify(p.refs) : null, p.viewOnceBody ?? null, p.displayBody ?? null, p.extra ? JSON.stringify(p.extra) : null,
  ]);
  const m = rows[0].m as MessageDTO;
  if ((p.kind ?? 'text') === 'text') await queuePush(c, m.id, p.conversationId, p.authorId);
  return m;
}

async function findByClientId(conversationId: string, authorId: string, clientMessageId: string, db: Db = pool) {
  const { rows } = await db.query(
    'SELECT * FROM messages WHERE conversation_id = $1 AND author_id = $2 AND client_message_id = $3',
    [conversationId, authorId, clientMessageId],
  );
  return rows[0];
}

/** Hash de idempotencia: el texto y, si hay, los ids de adjuntos (propios y reenviados) en orden. */
export function contentHash(body: string, own: string[] = [], fwd: string[] = []) {
  return own.length || fwd.length ? sha256(`${body}\u001fatt:${own.join(',')}|fwd:${fwd.join(',')}`) : sha256(body);
}

function sameBody(row: any, input: { body: string; attachmentIds?: string[]; forwardAttachmentIds?: string[] }) {
  return Buffer.compare(row.body_sha256, contentHash(input.body, input.attachmentIds, input.forwardAttachmentIds)) === 0;
}

/**
 * Envío idempotente: reintentar con el mismo clientMessageId devuelve el mismo
 * mensaje; reutilizarlo con otro contenido se rechaza. El ACK sale solo tras el commit.
 */
/** Texto para citar la tarjeta de un correo o un WhatsApp compartido (mail.shared / wa.shared); null si no es una. */
export function cardExcerpt(body: string): string | null {
  if (!body.startsWith('{"k":"mail.shared"') && !body.startsWith('{"k":"wa.shared"')) return null;
  try {
    const p = JSON.parse(body);
    return p.k === 'mail.shared' ? `✉ ${p.subject || '(sin asunto)'}${p.from ? ` · ${p.from}` : ''}` : `WhatsApp${p.chatName ? ` · ${p.chatName}` : ''}: ${p.text ?? ''}`;
  } catch { return null; }
}

/**
 * Lo que la persona escribe en el chat (HTTP y socket). A diferencia de un programado, un agente o una integración:
 * primero tiene que contestar lo que le pidieron ahí, y al escribir el chat queda leído hasta su mensaje.
 */
export const sendFromPerson = (userId: string, conversationId: string, input: SendMessageInput) => sendMessage(userId, conversationId, input, undefined, undefined, true);

export async function sendMessage(userId: string, conversationId: string, raw: SendMessageInput,
  afterCreate?: (c: Tx, message: MessageDTO) => Promise<void>, existingTx?: Tx, fromPerson = false,
): Promise<{ message: MessageDTO; duplicate: boolean; droppedMentions?: string[] }> {
  // Encuesta: el texto lo arma el servidor, así las apps anteriores la leen y un reintento se reconoce igual.
  const input: SendMessageInput = raw.poll ? { ...raw, body: pollText({ question: raw.poll.question, options: raw.poll.options.map((text) => ({ text })) }) } : raw;
  if (input.poll && (input.attachmentIds?.length || input.forwardAttachmentIds?.length || input.forwarded || input.viewOnce)) throw badRequest('Una encuesta va sola, sin archivos ni reenvíos');
  if (input.ask && input.viewOnce) throw badRequest('Un mensaje de una sola vista no puede pedir confirmación');
  const existing = await findByClientId(conversationId, userId, input.clientMessageId, existingTx ?? pool);
  if (existing) {
    // Aun así revalida el acceso: un duplicado no debe filtrar datos a quien perdió permiso.
    await conversationAccess(existingTx ?? pool, userId, conversationId, 'read');
    if (!sameBody(existing, input)) throw conflict('clientMessageId reutilizado con otro contenido');
    return { message: forViewer(toMessageDTO(existing), userId), duplicate: true };
  }
  // Una sola vista: texto, fotos y notas de voz propias; nunca reenvíos (docs/TANDA-1.7.md §7).
  if (input.viewOnce && (input.forwarded || input.forwardAttachmentIds?.length)) throw badRequest('Un mensaje de una sola vista no puede ser un reenvío');
  try {
    let dropped: string[] = [];
    const run = async (c: Tx) => {
      const access = await conversationAccess(c, userId, conversationId, 'post', true);
      // Lo de una sola vista no cuenta como respuesta: se borra al verlo y no deja constancia.
      if (fromPerson && input.showsAsks) await requireAnswered(c, userId, conversationId, input.viewOnce ? null : input.replyTo);
      if (input.replyTo) {
        const { rowCount } = await c.query('SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2', [input.replyTo, conversationId]);
        if (!rowCount) throw badRequest('El mensaje citado no está en esta conversación');
      }
      if (input.topicId) {
        // Solo un tema activo del mismo chat (docs/TEMAS.md).
        const { rowCount } = await c.query('SELECT 1 FROM conversation_topics WHERE id = $1 AND conversation_id = $2 AND archived_at IS NULL', [input.topicId, conversationId]);
        if (!rowCount) throw badRequest('Ese tema no está activo en esta conversación');
      }
      let forwarded: ForwardedInfo | null = null;
      if (input.forwarded) {
        // Reenviar desde otra conversación exige poder leerla: no se puede atribuir contenido ajeno.
        const from = input.forwarded.fromConversationId ?? null;
        const src = from ? await conversationAccess(c, userId, from, 'read') : null;
        const originalId = input.forwarded.messageId ?? null;
        let quote: { messageSeq: number; excerpt: string } | null = null;
        if (originalId) {
          // «Responder en privado»: el mensaje original debe ser visible para quien responde.
          // El extracto lo pone el servidor desde el original (no lo declara el cliente).
          const o = src ? (await c.query('SELECT seq, body, kind, deleted_at, view_once FROM messages WHERE id = $1 AND conversation_id = $2', [originalId, from])).rows[0] : null;
          // También se responde en privado a la tarjeta de un correo o un WhatsApp compartido.
          const card = o?.kind === 'system' ? cardExcerpt(String(o.body)) : null;
          if (!o || o.seq <= src!.historyFromSeq || (o.kind !== 'text' && !card) || o.deleted_at) throw badRequest('El mensaje original no está en la conversación de origen');
          if (o.view_once) throw viewOnceConflict();
          const flat = (card ?? String(o.body)).replace(/\s+/g, ' ').trim();
          quote = { messageSeq: o.seq, excerpt: flat.length > 200 ? `${flat.slice(0, 199)}…` : flat };
        }
        forwarded = { source: input.forwarded.source, author: input.forwarded.author ?? null, sentAt: input.forwarded.sentAt ?? null, fromConversationId: from, messageId: originalId, ...(quote ?? {}) };
      }
      const claimed = await claimForMessage(c, userId, conversationId, input.attachmentIds ?? [], input.forwardAttachmentIds ?? []);
      const once = input.viewOnce === true;
      if (once && claimed.some((x) => x.dto.kind !== 'voice' && !x.dto.contentType.startsWith('image/'))) throw badRequest('Una sola vista solo aplica a texto, fotos y notas de voz');
      // En una sola vista no hay menciones, #grupos, enlaces indexados ni vista previa: nada del contenido sale de la fila.
      const mentions = once ? { mentions: [], dropped: (input.mentions ?? []).map((x) => x.userId), userIds: [], all: false } : await normalizeMentions(c, conversationId, userId, input.body, input.mentions, access);
      dropped = mentions.dropped;
      const refs = once ? [] : await normalizeRefs(c, userId, input.body, input.refs);
      const credits=[...new Set(claimed.map((x)=>x.dto.provenance?.attribution).filter((x):x is string=>!!x))];
      const displayBody=credits.length ? (credits.includes(input.body) ? '' : input.body) : null;
      const fullBody=credits.length ? [displayBody,...credits].filter(Boolean).join('\n\n') : input.body;
      const poll = input.poll ? draftPoll(input.poll) : null;
      const ask = input.ask ? await draftAsk(c, access, userId, input.ask) : null;
      const m = await appendMessage(c, {
        extra: poll || ask ? { ...(poll ? { poll: emptyPoll(poll) } : {}), ...(ask ? { ask: freshAsk(ask) } : {}) } : null,
        displayBody, conversationId, authorId: userId, body: once ? '' : fullBody, clientMessageId: input.clientMessageId, replyTo: input.replyTo ?? null, forwarded,
        attachments: claimed.map((x) => (once ? sealAttachment(x.dto) : x.dto)), hash: contentHash(input.body, input.attachmentIds, input.forwardAttachmentIds), mentions: mentions.mentions,
        topicId: input.topicId ?? null, refs, viewOnceBody: once ? fullBody : null,
      });
      if (claimed.length) await linkToMessage(c, m.id, claimed.map((x) => x.id));
      if (mentions.userIds.length) await saveMentions(c, m.id, conversationId, m.seq, mentions as any);
      if (poll) await savePoll(c, poll, { messageId: m.id });
      if (ask) await saveAsk(c, m, ask);
      // Contestar citando un mensaje que pedía respuesta (o confirmar que llegó) cumple con él, lo mande quien lo mande.
      if (input.replyTo && !once) await doneBy(c, { userId, conversationId, messageId: input.replyTo, how: 'reply', replyId: m.id, replyText: fullBody });
      // Lo que se reenvía sale desde otro chat: este no se ha abierto y sigue sin leer.
      if (fromPerson && !input.forwarded) await readOwn(c, userId, conversationId, m.seq);
      if (!once) {
        await indexLinks(c, { id: m.id, conversation_id: conversationId, seq: m.seq, author_id: userId, body: input.body, display_body:displayBody, attachments:claimed.map(x=>x.dto), created_at: m.createdAt });
        await queuePreview(c, m.id, displayBody ?? input.body);
      }
      // Datos asociados que deben quedar confirmados junto al mensaje (sin I/O externo).
      if (afterCreate) await afterCreate(c, m);
      // gg: su chat o @gg en cualquier chat (el worker responde; aquí solo se encola).
      await ggQueue(c, m);
      // Agentes miembro con webhook a quienes va dirigido (docs/AGENTES.md).
      await queueAgentEvents(c, m);
      return m;
    };
    const message = existingTx ? await run(existingTx) : await tx(run);
    return { message: forViewer(message, userId), duplicate: false, ...(dropped.length ? { droppedMentions: dropped } : {}) };
  } catch (err: any) {
    // Dos reintentos simultáneos: el segundo choca con la restricción única y devuelve el primero.
    if (!existingTx && err?.code === '23505') {
      const row = await findByClientId(conversationId, userId, input.clientMessageId);
      if (row && sameBody(row, input)) return { message: forViewer(toMessageDTO(row), userId), duplicate: true };
      if (row) throw conflict('clientMessageId reutilizado con otro contenido');
    }
    throw err;
  }
}

export async function listMessages(userId: string, conversationId: string, before: number | undefined, limit: number) {
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  const { rows } = await pool.query(
    `SELECT m.*, CASE WHEN hs.user_id IS NOT NULL THEN u.name END AS historical_author_name
       FROM messages m LEFT JOIN historical_author ha ON ha.user_id=m.author_id
       LEFT JOIN historical_author_scope hs ON hs.user_id=ha.user_id AND hs.conversation_id=m.conversation_id
       LEFT JOIN users u ON u.id=ha.user_id AND u.disabled_at IS NOT NULL
      WHERE m.conversation_id = $1 AND m.seq > $2 AND ($3::bigint IS NULL OR m.seq < $3)
      ORDER BY m.seq DESC LIMIT $4`,
    [conversationId, a.historyFromSeq, before ?? null, limit],
  );
  const messages = await withMine(pool, userId, rows.reverse().map((r) => forViewer(toMessageDTO(r), userId)));
  return { messages, hasMore: rows.length === limit && (messages[0]?.seq ?? 0) > a.historyFromSeq + 1, lastEventSeq: a.lastEventSeq };
}

const withCurrentText = ({ displayBody: _d, refs: _r, ...old }: MessageDTO, now: MessageDTO): MessageDTO => ({
  ...old, body: now.body, ...(now.displayBody !== undefined ? { displayBody: now.displayBody } : {}), mentions: now.mentions, ...(now.refs ? { refs: now.refs } : {}),
  linkPreview: now.linkPreview, linkPreviews: now.linkPreviews, editedAt: now.editedAt,
});

export async function listEvents(userId: string, conversationId: string, after: number, limit: number): Promise<EventsPage> {
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  if (a.lastEventSeq - after > MAX_CATCHUP_EVENTS) return { events: [], resetRequired: true, lastEventSeq: a.lastEventSeq };
  const { rows } = await pool.query(
    `SELECT e.payload, m.seq AS message_seq, m.id AS message_id, m.author_id AS message_author_id,
            (SELECT mm.seq FROM shared_emails sm JOIN messages mm ON mm.id = sm.message_id WHERE e.type = 'mail.updated' AND sm.id = (e.payload->'email'->>'id')::uuid) AS mail_seq,
            (k.ended_at IS NOT NULL AND NOT ${sinceEntered('me', 'k')} AND NOT EXISTS (SELECT 1 FROM call_participants p WHERE p.call_id = k.id AND p.user_id = $4)) AS call_before,
            m.deleted_at AS message_deleted_at, CASE WHEN m.edited_at IS NOT NULL AND m.deleted_at IS NULL THEN to_jsonb(m) END AS edited, iv.visibility AS issue_visibility,
            CASE WHEN hs.user_id IS NOT NULL THEN hu.name END AS historical_author_name FROM conversation_events e
       LEFT JOIN messages m ON m.id = e.message_id
       LEFT JOIN historical_author ha ON ha.user_id=m.author_id
       LEFT JOIN historical_author_scope hs ON hs.user_id=ha.user_id AND hs.conversation_id=m.conversation_id
       LEFT JOIN users hu ON hu.id=ha.user_id AND hu.disabled_at IS NOT NULL
       LEFT JOIN issues iv ON e.type = 'issue.updated' AND iv.id = (e.payload->'issue'->>'id')::uuid
       LEFT JOIN calls k ON e.type = 'call.updated' AND k.id = (e.payload->'call'->>'id')::uuid
       LEFT JOIN conversation_memberships me ON me.conversation_id = e.conversation_id AND me.user_id = $4
      WHERE e.conversation_id = $1 AND e.event_seq > $2 ORDER BY e.event_seq LIMIT $3`,
    [conversationId, after, limit, userId],
  );
  // Los eventos de mensajes, correos y llamadas terminadas de antes del historial concedido se omiten; su seq igual avanza el cursor (en vivo, `enteredLater`).
  const events = rows.map((r) => {
    if ((r.message_seq !== null && r.message_seq <= a.historyFromSeq) || (r.mail_seq !== null && r.mail_seq <= a.historyFromSeq) || r.call_before) {
      return { type: 'redacted', conversationId, eventSeq: r.payload.eventSeq } as ConversationEvent;
    }
    // Un mensaje eliminado después no reenvía su contenido anterior al ponerse al día.
    if (r.message_deleted_at && r.payload.message) {
      return { ...r.payload, message: { ...r.payload.message, body: '', attachments: [], mentions: [], linkPreview: null, linkPreviews: [], reactions: [], poll: null, ask: null, deletedAt: new Date(r.message_deleted_at).toISOString() } } as ConversationEvent;
    }
    if (r.payload.message?.attachments?.length) r.payload = { ...r.payload, message: { ...r.payload.message, attachments: r.payload.message.attachments.map(withPoster) } };
    // Uno corregido viaja con el texto de ahora: lo que decía antes ya no se le muestra a nadie.
    if (r.edited && r.payload.message?.id === r.message_id) r.payload = { ...r.payload, message: withCurrentText(r.payload.message, toMessageDTO(r.edited)) };
    // Un asunto que después quedó restringido no se reenvía por la conversación al ponerse al día.
    if (r.payload.type === 'issue.updated' && r.issue_visibility && r.issue_visibility !== 'all') {
      return { type: 'redacted', conversationId, eventSeq: r.payload.eventSeq } as ConversationEvent;
    }
    if (r.historical_author_name && r.payload.message && r.payload.message.id===r.message_id && r.payload.message.authorId===r.message_author_id) {
      return { ...r.payload, message: { ...r.payload.message, historicalAuthor: { id:r.message_author_id, name:r.historical_author_name, kind:'agent' } } } as ConversationEvent;
    }
    return r.payload as ConversationEvent;
  });
  // Al ponerse al día sí se sabe quién pide: lo mío va incluido, para no quedarse con un voto viejo.
  const personal = events.flatMap((e) => ('message' in e && (e.message.poll || e.message.ask) ? [e.message] : []));
  if (personal.length) {
    const mine = await withMine(pool, userId, personal);
    let i = 0;
    for (const [n, e] of events.entries()) if ('message' in e && (e.message.poll || e.message.ask)) events[n] = { ...e, message: mine[i++]! };
  }
  return { events, resetRequired: false, lastEventSeq: a.lastEventSeq };
}

/**
 * A quiénes no les toca un evento en vivo: hablan de algo de antes de que entraran «desde ahora» (una reacción, una corrección, un comentario a un
 * correo) y llevan el texto entero.
 */
export async function enteredLater(e: ConversationEvent): Promise<string[]> {
  const seq = e.type === 'message.updated' ? e.message.seq
    : e.type === 'mail.updated' ? (await pool.query('SELECT m.seq FROM shared_emails s JOIN messages m ON m.id = s.message_id WHERE s.id = $1', [e.email.id])).rows[0]?.seq : null;
  if (seq == null) return [];
  return (await pool.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL AND history_from_seq >= $2', [e.conversationId, seq])).rows.map((r) => r.user_id);
}

/**
 * Cuándo leyó. Donde se puede escribir sin nombre se guarda solo el día: quien acaba de leer suele ser quien acaba de
 * escribir. `$1` es el chat.
 */
const READ_AT = "CASE WHEN EXISTS (SELECT 1 FROM anon_rooms ar WHERE ar.conversation_id = $1) THEN date_trunc('day', now()) ELSE now() END";

/**
 * Escribir en un chat deja leído lo anterior, como en cualquier mensajería: antes, quien contestaba sin bajar hasta el
 * final seguía viendo el chat con decenas de mensajes por leer. Las menciones que no vio siguen en su bandeja. Lo que la
 * persona marcó «no leído» para volver después se queda así: eso solo lo quita leer.
 */
async function readOwn(c: Tx, userId: string, conversationId: string, seq: number) {
  if ((await c.query('SELECT 1 FROM read_cursors WHERE conversation_id = $1 AND user_id = $2 AND kept_unread', [conversationId, userId])).rowCount) return;
  const seen = await unseenAsks(c, userId, conversationId, seq);
  const { rows } = await c.query(
    `INSERT INTO read_cursors (conversation_id, user_id, last_read_seq, revision, updated_at) VALUES ($1,$2,$3,1,${READ_AT})
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = EXCLUDED.last_read_seq, updated_at = EXCLUDED.updated_at, revision = read_cursors.revision + 1
       WHERE read_cursors.last_read_seq < EXCLUDED.last_read_seq AND NOT read_cursors.kept_unread RETURNING revision`, [conversationId, userId, seq]);
  if (rows[0]) await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'read.updated', conversationId, seq, readRevision: Number(rows[0].revision), unreadMentions: 0 } });
  if (seen.length) await seenBy(c, userId, conversationId, seen);
}

export async function markRead(userId: string, conversationId: string, seq: number) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, 'read');
    const target = Math.max(a.historyFromSeq, Math.min(seq, a.lastMessageSeq));
    // Quien pidió confirmación ve que ya lo leyeron. El chat se bloquea antes que el cursor, en el mismo orden que el envío.
    const asks = a.oversight ? [] : await unseenAsks(c, userId, conversationId, target);
    if (asks.length) await c.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [conversationId]);
    const { rows } = await c.query(
      `INSERT INTO read_cursors (conversation_id, user_id, last_read_seq, revision, updated_at) VALUES ($1,$2,$3,1,${READ_AT})
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = GREATEST(read_cursors.last_read_seq, EXCLUDED.last_read_seq), updated_at = EXCLUDED.updated_at, revision=read_cursors.revision+1,
         kept_unread = read_cursors.kept_unread AND EXCLUDED.last_read_seq <= read_cursors.last_read_seq
       RETURNING last_read_seq, revision`,
      [conversationId, userId, target],
    );
    const lastRead: number = rows[0].last_read_seq;
    await markMentionsRead(c, userId, conversationId, lastRead);
    // La «@» de la lista la decide el servidor: leer hasta la mención la quita aunque haya mensajes después.
    const unreadMentions = await unreadMentionsCount(c, userId, conversationId, Math.max(lastRead, a.historyFromSeq));
    // Sincroniza los no leídos entre los dispositivos de la misma cuenta.
    await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'read.updated', conversationId, seq: lastRead, readRevision: Number(rows[0].revision), unreadMentions } });
    if (asks.length) await seenBy(c, userId, conversationId, asks);
    return { lastReadSeq: lastRead, readRevision: Number(rows[0].revision), unreadMentions };
  });
}

/**
 * «Marcar como leído» desde la lista: el grupo y sus conversaciones derivadas (hilos, ramas, internas)
 * donde participo, cada una hasta el seq que el cliente vio (no se tragan mensajes que llegaron después).
 * Los sidechats (derive_kind 'side') viven en DMs y se marcan aparte.
 */
export async function markTreeRead(userId: string, rootId: string, items: { conversationId: string; seq: number }[]) {
  await conversationAccess(pool, userId, rootId, 'read');
  const ids = [...new Set(items.map((i) => i.conversationId))];
  const { rows } = await pool.query(
    `SELECT c.id FROM conversations c JOIN conversation_memberships cm ON cm.conversation_id = c.id AND cm.user_id = $1 AND cm.removed_at IS NULL
      WHERE c.id = ANY($2) AND (c.id = $3 OR (c.parent_conversation_id = $3 AND COALESCE(c.derive_kind, '') <> 'side'))`,
    [userId, ids, rootId],
  );
  const allowed = new Set(rows.map((r) => r.id as string));
  const out: { conversationId: string; lastReadSeq: number;readRevision:number }[] = [];
  for (const it of items) {
    if (!allowed.has(it.conversationId)) continue;
    const r = await markRead(userId, it.conversationId, it.seq);
    out.push({ conversationId: it.conversationId, lastReadSeq: r.lastReadSeq,readRevision:r.readRevision });
  }
  return { marked: out };
}

// ---------- Editar, eliminar, no leído, fijar ----------
/** Lo que se trajo arrastrando a un chat (un correo o un mensaje de WhatsApp): entra como mensaje de sistema de quien lo trajo. */
const SHARED_KINDS = new Set(['mail.shared', 'wa.shared']);
export function sharedKind(m: { kind: string; body: string }): string | null {
  if (m.kind !== 'system') return null;
  try { const k = JSON.parse(m.body)?.k; return typeof k === 'string' && SHARED_KINDS.has(k) ? k : null; } catch { return null; }
}

/** `shared`: también lo que la persona trajo arrastrando (solo para borrarlo; no se edita). */
async function ownMessage(c: Tx, userId: string, messageId: string, shared = false) {
  const { rows } = await c.query('SELECT * FROM messages WHERE id = $1', [messageId]);
  const m = rows[0];
  if (!m) throw notFound('Mensaje');
  const access = await conversationAccess(c, userId, m.conversation_id, 'post', true);
  if (m.author_id !== userId || !(m.kind === 'text' || (shared && sharedKind(m)))) throw forbidden('Solo puedes cambiar tus propios mensajes');
  if (m.deleted_at) throw conflict('El mensaje ya fue eliminado');
  return Object.assign(m, { access });
}

async function editableMessage(c: Tx, userId: string, messageId: string) {
  const m = await ownMessage(c, userId, messageId);
  if (m.view_once) throw viewOnceConflict();
  return m;
}

export async function editMessage(userId: string, messageId: string, body: string, mentionsInput?: { userId: string; start: number; length: number }[],
  refsInput?: { conversationId: string; start: number; length: number }[]) {
  return tx(async (c) => {
    const m = await editableMessage(c, userId, messageId);
    if (m.poll) throw conflict('Una encuesta no se puede editar: ciérrala y haz otra');
    if (m.ask) await ensureEditable(c, messageId);
    // Menciones: las nuevas si llegan; si no llegan y el texto cambió, las anteriores ya no apuntan bien y se quitan.
    const mentions = await normalizeMentions(c, m.conversation_id, userId, body, mentionsInput ?? (body === m.body ? m.mentions ?? [] : []), m.access);
    await saveMentions(c, messageId, m.conversation_id, m.seq, mentions);
    // Otro texto, otra vista previa: se quita la anterior y el worker lee el enlace nuevo.
    // #grupos: igual que las menciones (las nuevas si llegan; si el texto cambió sin refs, se quitan).
    const refs = await normalizeRefs(c, userId, body, refsInput ?? (body === m.body ? m.refs ?? [] : []));
    const credits=[...new Set((m.attachments ?? []).map((x:any)=>x.provenance?.attribution).filter((x:any)=>!!x))] as string[];
    const displayBody=credits.length ? (credits.includes(body) ? '' : body) : null;
    const fullBody=credits.length ? [displayBody,...credits].filter(Boolean).join('\n\n') : body;
    const { rows } = await c.query('UPDATE messages SET body = $2, display_body=$6, body_sha256 = $3, edited_at = now(), link_preview = NULL, link_previews = NULL, mentions = $4, refs = $5 WHERE id = $1 RETURNING *',
      [messageId, fullBody, sha256(body), mentions.mentions.length ? JSON.stringify(mentions.mentions) : null, refs.length ? JSON.stringify(refs) : null, displayBody]);
    await indexLinks(c, rows[0]);
    await queuePreview(c, messageId, displayBody ?? body);
    const message = toMessageDTO(rows[0]);
    await appendEvent(c, m.conversation_id, { type: 'message.updated', conversationId: m.conversation_id, message }, messageId);
    return message;
  });
}

export const deleteMessage = (userId: string, messageId: string) => tx(async (c) => wipeMessage(c, await ownMessage(c, userId, messageId, true)));

/** Quita un mensaje ya autorizado: lo borra quien lo escribió, o quien administra el grupo si es anónimo (anon-chat.ts). */
export async function wipeMessage(c: Tx, m: any): Promise<MessageDTO> {
  const messageId: string = m.id;
  // Lo traído arrastrando (correo o WhatsApp): la tarjeta, su hilo de comentarios y sus respuestas dejan de existir para todos.
  if (sharedKind(m)) await c.query('DELETE FROM shared_emails WHERE message_id = $1', [messageId]);
  if (m.ask) await dropAsk(c, m.conversation_id, messageId);
  if (m.poll) await c.query('DELETE FROM polls WHERE message_id = $1', [messageId]);
  // En uno anónimo no se guarda cuándo se quitó: la hora juntaría lo que una persona borra seguido.
  // Borrado lógico: se conserva el orden y queda la marca; el contenido deja de servirse. Queda como texto
  // borrado para que todas las apps (web, escritorio, iOS, Android) lo pinten como «Mensaje eliminado».
  const { rows } = await c.query("UPDATE messages SET kind = 'text', body = '', attachments = NULL, mentions = NULL, refs = NULL, view_once_body = NULL, link_preview = NULL, link_previews = NULL, poll = NULL, ask = NULL, reactions = NULL, external_reactions = NULL, deleted_at = CASE WHEN anon IS NULL THEN now() ELSE created_at END WHERE id = $1 RETURNING *", [messageId]);
  await c.query('DELETE FROM message_mentions WHERE message_id = $1', [messageId]);
  await c.query('DELETE FROM message_reactions WHERE message_id = $1', [messageId]);
  await dropLinks(c, messageId);
  await hideForMessage(c, messageId);
  await c.query('DELETE FROM message_pins WHERE message_id = $1', [messageId]);
  const message = toMessageDTO(rows[0]);
  await appendEvent(c, m.conversation_id, { type: 'message.updated', conversationId: m.conversation_id, message }, messageId);
  return message;
}

/** Marca como no leído desde un mensaje: el cursor queda justo antes de él. */
export async function markUnread(userId: string, conversationId: string, seq: number) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, 'read');
    const target = Math.max(a.historyFromSeq, Math.min(seq, a.lastMessageSeq) - 1);
    const read = await c.query(
      `INSERT INTO read_cursors (conversation_id, user_id, last_read_seq, revision, updated_at, kept_unread) VALUES ($1,$2,$3,1,${READ_AT},$4)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = EXCLUDED.last_read_seq, updated_at = EXCLUDED.updated_at, revision=read_cursors.revision+1, kept_unread = EXCLUDED.kept_unread RETURNING revision`,
      [conversationId, userId, target, target < a.lastMessageSeq],
    );
    await c.query('UPDATE message_mentions SET read_at = NULL WHERE user_id = $1 AND conversation_id = $2 AND seq > $3', [userId, conversationId, target]);
    await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'read.updated', conversationId, seq: target, readRevision: Number(read.rows[0].revision) } });
    return { lastReadSeq: target, readRevision: Number(read.rows[0].revision) };
  });
}

async function pinIds(c: Tx | typeof pool, conversationId: string) {
  const { rows } = await c.query('SELECT message_id FROM message_pins WHERE conversation_id = $1 ORDER BY pinned_at DESC', [conversationId]);
  return rows.map((r) => r.message_id as string);
}

export async function setPin(userId: string, messageId: string, pinned: boolean) {
  return tx(async (c) => {
    const { rows } = await c.query('SELECT conversation_id, seq, kind, deleted_at, view_once FROM messages WHERE id = $1', [messageId]);
    const m = rows[0];
    if (!m) throw notFound('Mensaje');
    const a = await conversationAccess(c, userId, m.conversation_id, 'post', true);
    if (m.view_once && pinned) throw viewOnceConflict();
    if (m.seq <= a.historyFromSeq || m.kind !== 'text' || m.deleted_at) throw badRequest('Ese mensaje no se puede fijar');
    if (pinned) await c.query('INSERT INTO message_pins (conversation_id, message_id, pinned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [m.conversation_id, messageId, userId]);
    else await c.query('DELETE FROM message_pins WHERE conversation_id = $1 AND message_id = $2', [m.conversation_id, messageId]);
    const messageIds = await pinIds(c, m.conversation_id);
    await appendEvent(c, m.conversation_id, { type: 'pins.changed', conversationId: m.conversation_id, messageIds });
    return { messageIds };
  });
}

/** Mensajes fijados visibles para la persona (respeta su historial). */
export async function listPins(userId: string, conversationId: string) {
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  const { rows } = await pool.query(
    `SELECT m.*, CASE WHEN hs.user_id IS NOT NULL THEN u.name END AS historical_author_name
       FROM message_pins p JOIN messages m ON m.id = p.message_id
       LEFT JOIN historical_author ha ON ha.user_id=m.author_id
       LEFT JOIN historical_author_scope hs ON hs.user_id=ha.user_id AND hs.conversation_id=m.conversation_id
       LEFT JOIN users u ON u.id=ha.user_id AND u.disabled_at IS NOT NULL
      WHERE p.conversation_id = $1 AND m.seq > $2 AND m.deleted_at IS NULL ORDER BY p.pinned_at DESC`,
    [conversationId, a.historyFromSeq],
  );
  return withMine(pool, userId, rows.map((r) => forViewer(toMessageDTO(r), userId)));
}

/** Only exact server-verified credit text is technical metadata. Arbitrary GIF prefixes/comments stay text. */
export function creditFreeBody(body: string, attachments?: any[] | null) { return attachments?.some((a) => a.provenance?.version === 1 && a.provenance.attribution === body) ? '' : body; }

/** Directed load is bounded and applies the same membership/history and one-view sealing as normal pages. */
export async function messagesAround(userId: string, conversationId: string, target: { messageId?: string; seq?: number }, limit = 50) {
  const a = await conversationAccess(pool,userId,conversationId,'read');
  const found = await pool.query('SELECT seq FROM messages WHERE conversation_id=$1 AND seq>$2 AND (($3::uuid IS NOT NULL AND id=$3) OR ($4::bigint IS NOT NULL AND seq=$4))',[conversationId,a.historyFromSeq,target.messageId ?? null,target.seq ?? null]);
  if (!found.rows[0]) throw notFound('Mensaje');
  const seq = Number(found.rows[0].seq), half = Math.floor(limit / 2);
  const rows = await pool.query(`SELECT m.*, CASE WHEN hs.user_id IS NOT NULL THEN u.name END AS historical_author_name FROM (
    (SELECT * FROM messages WHERE conversation_id=$1 AND seq>$2 AND seq<$3 ORDER BY seq DESC LIMIT $4)
    UNION ALL (SELECT * FROM messages WHERE conversation_id=$1 AND seq>=$3 ORDER BY seq ASC LIMIT $5)
  ) m LEFT JOIN historical_author ha ON ha.user_id=m.author_id
       LEFT JOIN historical_author_scope hs ON hs.user_id=ha.user_id AND hs.conversation_id=m.conversation_id
      LEFT JOIN users u ON u.id=ha.user_id AND u.disabled_at IS NOT NULL ORDER BY m.seq`, [conversationId,a.historyFromSeq,seq,half,limit-half]);
  return { messages: await withMine(pool,userId,rows.rows.map((r)=>forViewer(toMessageDTO(r),userId))), hasMore: Number(rows.rows[0]?.seq ?? 0)>a.historyFromSeq+1, lastEventSeq:a.lastEventSeq };
}
