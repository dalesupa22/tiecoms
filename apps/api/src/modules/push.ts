/**
 * Notificaciones push: registro del token por sesión y envío desde el worker.
 * Reciben: participantes activos que no son el autor, sin la conversación silenciada,
 * sin «No molestar» activo, sin bloqueo con el autor, en todas sus sesiones activas con token.
 * Payload (APNs y FCM) en docs/PUSH.md.
 */
import { companyNames, moneyText, stripChatFormat, type AnonAliasDTO, type PushData } from '@tiecoms/contracts';
import { pool, tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { allowedPushEndpoint, sendApns, sendFcm, sendWebPush, webPushConfig, type PushResult } from '../push-transport.ts';
import { webPushQuiet } from './presence.ts';
import { safePushReason } from '../push-reason.ts';
import { notWrittenBy } from './anon-chat.ts';
import { summarize, summaryText } from './attachments.ts';
import { visibleWaChatSql } from './wa-privacy.ts';
import { VISIBLE } from './issues.ts';

type Lang = 'es' | 'en';

export async function registerToken(sessionId: string, input: { provider: 'apns' | 'fcm' | 'apns_voip'; token: string; environment: 'sandbox' | 'production'; lang?: Lang; badge?: 'chats' }, acceptLanguage?: string) {
  const lang: Lang = input.lang ?? (/^\s*en\b/i.test(acceptLanguage ?? '') ? 'en' : 'es');
  const voip = input.provider === 'apns_voip';
  await tx(async (c) => {
    // Un token por sesión: el anterior de esta sesión se reemplaza; si el token venía de
    // otra sesión (se volvió a iniciar sesión en el mismo teléfono), pasa a esta.
    // El token VoIP (CH029) va aparte: registrar uno no borra el de avisos ni al revés.
    await c.query(
      "DELETE FROM push_subscriptions WHERE session_id = $1 AND (provider = 'apns_voip') = $4 AND NOT (provider = $2 AND token = $3)",
      [sessionId, input.provider, input.token, voip],
    );
    await c.query(
      `INSERT INTO push_subscriptions (session_id, provider, token, environment, lang, badge_chats) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (provider, token) DO UPDATE SET session_id = EXCLUDED.session_id, environment = EXCLUDED.environment,
         lang = EXCLUDED.lang, badge_chats = EXCLUDED.badge_chats, updated_at = now(), failures = 0, last_error = NULL`,
      [sessionId, input.provider, input.token, input.environment, lang, input.badge === 'chats'],
    );
  });
  return { ok: true };
}

/**
 * Web Push (CH092): la suscripción del navegador de esta sesión (una por sesión, como los tokens nativos).
 * Solo se aceptan los servicios de push de los navegadores (allowedPushEndpoint).
 */
export async function registerWebPush(sessionId: string, input: unknown, acceptLanguage?: string) {
  const b = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; lang?: unknown };
  const endpoint = typeof b.endpoint === 'string' ? b.endpoint : '';
  const p256dh = typeof b.keys?.p256dh === 'string' ? b.keys.p256dh : '', auth = typeof b.keys?.auth === 'string' ? b.keys.auth : '';
  if (endpoint.length > 1024 || !allowedPushEndpoint(endpoint) || !/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,32}$/.test(auth)) {
    throw new ApiError(400, 'bad_request', 'Suscripción no válida');
  }
  const lang: Lang = b.lang === 'en' || b.lang === 'es' ? b.lang : /^\s*en\b/i.test(acceptLanguage ?? '') ? 'en' : 'es';
  await tx(async (c) => {
    const token = JSON.stringify({ endpoint, keys: { p256dh, auth } });
    await c.query("DELETE FROM push_subscriptions WHERE session_id = $1 AND provider = 'webpush' AND token <> $2", [sessionId, token]);
    await c.query(
      `INSERT INTO push_subscriptions (session_id, provider, token, environment, lang) VALUES ($1,'webpush',$2,'production',$3)
       ON CONFLICT (provider, token) DO UPDATE SET session_id = EXCLUDED.session_id, lang = EXCLUDED.lang, updated_at = now(), failures = 0, last_error = NULL`,
      [sessionId, token, lang],
    );
  });
  return { ok: true };
}

export function webPushPublicKey() { return { key: webPushConfig()?.publicKey ?? null }; }

export async function removeToken(sessionId: string) {
  await pool.query('DELETE FROM push_subscriptions WHERE session_id = $1', [sessionId]);
  return { ok: true };
}

interface Target { user_id: string; sub_id: string; provider: 'apns' | 'fcm' | 'apns_voip' | 'webpush'; token: string; environment: 'sandbox' | 'production'; lang: Lang; badge_chats: boolean; mentioned?: boolean; asked?: boolean }

/**
 * Sesiones con token de quien no tiene «No molestar» activo ni está en su modo sueño (horario de descanso): con dnd_until > now() no sale ningún push
 * (mensajes, menciones, reacciones, reuniones, avisos de reunión ni recordatorios). Todas las consultas
 * de destinatarios pasan por aquí.
 */
const sessionJoin = (providers: string) => `JOIN sessions s ON s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()
    AND (u.dnd_until IS NULL OR u.dnd_until <= now())
    AND NOT tiecoms_sleeping(u.sleep_on, u.sleep_start, u.sleep_end, u.sleep_tz)
  JOIN push_subscriptions ps ON ps.session_id = s.id AND ps.provider IN (${providers})`;
/** Avisos normales: el token VoIP (apns_voip) solo sirve para llamadas entrantes (pushCall). */
const ACTIVE_SESSION = sessionJoin("'apns', 'fcm'");
/** Mensajes y reacciones también van a los navegadores (Web Push); el resto lo avisa la pestaña abierta. */
const MESSAGE_SESSION = sessionJoin("'apns', 'fcm', 'webpush'");
/**
 * Llamadas (CH102): a quién suena ya lo decidió calls.ring() (No molestar/descanso, salvo la llamada repetida), así
 * que aquí no se vuelve a filtrar por descanso. Van también a los navegadores: la llamada es el aviso máximo.
 */
const CALL_SESSION = `JOIN sessions s ON s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()
  JOIN push_subscriptions ps ON ps.session_id = s.id AND ps.provider IN ('apns', 'fcm', 'apns_voip', 'webpush')`;

/**
 * El globo del ícono de cada persona, en las dos cuentas (lo que puede leer; lo silenciado aparte):
 *  - `messages`: mensajes sin leer. Es lo que muestran las apps anteriores a CH125.
 *  - `chats`: chats con algo por leer, la misma regla de la web (apps/web/src/inbox.ts): un hilo cuenta por su grupo, lo
 *    silenciado solo si la mencionan, lo que archivó no cuenta, y suman los de WhatsApp que tiene en su bandeja.
 * A cada app se le manda la que ella misma calcula al abrirse (push_subscriptions.badge_chats): el número no cambia solo.
 */
