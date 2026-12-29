import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { BootstrapDTO, ConversationDTO, WorkspaceDTO } from '@tiecoms/contracts';

vi.hoisted(() => vi.stubGlobal('document', { documentElement: {} }));
vi.mock('../src/app-client.ts', () => ({ client: {}, useClient: () => null }));
vi.mock('../src/router.ts', () => ({ navigate: () => {}, onRoute: () => () => {}, usePath: () => '/' }));
type Home = typeof import('../src/groups-home.ts'); type Places = typeof import('../src/places.ts'); type Inbox = typeof import('../src/inbox.ts');
let home: Home, places: Places, inbox: Inbox;
beforeAll(async () => { home = await import('../src/groups-home.ts'); places = await import('../src/places.ts'); inbox = await import('../src/inbox.ts'); });

// ---------- Xertify con grupos propios, con Los Andes, entre varias empresas y en una comunidad ----------
type Row = ReturnType<Inbox['buildRows']>[number];
const org = (id: string, name: string, mine: string) => ({ id, name, mark: name[0]!, colorBg: '#dcd0f2', colorFg: '#3b2a5a', ...(id === mine ? { myRole: 'owner' as const } : {}) });
const who = (id: string, orgId: string) => ({ id, name: id, kind: 'human', orgId, title: null, area: null, guest: false, guestUntil: null });
const space = (id: string, organizationIds: string[], extra: Partial<WorkspaceDTO> = {}) => ({ id, name: id, department: null, glyph: null, owningOrgId: organizationIds[0]!, organizationIds, memberIds: [], myRole: 'member', createdAt: '', pinnedAt: null, ...extra }) as WorkspaceDTO;
const chat = (id: string, workspaceId: string, memberIds: string[], extra: Partial<ConversationDTO> = {}) => ({
  id, workspaceId, kind: 'group', level: null, name: id, internalOrgId: null, memberIds, lastMessageSeq: 5, lastEventSeq: 5, lastMessageAt: '2026-12-20T10:00:00Z', lastMessagePreview: null, lastReadSeq: 5,
  unread: 0, unreadMentions: 0, canPost: true, canManage: false, historyFromSeq: 0, parentId: null, parentMessageId: null, parentMessageSeq: null, deriveKind: null, deriveReason: null, returnedAt: null, openIssues: 0, pinnedAt: null, mutedUntil: null, ...extra,
}) as ConversationDTO;
const community = (extra: object = {}) => ({ color: null, announcementsId: null, anon: null, ...extra }) as never;
/** `me`: quién mira, y desde qué empresa. */
const data = (conversations: ConversationDTO[], extra: Partial<BootstrapDTO> = {}, me = ['danny', 'x']) => ({
  me: { id: me[0], primaryOrgId: me[1] },
  organizations: [org('x', 'Xertify', me[1]!), org('andes', 'Universidad de los Andes', me[1]!), org('ros', 'Universidad del Rosario', me[1]!), org('kig', 'Kiggu', me[1]!)],
  people: [who('danny', 'x'), who('ana', 'x'), who('james', 'andes'), who('vale', 'andes'), who('camila', 'ros'), who('moni', 'kig')],
  workspaces: [space('casa', ['x'], { isOrgHome: true }), space('rel', ['x', 'andes']), space('rel-2', ['x', 'andes']), space('rel-ros', ['x', 'ros']), space('espera', ['x'], { counterpartName: 'Nestlé' }), space('red', ['x', 'andes', 'ros'], { community: community() })],
  conversations, ...extra,
}) as unknown as BootstrapDTO;
const rowsOf = (d: BootstrapDTO, before?: readonly Row[]) => inbox.buildRows(d.conversations, undefined, () => false, before);
const build = (d: BootstrapDTO, rows = rowsOf(d), before?: ReturnType<Home['buildHome']>) => home.buildHome(d, rows, places.groupCards(d), before);
const live = (r: Row) => r.sum;
const ids = (rows: readonly Row[]) => rows.map((r) => r.id).join(', ');
const nameOf = (b: ReturnType<Home['boxesToShow']>[number]) => b.co?.name ?? b.ws?.name ?? 'varias';
/** «empresa [sus grupos] +[los que comparte con otras]» de cada tarjeta, en orden. */
const draw = (d: BootstrapDTO, unreadOnly = false) => home.boxesToShow(build(d), live, unreadOnly).map((b) => `${nameOf(b)} [${ids(home.orderRows(b.rows, live, unreadOnly))}]${b.also.length ? ` +[${ids(b.also)}]` : ''}`);
const railOf = (d: BootstrapDTO) => { const h = build(d); return [...h.own, ...h.companies, ...h.communities].filter((b) => b.kind !== 'own' || home.groupsIn(b)).map((b) => `${nameOf(b)} ${home.newsOf(b).n}`); };

