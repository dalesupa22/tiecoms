/**
 * Grupos anónimos de una comunidad, como los subreddits (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): publicaciones con votos,
 * comentarios anidados y encuestas, sin que nadie en la comunidad sepa quién escribió, tampoco quien la administra.
 *
 * Reglas que sostienen esa promesa (si algo aquí cambia, que las siga cumpliendo; anon-chat.ts vive de las mismas):
 *  - Ninguna tabla anon_* guarda el id de la persona. author_key, voter_key y reporter_key son huellas HMAC con la clave del
 *    servidor (ANON_KEY) y una sal al azar por cuarto (anon_rooms). Con solo la base de datos no se puede saber quién es;
 *    quien opera los servidores y tiene la clave, técnicamente sí, y así se le dice a la gente.
 *  - Cada cuarto da un alias distinto: lo que alguien dice en uno no se puede atar con lo que dice en otro.
 *  - Las huellas de voto y reporte cambian con cada publicación: no se puede seguir a alguien por lo que vota.
 *  - Ni auditoría, ni registros con el id, ni notificaciones, ni búsqueda general, ni gg. Los avisos en vivo dicen qué
 *    publicación cambió, nunca quién.
 *  - Mirar no deja rastro con el nombre: el alias se guarda al escribir por primera vez, y lo leído va por huella (anon-seen.ts).
 *  - Con menos de ANON_MIN_MEMBERS personas no se puede escribir: sería adivinar.
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  ANON_MIN_MEMBERS, type AnonAliasDTO, type AnonCommentDTO, type AnonCommentInput, type AnonFeedDTO, type AnonFeedQuery, type AnonModerateInput, type AnonPostDTO, type AnonPostInput,
  type AnonReportDTO, type AnonRoomDTO, type AnonSpaceDTO, type AnonThreadDTO,
} from '@tiecoms/contracts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFoundBecause, notFound } from '../errors.ts';
import { fingerprint, fingerprintId } from '../fingerprint.ts';
import { markSeen, unreadIn } from './anon-seen.ts';
import { ANIMALS, COLORS, aliasCount, rejectReason } from './anon-words.ts';
import { communityAccess, tellCommunity, type CommunityAccessInfo } from './communities.ts';
import { castVote, draftPoll, loadPolls, myVotes, savePoll } from './polls.ts';

const PINNED_MAX = 3;
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/** Un cuarto: un grupo anónimo, o los alias de un grupo normal donde se puede escribir sin nombre (anon-chat.ts), que no tiene sal propia: cada día la suya. Si ese grupo no es de una comunidad, `community_id` es null. */
export interface Room { id: string; community_id: string | null; conversation_id: string | null; name: string; icon: string | null; description: string; salt: Buffer; seq: string }
export const ROOM = 'r.id, r.community_id, r.conversation_id, r.name, r.icon, r.description, r.salt, r.seq';

// ---------- Huellas ----------
const salt = (room: Pick<Room, 'salt'>) => room.salt.toString('base64url');
/** Quién soy en este cuarto: siempre la misma, y distinta en cualquier otro. */
export const authorKey = (room: Pick<Room, 'salt'>, userId: string) => fingerprint('anon', salt(room), 'author', userId);
/** Con alias de una sola vez: distinta en cada publicación, así no se puede atar a lo demás que escribí. */
const onceKey = (room: Pick<Room, 'salt'>, userId: string, postId: string) => fingerprint('anon', salt(room), 'once', userId, postId);
/** El id de lo que se publica sale del borrador: al reintentar se encuentra lo que ya salió, y no se guarda de quién era el intento ni cuál fue. */
const draftId = (room: Pick<Room, 'salt'>, userId: string, where: string, clientId?: string) => (clientId ? fingerprintId('anon', salt(room), 'draft', userId, where, clientId) : randomUUID());
const voteKey = (room: Pick<Room, 'salt'>, userId: string, targetId: string) => fingerprint('anon', salt(room), 'vote', userId, targetId);
const reportKey = (room: Pick<Room, 'salt'>, userId: string, targetId: string) => fingerprint('anon', salt(room), 'report', userId, targetId);

// ---------- Alias ----------
/** El alias se guarda como un código corto: «12-3», «12-3-2» (repetido) o «x4821» (de una sola vez). */
export function aliasFrom(id: string, code: string): AnonAliasDTO {
  if (code.startsWith('x')) return { key: id, name: `Anónimo ${code.slice(1)}`, nameEn: `Anonymous ${code.slice(1)}`, emoji: '🎭', color: '#8A8F98', oneTime: true };
  const [animal, color, turn] = code.split('-').map(Number);
  const a = ANIMALS[animal!]!;
  const c = COLORS[color!]!;
  const n = turn ? ` ${turn}` : '';
  return { key: id, name: `${a.es} ${c.es}${n}`, nameEn: `${c.en} ${a.en}${n}`, emoji: a.emoji, color: c.hex };
}

/**
 * El alias fijo de una huella, sin repetir ninguno del cuarto. Solo se guarda (`save`) al escribir: guardarlo al entrar a mirar
 * dejaría la hora en que llegó cada quien al lado de su alias. El id sale de la huella, así que ya es el definitivo; el
 * nombre cambia solo si otra persona escribe antes con ese mismo. `day`: en un grupo normal, solo vale ese día.
 */
