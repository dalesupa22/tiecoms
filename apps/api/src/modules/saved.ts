/**
 * Guardados, como los de X (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): cualquier mensaje, con carpetas propias. Son
 * personales: quien escribió el mensaje no se entera. Si la persona sale del chat, lo que guardó de ahí deja de verse
 * (y vuelve si regresa con ese historial).
 */
import type { z } from 'zod';
import { SAVED_FOLDERS_MAX, type SavedFolderDTO, type SavedIndexDTO, type SavedPageDTO, type SavedQuery } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, notFound, viewOnceConflict } from '../errors.ts';
import { forViewer, toMessageDTO, withMine } from './messages.ts';

/** Los más recientes que el cliente conoce de entrada para marcarlos en el chat. */
const INDEX_MAX = 5000;

/** Guardado y todavía a la vista de la persona. */
const VISIBLE = `saved_messages s
  JOIN messages m ON m.id = s.message_id AND m.deleted_at IS NULL
  JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
  JOIN conversation_memberships cm ON cm.conversation_id = c.id AND cm.user_id = s.user_id AND cm.removed_at IS NULL AND m.seq > cm.history_from_seq
  LEFT JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = s.user_id
 WHERE s.user_id = $1 AND (c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())))`;

const changed = (c: Tx, userId: string) => enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'saved.updated' } });

async function ownFolder(db: Db, userId: string, folderId: string) {
  const { rows } = await db.query('SELECT id, name FROM saved_folders WHERE id = $1 AND user_id = $2', [folderId, userId]);
  if (!rows[0]) throw notFound('Carpeta');
  return rows[0] as { id: string; name: string };
}

export async function index(userId: string): Promise<SavedIndexDTO> {
  const [folders, items] = await Promise.all([
    pool.query('SELECT id, name FROM saved_folders WHERE user_id = $1 ORDER BY lower(name)', [userId]),
    pool.query(`SELECT s.message_id, s.folder_id FROM ${VISIBLE} ORDER BY s.saved_at DESC LIMIT ${INDEX_MAX}`, [userId]),
  ]);
  const count = new Map<string, number>();
  for (const r of items.rows) if (r.folder_id) count.set(r.folder_id, (count.get(r.folder_id) ?? 0) + 1);
  return {
    folders: folders.rows.map((f) => ({ id: f.id, name: f.name, count: count.get(f.id) ?? 0 })),
    messages: Object.fromEntries(items.rows.map((r) => [r.message_id, r.folder_id ?? null])),
    total: items.rows.length,
  };
}

const KIND: Record<string, string> = {
  link: `m.body ~* '\\mhttps?://'`,
  media: `EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(m.attachments, '[]')) x WHERE x->>'contentType' LIKE 'image/%' OR (x->>'contentType' LIKE 'video/%'))`,
  file: `EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(m.attachments, '[]')) x WHERE COALESCE(x->>'kind', '') <> 'voice' AND x->>'contentType' NOT LIKE 'image/%' AND x->>'contentType' NOT LIKE 'video/%')`,
  voice: `EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(m.attachments, '[]')) x WHERE x->>'kind' = 'voice')`,
};

