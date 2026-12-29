import type { AnonRoomDTO, BootstrapDTO, CommunityInfoDTO, ConversationDTO, OrganizationDTO, PersonDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { companiesIn, type Company } from './companies.ts';
import { compareConversations, pendingOf } from './home-order.ts';
import { isPending, type InboxRow } from './inbox.ts';
import { keyOf, type GroupCard } from './places.ts';

/**
 * Grupos por empresa (CH125 · mismas reglas en web e iOS; docs/GRUPOS.md). Reglas puras, sin React ni cliente.
 *
 * Cada grupo tiene un solo lugar: la empresa con la que es, mi empresa, «Entre varias empresas» o su comunidad. Uno entre
 * varias no es «de» ninguna, así que además se llega a él desde cada una (`also`). Las tarjetas, la búsqueda y el perfil de
 * cada empresa leen de aquí: el número de una tarjeta es el mismo que el de lo que hay adentro.
 */
export type BoxKind = 'own' | 'company' | 'shared' | 'community';
export interface GroupBox {
  /** org:<id>, pending:<nombre>, shared o community:<id>. */
  key: string;
  kind: BoxKind;
  /** La empresa: la mía o la otra. null en «Entre varias empresas» y en una comunidad. */
  co: Company | null;
  /** Donde se crea un grupo nuevo con ella, o la comunidad. null: solo coincidimos en grupos con otras empresas. */
  ws: WorkspaceDTO | null;
  /** Allá solo soy invitado: ni creo grupos ni invito. */
  guest: boolean;
  rows: InboxRow[];
  /** Los que comparte con otras empresas (o, si es de fuera, los de mi casa donde hay alguien suyo). */
  also: InboxRow[];
  /** Su gente, primero con quien más grupos tengo. */
  people: PersonDTO[];
}
export interface GroupsHome { own: GroupBox[]; companies: GroupBox[]; shared: GroupBox | null; communities: GroupBox[]; by: ReadonlyMap<string, GroupBox> }

export const SHARED = 'shared';
/** El lugar de un grupo y desde qué otras empresas también se llega a él. */
export function spotOf(card: GroupCard): { home: string; also: string[] } {
  if (card.ws.community) return { home: `community:${card.ws.id}`, also: [] };
  const others = card.others.map((x) => x.key);
  if (others.length > 1) return { home: SHARED, also: card.own ? [keyOf(card), ...others] : others };
  // Un grupo de mi casa con alguien de fuera sigue siendo de mi casa.
  if (card.own) return { home: keyOf(card), also: others };
  return { home: card.inside ? keyOf(card) : others[0] ?? keyOf(card), also: [] };
}

let gente: { d: BootstrapDTO; by: Map<string, PersonDTO[]> } | null = null;
/** La gente de cada empresa: primero con quien más grupos comparto. Un mensaje nuevo no la rehace. */
function peopleByOrg(d: BootstrapDTO): Map<string, PersonDTO[]> {
  if (gente?.d === d) return gente.by;
  const together = new Map<string, number>();
  for (const c of d.conversations) if (c.workspaceId) for (const m of c.memberIds) together.set(m, (together.get(m) ?? 0) + 1);
  const out = new Map<string, PersonDTO[]>();
  for (const p of d.people) {
    if (!p.orgId || p.kind !== 'human' || p.id === d.me.id) continue;
    const list = out.get(p.orgId);
    if (list) list.push(p); else out.set(p.orgId, [p]);
  }
  for (const list of out.values()) list.sort((a, b) => (together.get(b.id) ?? 0) - (together.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  gente = { d, by: out };
  return out;
}

const NONE: PersonDTO[] = [];
const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameBox = (a: GroupBox, b: GroupBox) => a.ws === b.ws && a.guest === b.guest && a.co?.org === b.co?.org && a.co?.name === b.co?.name && sameList(a.rows, b.rows) && sameList(a.also, b.also) && sameList(a.people, b.people);

/** `before`: lo anterior. Una empresa donde no cambió nada conserva su objeto, y su tarjeta no se vuelve a pintar. */
export function buildHome(d: BootstrapDTO, rows: readonly InboxRow[], cards: ReadonlyMap<string, GroupCard>, before?: GroupsHome): GroupsHome {
  const people = peopleByOrg(d), boxes = new Map<string, GroupBox>();
  const box = (key: string, kind: BoxKind, make: () => Partial<GroupBox>) => {
    let b = boxes.get(key);
    if (!b) boxes.set(key, b = { key, kind, co: null, ws: null, guest: false, rows: [], also: [], people: NONE, ...make() });
    return b;
  };
  const mine = d.organizations.filter((o) => o.myRole), myKeys = new Set(mine.map((o) => `org:${o.id}`));
  const ofOrg = (o: OrganizationDTO): Company => ({ key: `org:${o.id}`, name: o.name, org: o, pending: false, people: 0 });
  const company = (key: string, name: string) => box(key, myKeys.has(key) ? 'own' : 'company', () => {
    const org = d.organizations.find((o) => `org:${o.id}` === key);
    return { co: org ? ofOrg(org) : { key, name, org: null, pending: true, people: 0 }, people: (org && people.get(org.id)) || NONE };
  });
  const waiting = (name: string) => company(`pending:${name.toLowerCase()}`, name);

  // Mi empresa siempre está, aunque aún no tenga grupos; las demás mías, y lo que está a mi nombre, cuando los tengan.
  const main = mine.find((o) => o.id === d.me.primaryOrgId) ?? mine[0];
  if (main && !main.personId) company(`org:${main.id}`, main.name);
  for (const r of rows) {
    const card = r.place === 'groups' && !r.wa ? cards.get(r.id) : undefined;
    if (!card) continue;
    const { home, also } = spotOf(card);
    if (card.ws.community) box(home, 'community', () => ({ ws: card.ws })).rows.push(r);
    else if (home === SHARED) box(SHARED, 'shared', () => ({})).rows.push(r);
    else company(home, card.company).rows.push(r);
    for (const key of also) company(key, card.company).also.push(r);
  }
  // Dónde se crea un grupo con cada una, y lo que se ve aunque no tenga grupos: la relación que espera a la otra empresa y la comunidad.
  for (const w of d.workspaces) {
    if (w.community) { box(`community:${w.id}`, 'community', () => ({ ws: w })); continue; }
    if (w.myRole === 'guest') { const b = boxes.get(`org:${w.owningOrgId}`); if (b && b.kind === 'company' && !b.ws) { b.ws = w; b.guest = true; } continue; }
    const other = w.organizationIds.find((id) => !myKeys.has(`org:${id}`));
    const b = other ? boxes.get(`org:${other}`) : w.counterpartName ? waiting(w.counterpartName) : boxes.get(`org:${w.owningOrgId}`);
    if (b && (!b.ws || b.guest || w.isOrgHome)) { b.ws = w; b.guest = false; }
  }
  for (const [key, b] of boxes) { const old = before?.by.get(key); if (old && sameBox(old, b)) boxes.set(key, old); }

  // El orden no baila: con algo fijado, las que más grupos tienen y por nombre. Lo nuevo lo dicen los contadores.
  const pinned = (b: GroupBox) => Number(b.rows.some((r) => r.c.pinnedAt) || b.also.some((r) => r.c.pinnedAt));
  const size = (b: GroupBox) => b.rows.length + b.also.length;
  const all = [...boxes.values()], of = (kind: BoxKind) => all.filter((b) => b.kind === kind);
  const own = of('own').sort((a, b) => Number(b.co!.org!.id === main?.id) - Number(a.co!.org!.id === main?.id) || size(b) - size(a) || a.co!.name.localeCompare(b.co!.name));
  const companies = of('company').sort((a, b) => pinned(b) - pinned(a) || size(b) - size(a) || a.co!.name.localeCompare(b.co!.name));
  const communities = of('community').sort((a, b) => pinned(b) - pinned(a) || a.ws!.name.localeCompare(b.ws!.name));
  const now: GroupsHome = { own, companies, shared: boxes.get(SHARED) ?? null, communities, by: boxes };
  return before && sameList(before.own, own) && sameList(before.companies, companies) && sameList(before.communities, communities) && before.shared === now.shared ? before : now;
}

let last: { d: BootstrapDTO; rows: readonly InboxRow[]; cards: ReadonlyMap<string, GroupCard>; home: GroupsHome } | null = null;
/** Un solo cálculo para las tarjetas, la búsqueda y los perfiles, estén donde estén. */
export function homeOf(d: BootstrapDTO, rows: readonly InboxRow[], cards: ReadonlyMap<string, GroupCard>): GroupsHome {
  if (last?.d !== d || last.rows !== rows || last.cards !== cards) last = { d, rows, cards, home: buildHome(d, rows, cards, last?.home) };
  return last.home;
}

/** Una caja que es de una empresa: la mía, otra o una que todavía no entra. */
export type CompanyBox = GroupBox & { co: Company };
/** Lo que tengo con una empresa, aunque no compartamos ningún grupo (solo un directo o una comunidad). null: ya no hay nada. */
export function companyBox(d: BootstrapDTO, home: GroupsHome, key: string): CompanyBox | null {
  const box = home.by.get(key);
  if (box?.co) return box as CompanyBox;
  const org = d.organizations.find((o) => `org:${o.id}` === key);
  return org ? { key, kind: org.myRole ? 'own' : 'company', co: { key, name: org.name, org, pending: false, people: 0 }, ws: null, guest: false, rows: [], also: [], people: peopleByOrg(d).get(org.id) ?? NONE } : null;
}

/**
 * Todos los chats de una relación, también los que comparte con otras empresas: ahí se habla lo mismo. Uno de varias personas que no
 * cuelga de ningún espacio sale en DMs, no entre los grupos, pero también es con ellos.
 */
export function chatsOf(d: BootstrapDTO, box: GroupBox): ConversationDTO[] {
  const loose = d.conversations.filter((c) => {
    if (c.kind === 'direct' || (c.workspaceId && c.deriveKind !== 'side')) return false;
    const others = companiesIn(d, c).filter((x) => !x.org?.myRole);
    return box.kind === 'own' ? !others.length : box.co ? others.some((x) => x.key === box.key) : others.length > 1;
  });
  return [...new Set([...[...box.rows, ...box.also].map((r) => r.c), ...loose])];
}

/** Con cuántas empresas tengo algo, y con cuántas personas que entraron a su nombre: tienen su tarjeta, pero no son una empresa. */
export function headcount(home: GroupsHome) {
  const folk = home.companies.filter((b) => b.co?.org?.personId).length;
  return { firms: home.companies.length - folk, folk };
}
/** Cuántos grupos hay con esa empresa, en total. */
export const groupsIn = (b: GroupBox) => b.rows.length + b.also.length;
/** Chats con algo por leer, y veces que me mencionaron. */
export function newsIn(rows: readonly InboxRow[], more: readonly InboxRow[] = []) {
  let n = 0, at = 0;
  for (const list of [rows, more]) for (const r of list) { if (isPending(r)) n++; at += r.sum.unreadMentions ?? 0; }
  return { n, at };
}
export const newsOf = (b: GroupBox) => newsIn(b.rows, b.also);

type Photo = (r: InboxRow) => ConversationDTO;
/** Las filas de una caja en su orden. En una comunidad, sus avisos van primero. `photo`: para que el chat abierto no cambie de lugar. */
export function orderRows(rows: readonly InboxRow[], photo: Photo, unreadOnly = false, first?: string | null): InboxRow[] {
  return rows.filter((r) => !unreadOnly || pendingOf(photo(r)) > 0)
    .sort((a, b) => Number(b.id === first) - Number(a.id === first) || compareConversations(photo(a), photo(b)));
}

/** Todas, en el orden en que se ven. Mi empresa va primero, salvo que aún no tenga grupos: ahí solo invita a crear uno. */
export function boxesOf(home: GroupsHome): GroupBox[] {
  const [mine, empty] = [home.own.filter((b) => groupsIn(b)), home.own.filter((b) => !groupsIn(b))];
  return [...mine, ...home.companies, ...(home.shared ? [home.shared] : []), ...home.communities, ...empty];
}
/** Las tarjetas de «Por empresa». Una empresa con la que solo coincido en grupos de varias no gasta tarjeta: se llega tocando su nombre. */
export function boxesToShow(home: GroupsHome, photo: Photo, unreadOnly = false): GroupBox[] {
  const list = boxesOf(home);
  return list.filter((b) => (unreadOnly ? b.rows.some((r) => pendingOf(photo(r)) > 0) : b.kind !== 'company' || b.rows.length > 0 || b.co!.pending));
}

/** El perfil de una empresa: sus grupos, los que comparte con otras y los que solo ve mi gente. */
export function groupsWithCompany(b: GroupBox, cards: ReadonlyMap<string, GroupCard>, photo: Photo) {
  const inside = (r: InboxRow) => !!cards.get(r.id)?.inside;
  return { groups: orderRows(b.rows.filter((r) => !inside(r)), photo), also: orderRows(b.also, photo), inside: orderRows(b.rows.filter(inside), photo) };
}

// ---------- Lo que trae una comunidad además de sus chats ----------
export interface CommunityLine { key: string; kind: 'requests' | 'anon' | 'board' | 'store' | 'more'; to: string; name: string | null; icon: string | null; /** Lo nuevo (o lo que espera respuesta). */ n: number; /** Tienda: pagos que me toca confirmar. */ waiting?: number; hint?: string }
/** Un servidor anterior no manda `rooms`: la comunidad tenía un solo espacio anónimo. */
type Info = Omit<Partial<CommunityInfoDTO>, 'anon' | 'store'> & { anon?: { rooms?: AnonRoomDTO[]; enabled?: boolean; unread: number } | null; store?: { items: number; due: number; mine?: number; waiting?: number; all?: number } | null };
export function communityLines(ws: WorkspaceDTO): CommunityLine[] {
  const info: Info | null | undefined = ws.community;
  if (!info) return [];
  const at = `/comunidad/${ws.id}`, out: CommunityLine[] = [];
  const { anon, boards, store, requests = 0, more = 0 } = info;
  if (requests > 0) out.push({ key: 'requests', kind: 'requests', to: at, name: null, icon: null, n: requests });
  if (anon?.rooms) for (const x of anon.rooms) out.push({ key: `anon:${x.id}`, kind: 'anon', to: `${at}/anonimo/${x.id}`, name: x.name, icon: x.icon, n: x.unread, hint: x.description || undefined });
  else if (anon && anon.enabled !== false) out.push({ key: 'anon', kind: 'anon', to: `${at}/anonimo`, name: null, icon: null, n: anon.unread });
  for (const x of boards ?? []) out.push({ key: `board:${x.id}`, kind: 'board', to: `${at}/tablero/${x.id}`, name: x.name, icon: x.icon, n: x.fresh });
  // Sin nada a la venta sigue ahí para quien compró algo (su entrada, su comprobante) y para quien administra lo que ya vendió.
  if (store && (store.items || store.mine || store.all || store.due || store.waiting)) out.push({ key: 'store', kind: 'store', to: `${at}/tienda`, name: null, icon: null, n: store.due, waiting: store.waiting ?? 0 });
  if (more > 0) out.push({ key: 'more', kind: 'more', to: at, name: null, icon: null, n: more });
  return out;
}
/** Un grupo de la comunidad al que no se entra solo. `closed` es como lo llamaba el servidor anterior. */
export const isPrivateHere = (c: ConversationDTO) => ['private', 'hidden', 'closed'].includes(c.communityAccess as string);

// ---------- Dos columnas en una pantalla ancha ----------
/**
 * Cada tarjeta va a la columna más corta. El alto se calcula con cuántos grupos tiene, no con lo que hay sin leer ni con
 * lo plegado: así una tarjeta no salta de columna mientras miras.
 */
export function splitColumns<T>(list: readonly T[], columns: number, weight: (x: T) => number): T[][] {
  const out: T[][] = Array.from({ length: Math.max(1, columns) }, () => []), tall = out.map(() => 0);
  for (const x of list) { let at = 0; for (let i = 1; i < tall.length; i++) if (tall[i]! < tall[at]!) at = i; out[at]!.push(x); tall[at]! += weight(x); }
  return out;
}
