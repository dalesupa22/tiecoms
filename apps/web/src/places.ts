import type { BootstrapDTO, ConversationDTO, OrganizationDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { companiesIn, companiesShort, shortCompany, type Company } from './companies.ts';
import { companyUnder } from './home-order.ts';
import { conversationTitle, orgById } from './ui.tsx';

/** ¿Dónde va un espacio? Tu organización, Comunidades, Relaciones (con la otra empresa o pendiente) o Invitado en. */
export function placeWorkspace(d: BootstrapDTO, w: WorkspaceDTO): { section: 'org' | 'community' | 'relations' | 'guest'; companyKey: string; org: OrganizationDTO | null; name: string; pending: boolean } {
  if (w.community) return { section: 'community', companyKey: `community:${w.id}`, org: null, name: w.name, pending: false };
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  if (w.myRole === 'guest') {
    const host = orgById(d, w.owningOrgId);
    return { section: 'guest', companyKey: `guest:${w.owningOrgId}`, org: host, name: host?.name ?? w.name, pending: false };
  }
  const other = w.organizationIds.find((id) => !mine.has(id));
  if (other) {
    const org = orgById(d, other);
    return { section: 'relations', companyKey: `org:${other}`, org, name: org?.name ?? w.name, pending: false };
  }
  if (w.counterpartName) {
    return { section: 'relations', companyKey: `pending:${w.counterpartName.toLowerCase()}`, org: null, name: w.counterpartName, pending: true };
  }
  const own = orgById(d, w.owningOrgId);
  return { section: 'org', companyKey: `org:${w.owningOrgId}`, org: own, name: own?.name ?? w.name, pending: false };
}

/** Lo que una lista mezclada escribe de cada grupo: su nombre, de qué empresa es y en qué espacio vive. */
export interface GroupCard {
  label: string; org: OrganizationDTO | null; company: string; pending: boolean; own: boolean; ws: WorkspaceDTO;
  /** Las empresas de fuera que están en el grupo, la de la relación primero. Vacío: solo hay gente mía. */
  others: Company[];
  /** Canal propio de una relación: habla de la otra empresa, pero ella no lo ve. */
  inside: boolean;
}

/**
 * La ficha de cada grupo, en una sola pasada. Si dos grupos de la misma empresa se llaman igual (dos «General»), el
 * nombre lleva delante el espacio de donde viene.
 */
export function groupCards(d: BootstrapDTO): Map<string, GroupCard> {
  const places = new Map(d.workspaces.map((w) => [w.id, { w, at: placeWorkspace(d, w) }]));
  const visible = new Set(d.conversations.map((c) => c.id));
  const count = new Map<string, number>();
  const found: { c: ConversationDTO; title: string; key: string; w: WorkspaceDTO; at: ReturnType<typeof placeWorkspace> }[] = [];
  for (const c of d.conversations) {
    const place = c.workspaceId && c.deriveKind !== 'side' ? places.get(c.workspaceId) : undefined;
    if (!place) continue;
    const title = conversationTitle(d, c), key = `${place.at.companyKey}|${title.toLowerCase()}`;
    if (!(c.parentId && visible.has(c.parentId))) count.set(key, (count.get(key) ?? 0) + 1);
    found.push({ c, title, key, ...place });
  }
  return new Map(found.map(({ c, title, key, w, at }) => [c.id, {
    label: (count.get(key) ?? 0) > 1 && !w.isOrgHome ? `${w.name} · ${title}` : title,
    org: at.org, company: at.name, pending: at.pending, own: at.section === 'org', ws: w, others: companiesIn(d, c), inside: c.kind === 'internal' && at.section !== 'org',
  }]));
}

/** La clave de la empresa del espacio donde vive el grupo: la otra parte de la relación, o la mía si es de mi casa. */
export const keyOf = (card: GroupCard) => (card.org ? `org:${card.org.id}` : `pending:${card.company.toLowerCase()}`);

/**
 * Lo que dice con quién es un chat, junto a su mensaje. `parts`: cada empresa con su color; sin ellas, un texto neutro.
 * `plus`: además de la empresa cuyo nombre ya está arriba. `only`: solo lo ve mi gente, y `text` es mi empresa. `key`: de
 * quién habla un grupo interno, que se nombra pero no está adentro.
 */
export interface WithWho { text: string; title: string; parts: Company[]; more: number; inside: boolean; community?: { id: string; color: string | null }; plus?: boolean; only?: boolean; key?: string }
const listOf = (list: readonly Company[]) => ({ text: companiesShort(list), title: list.map((x) => x.name).join(', '), parts: list.length > 2 ? list.slice(0, 1) : [...list], more: list.length > 2 ? list.length - 1 : 0, inside: false });
/**
 * No se repite lo que el nombre ya trae («Los Andes - Finanzas»); en una comunidad manda la comunidad. `within`: la fila
 * va en la tarjeta o en el perfil de esa empresa, así que solo se dice quién más está.
 */
export function withWho(others: readonly Company[], title: string, card?: GroupCard, within?: string): WithWho | null {
  if (within !== undefined) {
    if (card?.ws.community || card?.inside) return null;
    const rest = others.filter((x) => x.key !== within);
    return rest.length ? { ...listOf(rest), plus: rest.length < others.length } : null;
  }
  const once = (name: string) => companyUnder(name, title) && companyUnder(shortCompany(name), title);
  if (card?.ws.community) return once(card.company) ? { text: card.company, title: card.company, parts: [], more: 0, inside: false, community: { id: card.ws.id, color: card.ws.community.color } } : null;
  if (card?.inside) return { text: shortCompany(card.company), title: card.company, parts: [], more: 0, inside: true, key: keyOf(card) };
  if (!others.length || (others.length === 1 && !once(others[0]!.name))) return null;
  return listOf(others);
}