describe('una tarjeta por empresa', () => {
  it('cada grupo va con la empresa que de verdad está adentro, venga del espacio que venga, y la mía va primero', () => {
    const d = data([chat('Marketing', 'casa', ['danny', 'ana']), chat('Finanzas', 'rel', ['danny', 'james']), chat('Soporte', 'rel-2', ['danny', 'james']), chat('Diplomas', 'rel-ros', ['danny', 'camila'])]);
    expect(draw(d)).toEqual(['Xertify [Marketing]', 'Universidad de los Andes [Finanzas, Soporte]', 'Universidad del Rosario [Diplomas]', 'Nestlé []', 'red []']);
  });
  it('mi empresa sin grupos no ocupa el primer lugar', () => {
    expect(draw(data([chat('Finanzas', 'rel', ['danny', 'james'])]))).toEqual(['Universidad de los Andes [Finanzas]', 'Nestlé []', 'red []', 'Xertify []']);
  });
  it('quien entró a su nombre no tiene tarjeta de empresa: solo sus grupos, cuando los haga', () => {
    const laura = (conversations: ConversationDTO[]) => { const d = data(conversations, {}, ['laura', 'solo']); return { ...d, organizations: [{ ...org('solo', 'Laura Pineda', 'solo'), personId: 'laura' }, ...d.organizations], people: [...d.people, { ...who('laura', 'solo'), orgId: null }], workspaces: [space('rel', ['x', 'andes'], { myRole: 'guest' }), space('suyo', ['solo'], { isOrgHome: true })] } as BootstrapDTO; };
    expect(draw(laura([chat('Soporte', 'rel', ['danny', 'james', 'laura'])]))).toEqual(['varias [Soporte]']);
    expect(draw(laura([chat('Soporte', 'rel', ['danny', 'james', 'laura']), chat('Bocetos', 'suyo', ['laura'])]))).toEqual(['Laura Pineda [Bocetos]', 'varias [Soporte]']);
  });
  it('la persona que entró a su nombre tiene su tarjeta, pero no se cuenta como empresa', () => {
    const d = data([chat('Finanzas', 'rel', ['danny', 'james']), chat('Diseño', 'casa', ['danny', 'laura'])]);
    const h = build({ ...d, organizations: [...d.organizations, { ...org('solo', 'Laura Pineda', 'x'), personId: 'laura' }], people: [...d.people, who('laura', 'solo')] } as BootstrapDTO);
    expect(h.companies.map(nameOf)).toContain('Laura Pineda');
    expect(home.headcount(h)).toEqual({ firms: 2, folk: 1 });
  });
  it('un grupo entre varias empresas va aparte y se llega a él desde cada una', () => {
    const d = data([chat('Comité', 'rel', ['danny', 'james', 'camila']), chat('Mesa', 'rel', ['danny', 'james', 'camila', 'moni']), chat('Finanzas', 'rel', ['danny', 'james'])]), h = build(d);
    expect(draw(d)).toEqual(['Universidad de los Andes [Finanzas] +[Comité, Mesa]', 'Nestlé []', 'varias [Comité, Mesa]', 'red []', 'Xertify []']);
    // Con Rosario y con Kiggu solo coincido ahí: no gastan tarjeta, pero su perfil los trae.
    expect(h.companies.map((b) => `${nameOf(b)} ${home.groupsIn(b)}`)).toEqual(['Universidad de los Andes 3', 'Universidad del Rosario 2', 'Kiggu 1', 'Nestlé 0']);
    expect(ids(h.by.get('org:kig')!.also)).toBe('Mesa');
  });
  it('uno de mi casa con alguien de fuera sigue siendo mío, y también se ve desde su empresa', () => {
    const h = build(data([chat('Producto', 'casa', ['danny', 'ana', 'moni']), chat('Feria', 'casa', ['danny', 'james', 'moni'])]));
    expect([ids(h.own[0]!.rows), ids(h.own[0]!.also)]).toEqual(['Producto', 'Feria']);
    expect(ids(h.by.get('org:kig')!.also)).toBe('Producto, Feria');
    expect(ids(h.shared!.rows)).toBe('Feria');
  });
  it('mi canal propio sobre una empresa va con ella, no entre los míos', () => {
    const h = build(data([chat('Renovación', 'rel', ['danny', 'ana'], { kind: 'internal', internalOrgId: 'x' })]));
    expect(ids(h.by.get('org:andes')!.rows)).toBe('Renovación');
    expect(h.own[0]!.rows).toEqual([]);
  });
  it('una comunidad es otro cuento: sus grupos van con ella aunque adentro haya muchas empresas', () => {
    const h = build(data([chat('Dudas', 'red', ['danny', 'james', 'camila', 'moni'])]));
    expect(ids(h.communities[0]!.rows)).toBe('Dudas');
    expect(h.shared).toBeNull();
    expect(h.companies.map(nameOf)).toEqual(['Nestlé']);
  });
  it('la empresa que aún no entra sale por su nombre, y ahí se crea el siguiente grupo con ella', () => {
    const b = build(data([chat('Piloto', 'espera', ['danny'])])).by.get('pending:nestlé')!;
    expect([b.co!.pending, b.ws!.id, ids(b.rows)]).toEqual([true, 'espera', 'Piloto']);
  });
});

