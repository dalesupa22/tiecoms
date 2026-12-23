import { afterEach, expect, it, vi } from 'vitest';

// «Activo hoy» en Administrar empresa: del servidor solo llega el día, y se cuenta en los días de quien mira (CH125).
vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} }); });
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => ({}), subscribe: () => () => {} }, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: () => null }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p, useRoute: () => '/' }));
// Lo demás de esa pantalla (formularios, fotos, el visor) no hace falta para contar días.
for (const x of ['screens/ShowForm', 'screens/WaCompanies', 'screens/Invitations', 'showcase-ui']) vi.doMock(`../src/${x}.tsx`, () => Object.fromEntries('Block ContactsField CoverField GalleryField OffersField PapersField SiteField SiteImport showLack CompanyLogo asCompany UnsentInvites Banner Gallery LongText Offers Sites photoSrc'.split(' ').map((n) => [n, () => null])));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: vi.fn() }));
const { ago } = await import('../src/screens/CompanyAdmin.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');
afterEach(() => { vi.useRealTimers(); });

it('cambia a medianoche, no a las 24 horas', () => {
  vi.useFakeTimers();
  for (const hour of ['00:01', '12:00', '23:59']) {
    vi.setSystemTime(new Date(`2026-12-23T${hour}:00`));
    expect([ago('2026-12-23'), ago('2026-12-22'), ago('2026-12-20')]).toEqual(['activo hoy', 'ayer', 'hace 3 d']);
    // Quien está en otra zona puede recibir un día que aquí todavía no llega.
    expect(ago('2026-12-24')).toBe('activo hoy');
  }
});
it('sin dato no dice nada', () => expect([ago(null), ago(undefined)]).toEqual(['', '']));