export async function badges(userIds: string[]): Promise<Map<string, { messages: number; chats: number }>> {
  if (!userIds.length) return new Map();
  const { rows } = await pool.query(
    `WITH RECURSIVE archived AS (
       SELECT pp.user_id, k.key AS id FROM user_personal_preferences pp, jsonb_each(COALESCE(pp.preferences->'conversations', '{}')) k
        WHERE pp.user_id = ANY($1) AND k.value->>'archived' = 'true'
     ), mine AS MATERIALIZED (
       SELECT m.user_id, c.id, c.workspace_id, GREATEST(COALESCE(rc.last_read_seq, 0), m.history_from_seq) AS seen,
              GREATEST(0, c.last_message_seq - GREATEST(COALESCE(rc.last_read_seq, 0), m.history_from_seq)) AS unread,
              COALESCE(cp.muted_until > now(), false) AS muted, ar.id IS NOT NULL AS archived,
              CASE WHEN c.derive_kind IS DISTINCT FROM 'side' THEN c.parent_conversation_id END AS parent_id
         FROM conversation_memberships m
         JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
         LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id
         LEFT JOIN read_cursors rc ON rc.conversation_id = c.id AND rc.user_id = m.user_id
         LEFT JOIN conversation_prefs cp ON cp.conversation_id = c.id AND cp.user_id = m.user_id
         LEFT JOIN archived ar ON ar.user_id = m.user_id AND ar.id = c.id::text
        WHERE m.user_id = ANY($1) AND m.removed_at IS NULL
          AND (c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())))
     ), up AS (
       -- Cada conversación pendiente sube hasta el chat del que cuelga, si también lo ve y es del mismo espacio.
       SELECT x.user_id, x.id AS leaf, x.id, x.workspace_id, x.parent_id, 0 AS depth FROM mine x
        WHERE NOT x.archived AND x.unread > 0 AND (NOT x.muted OR EXISTS (
          SELECT 1 FROM message_mentions mm JOIN messages mmm ON mmm.id = mm.message_id AND mmm.deleted_at IS NULL
           WHERE mm.user_id = x.user_id AND mm.conversation_id = x.id AND mm.seq > x.seen))
       UNION ALL
       SELECT u.user_id, u.leaf, p.id, p.workspace_id, p.parent_id, u.depth + 1
         FROM up u JOIN mine p ON p.user_id = u.user_id AND p.id = u.parent_id AND NOT p.archived AND p.workspace_id IS NOT DISTINCT FROM u.workspace_id
        WHERE u.depth < 12
     ), roots AS (
       SELECT DISTINCT ON (user_id, leaf) user_id, id FROM up ORDER BY user_id, leaf, depth DESC
     )
     SELECT u.id AS user_id,
            COALESCE((SELECT sum(x.unread) FROM mine x WHERE x.user_id = u.id AND NOT x.muted), 0)::int AS messages,
            ((SELECT count(DISTINCT r.id) FROM roots r WHERE r.user_id = u.id)
              + (SELECT count(*) FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id
                  WHERE a.user_id = u.id AND a.removed_at IS NULL AND c.inbox_place IS NOT NULL AND NOT c.hidden AND c.unread > 0 AND ${visibleWaChatSql()}))::int AS chats
       FROM unnest($1::uuid[]) AS u(id)`,
    [userIds],
  );
  return new Map(rows.map((r) => [r.user_id as string, { messages: r.messages as number, chats: r.chats as number }]));
}

/** «📷 2 fotos · texto» o solo el texto (≤ 180). */
function messageText(body: string, atts: any, lang: Lang, viewOnce = false) {
  const sum = summarize(atts);
  // Una sola vista: nunca el contenido (docs/TANDA-1.7.md §7).
  if (viewOnce) {
    const en = lang === 'en';
    if (sum?.voices) return en ? '① Voice note' : '① Nota de voz';
    if (sum?.images) return en ? '① Photo' : '① Foto';
    return en ? '① Message' : '① Mensaje';
  }
  const text = [sum ? summaryText(sum, lang) : '', stripChatFormat(body).replace(/\s+/g, ' ').trim()].filter(Boolean).join(' · ');
  return clip(text, 180) || (lang === 'en' ? 'New message' : 'Mensaje nuevo');
}

/** Extracto del mensaje ancla (≤ 60) tal como lo ven los miembros del sidechat (mensaje side.started). */
async function sideExcerpt(sideId: string): Promise<string | null> {
  const { rows } = await pool.query("SELECT body FROM messages WHERE conversation_id = $1 AND kind = 'system' ORDER BY seq LIMIT 1", [sideId]);
  try { const p = JSON.parse(rows[0]?.body ?? '{}'); return p.k === 'side.started' && p.excerpt ? clip(String(p.excerpt), 60) : null; } catch { return null; }
}

const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

interface Note {
  title: string; subtitle?: string | null; body: string; threadId: string; category: string; data: PushData; collapseId?: string;
  /** CH125 No dejar en el registro a quién le llegó: en un mensaje anónimo, el único que falta en la lista es quien lo escribió. */
  untraced?: boolean;
}

/** aps para iOS (Communication Notifications los completa la Notification Service Extension). */
export function apnsPayload(n: Note, badge: number) {
  return {
    aps: {
      alert: { title: n.title, ...(n.subtitle ? { subtitle: n.subtitle } : {}), body: n.body },
      badge, sound: 'tc_notify.caf', 'thread-id': n.threadId, category: n.category, 'mutable-content': 1,
      // Llamada en un iPhone sin PushKit: atraviesa los Modos de concentración que permitan avisos urgentes.
      ...(n.category === 'TC_CALL' ? { 'interruption-level': 'time-sensitive' } : {}),
    },
    ...n.data,
  };
}

/**
 * Push VoIP de llamada entrante (CH029): sin `aps` (PushKit no muestra nada por sí solo). La app lo reporta a CallKit
 * con el nombre de quien llama (`callerName`) y el del grupo (`subtitle`, solo si no es un directo).
 */
export function voipPayload(n: Note) {
  return { ...n.data, callerName: n.title, subtitle: n.subtitle ?? null };
}

/** FCM: todos los valores de `data` son texto. */
export function fcmData(n: Note, badge: number): Record<string, string> {
  const out: Record<string, string> = { title: n.title, subtitle: n.subtitle ?? '', body: n.body, badge: String(badge), threadId: n.threadId, category: n.category };
  for (const [k, v] of Object.entries(n.data)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'object') {
      // FCM solo lleva texto: el objeto va como JSON y además aplanado (sideOf → sideOfConversationId…).
      out[k] = JSON.stringify(v);
      for (const [k2, v2] of Object.entries(v)) if (v2 !== undefined && v2 !== null) out[`${k}${k2[0]!.toUpperCase()}${k2.slice(1)}`] = String(v2);
    } else out[k] = String(v);
  }
  return out;
}

