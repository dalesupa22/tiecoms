/**
 * CH102e «Invitar este grupo a chaggu»: un enlace desde el grupo de WhatsApp (crea y vincula el grupo de chaggu una
 * sola vez). Quien se registra con ese enlace y el correo de su empresa entra a su empresa —aunque esa empresa pida
 * invitación— y al confirmar el correo queda dentro del grupo. Necesita API_URL, DATABASE_URL y el Brevo falso (BREVO_FAKE).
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
const confirm = async (email: string) => call('/auth/signup/confirm', { body: { token: await linkFor(email), device: device() } });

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
    const linked = await pool.query('SELECT linked_conversation_id FROM wa_chats WHERE account_id = $1 AND jid = $2', [account, jid]);
    expect(linked.rows[0].linked_conversation_id).toBe(conv);
    // Nadie más puede sacar enlaces del WhatsApp de otra persona.
    const other = await signup(`otto.${run}@example.com`, 'Otto', { orgName: `Otto SAS ${run}` });
    expect((await call(`/whatsapp/chats/${account}/${encodeURIComponent(jid)}/invite-link`, { token: other.json.accessToken, body: {} })).status).toBe(404);
  });

  it('la empresa del dominio pide invitación: sin enlace no entra, con el enlace del grupo sí (y queda en el grupo)', async () => {
    // La primera persona de KG crea su empresa (confirmando el correo) y la deja «solo con invitación».
    expect((await signup(`ana@${domain}`, 'Ana')).json.error.code).toBe('email_confirm_sent');
    const ana = await confirm(`ana@${domain}`);
    expect(ana.status).toBe(200);
    kgOrg = ana.json.user.primaryOrgId;
    expect((await call(`/organizations/${kgOrg}/join-policy`, { method: 'PUT', token: ana.json.accessToken, body: { joinPolicy: 'invite' } })).status).toBe(200);

    const blocked = await signup(`beto@${domain}`, 'Beto');
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.code).toBe('domain_claimed');

    const viaLink = await signup(`beto@${domain}`, 'Beto', { next: `/invite/${encodeURIComponent(inviteToken)}` });
    expect(viaLink.json.error.code).toBe('email_confirm_sent');
    const beto = await confirm(`beto@${domain}`);
    expect(beto.status).toBe(200);
    expect(beto.json.user.primaryOrgId).toBe(kgOrg);
    expect(beto.json.next).toBe(`/c/${conv}`);
    const inGroup = await pool.query('SELECT 1 FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [conv, beto.json.user.id]);
    expect(inGroup.rowCount).toBe(1);
  });

  it('un enlace inventado no abre la puerta', async () => {
    const r = await signup(`caro@${domain}`, 'Caro', { next: '/invite/no-existe-este-enlace' });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('domain_claimed');
  });
});
