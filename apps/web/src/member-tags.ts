import { MEMBER_TAG_MAX, cleanMemberTag, type BootstrapDTO, type ConversationDTO, type OrganizationDTO, type PersonDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';

/**
 * Rol de cada persona en un grupo, con sus propias palabras («Líder de proyecto», «Cuentas por pagar»), como la etiqueta de
 * miembro de WhatsApp. Lo ven todos los del grupo. No da permisos: para eso está el administrador.
 *
 * Llega con la conversación (`memberTags`). Si el servidor no lo manda, la app no muestra nada de esto.
 */
export const TAG_MAX = MEMBER_TAG_MAX;
export const memberTags = (c: ConversationDTO | null | undefined) => c?.memberTags;
export const memberTag = (c: ConversationDTO | null | undefined, userId: string) => memberTags(c)?.[userId] ?? null;
/** El propio siempre; el de los demás, quien administra el grupo. */
export const canTag = (c: ConversationDTO | null | undefined, userId: string, me: string) => !!c && c.kind !== 'direct' && !!memberTags(c) && (userId === me || !!c.canManage);
/** Lo mismo que guarda el servidor: una línea, sin caracteres invisibles y a lo sumo TAG_MAX letras. */
export const cleanTag = (x: string) => cleanMemberTag(x) ?? '';
export const saveMemberTag = (conversationId: string, userId: string, tag: string | null) => client.setMemberTag(conversationId, userId, cleanMemberTag(tag));

// ---------- La lista de participantes ----------
const fold = (x: string | null | undefined) => (x ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export interface MemberGroup { org: OrganizationDTO | null; people: PersonDTO[] }
/**
 * Participantes por empresa: la mía primero y las demás por nombre. En cada una yo de primero, luego quienes administran
 * y después por nombre; los bots al final. `query` busca en nombre, rol, cargo y empresa.
 */
export function groupMembers(d: BootstrapDTO, c: ConversationDTO, query = ''): MemberGroup[] {
  const people = new Map(d.people.map((p) => [p.id, p])), orgs = new Map(d.organizations.map((o) => [o.id, o]));
  const words = fold(query).split(/\s+/).filter(Boolean);
  const byOrg = new Map<string, MemberGroup>();
  for (const id of c.memberIds) {
    const p = people.get(id);
    if (!p) continue;
    const org = (p.orgId && orgs.get(p.orgId)) || null;
    const text = fold([p.name, memberTag(c, id), p.title, p.area, org?.name, p.company].filter(Boolean).join(' '));
    if (!words.every((w) => text.includes(w))) continue;
    const key = org?.id ?? '';
    const g = byOrg.get(key) ?? { org, people: [] };
    g.people.push(p); byOrg.set(key, g);
  }
  const rank = (p: PersonDTO) => (p.id === d.me.id ? 0 : p.kind === 'agent' ? 3 : c.adminIds?.includes(p.id) ? 1 : 2);
  const mine = d.me.primaryOrgId;
  return [...byOrg.values()]
    .map((g) => ({ ...g, people: g.people.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)) }))
    .sort((a, b) => Number(b.org?.id === mine) - Number(a.org?.id === mine) || Number(!a.org) - Number(!b.org) || (a.org?.name ?? '').localeCompare(b.org?.name ?? ''));
}
