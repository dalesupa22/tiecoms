/**
 * CH102 Administrar la empresa: roles (owner > admin > member), desactivar/reactivar, invitaciones pendientes,
 * perfil público y lista de espera de agentes. Necesita el API (API_URL) y su worker corriendo.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const mail = (name: string) => `${name.toLowerCase()}.admin.${run}@example.com`;
const device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'ios' });
async function signup(name: string, orgInviteToken?: string) {
  const r = await call('/auth/signup', { body: { name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name), password: 'clave-segura-123', device: device() } });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken as string, id: r.json.user.id as string, orgId: r.json.user.primaryOrgId as string };
}
async function colleague(of: { token: string; orgId: string }, name: string, role: 'member' | 'admin' = 'member') {
  const inv = await call(`/organizations/${of.orgId}/invitations`, { token: of.token, body: { email: mail(name), role } });
  expect(inv.status).toBe(200);
  return signup(name, inv.json.token);
}
const setRole = (by: { token: string }, orgId: string, userId: string, role: string) =>
  call(`/organizations/${orgId}/members/${userId}/role`, { method: 'PUT', token: by.token, body: { role } });

describe('administrar la empresa', () => {
  let owner: Awaited<ReturnType<typeof signup>>, admin: typeof owner, member: typeof owner, member2: typeof owner, other: typeof owner;
  beforeAll(async () => {
    owner = await signup('Dora');
    admin = await colleague(owner, 'Abel', 'admin');
    member = await colleague(owner, 'Mila');
    member2 = await colleague(owner, 'Nico');
    other = await signup('Otto');
  });

  it('cualquier miembro ve la empresa; solo quien administra ve invitaciones y última conexión', async () => {
    const asMember = await call(`/organizations/${owner.orgId}/admin`, { token: member.token });
    expect(asMember.status).toBe(200);
    expect(asMember.json.myRole).toBe('member');
    expect(asMember.json.members.map((m: any) => m.userId)).toEqual(expect.arrayContaining([owner.id, admin.id, member.id]));
    expect(asMember.json.invitations).toEqual([]);
    const asAdmin = await call(`/organizations/${owner.orgId}/admin`, { token: admin.token });
    expect(asAdmin.json.myRole).toBe('admin');
    expect((await call(`/organizations/${owner.orgId}/admin`, { token: other.token })).status).toBe(404);
  });

  it('invitaciones pendientes: se listan, el reenvío respeta la espera y se cancelan', async () => {
    const inv = await call(`/organizations/${owner.orgId}/invitations`, { token: admin.token, body: { email: mail('Pia'), role: 'member' } });
    expect(inv.status).toBe(200);
    let list = (await call(`/organizations/${owner.orgId}/admin`, { token: admin.token })).json.invitations;
    const row = list.find((i: any) => i.email === mail('Pia'));
    expect(row).toBeTruthy();
    // Recién enviada: el reenvío pide esperar (o, si el correo no salió, entrega un enlace nuevo con el mismo id).
    const again = await call(`/organizations/${owner.orgId}/invitations/${row.id}/resend`, { token: admin.token, body: {} });
    expect([200, 429]).toContain(again.status);
    expect((await call(`/organizations/${owner.orgId}/invitations/${row.id}`, { method: 'DELETE', token: member.token })).status).toBe(403);
    expect((await call(`/organizations/${owner.orgId}/invitations/${row.id}`, { method: 'DELETE', token: admin.token })).status).toBe(200);
    list = (await call(`/organizations/${owner.orgId}/admin`, { token: admin.token })).json.invitations;
    expect(list.some((i: any) => i.email === mail('Pia'))).toBe(false);
  });

  it('roles: el member no cambia nada; el admin no toca dueños ni nombra dueños; nunca queda sin dueño', async () => {
    expect((await setRole(member, owner.orgId, member2.id, 'admin')).status).toBe(403);
    expect((await setRole(admin, owner.orgId, member.id, 'owner')).status).toBe(403);
    expect((await setRole(admin, owner.orgId, owner.id, 'member')).status).toBe(403);
    expect((await setRole(admin, owner.orgId, member.id, 'admin')).status).toBe(200);
    expect((await setRole(admin, owner.orgId, member.id, 'member')).status).toBe(200);
    expect((await setRole(owner, owner.orgId, owner.id, 'admin')).status).toBe(409);
    expect((await setRole(owner, owner.orgId, admin.id, 'owner')).status).toBe(200);
    expect((await setRole(owner, owner.orgId, owner.id, 'admin')).status).toBe(200);
    // Se devuelve todo como estaba.
    expect((await setRole(admin, owner.orgId, owner.id, 'owner')).status).toBe(200);
    expect((await setRole(owner, owner.orgId, admin.id, 'admin')).status).toBe(200);
    expect((await setRole(other, owner.orgId, member.id, 'admin')).status).toBe(404);
  });

  it('desactivar: no entra ni con su sesión ni con su clave; al reactivar vuelve a entrar', async () => {
    expect((await call(`/organizations/${owner.orgId}/members/${owner.id}/suspend`, { token: admin.token, body: {} })).status).toBe(403);
    expect((await call(`/organizations/${owner.orgId}/members/${member2.id}/suspend`, { token: member.token, body: {} })).status).toBe(403);
    const s = await call(`/organizations/${owner.orgId}/members/${member2.id}/suspend`, { token: admin.token, body: { reason: 'salió de la empresa' } });
    expect(s.status).toBe(200);
    expect((await call('/bootstrap', { token: member2.token })).status).toBe(401);
    expect((await call('/auth/login', { body: { email: mail('Nico'), password: 'clave-segura-123', device: device() } })).status).not.toBe(200);
    const view = (await call(`/organizations/${owner.orgId}/admin`, { token: admin.token })).json.members.find((m: any) => m.userId === member2.id);
    expect(view.status).toBe('suspended');
    expect((await call(`/organizations/${owner.orgId}/members/${member2.id}/reactivate`, { token: admin.token, body: {} })).status).toBe(200);
    expect((await call('/auth/login', { body: { email: mail('Nico'), password: 'clave-segura-123', device: device() } })).status).toBe(200);
  });

  it('perfil público: solo quien administra lo edita y se ve en el bootstrap', async () => {
    const body = { tagline: 'Hacemos cosas', website: 'dora.example.com', description: 'Una empresa de prueba', industry: 'Software', city: 'Bogotá', size: '11–50 personas',
      color: '#2457d6', offers: [{ icon: '🎓', name: 'Certificados', desc: 'Verificables' }] };
    expect((await call(`/organizations/${owner.orgId}/profile`, { method: 'PUT', token: member.token, body })).status).toBe(403);
    const r = await call(`/organizations/${owner.orgId}/profile`, { method: 'PUT', token: admin.token, body });
    expect(r.status).toBe(200);
    expect(r.json.website).toBe('https://dora.example.com');
    expect(r.json.offers).toHaveLength(1);
    expect(r.json.color).toBe('#2457d6');
    const bad = await call(`/organizations/${owner.orgId}/profile`, { method: 'PUT', token: admin.token, body: { website: 'javascript:alert(1)' } });
    expect(bad.status).toBe(400);
    const boot = await call('/bootstrap', { token: member.token });
    expect(boot.json.organizations.find((o: any) => o.id === owner.orgId)).toHaveProperty('logoUrl', null);
  });

  it('lista de espera de los agentes de grupo', async () => {
    expect((await call('/agents/waitlist', { token: member.token, body: { agent: 'nope-agent' } })).status).toBe(404);
    const j = await call('/agents/waitlist', { token: member.token, body: { agent: 'task-hunter', join: true } });
    expect(j.status).toBe(200);
    expect(j.json.waitlist).toBeGreaterThanOrEqual(1);
    expect((await call('/agents/waitlist', { token: member.token, body: { agent: 'task-hunter', join: false } })).status).toBe(200);
  });
});
