/**
 * Hasta dónde leyó cada quien en los grupos anónimos, para «3 nuevas». Va por su huella en cada grupo y sin hora: con solo la
 * base de datos no se sabe quién entró a mirar justo antes de que alguien publicara.
 */
import type { Db } from '../db.ts';
import { fingerprint } from '../fingerprint.ts';

interface Place { id: string; salt: Buffer; seq: string }
const readerKey = (room: Pick<Place, 'salt'>, userId: string) => fingerprint('anon', room.salt.toString('base64url'), 'seen', userId);

/** Cuántas publicaciones nuevas tiene la persona en cada grupo (hasta 100). */
export async function unreadIn(db: Db, rooms: Pick<Place, 'id' | 'salt'>[], userId: string): Promise<Map<string, number>> {
  if (!rooms.length) return new Map();
  const { rows } = await db.query(
    `SELECT k.room_id, (SELECT LEAST(count(*), 100)::int FROM anon_posts p WHERE p.room_id = k.room_id AND p.removed_at IS NULL AND p.seq > COALESCE(s.last_seq, 0)) AS n
       FROM unnest($1::uuid[], $2::text[]) AS k(room_id, reader_key) LEFT JOIN anon_seen s ON s.room_id = k.room_id AND s.reader_key = k.reader_key`,
    [rooms.map((r) => r.id), rooms.map((r) => readerKey(r, userId))]);
  return new Map(rows.map((r) => [r.room_id as string, r.n as number]));
}

/** Deja como visto lo publicado hasta ahora en esos grupos. */
export async function markSeen(c: Db, rooms: Place[], userIds: string[]) {
  const rows = rooms.flatMap((r) => userIds.map((u) => ({ room: r.id, key: readerKey(r, u), seq: r.seq })));
  if (rows.length) await c.query(
    `INSERT INTO anon_seen (room_id, reader_key, last_seq) SELECT * FROM unnest($1::uuid[], $2::text[], $3::bigint[])
     ON CONFLICT (room_id, reader_key) DO UPDATE SET last_seq = EXCLUDED.last_seq WHERE anon_seen.last_seq < EXCLUDED.last_seq`, [rows.map((r) => r.room), rows.map((r) => r.key), rows.map((r) => r.seq)]);
}

const roomsOf = async (c: Db, communityId: string) =>
  (await c.query('SELECT id, salt, seq FROM anon_rooms WHERE community_id = $1 AND conversation_id IS NULL', [communityId])).rows as Place[];
/** Quien llega a la comunidad no ve como nuevo lo que ya estaba publicado. */
export const seenOnEntry = async (c: Db, communityId: string, userIds: string[]) => markSeen(c, await roomsOf(c, communityId), userIds);
export async function forgetSeen(c: Db, communityId: string, userId: string) {
  const rooms = await roomsOf(c, communityId);
  await c.query('DELETE FROM anon_seen s USING unnest($1::uuid[], $2::text[]) AS k(room_id, reader_key) WHERE s.room_id = k.room_id AND s.reader_key = k.reader_key', [rooms.map((r) => r.id), rooms.map((r) => readerKey(r, userId))]);
}