export const pushStats = { sent: 0, failed: 0, removed: 0 };

/**
 * Recibo de cada envío en el log del worker: qué pasó con cada aviso (aceptado por APNs/FCM, token inválido
 * borrado, falla o sin configurar). Sin token, sin cuerpo ni título: ids internos y el código del proveedor.
 * «Aceptado» = el proveedor devolvió 200; NO prueba que el teléfono lo haya mostrado.
 */
function logDelivery(t: Target, n: Note, r: PushResult, cleanup?: 'removed' | 'not_present' | 'failed') {
  // Un mensaje anónimo no deja recibo: contando los aparatos que sí lo recibieron se sabe cuál falta.
  if (n.untraced) return;
  const reason = r.ok ? undefined : safePushReason(r.error);
  const result = r.ok ? 'accepted' : r.invalidToken ? cleanup === 'removed' ? 'invalid_token_removed' : 'invalid_token'
    : reason === 'apns_not_configured' || reason === 'fcm_not_configured' || reason === 'webpush_not_configured' ? 'not_configured' : 'failed';
  console.log(JSON.stringify({
    evt: 'push.delivery', result, type: n.data.type, messageId: n.data.messageId ?? null, conversationId: n.data.conversationId ?? null, user: t.user_id, sub: t.sub_id, provider: t.provider, env: t.environment, ...(reason ? { reason } : {}), ...(cleanup ? { cleanup } : {}),
  }));
}

/** Lo que recibe el service worker (sw.js): la notificación ya armada y a dónde lleva el clic. */
export function webPushPayload(n: Note) {
  return {
    title: n.title, body: n.subtitle ? `${n.subtitle}\n${n.body}` : n.body, tag: n.data.type === 'call' ? n.collapseId ?? n.threadId : n.threadId,
    path: n.data.conversationId ? `c/${n.data.conversationId}` : '', type: n.data.type, messageId: n.data.messageId ?? null,
    // Llamada entrante: el navegador la deja fija en pantalla y vibra hasta que la atiendan (sw.js).
    ...(n.data.type === 'call' ? { call: true } : {}),
  };
}

async function deliver(targets: Target[], note: (t: Target) => Note) {
  if (targets.some((t) => t.provider === 'webpush')) {
    // Escritorio abierto (tiene prioridad) o la pestaña de chaggu a la vista: el navegador no recibe el push.
    // CH093: si la presencia falla (p. ej. falta la migración 127), se manda igual: mejor un aviso de más que ninguno,
    // y así un fallo aquí nunca frena los push del teléfono.
    const quiet = await webPushQuiet([...new Set(targets.filter((t) => t.provider === 'webpush').map((t) => t.user_id))])
      .catch((e) => { console.error('[push] presencia', e?.message ?? e); return new Set<string>(); });
    targets = targets.filter((t) => t.provider !== 'webpush' || !quiet.has(t.user_id));
  }
  if (!targets.length) return;
  const counts = await badges([...new Set(targets.map((t) => t.user_id))]);
  await Promise.all(targets.map(async (t) => {
    const n = note(t);
    const badge = counts.get(t.user_id)?.[t.badge_chats ? 'chats' : 'messages'] ?? 0;
    let r: PushResult;
    try {
      const isCall = n.data.type === 'call';
      r = t.provider === 'webpush'
        // Una llamada vieja no sirve: vence en 60 s y sale con urgencia alta.
        ? await sendWebPush(t.token, webPushPayload(n), isCall ? { urgency: 'high', ttl: 60 } : {})
        : t.provider === 'apns_voip'
        ? await sendApns(t.token, t.environment, voipPayload(n), { collapseId: n.collapseId, voip: true })
        : t.provider === 'apns'
        ? await sendApns(t.token, t.environment, apnsPayload(n, badge), { collapseId: n.collapseId })
        // CH034: sin collapse_key. Con él, a un teléfono sin red o dormido FCM le guarda solo el último mensaje
        // de cada chat y a lo sumo 4 chats; el resto de avisos se perdía. La app ya agrupa por conversación.
        : await sendFcm(t.token, fcmData(n, badge), isCall ? { ttl: '60s' } : {});
    } catch (e: any) { r = { ok: false, invalidToken: false, error: String(e?.message ?? e) }; }
    if (!r.ok && r.invalidToken) {
      // Provider rejection is known; removal is not known until the DB confirms it.
      try {
        const removed = await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [t.sub_id]);
        if (removed.rowCount) pushStats.removed++;
        logDelivery(t, n, r, removed.rowCount ? 'removed' : 'not_present');
      } catch (error) { logDelivery(t, n, r, 'failed'); throw error; }
      return;
    }
    logDelivery(t, n, r);
    if (r.ok) {
      pushStats.sent++;
      await pool.query('UPDATE push_subscriptions SET failures = 0, last_error = NULL WHERE id = $1 AND failures > 0', [t.sub_id]);
    } else if (r.error !== 'apns_not_configured' && r.error !== 'fcm_not_configured' && r.error !== 'webpush_not_configured') {
      pushStats.failed++;
      const reason = safePushReason(r.error);
      await pool.query('UPDATE push_subscriptions SET failures = failures + 1, last_error = $2 WHERE id = $1', [t.sub_id, reason]);
      console.error(`[push] ${t.provider} falló: ${reason}`);
    }
  }));
}

/**
 * Título de un grupo en las notificaciones: «Empresa - Grupo» (p. ej. «Xertify - General»), con la misma regla que
 * el árbol de Grupos (placeWorkspace): invitado → la empresa anfitriona; si en el espacio hay otra empresa que no
 * es mía → esa; relación pendiente → su nombre; si no → la empresa dueña (Tu organización). Por persona, porque
 * cada lado ve a la otra empresa. Directos y chats sin espacio no llevan etiqueta (mapa vacío).
 *
 * Manda quién está adentro, como en la lista de la app (web/src/companies.ts): si a un grupo con Los Andes entró alguien
 * de Rosario, el aviso dice «Los Andes + Rosario» y no solo la primera.
 */
