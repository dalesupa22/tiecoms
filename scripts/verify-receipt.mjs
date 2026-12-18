#!/usr/bin/env node
/**
 * Verificación local sin acceso a la API. Obtenga la clave pública por un canal
 * confiable e independiente del archivo, y conserve la clave de cada versión.
 * node scripts/verify-receipt.mjs recibo.json publica.pem [--origin https://app.chaggu.com] [--require-accepted]
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { decodeCredentialPublicKey } from '@simplewebauthn/server/helpers';
import { canonicalJson } from '../packages/contracts/src/receipt-canonical.mjs';

const FORMAT = 'chaggu-receipt-v1';
const DEFAULT_ORIGIN = 'https://app.chaggu.com';
const STATEMENTS = {
  accepted: 'Acepto expresamente el texto íntegro de este mensaje. / I expressly accept this message in full.',
  declined: 'Rechazo el texto íntegro de este mensaje. / I decline this message in full.',
};
const hash = (text, encoding = 'hex') => createHash('sha256').update(text, 'utf8').digest(encoding);
const digest = (obj) => hash(canonicalJson(obj));
const nonempty = (v) => typeof v === 'string' && !!v.trim();
const timestamp = (v) => nonempty(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const uuid = (v) => nonempty(v) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const person = (v) => uuid(v?.id) && nonempty(v.name);
const exactKeys = (obj, keys) => obj && typeof obj === 'object' && Object.keys(obj).length === keys.length
  && keys.every((k) => Object.hasOwn(obj, k));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function binary(encoded, size) {
  check(nonempty(encoded), 'Falta un campo binario.');
  const value = Buffer.from(encoded, 'base64url');
  check(value.toString('base64url') === encoded && (!size || value.length === size), 'Codificación base64url no válida.');
  return value;
}

function verifyIntent(decision, sent) {
  const i = decision.intent;
  check(i?.id === sent.id && i.sourceMessageId === sent.sourceMessageId && i.conversationId === sent.conversationId && i.messageId === sent.messageId &&
    i.recipientId === sent.recipient.id && i.senderId === sent.actor.id && i.previous === decision.previous &&
    i.sha256 === sent.sha256 && i.decision === decision.type && i.consent === true && i.statement === STATEMENTS[decision.type],
  'La decisión firmada no coincide con el mensaje y su apertura.');
  check(nonempty(i.timeZone) && i.timeZone.length <= 64, 'Falta la zona horaria declarada.');
  new Intl.DateTimeFormat('es', { timeZone: i.timeZone });
  const loc = i.location;
  check(loc === null || (Number.isFinite(loc?.latitude) && Math.abs(loc.latitude) <= 90 &&
    Number.isFinite(loc.longitude) && Math.abs(loc.longitude) <= 180 && Number.isFinite(loc.accuracy) && loc.accuracy >= 0 && loc.accuracy <= 40_000_000),
  'La ubicación declarada no es válida.');
}

async function verifyProof(decision, origin) {
  const p = decision.proof, user = decision.actor.id, rp = new URL(origin).hostname;
  check(p?.method === 'webauthn' && p.version === 1 && p.userId === user && p.origin === origin && p.rpId === rp &&
    p.userVerified === true && p.digest === digest(decision.intent), 'La prueba no corresponde a esta cuenta, decisión u origen.');
  binary(p.nonce, 32);
  binary(p.credentialId);
  binary(p.authenticatorData);
  binary(p.signature);
  const client = JSON.parse(binary(p.clientDataJSON).toString('utf8'));
  const challenge = hash([FORMAT, origin, user, p.digest, p.nonce].join('\n'), 'base64url');
  const userHandle = hash(['chaggu-passkey-user-v1', rp, user].join('\n'), 'base64url');
  check(p.challenge === challenge && p.userHandle === userHandle &&
    (client.crossOrigin === undefined || client.crossOrigin === false) && client.topOrigin === undefined &&
    Number.isSafeInteger(p.previousCounter) && p.previousCounter >= 0 &&
    timestamp(p.credentialCreatedAt) && p.credentialCreatedAt <= decision.at,
  'El desafío o los datos de la credencial son inválidos.');
  const publicKey = new Uint8Array(binary(p.publicKeyCose));
  check([-7, -257].includes(decodeCredentialPublicKey(publicKey).get(3)), 'Algoritmo de credencial no admitido.');
  const { verified, authenticationInfo: info } = await verifyAuthenticationResponse({
    expectedOrigin: origin, expectedRPID: rp, expectedChallenge: challenge, requireUserVerification: true,
    credential: { id: p.credentialId, publicKey, counter: p.previousCounter },
    response: {
      id: p.credentialId, rawId: p.credentialId, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: p.clientDataJSON, authenticatorData: p.authenticatorData, signature: p.signature, userHandle },
    },
  });
  check(verified && info.userVerified && info.newCounter === p.counter && info.credentialDeviceType === p.deviceType &&
    info.credentialBackedUp === p.backedUp, 'La aserción WebAuthn no coincide con la prueba registrada.');
}

export async function verifyReceipt(receipt, trustedPem, { origin = DEFAULT_ORIGIN, requireAccepted = false } = {}) {
  const site = new URL(origin);
  check(site.origin === origin && (site.protocol === 'https:' || (site.protocol === 'http:' && site.hostname === 'localhost')),
    'Se esperaba un origen HTTPS sin ruta.');
  check(/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----$/.test(trustedPem.trim()), 'Se requiere una clave pública PEM.');
  const key = createPublicKey(trustedPem);
  check(key.asymmetricKeyType === 'ed25519', 'Se requiere una clave pública Ed25519.');
  const keyId = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  check(exactKeys(receipt, ['format', 'events']) && receipt.format === FORMAT && Array.isArray(receipt.events) &&
    receipt.events.length >= 1 && receipt.events.length <= 3, 'Formato o cantidad de eventos inválida.');
  const events = receipt.events;
  const sent = events[0]?.payload;
  for (const [idx, event] of events.entries()) {
    check(exactKeys(event, ['payload', 'signature', 'keyId']) && event.keyId === keyId &&
      verify(null, Buffer.from(canonicalJson(event.payload)), key, binary(event.signature, 64)),
    'Firma de Chaggu o clave incorrecta en el evento ' + (idx + 1) + '.');
    const p = event.payload;
    check(p?.format === FORMAT && p.id === sent.id && timestamp(p.at) && person(p.actor), 'Evento incompleto.');
    if (idx === 0) {
      check(p.type === 'sent' && p.previous === null && uuid(p.id) && uuid(p.sourceMessageId) &&
        timestamp(p.sourceCreatedAt) && p.sourceCreatedAt <= p.at && p.sourceMessageId !== p.messageId &&
        person(p.recipient) && p.recipient.id !== p.actor.id && uuid(p.messageId) && uuid(p.conversationId) &&
        nonempty(p.text) && p.text.length <= 8000 && !p.text.includes('\0') && hash(p.text) === p.sha256, 'El envío o la huella del texto no son válidos.');
    } else {
      const prior = events[idx - 1];
      check(p.previous === digest(prior) && p.at >= prior.payload.at && p.actor.id === sent.recipient.id && p.actor.name === sent.recipient.name,
        'No coinciden la secuencia, las horas o el destinatario.');
      if (idx === 1) check(p.type === 'opened', 'Falta el evento de apertura.');
      else {
        check(p.type === 'accepted' || p.type === 'declined', 'Tipo de decisión inválido.');
        check(uuid(p.messageId) && p.messageId !== sent.messageId && p.messageId !== sent.sourceMessageId, 'Identificador de respuesta inválido.');
        verifyIntent(p, sent);
        await verifyProof(p, origin);
      }
    }
  }
  const last = events.at(-1).payload;
  check(!requireAccepted || last.type === 'accepted', 'No hay una aceptación verificable en este archivo.');
  return {
    id: sent.id, sourceMessageId: sent.sourceMessageId, keyId, sha256: sent.sha256, senderId: sent.actor.id, recipientId: sent.recipient.id,
    status: last.type, sentAt: sent.at, openedAt: events[1]?.payload.at ?? null,
    decidedAt: events[2]?.payload.at ?? null, webauthnVerified: events.length === 3,
  };
}

function readEvidence(file) {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
  const receipt = JSON.parse(raw);
  // JSON.parse conserva solo la última aparición de cada clave. Una clave repetida
  // produciría dos lecturas posibles del mismo documento. Contar los separadores
  // fuera de las cadenas detecta también claves escritas con escapes equivalentes.
  function keys(text) {
    let count = 0, inside = false;
    for (let i = 0; i < text.length; i++) {
      if (inside && text[i] === '\\') i++;
      else if (text[i] === '"') inside = !inside;
      else if (!inside && text[i] === ':') count++;
    }
    return count;
  }
  check(keys(raw) === keys(JSON.stringify(receipt)), 'El JSON contiene campos duplicados.');
  return receipt;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const usage = 'Ejecuta node scripts/verify-receipt.mjs recibo.json publica.pem [--origin https://app.chaggu.com] [--require-accepted]';
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      origin: { type: 'string' }, 'require-accepted': { type: 'boolean' },
    } });
    check(positionals.length === 2, usage);
    const summary = await verifyReceipt(readEvidence(positionals[0]), readFileSync(positionals[1], 'utf8'),
      { origin: values.origin, requireAccepted: values['require-accepted'] });
    console.log(JSON.stringify(summary, null, 2));
    console.error('Firmas e integridad verificadas para los eventos incluidos. La hora corresponde al servidor.');
    if (!summary.webauthnVerified) console.error('No consta una decisión. Podrían existir eventos posteriores fuera de este archivo.');
    else console.error('La credencial acredita la cuenta. No se comprueban de forma independiente la identidad civil ni la ubicación.');
  } catch (error) {
    console.error('No se pudo verificar el comprobante.', JSON.stringify(error.message));
    process.exitCode = 1;
  }
}
