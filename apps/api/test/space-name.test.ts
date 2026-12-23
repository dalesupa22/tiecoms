/** Cada empresa ve el nombre de la otra en el espacio que comparten (docs/GRUPOS.md). */
import { describe, expect, it } from 'vitest';
import type { InvitationPreviewDTO, OversightDTO } from '@tiecoms/contracts';
import { invitationMail } from '../src/mail.ts';
import { spaceNameFor, spaceNameOpen, type SpaceRow } from '../src/modules/space-name.ts';
import { boot, call, mail, ok, run, signup } from './social-help.ts';

const row = (x: Partial<SpaceRow>): SpaceRow => ({ name: 'Universidad de los Andes', counterpart_name: 'Universidad de los Andes', is_org_home: false, owning_name: 'Xertify', ...x });

describe('la regla', () => {
  it('quien abrió la relación ve a la otra empresa, y la otra empresa ve a quien la abrió', () => {
    expect(spaceNameFor(row({}), true, ['Xertify'])).toBe('Universidad de los Andes');
    expect(spaceNameFor(row({}), false, ['Universidad de los Andes'])).toBe('Xertify');
    // La empresa se registró con otro nombre que el que escribieron al invitarla.
    expect(spaceNameFor(row({ name: 'Los Andes', counterpart_name: 'Los Andes' }), false, ['Universidad de los Andes'])).toBe('Xertify');
    // Un espacio viejo, sin el nombre de la otra empresa guardado: vale la mía, sin fijarse en tildes ni mayúsculas.
    expect(spaceNameFor(row({ name: 'Café Pacífico', counterpart_name: null }), false, ['CAFE PACIFICO'])).toBe('Xertify');
  });
  it('un nombre que no es de empresa se queda como está, y la casa de cada empresa también', () => {
    expect(spaceNameFor(row({ name: 'Proyecto Registro' }), false, ['Universidad de los Andes'])).toBe('Proyecto Registro');
    expect(spaceNameFor(row({ name: 'Xertify', counterpart_name: null, is_org_home: true }), false, ['Kiggu'])).toBe('Xertify');
  });
  it('en una invitación, donde aún no se sabe quién mira, van las dos', () => {
    expect(spaceNameOpen(row({}))).toBe('Xertify + Universidad de los Andes');
    expect(spaceNameOpen(row({ name: 'Proyecto Registro' }))).toBe('Proyecto Registro');
    expect(spaceNameOpen(row({ name: 'Xertify', counterpart_name: null, is_org_home: true }))).toBe('Xertify');
  });
});

describe('en el servidor', () => {
  it('cada lado recibe la otra empresa: al entrar, en la supervisión y en la invitación', async () => {
    const ana = await signup('Ana Nombres'), james = await signup('James Nombres'), other = `James Nombres SAS ${run}`, mine = `Ana Nombres SAS ${run}`;
    const made = await ok(ana, '/groups', { name: 'Finanzas', target: { kind: 'company', companyName: other }, memberIds: [] });
    const link = await ok(ana, `/workspaces/${made.workspaceId}/invitations`, { email: mail('James Nombres'), role: 'member', conversationIds: [made.conversationId], expiresInDays: 7, history: 'all' });
    expect(((await call(`/invitations/${link.token}`)).json as InvitationPreviewDTO).workspaceName).toBe(`${mine} + ${other}`);
    await ok(james, `/invitations/${link.token}/accept`, {});

    const space = async (who: typeof ana) => (await boot(who)).workspaces.find((w) => w.id === made.workspaceId)!;
    expect(await space(ana)).toMatchObject({ name: other, counterpartName: other });
    expect(await space(james)).toMatchObject({ name: mine, counterpartName: null });

    const seen = async (who: typeof ana) => (await ok<OversightDTO>(who, `/organizations/${who.orgId}/oversight`)).groups.find((g) => g.conversationId === made.conversationId)!.workspaceName;
    expect(await seen(ana)).toBe(other);
    expect(await seen(james)).toBe(mine);

    // James invita a su propia gente con grupos de ese espacio: a esa persona le habla de la otra empresa.
    const inv = await ok(james, `/organizations/${james.orgId}/invitations`, { email: `colega.nombres.${run}@example.com`, role: 'member', conversationIds: [made.conversationId] });
    expect(((await call(`/invitations/${inv.token}`)).json as InvitationPreviewDTO)).toMatchObject({ kind: 'org', workspaceName: mine, orgName: other });
  });
  it('el correo de invitación nombra a las dos', () => {
    const m = invitationMail({ lang: 'es', to: 'james@example.com', inviterName: 'Ana', inviterEmail: 'ana@example.com', kind: 'workspace', targetName: spaceNameOpen(row({})), url: 'https://example.com/invite/x', expiresAt: new Date('2027-01-01') });
    expect(m.subject).toBe('Ana te invitó a Xertify + Universidad de los Andes en chaggu');
  });
});
