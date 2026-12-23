import type { Server as HttpServer } from 'node:http';
import pg from 'pg';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/postgres-adapter';
import { SOCKET_EVENTS, SendMessageInput } from '@tiecoms/contracts';
import { config, pgSsl } from './config.ts';
import { pool } from './db.ts';
import { ApiError } from './errors.ts';
import { letsAnon } from './modules/anon-rooms.ts';
import { sessionActive } from './modules/auth.ts';
import { enteredLater, sendFromPerson } from './modules/messages.ts';
import * as presence from './modules/presence.ts';
import { verifyAccess } from './security.ts';

const BATCH = 200;
/** Sigue en el espacio del chat (los directos no tienen). Con `c`, `m` y `wm` (LEFT JOIN) en la consulta. */
const IN_SPACE = '(c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())))';

export function createRealtime(httpServer: HttpServer) {
  const io = new Server(httpServer, {
    path: '/api/socket.io',
    // WebSocket primero; long-polling como respaldo para redes corporativas.
    transports: ['websocket', 'polling'],
    cors: { origin: [config.publicOrigin, ...config.extraOrigins], credentials: true },
    pingInterval: 20_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 64 * 1024,
  });
  // Reparte emisiones entre nodos vía PostgreSQL: escalar a N instancias no requiere Redis.
  // Pool propio y pequeño: el LISTEN del adaptador nunca compite con las peticiones.
  const adapterPool = new pg.Pool({ connectionString: config.databaseUrl, ssl: pgSsl(), max: 2, application_name: 'tiecoms-sio-adapter' });
  adapterPool.on('error', (e) => console.error('[sio-adapter] pool', e.message));
  adapterPool.on('connect', (c) => {
    c.on('error', (e) => console.error('[sio-adapter] cliente', e.message));
    // El adaptador se reconecta pero no devuelve la conexión que se le cayó. Con dos cupos bastaba un corte de la base para llenarlos:
    // el API seguía «sano» y los mensajes en vivo no volvían hasta reiniciarlo.
    c.on('end', () => { try { c.release(true); } catch { /* Ya estaba devuelta. */ } });
  });
  io.adapter(createAdapter(adapterPool, { tableName: 'socket_io_attachments', channelPrefix: 'tiecoms_sio', errorHandler: (e) => console.error('[sio-adapter]', e.message) }));

  io.use(async (socket, next) => {
    try {
      const token = String(socket.handshake.auth?.token ?? '');
      const claims = await verifyAccess(token);
      if (!(await sessionActive(claims.sid))) return next(new Error('unauthorized'));
      socket.data.userId = claims.sub;
      socket.data.sessionId = claims.sid;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', async (socket) => {
    const userId: string = socket.data.userId;
    socket.join([`user:${userId}`, `session:${socket.data.sessionId}`]);
    // Reautoriza al conectar: nunca restaura salas antiguas sin comprobar acceso.
    let rows: { conversation_id: string }[];
    try {
      ({ rows } = await pool.query(
      `SELECT m.conversation_id FROM conversation_memberships m JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id
        WHERE m.user_id = $1 AND m.removed_at IS NULL AND c.archived_at IS NULL
          AND ${IN_SPACE}`,
      [userId],
      ));
    } catch (e: any) {
      console.error('[socket] no pude cargar salas', e.message);
      socket.disconnect(true);
      return;
    }
    socket.join(rows.map((r) => `conv:${r.conversation_id}`));

    // Antes de avisar «ready»: la app manda lo pendiente apenas lo recibe, y un envío sin quien lo escuche se perdería.
    socket.on(SOCKET_EVENTS.send, async (raw: unknown, ack?: (r: unknown) => void) => {
      try {
        const { conversationId, ...rest } = (raw ?? {}) as { conversationId: string };
        const input = SendMessageInput.parse(rest);
        const out = await sendFromPerson(userId, String(conversationId), input);
        ack?.({ ok: true, message: out.message, duplicate: out.duplicate, ...(out.droppedMentions ? { droppedMentions: out.droppedMentions } : {}) });
      } catch (e: any) {
        const code = e instanceof ApiError ? e.code : e?.name === 'ZodError' ? 'bad_request' : 'internal';
        ack?.({ ok: false, error: { code, message: e instanceof ApiError ? e.message : 'No se pudo enviar', ...(e instanceof ApiError && e.details ? { status: e.status, details: e.details } : {}) } });
      }
    });

    let lastTyping = 0;
    socket.on(SOCKET_EVENTS.typing, async (raw: { conversationId?: string }) => {
      const room = `conv:${raw?.conversationId}`;
      const now = Date.now();
      // Efímero: se descarta bajo presión y nunca se persiste.
      if (!socket.rooms.has(room) || now - lastTyping < 2000) return;
      lastTyping = now;
      // Donde se puede escribir en anónimo no se dice quién está escribiendo: delataría de quién es el mensaje que sigue.
      try { if (await letsAnon(raw.conversationId!)) return; } catch { return; }
      socket.volatile.to(room).emit(SOCKET_EVENTS.typing, { conversationId: raw.conversationId, userId });
    });
    socket.emit('ready', { rooms: rows.length });

    // Presencia (CH092): escritorio, web o móvil según la sesión; la web dice si está a la vista con «presence.focus».
    // A todos los clientes de la persona se les avisa si hay escritorio abierto o una pestaña a la vista («devices»).
    const sessionId: string = socket.data.sessionId;
    const announce = async () => { try { io.to(`user:${userId}`).emit('devices', await presence.devicesState(userId)); } catch {} };
    let kind: presence.ClientKind = 'web';
    try {
      const { rows: s } = await pool.query('SELECT platform FROM sessions WHERE id = $1', [sessionId]);
      kind = presence.kindOf(s[0]?.platform);
      await presence.addSocket(socket.id, sessionId, userId, kind, socket.handshake.auth?.focused === true, socket.handshake.auth?.alerts === true);
      if (kind === 'desktop' || socket.handshake.auth?.focused === true) await announce();
      else socket.emit('devices', await presence.devicesState(userId));
    } catch (e: any) { console.error('[presence] alta', e.message); }
    socket.on('presence.focus', async (raw: { focused?: unknown }) => {
      try { if (kind === 'web' && (await presence.setFocused(socket.id, raw?.focused === true))) await announce(); } catch {}
    });
    // CH093: el escritorio cuenta si el sistema le deja mostrar notificaciones (y lo vuelve a contar si cambia).
    socket.on('presence.alerts', async (raw: { alerts?: unknown }) => {
      try { if (await presence.setAlerts(socket.id, raw?.alerts === true)) await announce(); } catch {}
    });
    socket.on('disconnect', async () => {
      try { await presence.removeSocket(socket.id); await announce(); } catch {}
    });
  });

  // ---------- Despachador del outbox ----------
  async function publish(topic: string, p: any) {
    switch (topic) {
      case 'conv.event': {
        const later = (await enteredLater(p)).map((u) => `user:${u}`);
        io.to(`conv:${p.conversationId}`).except(later).emit(SOCKET_EVENTS.conversationEvent, p);
        // Como al ponerse al día: se enteran de que pasó algo, no de qué.
        if (later.length) io.to(later).emit(SOCKET_EVENTS.conversationEvent, { type: 'redacted', conversationId: p.conversationId, eventSeq: p.eventSeq });
        break;
      }
      case 'account.event':
        if(p.event?.type==='wa.inbox' && p.event.chat?.hidden!==true) {
          const chat=p.event.chat;
          const visible=await pool.query('SELECT wa_chat_visible($1,$2) AS visible',[chat.accountId,chat.jid]);
          if(!visible.rows[0]?.visible) break;
        }
        io.to((p.userIds as string[]).map((u) => `user:${u}`)).emit(SOCKET_EVENTS.accountEvent, p.event);
        break;
      // Aviso de cuenta para todos los que están en un chat, sin nombrarlos uno por uno (comunidades y espacio anónimo).
      case 'room.account':
        io.to(`conv:${p.conversationId}`).emit(SOCKET_EVENTS.accountEvent, p.event);
        break;
      case 'rooms.join': {
        // Entre el cambio y este aviso la pudieron sacar: entra a la sala solo quien está en el chat ahora.
        const { rows } = await pool.query(
          `SELECT m.user_id FROM conversation_memberships m JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
             LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id
            WHERE m.conversation_id = $1 AND m.user_id = ANY($2) AND m.removed_at IS NULL AND ${IN_SPACE}`, [p.conversationId, p.userIds]);
        if (rows.length) io.in(rows.map((r) => `user:${r.user_id}`)).socketsJoin(`conv:${p.conversationId}`);
        break;
      }
      case 'rooms.leave':
        io.in((p.userIds as string[]).map((u) => `user:${u}`)).socketsLeave(`conv:${p.conversationId}`);
        break;
      case 'session.revoke':
        io.in(`session:${p.sessionId}`).disconnectSockets(true);
        break;
      default:
        console.warn('[outbox] tópico desconocido', topic);
    }
  }

  async function batch(): Promise<number> {
    let c: pg.PoolClient | null = null;
    try {
      c = await pool.connect();
      await c.query('BEGIN');
      // SKIP LOCKED: varias instancias del API pueden despachar sin pisarse.
      const { rows } = await c.query(
        'SELECT id, topic, payload FROM outbox WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED',
        [BATCH],
      );
      for (const r of rows) await publish(r.topic, r.payload);
      // Un «leído» o un voto no se guarda ni un minuto después de avisarlo: diría quién leyó o votó, y a qué hora.
      const gone = rows.filter((r) => r.topic === 'account.event' && ['read.updated', 'poll.voted'].includes(r.payload?.event?.type)).map((r) => r.id);
      if (gone.length) await c.query('DELETE FROM outbox WHERE id = ANY($1)', [gone]);
      if (rows.length > gone.length) await c.query('UPDATE outbox SET dispatched_at = now(), attempts = attempts + 1 WHERE id = ANY($1)', [rows.map((r) => r.id)]);
      await c.query('COMMIT');
      return rows.length;
    } catch (e: any) {
      await c?.query('ROLLBACK').catch(() => {});
      console.error('[outbox] fallo al despachar', e.message);
      return 0;
    } finally {
      c?.release();
    }
  }

  let running = false;
  let again = false;
  async function drain() {
    if (running) { again = true; return; }
    running = true;
    try {
      do { again = false; if ((await batch()) === BATCH) again = true; } while (again);
    } finally { running = false; }
  }

  let listener: pg.Client | null = null;
  let stopped = false;
  async function listen() {
    if (stopped) return;
    listener = new pg.Client({ connectionString: config.databaseUrl, ssl: pgSsl(), application_name: 'tiecoms-outbox-listen' });
    listener.on('notification', () => void drain());
    listener.on('error', (e) => {
      console.error('[outbox] LISTEN perdió conexión', e.message);
      listener?.end().catch(() => {});
      setTimeout(listen, 2000);
    });
    try {
      await listener.connect();
      await listener.query('LISTEN tiecoms_outbox');
      void drain();
    } catch (e: any) {
      console.error('[outbox] no pude escuchar', e.message);
      setTimeout(listen, 2000);
    }
  }
  void listen();
  // Barrido de respaldo: NOTIFY es solo un despertador.
  const sweep = setInterval(() => void drain(), 2000);
  // Latido de la presencia de los sockets de este proceso (CH092).
  const heartbeat = setInterval(() => { presence.touch([...io.of('/').sockets.keys()]).catch((e) => console.error('[presence] latido', e.message)); }, 60_000);

  return {
    io,
    async close() {
      stopped = true;
      clearInterval(sweep);
      clearInterval(heartbeat);
      await listener?.end().catch(() => {});
      await new Promise<void>((r) => io.close(() => r()));
      await adapterPool.end().catch(() => {});
    },
  };
}
