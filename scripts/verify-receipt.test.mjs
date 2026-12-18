// node --test scripts/verify-receipt.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { canonicalJson } from '../packages/contracts/src/receipt-canonical.mjs';
import { verifyReceipt } from './verify-receipt.mjs';

const hash = (v) => createHash('sha256').update(v).digest();
const digest = (v) => hash(canonicalJson(v)).toString('hex');
const b64 = (v) => Buffer.from(v).toString('base64url');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const keyId = hash(publicKey.export({ type: 'spki', format: 'der' })).toString('hex');
function signed(payload) {
  return { keyId, payload, signature: b64(sign(null, Buffer.from(canonicalJson(payload)), privateKey)) };
}

// Autenticador sintético. El identificador de usuario se vincula al desafío
// y la firma usa los bytes reales de authenticatorData y el hash de clientDataJSON.
function proof(intent, { flags = 5, rsa = false, crossOrigin = false }) {
  const { publicKey, privateKey } = rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y, n, e } = publicKey.export({ format: 'jwk' });
  const cose = rsa ? new Map([[1, 3], [3, -257], [-1, Buffer.from(n, 'base64url')], [-2, Buffer.from(e, 'base64url')]])
    : new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')]]);
  const userId = intent.recipientId, origin = 'https://app.chaggu.com', rpId = 'app.chaggu.com';
  const nonce = b64(randomBytes(32));
  const challenge = b64(hash(['chaggu-receipt-v1', origin, userId, digest(intent), nonce].join('\n')));
  const userHandle = b64(hash(['chaggu-passkey-user-v1', rpId, userId].join('\n')));
  const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', origin, challenge, crossOrigin }));
  const data = Buffer.concat([hash(rpId), Buffer.from([flags, 0, 0, 0, 1])]);
  return {
    version: 1, method: 'webauthn', userId, origin, rpId, userHandle, nonce, challenge, digest: digest(intent),
    credentialId: b64(randomBytes(32)), publicKeyCose: b64(isoCBOR.encode(cose)), clientDataJSON: b64(client),
    authenticatorData: b64(data), signature: b64(sign('sha256', Buffer.concat([data, hash(client)]), privateKey)),
    previousCounter: 0, counter: 1, userVerified: true, credentialCreatedAt: '2026-01-01T00:00:00.000Z',
    deviceType: 'singleDevice', backedUp: false,
  };
}
function fixture(decision = 'accepted', options = {}) {
  const format = 'chaggu-receipt-v1', id = randomUUID();
  const actor = { id: randomUUID(), name: 'Ana' }, recipient = { id: randomUUID(), name: 'Julián' };
  const text = 'Versión "A: B"\nAprobación, café ☕', sha256 = hash(text).toString('hex');
  const conversationId = randomUUID(), messageId = randomUUID(), sourceMessageId = randomUUID();
  const sent = signed({ format, id, type: 'sent', previous: null, at: '2026-02-03T01:00:00.000Z',
    actor, recipient, text, sha256, conversationId, messageId, sourceMessageId, sourceCreatedAt: '2026-02-03T00:58:00.000Z' });
  const opened = signed({ format, id, type: 'opened', previous: digest(sent), at: '2026-02-03T01:00:01.000Z', actor: recipient });
  const intent = { id, conversationId, messageId, sourceMessageId, senderId: actor.id, recipientId: recipient.id,
    sha256, decision, consent: true, timeZone: 'America/Bogota', location: null, previous: digest(opened),
    statement: decision === 'accepted' ? 'Acepto expresamente el texto íntegro de este mensaje. / I expressly accept this message in full.'
      : 'Rechazo el texto íntegro de este mensaje. / I decline this message in full.' };
  const result = signed({ format, id, type: decision, actor: recipient, at: '2026-02-03T01:00:02.000Z',
    messageId: randomUUID(), previous: digest(opened), intent, proof: proof(intent, options) });
  return { format, events: [sent, opened, result] };
}

