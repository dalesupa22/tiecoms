/**
 * Guía «Configura tu empresa» (CH102, viralidad entre empresas). Reglas puras, sin React ni cliente, para
 * probarlas y replicarlas igual en iOS y Android (docs/VIRALIDAD-EMPRESAS.md).
 *
 * Cuando la empresa A invita a alguien de la empresa B a un grupo, esa persona entra como la primera de B
 * en la relación y el API la deja como coadministradora del espacio. Desde ahí B debe poder, sin pedirle
 * nada a A: sumar a su equipo, armar más grupos con A y llevar Chaggu a otra empresa (el bucle viral).
 * La guía sale para cada relación que **otra** empresa abrió con la mía, mientras falte algún paso, y
 * cada paso se marca solo con lo que ya está en el bootstrap.
 */
import type { BootstrapDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { myOrgIn } from './add-invite.ts';

export type SetupStepKey = 'team' | 'group' | 'company';

export interface CompanySetup {
  workspaceId: string;
  /** Mi empresa dentro de la relación. */
  orgId: string;
  orgName: string;
  /** La empresa que me invitó (la dueña del espacio). */
  hostOrgId: string;
  hostName: string;
  /** El grupo por donde entré (el más antiguo de la relación donde estoy), para invitar a mi gente ahí. */
  conversationId: string | null;
  /** Puedo renombrar mi empresa (owner/admin de la empresa). */
  canRename: boolean;
  steps: { key: SetupStepKey; done: boolean }[];
  doneCount: number;
}

const isRelation = (w: WorkspaceDTO) => !w.isOrgHome && !w.community && w.myRole !== 'guest';

export function companySetups(d: BootstrapDTO): CompanySetup[] {
  const mine = new Set(d.organizations.filter((o) => o.myRole).map((o) => o.id));
  const peopleOrg = new Map(d.people.map((p) => [p.id, p.guest ? null : p.orgId] as const));
  peopleOrg.set(d.me.id, null); // se resuelve por espacio: mi empresa es la de la relación
  const out: CompanySetup[] = [];
  for (const w of d.workspaces) {
    if (!isRelation(w) || mine.has(w.owningOrgId)) continue; // solo relaciones que abrió otra empresa
    const orgId = myOrgIn(d, w);
    if (!orgId) continue;
    const org = d.organizations.find((o) => o.id === orgId);
    if (org?.personId) continue; // Entró a su nombre: no hay empresa que configurar.
    const host = d.organizations.find((o) => o.id === w.owningOrgId);
    const orgOf = (id: string | undefined) => (id === d.me.id ? orgId : id ? peopleOrg.get(id) ?? null : null);
    // 1. Mi equipo: alguien más de mi empresa ya está en la relación.
    const team = w.memberIds.some((id) => id !== d.me.id && peopleOrg.get(id) === orgId);
    // 2. Un grupo que armó alguien de mi empresa en esta relación.
    const convs = d.conversations.filter((c) => c.workspaceId === w.id && (c.kind === 'group' || c.kind === 'internal'));
    const group = convs.some((c) => orgOf(c.createdBy) === orgId);
    // 3. Otra empresa: mi empresa ya abrió una relación propia (con alguien más).
    const company = d.workspaces.some((x) => x.owningOrgId === orgId && !x.isOrgHome && !x.community
      && (x.counterpartName || x.organizationIds.some((id) => id !== orgId)));
    const steps = [{ key: 'team' as const, done: team }, { key: 'group' as const, done: group }, { key: 'company' as const, done: company }];
    const doneCount = steps.filter((s) => s.done).length;
    if (doneCount === steps.length) continue;
    const entry = convs.find((c) => c.kind === 'group' && c.memberIds.includes(d.me.id));
    out.push({
      workspaceId: w.id, orgId, orgName: org?.name ?? '', hostOrgId: w.owningOrgId, hostName: host?.name ?? w.name,
      conversationId: entry?.id ?? null, canRename: org?.myRole === 'owner' || org?.myRole === 'admin',
      steps, doneCount,
    });
  }
  return out;
}

/** La guía de una relación concreta (para la tarjeta dentro del grupo). */
export const setupFor = (d: BootstrapDTO, workspaceId: string | null | undefined) =>
  workspaceId ? companySetups(d).find((s) => s.workspaceId === workspaceId) ?? null : null;

/** Ocultar la guía de una relación en este dispositivo («Ahora no»). */
const KEY = 'chaggu.setup.hidden';
export function hiddenSetups(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]); } catch { return new Set(); }
}
export function hideSetup(workspaceId: string) {
  try { localStorage.setItem(KEY, JSON.stringify([...hiddenSetups(), workspaceId].slice(-50))); } catch { /* sin almacenamiento */ }
}
