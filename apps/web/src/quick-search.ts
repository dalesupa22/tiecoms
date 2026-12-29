import type { BootstrapDTO, ConversationDTO, OrganizationDTO, PersonDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { companiesIn, type Company } from './companies.ts';
import { activityOf, compareConversations, companyUnder } from './home-order.ts';

/**
 * Búsqueda rápida de Grupos, DMs y «Mensaje nuevo»: personas, grupos y chats a la vez, para escribirle a alguien
 * o entrar a un grupo sin pasar por su empresa. Una persona sin directo también sale: al elegirla se abre (POST /chats).
 * Módulo puro (mismas reglas que iOS, QuickSearch.swift): los títulos llegan desde la interfaz (dependen del idioma).
 */
export interface Namer { title: (c: ConversationDTO) => string; subtitle?: (c: ConversationDTO) => string }
export interface QuickResults { companies: Company[]; people: PersonDTO[]; groups: ConversationDTO[]; chats: ConversationDTO[] }

/** Sin tildes ni mayúsculas: «Ánalía» coincide con «ana». */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const byName = (a: PersonDTO, b: PersonDTO) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
const orgOf = (d: BootstrapDTO, id: string | null | undefined): OrganizationDTO | null => d.organizations.find((o) => o.id === id) ?? null;
const personOf = (d: BootstrapDTO, id: string | null | undefined) => (d.people.find((p) => p.id === id) ?? d.former?.find((p) => p.id === id)) ?? null;
const wsOf = (d: BootstrapDTO, c: ConversationDTO) => d.workspaces.find((w) => w.id === c.workspaceId) ?? null;

/** «Tú» (notas para ti): directo cuyos miembros son solo yo. */
const isSelfConv = (d: BootstrapDTO, c: ConversationDTO) => c.kind === 'direct' && c.memberIds.every((m) => m === d.me.id);
/** Palabras con las que también me encuentro a mí («Tú», «notas para ti»), como en WhatsApp o Slack. */
const SELF_WORDS = ['tu', 'yo', 'notas', 'conmigo', 'you', 'me', 'notes', 'self', 'myself'];
/** Yo como persona (por si el directorio no me trae). */
export const mePerson = (d: BootstrapDTO): PersonDTO => personOf(d, d.me.id)
  ?? ({ id: d.me.id, name: d.me.name, kind: 'human', orgId: d.me.primaryOrgId ?? null, title: d.me.title ?? null, area: d.me.area ?? null, guest: false, guestUntil: null } as PersonDTO);
/** ¿Lo escrito me nombra a mí? Mi nombre, cargo, área o empresa, o «tú», «yo», «notas»… */
function matchesMe(d: BootstrapDTO, q: string) {
  if (q.length >= 2 && SELF_WORDS.some((w) => w.startsWith(q))) return true;
  const me = mePerson(d);
  return [me.name, me.title, me.area, orgOf(d, me.orgId)?.name].some((x) => !!x && fold(x).includes(q));
}

/** Hilo de un chat (derivada que no es sidechat): vive en la barra de su chat, no en las listas. */
export const isThread = (c: ConversationDTO) => !!c.parentId && c.deriveKind !== 'side';
const isChat = (c: ConversationDTO) => c.kind === 'direct' || c.kind === 'multi';
/** Grupo de un espacio (group o internal); los sidechats van en DMs. */
const isGroupRow = (c: ConversationDTO) => !!c.workspaceId && (c.kind === 'group' || c.kind === 'internal') && c.deriveKind !== 'side';
/** En espacios donde soy tercero no creo asuntos. */
export const isGuestIn = (d: BootstrapDTO, c: ConversationDTO) => !!c.workspaceId && wsOf(d, c)?.myRole === 'guest';

/** La empresa de la otra parte de un espacio (o la dueña si todo es mío). */
function counterpartOf(d: BootstrapDTO, ws: WorkspaceDTO) {
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  return orgOf(d, ws.organizationIds.find((id) => !mine.has(id)) ?? ws.owningOrgId);
}

/**
 * La empresa que va en la línea pequeña bajo el nombre (1.7.1, igual en iOS y Android). Grupos: las de fuera que están
 * adentro (companies.ts), su comunidad, la de la otra parte (canal propio de una relación), la anfitriona si soy
 * invitado, la pendiente de una relación sin aceptar o la mía.
 * Directo 1:1: la empresa de la otra persona. Chats de varias personas y sidechats: ninguna.
 */
export function companyOf(d: BootstrapDTO, c: ConversationDTO): string | null {
  if (c.kind === 'direct') {
    const other = personOf(d, c.memberIds.find((m) => m !== d.me.id));
    return orgOf(d, other?.orgId)?.name ?? null;
  }
  if (c.deriveKind === 'side') return null;
  // Chat de varias personas: sus empresas (sin repetir), primero las de los demás; «+N» si son más de dos.
  if (c.kind === 'multi') {
    const names: string[] = [];
    const others = c.memberIds.filter((m) => m !== d.me.id);
    for (const id of [...others, d.me.id]) {
      const n = orgOf(d, personOf(d, id)?.orgId)?.name;
      if (n && !names.includes(n)) names.push(n);
    }
    if (!names.length) return null;
    return names.length > 2 ? `${names.slice(0, 2).join(' · ')} +${names.length - 2}` : names.join(' · ');
  }
  const ws = wsOf(d, c);
  if (!ws) return null;
  if (ws.community) return ws.name;
  const inside = companiesIn(d, c).map((x) => x.name);
  if (inside.length) return inside.length > 2 ? `${inside[0]} + ${inside.length - 1}` : inside.join(' + ');
  if (ws.myRole === 'guest') return orgOf(d, ws.owningOrgId)?.name ?? null;
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  const other = ws.organizationIds.find((id) => !mine.has(id));
  if (other) return orgOf(d, other)?.name ?? null;
  return ws.counterpartName ?? orgOf(d, ws.owningOrgId)?.name ?? null;
}

/** La línea de empresa para una fila con ese título (null si no aplica o si el título ya la trae). */
export const companyLine = (d: BootstrapDTO, c: ConversationDTO, title: string) => companyUnder(companyOf(d, c), title);

/** Personas de mis directos, de la conversación más reciente a la más vieja (fila «Recientes»). */
export function recentPeopleIds(d: BootstrapDTO): string[] {
  const seen = new Set<string>();
  return d.conversations.filter((c) => c.kind === 'direct' && !isThread(c))
    .sort((a, b) => activityOf(b).localeCompare(activityOf(a)))
    .map((c) => c.memberIds.find((m) => m !== d.me.id))
    .filter((id): id is string => !!id && personOf(d, id)?.kind === 'human' && !seen.has(id) && !!seen.add(id));
}

/** El directo que ya tengo con esa persona (si existe); conmigo mismo es «Tú». */
export const directWith = (d: BootstrapDTO, personId: string) =>
  d.conversations.find((c) => c.kind === 'direct' && !isThread(c) && (personId === d.me.id ? isSelfConv(d, c) : c.memberIds.includes(personId))) ?? null;

/**
 * Personas (humanas) cuyo nombre, cargo, área o empresa coincide; primero quien empieza con lo escrito, luego con quien ya hablo.
 * Yo también salgo (abre «Tú», notas para ti) si me nombra lo escrito; si no, no estorbo.
 */
export function searchPeople(d: BootstrapDTO, query: string, exclude: Iterable<string> = []): PersonDTO[] {
  const q = fold(query.trim());
  if (!q) return [];
  const skip = new Set(exclude);
  const rank = new Map(recentPeopleIds(d).map((id, i) => [id, i]));
  const me = !skip.has(d.me.id) && matchesMe(d, q) ? [mePerson(d)] : [];
  return [...me, ...d.people
    .filter((p) => p.kind === 'human' && p.id !== d.me.id && !skip.has(p.id))
    .filter((p) => [p.name, p.title, p.area, orgOf(d, p.orgId)?.name].some((x) => !!x && fold(x).includes(q)))]
    .sort((a, b) => {
      // Ana antes que Mariana: empieza con lo escrito.
      const pa = fold(a.name).startsWith(q), pb = fold(b.name).startsWith(q);
      if (pa !== pb) return pa ? -1 : 1;
      const ra = rank.get(a.id) ?? Infinity, rb = rank.get(b.id) ?? Infinity;
      if (ra !== rb) return ra - rb;
      return byName(a, b);
    });
}

/** Grupos (con espacio, sin hilos) por nombre, espacio o cualquiera de las empresas que participan. */
export function searchGroups(d: BootstrapDTO, query: string, names: Namer): ConversationDTO[] {
  const q = fold(query.trim());
  if (!q) return [];
  return d.conversations.filter((c) => isGroupRow(c) && !isThread(c))
    .filter((c) => {
      const ws = wsOf(d, c);
      const hay = [names.title(c), ws?.name, ws?.counterpartName, ws ? counterpartOf(d, ws)?.name : null, ...companiesIn(d, c).map((x) => x.name)];
      return hay.some((x) => !!x && fold(x).includes(q));
    })
    .sort(compareConversations);
}

/**
 * Directos y chats grupales (con sidechats, sin hilos) por título, subtítulo o nombre de quien participa.
 * Mi propio nombre no cuenta (estoy en todos); solo encuentra «Tú».
 */
export function searchChats(d: BootstrapDTO, query: string, names: Namer): ConversationDTO[] {
  const q = fold(query.trim());
  if (!q) return [];
  return d.conversations.filter((c) => isChat(c) && !isThread(c))
    .filter((c) => isSelfConv(d, c) ? matchesMe(d, q)
      : [names.title(c), names.subtitle?.(c), ...c.memberIds.filter((m) => m !== d.me.id).map((m) => personOf(d, m)?.name)].some((x) => !!x && fold(x).includes(q)))
    .sort(compareConversations);
}

/** Empresas por su nombre, para abrir su perfil. También las que invité y aún no entran; la mía, de última. */
export function searchCompanies(d: BootstrapDTO, query: string): Company[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const list: Company[] = d.organizations.filter((o) => !o.personId).map((org) => ({ key: `org:${org.id}`, name: org.name, org, pending: false, people: 0 }));
  for (const w of d.workspaces) {
    const name = w.organizationIds.length < 2 && !w.community ? w.counterpartName : null;
    if (name && !list.some((x) => fold(x.name) === fold(name))) list.push({ key: `pending:${name.toLowerCase()}`, name, org: null, pending: true, people: 0 });
  }
  const rank = (x: Company) => (x.org?.myRole ? 2 : 0) + (fold(x.name).startsWith(q) ? 0 : 1);
  return list.filter((x) => fold(x.name).includes(q)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Todo junto: quien ya tiene su directo entre los chats encontrados sale una sola vez (en Chats). */
export function quickSearch(d: BootstrapDTO, query: string, names: Namer): QuickResults {
  const chats = searchChats(d, query, names);
  const inChats = chats.filter((c) => c.kind === 'direct').flatMap((c) => isSelfConv(d, c) ? [d.me.id] : c.memberIds.filter((m) => m !== d.me.id));
  return { companies: searchCompanies(d, query), people: searchPeople(d, query, inChats), groups: searchGroups(d, query, names), chats };
}
export const isEmptyResults = (r: QuickResults) => !r.companies.length && !r.people.length && !r.groups.length && !r.chats.length;

/**
 * Personas agrupadas por empresa para «Mensaje nuevo»: mi equipo primero, luego por nombre, al final terceros.
 * Yo voy primero en mi equipo («Tú», notas para ti) y salgo al buscar mi nombre o «tú», «yo», «notas».
 */
export function peopleByOrg(d: BootstrapDTO, query: string, exclude: Iterable<string> = []) {
  const q = fold(query.trim());
  const skip = new Set(exclude);
  const me = !skip.has(d.me.id) && (!q || matchesMe(d, q)) ? [mePerson(d)] : [];
  skip.add(d.me.id);
  const people = [...me, ...d.people.filter((p) => p.kind === 'human' && !skip.has(p.id))
    .filter((p) => !q || [p.name, p.title, p.area, orgOf(d, p.orgId)?.name].some((x) => !!x && fold(x).includes(q)))
    .sort(byName)];
  const groups = new Map<string, PersonDTO[]>();
  for (const p of people) {
    const k = p.orgId && orgOf(d, p.orgId) ? p.orgId : 'guests';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(p);
  }
  const mine = d.me.primaryOrgId;
  return [...groups.entries()].map(([orgId, list]) => ({ orgId, org: orgOf(d, orgId), isMine: orgId === mine, people: list }))
    .sort((a, b) => {
      if (a.isMine !== b.isMine) return a.isMine ? -1 : 1;
      if ((a.orgId === 'guests') !== (b.orgId === 'guests')) return a.orgId === 'guests' ? 1 : -1;
      return (a.org?.name ?? '').localeCompare(b.org?.name ?? '', undefined, { sensitivity: 'base' });
    });
}

/** Dónde puedo crear un asunto desde «＋ Crear»: grupos y chats donde escribo y no soy tercero, el más reciente primero. */
export const issueDestinations = (d: BootstrapDTO) =>
  d.conversations.filter((c) => c.canPost && !isThread(c) && !isGuestIn(d, c)).sort(compareConversations);

/** «Grupo · Empresa» (o el nombre del chat) para el selector «Grupo o chat». */
export function destinationLabel(d: BootstrapDTO, c: ConversationDTO, title: string) {
  const ws = wsOf(d, c);
  if (!ws) return title;
  return `${title} · ${companyOf(d, c) ?? ws.name}`;
}
