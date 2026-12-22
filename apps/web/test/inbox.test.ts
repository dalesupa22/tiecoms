import { describe, expect, it } from 'vitest';
import type { ConversationDTO, WaChatDTO } from '@tiecoms/contracts';
import { arrange, buildRows, countUnread, holdPhotos, isPending, levelOf, nextUnread } from '../src/inbox.ts';

const later = new Date(Date.now() + 86_400_000).toISOString();
const conv = (c: Partial<ConversationDTO> & { id: string }): ConversationDTO => ({
  workspaceId: 'w1', kind: 'group', level: null, name: c.id, internalOrgId: null, memberIds: [], lastMessageSeq: 50, lastEventSeq: 50,
  lastMessageAt: '2026-12-20T10:00:00Z', lastMessagePreview: null, lastReadSeq: 50, unread: 0, unreadMentions: 0, canPost: true, canManage: false, historyFromSeq: 0,
  parentId: null, parentMessageId: null, parentMessageSeq: null, deriveKind: null, deriveReason: null, returnedAt: null, openIssues: 0, pinnedAt: null, mutedUntil: null, ...c,
}) as ConversationDTO;
const dm = (c: Partial<ConversationDTO> & { id: string }) => conv({ workspaceId: null, kind: 'direct', ...c });
const wa = (jid: string, unread: number, inboxPlace: 'groups' | 'dms') => ({ accountId: 'a', jid, name: jid, isGroup: inboxPlace === 'groups', unread, inboxPlace, inboxPinnedAt: null, hidden: false, lastMessageAt: '2026-12-20T09:00:00Z', category: 'trabajo' }) as unknown as WaChatDTO;
const none = () => false;
const ids = (blocks: ReturnType<typeof arrange>) => blocks.map((b) => [b.bucket, b.rows.map((r) => r.id)]);
const live = (rows: ReturnType<typeof buildRows>) => holdPhotos(rows, new Map(), null, false);

describe('cuánto falta por leer', () => {
  it('cuenta chats, no mensajes, y separa grupos de directos', () => {
    const n = countUnread(buildRows([conv({ id: 'a', unread: 40 }), conv({ id: 'b', unread: 1 }), dm({ id: 'c', unread: 3 }), conv({ id: 'd' })], undefined, none));
    expect(n).toMatchObject({ all: 3, groups: 2, dms: 1, mentions: 0 });
  });
  it('lo silenciado no cuenta, salvo que me mencionen; lo archivado nunca', () => {
    const list = [conv({ id: 'ruido', unread: 86, mutedUntil: later }), conv({ id: 'mark', unread: 9, unreadMentions: 1, mutedUntil: later }), conv({ id: 'viejo', unread: 6 })];
    expect(countUnread(buildRows(list, undefined, (id) => id === 'viejo'))).toEqual({ all: 1, groups: 1, dms: 0, mentions: 1, at: { groups: 1, dms: 0 } });
  });
  it('un hilo sin leer cuenta por su grupo, también si es un hilo dentro de otro', () => {
    const rows = buildRows([conv({ id: 'g' }), conv({ id: 'h', parentId: 'g', deriveKind: 'same' }), conv({ id: 'hh', parentId: 'h', deriveKind: 'same', unread: 5 })], undefined, none);
    expect(rows.map((r) => r.id)).toEqual(['g']);
    expect(rows[0]!.sum.unread).toBe(5);
    expect(countUnread(rows).all).toBe(1);
    expect(rows[0]!.lead.id).toBe('hh');
  });
  it('el hilo de un directo sube al directo; si no veo su origen, tiene fila propia', () => {
    const rows = buildRows([dm({ id: 'd' }), dm({ id: 'hilo', kind: 'multi', parentId: 'd', deriveKind: 'same', unread: 2 }), dm({ id: 'suelto', kind: 'multi', parentId: 'no-lo-veo', deriveKind: 'same', unread: 1 })], undefined, none);
    expect(rows.map((r) => [r.id, r.sum.unread])).toEqual([['d', 2], ['suelto', 1]]);
  });
  it('un hilo que sigo avisa aunque el grupo esté silenciado', () => {
    const [row] = buildRows([conv({ id: 'g', unread: 30, mutedUntil: later }), conv({ id: 'h', parentId: 'g', deriveKind: 'same', unread: 2 })], undefined, none);
    expect(row!.sum.unread).toBe(2);
    expect(isPending(row!)).toBe(true);
  });
  it('la fila se ordena por la hora que muestra: la del hilo con lo pendiente', () => {
    const rows = buildRows([
      conv({ id: 'g', lastMessageAt: '2026-12-20T05:00:00Z' }), conv({ id: 'h', parentId: 'g', deriveKind: 'same', unread: 5, lastMessageAt: '2026-12-20T11:00:00Z' }),
      conv({ id: 'x', unread: 1, lastMessageAt: '2026-12-20T09:00:00Z' }),
    ], undefined, none);
    expect(ids(arrange(rows, live(rows), { place: 'all', unreadOnly: false }))).toEqual([['unread', ['g', 'x']]]);
  });
  it('los sidechats son fila propia de DMs y WhatsApp cuenta donde lo puse', () => {
    const rows = buildRows([conv({ id: 'g' }), conv({ id: 's', parentId: 'g', deriveKind: 'side', kind: 'multi', unread: 1 })], [wa('x', 3, 'groups'), wa('y', 1, 'dms'), wa('z', 0, 'dms')], none);
    expect(countUnread(rows)).toMatchObject({ all: 3, groups: 1, dms: 2, mentions: 0 });
  });
  it('tres niveles claros en la fila', () => {
    const at = (c: Partial<ConversationDTO>) => levelOf(buildRows([conv({ id: 'x', ...c })], undefined, none)[0]!);
    expect([at({ unread: 4, unreadMentions: 1 }), at({ unread: 4 }), at({ unread: 4, mutedUntil: later }), at({})]).toEqual(['mention', 'unread', 'muted', 'quiet']);
  });
});

