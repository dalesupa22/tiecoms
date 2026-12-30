import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO, MailThreadFullDTO } from '@tiecoms/contracts';
import type { Item } from '../src/canales.ts';

/** Quiénes están en un correo (docs/CORREO.md): a quién se puede tocar, qué se dice de cada quien y qué no se toca. Todo inventado. */
const state = vi.hoisted(() => {
  const nothing = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' } };
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, visibilityState: 'visible' }); vi.stubGlobal('window', nothing); for (const [k, v] of Object.entries(nothing)) vi.stubGlobal(k, v);
  return { data: null as unknown as BootstrapDTO, conversations: {}, topics: {}, waRevision: 0 };
});
const opened = vi.hoisted(() => ({ openMailPerson: vi.fn(), openWaPerson: vi.fn(), openPersonProfile: vi.fn(), openAttendees: vi.fn(), openRecipients: vi.fn(), openCompany: vi.fn() }));
vi.mock('../src/app-client.ts', async (real) => ({ ...(await real<object>()), client: { getSessionIdentity: () => 'yo', getState: () => state, subscribeWaPrivacy() {}, isWaChatVisible: () => true, mailFilePath: () => '/x', subscribe: () => () => {} }, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/minute-clock.ts', () => ({ useMinuteClock: () => 0 }));
vi.mock('../src/later.tsx', async (real) => ({ ...(await real<object>()), ...opened }));

const { put } = await import('../src/canales-base.ts');
const { mailItems, threadKey } = await import('../src/canales.ts');
const { Bubble, Crowd, callOf, cardOf, onDay } = await import('../src/screens/Canales.tsx');
const { Attendees, Recipients } = await import('../src/screens/Quienes.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');

const p = (email: string, name: string | null = null) => ({ email, name });
const ana = p('ana@andina.pe', 'Ana Torres'), rosa = p('rosa.vela@andina.pe', 'Rosa Vela'), rosa2 = p('rosa.vela@andina-dev.co', 'Rosa Vela'), luz = p('luz@sur.example', 'Luz S.'), eva = p('eva@mia.example', 'Eva Paz'), yo = p('yo@mia.example', 'Yo Mismo'), robot = p('no-reply@andina.pe', 'Avisos Andina'), desk = p('ventas@andina.pe', 'Ventas');
const T = (d: number) => `2026-01-${String(d).padStart(2, '0')}T15:00:00.000Z`, on = (d: number) => onDay(T(d));
const item = (id: string, day: number, from: typeof ana, to: (typeof ana)[], cc: (typeof ana)[] = [], more: object = {}) => ({ id, at: T(day), from, to, cc, text: `Mensaje ${id}`, trimmed: false, files: [], reactions: [], added: [], mine: from === yo, ours: false, ...more });
const REF = { provider: 'google' as const, id: 't1' };
const thread = (items: object[], people: object[], more: object = {}) => ({ ...REF, accountEmail: yo.email, subject: 'Cobro', mails: items.length, people, items, cut: false, reply: { to: [ana], cc: [rosa2, luz, eva], subject: 'Re: Cobro' }, lastId: 'm9', owed: false, ...more }) as unknown as MailThreadFullDTO;
const big = () => thread([item('1', 1, ana, [yo], [rosa, luz, desk]), item('2', 2, yo, [ana], [rosa, luz, eva], { added: [eva], bcc: [p('jefe@mia.example', 'Mi Jefe')] }), item('3', 3, ana, [yo], [rosa2, luz, eva], { again: [rosa2] }), item('4', 4, robot, [yo])], [ana, rosa, luz, desk, eva, rosa2, robot], { signs: { [ana.email]: { role: 'Tesorera', phones: [] } } });
const show = (th: MailThreadFullDTO) => put({ threads: { [threadKey(REF)]: { data: th, error: null, busy: false, at: 1 } } } as never);
/** Los renglones de la lista: cada uno con su nombre, y «→» si se puede tocar. */
const rows = (html: string) => [...html.matchAll(/<(button|div)[^>]*class="info-line"[^>]*>(.*?)<\/\1>/g)].map((m) => `${m[1] === 'button' ? '→ ' : ''}${[...m[2]!.matchAll(/<(?:b|span) class="(?:ellipsis|info-value|ch-moved)">([^<]*)</g)].map((x) => x[1]).join(' | ')}`);
const heads = (html: string) => [...html.matchAll(/class="info-sec-head">(.*?)<div class="info-box"/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
const names = (html: string) => [...html.matchAll(/<button[^>]*class="ch-name"[^>]*>([^<]*)</g)].map((m) => m[1]);

beforeEach(() => {
  for (const f of Object.values(opened)) f.mockReset();
  state.data = { me: { id: 'yo', name: 'Yo Mismo', primaryOrgId: 'mia' }, organizations: [{ id: 'mia', name: 'Mi Empresa', myRole: 'owner', verifiedDomain: 'mia.example' }, { id: 'sur', name: 'Sur Legal', verifiedDomain: 'sur.example' }], people: [{ id: 'yo', name: 'Yo Mismo', kind: 'human', orgId: 'mia' }, { id: 'luz', name: 'Luz Sáenz', kind: 'human', orgId: 'sur', title: 'Abogada' }, { id: 'gg', name: 'gg', kind: 'agent' }], conversations: [], features: { mail: true } } as unknown as BootstrapDTO;
  put({ book: { contacts: [{ id: '1', personId: 'luz', channel: 'mail', address: luz.email, label: 'work' }], chats: [], accounts: 1 }, threads: {} } as never); show(big());
});

describe('quiénes están en un correo', () => {
  it('por empresa, primero quien lleva la conversación, con lo que hace y lo que ha hecho; los míos al final', () => {
    const html = renderToStaticMarkup(<Attendees r={REF} />);
    expect(heads(html)).toEqual(['Andina 2 Toda su gente', 'Andina-dev Toda su gente', 'Sur Legal Toda su gente', 'Mi Empresa 2', 'Direcciones automáticas']);
    expect(rows(html)).toEqual([
      `→ Ana Torres | Tesorera | Escribió 2 veces, la última ${on(3)}`, '→ Ventas | Buzón de la empresa | Solo en copia · No está en el último correo',
      `→ Rosa Vela | Solo en copia | Cambió de correo ${on(3)}: rosa.vela@andina-dev.co.`, '→ Luz Sáenz | Abogada | Solo en copia',
      `Tú | Escribiste una vez, ${on(2)}`, `→ Eva Paz | Solo en copia · Entró ${on(2)}, por ti`,
      'Avisos Andina | no-reply@andina.pe',
    ]);
  });
  it('a quiénes les llegó un correo: lo mío no se toca, y la copia oculta solo la veo en los que yo mandé', () => {
    const html = renderToStaticMarkup(<Recipients r={REF} id="2" />);
    expect(heads(html)).toEqual(['De', 'Para', 'En copia 3', 'En copia oculta']);
    expect(rows(html)).toEqual(['Tú | yo@mia.example', '→ Ana Torres | ana@andina.pe', '→ Rosa Vela | rosa.vela@andina.pe', '→ Luz Sáenz | luz@sur.example', '→ Eva Paz | eva@mia.example', '→ Mi Jefe | jefe@mia.example']);
    expect(rows(renderToStaticMarkup(<Recipients r={REF} id="1" />))[1]).toBe('Tú | yo@mia.example');
    expect(renderToStaticMarkup(<Recipients r={REF} id="nada" />)).toContain('ya no está');
  });
  it('el botón dice cuántos somos, sin contar lo automático; con una sola persona no hace falta', () => {
    expect(renderToStaticMarkup(<Crowd r={REF} />)).toContain('aria-label="Quiénes están: 6 personas"');
    show(thread([item('1', 1, ana, [yo]), item('2', 2, robot, [yo])], [ana, robot])); expect(renderToStaticMarkup(<Crowd r={REF} />)).toBe('');
  });
});

describe('a quién se puede tocar', () => {
  const draw = (i: Item, more = {}) => renderToStaticMarkup(<Bubble d={state.data} i={i} cont={false} {...more} />), items = () => mailItems(big(), { contacts: [{ id: '1', personId: 'luz', channel: 'mail', address: luz.email, label: 'work' }], chats: [], accounts: 1 } as never, state.data);
  const said = (author: Item['author'], more: Partial<Item> = {}): Item => ({ id: 'x', channel: 'chaggu', at: T(1), mine: false, ours: false, author, text: 'Hola', files: [], reactions: [], ...more }) as Item;
  it('el nombre y la foto de quien escribió abren su ficha, con el hilo donde se le vio', () => {
    const [i] = items(); expect(names(draw(i!))).toEqual(['Ana Torres']);
    cardOf(state.data, i!)!(); expect(opened.openMailPerson).toHaveBeenCalledWith(ana, expect.objectContaining(REF)); expect(opened.openPersonProfile).not.toHaveBeenCalled();
  });
  it('quien ya está en chaggu abre la suya de siempre', () => {
    cardOf(state.data, said({ key: 'luz', name: 'Luz Sáenz', personId: 'luz' }, { conv: 'c1' }))!(); expect(opened.openPersonProfile).toHaveBeenCalledWith(expect.objectContaining({ id: 'luz' }), 'c1');
  });
  it('por WhatsApp se llega por su número; de Teams, si solo se sabe el nombre, a ningún lado', () => {
    cardOf(state.data, said({ key: 'Rosa', name: 'Rosa', phone: '573005550101' }, { channel: 'whatsapp' }))!(); expect(opened.openWaPerson).toHaveBeenCalledWith('573005550101', 'Rosa');
    expect(cardOf(state.data, said({ key: 'Rosa', name: 'Rosa' }, { channel: 'teams' }))).toBeUndefined();
  });
  it('nunca: yo, un robot, gg, ni quien escribió en anónimo', () => {
    const all = items(); expect([all[1], all[3]].map((i) => cardOf(state.data, i!))).toEqual([undefined, undefined]);
    const anon = said({ key: 'anon-7', name: 'Zorro Azul' }, { conv: 'c1' }); expect(cardOf(state.data, anon)).toBeUndefined(); expect(names(draw(anon))).toEqual([]); expect(draw(anon)).toContain('Zorro Azul');
    expect(cardOf(state.data, said({ key: 'gg', name: 'gg', personId: 'gg' }))).toBeUndefined();
  });
  it('en la tarjeta que ve todo el chat no se toca a nadie: la ficha es de lo mío', () => {
    expect(names(draw(items()[0]!, { chips: true }))).toEqual([]);
  });
  it('se nombra a cada quien por su primer nombre; al buzón de una empresa y a dos que se llaman igual, completos', () => {
    const desk = { email: 'soporte@andina.pe', name: 'Mesa de Ayuda' }, other = { email: 'ana@sur.example', name: 'Ana Paz' };
    expect(callOf(ana, [ana, luz])).toBe('Ana'); expect(callOf(desk, [ana, desk])).toBe('Mesa de Ayuda'); expect(callOf(ana, [ana, other])).toBe('Ana Torres');
  });
  it('lo que no vieron todos dice a quiénes les llegó, también si lo escribí yo', () => {
    const [hers, , mine] = [items()[0]!, items()[1]!, items()[1]!], aside = (i: Item, only: object[]) => ({ ...i, aside: 'x', only }) as Item;
    expect(draw(aside(hers, []), { alone: true })).toContain('solo a ti<'); expect(draw(aside(hers, [luz]), { alone: true })).toContain('solo a ti y a Luz<');
    expect(draw(aside(mine, [rosa]), { alone: true })).toContain('solo a Rosa<'); expect(draw(hers)).not.toContain('solo a');
  });
});
