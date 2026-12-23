/**
 * Tableros de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): columnas con tarjetas. Sirven de cartelera («busco y
 * ofrezco», convocatorias, beneficios) o de trabajo en equipo; cambia quién publica y quién mueve.
 *
 * Los ve toda la comunidad. Una tarjeta la cambia quien la publicó o quien administra; si el tablero es de trabajo (shared),
 * cualquiera. En vivo se avisa qué tablero cambió y cada app lo vuelve a pedir.
 */
import type { z } from 'zod';
import {
  BOARD_CARDS_MAX, BOARDS_MAX, type BoardCardDetailDTO, type BoardCardDTO, type BoardCardInput, type BoardCommentDTO, type BoardDTO, type CreateBoardInput, type UpdateBoardCardInput, type UpdateBoardInput,
} from '@tiecoms/contracts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { communityAccess, tellCommunity, type CommunityAccessInfo } from './communities.ts';

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const ACTIVE_WM = 'wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())';

interface Row { id: string; community_id: string; name: string; icon: string | null; description: string; posting: 'members' | 'admins'; shared: boolean }
interface Place { a: CommunityAccessInfo; b: Row }

async function place(db: Db, userId: string, boardId: string, lock = false): Promise<Place> {
  const b = (await db.query(`SELECT id, community_id, name, icon, description, posting, shared FROM community_boards WHERE id = $1 AND archived_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [boardId])).rows[0] as Row | undefined;
  if (!b) throw notFound('Tablero');
  return { a: await communityAccess(db, userId, b.community_id).catch(() => { throw notFound('Tablero'); }), b };
}
const adminOnly = (p: Place) => { if (!p.a.canManage) throw forbidden('Los tableros los arma quien administra la comunidad'); };
const tell = (c: Tx, p: Place, what: 'card' | 'comment' | 'change', cardId?: string) =>
  tellCommunity(c, p.a.row.announcements_id, { type: 'board.updated', communityId: p.b.community_id, boardId: p.b.id, what, ...(cardId ? { cardId } : {}) });

// ---------- Tableros ----------
export async function create(userId: string, communityId: string, input: z.output<typeof CreateBoardInput>) {
  return tx(async (c) => {
    const a = await communityAccess(c, userId, communityId, 'admin', true);
    const n = (await c.query('SELECT count(*) FILTER (WHERE archived_at IS NULL)::int AS n, COALESCE(max(position), 0)::int AS last FROM community_boards WHERE community_id = $1', [communityId])).rows[0];
    if (n.n >= BOARDS_MAX) throw conflict(`Una comunidad puede tener hasta ${BOARDS_MAX} tableros`);
    const { rows } = await c.query('INSERT INTO community_boards (community_id, name, icon, description, posting, shared, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [communityId, input.name, input.icon ?? null, input.description, input.posting, input.shared, n.last + 1, userId]);
    const boardId: string = rows[0].id;
    for (const [i, x] of input.columns.entries()) await c.query('INSERT INTO board_columns (board_id, name, color, done, position) VALUES ($1,$2,$3,$4,$5)', [boardId, x.name, x.color, x.done, i]);
    await tellCommunity(c, a.row.announcements_id, { type: 'community.updated', communityId });
    await audit(c, userId, 'board.created', { type: 'board', id: boardId, workspaceId: communityId });
    return { boardId };
  });
}

export async function update(userId: string, boardId: string, patch: z.output<typeof UpdateBoardInput>) {
  return tx(async (c) => {
    const p = await place(c, userId, boardId, true);
    adminOnly(p);
    await c.query(
      `UPDATE community_boards SET name = COALESCE($2, name), icon = CASE WHEN $3 THEN $4 ELSE icon END, description = COALESCE($5, description), posting = COALESCE($6, posting), shared = COALESCE($7, shared),
              archived_at = CASE WHEN $8 THEN now() ELSE archived_at END WHERE id = $1`,
      [boardId, patch.name ?? null, patch.icon !== undefined, patch.icon ?? null, patch.description ?? null, patch.posting ?? null, patch.shared ?? null, !!patch.archived]);
    if (patch.columns) await setColumns(c, boardId, patch.columns);
    await tell(c, p, 'change');
    await tellCommunity(c, p.a.row.announcements_id, { type: 'community.updated', communityId: p.b.community_id });
    if (patch.archived) await audit(c, userId, 'board.archived', { type: 'board', id: boardId, workspaceId: p.b.community_id });
    return { ok: true };
  });
}

/** Deja las columnas como llegan, en ese orden. Las tarjetas de una que se quita pasan a la primera. */
async function setColumns(c: Tx, boardId: string, columns: NonNullable<z.output<typeof UpdateBoardInput>['columns']>) {
  const had = (await c.query('SELECT id FROM board_columns WHERE board_id = $1', [boardId])).rows.map((r) => r.id as string);
  if (columns.some((x) => x.id && !had.includes(x.id))) throw badRequest('Esa columna no es de este tablero');
  const kept: string[] = [];
  for (const [i, x] of columns.entries()) {
    const { rows } = x.id
      ? await c.query('UPDATE board_columns SET name = $2, color = $3, done = $4, position = $5 WHERE id = $1 RETURNING id', [x.id, x.name, x.color, x.done, i])
      : await c.query('INSERT INTO board_columns (board_id, name, color, done, position) VALUES ($1,$2,$3,$4,$5) RETURNING id', [boardId, x.name, x.color, x.done, i]);
    kept.push(rows[0].id);
  }
  // Al final de la primera y en el orden que traían: con lugares repetidos, mover una después las revolvería.
  await c.query(
    `WITH gone AS (SELECT k.id, row_number() OVER (ORDER BY l.position, k.position, k.created_at) AS n FROM board_cards k JOIN board_columns l ON l.id = k.column_id WHERE k.board_id = $1 AND NOT k.column_id = ANY($3)),
          last AS (SELECT COALESCE(max(position), 0) AS p FROM board_cards WHERE column_id = $2)
     UPDATE board_cards k SET column_id = $2, position = last.p + gone.n FROM gone, last WHERE k.id = gone.id`, [boardId, kept[0], kept]);
  await c.query('DELETE FROM board_columns WHERE board_id = $1 AND NOT id = ANY($2)', [boardId, kept]);
  // Cambió qué columna deja terminado: la fecha en que se terminó va con ella.
  await c.query('UPDATE board_cards k SET done_at = CASE WHEN l.done THEN COALESCE(k.done_at, now()) END FROM board_columns l WHERE l.id = k.column_id AND k.board_id = $1 AND l.done = (k.done_at IS NULL)', [boardId]);
}

const CARD = `k.id, k.board_id, k.column_id, k.author_id, k.org, k.title, k.body, k.link, k.tag, to_char(k.due_on, 'YYYY-MM-DD') AS due_on, k.assignee_id, k.created_at, k.updated_at, k.edited_by, k.done_at,
  (SELECT count(*)::int FROM board_interest i WHERE i.card_id = k.id) AS interested, EXISTS (SELECT 1 FROM board_interest i WHERE i.card_id = k.id AND i.user_id = $2) AS i_am_in,
  (SELECT count(*)::int FROM board_comments x WHERE x.card_id = k.id AND x.removed_at IS NULL) AS comments`;
const cardDTO = (r: any): BoardCardDTO => ({
  id: r.id, boardId: r.board_id, columnId: r.column_id, authorId: r.author_id, org: r.org, title: r.title, body: r.body, link: r.link, tag: r.tag, dueOn: r.due_on, assigneeId: r.assignee_id,
  createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, editedBy: r.edited_by, doneAt: iso(r.done_at), interested: r.interested, iAmIn: r.i_am_in, comments: r.comments,
});
const cardOf = async (db: Db, userId: string, cardId: string) => cardDTO((await db.query(`SELECT ${CARD} FROM board_cards k WHERE k.id = $1`, [cardId, userId])).rows[0]);

export async function get(userId: string, boardId: string): Promise<BoardDTO> {
  const { a, b } = await place(pool, userId, boardId);
  const [columns, cards, fresh] = await Promise.all([
    pool.query('SELECT id, name, color, done FROM board_columns WHERE board_id = $1 ORDER BY position, id', [boardId]),
    pool.query(`SELECT ${CARD} FROM board_cards k WHERE k.board_id = $1 AND k.removed_at IS NULL ORDER BY k.position, k.created_at LIMIT ${BOARD_CARDS_MAX}`, [boardId, userId]),
    pool.query(
      `SELECT LEAST(count(*), 100)::int AS n FROM board_cards k WHERE k.board_id = $1 AND k.removed_at IS NULL AND k.author_id <> $2 AND k.created_at > COALESCE((SELECT seen_at FROM board_seen WHERE board_id = $1 AND user_id = $2),
          (SELECT joined_at FROM workspace_memberships WHERE workspace_id = $3 AND user_id = $2))`, [boardId, userId, b.community_id]),
  ]);
  const done = new Set(columns.rows.filter((x) => x.done).map((x) => x.id as string));
  const list = cards.rows.map(cardDTO);
  return {
    id: b.id, communityId: b.community_id, name: b.name, icon: b.icon, description: b.description, posting: b.posting, shared: b.shared, canManage: a.canManage, canPost: a.canManage || b.posting === 'members',
    open: list.filter((k) => !done.has(k.columnId)).length, fresh: fresh.rows[0].n, columns: columns.rows.map((x) => ({ id: x.id, name: x.name, color: x.color, done: x.done })), cards: list,
  };
}

/** Lo que hay ahora ya lo vi. */
export async function seen(userId: string, boardId: string) {
  await place(pool, userId, boardId);
  await pool.query('INSERT INTO board_seen (board_id, user_id) VALUES ($1,$2) ON CONFLICT (board_id, user_id) DO UPDATE SET seen_at = now()', [boardId, userId]);
  return { ok: true };
}

// ---------- Tarjetas ----------
/** Responsable: alguien que esté en la comunidad. */
async function ensureHere(c: Tx, communityId: string, userId: string | null | undefined) {
  if (!userId) return;
  const { rowCount } = await c.query(`SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${ACTIVE_WM}`, [communityId, userId]);
  if (!rowCount) throw badRequest('Esa persona no está en la comunidad');
}

export async function createCard(userId: string, boardId: string, input: z.output<typeof BoardCardInput>): Promise<{ card: BoardCardDTO }> {
  return tx(async (c) => {
    const p = await place(c, userId, boardId, true);
    if (!p.a.canManage && p.b.posting !== 'members') throw forbidden('En este tablero publica quien administra la comunidad');
    const column = (await c.query('SELECT id, done FROM board_columns WHERE board_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY position LIMIT 1', [boardId, input.columnId ?? null])).rows[0];
    if (!column) throw badRequest('Esa columna no es de este tablero');
    if ((await c.query('SELECT count(*)::int AS n FROM board_cards WHERE board_id = $1 AND removed_at IS NULL', [boardId])).rows[0].n >= BOARD_CARDS_MAX) throw conflict('Este tablero está lleno: quita las tarjetas que ya no sirvan');
    await ensureHere(c, p.b.community_id, input.assigneeId);
    // Lo nuevo va arriba. La empresa queda como estaba al publicar.
    const { rows } = await c.query(
      `INSERT INTO board_cards (board_id, column_id, author_id, org, title, body, link, tag, due_on, assignee_id, position, done_at)
       VALUES ($1,$2,$3,(SELECT o.name FROM workspace_memberships wm JOIN organizations o ON o.id = wm.org_id WHERE wm.workspace_id = $11 AND wm.user_id = $3),$4,$5,$6,$7,$8,$9,
               (SELECT COALESCE(min(position), 0) - 1 FROM board_cards WHERE column_id = $2 AND removed_at IS NULL), CASE WHEN $10 THEN now() END) RETURNING id`,
      [boardId, column.id, userId, input.title, input.body, input.link ?? null, input.tag || null, input.dueOn ?? null, input.assigneeId ?? null, column.done, p.b.community_id]);
    await tell(c, p, 'card', rows[0].id);
    return { card: await cardOf(c, userId, rows[0].id) };
  });
}

async function cardPlace(c: Tx, userId: string, cardId: string): Promise<{ p: Place; k: { board_id: string; author_id: string; column_id: string } }> {
  const k = (await c.query('SELECT board_id, author_id, column_id FROM board_cards WHERE id = $1 AND removed_at IS NULL', [cardId])).rows[0];
  if (!k) throw notFound('Tarjeta');
  return { p: await place(c, userId, k.board_id, true), k };
}
const mayChange = (p: Place, k: { author_id: string }, userId: string) => {
  if (!p.a.canManage && !p.b.shared && k.author_id !== userId) throw forbidden('Solo la cambia quien la publicó o quien administra la comunidad');
};

export async function updateCard(userId: string, cardId: string, patch: z.output<typeof UpdateBoardCardInput>): Promise<{ card: BoardCardDTO }> {
  return tx(async (c) => {
    const { p, k } = await cardPlace(c, userId, cardId);
    mayChange(p, k, userId);
    await ensureHere(c, p.b.community_id, patch.assigneeId);
    const set = (v: unknown) => v !== undefined;
    const says = (['title', 'body', 'link', 'tag', 'dueOn'] as const).filter((f) => set(patch[f]));
    await c.query(
      `UPDATE board_cards SET title = COALESCE($2, title), body = COALESCE($3, body), link = CASE WHEN $4 THEN $5 ELSE link END, tag = CASE WHEN $6 THEN $7 ELSE tag END,
              due_on = CASE WHEN $8 THEN $9::date ELSE due_on END, assignee_id = CASE WHEN $10 THEN $11::uuid ELSE assignee_id END, updated_at = now(), edited_by = CASE WHEN $12 THEN NULLIF($13::uuid, author_id) ELSE edited_by END WHERE id = $1`,
      [cardId, patch.title ?? null, patch.body ?? null, set(patch.link), patch.link ?? null, set(patch.tag), patch.tag || null, set(patch.dueOn), patch.dueOn ?? null, set(patch.assigneeId), patch.assigneeId ?? null, says.length > 0, userId]);
    // Sigue firmada por quien la publicó: si otra persona le cambia lo que dice, se ve y queda anotado.
    if (says.length && k.author_id !== userId) await audit(c, userId, 'board.card_edited', { type: 'board_card', id: cardId, workspaceId: p.b.community_id }, { authorId: k.author_id, fields: says });
    await tell(c, p, 'card', cardId);
    return { card: await cardOf(c, userId, cardId) };
  });
}

export async function moveCard(userId: string, cardId: string, to: { columnId: string; beforeId?: string | null }): Promise<{ card: BoardCardDTO }> {
  return tx(async (c) => {
    const { p, k } = await cardPlace(c, userId, cardId);
    mayChange(p, k, userId);
    const column = (await c.query('SELECT done FROM board_columns WHERE id = $1 AND board_id = $2', [to.columnId, p.b.id])).rows[0];
    if (!column) throw badRequest('Esa columna no es de este tablero');
    // Un lugar en medio de las dos vecinas; si ya no cabe un número entre ellas, se vuelven a numerar.
    const spot = async (): Promise<number | null> => {
      const next = to.beforeId ? (await c.query('SELECT position FROM board_cards WHERE id = $1 AND column_id = $2 AND removed_at IS NULL', [to.beforeId, to.columnId])).rows[0]?.position as number | undefined : undefined;
      const prev = (await c.query('SELECT max(position) AS p FROM board_cards WHERE column_id = $1 AND removed_at IS NULL AND id <> $2 AND ($3::float8 IS NULL OR position < $3)', [to.columnId, cardId, next ?? null])).rows[0].p as number | null;
      if (next === undefined) return (prev ?? 0) + 1;
      if (prev === null) return next - 1;
      const mid = (prev + next) / 2;
      return mid > prev && mid < next ? mid : null;
    };
    let at = await spot();
    if (at === null) {
      await c.query('UPDATE board_cards k SET position = x.n FROM (SELECT id, row_number() OVER (ORDER BY position, created_at) AS n FROM board_cards WHERE column_id = $1 AND removed_at IS NULL) x WHERE x.id = k.id', [to.columnId]);
      at = (await spot())!;
    }
    await c.query('UPDATE board_cards SET column_id = $2, position = $3, done_at = CASE WHEN $4 THEN COALESCE(done_at, now()) END, updated_at = CASE WHEN column_id = $2 THEN updated_at ELSE now() END WHERE id = $1', [cardId, to.columnId, at, column.done]);
    await tell(c, p, 'card', cardId);
    return { card: await cardOf(c, userId, cardId) };
  });
}

export async function removeCard(userId: string, cardId: string, restore = false) {
  return tx(async (c) => {
    const k = (await c.query('SELECT board_id, author_id, removed_at, removed_by FROM board_cards WHERE id = $1', [cardId])).rows[0];
    if (!k || (k.removed_at && !restore)) throw notFound('Tarjeta');
    const p = await place(c, userId, k.board_id, true);
    if (!p.a.canManage && k.author_id !== userId) throw forbidden('Solo la quita quien la publicó o quien administra la comunidad');
    // Lo que quitó quien administra no lo devuelve su autor.
    if (restore && k.removed_at && !p.a.canManage && k.removed_by !== userId) throw forbidden('La quitó quien administra la comunidad');
    await c.query('UPDATE board_cards SET removed_at = CASE WHEN $2 THEN NULL ELSE now() END, removed_by = CASE WHEN $2 THEN NULL ELSE $3::uuid END WHERE id = $1', [cardId, restore, userId]);
    if (k.author_id !== userId) await audit(c, userId, restore ? 'board.card_restored' : 'board.card_removed', { type: 'board_card', id: cardId, workspaceId: p.b.community_id }, { authorId: k.author_id });
    await tell(c, p, 'card', cardId);
    return { ok: true };
  });
}

/** La tarjeta con sus comentarios. A quiénes les interesa lo ven quien la publicó y quien administra. */
export async function card(userId: string, cardId: string): Promise<BoardCardDetailDTO> {
  const k = (await pool.query('SELECT board_id, author_id FROM board_cards WHERE id = $1 AND removed_at IS NULL', [cardId])).rows[0];
  if (!k) throw notFound('Tarjeta');
  const p = await place(pool, userId, k.board_id);
  const [one, said, who] = await Promise.all([
    cardOf(pool, userId, cardId),
    pool.query('SELECT id, card_id, author_id, body, created_at FROM board_comments WHERE card_id = $1 AND removed_at IS NULL ORDER BY created_at, id LIMIT 500', [cardId]),
    p.a.canManage || k.author_id === userId ? pool.query('SELECT user_id FROM board_interest WHERE card_id = $1 ORDER BY created_at', [cardId]) : null,
  ]);
  return { card: one, comments: said.rows.map(commentDTO), ...(who ? { interestedIds: who.rows.map((r) => r.user_id) } : {}) };
}

export async function interest(userId: string, cardId: string, on: boolean): Promise<{ card: BoardCardDTO }> {
  return tx(async (c) => {
    const { p, k } = await cardPlace(c, userId, cardId);
    if (on && k.author_id === userId) throw badRequest('Es tu propia tarjeta');
    if (on) await c.query('INSERT INTO board_interest (card_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cardId, userId]);
    else await c.query('DELETE FROM board_interest WHERE card_id = $1 AND user_id = $2', [cardId, userId]);
    await tell(c, p, 'card', cardId);
    return { card: await cardOf(c, userId, cardId) };
  });
}

// ---------- Comentarios ----------
const commentDTO = (r: any): BoardCommentDTO => ({ id: r.id, cardId: r.card_id, authorId: r.author_id, body: r.body, createdAt: iso(r.created_at)! });
export async function comment(userId: string, cardId: string, body: string): Promise<{ comment: BoardCommentDTO }> {
  return tx(async (c) => {
    const { p } = await cardPlace(c, userId, cardId);
    const { rows } = await c.query('INSERT INTO board_comments (card_id, author_id, body) VALUES ($1,$2,$3) RETURNING id, card_id, author_id, body, created_at', [cardId, userId, body]);
    await tell(c, p, 'comment', cardId);
    return { comment: commentDTO(rows[0]) };
  });
}
export async function removeComment(userId: string, commentId: string) {
  return tx(async (c) => {
    const x = (await c.query('SELECT card_id, author_id FROM board_comments WHERE id = $1 AND removed_at IS NULL', [commentId])).rows[0];
    if (!x) throw notFound('Comentario');
    const { p } = await cardPlace(c, userId, x.card_id);
    if (!p.a.canManage && x.author_id !== userId) throw forbidden('Solo lo quita quien lo escribió o quien administra la comunidad');
    await c.query('UPDATE board_comments SET removed_at = now() WHERE id = $1', [commentId]);
    await tell(c, p, 'comment', x.card_id);
    return { ok: true };
  });
}
