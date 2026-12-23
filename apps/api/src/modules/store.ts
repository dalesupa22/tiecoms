/**
 * Compras de una comunidad (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): la cuota, que deja «al día»; entradas a eventos con
 * cupos; y lo demás que venda. Vende la comunidad, no su gente entre sí: eso va en un tablero.
 *
 * Chaggu no mueve la plata. Hoy se paga por fuera (transferencia o el enlace de pago que ya usen): quien compra dice «Ya
 * pagué» y quien administra confirma que llegó. En local hay además un pago de prueba (TEST_PAYMENTS), que nunca se prende en
 * producción; se usa donde la comunidad no ha escrito cómo pagarle. Aquí no entra ni se guarda ningún dato de tarjetas o cuentas.
 *
 * Una compra sin pagar guarda el cupo un tiempo y se vence. Si quien compró dice que ya pagó, ya no: espera a que la confirmen
 * o a que digan que no llegó. Nada de lo que alguien pagó desaparece sin que se entere.
 *
 * Lo que alguien compra lo ven esa persona y quien administra. Los demás, a lo sumo, cuántos cupos quedan.
 */
import { randomInt } from 'node:crypto';
import type { z } from 'zod';
import {
  moneyText, STORE_ITEMS_MAX, type CheckInDTO, type CheckInInput, type CreateOrderInput, type CreateStoreItemInput, type Currency, type InvoiceData, type ConfirmPaymentInput, type ManualPaymentInput, type OrderDTO, type PayWith, type StandingDTO, type StoreDTO, type StoreItemDTO,
  type StorePeopleDTO, type StorePersonDTO, type StoreSettingsInput, type UpdateStoreItemInput,
} from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFoundBecause, notFound } from '../errors.ts';
import { communityAccess, refreshAll, tellCommunity, type CommunityAccessInfo } from './communities.ts';
import { covers, ON_SALE, TODAY } from './community-extras.ts';
import { appendMessage } from './messages.ts';

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const ACTIVE_WM = 'wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())';
/** Cuánto guarda el cupo una compra sin pagar: un rato si se paga aquí, tres días si se paga por fuera. */
const HOLD = { test: '30 minutes', manual: '3 days' } as const;
/** …y nunca más allá de cuando cierra la venta o empieza el evento, salvo dos horas para alcanzar a transferir. `i` es la fila de store_items. */
const holdUntil = (how: keyof typeof HOLD) => `GREATEST(now() + interval '${how === 'manual' ? '2 hours' : '0 hours'}', LEAST(now() + interval '${HOLD[how]}', i.closes_at, CASE i.kind
  WHEN 'ticket' THEN CASE WHEN i.starts_at > now() THEN i.starts_at ELSE COALESCE(i.ends_at, i.starts_at + interval '2 hours') END
  WHEN 'fee' THEN (i.valid_until + 1)::timestamp AT TIME ZONE 'America/Bogota' END))`;
/** Sin terminar y todavía en pie: a tiempo de pagarse, o dice que ya pagó. `o` es la fila de store_orders. */
const OPEN = "(o.status = 'pending' AND (o.sent_at IS NOT NULL OR o.expires_at > now()))";
/** Ocupa cupo: lo pagado y lo que sigue en pie. */
const HOLDS = `(o.status = 'paid' OR ${OPEN})`;
/** Lo que se venció sin pagar o canceló quien administra se sigue viendo un tiempo: puede que la plata ya vaya en camino. */
const KEEP = "interval '60 days'";
/** Sin letras ni números que se confundan al leerlos en voz alta. */
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => CODE[randomInt(CODE.length)]).join('');
const payWith = (a: CommunityAccessInfo): 'test' | 'manual' => (config.testPayments && !a.row.pay_note ? 'test' : 'manual');

/** La persona dentro de la comunidad: su empresa, y si la suya es la que organiza (esa no se cobra su propia cuota). */
interface Buyer { a: CommunityAccessInfo; userId: string; orgId: string | null; org: string | null }
async function buyerOf(db: Db, userId: string, communityId: string, need: 'member' | 'admin' = 'member'): Promise<Buyer> {
  const a = await communityAccess(db, userId, communityId, need);
  return { a, userId, ...await companyOf(db, communityId, userId) };
}
async function companyOf(db: Db, communityId: string, userId: string): Promise<{ orgId: string | null; org: string | null }> {
  const r = (await db.query(`SELECT wm.org_id, o.name FROM workspace_memberships wm LEFT JOIN organizations o ON o.id = wm.org_id WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${ACTIVE_WM}`, [communityId, userId])).rows[0];
  if (!r) throw notFound('Esa persona');
  return { orgId: r.org_id, org: r.name };
}

// ---------- La cuota ----------
/** La pagó esta persona, o alguien de su empresa si se cobra por empresa. */
const paidBy = (user: string, org: string) => `EXISTS (SELECT 1 FROM store_orders po WHERE po.item_id = i.id AND po.status = 'paid' AND CASE WHEN i.per = 'person' THEN po.user_id = ${user} ELSE po.org_id = ${org} END)`;
/**
 * null: la comunidad no cobra cuota (nunca lo hizo, o quitó la única sin que nadie la pagara), y nadie está atrasado.
 * Entre que se vence una y sale la siguiente nadie tiene cómo pagar: sigue al día quien pagó la última, y el resto no. De lo
 * contrario, cada enero se abriría para todos lo que era solo para quien paga, o se cerraría también para quien sí pagó.
 */
async function standingOf(db: Db, b: Buyer): Promise<StandingDTO | null> {
  const { rows } = await db.query(
    `SELECT i.id, i.name, i.price, i.currency, i.per, to_char(i.valid_until, 'YYYY-MM-DD') AS until, i.valid_until >= ${TODAY} AS current, (${ON_SALE}) AS on_sale,
            (${covers('$2::uuid', '$3::uuid', '$4::uuid')}) AS covered, (${paidBy('$2::uuid', '$3::uuid')}) AS paid, EXISTS (SELECT 1 FROM store_orders so WHERE so.item_id = i.id AND so.status = 'paid') AS sold
       FROM store_items i WHERE i.community_id = $1 AND i.kind = 'fee' AND i.archived_at IS NULL ORDER BY i.valid_until DESC, i.created_at DESC`, [b.a.row.workspace_id, b.userId, b.orgId, b.a.row.owning_org_id]);
  const until: string | null = rows.find((r) => r.covered)?.until ?? null;
  // A la empresa que organiza no se le cobra la suya, tampoco después de que se vence.
  if (!until && (b.orgId === b.a.row.owning_org_id ? !rows.some((r) => r.per === 'person') : !rows.length)) return null;
  // Ninguna se puede pagar todavía: cuenta la última que se venció (o las, si terminaban el mismo día).
  const last = rows.some((r) => r.current && (r.on_sale || r.sold)) ? null : rows.find((r) => !r.current)?.until ?? null;
  if (!until && last && rows.some((r) => r.until === last && r.paid)) return { active: true, until: null, lapsed: null, itemId: null, name: null, amount: null, currency: null, per: null };
  // Con dos a la venta va primero la que vence antes.
  const next = rows.filter((r) => r.current && r.on_sale && !r.covered && (r.per === 'person' || b.orgId) && (!until || r.until > until)).at(-1);
  return {
    active: !!until, until, lapsed: until ? null : rows.find((r) => r.paid)?.until ?? null,
    itemId: next?.id ?? null, name: next?.name ?? null, amount: next ? Number(next.price) : null, currency: next?.currency ?? null, per: next?.per ?? null,
  };
}

