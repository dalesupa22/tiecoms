import { audit, enqueueOutbox, pool, tx } from '../db.ts';
import { badRequest, forbidden, unauthorized } from '../errors.ts';
import { verifyPassword } from '../security.ts';
import { lockAppleAccountForDeletion, queueAppleAccountRevocation } from './apple-auth.ts';
import { leadGone } from './communities.ts';
import * as contacts from './contact-book.ts';
import { PEOPLE } from './domains.ts';
import * as mailbox from './mailbox.ts';
import * as meetings from './meetings.ts';
import * as teams from './teams.ts';

/**
 * Eliminar la cuenta (lo exigen App Store y Google Play). Los mensajes en
 * espacios compartidos son registro de las empresas y se conservan asociados
 * a una cuenta anonimizada: se borran nombre, correo, contraseña, identidades
 * de Google/Microsoft, WhatsApp vinculado, conexiones de correo, Teams y
 * reuniones, lo que anotó de sus contactos, preferencias y recordatorios, y
 * la persona sale de todas sus empresas, espacios y conversaciones.
 */
export async function deleteAccount(userId: string, input: { confirmEmail: string; password?: string }) {
  const { rows } = await pool.query("SELECT email, password_hash FROM users WHERE id = $1 AND kind = 'human' AND disabled_at IS NULL", [userId]);
  const u = rows[0];
  if (!u) throw unauthorized();
  if (String(u.email).toLowerCase() !== input.confirmEmail) throw badRequest('Escribe tu correo para confirmar');
  // Con contraseña se vuelve a pedir; las cuentas solo de Google/Microsoft confirman con el correo.
  if (u.password_hash && !(await verifyPassword(input.password ?? '', u.password_hash))) throw forbidden('Contraseña incorrecta');

  const { waIds, told } = await tx(async (c) => {
    const appleSubjects = await lockAppleAccountForDeletion(c, userId);
    const active = await c.query('SELECT id FROM users WHERE id = $1 AND disabled_at IS NULL FOR NO KEY UPDATE', [userId]);
    if (!active.rows.length) throw unauthorized();
    await queueAppleAccountRevocation(c, userId, appleSubjects);
    // Empresas donde era la única persona dueña: la administración pasa a quien lleve más tiempo.
    const owned = await c.query(
      `SELECT om.org_id FROM organization_memberships om WHERE om.user_id = $1 AND om.role = 'owner'
          AND NOT EXISTS (SELECT 1 FROM organization_memberships o JOIN users u ON u.id = o.user_id AND u.disabled_at IS NULL
            WHERE o.org_id = om.org_id AND o.user_id <> $1 AND o.role = 'owner')`,
      [userId],
    );
    for (const { org_id } of owned.rows) {
      const heir = await c.query(
        `SELECT om.user_id FROM organization_memberships om JOIN users u ON u.id = om.user_id AND u.disabled_at IS NULL
          WHERE om.org_id = $1 AND om.user_id <> $2 ORDER BY (om.role = 'admin') DESC, om.joined_at LIMIT 1`,
        [org_id, userId],
      );
      if (heir.rows[0]) {
        await c.query("UPDATE organization_memberships SET role = 'owner' WHERE org_id = $1 AND user_id = $2", [org_id, heir.rows[0].user_id]);
        await audit(c, userId, 'org.owner_transferred', { type: 'organization', id: org_id }, { to: heir.rows[0].user_id, reason: 'account_deleted' });
      }
    }

    // A quién avisar para que recargue su alcance (colegas y participantes).
    const peers = await c.query(
      `SELECT DISTINCT o.user_id FROM conversation_memberships mine
         JOIN conversation_memberships o ON o.conversation_id = mine.conversation_id AND o.removed_at IS NULL
        WHERE mine.user_id = $1 AND mine.removed_at IS NULL AND o.user_id <> $1
       UNION SELECT o.user_id FROM organization_memberships mine JOIN organization_memberships o ON o.org_id = mine.org_id
        WHERE mine.user_id = $1 AND o.user_id <> $1`,
      [userId],
    );
    const convs = await c.query('UPDATE conversation_memberships SET removed_at = now(), tag = NULL WHERE user_id = $1 AND removed_at IS NULL RETURNING conversation_id', [userId]);
    for (const r of convs.rows) await enqueueOutbox(c, 'rooms.leave', { conversationId: r.conversation_id, userIds: [userId] });
    await c.query('UPDATE workspace_memberships SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await leadGone(c, userId, userId, 'account_deleted');
    const left = await c.query('DELETE FROM organization_memberships WHERE user_id = $1 RETURNING org_id', [userId]);
    // La empresa que se queda sin nadie suelta sus dominios: quien llegue después con uno abre la suya, sin pedirle permiso a nadie.
    const orgs = [left.rows.map((r) => r.org_id)];
    await c.query(`DELETE FROM org_domains d WHERE d.org_id = ANY($1::uuid[]) AND ${PEOPLE('d.org_id')} = 0`, orgs);
    // Tampoco deja sus papeles (RUT, cámara de comercio, certificación bancaria): ya no hay quien los pueda quitar.
    const papers = await c.query(
      `WITH gone AS (DELETE FROM org_documents d WHERE d.org_id = ANY($1::uuid[]) AND ${PEOPLE('d.org_id')} = 0 RETURNING d.file_id)
       UPDATE files SET deleted_at = COALESCE(deleted_at, now()), updated_at = now() WHERE id IN (SELECT file_id FROM gone) RETURNING id, s3_key`, orgs);
    await c.query('UPDATE invitations SET revoked_at = now() WHERE invited_by = $1 AND accepted_at IS NULL AND revoked_at IS NULL', [userId]);
    await c.query('UPDATE org_invitations SET revoked_at = now() WHERE invited_by = $1 AND accepted_at IS NULL AND revoked_at IS NULL', [userId]);
    await c.query('DELETE FROM user_identities WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM sso_codes WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM password_resets WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM company_matches WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM signup_confirmations WHERE email = $1', [u.email]);
    const told = [await mailbox.forget(c, userId), await teams.forget(c, userId), await meetings.forget(c, userId)];
    await contacts.forget(c, userId);
    await c.query('DELETE FROM reminders WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM personal_notes WHERE owner_id = $1', [userId]);
    await c.query('DELETE FROM user_personal_preferences WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM conversation_prefs WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM workspace_prefs WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM read_cursors WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1', [userId]);
    await c.query('DELETE FROM push_subscriptions WHERE session_id IN (SELECT id FROM sessions WHERE user_id = $1)', [userId]);
    // Los archivos personales y las fotos dejan de servirse inmediatamente. El worker
    // borra S3 con reintentos durables; los archivos compartidos del espacio permanecen.
    const personalFiles = await c.query(
      `UPDATE files SET deleted_at = COALESCE(deleted_at, now()), name = NULL, updated_at = now()
        WHERE owner_id = $1 AND (purpose = 'avatar' OR (purpose = 'document' AND (visibility = 'private' OR (workspace_id IS NULL AND conversation_id IS NULL))))
        RETURNING id, s3_key`, [userId],
    );
    for (const file of [...personalFiles.rows, ...papers.rows]) {
      await c.query(
        `INSERT INTO jobs (kind, payload, dedupe_key) VALUES ('account.delete_file', $1, $2)
          ON CONFLICT (dedupe_key) DO NOTHING`,
        [JSON.stringify({ fileId: file.id, key: file.s3_key }), `delete-file:${file.id}`],
      );
    }
    const sigs = await c.query('UPDATE user_signatures SET deleted_at = COALESCE(deleted_at, now()) WHERE user_id = $1 RETURNING id, s3_key', [userId]);
    for (const sig of sigs.rows) {
      await c.query(
        `INSERT INTO jobs (kind, payload, dedupe_key) VALUES ('signature.delete', $1, $2) ON CONFLICT (dedupe_key) DO NOTHING`,
        [JSON.stringify({ key: sig.s3_key }), `delete-signature:${sig.id}`],
      );
    }
    await c.query('DELETE FROM folders WHERE owner_id = $1 AND workspace_id IS NULL', [userId]);
    const wa = await c.query('UPDATE wa_accounts SET removed_at = now(), updated_at = now() WHERE user_id = $1 AND removed_at IS NULL RETURNING id', [userId]);

    const sessions = await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [userId]);
    for (const s of sessions.rows) await enqueueOutbox(c, 'session.revoke', { sessionId: s.id });

    await c.query(
      `UPDATE users SET name = 'Cuenta eliminada', email = 'deleted+' || id || '@deleted.tiecoms.invalid',
              password_hash = NULL, avatar_file_id = NULL, primary_org_id = NULL, email_verified_at = NULL, profile_phone = NULL, profile_company = NULL, profile_bio = NULL, disabled_at = now() WHERE id = $1`,
      [userId],
    );
    if (peers.rows.length) {
      await enqueueOutbox(c, 'account.event', { userIds: peers.rows.map((r) => r.user_id), event: { type: 'scope.changed', reason: 'account.deleted' } });
    }
    await audit(c, userId, 'account.deleted', { type: 'user', id: userId }, { conversations: convs.rowCount, whatsapp: wa.rowCount });
    return { waIds: wa.rows.map((r) => r.id as string), told };
  });
  // Google y los demás cierran ese permiso; si no contestan, aquí ya no queda con qué usarlo.
  await Promise.all(told.map(async (tell) => tell())).catch(() => {});
  // El puente de WhatsApp cierra esas sesiones y borra sus credenciales.
  for (const id of waIds) await pool.query("SELECT pg_notify('tiecoms_wa', $1)", [id]);
  return { ok: true };
}
