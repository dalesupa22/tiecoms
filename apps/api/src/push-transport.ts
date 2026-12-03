/**
 * Envío de notificaciones push sin librerías externas:
 *  - APNs: HTTP/2 (node:http2) con token JWT ES256 firmado con la llave .p8 de Apple.
 *  - FCM HTTP v1: token OAuth de la cuenta de servicio (JWT RS256) y POST de un mensaje de datos.
 *  - Web Push (navegadores, CH092): VAPID (JWT ES256) y cuerpo cifrado aes128gcm (RFC 8291/8188).
 * No toca la base de datos: lo usa modules/push.ts y se prueba con servidores falsos
 * (APNS_HOST y FCM_HOST apuntan a ellos; la cuenta de servicio trae su token_uri).
 */
import { createECDH, createCipheriv, createPrivateKey, hkdfSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http2 from 'node:http2';

export type PushResult =
  | { ok: true }
  /** invalidToken: el proveedor dice que el token ya no sirve (se borra). */
  | { ok: false; invalidToken: boolean; error: string };

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

// ---------- APNs ----------
/** bundleId: app actual (com.chaggu.app). legacyBundleId: app publicada con el nombre anterior; se usa si Apple
 * responde DeviceTokenNotForTopic (el token es de la otra app). */
interface ApnsConfig { keyId: string; teamId: string; bundleId: string; legacyBundleId: string | null; key: KeyObject }
let apnsCfg: ApnsConfig | null | undefined;

/** Lee la configuración una vez (null si falta algo: se registra el token pero no se envía). */
export function apnsConfig(): ApnsConfig | null {
  if (apnsCfg !== undefined) return apnsCfg;
  const pem = process.env.APNS_KEY || (process.env.APNS_KEY_PATH ? readFileSync(process.env.APNS_KEY_PATH, 'utf8') : '');
  const keyId = process.env.APNS_KEY_ID ?? '', teamId = process.env.APNS_TEAM_ID ?? '';
  if (!pem || !keyId || !teamId) {
    console.warn('[push] APNs sin configurar (APNS_KEY_ID, APNS_TEAM_ID, APNS_KEY_PATH o APNS_KEY): los tokens de iOS se guardan pero no se envían');
    return (apnsCfg = null);
  }
  const bundleId = process.env.APNS_BUNDLE_ID || 'com.chaggu.app';
  const legacy = process.env.APNS_BUNDLE_ID_LEGACY ?? 'com.tiecoms.app';
  return (apnsCfg = { keyId, teamId, bundleId, legacyBundleId: legacy && legacy !== bundleId ? legacy : null, key: createPrivateKey(pem.replace(/\\n/g, '\n')) });
}

let apnsJwt: { token: string; at: number } | null = null;
/** Apple pide renovar el token entre 20 y 60 minutos: se renueva cada 40. */
export function apnsToken(cfg: ApnsConfig, now = Date.now()): string {
  if (apnsJwt && now - apnsJwt.at < 40 * 60_000) return apnsJwt.token;
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }));
  const claims = b64url(JSON.stringify({ iss: cfg.teamId, iat: Math.floor(now / 1000) }));
  const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: cfg.key, dsaEncoding: 'ieee-p1363' });
  apnsJwt = { token: `${head}.${claims}.${b64url(sig)}`, at: now };
  return apnsJwt.token;
}

