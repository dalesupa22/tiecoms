import { describe, expect, it } from 'vitest';
import { companySetups } from './company-setup.ts';

// Xertify (host) invitó a Danna, de Acme, al grupo «Piloto». Danna quedó como admin del espacio.
const base = () => ({
  me: { id: 'danna', primaryOrgId: 'acme' },
  organizations: [
    { id: 'acme', name: 'Acme', myRole: 'owner' },
    { id: 'xer', name: 'Xertify' },
  ],
  people: [
    { id: 'danna', orgId: 'acme', kind: 'human' },
    { id: 'cesar', orgId: 'xer', kind: 'human' },
    { id: 'ana', orgId: 'acme', kind: 'human' },
  ],
  workspaces: [
    { id: 'rel', name: 'Acme', owningOrgId: 'xer', organizationIds: ['xer', 'acme'], memberIds: ['cesar', 'danna'], myRole: 'admin', createdAt: '2026-12-01T00:00:00Z' },
  ],
  conversations: [
    { id: 'piloto', workspaceId: 'rel', kind: 'group', memberIds: ['cesar', 'danna'], createdBy: 'cesar' },
  ],
}) as any;

describe('companySetups (CH102)', () => {
  it('guides the invited company with three pending steps and the group it came through', () => {
    const [s, ...rest] = companySetups(base());
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ workspaceId: 'rel', orgId: 'acme', orgName: 'Acme', hostName: 'Xertify', conversationId: 'piloto', canRename: true, doneCount: 0 });
    expect(s!.steps.map((x) => x.key)).toEqual(['team', 'group', 'company']);
  });

  it('never shows for the company that opened the relation, for org homes or for guests', () => {
    const d = base();
    d.me = { id: 'cesar', primaryOrgId: 'xer' };
    d.organizations = [{ id: 'xer', name: 'Xertify', myRole: 'owner' }, { id: 'acme', name: 'Acme' }];
    expect(companySetups(d)).toEqual([]);
    const g = base(); g.workspaces[0].myRole = 'guest';
    expect(companySetups(g)).toEqual([]);
    const h = base(); h.workspaces[0].isOrgHome = true;
    expect(companySetups(h)).toEqual([]);
  });

  it('marks each step from what already happened and disappears when all are done', () => {
    const d = base();
    d.workspaces[0].memberIds.push('ana'); // llegó alguien de mi equipo
    d.conversations.push({ id: 'g2', workspaceId: 'rel', kind: 'group', memberIds: ['danna'], createdBy: 'danna' });
    let s = companySetups(d)[0]!;
    expect(s.steps.filter((x) => x.done).map((x) => x.key)).toEqual(['team', 'group']);
    d.workspaces.push({ id: 'rel2', name: 'Beta', owningOrgId: 'acme', organizationIds: ['acme'], counterpartName: 'Beta', memberIds: ['danna'], myRole: 'lead', createdAt: '2026-12-02T00:00:00Z' });
    expect(companySetups(d)).toEqual([]);
    s = companySetups(base())[0]!;
    expect(s.doneCount).toBe(0);
  });

  it('a group created by the host company does not count as mine; renaming needs org admin', () => {
    const d = base();
    d.organizations[0].myRole = 'member';
    const s = companySetups(d)[0]!;
    expect(s.steps.find((x) => x.key === 'group')!.done).toBe(false);
    expect(s.canRename).toBe(false);
  });
});
