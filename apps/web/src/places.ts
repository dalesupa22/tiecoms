import type { BootstrapDTO, ConversationDTO, OrganizationDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { companyUnder } from './home-order.ts';
import { conversationTitle, orgById } from './ui.tsx';

/** ¿Dónde va un espacio? Tu organización, Relaciones (con la otra empresa o pendiente) o Invitado en. */
export function placeWorkspace(d: BootstrapDTO, w: WorkspaceDTO): { section: 'org' | 'relations' | 'guest'; companyKey: string; org: OrganizationDTO | null; name: string; pending: boolean } {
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
export interface GroupCard { label: string; org: OrganizationDTO | null; company: string; pending: boolean; own: boolean; ws: WorkspaceDTO }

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
    org: at.org, company: at.name, pending: at.pending, own: at.section === 'org', ws: w,
  }]));
}
/** La empresa que va al lado del nombre: no se repite si el nombre ya la trae, ni en los grupos de mi propia empresa (el logo ya lo dice). */
export const companyBeside = (card: GroupCard) => (card.own ? null : companyUnder(card.company, card.label));