export async function aliasOf(c: Db, roomId: string, key: string, save = true, day: string | null = null): Promise<{ id: string; code: string }> {
  const find = async () => (await c.query('SELECT id, code FROM anon_aliases WHERE room_id = $1 AND author_key = $2', [roomId, key])).rows[0] as { id: string; code: string } | undefined;
  const known = await find();
  if (known) return known;
  const id = fingerprintId('anon', 'alias', roomId, key);
  // El punto de partida sale de la huella (no del orden de llegada) y se avanza hasta uno libre.
  const start = createHash('sha256').update(key).digest().readUInt32BE(0) % aliasCount;
  // El de un día no se repite en dos meses: quien lea hacia atrás creería que es la misma persona.
  const { rows: others } = await c.query("SELECT code, day IS NOT DISTINCT FROM $2::date AS now FROM anon_aliases WHERE room_id = $1 AND code NOT LIKE 'x%' AND ($2::date IS NULL OR day > $2::date - 60)", [roomId, day]);
  const taken = new Set(others.map((r) => r.code as string));
  // Mientras alcancen, un animal que nadie tenga ahí: «Bisonte café» y «Bisonte verde» parecen la misma persona.
  const used = new Set(others.filter((r) => r.now).map((r) => Number(r.code.split('-')[0])));
  const alone = used.size < ANIMALS.length;
  for (let i = 0; i < aliasCount * 50; i++) {
    const n = (start + i * 131) % aliasCount;
    const turn = Math.floor(i / aliasCount);
    const code = `${n % ANIMALS.length}-${Math.floor(n / ANIMALS.length)}${turn ? `-${turn + 1}` : ''}`;
    if (taken.has(code) || (alone && !turn && used.has(n % ANIMALS.length))) continue;
    if (!save) return { id, code };
    const { rows } = await c.query('INSERT INTO anon_aliases (id, room_id, day, author_key, code) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id, code', [id, roomId, day, key, code]);
    if (rows[0]) return rows[0];
    // Otra persona tomó ese alias, o yo mismo desde otro dispositivo.
    const mine = await find();
    if (mine) return mine;
  }
  throw new Error('sin alias libres');
}

async function oneTimeAlias(c: Tx, roomId: string, key: string): Promise<{ id: string; code: string }> {
  for (let i = 0; i < 40; i++) {
    const code = `x${randomInt(1000, i < 20 ? 10_000 : 1_000_000)}`;
    const { rows } = await c.query('INSERT INTO anon_aliases (id, room_id, author_key, code) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id, code', [randomUUID(), roomId, key, code]);
    if (rows[0]) return rows[0];
  }
  throw new Error('sin alias libres');
}

// ---------- Permisos ----------
interface Space { a: CommunityAccessInfo; rooms: Room[] }
/** Estar en la comunidad y que tenga grupos anónimos. `moderate`: además, administrarla. */
async function space(db: Db, userId: string, communityId: string, need: 'read' | 'moderate' = 'read'): Promise<Space> {
  const a = await communityAccess(db, userId, communityId);
  const { rows } = await db.query(`SELECT ${ROOM} FROM anon_rooms r WHERE r.community_id = $1 AND r.conversation_id IS NULL AND r.archived_at IS NULL ORDER BY r.position, r.created_at`, [communityId]);
  if (!rows.length) throw notFoundBecause('Esa comunidad no tiene grupos anónimos');
  if (need === 'moderate' && !a.canManage) throw forbidden('Solo quien administra la comunidad puede moderar');
  return { a, rooms: rows as Room[] };
}
const roomIn = (s: Space, roomId: string): Room => { const x = s.rooms.find((y) => y.id === roomId); if (!x) throw notFound('Grupo anónimo'); return x; };

/** Hasta cuándo está en silencio la persona en ese cuarto, también si la silenciaron por un alias de una sola vez o de otro día. */
export async function mutedUntil(db: Db, room: Room, userId: string): Promise<Date | null> {
  const { rows } = await db.query(
    'SELECT m.author_key, m.post_id, m.until, d.salt FROM anon_mutes m LEFT JOIN anon_days d ON d.room_id = m.room_id AND d.day = m.day WHERE m.room_id = $1 AND m.until > now()', [room.id]);
  let last: Date | null = null;
  for (const r of rows) {
    if (r.author_key !== (r.post_id ? onceKey(room, userId, r.post_id) : authorKey(r.salt ? r : room, userId))) continue;
    if (!last || r.until > last) last = r.until;
  }
  return last;
}

/** Cuántas personas faltan para poder escribir: en la comunidad, o en el grupo si el cuarto es de un grupo. */
export async function missing(db: Db, room: Pick<Room, 'community_id' | 'conversation_id'>): Promise<number> {
  const there = `wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())`;
  const { rows } = room.conversation_id
    // Un chat armado con varias personas no tiene espacio: ahí cuentan las del chat.
    ? await db.query(
      `SELECT count(*)::int AS n FROM conversation_memberships cm JOIN conversations cv ON cv.id = cm.conversation_id JOIN users u ON u.id = cm.user_id AND u.kind = 'human' AND u.disabled_at IS NULL
        WHERE cm.conversation_id = $1 AND cm.removed_at IS NULL AND (cv.workspace_id IS NULL OR EXISTS (SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = cv.workspace_id AND wm.user_id = cm.user_id AND ${there}))`, [room.conversation_id])
    : await db.query(`SELECT count(*)::int AS n FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.kind = 'human' AND u.disabled_at IS NULL WHERE wm.workspace_id = $1 AND ${there}`, [room.community_id]);
  return Math.max(0, ANON_MIN_MEMBERS - rows[0].n);
}

