/**
 * Lo que cada comunidad muestra en la lista de la persona, además de sus datos: grupos anónimos, solicitudes por contestar,
 * grupos por descubrir, tableros y tienda. Va en el arranque de la cuenta, así que todo sale en una sola tanda de consultas.
 */
import type { CommunityInfoDTO } from '@tiecoms/contracts';
import type { Db } from '../db.ts';
import { unreadIn } from './anon-seen.ts';

/** El día de hoy para lo que vence por fecha (cuotas y tarjetas). */
export const TODAY = "(now() AT TIME ZONE 'America/Bogota')::date";
/** Aún se puede comprar. `i` es la fila de store_items. */
export const ON_SALE = `i.archived_at IS NULL AND i.paused_at IS NULL AND (i.closes_at IS NULL OR i.closes_at > now()) AND (i.kind <> 'fee' OR i.valid_until >= ${TODAY})
  AND (i.kind <> 'ticket' OR i.starts_at IS NULL OR COALESCE(i.ends_at, i.starts_at + interval '2 hours') > now())`;
/** Hay de la cuota `i` (o de otra igual que llega más lejos) una compra así de esta persona, o de su empresa si se cobra por empresa. */
const feeOrder = (user: string, org: string, state: string) => `EXISTS (SELECT 1 FROM store_items fi JOIN store_orders fo ON fo.item_id = fi.id AND ${state}
   WHERE fi.community_id = i.community_id AND fi.kind = 'fee' AND fi.per = i.per AND fi.valid_until >= i.valid_until AND CASE WHEN fi.per = 'person' THEN fo.user_id = ${user} ELSE fo.org_id = ${org} END)`;
/**
 * La cuota `i` deja al día a esta persona: la pagó ella, o la pagó alguien de su empresa si se cobra por empresa. Quien pagó
 * la del año que viene no debe la de este. A la empresa que organiza no se le cobra su propia cuota.
 */
export const covers = (user: string, org: string, owner: string) => `(i.kind = 'fee' AND i.valid_until >= ${TODAY} AND (
  (i.per = 'company' AND i.archived_at IS NULL AND ${org} = ${owner}) OR ${feeOrder(user, org, "fo.status = 'paid'")}))`;

/** Lo que se perdería al cerrar la comunidad, o al salir de ella (`userId`): transferencias por confirmar, entradas pagadas de lo que no ha pasado, y todo lo pagado. */
export async function purchasesAt(db: Db, communityId: string, userId: string | null = null): Promise<{ waiting: number; tickets: number; paid: number }> {
  return (await db.query(
    `SELECT count(*) FILTER (WHERE o.status = 'pending' AND o.sent_at IS NOT NULL)::int AS waiting,
            count(*) FILTER (WHERE o.status = 'paid' AND o.total > 0 AND i.kind = 'ticket' AND o.arrived < o.qty AND COALESCE(i.ends_at, i.starts_at + interval '2 hours') > now())::int AS tickets,
            count(*) FILTER (WHERE o.status = 'paid' AND o.total > 0)::int AS paid
       FROM store_orders o JOIN store_items i ON i.id = o.item_id WHERE o.community_id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`, [communityId, userId])).rows[0];
}

const ACTIVE_WM = 'wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())';
type Extras = Required<Pick<CommunityInfoDTO, 'anon' | 'requests' | 'more' | 'boards' | 'store'>>;

