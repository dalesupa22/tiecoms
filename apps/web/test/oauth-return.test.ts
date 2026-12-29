import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Conectar una cuenta: en la app de escritorio el permiso se da en el navegador y la vuelta llega con la pantalla ya abierta. */
const here = vi.hoisted(() => {
  const place = { pathname: '/correo', search: '', went: [] as string[], assign(u: string) { this.went.push(u); } };
  const history = { state: null, go(to: string) { const [p, q] = to.split('?'); place.pathname = p!; place.search = q ? `?${q}` : ''; }, pushState(_: unknown, __: string, to: string) { this.go(to); }, replaceState(_: unknown, __: string, to: string) { this.go(to); } };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: place })); vi.stubGlobal('location', place); vi.stubGlobal('history', history);
  vi.stubGlobal('document', { activeElement: null, documentElement: { dataset: {} }, addEventListener() {} }); vi.stubGlobal('HTMLElement', class {});
  return { place, desktop: false, said: [] as string[] };
});
vi.mock('../src/app-client.ts', () => ({ get isDesktop() { return here.desktop; } }));
vi.mock('../src/menu.tsx', () => ({ toast: (x: string) => here.said.push(x) }));
vi.mock('../src/i18n.ts', () => ({ t: (k: string) => k }));
const { navigate } = await import('../src/router.ts');
const { onOauthReturn } = await import('../src/oauth-return.ts');

beforeEach(() => { here.place.pathname = '/correo'; here.place.search = ''; here.place.went = []; here.said = []; });

describe('la vuelta', () => {
  it('se mira al abrir la pantalla y también si ya estaba abierta', () => {
    const seen: string[] = [], off = onOauthReturn('/correo', () => seen.push(here.place.search));
    expect(seen).toEqual(['']);
    navigate('/correo?mail=1&provider=google&receipt=abc'); expect(seen).toEqual(['', '?mail=1&provider=google&receipt=abc']);
    navigate('/teams?teams=1&receipt=x'); expect(seen).toHaveLength(2);
    off(); navigate('/correo?mail=1&error=cancelled'); expect(seen).toHaveLength(2);
  });
});

describe('la ida', () => {
  const load = async (desktop: boolean) => { here.desktop = desktop; vi.resetModules(); return import('../src/oauth-return.ts'); };
  it('la web se va en la misma pestaña; el escritorio dice que sigue en el navegador', async () => {
    const web = await load(false); web.leaveTo('https://example.com/permiso'); expect([web.OAUTH_FROM, here.said]).toEqual(['web', []]);
    const app = await load(true); app.leaveTo('https://example.com/permiso'); expect([app.OAUTH_FROM, here.said]).toEqual(['desktop', ['auth.ssoInBrowser']]);
    expect(here.place.went).toEqual(['https://example.com/permiso', 'https://example.com/permiso']);
  });
});