export async function groupLabels(conversationId: string, userIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const c = (await pool.query(
    `SELECT c.name, c.kind, c.workspace_id, w.owning_org_id, w.counterpart_name, o.name AS owning_name, o.solo AS owning_solo,
            (SELECT w.name FROM communities co WHERE co.workspace_id = w.id) AS community
       FROM conversations c JOIN workspaces w ON w.id = c.workspace_id JOIN organizations o ON o.id = w.owning_org_id
      WHERE c.id = $1 AND c.kind <> 'direct'`,
    [conversationId],
  )).rows[0];
  if (!c || !userIds.length) return out;
  // Un grupo de una comunidad se nombra con ella, no con una empresa.
  if (c.community) return new Map(c.name ? userIds.map((u) => [u, `${c.community} - ${c.name}`]) : []);
  const orgs = (await pool.query(
    `SELECT wo.org_id, o.name FROM workspace_organizations wo JOIN organizations o ON o.id = wo.org_id
      WHERE wo.workspace_id = $1 AND wo.left_at IS NULL ORDER BY wo.joined_at, wo.org_id`,
    [c.workspace_id],
  )).rows as { org_id: string; name: string }[];
  const roles = new Map((await pool.query('SELECT user_id, role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = ANY($2)', [c.workspace_id, userIds]))
    .rows.map((r) => [r.user_id as string, r.role as string]));
  const mine = new Map<string, Set<string>>();
  for (const r of (await pool.query('SELECT user_id, org_id FROM organization_memberships WHERE user_id = ANY($1)', [userIds])).rows) {
    if (!mine.has(r.user_id)) mine.set(r.user_id, new Set());
    mine.get(r.user_id)!.add(r.org_id);
  }
  // El canal propio de una relación habla de la otra empresa, pero nadie de ella está adentro. Quien entró a su nombre no es una empresa.
  const inside = c.kind === 'internal' ? [] : (await pool.query(
    `SELECT o.id AS org_id, o.name FROM conversation_memberships m
       JOIN users p ON p.id = m.user_id AND p.kind <> 'agent' JOIN organizations o ON o.id = p.primary_org_id AND NOT o.solo
      WHERE m.conversation_id = $1 AND m.removed_at IS NULL GROUP BY o.id, o.name ORDER BY count(*) DESC, o.name`,
    [conversationId],
  )).rows as { org_id: string; name: string }[];
  for (const u of new Set(userIds)) {
    const my = mine.get(u) ?? new Set<string>(), others = inside.filter((o) => !my.has(o.org_id));
    const relation = roles.get(u) === 'guest' ? [{ org_id: c.owning_org_id as string, name: c.owning_name as string }] : orgs.filter((o) => !my.has(o.org_id)), first = relation[0];
    // Un grupo de una relación con una sola empresa es con ella, aunque de allá todavía no haya entrado nadie.
    if (relation.length === 1 && !others.some((o) => o.org_id === first!.org_id)) others.push(first!);
    others.sort((a, b) => Number(b.org_id === first?.org_id) - Number(a.org_id === first?.org_id));
    // Lo que hice a mi nombre no es de una empresa: el aviso lleva solo el nombre del grupo.
    if (!others.length && !c.counterpart_name && c.owning_solo) { if (c.name) out.set(u, c.name); continue; }
    const company = others.length > 1 ? companyNames(others.map((o) => o.name)) : others[0]?.name ?? first?.name ?? c.counterpart_name ?? c.owning_name;
    if (company && c.name) out.set(u, `${company} - ${c.name}`);
  }
  return out;
}

