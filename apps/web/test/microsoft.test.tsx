import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO } from '@tiecoms/contracts';

/** A quién le salen el correo y Teams, y la aprobación del administrador en Microsoft (docs/CORREO.md). */
const here = vi.hoisted(() => {
  const place = { pathname: '/microsoft', search: '', hash: '', href: 'http://localhost/microsoft', origin: 'http://localhost', hostname: 'localhost' };
  const nothing = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: place, history: { replaceState() {} } };
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, visibilityState: 'visible', title: '' }); vi.stubGlobal('window', nothing); for (const [k, v] of Object.entries(nothing)) vi.stubGlobal(k, v);
  return { place, data: null as unknown as BootstrapDTO };
});
vi.mock('../src/app-client.ts', async (real) => ({ ...(await real<object>()), client: { getSessionIdentity: () => 'yo', getState: () => ({ data: here.data }), subscribeWaPrivacy() {}, isWaChatVisible: () => true, subscribe: () => () => {} }, useClient: (f: (s: unknown) => unknown) => f({ data: here.data }) }));

const { canMail, mailOn } = await import('../src/canales-base.ts');
const { parse } = await import('../src/router.ts');
const { setLang } = await import('../src/i18n.ts');
const { ConnectCards } = await import('../src/screens/Mail.tsx');
const { MsAdmin } = await import('../src/screens/MsAdmin.tsx');
const { default: MicrosoftScreen } = await import('../src/screens/Microsoft.tsx');
const of = (features: object | undefined) => ({ me: { id: 'yo' }, features }) as unknown as BootstrapDTO;
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '’').replace(/\s+/g, ' ').trim();
const at = (search: string) => { here.place.search = search; return renderToStaticMarkup(<MicrosoftScreen />); };

beforeEach(async () => { await setLang('es'); });
afterEach(async () => { here.place.search = ''; await setLang('es'); });

describe('a quién le sale el correo', () => {
  it('a cada persona según el servidor; uno de antes, que no lo dice, lo deja para todos', () => {
    expect([of(undefined), of({ mail: false, mailbox: true }), of({ mail: true, mailbox: false }), of({ mail: true, mailbox: true }), of({ mail: true })].map(canMail)).toEqual([false, false, false, true, true]);
    expect(canMail(null)).toBe(false);
    here.data = of({ mail: true, mailbox: false }); expect(mailOn()).toBe(false);
    here.data = of({ mail: true }); expect(mailOn()).toBe(true);
  });
  it('a quien no le toca todavía se le dice una vez y en su idioma, sin botones', async () => {
    const shut = { available: false, closed: true, unavailableReason: 'del servidor' }, both = [box('google', shut), box('microsoft', shut)];
    expect(cards(both)).toBe('<p class="muted">Todavía estamos probando esto con pocas empresas y aún no está abierto para la tuya.</p>');
    await setLang('en'); expect(text(cards(both))).toBe('We are still trying this out with a few companies, and it is not open to yours yet.');
    // Con una de antes, esa se queda.
    expect(cards([box('google', { status: 'active', accountEmail: 'a@example.com' }), box('microsoft', shut)])).toContain('a@example.com');
  });
});

const box = (provider: 'google' | 'microsoft', more: object = {}) => ({ provider, label: provider === 'google' ? 'Gmail' : 'Outlook', available: true, unavailableReason: null, status: 'none', accountEmail: null, accounts: [], ...more }) as never;
const cards = (list: never[], admin?: boolean) => renderToStaticMarkup(<ConnectCards list={list} stuck={admin ? 'admin_consent' : null} reload={() => {}} />);

describe('las casillas de Google', () => {
  const missed = (list: never[]) => renderToStaticMarkup(<ConnectCards list={list} stuck="missing_permission" reload={() => {}} />);
  it('se avisa antes, y si faltó una se dice en la tarjeta de Gmail', async () => {
    expect(text(cards([box('google')]))).toContain('marca todas las casillas'); expect(text(cards([box('microsoft')]))).not.toContain('casillas');
    const now = missed([box('google'), box('microsoft')]);
    expect(now).toContain('role="alert"'); expect(now.match(/Faltó marcar una casilla/g)).toHaveLength(1); expect(text(now)).not.toContain('marca todas las casillas');
    // Con Gmail ya conectado, la tarjeta sigue diciendo con qué cuenta.
    expect(missed([box('google', { status: 'active', accountEmail: 'a@example.com' })])).not.toContain('Faltó');
    await setLang('en'); expect(text(missed([box('google')]))).toContain('left unticked');
  });
});

describe('cuando Microsoft pide un administrador', () => {
  it('en Outlook es una línea; si acaba de pasar, dice qué hacer y da el enlace', () => {
    const quiet = cards([box('google'), box('microsoft')]);
    expect(quiet).toContain('¿Microsoft te pide un administrador?'); expect(quiet).not.toContain('Copiar enlace');
    const now = cards([box('google'), box('microsoft')], true);
    expect(now).toContain('role="alert"'); expect(text(now)).toContain('Falta que tu empresa lo apruebe'); expect(now).toContain('Copiar enlace'); expect(now).toContain('href="http://localhost/microsoft"');
  });
  it('no sale con Outlook conectado, si no se puede conectar o si solo hay Gmail', () => {
    for (const list of [[box('google'), box('microsoft', { status: 'active' })], [box('google'), box('microsoft', { available: false, unavailableReason: 'No' })], [box('google')]]) expect(cards(list, true)).not.toMatch(/administrador|Copiar enlace/);
  });
  it('en inglés también', async () => { await setLang('en'); expect(text(renderToStaticMarkup(<MsAdmin asked />))).toContain('Your company needs to approve it'); });
});

describe('la página del administrador', () => {
  it('se abre sin cuenta y tiene su dirección', () => { expect(parse('/microsoft')).toEqual({ name: 'microsoft' }); });
  it('dice qué va a aprobar, con el nombre que tiene en Microsoft, y lleva allá', () => {
    const html = at(''), seen = text(html);
    expect(html).toMatch(/<a class="btn primary msa-go" href="[^"]*\/api\/v1\/auth\/microsoft\/approve">Aprobar en Microsoft<\/a>/);
    for (const x of ['Mail.ReadWrite, Mail.Send', 'Chat.ReadWrite', 'Calendars.ReadWrite', 'User.Read', 'Aprobar no conecta a nadie', 'no está verificada', 'Aplicaciones empresariales']) expect(seen).toContain(x);
  });
  it('a la vuelta cuenta cómo quedó, y deja intentar otra vez si no se pudo', () => {
    expect(text(at('?ok=1'))).toContain('Listo, tu empresa ya lo aprobó'); expect(at('?ok=1')).not.toContain('msa-go');
    for (const [q, say] of [['cancelled', 'No se aprobó'], ['expired', 'en otro navegador'], ['failed', 'Microsoft no lo aceptó'], ['<b>x', 'Microsoft no lo aceptó']] as const) { const html = at(`?error=${encodeURIComponent(q)}`); expect(text(html)).toContain(say); expect(html).toContain('Intentar otra vez'); }
    expect(at('?error=off')).not.toContain('msa-go'); expect(text(at('?error=off'))).toContain('Ahora no se puede');
  });
  it('en inglés también', async () => { await setLang('en'); expect(text(at(''))).toContain('Approve chaggu for your company'); });
});
