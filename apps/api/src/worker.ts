/**
 * Worker de trabajos lentos: nunca bloquea el envío de mensajes.
 * Reclama jobs con lease (FOR UPDATE SKIP LOCKED) en una transacción corta y
 * los ejecuta fuera de ella; reintenta con backoff y deja el fallo inspeccionable.
 */
import { reply as ggReply } from './modules/gg.ts';
import { expireAvailability } from './modules/prefs.ts';
import { hostname } from 'node:os';
import { migrate } from './migrate.ts';
import { enqueueOutbox, pool, tx } from './db.ts';
import { fireDueReminders } from './modules/reminders.ts';
import { sendDueScheduled } from './modules/scheduled.ts';
import { sendDueWhatsappSchedules } from './modules/mcp-scheduled.ts';
import { cleanupExpired as cleanupSso } from './modules/sso.ts';
import { cleanupAppleAuth, revokeAppleToken } from './modules/apple-auth.ts';
import { previewMessage } from './modules/link-preview.ts';
import { deleteObject,objectKey,deletePersonalObject } from './storage.ts';
import { notifyReport } from './modules/safety.ts';
import { pushCall, pushCallMissed, pushEvent, pushEventSoon, pushIssueAssigned, pushIssueOverdue, pushMessage, pushReaction, pushReminder } from './modules/push.ts';
import { fireOverdueIssues, fireTodayEvents } from './modules/chat-notices.ts';
import { purgeViewOnce } from './modules/view-once.ts';
import { digestFor, markDigestSent } from './modules/links.ts';
import { linkDigestMail, trySendMail } from './mail.ts';
import { config } from './config.ts';
import { fireSoonEvents, soonMinutes } from './modules/calendar.ts';
import { fireDueMailReplies } from './modules/mailbox.ts';
import { cleanupPending as cleanupAttachments } from './modules/attachments.ts';
import { transcribeAttachment } from './modules/voice.ts';
import { deliverIntegrationEvent } from './modules/integration-events.ts';
import { deliverAgentEvent } from './modules/agents.ts';
import { deliverWebhook as deliverMcpWebhook, queueSharedVoiceNotes, transcribeWaVoice } from './modules/mcp-wa.ts';
import { pushWaDrafts } from './modules/push.ts';
import { previewItem as previewReading, scanWaReading } from './modules/reading.ts';
import { reapCalls, summarizeCall } from './modules/calls.ts';
import { startWatchdog } from './watchdog.ts';

const WORKER_ID = `${hostname()}:${process.pid}`;
const LEASE_SECONDS = 120;

type Handler = (payload: any) => Promise<void>;