describe('cada lado ve a la otra empresa', () => {
  const all = [
    chat('Marketing', 'casa', ['danny', 'ana']), chat('Finanzas', 'rel', ['danny', 'james'], { unread: 2 }), chat('Renovación', 'rel', ['danny', 'ana'], { kind: 'internal', internalOrgId: 'x' }),
    chat('Comité', 'rel', ['danny', 'james', 'camila'], { unread: 1 }), chat('Diplomas', 'rel-ros', ['danny', 'camila']), chat('Dudas', 'red', ['danny', 'james', 'camila'], { unread: 4 }),
  ];
  /** Lo que el servidor le manda a cada quien: sus grupos y los espacios donde está. */
  const seenBy = (id: string, orgId: string) => { const mine = all.filter((c) => c.memberIds.includes(id)); return data(mine, { workspaces: data([]).workspaces.filter((w) => mine.some((c) => c.workspaceId === w.id)) }, [id, orgId]); };
  it('danny, de Xertify, ve a Los Andes y a Rosario', () => {
    expect(draw(data(all))).toEqual(['Xertify [Marketing]', 'Universidad de los Andes [Finanzas, Renovación] +[Comité]', 'Universidad del Rosario [Diplomas] +[Comité]', 'Nestlé []', 'varias [Comité]', 'red [Dudas]']);
  });
  it('james, de Los Andes, ve a Xertify, y en el de tres a Xertify con Rosario', () => {
    const d = seenBy('james', 'andes'), cards = places.groupCards(d), card = cards.get('Comité')!;
    expect(draw(d)).toEqual(['Xertify [Finanzas] +[Comité]', 'varias [Comité]', 'red [Dudas]', 'Universidad de los Andes []']);
    expect(places.withWho(card.others, card.label, card)!.text).toBe('Xertify + Rosario');
  });
  it('camila, de Rosario, ve a Xertify, y en el de tres a Xertify con Los Andes', () => {
    const d = seenBy('camila', 'ros'), card = places.groupCards(d).get('Comité')!;
    expect(draw(d)).toEqual(['Xertify [Diplomas] +[Comité]', 'varias [Comité]', 'red [Dudas]', 'Universidad del Rosario []']);
    expect([...card.others.map((x) => x.name)].sort()).toEqual(['Universidad de los Andes', 'Xertify']);
  });
  it('el número de cada cara es el de los chats por leer que hay adentro', () => {
    expect(railOf(data(all))).toEqual(['Xertify 0', 'Universidad de los Andes 2', 'Universidad del Rosario 1', 'Nestlé 0', 'red 1']);
    expect(railOf(seenBy('james', 'andes'))).toEqual(['Xertify 2', 'Universidad del Rosario 1', 'red 1']);
  });
});

