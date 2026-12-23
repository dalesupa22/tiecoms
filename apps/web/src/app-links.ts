import type { MessageDTO } from '@tiecoms/contracts';

export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
const APP = 'https://app.chaggu.com';
const APP_HOSTS = /^(?:(?:app|www)\.)?(?:chaggu|tiecoms)\.com$/;

/** El origen del WebView es privado (tauri://localhost en Mac, http(s)://tauri.localhost en Windows). */
export function publicOrigin(page = location.origin, configured = import.meta.env.VITE_API_ORIGIN) {
  for (const raw of [configured, page]) {
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (!/^https?:$/.test(url.protocol) || url.hostname === 'tauri.localhost' || url.username || url.password) continue;
      if (APP_HOSTS.test(url.hostname)) return APP;
      // Los entornos web de desarrollo y prueba conservan su propio servidor.
      return url.origin;
    } catch { /* Algunos WebViews devuelven "null". */ }
  }
  return APP;
}

export const appLink = (path: string) => `${publicOrigin()}${BASE}${path}`;
export const convLink = (id: string) => appLink(`/c/${id}`);
export const messageLink = (m: Pick<MessageDTO, 'conversationId' | 'seq'>) => `${convLink(m.conversationId)}?m=${m.seq}`;
export const workspaceLink = (id: string) => appLink(`/w/${id}`);
export const taskLink = (id: string) => appLink(`/asuntos?issue=${encodeURIComponent(id)}`);

export function messageNumber(value: string | null) {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const seq = Number(value);
  return Number.isSafeInteger(seq) ? seq : null;
}

// Solo destinos compartibles. Nunca pasar por el protocolo del escritorio códigos de acceso,
// tokens de invitados, retornos de OAuth ni parámetros arbitrarios de un enlace pegado.
const COMMUNITY = /^\/comunidad\/[\w-]+(?:\/personas|\/empresas|\/(?:tablero|tienda)(?:\/[\w-]+)?|\/anonimo(?:\/[\w-]+){0,2})?$/;
export function sharedPath(path: string, search: string): string | null {
  const params = new URLSearchParams(search);
  const chat = /^\/c\/[\w-]+$/.test(path), community = COMMUNITY.test(path);
  if (!params.size && (chat || community || /^\/w\/[\w-]+$/.test(path))) return path;
  if (params.size !== 1) return null;
  // Un comentario dentro de una publicación, o una tarjeta de un tablero.
  const inner = params.get('c');
  if (community && inner && /^[\w-]+$/.test(inner)) return `${path}?c=${inner}`;
  const seq = messageNumber(params.get('m'));
  if (chat && seq) return `${path}?m=${seq}`;
  const issue = params.get('issue');
  if ((chat || path === '/asuntos') && issue && /^[\w-]+$/.test(issue)) return `${path}?issue=${issue}`;
  return null;
}

const LEGACY = /^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)\//i;
/** Solo al desarrollar: los enlaces que arma el servidor local también son de esta app. */
const LOCAL = import.meta.env.DEV && import.meta.env.MODE !== 'test';
const isLocal = (url: URL) => /(?:^|\.)localhost$/.test(url.hostname) && url.port === location.port;

/** Los links históricos solo se recuperan en los orígenes exactos de Tauri. */
export function internalPath(href: string, base = BASE): string | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const local = LOCAL && isLocal(url);
  if (url.username || url.password || (url.port && !local) || url.hash || href.includes('\\')) return null;
  if (!local && !LEGACY.test(href) && !(url.protocol === 'https:' && APP_HOSTS.test(url.hostname))) return null;
  const path = base && url.pathname.startsWith(base + '/') ? url.pathname.slice(base.length) : url.pathname;
  return sharedPath(path, url.search);
}

export function repairLegacyLink(href: string) {
  if (!LEGACY.test(href)) return href;
  const path = internalPath(href);
  return path ? appLink(path) : href;
}

/** Solo una entrada directa en navegador de escritorio. Los sistemas móviles ya asocian el HTTPS. */
export function desktopTarget(url: URL, userAgent: string, touchPoints: number, navigation: string) {
  if (navigation !== 'navigate' || url.hash || !['https://app.chaggu.com', 'https://app.tiecoms.com'].includes(url.origin)) return null;
  if (!/Windows NT|Macintosh/.test(userAgent) || /Android|Mobile|iPhone|iPad/.test(userAgent) ||
      (userAgent.includes('Macintosh') && touchPoints > 1)) return null;
  const path = internalPath(url.href);
  // Las comunidades se quedan en la web: un escritorio instalado antes no conoce esas pantallas.
  return path && !COMMUNITY.test(path.split('?')[0]!) ? `chaggu://${path.slice(1)}` : null;
}
