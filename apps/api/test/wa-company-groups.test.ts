/**
 * CH102 Grupos con una empresa (perfil de empresa dentro de un grupo de WhatsApp):
 * cada miembro ve solo los grupos donde está; quien administra su empresa ve además los de su empresa
 * con ella (marcados iAmMember=false, se abren en solo lectura). Necesita el API (API_URL) y la base (DATABASE_URL).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import { upsertChats, type Session } from '../src/modules/wa-sync.ts';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);
const KIKO_PHONE = `57300${String(Date.now()).slice(-7)}`;

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const mail = (n: string) => `${n.toLowerCase()}.wagroups.${run}@example.com`;
const device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'ios' });
async function signup(name: string, orgInviteToken?: string) {
  const r = await call('/auth/signup', { body: { name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name), password: 'clave-segura-123', device: device() } });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken as string, id: r.json.user.id as string, orgId: r.json.user.primaryOrgId as string };
}
async function colleague(of: { token: string; orgId: string }, name: string) {
  const inv = await call(`/organizations/${of.orgId}/invitations`, { token: of.token, body: { email: mail(name), role: 'member' } });
  expect(inv.status).toBe(200);
  return signup(name, inv.json.token);
}
/** Cuenta de WhatsApp conectada con un grupo donde está Kiko. */
async function waGroupWithKiko(user: { token: string; id: string }, name: string) {
  const account = (await call('/whatsapp/accounts', { token: user.token, body: { label: 'Personal', kind: 'personal' } })).json.id as string;
  await pool.query(`UPDATE wa_accounts SET status='connected', privacy_synced_at=now(), lease_owner='fixture', lease_until=now()+interval '1 hour' WHERE id=$1`, [account]);
  const s: Session = { id: account, userId: user.id, kind: 'personal', pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: null, notifyTimer: null };
  const jid = `120363${String(Math.floor(Math.random() * 1e9))}@g.us`;
  await upsertChats(s, [{ jid, name, isGroup: true }]);
  await pool.query(`UPDATE wa_chats SET members = $3::jsonb, participants = 2 WHERE account_id = $1 AND jid = $2`,
    [account, jid, JSON.stringify([{ jid: `${KIKO_PHONE}@s.whatsapp.net`, pn: `${KIKO_PHONE}@s.whatsapp.net`, admin: null }])]);
  return { account, jid };
}
const groupsWithKiko = async (user: { token: string }, g: { account: string; jid: string }, kikoOrg: string) => {
  const r = await call(`/whatsapp/chats/${g.account}/${encodeURIComponent(g.jid)}/companies`, { token: user.token });
  expect(r.status).toBe(200);
  return (r.json.companies.find((c: any) => c.id === kikoOrg)?.commonGroups ?? []) as any[];
};

describe('grupos con una empresa: cada quien los suyos, quien administra todos', () => {
  let dora: Awaited<ReturnType<typeof signup>>, mila: typeof dora, nico: typeof dora, kiko: typeof dora;
  let shared: string;
  let gDora: { account: string; jid: string }, gMila: typeof gDora, gNico: typeof gDora;
  beforeAll(async () => {
    dora = await signup('Dora');
    mila = await colleague(dora, 'Mila');
    nico = await colleague(dora, 'Nico');
    kiko = await signup('Kiko');
    await pool.query('UPDATE users SET profile_phone = $2 WHERE id = $1', [kiko.id, `+${KIKO_PHONE}`]);
    // Mila arma un grupo con la empresa de Kiko y Kiko queda adentro (ni Dora ni Nico están).
    const g = await call('/groups', { token: mila.token, body: { name: `Proyecto K ${run}`, target: { kind: 'company', companyName: `Kiko SAS ${run}` } } });
    expect(g.status).toBe(200);
    shared = g.json.conversationId ?? g.json.id;
    await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [shared, kiko.id]);
    gDora = await waGroupWithKiko(dora, 'Dora y Kiko');
    gMila = await waGroupWithKiko(mila, 'Mila y Kiko');
    gNico = await waGroupWithKiko(nico, 'Nico y Kiko');
  });
  afterAll(async () => { await pool.end(); });

  it('quien está en el grupo lo ve como suyo', async () => {
    const gs = await groupsWithKiko(mila, gMila, kiko.orgId);
    const row = gs.find((x) => x.conversationId === shared);
    expect(row).toBeTruthy();
    expect(row.iAmMember).not.toBe(false);
  });

  it('otro miembro de la misma empresa no ve los grupos donde no está', async () => {
    const gs = await groupsWithKiko(nico, gNico, kiko.orgId);
    expect(gs.some((x) => x.conversationId === shared)).toBe(false);
  });

  it('quien administra la empresa ve todos (los que no son suyos, marcados)', async () => {
    const gs = await groupsWithKiko(dora, gDora, kiko.orgId);
    const row = gs.find((x) => x.conversationId === shared);
    expect(row).toBeTruthy();
    expect(row.iAmMember).toBe(false);
    // Los WhatsApp de sus colegas nunca aparecen.
    expect(gs.some((x) => x.jid === gMila.jid || x.jid === gNico.jid)).toBe(false);
  });
});