/** Mensaje de texto nuevo. */
export async function pushMessage(messageId: string) {
  const { rows } = await pool.query(
    `SELECT m.id, m.conversation_id, m.seq, m.author_id, m.body, m.attachments, m.deleted_at, m.kind, m.view_once, m.anon, m.ask->>'kind' AS ask_kind, c.kind AS conv_kind, c.name AS conv_name,
            c.derive_kind, c.parent_conversation_id, c.parent_message_id,
            u.name AS author_name, u.avatar_file_id, o.name AS org_name
       FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN users u ON u.id = m.author_id
       LEFT JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo WHERE m.id = $1`,
    [messageId],
  );
  const m = rows[0];
  if (!m || m.deleted_at || m.kind !== 'text') return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats, (mm.user_id IS NOT NULL) AS mentioned, (ap.user_id IS NOT NULL) AS asked
       FROM conversation_memberships cm
       JOIN conversations c ON c.id = cm.conversation_id AND c.archived_at IS NULL
       JOIN users u ON u.id = cm.user_id AND u.disabled_at IS NULL
       ${MESSAGE_SESSION}
       LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = u.id
       LEFT JOIN conversation_prefs cp ON cp.conversation_id = c.id AND cp.user_id = u.id
       LEFT JOIN message_mentions mm ON mm.message_id = $4 AND mm.user_id = u.id
       LEFT JOIN message_ask_people ap ON ap.message_id = $4 AND ap.user_id = u.id AND ap.done_at IS NULL
      WHERE cm.conversation_id = $1 AND cm.removed_at IS NULL AND cm.user_id <> $2 AND cm.history_from_seq < $3
        AND (c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())))
        -- Silenciada: solo pasa una mención o algo que le piden contestar, salvo el silencio «siempre» (más de un año).
        AND (cp.muted_until IS NULL OR cp.muted_until <= now() OR ((mm.user_id IS NOT NULL OR ap.user_id IS NOT NULL) AND cp.muted_until < now() + interval '366 days'))
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = u.id AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = u.id))`,
    [m.conversation_id, m.author_id, m.seq, m.id],
  );
  // Anónimo: a quien lo escribió no le suena su propio mensaje. Se sabe por la huella, sin que quede escrito quién es.
  if (m.anon) targets.splice(0, targets.length, ...await notWrittenBy(m.anon.key, targets));
  // Sin destinatarios: dejarlo dicho (sesión cerrada, sin token, silencio, DND o descanso), para no confundirlo con un envío.
  if (!targets.length && !m.anon) console.log(JSON.stringify({ evt: 'push.delivery', result: 'no_eligible_targets', type: 'message', messageId: m.id, conversationId: m.conversation_id }));
  const direct = m.conv_kind === 'direct';
  const avatar = m.avatar_file_id ? `/api/v1/avatars/${m.avatar_file_id}` : '';
  const alias = m.anon as AnonAliasDTO | null;
  const author = (t: Target) => (alias ? `${alias.emoji} ${t.lang === 'en' ? alias.nameEn : alias.name}` : m.author_name as string);
  const labels = await groupLabels(m.conversation_id, targets.map((t) => t.user_id));
  const convTitle = (t: Target) => labels.get(t.user_id) ?? m.conv_name ?? null;
  // Pide confirmar recibido o una respuesta: se dice antes del texto.
  const text = (t: Target) => {
    const body = messageText(m.body, m.attachments, t.lang, m.view_once);
    if (!t.asked) return body;
    const en = t.lang === 'en';
    return clip(`${m.ask_kind === 'answer' ? (en ? '❗ Needs your answer' : '❗ Pide tu respuesta') : (en ? '☑️ Confirm you got it' : '☑️ Confirma que lo recibiste')}: ${body}`, 180);
  };
  // Mención: «Ana te mencionó» (subtitle = la conversación). Los demás reciben el push normal (o de sidechat).
  const mentionNote = (t: Target): Note => ({
    title: t.lang === 'en' ? `${m.author_name} mentioned you` : `${m.author_name} te mencionó`,
    subtitle: direct ? null : convTitle(t) || null,
    body: text(t),
    threadId: m.conversation_id, category: 'TC_MESSAGE', collapseId: m.id,
    data: { type: 'mention', conversationId: m.conversation_id, messageId: m.id, authorId: m.author_id, authorName: m.author_name, authorAvatarUrl: avatar },
  });
  const mentionedTargets = targets.filter((t) => t.mentioned);
  if (mentionedTargets.length) await deliver(mentionedTargets, mentionNote);
  targets.splice(0, targets.length, ...targets.filter((t) => !t.mentioned));
  if (!targets.length) return mentionedTargets.length;
  if (m.derive_kind === 'side') {
    // Sidechat: «💬 Sidechat de Ana», «Sobre: «…»» y la pregunta; categoría TC_SIDE con Responder en línea.
    const excerpt = await sideExcerpt(m.conversation_id);
    const sideOf = { conversationId: m.parent_conversation_id, messageId: m.parent_message_id, excerpt };
    await deliver(targets, (t) => ({
      title: t.lang === 'en' ? `💬 Sidechat from ${m.author_name}` : `💬 Sidechat de ${m.author_name}`,
      subtitle: excerpt ? `${t.lang === 'en' ? 'About' : 'Sobre'}: «${excerpt}»` : null,
      body: text(t),
      threadId: m.conversation_id, category: 'TC_SIDE', collapseId: m.id,
      data: { type: 'side', conversationId: m.conversation_id, messageId: m.id, authorId: m.author_id, authorName: m.author_name, authorAvatarUrl: avatar, sideOf },
    }));
    return targets.length;
  }
  await deliver(targets, (t) => ({
    title: direct ? m.author_name : convTitle(t) || author(t),
    subtitle: direct ? null : [author(t), m.org_name].filter(Boolean).join(' · '),
    body: text(t),
    threadId: m.conversation_id, category: 'TC_MESSAGE', collapseId: m.id, ...(alias ? { untraced: true } : {}),
    data: { type: 'message', conversationId: m.conversation_id, messageId: m.id, authorId: m.author_id, authorName: author(t), authorAvatarUrl: avatar },
  }));
  return targets.length;
}

/** Android hasta la 1.7.32 descarta los tipos que no conoce: por FCM va como un recordatorio, que abre el chat, y `what` dice qué es. */
export const newKind = (provider: Target['provider'], type: 'group_join' | 'store', id: string): Pick<PushData, 'type' | 'what' | 'reminderId'> =>
  provider === 'fcm' ? { type: 'reminder', what: type, reminderId: id } : { type };

/** Qué se dice de una compra: a quien compró, o (`sent`) a quienes administran, que tienen que mirar si llegó la plata. */
const ABOUT_ORDER = {
  paid: { es: 'Pago confirmado', en: 'Payment confirmed', when: "o.status = 'paid'" },
  sent: { es: 'dice que ya pagó', en: 'says they paid', when: "o.status = 'pending' AND o.sent_at IS NOT NULL" },
  cancelled: { es: 'Se canceló tu compra', en: 'Your order was cancelled', when: "o.status = 'cancelled' AND o.closed_by IS NOT NULL" },
  refunded: { es: 'Quedó anotada la devolución', en: 'Refund recorded', when: "o.status = 'refunded'" },
} as const;
/** CH125 Compras de una comunidad: en qué va una compra, o me recuerdan la cuota que falta (a la empresa, si la paga ella). */
export async function pushStore(p: { what: keyof typeof ABOUT_ORDER; orderId: string } | { what: 'remind'; itemId: string; keys: string[] }) {
  const here = 'wm.workspace_id = x.community_id AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())';
  const r = (await pool.query(
    p.what !== 'remind'
      ? `SELECT x.*, CASE WHEN $2 THEN ARRAY(SELECT wm.user_id FROM workspace_memberships wm WHERE ${here} AND wm.role IN ('lead','admin') AND wm.user_id <> x.user_id) ELSE ARRAY[x.user_id] END AS who
           FROM (SELECT o.item_id, o.item_name AS name, o.total AS amount, o.currency, o.community_id, o.user_id, u.name AS by FROM store_orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1 AND ${ABOUT_ORDER[p.what].when}) x`
      : `SELECT x.id AS item_id, x.name, x.price AS amount, x.currency, x.community_id,
                ARRAY(SELECT wm.user_id FROM workspace_memberships wm WHERE ${here} AND CASE WHEN x.per = 'person' THEN wm.user_id ELSE wm.org_id END = ANY($2)
                         -- Ni a quien ya la pagó (o pagó una que llega más lejos) ni a quien espera que se la confirmen.
                         AND NOT EXISTS (SELECT 1 FROM store_items f JOIN store_orders o ON o.item_id = f.id AND (o.status = 'paid' OR (o.status = 'pending' AND o.sent_at IS NOT NULL))
                                          WHERE f.community_id = x.community_id AND f.kind = 'fee' AND f.per = x.per AND f.valid_until >= x.valid_until AND CASE WHEN x.per = 'person' THEN o.user_id = wm.user_id ELSE o.org_id = wm.org_id END)) AS who
           FROM store_items x WHERE x.id = $1 AND x.archived_at IS NULL AND x.paused_at IS NULL`, p.what !== 'remind' ? [p.orderId, p.what === 'sent'] : [p.itemId, p.keys])).rows[0];
  if (!r) return 0;
  const com = (await pool.query('SELECT w.name, c.announcements_id FROM communities c JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL WHERE c.workspace_id = $1', [r.community_id])).rows[0];
  if (!com) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats FROM users u ${ACTIVE_SESSION} WHERE u.id = ANY($1) AND u.disabled_at IS NULL`, [r.who]);
  const id = `store-${p.what}-${p.what === 'remind' ? r.item_id : p.orderId}`;
  await deliver(targets, (t) => {
    const en = t.lang === 'en';
    const what = Number(r.amount) ? `${r.name} · ${moneyText(Number(r.amount), r.currency, t.lang)}` : r.name;
    const says = p.what === 'remind' ? (en ? 'Still to pay' : 'Te falta') : p.what === 'sent' ? `${r.by} ${ABOUT_ORDER.sent[en ? 'en' : 'es']}` : ABOUT_ORDER[p.what][en ? 'en' : 'es'];
    return {
      title: com.name, body: `${says}: ${what}`,
      threadId: com.announcements_id, category: 'TC_GENERAL', collapseId: id, data: { ...newKind(t.provider, 'store', id), conversationId: com.announcements_id, communityId: r.community_id, itemId: r.item_id },
    };
  });
  return targets.length;
}

