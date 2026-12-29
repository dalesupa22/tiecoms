import { useEffect } from 'react';
import { isDesktop } from './app-client.ts';
import { t } from './i18n.ts';
import { toast } from './menu.tsx';
import { onRoute } from './router.ts';

/**
 * Conectar una cuenta (correo, Teams, reuniones). En la web, la pestaña va al proveedor y vuelve. En la app de escritorio el permiso se da en
 * el navegador, porque Google no deja en una ventana incrustada, y vuelve con un enlace chaggu:// a la misma pantalla, que sigue abierta:
 * por eso también se mira al navegar. La prueba quedó en esta ventana; el navegador no podría terminar.
 */
export const OAUTH_FROM = isDesktop ? 'desktop' as const : 'web' as const;
export function leaveTo(url: string) { location.assign(url); if (isDesktop) toast(t('auth.ssoInBrowser')); }
export function onOauthReturn(path: string, take: () => void) { take(); return onRoute(path, take); }
export const useOauthReturn = (path: string, take: () => void) => useEffect(() => onOauthReturn(path, take), []);
