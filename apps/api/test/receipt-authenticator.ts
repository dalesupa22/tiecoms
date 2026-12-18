import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

// Autenticador de prueba con clave real ES256. No se envían credenciales ni datos a servicios externos.
export function authenticator(origin: string) {
  const rpId = new URL(origin).hostname;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')],
  ]));
  const raw = randomBytes(32);
  const id = raw.toString('base64url');
  const credential = { id, rawId: id, type: 'public-key', clientExtensionResults: {} };
  const register = (challenge: string, flags = 0x45) => {
    const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), Buffer.alloc(20), Buffer.from([0, 32]), raw, cose]);
    const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([
      ['fmt', 'none'], ['authData', authData], ['attStmt', new Map<string, never>()],
    ]));
    const client = JSON.stringify({ challenge, origin, type: 'webauthn.create' });
    return { ...credential, response: {
      clientDataJSON: Buffer.from(client).toString('base64url'), attestationObject: Buffer.from(attestation).toString('base64url'),
    } };
  };
  const assert = (challenge: string, userHandle: string, count: number, flags = 5, overrides = {}) => {
    const client = JSON.stringify({ challenge, origin, type: 'webauthn.get', ...overrides });
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(count);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), counter]);
    const signature = sign('sha256', Buffer.concat([authData, sha256(client)]), privateKey);
    return { ...credential, response: {
      clientDataJSON: Buffer.from(client).toString('base64url'), authenticatorData: authData.toString('base64url'),
      signature: signature.toString('base64url'), userHandle,
    } };
  };
  return { register, assert, publicKey, id };
}