/** CH125 Alguien pide entrar a un grupo privado (a quienes lo administran), ya le dijeron que sí (a quien lo pidió), o quedó a cargo de la comunidad. */
export async function pushGroupJoin(what: 'request' | 'accepted' | 'lead', conversationId: string, userId: string) {
  const r = (await pool.query(
    `SELECT u.name, u.avatar_file_id, o.name AS org_name, g.workspace_id, (SELECT w.name FROM workspaces w WHERE w.id = g.workspace_id) AS community,
            CASE WHEN $3 = 'request' THEN ARRAY(SELECT cm.user_id FROM conversation_memberships cm WHERE cm.conversation_id = g.conversation_id AND cm.removed_at IS NULL AND cm.can_manage) ELSE ARRAY[u.id] END AS who
       FROM community_groups g JOIN conversations c ON c.id = g.conversation_id AND c.archived_at IS NULL JOIN users u ON u.id = $2 LEFT JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo
      WHERE g.conversation_id = $1 AND (CASE $3 WHEN 'accepted' THEN true WHEN 'lead' THEN EXISTS (SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = g.workspace_id AND wm.user_id = $2 AND wm.role = 'lead' AND wm.revoked_at IS NULL) ELSE EXISTS (SELECT 1 FROM community_join_requests q WHERE q.conversation_id = $1 AND q.user_id = $2 AND q.declined_at IS NULL) END)`, [conversationId, userId, what])).rows[0];
  // La canceló, o alguien más del grupo ya contestó.
  if (!r) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats FROM users u ${ACTIVE_SESSION} WHERE u.id = ANY($1) AND u.disabled_at IS NULL`, [r.who]);
  const labels = await groupLabels(conversationId, r.who);
  const by = [r.name, r.org_name].filter(Boolean).join(' · ');
  await deliver(targets, (t) => {
    const en = t.lang === 'en';
    return {
      title: what === 'lead' ? r.community : labels.get(t.user_id) ?? '', body: what === 'lead' ? (en ? 'You now run this community: the person who did is no longer here' : 'Ahora llevas esta comunidad: quien la llevaba ya no está') : what === 'request' ? (en ? `${by} asks to join the group` : `${by} pide entrar al grupo`) : (en ? 'You are in: your request was accepted' : 'Ya estás adentro: aceptaron tu solicitud'),
      threadId: conversationId, category: 'TC_GENERAL', collapseId: `join-${what}-${conversationId}`,
      data: { ...newKind(t.provider, 'group_join', `join-${what}-${conversationId}-${userId}`), conversationId, communityId: r.workspace_id, ...(what === 'request' ? { authorId: userId, authorName: r.name, authorAvatarUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : '' } : {}) },
    };
  });
  return targets.length;
}

/** Recordatorio vencido: solo a su dueño (es personal: suena aunque la conversación esté silenciada). */
export async function pushReminder(reminderId: string) {
  const { rows } = await pool.query(
    `SELECT r.id, r.user_id, r.conversation_id, r.note, r.message_id, m.body, m.deleted_at, c.name AS conv_name
       FROM reminders r JOIN conversations c ON c.id = r.conversation_id LEFT JOIN messages m ON m.id = r.message_id
      WHERE r.id = $1 AND r.done_at IS NULL`,
    [reminderId],
  );
  const r = rows[0];
  if (!r) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION} WHERE u.id = $1 AND u.disabled_at IS NULL`,
    [r.user_id],
  );
  const text = r.note || (r.body && !r.deleted_at ? clip(r.body, 180) : '');
  const labels = await groupLabels(r.conversation_id, [r.user_id]);
  await deliver(targets, (t) => ({
    title: t.lang === 'en' ? 'Reminder' : 'Recordatorio',
    subtitle: labels.get(t.user_id) ?? r.conv_name ?? null,
    body: text || (t.lang === 'en' ? 'You asked to be reminded about this conversation' : 'Pediste que te recordara esta conversación'),
    threadId: r.conversation_id, category: 'TC_REMINDER', collapseId: `reminder-${r.id}`,
    data: { type: 'reminder', conversationId: r.conversation_id, reminderId: r.id, ...(r.message_id ? { messageId: r.message_id } : {}) },
  }));
  return targets.length;
}

/** Convocatoria a una reunión: a los invitados (no a quien organiza), respetando el silencio. */
export async function pushEvent(eventId: string) {
  const { rows } = await pool.query(
    `SELECT e.id, e.conversation_id, e.title, e.starts_at, e.timezone, e.organizer_id, e.cancelled_at, c.name AS conv_name, u.name AS organizer_name, u.avatar_file_id
       FROM calendar_events e JOIN conversations c ON c.id = e.conversation_id JOIN users u ON u.id = e.organizer_id WHERE e.id = $1`,
    [eventId],
  );
  const e = rows[0];
  if (!e || e.cancelled_at) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM calendar_event_invitees i
       JOIN users u ON u.id = i.user_id AND u.disabled_at IS NULL
       JOIN conversation_memberships cm ON cm.conversation_id = $2 AND cm.user_id = u.id AND cm.removed_at IS NULL
       ${ACTIVE_SESSION}
       LEFT JOIN conversation_prefs cp ON cp.conversation_id = $2 AND cp.user_id = u.id
      WHERE i.event_id = $1 AND i.user_id <> $3 AND (cp.muted_until IS NULL OR cp.muted_until <= now())`,
    [e.id, e.conversation_id, e.organizer_id],
  );
  const when = (lang: Lang) => {
    try {
      return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'es-CO', { timeZone: e.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(e.starts_at));
    } catch { return new Date(e.starts_at).toISOString(); }
  };
  const labels = await groupLabels(e.conversation_id, targets.map((t) => t.user_id));
  await deliver(targets, (t) => ({
    title: labels.get(t.user_id) || e.conv_name || e.organizer_name,
    subtitle: e.organizer_name,
    body: `${t.lang === 'en' ? 'New meeting' : 'Nueva reunión'}: ${clip(e.title, 120)} · ${when(t.lang)}`,
    threadId: e.conversation_id, category: 'TC_EVENT', collapseId: `event-${e.id}`,
    data: { type: 'event', conversationId: e.conversation_id, eventId: e.id, authorId: e.organizer_id, authorName: e.organizer_name, authorAvatarUrl: e.avatar_file_id ? `/api/v1/avatars/${e.avatar_file_id}` : '' },
  }));
  return targets.length;
}

/** Aviso «Empieza en 10 min»: a los invitados que calculó el worker (no depende del silencio: es una cita). */
export async function pushEventSoon(eventId: string, userIds: string[], minutes: number) {
  if (!userIds?.length) return 0;
  const { rows } = await pool.query(
    `SELECT e.id, e.conversation_id, e.title, e.cancelled_at, e.starts_at, c.kind AS conv_kind, c.name AS conv_name
       FROM calendar_events e JOIN conversations c ON c.id = e.conversation_id WHERE e.id = $1`,
    [eventId],
  );
  const e = rows[0];
  if (!e || e.cancelled_at || new Date(e.starts_at).getTime() < Date.now() - 60_000) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${MESSAGE_SESSION}
       JOIN conversation_memberships cm ON cm.conversation_id = $2 AND cm.user_id = u.id AND cm.removed_at IS NULL
      WHERE u.id = ANY($1) AND u.disabled_at IS NULL`,
    [userIds, e.conversation_id],
  );
  const labels = await groupLabels(e.conversation_id, targets.map((t) => t.user_id));
  await deliver(targets, (t) => ({
    title: t.lang === 'en' ? `Starts in ${minutes} min: ${clip(e.title, 100)}` : `Empieza en ${minutes} min: ${clip(e.title, 100)}`,
    subtitle: e.conv_kind === 'direct' ? null : labels.get(t.user_id) ?? e.conv_name ?? null,
    body: new Intl.DateTimeFormat(t.lang === 'en' ? 'en-US' : 'es-CO', { hour: 'numeric', minute: '2-digit' }).format(new Date(e.starts_at)),
    threadId: e.conversation_id, category: 'TC_EVENT', collapseId: `event-soon-${e.id}`,
    data: { type: 'event', conversationId: e.conversation_id, eventId: e.id, minutes },
  }));
  return targets.length;
}