const handlers: Record<string, Handler> = {
  async 'apple.revoke'(p) { await revokeAppleToken(p.tokenId); },
  async 'wa.delete_original'(p) { if(typeof p.key==='string' && p.key.startsWith(objectKey('wa-originals/'))) await deleteObject(p.key); },
  async 'housekeeping.availability'() { await expireAvailability(); },
  /** gg responde en su chat o donde lo llamaron con @gg (docs/GG-CHAT.md). */
  async 'gg.reply'(p) { await ggReply(p.messageId); },
  async 'account.delete_file'(p) {
    await deletePersonalObject(p.key);
    await pool.query('DELETE FROM files WHERE id = $1 AND deleted_at IS NOT NULL', [p.fileId]);
  },
  /** Firma guardada que su dueño borró: el PNG sale de S3 (drive/me/…). */
  async 'signature.delete'(p) { await deletePersonalObject(p.key); },
  async 'safety.notify'(p) { await notifyReport(p.reportId); },
  /** Notificaciones push (APNs / FCM). Los fallos por token se registran sin reintentar el job (evita duplicados). */
  async 'push.message'(p) { await pushMessage(p.messageId); },
  async 'push.reminder'(p) { await pushReminder(p.reminderId); },
  async 'push.issue'(p) { await pushIssueAssigned(p.issueId, p.ownerId, p.actorId, p.reason ?? 'assigned'); },
  /** «No cumplimos»: la tarea venció (al responsable, categoría de tarea). */
  async 'push.issue_overdue'(p) { await pushIssueOverdue(p.issueId, p.ownerId, p.dueDate); },
  async 'push.event'(p) { await pushEvent(p.eventId); },
  /** Nota de voz: variante AAC, transcripción y resumen (Inworld / DeepSeek). */
  async 'voice.transcribe'(p) { await transcribeAttachment(p.attachmentId); },
  async 'push.event_soon'(p) { await pushEventSoon(p.eventId, p.userIds, soonMinutes()); },
  /** Webhook de salida de una integración (firmado; reintenta con backoff hasta max_attempts). */
  async 'integration.deliver'(p) { await deliverIntegrationEvent(p.deliveryId); },
  /** Webhook de un agente miembro: le escribieron, lo mencionaron o le respondieron (docs/AGENTES.md). */
  async 'agent.deliver'(p) { await deliverAgentEvent(p.deliveryId); },
  /** Conector MCP (docs/MCP.md): avisos de WhatsApp a integraciones, notas de voz de WhatsApp y borradores por aprobar. */
  async 'mcp.webhook'(p) { await deliverMcpWebhook(p.deliveryId); },
  async 'wa.transcribe'(p) { await transcribeWaVoice(p); },
  async 'push.wa_drafts'(p) { await pushWaDrafts(p.userId); },
  /** Lista de lectura (docs/LECTURA.md): enlaces de los chats de WhatsApp marcados y su vista previa. */
  async 'reading.scan'() { const n = await scanWaReading(); if (n) console.log(`[worker] enlaces nuevos para leer: ${n}`); },
  async 'reading.preview'(p) { await previewReading(p.id); },
  async 'wa.transcribe_scan'() { const n = await queueSharedVoiceNotes(); if (n) console.log(`[worker] notas de voz de WhatsApp por transcribir: ${n}`); },
  /** Llamada entrante: push para las apps cerradas. */
  async 'push.call'(p) { await pushCall(p); },
  /** «Llamada perdida» (reemplaza el aviso de la llamada entrante). */
  async 'push.call_missed'(p) { await pushCallMissed(p); },
  /** Resumen de la transcripción de una llamada (DeepSeek, si quien la prendió lo autorizó). */
  async 'call.summary'(p) { await summarizeCall(p.callId); },
  /** Vistas previas de los primeros 3 enlaces de un mensaje. */
  async 'link.preview'(p) { await previewMessage(p.messageId); },
  /** Aviso agrupado al autor: reaccionaron a su mensaje. */
  async 'push.reaction'(p) { await pushReaction(p.messageId); },
  /** Resumen semanal de enlaces por correo (solo quien lo activó; como mucho uno cada 6 días). */
  async 'links.digest'() {
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, COALESCE((SELECT ps.lang FROM sessions s JOIN push_subscriptions ps ON ps.session_id = s.id
          WHERE s.user_id = u.id ORDER BY ps.updated_at DESC LIMIT 1), 'es') AS lang
         FROM users u WHERE u.link_digest AND u.disabled_at IS NULL AND u.email IS NOT NULL
          AND (u.link_digest_sent_at IS NULL OR u.link_digest_sent_at < now() - interval '6 days')`,
    );
    let sent = 0;
    for (const u of rows) {
      const d = await digestFor(u.id);
      if (!d.total && !d.pendingCount) continue;
      const r = await trySendMail(linkDigestMail({ lang: u.lang === 'en' ? 'en' : 'es', to: u.email, name: u.name, appUrl: config.publicOrigin, ...d }));
      if (r.status !== 'failed') { await markDigestSent(u.id); if (r.status === 'sent') sent++; }
    }
    if (sent) console.log(`[worker] resúmenes de enlaces enviados: ${sent}`);
  },
  /** Terceros vencidos: se revoca el acceso y se sacan sus sockets de las salas. */
  async 'housekeeping.expire_guests'() {
    await tx(async (c) => {
      const { rows } = await c.query(
        `UPDATE workspace_memberships SET revoked_at = now()
          WHERE expires_at IS NOT NULL AND expires_at <= now() AND revoked_at IS NULL
          RETURNING workspace_id, user_id`,
      );
      for (const r of rows) {
        const convs = await c.query(
          `UPDATE conversation_memberships m SET removed_at = now(), removed_by = NULL FROM conversations c
            WHERE c.id = m.conversation_id AND c.workspace_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL
            RETURNING m.conversation_id`,
          [r.workspace_id, r.user_id],
        );
        for (const cv of convs.rows) await enqueueOutbox(c, 'rooms.leave', { userIds: [r.user_id], conversationId: cv.conversation_id });
        await enqueueOutbox(c, 'account.event', { userIds: [r.user_id], event: { type: 'scope.changed', reason: 'guest.expired' } });
      }
      if (rows.length) console.log(`[worker] terceros vencidos: ${rows.length}`);
    });
  },
  async 'housekeeping.cleanup'() {
    await pool.query("DELETE FROM outbox WHERE dispatched_at < now() - interval '3 days'");
    await pool.query("DELETE FROM jobs WHERE done_at < now() - interval '7 days'");
    await pool.query("DELETE FROM mcp_audit WHERE created_at < now() - interval '90 days'");
    await pool.query("DELETE FROM mcp_webhook_deliveries WHERE created_at < now() - interval '14 days'");
    await pool.query("DELETE FROM mcp_idempotency WHERE created_at < now() - interval '24 hours'");
    await pool.query("DELETE FROM sessions WHERE (revoked_at < now() - interval '30 days') OR (expires_at < now() - interval '30 days')");
    await pool.query("DELETE FROM socket_io_attachments WHERE created_at < now() - interval '1 hour'");
    await pool.query("DELETE FROM audit_events WHERE created_at < now() - interval '24 months'");
    await pool.query("DELETE FROM safety_reports WHERE created_at < now() - interval '24 months'");
    await cleanupSso();
    await cleanupAppleAuth();
    const once = await purgeViewOnce();
    if (once) console.log(`[worker] mensajes de una sola vista vencidos o ya vistos: ${once}`);
    const stale = await cleanupAttachments();
    if (stale) console.log(`[worker] adjuntos pendientes borrados: ${stale}`);
  },
};

/** Programa tareas periódicas de forma idempotente (dedupe por ventana de tiempo). */
async function schedule() {
  const minute = Math.floor(Date.now() / 60_000);
  await pool.query(
    `INSERT INTO jobs (kind, dedupe_key) VALUES ('housekeeping.expire_guests', $1), ('housekeeping.cleanup', $2), ('housekeeping.availability', $3), ('wa.transcribe_scan', $4), ('reading.scan', $5)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [`expire:${minute}`, `cleanup:${Math.floor(minute / 60)}`, `availability:${minute}`, `wa-transcribe:${minute}`, `reading-scan:${minute}`],
  );
  // Resumen de enlaces: los lunes desde las 13:00 UTC (8:00 en Colombia), una vez por semana.
  const now = new Date();
  if (now.getUTCDay() === 1 && now.getUTCHours() >= 13) {
    await pool.query("INSERT INTO jobs (kind, dedupe_key) VALUES ('links.digest', $1) ON CONFLICT (dedupe_key) DO NOTHING", [`digest:${now.toISOString().slice(0, 10)}`]);
  }
}

