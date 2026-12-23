/** El perfil de una empresa se abre al tocar su nombre: lo ve quien ya la tiene en la app, y nadie más (docs/GRUPOS.md). */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { OrgProfileDTO } from '@tiecoms/contracts';
import { boot, colleague, fails, mail, ok, run, signup, type Actor } from './social-help.ts';

const profile = (who: Actor, orgId: string) => ok<OrgProfileDTO>(who, `/organizations/${orgId}/profile`);
const hidden = async (who: Actor, orgId: string) => expect((await fails(who, 404, `/organizations/${orgId}/profile`)).error.code).toBe('not_found');
/** Un espacio de Ana con otra empresa y una persona de allá adentro. */
async function relation(ana: Actor, company: string, person: Actor, role: 'member' | 'guest' = 'member') {
  const g = await ok(ana, '/groups', { name: `Grupo ${company}`, target: { kind: 'company', companyName: `${company} ${run}` }, memberIds: [] });
  await join(ana, g.workspaceId, g.conversationId, person, role);
  return g as { workspaceId: string; conversationId: string };
}
async function join(by: Actor, workspaceId: string, conversationId: string, person: Actor, role: 'member' | 'guest') {
  const inv = await ok(by, `/workspaces/${workspaceId}/invitations`, { email: mail(person.name), role, conversationIds: [conversationId], expiresInDays: 7, history: 'all' });
  await ok(person, `/invitations/${inv.token}/accept`, {});
}

describe('el perfil de una empresa', () => {
  it('lo ven su gente y las empresas con las que comparte algo; quien no la conoce, ni sabe que existe', async () => {
    const [ana, james, camila, otro] = [await signup('Ana Perfil'), await signup('James Perfil'), await signup('Camila Perfil'), await signup('Otro Perfil')], beto = await colleague(ana, 'Beto Perfil');
    await ok(james, `/organizations/${james.orgId}/profile`, { tagline: 'Educación desde 1653', website: 'example.com', founded: 1653, city: 'Bogotá', offers: [{ icon: '🎓', name: 'Posgrados', desc: 'Doce', tag: null }] }, 'PUT');
    await hidden(ana, james.orgId);

    const g = await relation(ana, 'James', james);
    const seen = await profile(ana, james.orgId);
    expect(seen).toMatchObject({ id: james.orgId, tagline: 'Educación desde 1653', founded: 1653, city: 'Bogotá', offers: [{ icon: '🎓', name: 'Posgrados', desc: 'Doce', tag: null }] });
    // Lo que es de quien administra no sale aquí.
    expect(Object.keys(seen)).not.toEqual(expect.arrayContaining(['members']));
    expect(JSON.stringify(seen)).not.toMatch(/@example\.com/);
    expect((await profile(james, james.orgId)).tagline).toBe('Educación desde 1653');
    expect((await profile(james, ana.orgId)).id).toBe(ana.orgId);

    // Un grupo de tres: Camila entra como invitada y las tres empresas se ven entre sí.
    await join(ana, g.workspaceId, g.conversationId, camila, 'guest');
    for (const id of [ana.orgId, james.orgId]) expect((await profile(camila, id)).id).toBe(id);

    // Es la misma lista que trae el arranque, ni una más ni una menos.
    for (const who of [ana, beto, james, camila, otro]) {
      const listed = new Set((await boot(who)).organizations.map((o) => o.id));
      for (const id of [ana.orgId, james.orgId, camila.orgId, otro.orgId]) {
        if (listed.has(id)) expect((await profile(who, id)).id).toBe(id);
        else await hidden(who, id);
      }
    }
    await hidden(otro, james.orgId); await hidden(ana, randomUUID());

    // Al salir del único grupo que tenían, deja de verse.
    await ok(ana, `/conversations/${g.conversationId}/members/${camila.id}`, undefined, 'DELETE');
    const still = new Set((await boot(camila)).organizations.map((o) => o.id));
    for (const id of [ana.orgId, james.orgId]) if (still.has(id)) expect((await profile(camila, id)).id).toBe(id); else await hidden(camila, id);
  });
});