/**
 * Reacciones a mi mensaje: un solo aviso agrupado al autor («Ana y Beto reaccionaron 👍❤️ a «…»»).
 * No cambia el globo (no son mensajes) y respeta el silencio de la conversación y los bloqueos.
 */
export async function pushReaction(messageId: string) {
  const { rows } = await pool.query(
    `SELECT m.id, m.conversation_id, m.author_id, m.body, m.attachments, m.deleted_at, c.kind AS conv_kind, c.name AS conv_name
       FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL WHERE m.id = $1`,
    [messageId],
  );
  const m = rows[0];
  if (!m || m.deleted_at || !m.author_id) return 0;
  const { recentReactions } = await import('./reactions.ts');
  const who = (await recentReactions(messageId)).filter((r) => r.user_id !== m.author_id);
  if (!who.length) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION}
       JOIN conversation_memberships cm ON cm.conversation_id = $2 AND cm.user_id = u.id AND cm.removed_at IS NULL
       LEFT JOIN conversation_prefs cp ON cp.conversation_id = $2 AND cp.user_id = u.id
      WHERE u.id = $1 AND u.disabled_at IS NULL AND (cp.muted_until IS NULL OR cp.muted_until <= now())
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = u.id AND b.blocked_id = ANY($3)) OR (b.blocked_id = u.id AND b.blocker_id = ANY($3)))`,
    [m.author_id, m.conversation_id, [...new Set(who.map((w) => w.user_id))]],
  );
  const names = [...new Set(who.map((w) => w.name.split(' ')[0]))];
  const emojis = [...new Set(who.map((w) => w.emoji))].slice(0, 5).join('');
  const labels = await groupLabels(m.conversation_id, targets.map((t) => t.user_id));
  await deliver(targets, (t) => {
    const en = t.lang === 'en';
    const people = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} ${en ? 'and' : 'y'} ${names[1]}`
      : `${names[0]} ${en ? `and ${names.length - 1} others` : `y ${names.length - 1} más`}`;
    return {
      title: `${people} ${en ? 'reacted' : names.length === 1 ? 'reaccionó' : 'reaccionaron'} ${emojis}`,
      subtitle: m.conv_kind === 'direct' ? null : labels.get(t.user_id) || m.conv_name || null,
      body: `«${messageText(m.body, m.attachments, t.lang)}»`,
      threadId: m.conversation_id, category: 'TC_MESSAGE', collapseId: `react-${m.id}`,
      data: { type: 'reaction', conversationId: m.conversation_id, messageId: m.id },
    };
  });
  return targets.length;
}

/** El título de una tarea solo le llega a quien la ve en este momento: pudo quedar asignada a alguien que ya no está en el chat. */
const seesIssue = async (userId: string, issueId: string) => !!(await pool.query(`SELECT 1 FROM issues i ${VISIBLE} AND i.id = $2`, [userId, issueId])).rowCount;

/** «Te asignaron una tarea»: al responsable nuevo (no a quien asignó), respetando No molestar y las noches. */
/** reason (llamada con Lorena 7-oct): «assigned» te asignaron, «review» te piden revisarla, «reviewed» revisaron la que pediste. */
export async function pushIssueAssigned(issueId: string, ownerId: string, actorId: string, reason: 'assigned' | 'review' | 'reviewed' | 'ticket' = 'assigned') {
  const { rows } = await pool.query(
    `SELECT i.id, i.title, i.conversation_id, i.owner_id, i.assignee_ids, i.status, i.review, u.name AS actor_name,
            EXISTS (SELECT 1 FROM conversation_memberships cm WHERE cm.conversation_id = i.conversation_id AND cm.user_id = $2 AND cm.removed_at IS NULL) AS in_chat
       FROM issues i JOIN users u ON u.id = $3 WHERE i.id = $1`,
    [issueId, ownerId, actorId],
  );
  const r = rows[0];
  if (!r) return 0;
  const assigned = r.owner_id === ownerId || (r.assignee_ids ?? []).includes(ownerId);
  if (r.status === 'done' || r.status === 'cancelled' ? reason !== 'reviewed' : reason !== 'reviewed' && reason !== 'ticket' && !assigned) return 0;
  if (!(await seesIssue(ownerId, issueId))) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION} WHERE u.id = $1 AND u.disabled_at IS NULL`,
    [ownerId],
  );
  // El nombre del grupo solo si la persona está en él (un tercero asignado no lo ve).
  const labels = r.in_chat ? await groupLabels(r.conversation_id, [ownerId]) : new Map<string, string>();
  await deliver(targets, (t) => ({
    title: reason === 'ticket'
      ? (t.lang === 'en' ? 'New ticket' : 'Llegó un ticket')
      : reason === 'review'
      ? (t.lang === 'en' ? `${r.actor_name} asks you to review a task` : `${r.actor_name} te pide revisar una tarea`)
      : reason === 'reviewed'
        ? reviewedTitle(t.lang === 'en', r.actor_name, r.review)
        : t.lang === 'en' ? `${r.actor_name} assigned you a task` : `${r.actor_name} te asignó una tarea`,
    subtitle: labels.get(t.user_id) ?? null,
    body: clip(r.title, 180),
    threadId: r.in_chat ? r.conversation_id : `issue-${r.id}`, category: 'TC_ISSUE', collapseId: `issue-${r.id}`,
    data: { type: 'issue', issueId: r.id, conversationId: r.conversation_id, inChat: !!r.in_chat },
  }));
  return targets.length;
}

/** «No cumplimos» (tanda 1.7): la tarea venció. Al responsable, con la categoría de tarea. */
export async function pushIssueOverdue(issueId: string, ownerId: string, dueDate: string) {
  const { rows } = await pool.query(
    `SELECT i.id, i.title, i.conversation_id, i.owner_id, i.assignee_ids, i.status, to_char(i.due_date, 'YYYY-MM-DD') AS due,
            EXISTS (SELECT 1 FROM conversation_memberships cm WHERE cm.conversation_id = i.conversation_id AND cm.user_id = $2 AND cm.removed_at IS NULL) AS in_chat
       FROM issues i WHERE i.id = $1`,
    [issueId, ownerId],
  );
  const r = rows[0];
  if (!r || (r.owner_id !== ownerId && !(r.assignee_ids ?? []).includes(ownerId)) || r.status === 'done' || r.status === 'cancelled' || r.due !== dueDate) return 0;
  if (!(await seesIssue(ownerId, issueId))) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION} WHERE u.id = $1 AND u.disabled_at IS NULL`,
    [ownerId],
  );
  const labels = r.in_chat && r.conversation_id ? await groupLabels(r.conversation_id, [ownerId]) : new Map<string, string>();
  await deliver(targets, (t) => ({
    title: t.lang === 'en' ? '😢 We missed it' : '😢 No cumplimos',
    subtitle: labels.get(t.user_id) ?? null,
    body: clip(t.lang === 'en' ? `${r.title} was due on ${r.due}` : `${r.title} venció el ${r.due}`, 180),
    threadId: r.in_chat ? r.conversation_id : `issue-${r.id}`, category: 'TC_ISSUE', collapseId: `issue-overdue-${r.id}`,
    data: { type: 'issue', issueId: r.id, conversationId: r.conversation_id ?? '', inChat: !!r.in_chat },
  }));
  return targets.length;
}