/** Antes de publicar, comentar, editar o escribir con un alias en un grupo. */
export async function ensureWritable(c: Tx, room: Room, words: string[], userId: string, text: string) {
  const left = await missing(c, room);
  if (left) throw new ApiError(409, 'anon_few_people', `Falta${left === 1 ? '' : 'n'} ${left} persona${left === 1 ? '' : 's'} ${room.conversation_id ? 'en el grupo' : 'en la comunidad'} para escribir en anónimo: con menos de ${ANON_MIN_MEMBERS} sería fácil adivinar quién fue`);
  const until = await mutedUntil(c, room, userId);
  if (until) throw new ApiError(403, 'anon_muted', room.conversation_id ? 'Quien administra el grupo pausó tu alias por un tiempo. Puedes escribir con tu nombre' : 'Quien modera pausó tu participación aquí por un tiempo. Puedes leer y votar', { until: until.toISOString() });
  const why = rejectReason(text, words);
  if (why === 'contact') throw new ApiError(400, 'anon_contact', 'En anónimo no se publican teléfonos ni correos: así se cuida a la gente y a ti');
  if (why) throw new ApiError(400, 'anon_words', 'Ese texto tiene insultos o amenazas. Cámbialo y vuelve a intentar');
}

async function spaceDTO(c: Tx, s: Space, userId: string, room: Room | null): Promise<AnonSpaceDTO> {
  const id = s.a.row.workspace_id;
  const unread = await unreadIn(c, s.rooms, userId);
  const me = room ? await aliasOf(c, room.id, authorKey(room, userId), false) : null;
  const reports = s.a.canManage ? (await c.query('SELECT count(DISTINCT COALESCE(comment_id, post_id))::int AS n FROM anon_reports WHERE room_id = ANY($1) AND resolved_at IS NULL', [s.rooms.map((r) => r.id)])).rows[0].n : undefined;
  return {
    communityId: id, rooms: s.rooms.map((r): AnonRoomDTO => ({ id: r.id, name: r.name, icon: r.icon, description: r.description, unread: unread.get(r.id) ?? 0 })), roomId: room?.id ?? null,
    missing: await missing(c, room ?? s.rooms[0]!), me: me ? aliasFrom(me.id, me.code) : null, mutedUntil: room ? iso(await mutedUntil(c, room, userId)) : null, canModerate: s.a.canManage,
    ...(reports === undefined ? {} : { reports }),
  };
}

const tell = (c: Tx, a: CommunityAccessInfo, roomId: string, postId: string, what: 'post' | 'comment' | 'vote' | 'change', seq?: number) =>
  tellCommunity(c, a.row.announcements_id, { type: 'anon.updated', communityId: a.row.workspace_id, roomId, postId, what, ...(seq === undefined ? {} : { seq }) });

// ---------- Lectura ----------
const POST = `p.id, p.room_id, p.seq, p.author_key, p.alias_id, p.title, p.body, p.tag, p.created_at, p.edited_at, p.removed_at, p.removed_by, p.pinned_at, p.locked_at,
  p.score, p.comment_count, al.code, (SELECT pl.id FROM polls pl WHERE pl.post_id = p.id) AS poll_id`;
const FROM = 'anon_posts p JOIN anon_aliases al ON al.id = p.alias_id';

async function postDTOs(db: Db, s: Space, userId: string, rows: any[]): Promise<AnonPostDTO[]> {
  if (!rows.length) return [];
  const room = new Map(s.rooms.map((x) => [x.id, x]));
  const mine = new Map(s.rooms.map((x) => [x.id, authorKey(x, userId)]));
  const [votes, polls] = await Promise.all([
    db.query('SELECT v.target_id, v.value FROM unnest($1::uuid[], $2::text[]) AS k(target_id, voter_key) JOIN anon_votes v ON v.target_id = k.target_id AND v.voter_key = k.voter_key',
      [rows.map((r) => r.id), rows.map((r) => voteKey(room.get(r.room_id)!, userId, r.id))]),
    loadPolls(db, rows.filter((r) => r.poll_id && !r.removed_at).map((r) => r.poll_id)),
  ]);
  const chosen = await myVotes(db, userId, [...polls.values()]);
  const vote = new Map(votes.rows.map((v) => [v.target_id as string, v.value as -1 | 1]));
  return rows.map((r) => {
    const poll = polls.get(r.poll_id);
    // Lo que quitó quien modera lo sigue leyendo quien lo escribió y quien modera; el resto ve el hueco.
    const own = r.author_key === mine.get(r.room_id) || r.author_key === onceKey(room.get(r.room_id)!, userId, r.id);
    const hide = !!r.removed_at && !(r.removed_by === 'moderator' && (own || s.a.canManage));
    return {
      id: r.id, communityId: s.a.row.workspace_id, roomId: r.room_id, seq: Number(r.seq), alias: r.removed_by === 'author' ? null : aliasFrom(r.alias_id, r.code), mine: own,
      title: hide ? '' : r.title, body: hide ? '' : r.body, tag: r.tag, createdAt: iso(r.created_at)!, editedAt: iso(r.edited_at), removed: r.removed_at ? r.removed_by : null,
      pinned: !!r.pinned_at, locked: !!r.locked_at, score: r.score, myVote: vote.get(r.id) ?? 0, comments: r.comment_count,
      ...(poll && !hide ? { poll: { ...poll, mine: chosen.get(poll.id) ?? [] } } : {}),
    };
  });
}

