/**
 * CH102 Seguridad: quien administra la empresa cierra la sesión de una persona de su empresa en todos sus
 * dispositivos. Solo hacia abajo (owner > admin > member), nunca a sí mismo ni a otra empresa.
 * Necesita el API (API_URL) y su worker corriendo.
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
const mail = (name: string) => `${name.toLowerCase()}.signout.${run}@example.com`;
async function signup(name: string, orgInviteToken?: string) {
  const r = await call('/auth/signup', { body: {
    name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name),
    password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'ios' },
  } });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken as string, refresh: r.json.refreshToken as string, id: r.json.user.id as string, orgId: r.json.user.primaryOrgId as string };
}
async function colleague(of: { token: string; orgId: string }, name: string, role: 'member' | 'admin' = 'member') {
  const inv = await call(`/organizations/${of.orgId}/invitations`, { token: of.token, body: { email: mail(name), role } });
  expect(inv.status).toBe(200);
  return signup(name, inv.json.token);
}
const signOut = (by: { token: string }, orgId: string, userId: string, reason?: string) =>
  call(`/organizations/${orgId}/members/${userId}/sign-out`, { token: by.token, body: { reason: reason ?? null } });

describe('cerrar la sesión de alguien de la empresa', () => {
  let owner: Awaited<ReturnType<typeof signup>>, admin: typeof owner, member: typeof owner, other: typeof owner;
  beforeAll(async () => {
    owner = await signup('Olga');
    admin = await colleague(owner, 'Adan', 'admin');
    member = await colleague(owner, 'Mario');
    other = await signup('Ofelia');
  });

  it('un miembro no puede cerrar la sesión de nadie', async () => {
    expect((await signOut(member, owner.orgId, admin.id)).status).toBe(403);
  });
  it('un admin no puede con el owner ni con otro admin, ni consigo mismo', async () => {
    expect((await signOut(admin, owner.orgId, owner.id)).status).toBe(403);
    expect((await signOut(admin, owner.orgId, admin.id)).status).toBe(400);
  });
  it('otra empresa no puede tocar a la gente de esta', async () => {
    expect((await signOut(other, owner.orgId, member.id)).status).toBe(404);
    expect((await signOut(other, other.orgId, member.id)).status).toBe(404);
  });
  it('el admin saca a un miembro: su acceso y su refresh dejan de servir de inmediato', async () => {
    expect((await call('/bootstrap', { token: member.token })).status).toBe(200);
    const r = await signOut(admin, owner.orgId, member.id, 'incumplimiento de políticas');
    expect(r.status).toBe(200);
    expect(r.json.sessions).toBeGreaterThanOrEqual(1);
    expect((await call('/bootstrap', { token: member.token })).status).toBe(401);
    expect((await call('/auth/refresh', { body: { refreshToken: member.refresh } })).status).toBe(401);
    // Puede volver a entrar con su cuenta.
    const back = await call('/auth/login', { body: { email: mail('Mario'), password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'ios' } } });
    expect(back.status).toBe(200);
  });
  it('el owner puede sacar a un admin', async () => {
    expect((await signOut(owner, owner.orgId, admin.id)).status).toBe(200);
    expect((await call('/bootstrap', { token: admin.token })).status).toBe(401);
  });
});