/**
 * Llamada entrante (docs/LLAMADAS.md): push para quien tiene la app cerrada. category TC_CALL y data.type 'call'
 * para que las apps muestren Contestar / Ahora no. No sale con «No molestar» ni en modo sueño (ACTIVE_SESSION).
 */
/**
 * «Llamada perdida»: mismo collapseId que el aviso entrante, así lo reemplaza. Va como tipo message (abre el chat)
 * para que las apps publicadas lo muestren. Sin push con No molestar ni en modo sueño (ACTIVE_SESSION).
 */
export async function pushCallMissed(p: { callId: string; userIds: string[] }) {
  if (!p.userIds?.length) return 0;
  const { rows } = await pool.query(
    `SELECT c.id, c.conversation_id, c.kind, u.name AS caller, cv.name AS title, cv.kind AS conv_kind
       FROM calls c JOIN users u ON u.id = c.started_by JOIN conversations cv ON cv.id = c.conversation_id WHERE c.id = $1`,
    [p.callId],
  );
  const call = rows[0];
  if (!call) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION} WHERE u.id = ANY($1) AND u.disabled_at IS NULL`,
    [p.userIds],
  );
  await deliver(targets, (t) => ({
    title: clip(call.caller ?? 'chaggu', 80),
    subtitle: call.conv_kind !== 'direct' && call.title ? clip(call.title, 80) : null,
    body: t.lang === 'en' ? (call.kind === 'video' ? '🎥 Missed video call' : '📞 Missed call') : (call.kind === 'video' ? '🎥 Videollamada perdida' : '📞 Llamada perdida'),
    threadId: call.conversation_id, category: 'TC_MESSAGE', collapseId: `call-${call.id}`,
    data: { type: 'message', callMissed: call.id, conversationId: call.conversation_id },
  }));
  return targets.length;
}

/**
 * Llamada entrante. Un iPhone con token VoIP (CH029) recibe el push de PushKit y timbra con la pantalla del sistema
 * (CallKit), con la app cerrada o el teléfono bloqueado; a esa sesión no le va además el aviso normal. Las demás
 * sesiones (Android, iOS sin PushKit) reciben el aviso de siempre.
 */
export async function pushCall(p: { callId: string; userIds: string[]; callerName: string; title: string | null }) {
  if (!p.userIds?.length) return 0;
  const { rows } = await pool.query('SELECT id, conversation_id, kind, ended_at FROM calls WHERE id = $1', [p.callId]);
  const call = rows[0];
  if (!call || call.ended_at) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${CALL_SESSION} WHERE u.id = ANY($1) AND u.disabled_at IS NULL
        AND NOT (ps.provider = 'apns' AND EXISTS (SELECT 1 FROM push_subscriptions v WHERE v.session_id = s.id AND v.provider = 'apns_voip'))`,
    [p.userIds],
  );
  await deliver(targets, (t) => ({
    title: clip(p.callerName, 80),
    subtitle: p.title ? clip(p.title, 80) : null,
    body: t.lang === 'en' ? (call.kind === 'video' ? '🎥 Video call' : '📞 Calling you') : (call.kind === 'video' ? '🎥 Videollamada' : '📞 Te está llamando'),
    threadId: call.conversation_id, category: 'TC_CALL', collapseId: `call-${call.id}`,
    data: { type: 'call', callId: call.id, conversationId: call.conversation_id, kind: call.kind },
  }));
  return targets.length;
}

/** Borradores de WhatsApp que dejaron las integraciones (docs/MCP.md): un aviso agrupado con cuántos hay por aprobar. */
export async function pushWaDrafts(userId: string) {
  const { rows } = await pool.query("SELECT count(*)::int AS n, (array_agg(to_label ORDER BY created_at DESC))[1] AS last FROM wa_drafts WHERE user_id = $1 AND status = 'pending'", [userId]);
  const n = rows[0]?.n ?? 0;
  if (!n) return 0;
  const { rows: targets } = await pool.query<Target>(
    `SELECT u.id AS user_id, ps.id AS sub_id, ps.provider, ps.token, ps.environment, ps.lang, ps.badge_chats
       FROM users u ${ACTIVE_SESSION} WHERE u.id = $1 AND u.disabled_at IS NULL`,
    [userId],
  );
  await deliver(targets, (t) => ({
    title: t.lang === 'en' ? 'WhatsApp to approve' : 'WhatsApp por aprobar',
    subtitle: null,
    body: t.lang === 'en' ? `${n} message${n === 1 ? '' : 's'} ready to send${rows[0].last ? ` (latest to ${rows[0].last})` : ''}`
      : `${n} mensaje${n === 1 ? '' : 's'} listo${n === 1 ? '' : 's'} para enviar${rows[0].last ? ` (el último a ${rows[0].last})` : ''}`,
    threadId: 'wa-drafts', category: 'TC_WA_DRAFTS', collapseId: 'wa-drafts',
    data: { type: 'wa.drafts', conversationId: '', count: n },
  }));
  return targets.length;
}

function reviewedTitle(en: boolean, who: string, review: string | null) {
  if (review === 'approved') return en ? `${who} approved a task` : `${who} aprobó una tarea`;
  if (review === 'deploy') return en ? `${who} approved deploying a task` : `${who} aprobó desplegar una tarea`;
  if (review === 'changes') return en ? `${who} asks for changes` : `${who} pidió corregir una tarea`;
  if (review === 'human') return en ? `${who} marked a task for a person` : `${who} marcó una tarea para intervención humana`;
  return en ? `${who} reviewed a task` : `${who} revisó una tarea`;
}