/** Lo caliente mezcla votos, conversación y qué tan nuevo es: diez horas valen lo mismo que multiplicar por diez los votos. */
const ORDER = {
  hot: `(sign(p.score) * log(GREATEST(abs(p.score), 1)) + 0.5 * log(1 + p.comment_count) + extract(epoch FROM p.created_at) / 36000) DESC, p.id`,
  new: `p.created_at DESC, p.id`,
  top: `p.score DESC, p.comment_count DESC, p.created_at DESC, p.id`,
};

/** Lo de un grupo, o lo de todos juntos si no se dice cuál (como la portada de Reddit: ahí lo fijado no se adelanta). */
export async function feed(userId: string, communityId: string, q: z.infer<typeof AnonFeedQuery>): Promise<AnonFeedDTO> {
  return tx(async (c) => {
    const s = await space(c, userId, communityId);
    const room = q.room ? roomIn(s, q.room) : null;
    const within = (room ? [room] : s.rooms).map((r) => r.id);
    const words = q.q ? q.q.split(/\s+/).filter(Boolean).slice(0, 6) : [];
    let ids: string[] | null = null;
    if (q.mine) {
      // Lo mío: lo que publiqué (también con alias de una sola vez) y donde comenté.
      const byRoom = new Map(s.rooms.map((x) => [x.id, x]));
      const me = new Map(s.rooms.map((x) => [x.id, authorKey(x, userId)]));
      const all = await c.query(
        `SELECT p.id, p.room_id, p.author_key, EXISTS (SELECT 1 FROM anon_comments x WHERE x.post_id = p.id AND x.author_key = ANY($2) AND x.removed_at IS NULL) AS talked
           FROM anon_posts p WHERE p.room_id = ANY($1) ORDER BY p.created_at DESC LIMIT 5000`, [within, [...me.values()]]);
      ids = all.rows.filter((r) => r.talked || r.author_key === me.get(r.room_id) || r.author_key === onceKey(byRoom.get(r.room_id)!, userId, r.id)).map((r) => r.id);
    }
    const { rows } = await c.query(
      `SELECT ${POST} FROM ${FROM} WHERE p.room_id = ANY($1) AND (p.removed_at IS NULL OR ($2::uuid[] IS NOT NULL AND p.removed_by = 'moderator')) AND ($2::uuid[] IS NULL OR p.id = ANY($2))
          AND ($3::text IS NULL OR p.tag = $3)
          AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) w WHERE position(tiecoms_fold(w) IN tiecoms_fold(p.title || ' ' || p.body)) = 0)
        ORDER BY ${room && q.sort !== 'top' ? '(p.pinned_at IS NOT NULL) DESC, ' : ''}${ORDER[q.sort]} LIMIT $5 OFFSET $6`,
      [within, ids, q.tag ?? null, words, q.limit + 1, q.offset]);
    // Dos segundos de margen: algo recién publicado puede no haberse guardado del todo cuando se leyó esta lista.
    const asOf = (await c.query("SELECT now() - interval '2 seconds' AS at")).rows[0].at;
    return { space: await spaceDTO(c, s, userId, room), posts: await postDTOs(c, s, userId, rows.slice(0, q.limit)), hasMore: rows.length > q.limit, asOf: iso(asOf)! };
  });
}

async function comments(db: Db, { a, room }: Place, userId: string, postId: string): Promise<AnonCommentDTO[]> {
  const { rows } = await db.query(
    `SELECT x.id, x.parent_id, x.author_key, x.alias_id, x.op, x.body, x.created_at, x.edited_at, x.removed_at, x.removed_by, x.score, al.code
       FROM anon_comments x JOIN anon_aliases al ON al.id = x.alias_id WHERE x.post_id = $1 ORDER BY x.created_at, x.id`, [postId]);
  const votes = await db.query('SELECT v.target_id, v.value FROM unnest($1::uuid[], $2::text[]) AS k(target_id, voter_key) JOIN anon_votes v ON v.target_id = k.target_id AND v.voter_key = k.voter_key',
    [rows.map((r) => r.id), rows.map((r) => voteKey(room, userId, r.id))]);
  const vote = new Map(votes.rows.map((v) => [v.target_id as string, v.value as -1 | 1]));
  const me = new Set([authorKey(room, userId), onceKey(room, userId, postId)]);
  // De un comentario quitado queda el hueco solo si alguien le contestó: si no, no hay nada que entender.
  const needed = new Set<string>();
  const parent = new Map(rows.map((r) => [r.id as string, r.parent_id as string | null]));
  for (const r of rows) if (!r.removed_at) for (let p = r.parent_id as string | null; p && !needed.has(p); p = parent.get(p) ?? null) needed.add(p);
  return rows.filter((r) => !r.removed_at || needed.has(r.id) || (r.removed_by === 'moderator' && (a.canManage || me.has(r.author_key)))).map((r) => {
    const own = me.has(r.author_key);
    const hide = !!r.removed_at && !(r.removed_by === 'moderator' && (own || a.canManage));
    return {
      id: r.id, postId, parentId: r.parent_id, alias: r.removed_by === 'author' ? null : aliasFrom(r.alias_id, r.code), mine: own, op: r.op, body: hide ? '' : r.body,
      createdAt: iso(r.created_at)!, editedAt: iso(r.edited_at), removed: r.removed_at ? r.removed_by : null, score: r.score, myVote: vote.get(r.id) ?? 0,
    };
  });
}