/**
 * Tres carriles: los jobs rápidos (push, limpieza puntual) no esperan detrás de los lentos (IA, transcripciones, resúmenes,
 * webhooks externos). Antes una respuesta de gg de 30 s retrasaba todas las notificaciones. Las vistas previas van en el suyo:
 * dependen de un sitio ajeno, y uno que contesta a gotas dejaba a todos sin avisos. Cada carril sigue procesando de a uno; un
 * kind nuevo cae en el lento hasta clasificarlo.
 */
const FAST_KINDS = ['safety.notify', 'wa.delete_original', 'account.delete_file', 'signature.delete', 'housekeeping.expire_guests',
  'housekeeping.availability'];
type Lane = 'fast' | 'slow' | 'links';
const LANE = `CASE WHEN kind = 'link.preview' THEN 'links' WHEN kind LIKE 'push.%' OR kind = ANY($3) THEN 'fast' ELSE 'slow' END`;

async function claim(lane: Lane) {
  const { rows } = await pool.query(
    `UPDATE jobs SET locked_until = now() + make_interval(secs => $2), locked_by = $1, attempts = attempts + 1
      WHERE id = (SELECT id FROM jobs WHERE done_at IS NULL AND failed_at IS NULL AND run_at <= now()
                    AND (locked_until IS NULL OR locked_until < now())
                    AND ${LANE} = $4
                  ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, payload, attempts, max_attempts`,
    [WORKER_ID, LEASE_SECONDS, FAST_KINDS, lane],
  );
  return rows[0];
}