const apnsHost = (env: 'sandbox' | 'production') =>
  process.env.APNS_HOST || (env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');

const sessions = new Map<string, http2.ClientHttp2Session>();
function h2(origin: string) {
  const cur = sessions.get(origin);
  if (cur && !cur.closed && !cur.destroyed) return cur;
  const s = http2.connect(origin);
  s.on('error', (e) => { console.error('[push] APNs conexión', e.message); sessions.delete(origin); });
  s.on('close', () => sessions.delete(origin));
  s.on('goaway', () => sessions.delete(origin));
  s.setTimeout(10 * 60_000, () => s.close());
  sessions.set(origin, s);
  return s;
}

export function closePushConnections() {
  for (const s of sessions.values()) s.close();
  sessions.clear();
}

/**
 * `voip` (CH029): push de PushKit para una llamada entrante. Va al tópico «<bundle>.voip», con tipo voip y vence a
 * los 40 s (después ya no tiene sentido que timbre). La app tiene que reportarlo a CallKit al recibirlo.
 */
export async function sendApns(token: string, environment: 'sandbox' | 'production', payload: object, opts: { collapseId?: string; voip?: boolean } = {}): Promise<PushResult> {
  const cfg = apnsConfig();
  if (!cfg) return { ok: false, invalidToken: false, error: 'apns_not_configured' };
  const body = JSON.stringify(payload);
  const voip = !!opts.voip;
  const exec = (bundle = cfg.bundleId) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = h2(apnsHost(environment)).request({
      ':method': 'POST', ':path': `/3/device/${encodeURIComponent(token)}`,
      authorization: `bearer ${apnsToken(cfg)}`,
      'apns-topic': voip ? `${bundle}.voip` : bundle, 'apns-push-type': voip ? 'voip' : 'alert', 'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + (voip ? 40 : 86_400)),
      ...(opts.collapseId ? { 'apns-collapse-id': opts.collapseId.slice(0, 64) } : {}),
      'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
    });
    let status = 0, data = '';
    req.setTimeout(10_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
    req.on('response', (h) => { status = Number(h[':status']); });
    req.setEncoding('utf8');
    req.on('data', (d) => (data += d));
    req.on('end', () => resolve({ status, body: data }));
    req.on('error', reject);
    req.on('close', () => { if (!status) reject(new Error('APNs cerró sin respuesta')); });
    req.end(body);
  });
  let r: { status: number; body: string };
  try { r = await exec(); } catch (e: any) {
    // Una conexión vieja cerrada por Apple: un reintento con conexión nueva.
    sessions.delete(apnsHost(environment));
    try { r = await exec(); } catch (e2: any) { return { ok: false, invalidToken: false, error: `apns_network: ${e2?.message ?? e?.message}` }; }
  }
  if (r.status === 200) return { ok: true };
  let reason = '';
  try { reason = JSON.parse(r.body).reason ?? ''; } catch {}
  if (r.status === 400 && reason === 'DeviceTokenNotForTopic' && cfg.legacyBundleId) {
    // Token de la app publicada con el nombre anterior.
    try { r = await exec(cfg.legacyBundleId); } catch (e: any) { return { ok: false, invalidToken: false, error: `apns_network: ${e?.message}` }; }
    if (r.status === 200) return { ok: true };
    reason = '';
    try { reason = JSON.parse(r.body).reason ?? ''; } catch {}
  }
  if (r.status === 403 && /ProviderToken/.test(reason)) apnsJwt = null;
  const invalid = r.status === 410 || (r.status === 400 && ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason));
  return { ok: false, invalidToken: invalid, error: `apns_${r.status}${reason ? `_${reason}` : ''}` };
}

// ---------- FCM HTTP v1 ----------
interface FcmConfig { projectId: string; clientEmail: string; key: KeyObject; tokenUri: string }
let fcmCfg: FcmConfig | null | undefined;

export function fcmConfig(): FcmConfig | null {
  if (fcmCfg !== undefined) return fcmCfg;
  const raw = process.env.FCM_SERVICE_ACCOUNT || (process.env.FCM_SERVICE_ACCOUNT_PATH ? readFileSync(process.env.FCM_SERVICE_ACCOUNT_PATH, 'utf8') : '');
  if (!raw) {
    console.warn('[push] FCM sin configurar (FCM_SERVICE_ACCOUNT_PATH o FCM_SERVICE_ACCOUNT): los tokens de Android se guardan pero no se envían');
    return (fcmCfg = null);
  }
  const sa = JSON.parse(raw);
  return (fcmCfg = {
    projectId: sa.project_id, clientEmail: sa.client_email, key: createPrivateKey(String(sa.private_key)),
    tokenUri: sa.token_uri || 'https://oauth2.googleapis.com/token',
  });
}

let fcmAccess: { token: string; exp: number } | null = null;
async function fcmAccessToken(cfg: FcmConfig): Promise<string> {
  if (fcmAccess && Date.now() < fcmAccess.exp - 60_000) return fcmAccess.token;
  const iat = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: cfg.clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: cfg.tokenUri, iat, exp: iat + 3600 }));
  const sig = sign('sha256', Buffer.from(`${head}.${claims}`), cfg.key);
  const res = await fetch(cfg.tokenUri, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${b64url(sig)}` }),
    signal: AbortSignal.timeout(10_000),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`fcm_oauth_${res.status}`);
  fcmAccess = { token: j.access_token, exp: Date.now() + Number(j.expires_in ?? 3600) * 1000 };
  return fcmAccess.token;
}

/** Mensaje de DATOS (sin `notification`): la app arma la notificación con su canal, MessagingStyle y burbuja. */
export async function sendFcm(token: string, data: Record<string, string>, opts: { collapseKey?: string; ttl?: string } = {}): Promise<PushResult> {
  const cfg = fcmConfig();
  if (!cfg) return { ok: false, invalidToken: false, error: 'fcm_not_configured' };
  const host = process.env.FCM_HOST || 'https://fcm.googleapis.com';
  const send = async () => fetch(`${host}/v1/projects/${encodeURIComponent(cfg.projectId)}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await fcmAccessToken(cfg)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, data, android: { priority: 'high', ttl: opts.ttl ?? '86400s', ...(opts.collapseKey ? { collapse_key: opts.collapseKey } : {}) } } }),
    signal: AbortSignal.timeout(10_000),
  });
  let res: Response;
  try {
    res = await send();
    if (res.status === 401) { fcmAccess = null; res = await send(); }
  } catch (e: any) { return { ok: false, invalidToken: false, error: `fcm_network: ${e?.message}` }; }
  if (res.ok) return { ok: true };
  const j: any = await res.json().catch(() => ({}));
  const code: string = (j?.error?.details ?? []).map((d: any) => d?.errorCode).find(Boolean) ?? j?.error?.status ?? '';
  const invalid = code === 'UNREGISTERED' || (res.status === 404 && code === 'NOT_FOUND');
  return { ok: false, invalidToken: invalid, error: `fcm_${res.status}${code ? `_${code}` : ''}` };
}