/** Dónde está una publicación: la comunidad, sus grupos anónimos y en cuál de ellos. */
interface Place extends Space { room: Room }
/** La publicación y su grupo, visible para la persona. */
async function postRow(c: Db, userId: string, postId: string, opts: { need?: 'read' | 'moderate'; lock?: boolean } = {}): Promise<{ at: Place; r: any }> {
  const where = (await c.query('SELECT r.community_id, p.room_id FROM anon_posts p JOIN anon_rooms r ON r.id = p.room_id WHERE p.id = $1', [postId])).rows[0];
  if (!where) throw notFound('Publicación');
  const gone = (e: unknown) => { throw e instanceof ApiError && e.status === 404 ? notFound('Publicación') : e; };
  const s = await space(c, userId, where.community_id, opts.need).catch(gone);
  const room = s.rooms.find((x) => x.id === where.room_id);
  if (!room) throw notFound('Publicación');
  if (opts.lock) await c.query('SELECT 1 FROM anon_posts WHERE id = $1 FOR UPDATE', [postId]);
  const r = (await c.query(`SELECT ${POST} FROM ${FROM} WHERE p.id = $1`, [postId])).rows[0];
  return { at: { ...s, room }, r };
}
async function commentRow(c: Tx, userId: string, commentId: string, need: 'read' | 'moderate' = 'read') {
  const x = (await c.query('SELECT post_id FROM anon_comments WHERE id = $1', [commentId])).rows[0];
  if (!x) throw notFound('Comentario');
  const { at, r: post } = await postRow(c, userId, x.post_id, { need, lock: true });
  const r = (await c.query('SELECT id, post_id, author_key, alias_id, body, removed_at, removed_by FROM anon_comments WHERE id = $1 FOR UPDATE', [commentId])).rows[0];
  return { at, post, r };
}

const onePost = async (c: Db, s: Space, userId: string, postId: string) =>
  (await postDTOs(c, s, userId, (await c.query(`SELECT ${POST} FROM ${FROM} WHERE p.id = $1`, [postId])).rows))[0]!;
const oneComment = async (c: Db, at: Place, userId: string, postId: string, id: string) => (await comments(c, at, userId, postId)).find((x) => x.id === id);

export async function thread(userId: string, postId: string): Promise<AnonThreadDTO> {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId);
    return { space: await spaceDTO(c, at, userId, at.room), post: (await postDTOs(c, at, userId, [r]))[0]!, comments: await comments(c, at, userId, postId) };
  });
}

/** Deja como visto lo publicado hasta ahora en un grupo, o en todos (para «3 nuevas»). */
export async function seen(userId: string, communityId: string, roomId?: string) {
  return tx(async (c) => {
    const s = await space(c, userId, communityId);
    const rooms = roomId ? [roomIn(s, roomId)] : s.rooms;
    // Sin aviso a mis otros dispositivos: quedaría escrito a qué hora entré, y quien publica es quien suele mirar primero.
    await markSeen(c, rooms, [userId]);
    return { ok: true };
  });
}

// ---------- Escribir ----------
export async function createPost(userId: string, communityId: string, input: z.output<typeof AnonPostInput>): Promise<{ post: AnonPostDTO }> {
  return tx(async (c) => {
    const s = await space(c, userId, communityId);
    if (!input.roomId && s.rooms.length > 1) throw badRequest('Elige en cuál grupo anónimo publicar');
    const room = input.roomId ? roomIn(s, input.roomId) : s.rooms[0]!;
    // Uno a la vez por grupo: el orden de llegada y los alias salen de aquí.
    await c.query('SELECT 1 FROM anon_rooms WHERE id = $1 FOR UPDATE', [room.id]);
    const id = draftId(room, userId, 'post', input.clientId), sent = (await c.query('SELECT removed_at FROM anon_posts WHERE id = $1', [id])).rows[0];
    if (sent?.removed_at) throw conflict('Esa publicación ya no está');
    if (sent) return { post: await onePost(c, s, userId, id) };
    await ensureWritable(c, room, s.a.row.anon_words, userId, [input.title, input.body, ...(input.poll?.options ?? [])].join('\n'));
    const key = input.oneTime ? onceKey(room, userId, id) : authorKey(room, userId);
    const alias = input.oneTime ? await oneTimeAlias(c, room.id, key) : await aliasOf(c, room.id, key);
    const seq = Number((await c.query('UPDATE anon_rooms SET seq = seq + 1 WHERE id = $1 RETURNING seq', [room.id])).rows[0].seq);
    await c.query('INSERT INTO anon_posts (id, room_id, seq, author_key, alias_id, title, body, tag) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, room.id, seq, key, alias.id, input.title, input.body, input.tag ?? null]);
    // La encuesta de una publicación siempre es secreta.
    if (input.poll) await savePoll(c, draftPoll({ ...input.poll, question: input.title, secret: true }), { postId: id });
    await tell(c, s.a, room.id, id, 'post', seq);
    return { post: await onePost(c, s, userId, id) };
  });
}

export async function editPost(userId: string, postId: string, body: string): Promise<{ post: AnonPostDTO }> {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId, { lock: true });
    if (![authorKey(at.room, userId), onceKey(at.room, userId, postId)].includes(r.author_key)) throw forbidden('Solo la edita quien la escribió');
    if (r.removed_at) throw conflict('Esa publicación ya no está');
    await ensureWritable(c, at.room, at.a.row.anon_words, userId, body);
    await c.query('UPDATE anon_posts SET body = $2, edited_at = now() WHERE id = $1', [postId, body]);
    await tell(c, at.a, at.room.id, postId, 'change');
    return { post: await onePost(c, at, userId, postId) };
  });
}