/** Por comunidad de la persona (o solo una, `only`). */
export async function communityExtras(db: Db, userId: string, only: string | null = null): Promise<(id: string) => Extras> {
  const mine = `wm.user_id = $1 AND ${ACTIVE_WM} AND ($2::uuid IS NULL OR wm.workspace_id = $2)`;
  const run = (sql: string) => db.query(sql, [userId, only]).then((r) => r.rows);
  const [rooms, groups, boards, stores] = await Promise.all([
    run(`SELECT r.community_id, r.id, r.name, r.icon, r.description, r.salt
           FROM workspace_memberships wm JOIN anon_rooms r ON r.community_id = wm.workspace_id AND r.conversation_id IS NULL AND r.archived_at IS NULL
          WHERE ${mine} ORDER BY r.position, r.created_at`).then(async (rows) => {
      const unread = await unreadIn(db, rows as { id: string; salt: Buffer }[], userId);
      return rows.map((r) => ({ ...r, unread: unread.get(r.id) ?? 0 }));
    }),
    run(`SELECT g.workspace_id AS community_id,
                count(*) FILTER (WHERE cm.user_id IS NULL AND g.access <> 'hidden')::int AS more,
                sum(CASE WHEN cm.can_manage THEN (SELECT count(*) FROM community_join_requests q JOIN users u ON u.id = q.user_id AND u.disabled_at IS NULL
                                                   WHERE q.conversation_id = g.conversation_id AND q.declined_at IS NULL) ELSE 0 END)::int AS requests
           FROM workspace_memberships wm JOIN community_groups g ON g.workspace_id = wm.workspace_id
           JOIN conversations cv ON cv.id = g.conversation_id AND cv.archived_at IS NULL
           LEFT JOIN conversation_memberships cm ON cm.conversation_id = g.conversation_id AND cm.user_id = $1 AND cm.removed_at IS NULL
          WHERE ${mine} GROUP BY 1`),
    run(`SELECT b.community_id, b.id, b.name, b.icon,
                (SELECT count(*)::int FROM board_cards k JOIN board_columns l ON l.id = k.column_id WHERE k.board_id = b.id AND k.removed_at IS NULL AND NOT l.done) AS open,
                (SELECT LEAST(count(*), 100)::int FROM board_cards k WHERE k.board_id = b.id AND k.removed_at IS NULL AND k.author_id <> $1
                    AND k.created_at > COALESCE((SELECT s.seen_at FROM board_seen s WHERE s.board_id = b.id AND s.user_id = $1), wm.joined_at)) AS fresh
           FROM workspace_memberships wm JOIN community_boards b ON b.community_id = wm.workspace_id AND b.archived_at IS NULL
          WHERE ${mine} ORDER BY b.position, b.created_at`),
    run(`SELECT wm.workspace_id AS community_id, wm.role IN ('lead','admin') AS manages,
                (SELECT count(*)::int FROM store_items i WHERE i.community_id = wm.workspace_id AND ${ON_SALE}) AS items,
                (EXISTS (SELECT 1 FROM store_items i WHERE i.community_id = wm.workspace_id AND i.kind = 'fee' AND (i.per = 'person' OR wm.org_id IS NOT NULL) AND ${ON_SALE})
                  AND NOT EXISTS (SELECT 1 FROM store_items i WHERE i.community_id = wm.workspace_id AND (${covers('wm.user_id', 'wm.org_id', 'w.owning_org_id')}
                    OR (i.kind = 'fee' AND i.valid_until >= ${TODAY} AND ${feeOrder('wm.user_id', 'wm.org_id', "fo.status = 'pending' AND fo.sent_at IS NOT NULL")})))) AS due,
                (SELECT count(*)::int FROM store_orders o WHERE o.community_id = wm.workspace_id AND o.user_id = wm.user_id AND o.status IN ('paid','pending')) AS mine,
                (SELECT count(*)::int FROM store_items i WHERE i.community_id = wm.workspace_id AND i.archived_at IS NULL) AS all_items,
                (SELECT count(*)::int FROM store_orders o WHERE o.community_id = wm.workspace_id AND o.status = 'pending' AND o.sent_at IS NOT NULL) AS waiting
           FROM workspace_memberships wm JOIN communities c ON c.workspace_id = wm.workspace_id JOIN workspaces w ON w.id = wm.workspace_id
          WHERE ${mine}`),
  ]);
  const pick = (rows: any[], id: string) => rows.filter((r) => r.community_id === id);
  return (id) => {
    const r = pick(rooms, id);
    const g = pick(groups, id)[0];
    const s = pick(stores, id)[0];
    return {
      anon: r.length ? { rooms: r.map((x) => ({ id: x.id, name: x.name, icon: x.icon, description: x.description, unread: x.unread })), unread: r.reduce((n, x) => n + x.unread, 0) } : null,
      requests: g?.requests ?? 0, more: g?.more ?? 0,
      boards: pick(boards, id).map((b) => ({ id: b.id, name: b.name, icon: b.icon, open: b.open, fresh: b.fresh })),
      // Con lo mío sigue a la mano aunque ya no haya nada a la venta: ahí están las entradas, los comprobantes y cómo pagar lo que falta.
      store: s && (s.items || s.mine || s.manages) ? { items: s.items, due: Number(s.due), ...(s.mine ? { mine: s.mine } : {}), ...(s.manages ? { waiting: s.waiting, ...(s.all_items ? { all: s.all_items } : {}) } : {}) } : null,
    };
  };
}