// ---------- Lo que se vende ----------
const ITEM = `i.*, to_char(i.valid_until, 'YYYY-MM-DD') AS until, (${ON_SALE}) AS on_sale,
  (SELECT COALESCE(sum(o.qty), 0)::int FROM store_orders o WHERE o.item_id = i.id AND ${HOLDS}) AS held,
  (SELECT COALESCE(sum(o.qty), 0)::int FROM store_orders o WHERE o.item_id = i.id AND o.user_id = $2::uuid AND o.status = 'paid') AS bought,
  (i.kind = 'fee' AND (${covers('$2::uuid', '$3::uuid', '$4::uuid')})) AS covered,
  CASE WHEN i.per = 'company' THEN (SELECT jsonb_build_object('name', u.name, 'number', o.number, 'sent', o.sent_at IS NOT NULL) FROM store_orders o JOIN users u ON u.id = o.user_id
     WHERE o.item_id = i.id AND o.org_id = $3::uuid AND o.user_id <> $2::uuid AND ${OPEN} ORDER BY o.sent_at NULLS LAST, o.created_at LIMIT 1) END AS payer`;
const mine = (b: Buyer) => [b.userId, b.orgId, b.a.row.owning_org_id];

function itemDTO(r: any, standing: StandingDTO | null, pending: OrderDTO | null, stats?: StoreItemDTO['stats']): StoreItemDTO {
  const active = !standing || standing.active;
  const left = r.capacity === null ? null : Math.max(0, r.capacity - r.held);
  return {
    id: r.id, communityId: r.community_id, kind: r.kind, name: r.name, description: r.description, icon: r.icon, currency: r.currency, price: Number(r.price),
    memberPrice: r.member_price === null ? null : Number(r.member_price), myPrice: Number(r.member_price !== null && active ? r.member_price : r.price), onlyActive: r.only_active, per: r.per, validUntil: r.until,
    startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), place: r.place, capacity: r.capacity, left, maxEach: r.max_each, closesAt: iso(r.closes_at),
    state: r.paused_at ? 'paused' : !r.on_sale ? 'closed' : r.only_active && !active ? 'need_fee' : left === 0 && !pending ? 'sold_out' : 'open',
    mine: r.kind === 'fee' ? Number(r.covered) : r.bought, pending, ...(r.per === 'company' ? { payer: r.covered ? null : r.payer } : {}), createdAt: iso(r.created_at)!, ...(stats ? { stats } : {}),
  };
}

const orderDTO = (r: any, admin = false): OrderDTO => {
  const open = r.status === 'pending';
  const late = open && !r.sent_at && new Date(r.expires_at).getTime() <= Date.now();
  return {
    id: r.id, communityId: r.community_id, number: Number(r.number), itemId: r.item_id, kind: r.kind, itemName: r.item_name, qty: r.qty, unitPrice: Number(r.unit_price), total: Number(r.total), currency: r.currency,
    status: late ? 'expired' : r.status, payWith: r.pay_with as PayWith, createdAt: iso(r.created_at)!, paidAt: iso(r.paid_at), sentAt: open ? iso(r.sent_at) : null, expiresAt: open ? iso(r.expires_at) : null, userId: r.user_id, org: r.org,
    code: r.code, arrived: r.arrived, checkedInAt: iso(r.checked_in_at), invoice: r.invoice, invoiceSentAt: iso(r.invoice_sent_at), seller: r.seller, confirmedBy: r.confirmed_by, ...(admin ? { note: r.note } : {}),
  };
};
const stats = (r: any): StoreItemDTO['stats'] => ({ sold: r.sold, total: Number(r.income), waiting: r.waiting });

export async function get(userId: string, communityId: string): Promise<StoreDTO> {
  const b = await buyerOf(pool, userId, communityId);
  const admin = b.a.canManage;
  const [standing, items, orders] = await Promise.all([
    standingOf(pool, b),
    pool.query(
      `SELECT ${ITEM}, t.sold, t.income, t.waiting FROM store_items i
         LEFT JOIN LATERAL (SELECT COALESCE(sum(o.qty) FILTER (WHERE o.status = 'paid'), 0)::int AS sold, COALESCE(sum(o.total) FILTER (WHERE o.status = 'paid'), 0) AS income,
                                   count(*) FILTER (WHERE o.status = 'pending' AND o.sent_at IS NOT NULL)::int AS waiting FROM store_orders o WHERE o.item_id = i.id) t ON $5
        WHERE i.community_id = $1 AND i.archived_at IS NULL ORDER BY (i.kind = 'fee') DESC, (${ON_SALE}) DESC, i.starts_at NULLS LAST, i.created_at DESC`, [communityId, ...mine(b), admin]),
    // Lo que uno mismo dejó o cambió por otra compra no se muestra; lo que canceló quien administra, sí.
    pool.query(
      `SELECT * FROM store_orders o WHERE o.community_id = $1 AND o.user_id = $2 AND (o.status IN ('paid','refunded') OR ${OPEN}
          OR (o.created_at > now() - ${KEEP} AND ((o.status = 'cancelled' AND o.closed_by IS NOT NULL) OR (o.status IN ('pending','expired') AND o.pay_with = 'manual'))))
        ORDER BY o.created_at DESC LIMIT 200`, [communityId, userId]),
  ]);
  const done = new Set(items.rows.filter((r) => r.covered).map((r) => r.id as string));
  const own = orders.rows.map((r) => orderDTO(r, admin)).filter((o) => o.status !== 'expired' || !done.has(o.itemId));
  const list = items.rows.map((r) => itemDTO(r, standing, own.find((o) => o.itemId === r.id && o.status === 'pending') ?? null, admin ? stats(r) : undefined));
  const bought = new Set(own.map((o) => o.itemId));
  return {
    communityId, canManage: admin, payWith: payWith(b.a), payNote: b.a.row.pay_note, seller: b.a.row.seller, standing,
    // Lo pausado y lo que ya cerró le sirve a quien administra y a quien lo compró: ahí están su entrada y cómo pagar lo que falta.
    items: admin ? list : list.filter((i) => (i.state !== 'paused' && i.state !== 'closed') || bought.has(i.id)), orders: own,
  };
}

