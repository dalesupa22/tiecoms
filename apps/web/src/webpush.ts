import { client, platform } from './app-client.ts';
import { navigate } from './router.ts';

/**
 * CH092: avisos fuera de la app y un solo aviso por mensaje.
 *  - Web Push: el navegador se suscribe (service worker, sw.js) y el servidor le manda los mensajes y reacciones aunque
 *    la pestaña esté en segundo plano, dormida o cerrada. Mientras la suscripción esté activa, la pestaña ya no crea
 *    notificaciones del sistema para mensajes: las muestra el service worker (si no, saldrían dos).
 *  - Presencia: la ventana le cuenta al servidor si está a la vista; el servidor avisa a todos mis clientes si la app
 *    de escritorio está abierta (`devices.desktop`) o hay una pestaña a la vista (`devices.webFocused`).
 *    Con el escritorio abierto avisa solo el escritorio; si estoy mirando la pestaña, el escritorio no avisa.
 */
export const devices = { desktop: false, webFocused: false };
export const webPush = { active: false };

/**
 * CH093: permiso del sistema operativo para que la app de escritorio muestre notificaciones (macOS: Notificaciones;
 * Windows: Notificaciones de la app). En la web siempre es 'unknown'. Solo con 'granted' el escritorio le quita el
 * aviso a la web; con 'denied' la web sigue avisando y el escritorio muestra una franja para activarlas.
 */
export type OsAlerts = 'granted' | 'denied' | 'unknown';
let osAlertsValue: OsAlerts = 'unknown';
const osAlertsListeners = new Set<(v: OsAlerts) => void>();
export const osAlerts = () => osAlertsValue;
export function setOsAlerts(v: OsAlerts) {
  if (v === osAlertsValue) return;
  osAlertsValue = v;
  client.setAlerts(v === 'granted');
  for (const f of osAlertsListeners) f(v);
}
export function onOsAlerts(f: (v: OsAlerts) => void) { osAlertsListeners.add(f); return () => { osAlertsListeners.delete(f); }; }

const isWeb = platform === 'web';
const lookingAtIt = () => document.visibilityState === 'visible' && document.hasFocus();

const toKey = (b64: string) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

let pending: Promise<void> | null = null;
let retryAt = 0;
/** Reintento de la suscripción Web Push tras un fallo (al traer la ventana al frente). */
function retryWebPush() {
  if (!retryAt || Date.now() < retryAt || webPush.active) return;
  retryAt = 0;
  void ensureWebPush();
}
/** Suscribe este navegador (si hay permiso de avisos) y le pasa la suscripción al servidor. */
export function ensureWebPush(): Promise<void> {
  if (!isWeb || !import.meta.env.PROD || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return Promise.resolve();
  if (Notification.permission !== 'granted') { webPush.active = false; return Promise.resolve(); }
  return (pending ??= (async () => {
    try {
      const { key } = await client.request<{ key: string | null }>('/push/web-key');
      if (!key) return;
      const reg = await navigator.serviceWorker.ready;
      const appKey = toKey(key);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub.options.applicationServerKey, appKey)) { await sub.unsubscribe().catch(() => {}); sub = null; }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
      const j = sub.toJSON();
      await client.request('/push/web', { method: 'PUT', json: { endpoint: j.endpoint, keys: j.keys } });
      webPush.active = true;
    } catch (e) {
      webPush.active = false;
      console.warn('[webpush] no se pudo activar', e);
      // CH093: «push service error» (el navegador no llega a su servicio de push) suele ser pasajero: se reintenta al
      // volver a la ventana, como mucho cada 10 minutos.
      retryAt = Date.now() + 10 * 60_000;
    } finally { pending = null; }
  })());
}

let started = false;
export function initPresenceAndPush() {
  if (started) return;
  started = true;
  const report = () => { client.setFocused(lookingAtIt()); if (lookingAtIt()) retryWebPush(); };
  report();
  window.addEventListener('focus', report);
  window.addEventListener('blur', report);
  document.addEventListener('visibilitychange', report);
  if (!isWeb) return;
  // Clic en una notificación del service worker con la pestaña abierta: abre el chat aquí.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'chaggu.open' && typeof e.data.path === 'string') navigate(`/${e.data.path}`);
  });
  // Al iniciar sesión (o cambiar de cuenta) y al conceder el permiso de avisos.
  let me: string | null = null;
  client.subscribe(() => {
    const id = client.getState().data?.me.id ?? null;
    if (id && id !== me) { me = id; void ensureWebPush(); }
    if (!id) { me = null; webPush.active = false; }
  });
  void navigator.permissions?.query({ name: 'notifications' as PermissionName }).then((p) => { p.onchange = () => void ensureWebPush(); }).catch(() => {});
}
