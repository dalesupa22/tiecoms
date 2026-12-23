/**
 * CH102e/f «Invitar este grupo a chaggu»: un solo enlace desde el grupo de WhatsApp. El grupo de chaggu cuelga de la
 * relación con la empresa detectada (y reutiliza el suyo si ya existe); quien entra con correo personal queda como invitado. Quien se registra con ese
 * enlace y el correo de su empresa queda dentro del grupo al confirmar el correo; en su empresa también, menos si pide invitación: el enlace de otra no
 * lo es. Necesita API_URL, DATABASE_URL y el Brevo falso (BREVO_FAKE).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import { upsertChats, type Session } from '../src/modules/wa-sync.ts';

const API = process.env.API_URL ?? 'http://localhost:3020';
const BREVO = process.env.BREVO_FAKE ?? 'http://localhost:59101';
const run = randomUUID().slice(0, 8);
const domain = `kg-${run}.test`;
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'web' as const });

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'x-forwarded-for': ip(), ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const signup = (email: string, name: string, extra: Record<string, unknown> = {}) =>
  call('/auth/signup', { body: { name, email, password: 'clave-segura-123', device: device(), ...extra } });
async function linkFor(email: string) {
  for (let i = 0; i < 30; i++) {
    const sent = (await (await fetch(`${BREVO}/sent`)).json()) as any[];
    const m = sent.filter((x) => x.to?.some((t: any) => t.email === email) && x.tags?.includes('signup-confirm')).at(-1);
    if (m) return String(m.textContent.match(/\/confirmar\/([A-Za-z0-9_-]+)/)![1]);
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`no llegó el correo a ${email}`);
}
/** Con la contraseña con la que quiere entrar. `join`: dice que sí es de la empresa que ya tiene su dominio. */
const confirm = async (email: string, join?: boolean) => call('/auth/signup/confirm', { body: { token: await linkFor(email), device: device(), password: 'clave-segura-123', ...(join ? { join } : {}) } });