describe('nada salta de lugar', () => {
  const chats = [chat('A', 'rel', ['danny', 'james']), chat('B', 'rel', ['danny', 'james']), chat('C', 'rel-ros', ['danny', 'camila'])];
  it('un mensaje nuevo no cambia el orden de las empresas; fijar algo, sí', () => {
    const d = data(chats), order = (x: BootstrapDTO) => build(x).companies.map(nameOf);
    expect(order(d)).toEqual(['Universidad de los Andes', 'Universidad del Rosario', 'Nestlé']);
    expect(order({ ...d, conversations: [chats[0]!, chats[1]!, { ...chats[2]!, unread: 9, unreadMentions: 2, lastMessageAt: '2026-12-22T10:00:00Z' }] })).toEqual(order(d));
    expect(order({ ...d, conversations: [chats[0]!, chats[1]!, { ...chats[2]!, pinnedAt: '2026-12-01T00:00:00Z' }] })[0]).toBe('Universidad del Rosario');
  });
  it('adentro, lo fijado y lo que falta por leer va primero', () => {
    const d = data([chat('viejo', 'rel', ['danny', 'james'], { lastMessageAt: '2026-12-01T00:00:00Z' }), chat('nuevo', 'rel', ['danny', 'james'], { lastMessageAt: '2026-12-21T00:00:00Z' }), chat('sin leer', 'rel', ['danny', 'james'], { unread: 1 }), chat('fijado', 'rel', ['danny', 'james'], { pinnedAt: '2026-12-02T00:00:00Z' })]);
    expect(ids(home.orderRows(build(d).by.get('org:andes')!.rows, live))).toBe('fijado, sin leer, nuevo, viejo');
  });
  it('la empresa donde nada cambió conserva su objeto (y su tarjeta no se vuelve a pintar)', () => {
    const d = data(chats), rows = rowsOf(d), first = build(d, rows);
    expect(build(d, rowsOf(d, rows), first)).toBe(first);
    const next = { ...d, conversations: [chats[0]!, chats[1]!, { ...chats[2]!, unread: 1 }] }, after = build(next, rowsOf(next, rows), first);
    expect(after.by.get('org:andes')).toBe(first.by.get('org:andes'));
    expect(after.by.get('org:ros')).not.toBe(first.by.get('org:ros'));
  });
  it('«sin leer» deja lo que falta, sin repetir los compartidos ni mostrar empresas vacías', () => {
    const d = data([chat('Marketing', 'casa', ['danny', 'ana']), chat('Finanzas', 'rel', ['danny', 'james'], { unread: 3 }), chat('Soporte', 'rel', ['danny', 'james']), chat('Diplomas', 'rel-ros', ['danny', 'camila']), chat('Comité', 'rel', ['danny', 'james', 'camila'], { unread: 1 })]);
    expect(draw(d, true)).toEqual(['Universidad de los Andes [Finanzas] +[Comité]', 'varias [Comité]']);
  });
  it('los avisos de una comunidad van arriba aunque otro grupo tenga algo nuevo', () => {
    const d = data([chat('Dudas', 'red', ['danny', 'james'], { unread: 5 }), chat('Avisos', 'red', ['danny', 'james'])]);
    expect(ids(home.orderRows(build(d).communities[0]!.rows, live, false, 'Avisos'))).toBe('Avisos, Dudas');
  });
  it('en columnas, cada tarjeta cae siempre en la misma', () => {
    expect(home.splitColumns([5, 4, 3, 2, 1], 2, (x) => x)).toEqual([[5, 2, 1], [4, 3]]);
    expect(home.splitColumns([5, 4], 1, (x) => x)).toEqual([[5, 4]]);
  });
});

