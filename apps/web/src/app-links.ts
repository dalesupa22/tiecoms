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
export function sharedPath(path: string, search: string): string | null {
  const params = new URLSearchParams(search);
  const chat = /^\/c\/[\w-]+$/.test(path);
  if (!params.size && (chat || /^\/w\/[\w-]+$/.test(path))) return path;
  if (params.size !== 1) return null;
  const seq = messageNumber(params.get('m'));
  if (chat && seq) return `${path}?m=${seq}`;
  const issue = params.get('issue');
  if ((chat || path === '/asuntos') && issue && /^[\w-]+$/.test(issue)) return `${path}?issue=${issue}`;
  return null;
}

const LEGACY = /^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)\//i;

/** Los links históricos solo se recuperan en los orígenes exactos de Tauri. */
export function internalPath(href: string, base = BASE): string | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (url.username || url.password || url.port || url.hash || href.includes('\\')) return null;
  if (!LEGACY.test(href) && !(url.protocol === 'https:' && APP_HOSTS.test(url.hostname))) return null;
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
  return path ? `chaggu://${path.slice(1)}` : null;
}
