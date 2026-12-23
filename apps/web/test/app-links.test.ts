import { afterEach, describe, expect, it, vi } from 'vitest';
import { appLink, convLink, desktopTarget, internalPath, messageLink, publicOrigin, repairLegacyLink, sharedPath, taskLink, workspaceLink } from '../src/app-links.ts';

const host = 'https://app.chaggu.com';
const id = '12345678-abcd-4321-bbca-123456789012';
const path = `/c/${id}?m=2`;
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('Copiar y compartir', () => {
  it.each(['tauri://localhost', 'https://tauri.localhost', 'http://tauri.localhost', 'capacitor://localhost', 'null', host, 'https://app.tiecoms.com'])('usa el origen de la app desde %s', (origin) => {
    vi.stubEnv('VITE_API_ORIGIN', '');
    vi.stubGlobal('location', { origin });
    expect(messageLink({ conversationId: id, seq: 2 })).toBe(host + path);
    expect(convLink(id)).toBe(host + '/c/' + id);
    expect(workspaceLink(id)).toBe(host + '/w/' + id);
    expect(taskLink(id)).toBe(host + '/asuntos?issue=' + id);
    expect(appLink('/invite/token')).toBe(host + '/invite/token');
    expect(appLink('/signup?org=token')).toBe(host + '/signup?org=token');
  });
  it('respeta servidores de prueba y no publica credenciales ni el origen de Tauri', () => {
    expect(publicOrigin('tauri://localhost', 'https://sandbox.example.test/')).toBe('https://sandbox.example.test');
    expect(publicOrigin('http://localhost:5173', '')).toBe('http://localhost:5173');
    expect(publicOrigin('tauri://localhost', 'https://user@bad.example')).toBe(host);
    expect(publicOrigin('null', 'https://tauri.localhost/')).toBe(host);
  });
});

describe('Destino compartido', () => {
  it.each(['tauri://localhost', 'https://tauri.localhost', 'http://tauri.localhost'])('recupera texto histórico de %s', (origin) => {
    vi.stubGlobal('location', { origin: host });
    expect(repairLegacyLink(origin + path)).toBe(host + path);
    expect(internalPath(origin + path)).toBe(path);
    expect(internalPath(origin + '/w/uno')).toBe('/w/uno');
    expect(internalPath(origin + '/auth/sso?code=a')).toBeNull();
  });
  it('conserva el mensaje, la tarea y el prefijo de despliegue al entrar', () => {
    expect(sharedPath('/c/' + id, '?m=2')).toBe(path);
    expect(sharedPath('/c/' + id, '?issue=t-3')).toBe('/c/' + id + '?issue=t-3');
    expect(sharedPath('/asuntos', '?issue=t-3')).toBe('/asuntos?issue=t-3');
    expect(internalPath(host + '/equipo' + path, '/equipo')).toBe(path);
    expect(internalPath('https://www.tiecoms.com' + path)).toBe(path);
  });
  it('lleva a una comunidad y a lo que tiene adentro, sin pasar por un escritorio que no la conoce', () => {
    for (const to of ['/comunidad/c1', '/comunidad/c1/personas', '/comunidad/c1/empresas', '/comunidad/c1/anonimo/r1/p1?c=x9', '/comunidad/c1/tablero', '/comunidad/c1/tablero/b1?c=t2', '/comunidad/c1/tienda', '/comunidad/c1/tienda/i1']) {
      expect(internalPath(host + to)).toBe(to);
      expect(desktopTarget(new URL(host + to), 'Macintosh', 0, 'navigate')).toBeNull();
    }
    for (const no of ['/comunidad', '/comunidad/c1/otra', '/comunidad/c1/anonimo/r1/p1/x', '/comunidad/c1?nuevo=grupo', '/comunidad/c1/tienda/i1?c=a%2Fb']) expect(internalPath(host + no)).toBeNull();
  });
  it.each(['https://app.chaggu.com.fake.test', 'https://app.chaggu.com@fake.test', 'https://evil@app.chaggu.com',
    'https://app.chaggu.com:444', 'tauri://elsewhere', 'http://app.chaggu.com', 'https://tauri.localhost.test'])('no intercepta %s', (origin) => {
    expect(internalPath(origin + path)).toBeNull();
  });
  it.each(['/auth/sso?code=secret', '/invite/secret', '/signup?org=secret', '/c/a?m=0', '/c/a?m=-2', '/c/a?m=1e4',
    '/c/a?m=9007199254740993', '/c/a?m=2&m=3', '/c/a?m=2&next=https://x', '/c/a/b', '/c/%2Fevil',
    '/asuntos?issue=a%2Fb', '/autorizar-ia', '/archivo/token', '/c/a#web'])('no envía al escritorio %s', (route) => {
    expect(desktopTarget(new URL(host + route), 'Macintosh', 0, 'navigate')).toBeNull();
  });
});

describe('Orden de apertura', () => {
  const url = new URL(host + path);
  it('intenta el protocolo registrado solo al llegar al enlace en Mac y Windows', () => {
    expect(desktopTarget(url, 'Macintosh', 0, 'navigate')).toBe('chaggu:/' + path);
    expect(desktopTarget(url, 'Windows NT 10.0', 5, 'navigate')).toBe('chaggu:/' + path);
    expect(desktopTarget(new URL(host + '/w/abc'), 'Macintosh', 0, 'navigate')).toBe('chaggu://w/abc');
    expect(desktopTarget(new URL(host + '/asuntos?issue=abc'), 'Windows NT', 0, 'navigate')).toBe('chaggu://asuntos?issue=abc');
  });
  it('deja que el sistema móvil decida y no relanza al recargar o volver', () => {
    for (const ua of ['iPhone', 'Macintosh', 'Android', 'Linux', 'iPad']) expect(desktopTarget(url, ua, 5, 'navigate')).toBeNull();
    for (const kind of ['reload', 'back_forward', 'prerender']) expect(desktopTarget(url, 'Macintosh', 0, kind)).toBeNull();
    expect(desktopTarget(new URL('https://tauri.localhost' + path), 'Windows NT', 0, 'navigate')).toBeNull();
  });
});

describe('Chat abierto', () => {
  it('repite el salto en el panel correcto sin duplicar la entrada ni repetir el retorno de login', async () => {
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    vi.stubGlobal('location', new URL(host + path));
    const { navigate, onRoute, followSharedLink } = await import('../src/router.ts');
    const jump = vi.fn(), other = vi.fn();
    const off = onRoute('/c/' + id, jump);
    const offOther = onRoute('/c/otro', other);
    const click = { button: 0, currentTarget: { href: host + path, hasAttribute: () => false }, preventDefault: vi.fn() };
    const follow = (event: typeof click & { metaKey?: boolean }) =>
      followSharedLink(event as unknown as Parameters<typeof followSharedLink>[0]);
    navigate(path, true);
    follow({ ...click, metaKey: true });
    follow({ ...click, currentTarget: { ...click.currentTarget, href: 'https://example.test' + path } });
    expect(jump).not.toHaveBeenCalled();
    expect(click.preventDefault).not.toHaveBeenCalled();
    follow(click);
    expect(click.preventDefault).toHaveBeenCalledOnce();
    expect(jump).toHaveBeenCalledOnce();
    browser.dispatchEvent(new Event('popstate'));
    expect(jump).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
    off();
    offOther();
    navigate(path);
    expect(jump).toHaveBeenCalledTimes(2);
  });
});
