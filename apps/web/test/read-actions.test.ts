import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxRow } from '../src/inbox.ts';

/** Ponerse al día (CH140): tocar un chat o pedir «Siguiente» lleva a donde está lo que falta por leer. Todo inventado. */
const h = vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {}, addEventListener() {} });
  const wide = { matches: true };
  vi.stubGlobal('matchMedia', () => wide);
  return { wide, rows: [] as unknown[], navigate: vi.fn(), toast: vi.fn(), state: { data: { me: { id: 'yo' }, conversations: [], people: [] } } };
});
vi.mock('../src/app-client.ts', () => ({ client: { getSessionIdentity: () => 'yo', getState: () => h.state, isWaChatVisible: () => true, markWaInboxRead: vi.fn() }, useClient: (pick: (s: unknown) => unknown) => pick(h.state) }));
vi.mock('../src/router.ts', () => ({ navigate: h.navigate, asset: (p: string) => p }));
vi.mock('../src/menu.tsx', () => ({ openMenuAt: vi.fn(), toast: h.toast }));
vi.mock('../src/screens/WaInbox.tsx', () => ({ setInbox: vi.fn(), waChatPath: (w: { jid: string }) => `/whatsapp/${w.jid}` }));
vi.mock('../src/split.ts', () => ({ SPLIT_MEDIA: '(min-width: 860px)' }));
vi.mock('../src/use-inbox.ts', () => ({ inboxNow: () => ({ rows: h.rows }) }));

const { goNextUnread, onUnread, openRow, openedToRead } = await import('../src/read-actions.ts');
const { now, openTab, toChaggu } = await import('../src/canales-base.ts');
const { buildRows } = await import('../src/inbox.ts');

const chat = (id: string, unread: number, hour: number) => ({ id, workspaceId: 'w', kind: 'group', level: null, name: id, internalOrgId: null, memberIds: [], lastMessageSeq: 50, lastEventSeq: 50, lastMessageAt: `2026-12-28T${hour}:00:00Z`, lastMessagePreview: null, lastReadSeq: 50 - unread, unread, unreadMentions: 0, canPost: true, canManage: false, historyFromSeq: 0, parentId: null, deriveKind: null, openIssues: 0, pinnedAt: null, mutedUntil: null });
let n = 0;
/** Cada prueba con sus propios chats: lo que ya se pasó se recuerda entre un «Siguiente» y otro. */
const list = (...chats: [name: string, unread: number][]): InboxRow[] => { n++; const rows = buildRows(chats.map(([name, unread], i) => chat(`${name}${n}`, unread, 20 - i)) as never, undefined, () => false); h.rows = rows; return rows; };
const at = (rows: InboxRow[], name: string) => rows.find((r) => r.id === `${name}${n}`)!;
beforeEach(() => { h.navigate.mockClear(); h.toast.mockClear(); h.wide.matches = true; });

describe('abrir un chat desde la lista', () => {
  it('abre en lo de chaggu aunque se haya dejado en Correo', () => {
    const rows = list(['a', 0]), id = at(rows, 'a').id;
    openTab(id, 'mail'); openRow(at(rows, 'a'));
    expect(now().tab[id]!.tab).toBe('chaggu');
    expect(h.navigate).toHaveBeenLastCalledWith(`/c/${id}`, false);
  });
  it('si ya estaba en pantalla, tocarlo lleva al tema con lo que falta: antes no pasaba nada', () => {
    const rows = list(['a', 3]), go = vi.fn(() => true), off = onUnread(at(rows, 'a').id, go);
    openRow(at(rows, 'a'));
    expect(go.mock.calls).toEqual([[false]]);
    off(); openRow(at(rows, 'a')); expect(go).toHaveBeenCalledTimes(1);
  });
  it('sin nada por leer, tocarlo no mueve lo que se está viendo', () => {
    const rows = list(['a', 0]), go = vi.fn(() => true), off = onUnread(at(rows, 'a').id, go);
    openRow(at(rows, 'a')); off();
    expect(go).not.toHaveBeenCalled();
    expect(openedToRead(at(rows, 'a').id)).toBe(false);
  });
});

describe('«Siguiente»', () => {
  it('primero pasa por los otros temas de este chat; cuando no queda ninguno, al chat siguiente', () => {
    const rows = list(['a', 5], ['b', 2]), left = ['Firmas', 'Tarifas'], off = onUnread(at(rows, 'a').id, (past) => past && !!left.shift());
    const id = at(rows, 'a').id;
    goNextUnread(id); goNextUnread(id); expect([left, h.navigate.mock.calls]).toEqual([[], []]);
    goNextUnread(id); off(); expect(h.navigate).toHaveBeenCalledWith(`/c/${at(rows, 'b').id}`, false);
  });
  it('en el celular, «atrás» vuelve a la lista y no a los chats por los que se iba pasando', () => {
    const rows = list(['a', 0], ['b', 2]); h.wide.matches = false;
    goNextUnread(at(rows, 'a').id); expect(h.navigate).toHaveBeenCalledWith(`/c/${at(rows, 'b').id}`, true);
  });
  it('al día en todo: lo dice y no se mueve', () => {
    const rows = list(['a', 0], ['b', 0]);
    goNextUnread(at(rows, 'a').id); expect([h.navigate.mock.calls.length, h.toast.mock.calls.length]).toEqual([0, 1]);
  });
  it('un chat que se cierra y se vuelve a abrir no borra al nuevo', () => {
    const rows = list(['a', 1]), id = at(rows, 'a').id, old = vi.fn(() => true), fresh = vi.fn(() => true);
    const offOld = onUnread(id, old), offNew = onUnread(id, fresh); offOld();
    openRow(at(rows, 'a')); offNew(); expect([old.mock.calls.length, fresh.mock.calls.length]).toEqual([0, 1]);
  });
});

describe('volver a chaggu', () => {
  it('desde otro canal; si ya está en chaggu, lo que se estaba contestando ahí no se toca', () => {
    openTab('z', 'whatsapp'); toChaggu('z'); expect(now().tab.z).toEqual({ tab: 'chaggu' });
    openTab('z', 'chaggu', { provider: 'google', id: 'h1' }); toChaggu('z'); expect(now().tab.z).toEqual({ tab: 'chaggu', thread: { provider: 'google', id: 'h1' } });
    toChaggu('nunca-abierto'); expect(now().tab['nunca-abierto']).toBeUndefined();
  });
});