describe('la lista no salta', () => {
  const at = (id: string, hour: number, c: Partial<ConversationDTO> = {}) => conv({ id, lastMessageAt: `2026-12-20T${String(hour).padStart(2, '0')}:00:00Z`, ...c });
  const all = { place: 'all', unreadOnly: false } as const;
  it('al leer el chat abierto se queda en su sitio; al abrir otro pasa a Recientes', () => {
    const before = buildRows([at('a', 9, { unread: 2 }), at('b', 8, { unread: 1 }), at('c', 11)], undefined, none);
    const p0 = live(before);
    expect(ids(arrange(before, p0, all))).toEqual([['unread', ['a', 'b']], ['recent', ['c']]]);
    const read = buildRows([at('a', 9), at('b', 8, { unread: 1 }), at('c', 11)], undefined, none, before);
    const p1 = holdPhotos(read, p0, 'a', false);
    expect(ids(arrange(read, p1, all))).toEqual([['unread', ['a', 'b']], ['recent', ['c']]]);
    // También con el filtro «Sin leer»: no se esfuma mientras lo leo.
    expect(ids(arrange(read, p1, { place: 'all', unreadOnly: true }))).toEqual([['unread', ['a', 'b']]]);
    expect(ids(arrange(read, holdPhotos(read, p1, 'b', false), all))).toEqual([['unread', ['b']], ['recent', ['c', 'a']]]);
  });
  it('con el mouse encima nadie cambia de lugar; al quitarlo se ordena', () => {
    const before = buildRows([at('a', 9), at('b', 8)], undefined, none), p0 = live(before);
    const now = buildRows([at('a', 9), at('b', 12, { unread: 1 })], undefined, none, before);
    const still = holdPhotos(now, p0, null, true);
    expect(ids(arrange(now, still, all))).toEqual([['recent', ['a', 'b']]]);
    expect(ids(arrange(now, holdPhotos(now, still, null, false), all))).toEqual([['unread', ['b']], ['recent', ['a']]]);
  });
  it('una fila que no cambió conserva su objeto (no se vuelve a pintar)', () => {
    const a = at('a', 9), before = buildRows([a, at('b', 8)], undefined, none);
    const now = buildRows([a, at('b', 12, { unread: 1 })], undefined, none, before);
    expect(now[0]).toBe(before[0]);
    expect(now[1]).not.toBe(before[1]);
  });
});

describe('siguiente sin leer', () => {
  const rows = buildRows([
    conv({ id: 'nuevo', unread: 3, lastMessageAt: '2026-12-20T12:00:00Z' }), conv({ id: 'mencion', unread: 1, unreadMentions: 1, lastMessageAt: '2026-12-19T12:00:00Z' }),
    conv({ id: 'leido' }), conv({ id: 'callado', unread: 9, mutedUntil: later }),
  ], undefined, none);
  it('primero la mención, luego lo más nuevo; sin repetir donde estoy', () => {
    expect(nextUnread(rows, 'leido')?.id).toBe('mencion');
    expect(nextUnread(rows, 'mencion')?.id).toBe('nuevo');
  });
  it('no va y vuelve entre los dos primeros: por donde ya pasé queda para el final, salvo que llegue algo nuevo', () => {
    const day = (h: number) => `2026-12-20T0${h}:00:00Z`;
    const list = buildRows([1, 2, 3].map((n) => conv({ id: `c${n}`, unread: 1, lastMessageAt: day(9 - n) })), undefined, none);
    // Orden de la lista: c1, c2, c3. Desde c2, habiendo pasado por c1 sin leerlo todo, sigue c3 y no c1.
    expect(nextUnread(list, 'c2')?.id).toBe('c1');
    expect(nextUnread(list, 'c2', new Map([['c1', day(8)]]))?.id).toBe('c3');
    // A c1 le llegó algo después de pasar: recupera su puesto.
    expect(nextUnread(list, 'c2', new Map([['c1', day(1)]]))?.id).toBe('c1');
    // Ya pasé por todos: se da otra vuelta desde el principio.
    expect(nextUnread(list, 'c3', new Map([['c1', day(8)], ['c2', day(7)]]))?.id).toBe('c1');
  });
  it('sin nada pendiente no propone nada', () => expect(nextUnread(rows.filter((r) => !isPending(r)), 'leido')).toBeNull());
  it('si leo un hilo y su grupo tiene otro pendiente, vuelve a ese grupo', () => {
    const g = buildRows([conv({ id: 'g' }), conv({ id: 'h1', parentId: 'g', deriveKind: 'same', unread: 1 }), conv({ id: 'h2', parentId: 'g', deriveKind: 'same', unread: 4, unreadMentions: 1 })], undefined, none);
    expect(nextUnread(g, 'h1')?.id).toBe('g');
    expect(nextUnread(g, 'h2')).toBeNull();
  });
});