describe('el perfil de una empresa', () => {
  const d = data([
    chat('Finanzas', 'rel', ['danny', 'james', 'vale']), chat('Soporte', 'rel', ['danny', 'james'], { unread: 1 }), chat('Comité', 'rel', ['danny', 'vale', 'camila']), chat('Renovación', 'rel', ['danny', 'ana'], { kind: 'internal', internalOrgId: 'x' }), chat('Dudas', 'red', ['danny', 'james']),
  ]);
  it('separa sus grupos, los que comparte con otras y los que solo ve mi gente', () => {
    const b = build(d).by.get('org:andes')!, parts = home.groupsWithCompany(b, places.groupCards(d), live);
    expect([ids(parts.groups), ids(parts.also), ids(parts.inside)]).toEqual(['Soporte, Finanzas', 'Comité', 'Renovación']);
    // Primero con quien más grupos comparto.
    expect(b.people.map((p) => p.id)).toEqual(['james', 'vale']);
    expect(home.groupsIn(b)).toBe(4);
  });
  it('dentro de una empresa no se repite su nombre: solo quién más está', () => {
    const cards = places.groupCards(d), say = (id: string, within?: string) => { const c = cards.get(id)!; const w = places.withWho(c.others, c.label, c, within); return w && `${w.plus ? '+ ' : ''}${w.text}`; };
    expect([say('Finanzas'), say('Comité'), say('Dudas')]).toEqual(['U. de los Andes', 'Los Andes + Rosario', 'red']);
    expect([say('Finanzas', 'org:andes'), say('Comité', 'org:andes'), say('Comité', 'org:ros'), say('Dudas', 'community:red')]).toEqual([null, '+ U. del Rosario', '+ U. de los Andes', null]);
  });
  it('también tiene perfil la empresa que solo conozco por una persona o una comunidad, y no la que ya no comparte nada conmigo', () => {
    const e = data([chat('Dudas', 'red', ['danny', 'camila'])], { workspaces: [space('casa', ['x'], { isOrgHome: true }), space('red', ['x', 'ros'], { community: community(), memberIds: ['danny', 'camila'] })] }), h = build(e);
    expect(h.by.get('org:ros')).toBeUndefined();
    expect(home.companyBox(e, h, 'org:ros')).toMatchObject({ key: 'org:ros', co: { name: 'Universidad del Rosario' }, rows: [], also: [] });
    expect(home.companyBox(e, h, 'org:ros')!.people.map((p) => p.id)).toEqual(['camila']);
    expect(home.companyBox(e, h, 'org:x')).toMatchObject({ kind: 'own', co: { name: 'Xertify' } });
    expect([home.companyBox(e, h, 'org:nadie'), home.companyBox(e, h, 'pending:otra'), home.companyBox(e, h, 'community:red'), home.companyBox(e, h, home.SHARED)]).toEqual([null, null, null, null]);
    expect(home.companyBox(data([]), build(data([])), 'pending:nestlé')).toMatchObject({ co: { name: 'Nestlé', pending: true }, people: [] });
  });
  it('lo que se habla con una empresa también está en los chats que no cuelgan de ningún espacio, o que salieron de un grupo', () => {
    const loose = (id: string, members: string[], extra: Partial<ConversationDTO> = {}) => chat(id, null as unknown as string, members, { kind: 'multi', ...extra });
    const d = data([chat('Finanzas', 'rel', ['danny', 'james']), loose('Contratos', ['danny', 'james', 'vale']), loose('Equipo', ['danny', 'ana']), loose('Varias', ['danny', 'james', 'camila']), chat('Aparte', 'rel', ['danny', 'vale'], { deriveKind: 'side' }), loose('Directo', ['danny', 'james'], { kind: 'direct' })]);
    const h = build(d), of = (key: string) => home.chatsOf(d, home.companyBox(d, h, key)!).map((c) => c.id).join(', ');
    expect([of('org:andes'), of('org:ros'), of('org:x')]).toEqual(['Finanzas, Contratos, Varias, Aparte', 'Varias', 'Equipo']);
    expect(home.chatsOf(d, { key: home.SHARED, kind: 'shared', co: null, ws: null, guest: false, rows: [], also: [], people: [] }).map((c) => c.id)).toEqual(['Varias']);
  });
  it('donde solo soy invitado no se crean grupos ni se invita', () => {
    const g = data([chat('Entrega', 'ajeno', ['danny', 'moni'])], { workspaces: [space('casa', ['x'], { isOrgHome: true }), space('ajeno', ['kig', 'andes'], { myRole: 'guest' })] });
    expect(build(g).by.get('org:kig')).toMatchObject({ guest: true, kind: 'company' });
  });
});