export async function list(userId: string, q: z.infer<typeof SavedQuery>): Promise<SavedPageDTO> {
  if (q.folder && q.folder !== 'none') await ownFolder(pool, userId, q.folder);
  const words = q.q ? q.q.split(/\s+/).filter(Boolean).slice(0, 6) : [];
  const { rows } = await pool.query(
    `SELECT m.*, s.folder_id AS saved_folder, s.saved_at FROM ${VISIBLE}
        AND ($2::text IS NULL OR ($2 = 'none' AND s.folder_id IS NULL) OR s.folder_id::text = $2)
        AND ${KIND[q.kind] ?? 'true'}
        AND ($3::timestamptz IS NULL OR s.saved_at < $3)
        AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) w
          WHERE position(tiecoms_fold(w) IN tiecoms_fold(m.body || ' ' || COALESCE((SELECT u.name FROM users u WHERE u.id = m.author_id), '') || ' ' || COALESCE(c.name, '')
            || ' ' || COALESCE((SELECT string_agg(x->>'name', ' ') FROM jsonb_array_elements(COALESCE(m.attachments, '[]')) x), ''))) = 0)
      ORDER BY s.saved_at DESC LIMIT $5`,
    [userId, q.folder ?? null, q.before ?? null, words, q.limit + 1]);
  const page = rows.slice(0, q.limit);
  const messages = await withMine(pool, userId, page.map((r) => forViewer(toMessageDTO(r), userId)));
  return { items: page.map((r, i) => ({ message: messages[i]!, folderId: r.saved_folder ?? null, savedAt: new Date(r.saved_at).toISOString() })), hasMore: rows.length > q.limit };
}

/** Guarda un mensaje o lo cambia de carpeta. Sin `folderId` se queda en la que estaba. */
export async function save(userId: string, messageId: string, folderId?: string | null): Promise<{ folderId: string | null }> {
  return tx(async (c) => {
    const m = (await c.query('SELECT conversation_id, seq, kind, body, deleted_at, view_once FROM messages WHERE id = $1', [messageId])).rows[0];
    if (!m) throw notFound('Mensaje');
    const a = await conversationAccess(c, userId, m.conversation_id, 'read');
    if (a.oversight || m.seq <= a.historyFromSeq || m.deleted_at) throw notFound('Mensaje');
    if (m.view_once) throw viewOnceConflict();
    if (folderId) await ownFolder(c, userId, folderId);
    const { rows } = await c.query(
      `INSERT INTO saved_messages (user_id, message_id, folder_id) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, message_id) DO UPDATE SET folder_id = CASE WHEN $4 THEN EXCLUDED.folder_id ELSE saved_messages.folder_id END RETURNING folder_id`,
      [userId, messageId, folderId ?? null, folderId !== undefined]);
    await changed(c, userId);
    return { folderId: rows[0].folder_id ?? null };
  });
}

export async function unsave(userId: string, messageId: string) {
  return tx(async (c) => {
    const r = await c.query('DELETE FROM saved_messages WHERE user_id = $1 AND message_id = $2', [userId, messageId]);
    if (r.rowCount) await changed(c, userId);
    return { ok: true };
  });
}

const taken = (err: any): never => { throw err?.code === '23505' ? conflict('Ya tienes una carpeta con ese nombre') : err; };

export async function createFolder(userId: string, name: string): Promise<SavedFolderDTO> {
  return tx(async (c) => {
    const n = (await c.query('SELECT count(*)::int AS n FROM saved_folders WHERE user_id = $1', [userId])).rows[0].n;
    if (n >= SAVED_FOLDERS_MAX) throw badRequest(`Puedes tener hasta ${SAVED_FOLDERS_MAX} carpetas`);
    const { rows } = await c.query('INSERT INTO saved_folders (user_id, name) VALUES ($1,$2) RETURNING id, name', [userId, name]);
    await changed(c, userId);
    return { id: rows[0].id as string, name: rows[0].name as string, count: 0 };
  }).catch(taken);
}

export async function renameFolder(userId: string, folderId: string, name: string) {
  return tx(async (c) => {
    await ownFolder(c, userId, folderId);
    await c.query('UPDATE saved_folders SET name = $2 WHERE id = $1', [folderId, name]);
    await changed(c, userId);
    return { ok: true };
  }).catch(taken);
}

/** Borra la carpeta; lo que tenía sigue guardado, sin carpeta. */
export async function deleteFolder(userId: string, folderId: string) {
  return tx(async (c) => {
    await ownFolder(c, userId, folderId);
    await c.query('DELETE FROM saved_folders WHERE id = $1', [folderId]);
    await changed(c, userId);
    return { ok: true };
  });
}
