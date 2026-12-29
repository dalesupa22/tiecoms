import { mcpChatNotHidden } from './mcp-wa-visibility.ts';
import { pool } from '../db.ts';
import { conflict, forbidden } from '../errors.ts';

type ClaimedTarget = { accountId: string; jid: string; leaseOwner: string };

/** Final read immediately before Baileys. Do not await any other operation between this guard and sendMessage. */
export async function assertScheduledWaSend(outboxId: string, target?: ClaimedTarget) {
  // Immediate sends share the same outbox with native replies. Only schedules carry an MCP token.
  // Recheck the claimed destination and lease in the same snapshot as Chat Lock and send permission.
  const r = (await pool.query(`SELECT o.status AS outbox_status,o.mcp_schedule_id,s.status AS schedule_status,
    (u.disabled_at IS NULL AND a.removed_at IS NULL AND a.send_enabled AND a.status='connected'
      AND a.lease_until>clock_timestamp() AND wa_chat_visible(a.id,c.jid)
      AND ($2::text IS NULL OR (a.lease_owner=$2 AND a.id=$3::uuid AND c.jid=$4))
      AND (o.mcp_schedule_id IS NULL OR (
        s.user_id=u.id AND s.account_id=a.id AND s.jid=c.jid AND t.id IS NOT NULL
        AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())
        AND (t.scopes IS NULL OR 'whatsapp:send'=ANY(t.scopes))
        AND ${mcpChatNotHidden} AND c.jid NOT LIKE '%@broadcast' AND c.jid NOT LIKE '%@newsletter'
        AND (c.integrations_shared OR CASE WHEN t.wa_account_ids IS NULL THEN a.integrations_enabled ELSE a.id=ANY(t.wa_account_ids) END)
      ))) AS authorized
    FROM wa_outbox o JOIN users u ON u.id=o.user_id
    JOIN wa_accounts a ON a.id=o.account_id AND a.user_id=u.id
    JOIN wa_chats c ON c.account_id=a.id AND c.jid=o.jid
    LEFT JOIN mcp_whatsapp_schedules s ON s.id=o.mcp_schedule_id
    LEFT JOIN mcp_tokens t ON t.id=s.mcp_token_id AND t.user_id=u.id
    WHERE o.id=$1`, [outboxId, target?.leaseOwner ?? null, target?.accountId ?? null, target?.jid ?? null])).rows[0];
  if (!r || r.outbox_status !== 'sending') throw conflict('El envío ya no está disponible');
  if (r.mcp_schedule_id && r.schedule_status !== 'sending') throw conflict('La programación ya no está disponible');
  if (!r.authorized) throw forbidden('La autorización fue revocada o el destino ya no está disponible');
}

/** No automatic retry: even an exception can mean WhatsApp accepted the message before a connection failed. */
export async function deliverScheduledWaOutbox<T extends { key?: { id?: string | null } } | undefined>(
  outboxId: string, sendProvider: () => Promise<T>, afterSent?: (sent: T) => Promise<void>,
  target?: ClaimedTarget,
): Promise<T> {
  let sent: T;
  try {
    await assertScheduledWaSend(outboxId, target);
    sent = await sendProvider();
    if (!sent?.key?.id?.trim()) throw new Error('WhatsApp no confirmó el identificador del mensaje. Revisa en WhatsApp antes de reintentar.');
    await pool.query("UPDATE wa_outbox SET status='sent',sent_at=now(),body='',wa_message_id=$2,error=NULL WHERE id=$1", [outboxId, sent.key.id]);
  } catch (e: any) {
    await pool.query("UPDATE wa_outbox SET status='failed',error=$2,body='' WHERE id=$1 AND status='sending'", [outboxId, String(e?.message ?? e).slice(0, 300)]);
    throw e;
  }
  // Provider receipt is already durable. History/download/webhook bookkeeping must never relabel it as failed.
  try { await afterSent?.(sent); } catch { console.error('[wa] envío confirmado, falló el registro local', outboxId); }
  return sent;
}
