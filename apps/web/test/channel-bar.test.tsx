import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConversationDTO } from '@tiecoms/contracts';

/** La fila de canales de un chat (CH140): cinco canales y seis temas no pueden verse como once botones. Todo inventado. */
const state = vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {}, addEventListener() {} }); return { who: 'yo', data: { me: { id: 'yo' }, people: [{ id: 'yo', name: 'Yo', kind: 'human' }, { id: 'ana', name: 'Ana Torres', kind: 'human' }], conversations: [], features: { mail: true, teams: true } }, conversations: {} }; });
vi.mock('../src/app-client.ts', () => ({ client: { getSessionIdentity: () => state.who, getState: () => state }, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/later.tsx', () => ({ ChannelSpot: () => <i>cuál</i>, ChannelBox: () => <i>caja de otro canal</i>, channelsHere: () => null }));
vi.mock('../src/menu.tsx', () => ({ openMenuAt: vi.fn() }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p }));
vi.mock('../src/ui.tsx', () => ({ directOtherId: () => 'ana', faceById: () => state.data.people[1] }));

const { ChannelComposer, ChannelTabs, dropsInto, useChannel } = await import('../src/screens/ChannelBar.tsx');
const { listKey, openTab, put } = await import('../src/canales-base.ts');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const conv = { id: 'dm', kind: 'direct', memberIds: ['yo', 'ana'], unread: 0 } as unknown as ConversationDTO;
const got = (chats: object[]) => ({ data: { numbers: [], chats, groups: [], accounts: [] }, error: null, busy: false, at: 1 }) as never, mail = (threads: object[]) => ({ data: { threads, next: null }, error: null, busy: false, at: 1 }) as never;
const one = (accountId: string, more = {}) => ({ accountId, jid: 'j', unread: 0, owed: null, ...more });
const Bar = ({ dock, off, add }: { dock?: boolean; off?: boolean; add?: boolean }) => { const ch = useChannel(conv, off); return <ChannelTabs conv={conv} ch={ch} dock={dock ? <i>temas</i> : undefined} add={add && <i>＋ Tema</i>} />; };
/** Lo que se lee, de izquierda a derecha: cada botón por su nombre, con «•» si tiene algo pendiente. */
const row = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>|<i>([^<]*)<\/i>/g)].map((m) => m[3] ?? `${m[1]}${m[2]!.includes('ch-dot') ? '•' : ''}`);
const draw = (dock = false) => row(renderToStaticMarkup(<Bar dock={dock} />));
const now = (x: string) => t('ch.switch', { name: x });

let n = 0;
beforeEach(() => { state.who = `yo${++n}`; Object.assign(conv, { unread: 0 }); });
const books = (more: object = {}) => put({ book: { contacts: [{ id: '1', personId: 'ana', channel: 'mail', address: 'ana@norte.example', label: 'work' }], chats: [], accounts: 1 }, waBook: { accounts: 1, people: ['ana'], chats: [], contacts: [] }, teamsBook: { status: 'active', people: ['ana'], chats: [], accounts: [] }, ...more } as never);

describe('la fila de canales', () => {
  it('quien no usa otros canales no ve nada nuevo: los temas quedan como siempre', () => {
    expect([draw(), draw(true)]).toEqual([[], ['temas']]);
  });
  it('sin temas salen con su nombre, chaggu de primero, y solo los que tienen algo', () => {
    books(); expect(draw()).toEqual(['chaggu', 'Todo', 'WhatsApp', 'Teams', 'Correo']);
    books({ teamsBook: null, waBook: { accounts: 0, people: ['ana'], chats: [], contacts: [] } }); expect(draw()).toEqual(['chaggu', 'Todo', 'Correo']);
  });
  it('con temas los canales se recogen en uno solo y la fila queda para los temas', () => {
    books(); expect(draw(true)).toEqual([now('chaggu'), 'temas']);
  });
  it('un chat que todavía no tiene temas deja crear el primero desde la fila, no solo desde ⋯', () => {
    const add = (more = {}) => row(renderToStaticMarkup(<Bar add {...more} />));
    books(); expect(add()).toEqual(['chaggu', 'Todo', 'WhatsApp', 'Teams', 'Correo', '＋ Tema']);
    // Con temas ya viene en la fila de ellos, y en otro canal no hay temas.
    expect(add({ dock: true })).toEqual([now('chaggu'), 'temas']);
    openTab('dm', 'mail'); expect(add()).toEqual(['chaggu', 'Todo', 'WhatsApp', 'Teams', 'Correo']);
  });
  it('en otro canal la fila es para lo de ese canal, y a chaggu se vuelve de un toque', () => {
    books(); openTab('dm', 'teams'); put({ teams: { [listKey('chat', 'dm')]: got([one('teams')]) } });
    expect(draw(true)).toEqual(['chaggu', now('Teams'), 'cuál']);
    // Si todavía no hay qué escoger adentro, no hay por qué recogerlos.
    openTab('dm', 'mail'); expect(draw(true)).toEqual(['chaggu', 'Todo', 'WhatsApp', 'Teams', 'Correo']);
  });
  it('un punto dice dónde falta contestar, recogidos o no; en el que se está viendo, no', () => {
    books(); put({ teams: { [listKey('chat', 'dm')]: got([one('teams', { owed: { at: '2026-12-28T10:00:00Z', text: '¿?' } })]) }, lists: { [listKey('chat', 'dm')]: mail([{ owed: false, last: { at: '2026-12-28T10:00:00Z' } }]) } });
    expect(draw()).toEqual(['chaggu', 'Todo', 'WhatsApp', 'Teams•', 'Correo']); expect(draw(true)).toEqual([`${now('chaggu')}•`, 'temas']);
    openTab('dm', 'teams'); Object.assign(conv, { unread: 2 }); expect(draw()).toEqual(['chaggu•', now('Teams'), 'cuál']);
  });
  it('si su ficha abierta al lado ya trajo algo más nuevo, el punto sale de ahí', () => {
    books(); put({ wa: { [listKey('chat', 'dm')]: got([one('a1')]), [listKey('person', 'ana')]: { ...(got([one('a1', { unread: 3 })]) as object), at: 5 } as never } });
    expect(draw()).toEqual(['chaggu', 'Todo', 'WhatsApp•', 'Teams', 'Correo']);
  });
  it('si se desconecta el canal que se veía, el chat vuelve a chaggu', () => {
    books(); openTab('dm', 'teams'); books({ teamsBook: { status: 'expired', people: ['ana'], chats: [], accounts: [] } });
    expect(draw(true)).toEqual([now('chaggu'), 'temas']);
  });
});

describe('la caja', () => {
  const box = (more: object) => renderToStaticMarkup(<ChannelComposer conv={conv} ch={{ on: true, mail: true, wa: true, teams: true, tab: 'chaggu', ...more } as never}><i>la de siempre</i></ChannelComposer>);
  it('en chaggu es la de siempre; la de otro canal, solo si se fue a contestar algo de allá', () => {
    expect(box({})).toBe('<i>la de siempre</i>');
    expect([box({ tab: 'teams' }), box({ thread: { provider: 'google', id: 't' } })]).toEqual(['<i>caja de otro canal</i>', '<i>caja de otro canal</i>']);
  });
  it('un archivo que se suelta en chaggu sale por chaggu', () => expect(dropsInto({} as Element, { tab: 'chaggu' } as never)).toBeNull());
});