describe('invitar un grupo de WhatsApp a chaggu con un enlace', () => {
  let host: { token: string; id: string };
  let account: string, jid: string, conv: string, inviteToken: string, kgOrg: string;
  beforeAll(async () => {
    const r = await signup(`dora.${run}@example.com`, 'Dora', { orgName: `Dora SAS ${run}` });
    expect(r.status).toBe(200);
    host = { token: r.json.accessToken, id: r.json.user.id };
    account = (await call('/whatsapp/accounts', { token: host.token, body: { label: 'Personal', kind: 'personal' } })).json.id;
    await pool.query(`UPDATE wa_accounts SET status='connected', privacy_synced_at=now(), lease_owner='fixture', lease_until=now()+interval '1 hour' WHERE id=$1`, [account]);
    const s: Session = { id: account, userId: host.id, kind: 'personal', pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: null, notifyTimer: null };
    jid = `120363${String(Math.floor(Math.random() * 1e9))}@g.us`;
    await upsertChats(s, [{ jid, name: `ISO 27001 · KG ${run}`, isGroup: true }]);
  });
  afterAll(async () => { await pool.end(); });

  it('crea el grupo de chaggu, lo vincula y la segunda vez lo reutiliza', async () => {
    const a = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/invite-link`, { token: host.token, body: {} });
    expect(a.status).toBe(200);
    expect(a.json.created).toBe(true);
    expect(a.json.url).toMatch(/\/invite\//);
    conv = a.json.conversationId;
    const b = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/invite-link`, { token: host.token, body: {} });
    expect(b.json.created).toBe(false);
    expect(b.json.conversationId).toBe(conv);
    inviteToken = decodeURIComponent(String(b.json.url).split('/invite/')[1]!);
    // Recuerda el grupo, pero NO vincula el chat (vincular copiaría cada mensaje de WhatsApp al grupo).
    const linked = await pool.query('SELECT linked_conversation_id, invite_conversation_id FROM wa_chats WHERE account_id = $1 AND jid = $2', [account, jid]);
    expect(linked.rows[0].invite_conversation_id).toBe(conv);
    expect(linked.rows[0].linked_conversation_id).toBeNull();
    // Nadie más puede sacar enlaces del WhatsApp de otra persona.
    const other = await signup(`otto.${run}@example.com`, 'Otto', { orgName: `Otto SAS ${run}` });
    expect((await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/invite-link`, { token: other.json.accessToken, body: {} })).status).toBe(404);
  });

  it('con el enlace del grupo entra al grupo; a la empresa de su dominio, solo si esa empresa no pide invitación', async () => {
    // La primera persona de KG crea su empresa (confirmando el correo) y la deja «solo con invitación».
    expect((await signup(`ana@${domain}`, 'Ana')).json.error.code).toBe('email_confirm_sent');
    const ana = await confirm(`ana@${domain}`);
    expect(ana.status).toBe(200);
    kgOrg = ana.json.user.primaryOrgId;
    expect((await call(`/organizations/${kgOrg}/join-policy`, { method: 'PUT', token: ana.json.accessToken, body: { joinPolicy: 'invite' } })).status).toBe(200);

    const blocked = await signup(`beto@${domain}`, 'Beto');
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.code).toBe('domain_claimed');

    const viaLink = async (who: string) => {
      expect((await signup(`${who}@${domain}`, who, { next: `/invite/${encodeURIComponent(inviteToken)}` })).json.error.code).toBe('email_confirm_sent');
      const r = await confirm(`${who}@${domain}`, true);
      expect([r.status, r.json.next]).toEqual([200, `/c/${conv}`]);
      const { rows: [at] } = await pool.query(
        `SELECT w.role, o.solo, o.id FROM conversation_memberships m JOIN conversations c ON c.id = m.conversation_id JOIN workspace_memberships w ON w.workspace_id = c.workspace_id AND w.user_id = m.user_id
           JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = u.primary_org_id WHERE m.conversation_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL`, [conv, r.json.user.id]);
      return at;
    };
    // Ese enlace lo hizo Dora, de otra empresa: a la de Beto no lo mete. Entra al grupo a su nombre, como invitado.
    expect(await viaLink('beto')).toEqual({ role: 'guest', solo: true, id: expect.not.stringContaining(kgOrg) });
    // Con la entrada abierta, dice que es la suya: entra a su empresa, y con ella al grupo.
    expect((await call(`/organizations/${kgOrg}/join-policy`, { method: 'PUT', token: ana.json.accessToken, body: { joinPolicy: 'auto' } })).status).toBe(200);
    expect(await viaLink('caro')).toEqual({ role: expect.stringMatching(/^(admin|member)$/), solo: false, id: kgOrg });
    expect((await call(`/organizations/${kgOrg}/join-policy`, { method: 'PUT', token: ana.json.accessToken, body: { joinPolicy: 'invite' } })).status).toBe(200);
  });

  it('el mismo enlace: con un correo personal entra como invitado', async () => {
    const email = `pepa.${run}@gmail.com`;
    // Correo personal: la cuenta nace al registrarse (con el nombre de su empresa) y luego acepta el enlace.
    const pepa = await signup(email, 'Pepa', { orgName: `Pepa Asesorías ${run}`, next: `/invite/${encodeURIComponent(inviteToken)}` });
    expect(pepa.status).toBe(200);
    expect((await call(`/invitations/${encodeURIComponent(inviteToken)}/accept`, { token: pepa.json.accessToken, body: {} })).status).toBe(200);
    const wm = await pool.query('SELECT w.role, w.org_id FROM workspace_memberships w JOIN conversations c ON c.workspace_id = w.workspace_id WHERE c.id = $1 AND w.user_id = $2', [conv, pepa.json.user.id]);
    expect(wm.rows[0].role).toBe('guest');
    expect(wm.rows[0].org_id).toBeNull();
  });

  it('cuelga de la relación con la empresa detectada y reutiliza su grupo del mismo nombre', async () => {
    const company = `Kiggu ${run}`;
    const g = await call('/groups', { token: host.token, body: { name: `🔐 Certificación ISO ${run}`, target: { kind: 'company', companyName: company } } });
    expect(g.status).toBe(200);
    const s: Session = { id: account, userId: host.id, kind: 'personal', pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: null, notifyTimer: null };
    const jid2 = `120363${String(Math.floor(Math.random() * 1e9))}@g.us`, jid3 = `120363${String(Math.floor(Math.random() * 1e9))}@g.us`;
    await upsertChats(s, [{ jid: jid2, name: `🔐 Certificación ISO ${run} – Dora`, isGroup: true }, { jid: jid3, name: `Comercial ${run}`, isGroup: true }]);
    const same = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid2)}/invite-link`, { token: host.token, body: { companyName: company.toUpperCase() } });
    expect(same.status).toBe(200);
    expect(same.json.created).toBe(false);
    expect(same.json.conversationId).toBe(g.json.conversationId);
    expect(same.json.company).toBe(company);
    // Sin empresa detectada (nadie de Kiggu en chaggu aún): encuentra el grupo del mismo nombre en mis relaciones.
    const jid4 = `120363${String(Math.floor(Math.random() * 1e9))}@g.us`;
    await upsertChats(s, [{ jid: jid4, name: `🔐 Certificación ISO ${run} – Xertify`, isGroup: true }]);
    const guess = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid4)}/invite-link`, { token: host.token, body: {} });
    expect(guess.json.created).toBe(false);
    expect(guess.json.conversationId).toBe(g.json.conversationId);
    // Otro grupo con la misma empresa: grupo nuevo dentro de la MISMA relación (no un espacio nuevo).
    const other = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid3)}/invite-link`, { token: host.token, body: { companyName: company } });
    expect(other.json.created).toBe(true);
    expect(other.json.workspaceId).toBe(g.json.workspaceId);
    expect(other.json.conversationId).not.toBe(g.json.conversationId);
  });

  it('pestañas del grupo: enlaces compartidos y el grupo de chaggu para su calendario', async () => {
    await pool.query(`INSERT INTO wa_messages (account_id, chat_jid, id, from_me, author_name, body, sent_at) VALUES
      ($1, $2, 'm1', false, 'Juana', 'Miren la matriz: https://docs.example.com/matriz?x=1).', now() - interval '1 hour'),
      ($1, $2, 'm2', true, null, 'sin enlaces', now())`, [account, jid]);
    const r = await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/library`, { token: host.token });
    expect(r.status).toBe(200);
    expect(r.json.links).toEqual([expect.objectContaining({ url: 'https://docs.example.com/matriz?x=1', host: 'docs.example.com', author: 'Juana' })]);
    expect(r.json.group.conversationId).toBe(conv);
    const other = await signup(`olga.${run}@example.com`, 'Olga', { orgName: `Olga SAS ${run}` });
    expect((await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/library`, { token: other.json.accessToken })).status).toBe(404);
  });

  it('un enlace inventado no abre la puerta', async () => {
    const r = await signup(`dani@${domain}`, 'Dani', { next: '/invite/no-existe-este-enlace' });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('domain_claimed');
  });
});