/**
 * Quien la escribió la borra: se va el texto, no solo se esconde. Los comentarios de los demás quedan, y lo que ya
 * reportaron también (con su copia) hasta que alguien lo revise: borrar no es una forma de librarse.
 */
export async function deletePost(userId: string, postId: string) {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId, { lock: true });
    if (![authorKey(at.room, userId), onceKey(at.room, userId, postId)].includes(r.author_key)) throw forbidden('Solo la borra quien la escribió');
    if (r.removed_by === 'author') return { ok: true };
    await c.query("UPDATE anon_posts SET title = '', body = '', tag = NULL, removed_at = now(), removed_by = 'author', pinned_at = NULL WHERE id = $1", [postId]);
    await c.query('DELETE FROM polls WHERE post_id = $1', [postId]);
    await tell(c, at.a, at.room.id, postId, 'change');
    return { ok: true };
  });
}

const recount = (c: Tx, postId: string) => c.query('UPDATE anon_posts SET comment_count = (SELECT count(*) FROM anon_comments WHERE post_id = $1 AND removed_at IS NULL) WHERE id = $1', [postId]);

export async function createComment(userId: string, postId: string, input: z.output<typeof AnonCommentInput>): Promise<{ comment: AnonCommentDTO }> {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId, { lock: true });
    if (r.removed_at) throw conflict('Esa publicación ya no está');
    const id = draftId(at.room, userId, postId, input.clientId), sent = (await c.query('SELECT removed_at FROM anon_comments WHERE id = $1', [id])).rows[0];
    if (sent?.removed_at) throw conflict('Ese comentario ya no está');
    if (sent) return { comment: (await oneComment(c, at, userId, postId, id))! };
    if (r.locked_at) throw conflict('Quien modera cerró esta conversación');
    await ensureWritable(c, at.room, at.a.row.anon_words, userId, input.body);
    if (input.parentId) {
      const p = (await c.query('SELECT removed_at FROM anon_comments WHERE id = $1 AND post_id = $2', [input.parentId, postId])).rows[0];
      if (!p) throw badRequest('El comentario que respondes no es de esta publicación');
      if (p.removed_at) throw conflict('Ese comentario ya no está');
    }
    // En mi propia publicación sigo con el alias con el que la abrí: con otro, se podría atar uno con el otro.
    const mine = [authorKey(at.room, userId), onceKey(at.room, userId, postId)];
    const op = mine.includes(r.author_key);
    const key: string = op ? r.author_key : mine[0]!;
    const alias = op ? { id: r.alias_id as string } : await aliasOf(c, at.room.id, key);
    await c.query('INSERT INTO anon_comments (id, post_id, parent_id, author_key, alias_id, op, body) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, postId, input.parentId ?? null, key, alias.id, op, input.body]);
    await recount(c, postId);
    await tell(c, at.a, at.room.id, postId, 'comment');
    return { comment: (await oneComment(c, at, userId, postId, id))! };
  });
}

export async function editComment(userId: string, commentId: string, body: string): Promise<{ comment: AnonCommentDTO }> {
  return tx(async (c) => {
    const { at, r } = await commentRow(c, userId, commentId);
    if (![authorKey(at.room, userId), onceKey(at.room, userId, r.post_id)].includes(r.author_key)) throw forbidden('Solo lo edita quien lo escribió');
    if (r.removed_at) throw conflict('Ese comentario ya no está');
    await ensureWritable(c, at.room, at.a.row.anon_words, userId, body);
    await c.query('UPDATE anon_comments SET body = $2, edited_at = now() WHERE id = $1', [commentId, body]);
    await tell(c, at.a, at.room.id, r.post_id, 'comment');
    return { comment: (await oneComment(c, at, userId, r.post_id, commentId))! };
  });
}

export async function deleteComment(userId: string, commentId: string) {
  return tx(async (c) => {
    const { at, r } = await commentRow(c, userId, commentId);
    if (![authorKey(at.room, userId), onceKey(at.room, userId, r.post_id)].includes(r.author_key)) throw forbidden('Solo lo borra quien lo escribió');
    if (r.removed_by === 'author') return { ok: true };
    await c.query("UPDATE anon_comments SET body = '', removed_at = now(), removed_by = 'author' WHERE id = $1", [commentId]);
    await recount(c, r.post_id);
    await tell(c, at.a, at.room.id, r.post_id, 'comment');
    return { ok: true };
  });
}