// ---------- Web Push (VAPID + aes128gcm) ----------
interface WebPushConfig { publicKey: string; key: KeyObject; subject: string }
let webCfg: WebPushConfig | null | undefined;

/** WEBPUSH_VAPID_PUBLIC (65 bytes sin comprimir, base64url) y WEBPUSH_VAPID_PRIVATE (32 bytes, base64url). */
export function webPushConfig(): WebPushConfig | null {
  if (webCfg !== undefined) return webCfg;
  const pub = process.env.WEBPUSH_VAPID_PUBLIC ?? '', priv = process.env.WEBPUSH_VAPID_PRIVATE ?? '';
  if (!pub || !priv) {
    console.warn('[push] Web Push sin configurar (WEBPUSH_VAPID_PUBLIC y WEBPUSH_VAPID_PRIVATE): los navegadores no reciben avisos con la pestaña cerrada');
    return (webCfg = null);
  }
  const raw = Buffer.from(pub, 'base64url');
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33, 65)), d: priv } });
  return (webCfg = { publicKey: pub, key, subject: process.env.WEBPUSH_SUBJECT || 'mailto:admin@chaggu.com' });
}

/** Servicios de push de los navegadores: el servidor solo hace POST a estos (nunca a una URL cualquiera). */
export function allowedPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:' || u.port) return false;
    const h = u.hostname;
    return h === 'fcm.googleapis.com' || h === 'android.googleapis.com' || h === 'web.push.apple.com'
      || h.endsWith('.push.apple.com') || h.endsWith('.push.services.mozilla.com') || h.endsWith('.notify.windows.com');
  } catch { return false; }
}

const vapidJwts = new Map<string, { token: string; exp: number }>();
function vapidJwt(cfg: WebPushConfig, audience: string, now = Date.now()) {
  const hit = vapidJwts.get(audience);
  if (hit && hit.exp - now > 60 * 60_000) return hit.token;
  const exp = Math.floor(now / 1000) + 12 * 3600;
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({ aud: audience, exp, sub: cfg.subject }));
  const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: cfg.key, dsaEncoding: 'ieee-p1363' });
  const token = `${head}.${claims}.${b64url(sig)}`;
  vapidJwts.set(audience, { token, exp: exp * 1000 });
  return token;
}

/** Cifra el cuerpo para una suscripción (RFC 8291, un solo registro aes128gcm). */
export function encryptWebPush(p256dh: string, auth: string, payload: Buffer, salt = randomBytes(16)) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const uaPublic = Buffer.from(p256dh, 'base64url'), authSecret = Buffer.from(auth, 'base64url');
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** token = JSON de la suscripción del navegador: {endpoint, keys: {p256dh, auth}}. */
export async function sendWebPush(token: string, payload: object, opts: { urgency?: 'high' | 'normal'; ttl?: number } = {}): Promise<PushResult> {
  const cfg = webPushConfig();
  if (!cfg) return { ok: false, invalidToken: false, error: 'webpush_not_configured' };
  let sub: { endpoint: string; keys: { p256dh: string; auth: string } };
  try { sub = JSON.parse(token); } catch { return { ok: false, invalidToken: true, error: 'webpush_bad_subscription' }; }
  if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth || !allowedPushEndpoint(sub.endpoint)) return { ok: false, invalidToken: true, error: 'webpush_bad_subscription' };
  let body: Buffer;
  try { body = encryptWebPush(sub.keys.p256dh, sub.keys.auth, Buffer.from(JSON.stringify(payload))); } catch { return { ok: false, invalidToken: true, error: 'webpush_bad_keys' }; }
  let res: Response;
  try {
    res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        authorization: `vapid t=${vapidJwt(cfg, new URL(sub.endpoint).origin)}, k=${cfg.publicKey}`,
        'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream',
        ttl: String(opts.ttl ?? 86_400), urgency: opts.urgency ?? 'high',
      },
      body, redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
  } catch (e: any) { return { ok: false, invalidToken: false, error: `webpush_network: ${e?.message}` }; }
  if (res.status >= 200 && res.status < 300) return { ok: true };
  return { ok: false, invalidToken: res.status === 404 || res.status === 410, error: `webpush_${res.status}` };
}

/** Solo para pruebas: olvida la configuración y los tokens en caché. */
export function resetPushConfig() { apnsCfg = undefined; fcmCfg = undefined; webCfg = undefined; vapidJwts.clear(); apnsJwt = null; fcmAccess = null; closePushConnections(); }
