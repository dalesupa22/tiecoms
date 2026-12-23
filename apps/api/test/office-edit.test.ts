/**
 * Editar documentos del chat. Las pruebas del flujo necesitan el API (API_URL) con S3 y
 * OFFICE_EDITOR_URL / OFFICE_WOPI_URL; no necesitan Collabora: hacen de editor contra /wopi.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseDiscovery, readToken, signToken } from '../src/modules/office-edit.ts';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function call(path: string, opts: { method?: string; token?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string>; root?: boolean } = {}) {
  const res = await fetch(`${API}${opts.root ? '' : '/api/v1'}${path}`, {
    method: opts.method ?? (opts.body || opts.raw ? 'POST' : 'GET'),
    headers: {
      ...(opts.body ? { 'content-type': 'application/json' } : opts.raw ? { 'content-type': 'application/octet-stream' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers,
    },
    body: opts.body ? JSON.stringify(opts.body) : opts.raw,
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any = {};
  try { json = JSON.parse(buf.toString()); } catch {}
  return { status: res.status, json, buf, headers: res.headers };
}
async function signup(name: string, orgInviteToken?: string) {
  const r = await call('/auth/signup', {
    headers: { 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.3.4` },
    body: { name, email: `${name.toLowerCase()}.ofi.${run}@example.com`, password: 'clave-segura-123', ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } },
  });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken as string, id: r.json.user.id as string, orgId: r.json.user.primaryOrgId as string };
}

describe('token y descubrimiento', () => {
  it('rechaza un token alterado o vencido', () => {
    const claims = { d: randomUUID(), a: randomUUID(), u: randomUUID(), s: randomUUID(), e: Date.now() + 1000 };
    const token = signToken(claims);
    expect(readToken(token)).toEqual(claims);
    const [body, sig] = token.split('.');
    const other = Buffer.from(JSON.stringify({ ...claims, u: randomUUID() })).toString('base64url');
    expect(() => readToken(`${other}.${sig}`)).toThrow();
    expect(() => readToken(`${body}.x`)).toThrow();
    expect(() => readToken(signToken({ ...claims, e: Date.now() - 1 }))).toThrow('venció');
  });
  it('prefiere la acción de editar', () => {
    const xml = '<action ext="docx" name="view" urlsrc="http://o/v?"/><action default="true" ext="docx" name="edit" urlsrc="http://o/e?a=1&amp;"/><action ext="pdf" name="view" urlsrc="http://o/p?"/>';
    expect([...parseDiscovery(xml)]).toEqual([['docx', 'http://o/e?a=1&'], ['pdf', 'http://o/p?']]);
  });
});

describe('editar un documento del chat', () => {
  it('copia compartida, guardado, publicación y permisos', async () => {
    const ana = await signup('Ana');
    const invite = await call(`/organizations/${ana.orgId}/invitations`, { token: ana.token, body: {} });
    const beto = await signup('Beto', invite.json.token);
    const eva = await signup('Eva');
    const group = await call('/groups', { token: ana.token, body: { name: 'Contratos', target: { kind: 'org', orgId: ana.orgId }, memberIds: [beto.id] } });
    const conv = group.json.conversationId as string;
    const original = Buffer.from('PK documento original');
    const up = await call(`/conversations/${conv}/attachments`, { token: ana.token, raw: original, headers: { 'x-file-name': 'Contrato.docx', 'x-file-type': DOCX } });
    const attachmentId = up.json.id as string;
    // Sin enviar todavía no se puede editar.
    expect((await call(`/attachments/${attachmentId}/office-session`, { token: ana.token, body: {} })).status).toBe(400);
    await call(`/conversations/${conv}/messages`, { token: ana.token, body: { clientMessageId: randomUUID(), body: 'va', attachmentIds: [attachmentId] } });

    expect((await call(`/attachments/${attachmentId}/office-session`, { token: eva.token, body: {} })).status).toBe(404);
    const open = async (token: string) => {
      const r = await call(`/attachments/${attachmentId}/office-session`, { token, body: { lang: 'es' } });
      expect(r.status).toBe(200);
      return { docId: r.json.docId as string, t: new URLSearchParams(String(r.json.path).split('#')[1]).get('t')! };
    };
    const [a, b] = await Promise.all([open(ana.token), open(beto.token)]);
    expect(b.docId).toBe(a.docId);

    const wopi = (s: { docId: string; t: string }, suffix = '', raw?: Buffer) =>
      call(`/wopi/files/${a.docId}${suffix}?access_token=${encodeURIComponent(s.t)}`, { root: true, raw });
    const info = await wopi(b);
    expect(info.json).toMatchObject({ BaseFileName: 'Contrato.docx', UserCanWrite: true, UserFriendlyName: 'Beto', Version: '0' });
    expect((await wopi(b, '/contents')).buf.equals(original)).toBe(true);
    expect((await wopi({ docId: a.docId, t: 'x.y' }, '/contents')).status).toBe(403);

    const edited = Buffer.from('PK documento editado por Beto');
    expect((await wopi(b, '/contents', edited)).status).toBe(200);
    expect((await wopi(a, '/contents')).buf.equals(edited)).toBe(true);
    // El original del chat sigue igual.
    expect((await call(`/attachments/${attachmentId}`, { token: ana.token })).buf.equals(original)).toBe(true);

    const requestId = randomUUID();
    const first = await call('/office-editor/publish', { body: { token: a.t, requestId } });
    const again = await call('/office-editor/publish', { body: { token: a.t, requestId } });
    expect(first.status).toBe(200);
    expect(again.json.messageId).toBe(first.json.messageId);
    const messages = (await call(`/conversations/${conv}/messages`, { token: beto.token })).json.messages as any[];
    const published = messages.find((m) => m.id === first.json.messageId);
    expect((await call(`/attachments/${published.attachments[0].id}`, { token: beto.token })).buf.equals(edited)).toBe(true);
    // Editar la versión enviada sigue en la misma copia.
    const next = await call(`/attachments/${published.attachments[0].id}/office-session`, { token: beto.token, body: {} });
    expect(next.json.docId).toBe(a.docId);

    // Quien sale pierde el acceso aunque conserve el token.
    await call('/auth/logout', { token: beto.token, body: {} });
    expect((await wopi(b, '/contents')).status).toBe(403);
  });
});