async function runOne(lane: Lane): Promise<boolean> {
  const job = await claim(lane);
  if (!job) return false;
  const h = handlers[job.kind];
  try {
    if (!h) throw new Error(`sin handler para ${job.kind}`);
    await h(job.payload);
    await pool.query('UPDATE jobs SET done_at = now(), locked_until = NULL WHERE id = $1', [job.id]);
  } catch (e: any) {
    const failed = job.attempts >= job.max_attempts;
    const backoff = Math.min(3600, 2 ** job.attempts * 5 + Math.random() * 5);
    await pool.query(
      `UPDATE jobs SET last_error = $2, locked_until = NULL, run_at = now() + make_interval(secs => $3), failed_at = CASE WHEN $4 THEN now() END WHERE id = $1`,
      [job.id, String(e?.message ?? e).slice(0, 2000), backoff, failed],
    );
    console.error(`[worker] job ${job.id} (${job.kind}) falló`, e?.message);
  }
  return true;
}

let stop = false;
async function loop() {
  let lastSchedule = 0;
  let lastReminders = 0;
  let lastOverdue = 0;
  // «No cumplimos» cada minuto (OVERDUE_CHECK_MS para pruebas); los mensajes de una sola vista, cada 10 min.
  const overdueEvery = Math.max(1000, Number(process.env.OVERDUE_CHECK_MS ?? 60_000));
  let lastPurge = 0;
  while (!stop) {
    try {
      // Recordatorios: revisión cada 15 s; el aviso llega por el outbox a los dispositivos de la persona.
      if (Date.now() - lastReminders > 15_000) { lastReminders = Date.now(); const n = await fireDueReminders(); if (n) console.log(`[worker] recordatorios disparados: ${n}`);
        const s = await fireSoonEvents(); if (s) console.log(`[worker] avisos de reunión: ${s}`);
        // «Es hoy» (tanda 1.7), en el mismo ciclo que «empieza pronto».
        const td = await fireTodayEvents(); if (td) console.log(`[worker] avisos «es hoy»: ${td}`);
        const mr = await fireDueMailReplies(); if (mr) console.log(`[worker] respuestas de correo programadas: ${mr}`);
        // Mensajes programados, en el mismo ciclo de 15 s (índice parcial: sin pendientes no cuesta nada).
        const p = await sendDueScheduled(); if (p) console.log(`[worker] programados enviados: ${p}`);
        const wp = await sendDueWhatsappSchedules(); if (wp) console.log(`[worker] WhatsApp programados en cola: ${wp}`);
        // Llamadas: quien dejó de latir sale; la llamada vacía se cierra (y se borra la reunión en Chime).
        const k = await reapCalls(); if (k) console.log(`[worker] llamadas actualizadas: ${k}`); }
      if (Date.now() - lastOverdue > overdueEvery) { lastOverdue = Date.now(); const o = await fireOverdueIssues(); if (o) console.log(`[worker] tareas vencidas: ${o}`); }
      if (Date.now() - lastPurge > 600_000) { lastPurge = Date.now(); await purgeViewOnce(); }
      if (Date.now() - lastSchedule > 30_000) { await schedule(); lastSchedule = Date.now(); }
      const worked = await runOne('fast');
      if (!worked) await new Promise((r) => setTimeout(r, 1000));
    } catch (e: any) {
      console.error('[worker] error en ciclo', e.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
    // Una vuelta completa (con o sin error) cuenta como vivo; el carril lento puede tardar minutos y no se vigila.
    watchdog?.beat();
  }
}

/** Los otros carriles: solo toman jobs, sin las tareas periódicas del ciclo principal. */
async function laneLoop(lane: 'slow' | 'links') {
  while (!stop) {
    try {
      if (!(await runOne(lane))) await new Promise((r) => setTimeout(r, 1000));
    } catch (e: any) {
      console.error(`[worker] error en el carril ${lane}`, e.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

let watchdog: ReturnType<typeof startWatchdog> | null = null;
process.on('SIGTERM', () => { stop = true; watchdog?.stop(); });
process.on('SIGINT', () => { stop = true; watchdog?.stop(); });
console.log(`[worker] ${WORKER_ID} iniciado`);
// Igual que el API: aplica migraciones pendientes antes de trabajar (evita consultas a columnas que aún no existen).
void (async () => {
  if (process.env.MIGRATE_ON_START !== 'false') await migrate().catch((e) => console.error('[worker] migraciones', e?.message));
  // Después de migrar: una migración larga no es un ciclo congelado.
  if (!stop) watchdog = startWatchdog('worker');
  await Promise.all([loop(), laneLoop('slow'), laneLoop('links')]);
  await pool.end();
})();