test('JSON canónico estable, incluso con Unicode, orden lexicográfico y claves numéricas', () => {
  assert.equal(canonicalJson({ b: [{ z: 'á', a: null }, 0, true], 2: 2, 10: 10 }), '{"10":10,"2":2,"b":[{"a":null,"z":"á"},0,true]}');
  for (const value of [NaN, Infinity, new Date(), { a: undefined }]) assert.throws(() => canonicalJson(value));
});

test('valida aceptación o rechazo sin confundir un envío ni una apertura con la decisión', async () => {
  const accepted = fixture();
  assert.equal((await verifyReceipt(accepted, pem, { requireAccepted: true })).webauthnVerified, true);
  const declined = fixture('declined');
  assert.equal((await verifyReceipt(declined, pem)).status, 'declined');
  await assert.rejects(verifyReceipt(declined, pem, { requireAccepted: true }));
  for (const state of ['opened', 'sent']) {
    accepted.events.pop();
    const summary = await verifyReceipt(accepted, pem);
    assert.equal(summary.status, state);
    assert.equal(summary.webauthnVerified, false);
    await assert.rejects(verifyReceipt(accepted, pem, { requireAccepted: true }));
  }
});

test('también comprueba RS256, el origen del navegador y la presencia obligatoria', async () => {
  assert.equal((await verifyReceipt(fixture('accepted', { rsa: true }), pem)).webauthnVerified, true);
  await assert.rejects(verifyReceipt(fixture('accepted', { crossOrigin: true }), pem));
  await assert.rejects(verifyReceipt(fixture('accepted', { flags: 4 }), pem));
});

test('rechaza clave no confiable, origen distinto, contenido manipulado y cadena rota', async () => {
  const receipt = fixture();
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  await assert.rejects(verifyReceipt(receipt, other));
  await assert.rejects(verifyReceipt(receipt, pem, { origin: 'https://example.test' }));
  const [sent, opened, decision] = receipt.events;
  for (const events of [
    [opened, sent], [sent, decision], [sent, opened, opened],
    [signed({ ...sent.payload, text: 'otro texto' })],
    [sent, signed({ ...opened.payload, previous: '0'.repeat(64) })],
    [sent, signed({ ...opened.payload, actor: sent.payload.actor })],
  ]) await assert.rejects(verifyReceipt({ format: receipt.format, events }, pem));
  sent.payload.text = 'Reemplazado';
  await assert.rejects(verifyReceipt(receipt, pem), /Firma de Chaggu/);
});

test('ni la firma de Chaggu suple la verificación del usuario ni una aserción se traslada a otra intención', async () => {
  await assert.rejects(verifyReceipt(fixture('accepted', { flags: 1 }), pem));
  for (const change of [
    (p) => { p.intent.sourceMessageId = randomUUID(); },
    (p) => { p.intent.consent = false; },
    (p) => { p.intent.timeZone = 'UTC'; p.proof.digest = digest(p.intent); },
    (p) => { p.proof.signature = fixture().events[2].payload.proof.signature; },
    (p) => { p.proof.counter = 0; },
  ]) {
    const receipt = fixture();
    const p = receipt.events[2].payload;
    change(p);
    receipt.events[2] = signed(p);
    await assert.rejects(verifyReceipt(receipt, pem));
  }
});

test('CLI exige la clave externa y rechaza campos repetidos aunque el último valide', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chaggu-receipt-'));
  const receipt = join(dir, 'sample.json'), cert = join(dir, 'public.pem');
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./verify-receipt.mjs', import.meta.url)), receipt, ...args], { encoding: 'utf8' });
  const text = JSON.stringify(fixture(), null, 2);
  try {
    writeFileSync(cert, pem);
    writeFileSync(receipt, text);
    assert.equal(run().status, 1);
    const result = run(cert, '--require-accepted');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'accepted');
    writeFileSync(receipt, text.replace('"text":', '"text":"otro","text":'));
    assert.equal(run(cert).status, 1);
  } finally {
    unlinkSync(cert);
    unlinkSync(receipt);
    rmdirSync(dir);
  }
});
