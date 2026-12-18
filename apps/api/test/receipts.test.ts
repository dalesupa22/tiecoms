import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authenticator } from './receipt-authenticator.ts';

const base = process.env.API_URL ?? '';
const origin = process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173';
const enabled = process.env.RECEIPT_TESTS === '1';
if (enabled && !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw Error('Solo API local de pruebas.');

async function api(path: string, token: string, body?: unknown, expected = 200, method = body ? 'POST' : 'GET') {
  const result = await fetch(base + '/api/v1' + path, {
    method, redirect: 'error', body: JSON.stringify(body),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}),
      'x-forwarded-for': '10.21.' + Math.floor(Math.random() * 200) + '.' + Math.floor(Math.random() * 200) },
  });
  const data = await result.text();
  expect(result.status, path + ' ' + (result.ok ? 'ok' : data.slice(0, 200))).toBe(expected);
  if (path.startsWith('/receipts') && result.ok) expect(result.headers.get('cache-control')).toContain('no-store');
  return JSON.parse(data);
}

const signup = (name: string, orgInviteToken?: string, password = randomUUID()) => api('/auth/signup', '', {
  name, email: randomUUID() + '@example.com', password,
  device: { deviceId: randomUUID(), name: 'Local test', platform: 'web' },
  ...(orgInviteToken ? { orgInviteToken } : { orgName: 'Pruebas ' + randomUUID().slice(0, 8) }),
});

describe.skipIf(!enabled)('constancias · API local y PostgreSQL aislado', () => {
  it('solo admite texto propio visible. Congela el contenido, separa apertura de consentimiento y serializa decisiones', async () => {
    const a = await signup('Emisor');
    const sender = a.accessToken;
    const invite = await api('/organizations/' + a.user.primaryOrgId + '/invitations', sender, {});
    const password = randomUUID();
    const b = await signup('Destinatario', invite.token, password);
    const recipient = b.accessToken;
    const other = (await signup('Otra persona')).accessToken;
    const conversationId = (await api('/chats', sender, { userIds: [b.user.id] })).id;
    const text = 'Prueba de aceptación\nVálido para este texto únicamente. 📝';
    const send = async (once = false) => (await api('/conversations/' + conversationId + '/messages', sender,
      { body: text, clientMessageId: randomUUID(), viewOnce: once }, 201)).message.id;
    const input = { recipientId: b.user.id, conversationId, sourceMessageId: await send(), clientMessageId: randomUUID(), text };
    await api('/receipts', sender, { ...input, text: 'Otra versión' }, 409);
    await api('/receipts', sender, { ...input, sourceMessageId: await send(true) }, 400);
    await api('/receipts', recipient, { ...input, recipientId: a.user.id }, 400);
    const sent = await api('/receipts', sender, input);
    const path = '/receipts/' + sent.id;
    expect((await api('/receipts', sender, input)).id).toBe(sent.id);
    expect(Date.parse(sent.sourceCreatedAt)).toBeLessThanOrEqual(Date.parse(sent.sentAt));
    expect(sent.openedAt).toBeNull();
    expect(sent.decision).toBeNull();
    await api(path + '/open', other, {}, 404);
    await api(path + '/evidence', other, undefined, 404);
    await api(path + '/evidence', recipient, undefined, 409);
    await api('/messages/' + sent.messageId, sender, undefined, 403, 'DELETE');
    await api('/messages/' + input.sourceMessageId, sender, { body: 'Una corrección' }, 200, 'PATCH');
    await api('/messages/' + input.sourceMessageId, sender, undefined, 200, 'DELETE');
    const first = await api(path + '/open', recipient, {});
    expect(first.text).toBe(text);
    expect(first.sha256).toBe(createHash('sha256').update(text).digest('hex'));
    expect(first.openedAt).toBeTruthy();
    expect((await api(path + '/open', recipient, {})).openedAt).toBe(first.openedAt);
    expect((await api(path + '/open', sender, {})).decision).toBeNull();
    const intent = { sha256: first.sha256, decision: 'accepted', location: null, timeZone: 'America/Bogota', consent: true };
    await api(path + '/options', sender, intent, 403);
    await api(path + '/options', recipient, { ...intent, consent: false }, 400);
    await api(path + '/options', recipient, { ...intent, sha256: '1'.repeat(64) }, 409);
    await api(path + '/options', recipient, intent, 403);
    const key = authenticator(origin);
    const reg = await api('/receipts/keys/options', recipient, {});
    await api('/receipts/keys/register', recipient, { response: key.register(reg.challenge) });
    const start = await api(path + '/options', recipient, intent);
    const response = key.assert(start.challenge, reg.user.id, 1);
    await api(path + '/decide', recipient, { ...intent, response, decision: 'declined' }, 403);
    await api(path + '/decide', recipient, { ...intent, response, location: { latitude: 5, longitude: 1, accuracy: 12 } }, 403);
    const statuses = await Promise.all([1,2].map(async () => {
      const r = await fetch(base + '/api/v1' + path + '/decide', { method: 'POST', headers: {
        'content-type': 'application/json', authorization: 'Bearer ' + recipient }, body: JSON.stringify({ ...intent, response }) });
      return r.status;
    }));
    expect(statuses.sort()).toEqual([200, 409]);
    expect((await api(path, sender)).decision).toBe('accepted');
    const evidence = await api(path + '/evidence', recipient);
    expect(evidence).toEqual(await api(path + '/evidence', sender));
    expect(evidence.events.map((e: any) => e.payload.type)).toEqual(['sent', 'opened', 'accepted']);
    expect(evidence.events[2].payload.intent.location).toBeNull();
    expect(evidence.events[2].payload.proof.userVerified).toBe(true);
    const again = await api('/receipts', sender, { ...input, clientMessageId: randomUUID(), sourceMessageId: await send() });
    const path2 = '/receipts/' + again.id;
    await api(path2 + '/open', recipient, {});
    const decline = { ...intent, decision: 'declined' };
    const next = await api(path2 + '/options', recipient, decline);
    await api(path2 + '/decide', recipient, { ...decline, response }, 403);
    const done = await api(path2 + '/decide', recipient, { ...decline, response: key.assert(next.challenge, reg.user.id, 2) });
    expect(done.decision).toEqual('declined');
  }, 30_000);
});
