import type { BootstrapDTO, ConversationDTO, OrganizationDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { activityOf, compareConversations, pendingOf } from './home-order.ts';
import type { InboxRow } from './inbox.ts';
import { placeWorkspace } from './places.ts';

// ---------- Árbol de Grupos (mismas reglas en web, iOS y Android: docs/GRUPOS.md) ----------
/** Una empresa con sus grupos. `first`: el espacio donde se crea un grupo nuevo con ella. */
export interface TreeCompany { key: string; org: OrganizationDTO | null; name: string; pending: boolean; first: WorkspaceDTO; rows: InboxRow[] }
export interface TreeSection { key: string; kind: 'org' | 'relations' | 'guest'; org: OrganizationDTO | null; companies: TreeCompany[] }
type Photo = (r: InboxRow) => ConversationDTO;

/** Las empresas siguen el orden de la bandeja: con algo fijado arriba, luego menciones, no leídos y actividad. */
function rankOf(rows: InboxRow[], photo: Photo) {
  const list = rows.map(photo);
  return {
    pinned: list.some((c) => !!c.pinnedAt), mention: list.some((c) => (c.unreadMentions ?? 0) > 0),
    unread: list.reduce((n, c) => n + pendingOf(c), 0), activity: list.reduce((m, c) => (activityOf(c) > m ? activityOf(c) : m), ''),
  };
}
function byRank(a: ReturnType<typeof rankOf>, b: ReturnType<typeof rankOf>) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.mention !== b.mention) return a.mention ? -1 : 1;
  return b.unread - a.unread || b.activity.localeCompare(a.activity);
}

/**
 * Las mismas filas de la bandeja, por secciones: Tu organización (una por empresa mía), Relaciones e Invitado en.
 * Nunca hay cabecera de espacio: los grupos de todos los espacios de una empresa van juntos. Los sidechats no cuelgan
 * aquí (van en DMs). `photo` es con qué se ordena, para que el chat abierto no cambie de lugar mientras lo lees.
 */
export function groupTree(d: BootstrapDTO, rows: readonly InboxRow[], photo: Photo = (r) => r.sum, unreadOnly = false): TreeSection[] {
  const inWs = new Map<string, InboxRow[]>();
  for (const r of rows) {
    if (r.place !== 'groups' || r.wa || !r.c.workspaceId) continue;
    const list = inWs.get(r.c.workspaceId);
    if (list) list.push(r); else inWs.set(r.c.workspaceId, [r]);
  }
  const companies = new Map<string, TreeCompany & { section: TreeSection['kind'] }>();
  const withGroups = new Set<string>();
  for (const w of d.workspaces) {
    const all = inWs.get(w.id) ?? [], at = placeWorkspace(d, w);
    if (all.length) withGroups.add(at.companyKey);
    const shown = unreadOnly ? all.filter((r) => pendingOf(photo(r)) > 0) : all;
    // Un espacio sin grupos (archivado o vacío) no aparece, salvo la relación que aún espera a la otra empresa.
    if (!shown.length && (unreadOnly || !w.counterpartName)) continue;
    const c = companies.get(at.companyKey);
    if (c) { c.rows.push(...shown); if (w.isOrgHome) c.first = w; }
    else companies.set(at.companyKey, { key: at.companyKey, org: at.org, name: at.name, pending: at.pending, first: w, rows: [...shown], section: at.section });
  }
  const list = [...companies.values()];
  for (const c of list) c.rows.sort((a, b) => compareConversations(photo(a), photo(b)));
  const ranks = new Map(list.map((c) => [c, rankOf(c.rows, photo)]));
  const sorted = (xs: typeof list) => xs.sort((a, b) => byRank(ranks.get(a)!, ranks.get(b)!) || a.key.localeCompare(b.key));
  // Mi empresa principal siempre primero (como en iOS y Android); las demás, las que tienen grupos antes que las vacías.
  // Sin depender del filtro, para que las secciones no salten de lugar.
  const myOrgs = d.organizations.filter((o) => o.myRole).map((o, i) => ({ o, i }))
    .sort((a, b) => Number(b.o.id === d.me.primaryOrgId) - Number(a.o.id === d.me.primaryOrgId) || Number(withGroups.has(`org:${b.o.id}`)) - Number(withGroups.has(`org:${a.o.id}`)) || a.i - b.i)
    .map((x) => x.o);
  const sections: TreeSection[] = myOrgs.map((o) => ({ key: `org:${o.id}`, kind: 'org', org: o, companies: list.filter((c) => c.section === 'org' && c.key === `org:${o.id}`) }));
  sections.push({ key: 'relations', kind: 'relations', org: null, companies: sorted(list.filter((c) => c.section === 'relations')) });
  const guest = sorted(list.filter((c) => c.section === 'guest'));
  if (guest.length) sections.push({ key: 'guest', kind: 'guest', org: null, companies: guest });
  return sections;
}