/** Votar arriba, abajo o quitar el voto. Lo propio no se vota. */
async function castAnonVote(c: Tx, at: Place, userId: string, table: 'anon_posts' | 'anon_comments', r: any, postId: string, value: -1 | 0 | 1) {
  if (r.removed_at) throw conflict('Eso ya no está');
  if ([authorKey(at.room, userId), onceKey(at.room, userId, postId)].includes(r.author_key)) throw badRequest('Lo que escribiste no lo puedes votar');
  const key = voteKey(at.room, userId, r.id);
  if (value === 0) await c.query('DELETE FROM anon_votes WHERE target_id = $1 AND voter_key = $2', [r.id, key]);
  else await c.query('INSERT INTO anon_votes (target_id, voter_key, value) VALUES ($1,$2,$3) ON CONFLICT (target_id, voter_key) DO UPDATE SET value = EXCLUDED.value', [r.id, key, value]);
  const { rows } = await c.query(`UPDATE ${table} SET score = (SELECT COALESCE(sum(value), 0) FROM anon_votes WHERE target_id = $1) WHERE id = $1 RETURNING score`, [r.id]);
  await tell(c, at.a, at.room.id, postId, 'vote');
  return { score: rows[0].score as number, myVote: value };
}
export const votePost = (userId: string, postId: string, value: -1 | 0 | 1) => tx(async (c) => {
  const { at, r } = await postRow(c, userId, postId, { lock: true });
  return castAnonVote(c, at, userId, 'anon_posts', r, postId, value);
});
export const voteComment = (userId: string, commentId: string, value: -1 | 0 | 1) => tx(async (c) => {
  const { at, r } = await commentRow(c, userId, commentId);
  return castAnonVote(c, at, userId, 'anon_comments', r, r.post_id, value);
});

export async function votePoll(userId: string, postId: string, optionIds: string[]): Promise<{ post: AnonPostDTO }> {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId, { lock: true });
    if (r.removed_at || !r.poll_id) throw notFound('Encuesta');
    await castVote(c, r.poll_id, userId, optionIds);
    await tell(c, at.a, at.room.id, postId, 'vote');
    return { post: await onePost(c, at, userId, postId) };
  });
}

// ---------- Cuidar el espacio ----------
/** Reportar. Quien modera ve qué se reportó y por qué, no quién. Una vez por persona. */
async function saveReport(c: Tx, { a, room }: Place, userId: string, postId: string, commentId: string | null, reason: string, text: string) {
  const target = commentId ?? postId;
  await c.query(
    `INSERT INTO anon_reports (room_id, post_id, comment_id, reporter_key, reason, excerpt) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (COALESCE(comment_id, post_id), reporter_key) DO UPDATE SET reason = EXCLUDED.reason, excerpt = EXCLUDED.excerpt, created_at = now(), resolved_at = NULL`,
    [room.id, postId, commentId, reportKey(room, userId, target), reason, text.slice(0, 600)]);
  // Solo a quien modera: si llegara a todos, se sabría que alguien reportó.
  const admins = await c.query("SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role IN ('lead','admin') AND revoked_at IS NULL", [a.row.workspace_id]);
  await enqueueOutbox(c, 'account.event', { userIds: admins.rows.map((r) => r.user_id), event: { type: 'anon.updated', communityId: a.row.workspace_id, roomId: room.id, postId, what: 'change' } });
  return { ok: true };
}
export const reportPost = (userId: string, postId: string, reason: string) => tx(async (c) => {
  const { at, r } = await postRow(c, userId, postId);
  if (r.removed_at) return { ok: true };
  return saveReport(c, at, userId, postId, null, reason, [r.title, r.body].filter(Boolean).join('\n'));
});
export const reportComment = (userId: string, commentId: string, reason: string) => tx(async (c) => {
  const { at, r } = await commentRow(c, userId, commentId);
  if (r.removed_at) return { ok: true };
  return saveReport(c, at, userId, r.post_id, commentId, reason, r.body);
});

export async function reports(userId: string, communityId: string): Promise<{ reports: AnonReportDTO[] }> {
  const s = await space(pool, userId, communityId, 'moderate');
  const { rows } = await pool.query(
    `SELECT r.id, r.room_id, r.reason, r.created_at, r.comment_id, r.post_id, r.excerpt, al.id AS alias_id, al.code, CASE WHEN r.comment_id IS NULL THEN p.removed_by ELSE x.removed_by END = 'author' AS gone
       FROM anon_reports r JOIN anon_posts p ON p.id = r.post_id LEFT JOIN anon_comments x ON x.id = r.comment_id JOIN anon_aliases al ON al.id = COALESCE(x.alias_id, p.alias_id)
      WHERE r.room_id = ANY($1) AND r.resolved_at IS NULL ORDER BY r.created_at DESC LIMIT 100`, [s.rooms.map((x) => x.id)]);
  return {
    reports: rows.map((r) => ({
      id: r.id, roomId: r.room_id, reason: r.reason, createdAt: iso(r.created_at)!, target: r.comment_id ? 'comment' : 'post', targetId: r.comment_id ?? r.post_id, postId: r.post_id,
      alias: aliasFrom(r.alias_id, r.code), excerpt: r.excerpt ?? '', ...(r.gone ? { gone: true } : {}),
    })),
  };
}

