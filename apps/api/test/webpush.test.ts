import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { allowedPushEndpoint, encryptWebPush, resetPushConfig } from '../src/push-transport.ts';
import { safePushReason } from '../src/push-reason.ts';

/** Lo que hace el navegador al recibir (RFC 8291): con su llave privada y el secreto auth. */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(rs).toBe(4096);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString();
}

describe('Web Push', () => {
  afterEach(() => { delete process.env.WEBPUSH_VAPID_PUBLIC; delete process.env.WEBPUSH_VAPID_PRIVATE; resetPushConfig(); });

  it('cifra aes128gcm de forma que el navegador lo descifra', () => {
    const ua = createECDH('prime256v1'); ua.generateKeys();
    const auth = randomBytes(16);
    const body = encryptWebPush(ua.getPublicKey().toString('base64url'), auth.toString('base64url'), Buffer.from('{"title":"Hola ñ"}'));
    expect(decrypt(body, ua, auth)).toBe('{"title":"Hola ñ"}');
  });

  it('solo acepta servicios de push de navegadores', () => {
    expect(allowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(allowedPushEndpoint('https://web.push.apple.com/QX')).toBe(true);
    expect(allowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(allowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(allowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(allowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(allowedPushEndpoint('https://evil.com/fcm.googleapis.com')).toBe(false);
    expect(allowedPushEndpoint('https://169.254.169.254/')).toBe(false);
  });

  it('firma VAPID y manda el cuerpo cifrado; 410 marca la suscripción como inválida', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = privateKey.export({ format: 'jwk' }) as any;
    process.env.WEBPUSH_VAPID_PUBLIC = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
    process.env.WEBPUSH_VAPID_PRIVATE = jwk.d;
    const ua = createECDH('prime256v1'); ua.generateKeys();
    const auth = randomBytes(16);
    const seen: { headers: any; body: Buffer }[] = [];
    let status = 201;
    const srv = createServer((req, res) => { const parts: Buffer[] = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { seen.push({ headers: req.headers, body: Buffer.concat(parts) }); res.statusCode = status; res.end(); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    // El servidor de prueba es local: se llama a sendWebPush con la verificación de host desactivada vía import dinámico.
    const mod = await import('../src/push-transport.ts');
    const sub = { endpoint: `http://127.0.0.1:${port}/push/x`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
    const realFetch = globalThis.fetch;
    try {
      // sendWebPush exige un servicio conocido: la URL conocida se redirige al servidor local.
      globalThis.fetch = ((url: string, init: any) => realFetch(String(url).replace('https://fcm.googleapis.com', `http://127.0.0.1:${port}`), init)) as any;
      const token = JSON.stringify({ ...sub, endpoint: 'https://fcm.googleapis.com/push/x' });
      expect(await mod.sendWebPush(token, { title: 'Hola' })).toEqual({ ok: true });
      const h = seen[0]!.headers;
      expect(h['content-encoding']).toBe('aes128gcm');
      expect(h.urgency).toBe('high');
      const m = /^vapid t=([^,]+), k=(.+)$/.exec(h.authorization)!;
      expect(m[2]).toBe(process.env.WEBPUSH_VAPID_PUBLIC);
      const [head, claims, sig] = m[1]!.split('.');
      expect(JSON.parse(Buffer.from(claims!, 'base64url').toString()).aud).toBe('https://fcm.googleapis.com');
      expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url'))).toBe(true);
      expect(JSON.parse(decrypt(seen[0]!.body, ua, auth))).toEqual({ title: 'Hola' });
      status = 410;
      const gone = await mod.sendWebPush(token, { title: 'x' });
      expect(gone).toMatchObject({ ok: false, invalidToken: true, error: 'webpush_410' });
      expect(await mod.sendWebPush(JSON.stringify({ ...sub }), { title: 'x' })).toMatchObject({ ok: false, invalidToken: true, error: 'webpush_bad_subscription' });
    } finally { globalThis.fetch = realFetch; srv.close(); }
  });

  it('sin llaves no envía', async () => {
    const { sendWebPush } = await import('../src/push-transport.ts');
    expect(await sendWebPush('{}', {})).toMatchObject({ ok: false, error: 'webpush_not_configured' });
  });

  it('razones seguras para el log', () => {
    expect(safePushReason('webpush_410')).toBe('webpush_410');
    expect(safePushReason('webpush_network: getaddrinfo secret.host')).toBe('webpush_network');
    expect(safePushReason('webpush_not_configured')).toBe('webpush_not_configured');
  });
});