async function itemRow(db: Db, itemId: string, lock = false): Promise<{ community_id: string }> {
  const r = (await db.query(`SELECT community_id FROM store_items WHERE id = $1 AND archived_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [itemId])).rows[0];
  if (!r) throw notFoundBecause('Eso ya no está a la venta');
  return r;
}
async function itemFor(db: Db, b: Buyer, itemId: string) {
  const r = (await db.query(`SELECT ${ITEM} FROM store_items i WHERE i.id = $1`, [itemId, ...mine(b)])).rows[0];
  const pending = (await db.query(`SELECT * FROM store_orders o WHERE o.item_id = $1 AND o.user_id = $2 AND ${OPEN}`, [itemId, b.userId])).rows[0];
  return itemDTO(r, await standingOf(db, b), pending ? orderDTO(pending) : null);
}

/** Quien compra y quien administra se enteran de la compra; el resto, solo si cambió cuántos cupos quedan. */
async function tellOrder(c: Tx, a: CommunityAccessInfo, order: { id: string; item_id: string; user_id: string; org_id: string | null }) {
  const id = a.row.workspace_id;
  const item = (await c.query('SELECT capacity, per FROM store_items WHERE id = $1', [order.item_id])).rows[0];
  const { rows } = await c.query(
    `SELECT wm.user_id FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND ${ACTIVE_WM} AND (wm.role IN ('lead','admin') OR wm.user_id = $2 OR ($3 AND wm.org_id = $4))`, [id, order.user_id, item.per === 'company', order.org_id]);
  await enqueueOutbox(c, 'account.event', { userIds: rows.map((r) => r.user_id), event: { type: 'store.updated', communityId: id, itemId: order.item_id, orderId: order.id } });
  if (item.capacity !== null) await tellCommunity(c, a.row.announcements_id, { type: 'store.updated', communityId: id, itemId: order.item_id, seats: true });
}

/** Nada con precio sin decir quién vende: quien compra tiene derecho a saber a quién le paga y a quién le reclama. */
function ensureSeller(a: CommunityAccessInfo, price: number) {
  if (price > 0 && !a.row.seller) throw conflict('Antes de cobrar, di quién vende', { reason: 'need_seller' });
}
type ItemFields = Omit<z.output<typeof CreateStoreItemInput>, 'announce'>;
/** Lo que no cuadra entre sí. Devuelve los datos ya limpios de lo que no aplica a esa clase de cosa. */
function checked(x: ItemFields): ItemFields {
  if (x.kind === 'fee') {
    if (!x.per || !x.validUntil) throw badRequest('La cuota necesita quién la paga y hasta qué día deja al día');
    return { ...x, memberPrice: null, onlyActive: false, startsAt: null, endsAt: null, place: null, capacity: null, maxEach: 1 };
  }
  if (x.memberPrice !== null && x.memberPrice > x.price) throw badRequest('El precio para quien está al día no puede ser mayor que el normal');
  if (x.kind === 'ticket' && !x.startsAt) throw badRequest('La entrada necesita la fecha del evento');
  if (x.endsAt && x.startsAt && new Date(x.endsAt) <= new Date(x.startsAt)) throw badRequest('El evento termina antes de empezar');
  return { ...x, per: null, validUntil: null, ...(x.kind === 'product' ? { startsAt: null, endsAt: null, place: null } : {}) };
}
const FIELDS = ['name', 'description', 'icon', 'currency', 'price', 'memberPrice', 'onlyActive', 'per', 'validUntil', 'startsAt', 'endsAt', 'place', 'capacity', 'maxEach', 'closesAt'] as const;
const COLUMN: Record<(typeof FIELDS)[number], string> = {
  name: 'name', description: 'description', icon: 'icon', currency: 'currency', price: 'price', memberPrice: 'member_price', onlyActive: 'only_active', per: 'per', validUntil: 'valid_until', startsAt: 'starts_at', endsAt: 'ends_at',
  place: 'place', capacity: 'capacity', maxEach: 'max_each', closesAt: 'closes_at',
};

export async function createItem(userId: string, communityId: string, input: z.output<typeof CreateStoreItemInput>, lang: 'es' | 'en' = 'es'): Promise<{ itemId: string }> {
  return tx(async (c) => {
    const a = await communityAccess(c, userId, communityId, 'admin', true);
    if ((await c.query('SELECT count(*)::int AS n FROM store_items WHERE community_id = $1 AND archived_at IS NULL', [communityId])).rows[0].n >= STORE_ITEMS_MAX) throw conflict(`La tienda puede tener hasta ${STORE_ITEMS_MAX} cosas`);
    const { announce, ...rest } = input;
    const x = checked(rest);
    ensureSeller(a, x.price);
    if (x.kind === 'fee' && !(await c.query(`SELECT $1::date >= ${TODAY} AS ok`, [x.validUntil])).rows[0].ok) throw badRequest('Esa fecha ya pasó');
    const { rows } = await c.query(
      `INSERT INTO store_items (community_id, created_by, kind, ${FIELDS.map((f) => COLUMN[f]).join(', ')}) VALUES ($1,$2,$3,${FIELDS.map((_, i) => `$${i + 4}`).join(',')}) RETURNING id`, [communityId, userId, x.kind, ...FIELDS.map((f) => x[f])]);
    const itemId: string = rows[0].id;
    // En texto y con el enlace: así lo entienden también las versiones que no conocen la tienda.
    if (announce) await appendMessage(c, { conversationId: a.row.announcements_id, authorId: userId, body: announcement({ ...x, id: itemId, communityId }, lang) });
    await refreshAll(c, communityId);
    await tellCommunity(c, a.row.announcements_id, { type: 'store.updated', communityId, itemId });
    await audit(c, userId, 'store.item_created', { type: 'store_item', id: itemId, workspaceId: communityId }, { kind: x.kind, price: x.price, currency: x.currency });
    return { itemId };
  });
}
/** «🎟️ Cena de fin de año · $ 120.000», cuándo y dónde, y el enlace para comprar. */
export function announcement(x: { id: string; communityId: string; kind: string; icon: string | null; name: string; price: number; currency: Currency; startsAt: string | null; place: string | null; validUntil: string | null }, lang: 'es' | 'en') {
  const en = lang === 'en';
  const when = x.startsAt ? new Intl.DateTimeFormat(en ? 'en-US' : 'es-CO', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' }).format(new Date(x.startsAt)) : null;
  const icon = x.icon ?? (x.kind === 'fee' ? '💳' : x.kind === 'ticket' ? '🎟️' : '🛍️');
  return [
    `${icon} ${x.name} · ${x.price ? moneyText(x.price, x.currency, lang) : en ? 'Free' : 'Gratis'}`,
    [when, x.place].filter(Boolean).join(' · '), `${config.publicOrigin}/comunidad/${x.communityId}/tienda/${x.id}`,
  ].filter(Boolean).join('\n');
}

export async function updateItem(userId: string, itemId: string, patch: z.output<typeof UpdateStoreItemInput>) {
  return tx(async (c) => {
    const { community_id: communityId } = await itemRow(c, itemId, true);
    const a = await communityAccess(c, userId, communityId, 'admin');
    const now = (await c.query("SELECT i.*, to_char(i.valid_until, 'YYYY-MM-DD') AS until FROM store_items i WHERE i.id = $1", [itemId])).rows[0];
    const { paused, archived, ...fields } = patch;
    const x = checked({
      kind: now.kind, name: now.name, description: now.description, icon: now.icon, currency: now.currency, price: Number(now.price), memberPrice: now.member_price === null ? null : Number(now.member_price), onlyActive: now.only_active,
      per: now.per, validUntil: now.until, startsAt: iso(now.starts_at), endsAt: iso(now.ends_at), place: now.place, capacity: now.capacity, maxEach: now.max_each, closesAt: iso(now.closes_at), ...fields,
    });
    ensureSeller(a, x.price);
    if (fields.validUntil && fields.validUntil !== now.until && !(await c.query(`SELECT $1::date >= ${TODAY} AS ok`, [fields.validUntil])).rows[0].ok) throw badRequest('Esa fecha ya pasó');
    // De una persona a toda su empresa (o al revés) cambiaría a quién deja al día lo que ya se pagó.
    if (fields.per && fields.per !== now.per && (await c.query("SELECT 1 FROM store_orders WHERE item_id = $1 AND (status = 'paid' OR (status = 'pending' AND sent_at IS NOT NULL)) LIMIT 1", [itemId])).rowCount) throw conflict('Ya hay pagos: quién paga esta cuota no se puede cambiar', { reason: 'has_sales' });
    if (fields.currency && fields.currency !== now.currency && (await c.query('SELECT 1 FROM store_orders WHERE item_id = $1 LIMIT 1', [itemId])).rowCount) throw conflict('Ya hay compras en la otra moneda: crea uno nuevo');
    await c.query(`UPDATE store_items SET ${FIELDS.map((f, i) => `${COLUMN[f]} = $${i + 2}`).join(', ')}, paused_at = CASE WHEN $17::boolean IS NULL THEN paused_at WHEN $17 THEN COALESCE(paused_at, now()) END,
                          archived_at = CASE WHEN $18::boolean THEN now() ELSE archived_at END WHERE id = $1`, [itemId, ...FIELDS.map((f) => x[f]), paused ?? null, archived ?? false]);
    // Si alguien ya pagó se queda, en pausa si se quiere: al quitarlo se perdería la lista de quién compró.
    if (archived && (await c.query("SELECT 1 FROM store_orders WHERE item_id = $1 AND status IN ('paid','refunded') LIMIT 1", [itemId])).rowCount) throw conflict('Ya hay compras pagadas. Ponlo en pausa: deja de verse y conservas la lista de quién compró', { reason: 'has_sales' });
    if (archived) {
      const waiting = (await c.query("SELECT count(*)::int AS n FROM store_orders WHERE item_id = $1 AND status = 'pending' AND sent_at IS NOT NULL", [itemId])).rows[0].n;
      if (waiting) throw conflict('Hay pagos por confirmar. Ponlo en pausa para que nadie más compre, y confírmalos o di que no llegaron', { reason: 'has_waiting', waiting });
      // Lo que alguien tenía sin pagar ya no se puede pagar, y se entera.
      const { rows: left } = await c.query(`UPDATE store_orders o SET status = 'cancelled', closed_at = now(), closed_by = $2 WHERE o.item_id = $1 AND ${OPEN} RETURNING o.id, o.user_id`, [itemId, userId]);
      for (const o of left) if (o.user_id !== userId) await notify(c, { what: 'cancelled', orderId: o.id });
    }
    await refreshAll(c, communityId);
    await tellCommunity(c, a.row.announcements_id, { type: 'store.updated', communityId, itemId });
    await audit(c, userId, archived ? 'store.item_archived' : 'store.item_updated', { type: 'store_item', id: itemId, workspaceId: communityId }, { fields: Object.keys(patch) });
    return { ok: true };
  });
}

/** Quién vende y cómo se le paga. Lo que no viene se queda como estaba. */
export async function settings(userId: string, communityId: string, x: z.output<typeof StoreSettingsInput>) {
  return tx(async (c) => {
    const a = await communityAccess(c, userId, communityId, 'admin', true);
    await c.query('UPDATE communities SET pay_note = COALESCE($2, pay_note), seller = COALESCE($3::jsonb, seller) WHERE workspace_id = $1', [communityId, x.payNote ?? null, x.seller ? JSON.stringify(x.seller) : null]);
    await tellCommunity(c, a.row.announcements_id, { type: 'store.updated', communityId });
    // Aquí va a quién y a dónde se manda la plata: queda quién lo cambió.
    await audit(c, userId, 'store.settings_changed', { type: 'community', id: communityId, workspaceId: communityId }, { fields: Object.keys(x) });
    return { ok: true };
  });
}

// ---------- Comprar ----------
async function insertOrder(c: Tx, b: Buyer, item: { id: string; kind: string; name: string; currency: string }, x: { qty: number; unit: number; payWith: PayWith; paid: boolean; until?: string | null; invoice?: InvoiceData | null; note?: string | null; confirmedBy?: string | null }) {
  const id = b.a.row.workspace_id;
  const number = (await c.query('UPDATE communities SET order_seq = order_seq + 1 WHERE workspace_id = $1 RETURNING order_seq', [id])).rows[0].order_seq;
  const { rows } = await c.query(
    `INSERT INTO store_orders (community_id, number, item_id, kind, item_name, qty, unit_price, total, currency, user_id, org_id, org, status, pay_with, invoice, note, confirmed_by, expires_at, paid_at, seller)
     SELECT $1,$2,i.id,$4,$5,$6::int,$7::bigint,$6::int * $7::bigint,$8,$9::uuid,$10::uuid,$11,CASE WHEN $12 THEN 'paid' ELSE 'pending' END,$13,$14::jsonb,$15,$16::uuid,CASE WHEN NOT $12 THEN COALESCE($18::timestamptz, ${holdUntil(x.payWith === 'test' ? 'test' : 'manual')}) END,CASE WHEN $12 THEN now() END,$17::jsonb
       FROM store_items i WHERE i.id = $3 RETURNING *`,
    [id, number, item.id, item.kind, item.name, x.qty, x.unit, item.currency, b.userId, b.orgId, b.org, x.paid, x.payWith, x.invoice ? JSON.stringify(x.invoice) : null, x.note ?? null, x.confirmedBy ?? null, x.unit ? JSON.stringify(b.a.row.seller) : null, x.until ?? null]);
  return x.paid ? settle(c, rows[0]) : rows[0];
}
/** Una entrada pagada tiene su código para el día del evento. */
async function settle(c: Tx, r: any) {
  for (let i = 0; r.kind === 'ticket' && !r.code && i < 20; i++) {
    const code = newCode();
    if ((await c.query('SELECT 1 FROM store_orders WHERE community_id = $1 AND code = $2', [r.community_id, code])).rowCount) continue;
    r = (await c.query('UPDATE store_orders SET code = $2 WHERE id = $1 RETURNING *', [r.id, code])).rows[0];
  }
  return r;
}

/** Deja sin efecto lo que la persona tenía sin pagar de esto: lo reemplaza lo que viene. No se le muestra ni se le avisa. */
const replaceOpen = (c: Tx, itemId: string, userId: string) =>
  c.query("UPDATE store_orders SET status = 'cancelled', closed_at = now(), closed_by = NULL WHERE item_id = $1 AND user_id = $2 AND (status = 'pending' OR (status = 'expired' AND pay_with = 'manual'))", [itemId, userId]);

/** Comprar, o retomar lo que dejé sin pagar. Lo gratis queda listo de una vez. */
export async function order(userId: string, itemId: string, input: z.output<typeof CreateOrderInput>): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    // De a uno por cosa: dos personas no se llevan el último cupo.
    const { community_id: communityId } = await itemRow(c, itemId, true);
    const b = await buyerOf(c, userId, communityId);
    await c.query("UPDATE store_orders SET status = 'expired', closed_at = now() WHERE item_id = $1 AND status = 'pending' AND sent_at IS NULL AND expires_at <= now()", [itemId]);
    const item = await itemFor(c, b, itemId);
    const had = item.pending;
    if (item.kind === 'fee' && item.mine) throw conflict(item.per === 'company' ? 'Tu empresa ya está al día' : 'Ya estás al día');
    if (had?.sentAt) throw conflict('Tu compra anterior está por confirmar. Cuando la confirmen puedes comprar más', { reason: 'sent', number: had.number });
    if (item.state === 'paused' || item.state === 'closed') throw conflict('Ya no se puede comprar');
    if (item.state === 'need_fee') throw conflict('Es para quienes están al día con la cuota', { reason: 'need_fee' });
    if (item.mine + input.qty > item.maxEach) throw conflict(item.maxEach === 1 ? 'Ya tienes el tuyo' : `Puedes llevar hasta ${item.maxEach}`);
    if (item.per === 'company' && !b.orgId) throw conflict('Esta cuota la paga una empresa, y aquí no tienes una');
    // La de la empresa se paga una sola vez: si alguien ya empezó, que no salgan dos transferencias.
    if (item.payer?.sent) throw conflict(`${item.payer.name} ya dijo que la pagó. Falta que la confirmen`, { reason: 'colleague', ...item.payer });
    if (item.payer && !input.takeOver) throw conflict(`${item.payer.name} la está pagando`, { reason: 'colleague', ...item.payer });
    const left = item.left === null ? null : item.left + (had?.qty ?? 0);
    if (left !== null && input.qty > left) throw conflict(left ? `Solo quedan ${left}` : 'Se agotaron', { reason: 'sold_out' });
    const how: PayWith = item.myPrice === 0 ? 'free' : payWith(b.a);
    const same = (o: { qty: number; unitPrice: number; payWith: PayWith } | null | undefined) => o && o.qty === input.qty && o.unitPrice === item.myPrice && o.payWith === how;
    const invoice = input.invoice ? JSON.stringify(input.invoice) : null;
    // Retomarla no le alarga el plazo: si no, un cupo sin pagar se guardaría para siempre.
    if (same(had)) {
      const { rows } = await c.query('UPDATE store_orders SET invoice = COALESCE($2, invoice), seller = $3::jsonb WHERE id = $1 RETURNING *', [had!.id, invoice, JSON.stringify(b.a.row.seller)]);
      return { order: orderDTO(rows[0]) };
    }
    if (item.payer) await c.query("UPDATE store_orders SET status = 'cancelled', closed_at = now(), closed_by = $4 WHERE item_id = $1 AND org_id = $2 AND user_id <> $3 AND status = 'pending' AND sent_at IS NULL", [itemId, b.orgId, userId, userId]);
    // La misma que se me venció vuelve con su número, que puede ser el que puse en la transferencia.
    const late = how === 'manual' ? (await c.query("SELECT * FROM store_orders WHERE item_id = $1 AND user_id = $2 AND status = 'expired' AND pay_with = 'manual' ORDER BY created_at DESC LIMIT 1", [itemId, userId])).rows[0] : null;
    const back = !had && late && same(orderDTO(late));
    const before: InvoiceData | null = had?.invoice ?? late?.invoice ?? null;
    if (!back) await replaceOpen(c, itemId, userId);
    const r = back
      ? (await c.query(`UPDATE store_orders o SET status = 'pending', closed_at = NULL, expires_at = ${holdUntil('manual')}, invoice = COALESCE($2, o.invoice), seller = $3::jsonb FROM store_items i WHERE o.id = $1 AND i.id = o.item_id RETURNING o.*`, [late.id, invoice, JSON.stringify(b.a.row.seller)])).rows[0]
      // Cambiar la cantidad tampoco alarga el plazo.
      : await insertOrder(c, b, item, { qty: input.qty, unit: item.myPrice, payWith: how, paid: how === 'free', until: had?.payWith === how ? had.expiresAt : null, invoice: input.invoice ?? before });
    await tellOrder(c, b.a, r);
    return { order: orderDTO(r) };
  });
}

/** La compra con su cosa bloqueada (los cupos se cuentan aquí). `own`: la persona es quien compró. */
async function orderRow(c: Tx, userId: string, orderId: string, need: 'own' | 'admin' | 'either') {
  const where = (await c.query('SELECT item_id, community_id FROM store_orders WHERE id = $1', [orderId])).rows[0];
  if (!where) throw notFound('Compra');
  await c.query('SELECT 1 FROM store_items WHERE id = $1 FOR UPDATE', [where.item_id]);
  const a = await communityAccess(c, userId, where.community_id).catch(() => { throw notFound('Compra'); });
  const r = (await c.query('SELECT * FROM store_orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
  const own = r.user_id === userId;
  if (!own && !a.canManage) throw notFound('Compra');
  if (need === 'own' && !own) throw forbidden('Solo la paga quien la hizo');
  if (need === 'admin' && !a.canManage) throw forbidden('Solo quien administra la comunidad');
  return { a, r };
}
/** ¿Cabe todavía? Una compra vencida ya no guardaba el cupo. Quien administra puede dejar entrar a alguien más (`force`). */
async function ensureRoom(c: Tx, r: any, force: boolean) {
  if (force) return;
  const x = (await c.query(`SELECT i.capacity, (SELECT COALESCE(sum(o.qty), 0)::int FROM store_orders o WHERE o.item_id = i.id AND o.id <> $2 AND ${HOLDS}) AS held FROM store_items i WHERE i.id = $1`, [r.item_id, r.id])).rows[0];
  if (x.capacity !== null && x.held + r.qty > x.capacity) throw conflict('Ya no quedan cupos para esa compra', { reason: 'no_room', canForce: true });
}

/** ¿Ya tiene la suya? Un pago anotado dos veces pasa sin querer: se pregunta antes. */
function ensureLimit(has: number, qty: number, maxEach: number, force: boolean) {
  if (!force && has + qty > maxEach) throw conflict(has === 1 && maxEach === 1 ? 'Ya tiene la suya, pagada' : `Ya tiene ${has}, y el tope es ${maxEach} por persona`, { reason: 'over_limit', canForce: true, has, max: maxEach });
}

/** Pago de prueba: hace de banco. Solo existe con TEST_PAYMENTS y no mueve plata. */
export async function payTest(userId: string, orderId: string, approve: boolean): Promise<{ order: OrderDTO; declined: boolean }> {
  if (!config.testPayments) throw notFound('Ruta');
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'own');
    if (r.status === 'paid') return { order: orderDTO(r), declined: false };
    if (r.status !== 'pending' || r.pay_with !== 'test' || new Date(r.expires_at).getTime() <= Date.now()) throw conflict('Se venció el tiempo para pagar. Vuelve a comprar');
    if (r.kind === 'fee') await ensureUncovered(c, a, r.item_id, userId);
    if (!approve) return { order: orderDTO(r), declined: true };
    const paid = await settle(c, (await c.query("UPDATE store_orders SET status = 'paid', paid_at = now(), expires_at = NULL WHERE id = $1 RETURNING *", [orderId])).rows[0]);
    await tellOrder(c, a, paid);
    return { order: orderDTO(paid), declined: false };
  });
}

/** «Ya pagué», de lo que se paga por fuera: desde ahí guarda el cupo y no se vence, y le toca a quien administra. O «Todavía no». */
export async function markSent(userId: string, orderId: string, sent: boolean): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'own');
    if (r.status === 'paid') return { order: orderDTO(r) };
    if (r.pay_with !== 'manual' || !['pending', 'expired'].includes(r.status)) throw conflict('Esa compra ya se cerró. Si pagaste, habla con quien administra', { reason: 'order_closed' });
    if (sent === !!r.sent_at) return { order: orderDTO(r) };
    // Lo que se quitó de la tienda ya no lo ve quien administra: nadie se lo confirmaría.
    if (sent && (await c.query('SELECT 1 FROM store_items WHERE id = $1 AND archived_at IS NOT NULL', [r.item_id])).rowCount) throw conflict('Esa compra ya se cerró. Si pagaste, habla con quien administra', { reason: 'order_closed' });
    if (sent && (await c.query("SELECT 1 FROM store_orders WHERE item_id = $1 AND user_id = $2 AND id <> $3 AND status = 'pending' AND sent_at IS NOT NULL", [r.item_id, userId, orderId])).rowCount) throw conflict('Ya tienes otra compra de esto por confirmar', { reason: 'order_closed' });
    if (sent) await c.query("UPDATE store_orders SET status = 'cancelled', closed_at = now(), closed_by = NULL WHERE item_id = $1 AND user_id = $2 AND id <> $3 AND status = 'pending'", [r.item_id, userId, orderId]);
    const now = (await c.query(
      sent ? "UPDATE store_orders SET status = 'pending', sent_at = now(), expires_at = NULL, closed_at = NULL WHERE id = $1 RETURNING *"
        : `UPDATE store_orders o SET sent_at = NULL, expires_at = ${holdUntil('manual')} FROM store_items i WHERE o.id = $1 AND i.id = o.item_id RETURNING o.*`, [orderId])).rows[0];
    if (sent) await notify(c, { what: 'sent', orderId });
    await tellOrder(c, a, now);
    return { order: orderDTO(now) };
  });
}

/** Dejar sin efecto una compra sin pagar, o una inscripción que no costó: quien la hizo, o quien administra («No llegó»). */
export async function cancel(userId: string, orderId: string) {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'either');
    const own = r.user_id === userId;
    if (r.status === 'cancelled') return { ok: true };
    if (r.status === 'refunded' || (r.status === 'paid' && Number(r.total) > 0)) throw conflict('Esa compra ya está pagada');
    if (r.arrived) throw conflict('Ya entró con esa inscripción');
    // Con la plata en camino no se quita de un toque: primero dice que todavía no ha pagado.
    if (own && !a.canManage && r.status === 'pending' && r.sent_at) throw conflict('Dijiste que ya pagaste. Si todavía no, dilo primero', { reason: 'said_paid' });
    await c.query("UPDATE store_orders SET status = 'cancelled', closed_at = now(), closed_by = $2, paid_at = NULL WHERE id = $1", [orderId, own ? null : userId]);
    if (!own) {
      // Quitar de la lista una que ya se había vencido no es noticia para nadie.
      if (r.status !== 'expired' && (r.sent_at || !r.expires_at || new Date(r.expires_at).getTime() > Date.now())) await notify(c, { what: 'cancelled', orderId });
      await audit(c, userId, 'store.order_cancelled', { type: 'store_order', id: orderId, workspaceId: r.community_id }, { targetId: r.user_id, number: Number(r.number), ...(r.sent_at ? { saidPaid: true } : {}) });
    }
    await tellOrder(c, a, r);
    return { ok: true };
  });
}

// ---------- Quien administra ----------
type Note = { what: 'paid' | 'sent' | 'cancelled' | 'refunded'; orderId: string } | { what: 'remind'; itemId: string; keys: string[] };
const notify = (c: Tx, p: Note) => c.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('push.store', $1, 2)", [JSON.stringify(p)]);
const paidNow = async (c: Tx, orderId: string, by: string, note: string) =>
  settle(c, (await c.query("UPDATE store_orders SET status = 'paid', pay_with = 'manual', paid_at = now(), expires_at = NULL, closed_at = NULL, closed_by = NULL, confirmed_by = $2, note = NULLIF($3, '') WHERE id = $1 RETURNING *", [orderId, by, note])).rows[0]);

/** Llegó la plata por fuera: la compra queda pagada, aunque se le hubiera vencido el tiempo. */
export async function confirm(userId: string, orderId: string, input: z.output<typeof ConfirmPaymentInput>): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'admin');
    if (r.status === 'paid') return { order: orderDTO(r, true) };
    if (r.status === 'refunded') throw conflict('Esa compra ya se devolvió');
    if (r.status === 'cancelled') throw conflict('Esa compra se canceló. Registra el pago desde la lista de personas');
    if (r.kind === 'fee') await ensureUncovered(c, a, r.item_id, r.user_id);
    else {
      const has = (await c.query("SELECT i.max_each, (SELECT COALESCE(sum(o.qty), 0)::int FROM store_orders o WHERE o.item_id = i.id AND o.user_id = $2 AND o.status = 'paid') AS n FROM store_items i WHERE i.id = $1", [r.item_id, r.user_id])).rows[0];
      ensureLimit(has.n, r.qty, has.max_each, input.force);
    }
    await ensureRoom(c, r, input.force);
    const paid = await paidNow(c, orderId, userId, input.note);
    if (paid.user_id !== userId) await notify(c, { what: 'paid', orderId });
    await tellOrder(c, a, paid);
    await audit(c, userId, 'store.payment_confirmed', { type: 'store_order', id: orderId, workspaceId: r.community_id }, { targetId: r.user_id, number: Number(r.number), total: Number(r.total), currency: r.currency, ...(input.force ? { forced: true } : {}) });
    return { order: orderDTO(paid, true) };
  });
}
async function ensureUncovered(c: Tx, a: CommunityAccessInfo, itemId: string, userId: string) {
  const id = a.row.workspace_id;
  const b: Buyer = { a, userId, ...await companyOf(c, id, userId) };
  const { rows } = await c.query(`SELECT (${covers('$2::uuid', '$3::uuid', '$4::uuid')}) AS covered FROM store_items i WHERE i.id = $1`, [itemId, ...mine(b)]);
  if (rows[0].covered) throw conflict('Ya está al día con esa cuota', { reason: 'covered' });
}

/** Alguien pagó por fuera sin pedirlo en la app: queda registrado a su nombre. */
export async function manual(userId: string, itemId: string, input: z.output<typeof ManualPaymentInput>): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { community_id: communityId } = await itemRow(c, itemId, true);
    const { a } = await buyerOf(c, userId, communityId, 'admin');
    const b: Buyer = { a, userId: input.userId, ...await companyOf(c, communityId, input.userId) };
    const [item, standing] = [await itemFor(c, b, itemId), await standingOf(c, b)];
    if (item.kind === 'fee' && item.mine) throw conflict('Ya está al día con esa cuota', { reason: 'covered' });
    if (item.per === 'company' && !b.orgId) throw conflict('Esta cuota la paga una empresa, y esa persona no tiene una aquí');
    if (item.kind !== 'fee') ensureLimit(item.mine, input.qty, item.maxEach, input.force);
    if (item.onlyActive && standing && !standing.active && !input.force) throw conflict('Es solo para quienes están al día con la cuota, y esa persona no lo está', { reason: 'not_active', canForce: true });
    // Lo que tenía sin pagar es esto mismo: conserva el número que quizá puso en la transferencia, y el precio que se le dijo.
    const open = (await c.query("SELECT id FROM store_orders WHERE item_id = $1 AND user_id = $2 AND qty = $3 AND (status = 'pending' OR (status = 'expired' AND pay_with = 'manual')) ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 1", [itemId, input.userId, input.qty])).rows[0];
    if (!open) await replaceOpen(c, itemId, input.userId);
    const r = open ? await paidNow(c, open.id, userId, input.note)
      : await insertOrder(c, b, item, { qty: input.qty, unit: item.myPrice, payWith: 'manual', paid: true, invoice: item.pending?.invoice ?? null, note: input.note || null, confirmedBy: userId });
    await ensureRoom(c, r, input.force);
    if (input.userId !== userId) await notify(c, { what: 'paid', orderId: r.id });
    await tellOrder(c, a, r);
    await audit(c, userId, 'store.payment_registered', { type: 'store_order', id: r.id, workspaceId: communityId }, { targetId: input.userId, number: Number(r.number), total: Number(r.total), currency: r.currency, ...(input.force ? { forced: true } : {}) });
    return { order: orderDTO(r, true) };
  });
}

/** Anota que la plata ya se devolvió (Chaggu no la mueve): libera el cupo y, si era la cuota, deja de estar al día. */
export async function refund(userId: string, orderId: string, note: string): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'admin');
    if (r.status === 'refunded') return { order: orderDTO(r, true) };
    if (r.status !== 'paid') throw conflict('Esa compra no está pagada');
    const back = (await c.query("UPDATE store_orders SET status = 'refunded', closed_at = now(), closed_by = $3, note = COALESCE(NULLIF($2, ''), note) WHERE id = $1 RETURNING *", [orderId, note, userId])).rows[0];
    if (r.user_id !== userId) await notify(c, { what: 'refunded', orderId });
    await tellOrder(c, a, back);
    await audit(c, userId, 'store.payment_refunded', { type: 'store_order', id: orderId, workspaceId: r.community_id }, { targetId: r.user_id, number: Number(r.number), total: Number(r.total), currency: r.currency });
    return { order: orderDTO(back, true) };
  });
}

export async function invoiceSent(userId: string, orderId: string, sent: boolean): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'admin');
    const now = (await c.query('UPDATE store_orders SET invoice_sent_at = CASE WHEN $2 THEN COALESCE(invoice_sent_at, now()) END WHERE id = $1 RETURNING *', [orderId, sent])).rows[0];
    await tellOrder(c, a, r);
    return { order: orderDTO(now, true) };
  });
}

/** Marca que llegó, por el código de su entrada. Una entrada para tres deja pasar a tres, de a una o todas juntas. */
export async function checkIn(userId: string, communityId: string, x: z.output<typeof CheckInInput>): Promise<CheckInDTO> {
  return tx(async (c) => {
    const a = await communityAccess(c, userId, communityId, 'admin');
    const r = (await c.query('SELECT * FROM store_orders WHERE community_id = $1 AND code = $2 FOR UPDATE', [communityId, x.code.toUpperCase().replace(/[^A-Z0-9]/g, '')])).rows[0];
    if (!r) throw notFoundBecause('Ese código no es de una entrada de esta comunidad');
    if (x.itemId && r.item_id !== x.itemId) throw conflict(`Esa entrada es de otro evento: ${r.item_name}`, { reason: 'other_event', name: r.item_name });
    if (r.status !== 'paid') throw conflict('Esa entrada se devolvió o se canceló: ya no sirve', { reason: 'ticket_off' });
    if (r.arrived >= r.qty) return { order: orderDTO(r, true), already: true, entered: 0 };
    const entered = x.all ? r.qty - r.arrived : 1;
    const now = (await c.query('UPDATE store_orders SET arrived = arrived + $2, checked_in_at = COALESCE(checked_in_at, now()) WHERE id = $1 RETURNING *', [r.id, entered])).rows[0];
    await tellOrder(c, a, now);
    return { order: orderDTO(now, true), already: false, entered };
  });
}

/** Se marcó por error: esas personas vuelven a quedar por entrar. */
export async function undoCheckIn(userId: string, orderId: string, entered: number): Promise<{ order: OrderDTO }> {
  return tx(async (c) => {
    const { a, r } = await orderRow(c, userId, orderId, 'admin');
    if (!r.arrived) return { order: orderDTO(r, true) };
    const now = (await c.query('UPDATE store_orders SET arrived = GREATEST(0, arrived - $2::int), checked_in_at = CASE WHEN arrived > $2::int THEN checked_in_at END WHERE id = $1 RETURNING *', [orderId, entered])).rows[0];
    await tellOrder(c, a, now);
    return { order: orderDTO(now, true) };
  });
}

/**
 * Cómo va cada quien. En la cuota salen todas las personas (o empresas) que la deben o ya la pagaron; en lo demás, quienes
 * compraron.
 */
export async function people(userId: string, itemId: string): Promise<StorePeopleDTO> {
  const { community_id: communityId } = await itemRow(pool, itemId);
  const b = await buyerOf(pool, userId, communityId, 'admin');
  const item = await itemFor(pool, b, itemId);
  const fee = item.kind === 'fee';
  const [orders, members, reminded, sums, later] = await Promise.all([
    pool.query(
      `SELECT o.*, u.name AS user_name FROM store_orders o JOIN users u ON u.id = o.user_id
        WHERE o.item_id = $1 AND (o.status IN ('paid','refunded') OR ${OPEN} OR (o.status IN ('pending','expired') AND o.pay_with = 'manual' AND o.created_at > now() - ${KEEP})) ORDER BY o.created_at DESC`, [itemId]),
    fee
      ? pool.query(`SELECT u.id, u.name, wm.org_id, o.name AS org FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.kind = 'human' AND u.disabled_at IS NULL LEFT JOIN organizations o ON o.id = wm.org_id
                     WHERE wm.workspace_id = $1 AND ${ACTIVE_WM} ORDER BY u.name`, [communityId])
      : null,
    pool.query('SELECT key, sent_at FROM store_reminders WHERE item_id = $1', [itemId]),
    pool.query("SELECT COALESCE(sum(qty) FILTER (WHERE status = 'paid'), 0)::int AS sold, COALESCE(sum(total) FILTER (WHERE status = 'paid'), 0) AS income, count(*) FILTER (WHERE status = 'pending' AND sent_at IS NOT NULL)::int AS waiting FROM store_orders WHERE item_id = $1", [itemId]),
    // Quien ya pagó una cuota que llega más lejos no debe esta.
    fee ? pool.query(`SELECT DISTINCT CASE WHEN f.per = 'person' THEN o.user_id ELSE o.org_id END AS key FROM store_items f JOIN store_orders o ON o.item_id = f.id AND o.status = 'paid'
                       WHERE f.community_id = $1 AND f.kind = 'fee' AND f.per = $2 AND f.id <> $3 AND f.valid_until >= $4::date`, [communityId, item.per, itemId, item.validUntil]) : null,
  ]);
  const at = new Map(reminded.rows.map((r) => [r.key as string, iso(r.sent_at)]));
  const covered = new Set(later?.rows.map((r) => r.key as string));
  // La que cuenta: la pagada; si no, la que dice que pagó; luego la que va en camino, la devuelta y la que se venció.
  const RANK = { paid: 0, sent: 1, pending: 2, refunded: 3, expired: 4 } as Record<string, number>;
  const all = orders.rows.map((r) => ({ r, o: orderDTO(r, true) })).map((x) => ({ ...x, rank: RANK[x.o.sentAt ? 'sent' : x.o.status]! }));
  type Bought = (typeof all)[number];
  const row = (key: string, name: string, user: string | null, org: string | null, found: Bought[]): StorePersonDTO => {
    const [best, ...rest] = [...found].sort((x, y) => x.rank - y.rank);
    const others = rest.filter((x) => x.rank < 2).map((x) => x.o);
    return { key, name, userId: user, org, order: best?.o ?? null, ...(others.length ? { others } : {}), ...(covered.has(key) && best?.rank !== 0 ? { covered: true } : {}), remindedAt: at.get(key) ?? null };
  };
  let list: StorePersonDTO[];
  // Primero lo que espera por quien administra.
  if (!members) list = [...all].sort((x, y) => Number(y.rank === 1) - Number(x.rank === 1)).map((x) => row(x.r.id, x.r.user_name, x.r.user_id, x.r.org, [x]));
  else if (item.per === 'person') {
    const here = new Set(members.rows.map((m) => m.id as string));
    list = members.rows.map((m) => row(m.id, m.name, m.id, m.org, all.filter((x) => x.r.user_id === m.id)));
    // Quien pagó, o dijo que pagó, y ya no está sigue contando en la plata.
    for (const x of all) if (x.rank < 2 && !here.has(x.r.user_id)) { here.add(x.r.user_id); list.push(row(x.r.user_id, x.r.user_name, x.r.user_id, x.r.org, all.filter((y) => y.r.user_id === x.r.user_id))); }
  } else {
    const companies = new Map<string, string>();
    for (const m of members.rows) if (m.org_id && m.org_id !== b.a.row.owning_org_id) companies.set(m.org_id, m.org);
    for (const x of all) if (x.r.org_id && x.rank < 2 && !companies.has(x.r.org_id)) companies.set(x.r.org_id, x.r.org);
    list = [...companies].map(([id, name]) => row(id, name, null, name, all.filter((x) => x.r.org_id === id))).sort((x, y) => x.name.localeCompare(y.name, 'es'));
  }
  const paid = list.filter((p) => p.order?.status === 'paid').length;
  return { item: { ...item, stats: stats(sums.rows[0]) }, people: list, paid, owing: fee ? list.filter(owes).length : list.filter((p) => p.order?.status === 'pending').length };
}
/** Debe la cuota y no ha dicho que ya la pagó. */
const owes = (p: StorePersonDTO) => p.order?.status !== 'paid' && !p.order?.sentAt && !p.covered;

/** Le recuerda la cuota a quien la debe, una vez al día. Sin `keys`, a todos los que la deben. */
export async function remind(userId: string, itemId: string, keys?: string[]): Promise<{ reminded: string[] }> {
  const { item, people: list } = await people(userId, itemId);
  if (item.kind !== 'fee') throw badRequest('Solo se recuerda la cuota');
  if (item.state !== 'open') throw conflict('Esa cuota no está a la venta');
  // A quien ya dijo que pagó no se le insiste: falta que le confirmen.
  const owing = list.filter((p) => owes(p) && (!keys || keys.includes(p.key))).map((p) => p.key);
  if (!owing.length) return { reminded: [] };
  return tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO store_reminders (item_id, key, sent_by) SELECT $1, k, $3 FROM unnest($2::uuid[]) AS k
       ON CONFLICT (item_id, key) DO UPDATE SET sent_at = now(), sent_by = EXCLUDED.sent_by WHERE store_reminders.sent_at < now() - interval '20 hours' RETURNING key`, [itemId, owing, userId]);
    const reminded = rows.map((r) => r.key as string);
    if (reminded.length) {
      await notify(c, { what: 'remind', itemId, keys: reminded });
      await audit(c, userId, 'store.reminded', { type: 'store_item', id: itemId, workspaceId: item.communityId }, { people: reminded.length });
    }
    return { reminded };
  });
}