describe('lo que trae una comunidad además de sus chats', () => {
  const lines = (extra: object) => home.communityLines(space('red', ['x'], { community: community(extra) })).map((x) => [x.kind, x.to, x.name, x.n]);
  it('solicitudes, cada grupo anónimo, tableros, tienda y lo que falta por explorar', () => {
    expect(lines({
      requests: 2, more: 3, store: { items: 5, due: 1 }, boards: [{ id: 'b1', name: 'Vacantes', icon: '📌', open: 4, fresh: 2 }],
      anon: { unread: 7, rooms: [{ id: 'r1', name: 'Confesiones', icon: null, description: '', unread: 7 }, { id: 'r2', name: 'Ideas', icon: '💡', description: 'Sin nombre', unread: 0 }] },
    })).toEqual([
      ['requests', '/comunidad/red', null, 2], ['anon', '/comunidad/red/anonimo/r1', 'Confesiones', 7], ['anon', '/comunidad/red/anonimo/r2', 'Ideas', 0],
      ['board', '/comunidad/red/tablero/b1', 'Vacantes', 2], ['store', '/comunidad/red/tienda', null, 1], ['more', '/comunidad/red', null, 3],
    ]);
  });
  it('la tienda solo ocupa una fila si hay algo a la venta o algo por hacer', () => {
    const store = (extra: object) => home.communityLines(space('red', ['x'], { community: community({ store: { items: 0, due: 0, ...extra } }) })).map((x) => [x.kind, x.n, x.waiting]);
    expect([store({}), store({ items: 3 }), store({ items: 3, waiting: 2 }), store({ due: 1 })]).toEqual([[], [['store', 0, 0]], [['store', 0, 2]], [['store', 1, 0]]]);
    // Ya no se vende nada, pero quien compró vuelve por su entrada, y quien administra por su lista.
    expect([store({ mine: 1 }), store({ all: 2 })]).toEqual([[['store', 0, 0]], [['store', 0, 0]]]);
  });
  it('con un servidor anterior hay un solo espacio anónimo, o ninguno', () => {
    expect(lines({ anon: { enabled: true, unread: 1 } })).toEqual([['anon', '/comunidad/red/anonimo', null, 1]]);
    expect(lines({ anon: { enabled: false, unread: 0 } })).toEqual([]);
    expect(lines({})).toEqual([]);
    expect(home.communityLines(space('casa', ['x']))).toEqual([]);
  });
  it('un grupo privado se reconoce, también con el nombre que le daba el servidor anterior', () => {
    const access = (a: string) => home.isPrivateHere(chat('g', 'red', [], { communityAccess: a as never }));
    expect(['private', 'hidden', 'closed', 'open', 'everyone', 'announcements'].map(access)).toEqual([true, true, true, false, false, false]);
  });
});

describe('con quién es cada grupo', () => {
  const d = data([
    chat('Finanzas', 'rel', ['danny', 'james']), chat('Comité', 'rel', ['danny', 'james', 'camila']), chat('Renovación', 'rel', ['danny', 'ana'], { kind: 'internal', internalOrgId: 'x' }),
    chat('Marketing', 'casa', ['danny', 'ana']), chat('Producto', 'casa', ['danny', 'ana', 'moni']), chat('Dudas', 'red', ['danny', 'james']), chat('Nuevo', 'espera', ['danny']),
  ]);
  it('lo que dice cada fila suelta: el candado, la comunidad o nada si el nombre ya trae la empresa', () => {
    const cards = places.groupCards(d), say = (id: string) => { const c = cards.get(id)!; const w = places.withWho(c.others, c.label, c); return w && { t: w.text, inside: w.inside, com: !!w.community }; };
    expect([say('Renovación'), say('Dudas'), say('Marketing')]).toEqual([{ t: 'U. de los Andes', inside: true, com: false }, { t: 'red', inside: false, com: true }, null]);
    const card = cards.get('Finanzas')!;
    expect(places.withWho(card.others, 'U. de los Andes - Finanzas', card)).toBeNull();
  });
});