type Moderation = z.infer<typeof AnonModerateInput>;
/** Lo que se puede hacer aunque quien lo escribió ya lo haya borrado: decidir sobre la persona y cerrar el reporte. */
const AFTER_GONE: Moderation['action'][] = ['mute', 'unmute', 'dismiss'];
/** Lo que hizo quien modera sí queda en auditoría (con su nombre); de quién era lo moderado, nunca. */
async function moderated(c: Tx, a: CommunityAccessInfo, userId: string, target: 'post' | 'comment', id: string, m: Moderation) {
  // Pausar es sobre la persona: el reporte sigue ahí hasta que se quite lo que escribió o se diga que está bien.
  if (['remove', 'dismiss'].includes(m.action)) {
    await c.query('UPDATE anon_reports SET resolved_at = now(), excerpt = NULL WHERE COALESCE(comment_id, post_id) = $1 AND resolved_at IS NULL', [id]);
  }
  await audit(c, userId, `anon.${m.action}`, { type: `anon_${target}`, id, workspaceId: a.row.workspace_id }, m.days ? { days: m.days } : {});
}
async function mute(c: Tx, room: Room, r: any, postId: string, days: number) {
  const once = (await c.query("SELECT 1 FROM anon_aliases WHERE id = $1 AND code LIKE 'x%'", [r.alias_id])).rowCount;
  await c.query(
    `INSERT INTO anon_mutes (room_id, author_key, post_id, until) VALUES ($1,$2,$3, now() + make_interval(days => $4))
     ON CONFLICT (room_id, author_key) DO UPDATE SET until = EXCLUDED.until`, [room.id, r.author_key, once ? postId : null, days]);
}
const unmute = (c: Tx, room: Room, r: any) => c.query('DELETE FROM anon_mutes WHERE room_id = $1 AND author_key = $2', [room.id, r.author_key]);

export async function moderatePost(userId: string, postId: string, m: Moderation): Promise<{ post: AnonPostDTO }> {
  return tx(async (c) => {
    const { at, r } = await postRow(c, userId, postId, { need: 'moderate', lock: true });
    if (r.removed_by === 'author' && !AFTER_GONE.includes(m.action)) throw conflict('Quien la escribió ya la borró');
    if (m.action === 'remove') await c.query("UPDATE anon_posts SET removed_at = COALESCE(removed_at, now()), removed_by = 'moderator', pinned_at = NULL WHERE id = $1", [postId]);
    else if (m.action === 'restore') await c.query('UPDATE anon_posts SET removed_at = NULL, removed_by = NULL WHERE id = $1', [postId]);
    else if (m.action === 'lock' || m.action === 'unlock') await c.query('UPDATE anon_posts SET locked_at = CASE WHEN $2 THEN COALESCE(locked_at, now()) END WHERE id = $1', [postId, m.action === 'lock']);
    else if (m.action === 'pin') {
      if (r.removed_at) throw conflict('Esa publicación no está a la vista');
      const n = (await c.query('SELECT count(*)::int AS n FROM anon_posts WHERE room_id = $1 AND pinned_at IS NOT NULL AND id <> $2', [r.room_id, postId])).rows[0].n;
      if (n >= PINNED_MAX) throw conflict(`Puedes fijar hasta ${PINNED_MAX} publicaciones`);
      await c.query('UPDATE anon_posts SET pinned_at = COALESCE(pinned_at, now()) WHERE id = $1', [postId]);
    } else if (m.action === 'unpin') await c.query('UPDATE anon_posts SET pinned_at = NULL WHERE id = $1', [postId]);
    else if (m.action === 'mute') await mute(c, at.room, r, postId, m.days ?? 7);
    else if (m.action === 'unmute') await unmute(c, at.room, r);
    await moderated(c, at.a, userId, 'post', postId, m);
    await tell(c, at.a, at.room.id, postId, 'change');
    return { post: await onePost(c, at, userId, postId) };
  });
}

export async function moderateComment(userId: string, commentId: string, m: Moderation): Promise<{ comment: AnonCommentDTO | null }> {
  return tx(async (c) => {
    const { at, r } = await commentRow(c, userId, commentId, 'moderate');
    if (r.removed_by === 'author' && !AFTER_GONE.includes(m.action)) throw conflict('Quien lo escribió ya lo borró');
    if (m.action === 'remove') await c.query("UPDATE anon_comments SET removed_at = COALESCE(removed_at, now()), removed_by = 'moderator' WHERE id = $1", [commentId]);
    else if (m.action === 'restore') await c.query('UPDATE anon_comments SET removed_at = NULL, removed_by = NULL WHERE id = $1', [commentId]);
    else if (m.action === 'mute') await mute(c, at.room, r, r.post_id, m.days ?? 7);
    else if (m.action === 'unmute') await unmute(c, at.room, r);
    else if (m.action !== 'dismiss') throw badRequest('Eso solo se hace con una publicación');
    await recount(c, r.post_id);
    await moderated(c, at.a, userId, 'comment', commentId, m);
    await tell(c, at.a, at.room.id, r.post_id, 'comment');
    // Si quien lo escribió ya lo borró, puede no quedar ni el hueco.
    return { comment: await oneComment(c, at, userId, r.post_id, commentId) ?? null };
  });
}
