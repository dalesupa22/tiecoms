import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BootstrapDTO, MailBookDTO, MailThreadDTO, MailThreadFullDTO, WaMessageDTO, WaTalkDTO } from '@tiecoms/contracts';

/** Lo hablado por otros canales (docs/CORREO.md, WHATSAPP.md y TEAMS.md): qué se pide y cuándo, y cómo se ve lo que voy enviando. Todo inventado. */
const api = vi.hoisted(() => ({
  hides: [] as (() => void)[], hidden: new Set<string>(), who: 'yo',
  mailBook: vi.fn(), waBook: vi.fn(), teamsBook: vi.fn(), mailThreads: vi.fn(), mailThread: vi.fn(), waWith: vi.fn(), teamsWith: vi.fn(), waMessages: vi.fn(), teamsMessages: vi.fn(),
  waAround: vi.fn(), teamsAround: vi.fn(), mailAround: vi.fn(), peopleSaid: vi.fn(), suggestMailContacts: vi.fn(), waSuggest: vi.fn(), teamsSuggest: vi.fn(), owedDone: vi.fn(),
}));
const data = vi.hoisted(() => ({ now: null as any }));
vi.mock('../src/app-client.ts', () => ({ client: { ...api, getSessionIdentity: () => api.who, subscribeWaPrivacy: (f: () => void) => { api.hides.push(f); }, isWaChatVisible: (_: string, jid: string) => !api.hidden.has(jid), getState: () => ({ data: data.now, conversations: {} }), mailFilePath: () => '/x' } }));
const { openTab } = await import('../src/canales-base.ts');
const C = await import('../src/canales.ts');
const { canales, listKey, talkKey, threadKey } = C;

const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), rest = () => new Promise((r) => setTimeout(r, 0));
const p = (email: string, name: string | null = null) => ({ email, name });
const ana = p('ana@norte.example', 'Ana Torres'), yo = p('yo@mia.example', 'Yo Mismo');
const row = (id: string, min: number, more: Partial<MailThreadDTO> = {}): MailThreadDTO => ({ provider: 'google', id, accountEmail: yo.email, subject: `Asunto ${id}`, mails: 1, people: [ana], unread: false, owed: false, last: { from: ana, mine: false, ours: false, snippet: 'Hola', at: at(min) }, ...more });
const list = (...threads: MailThreadDTO[]) => ({ threads, next: null, failed: [], accounts: 1, known: 1, others: 1 });
const talk = (accountId: string, jid: string, more: Partial<WaTalkDTO> = {}) => ({ accountId, accountLabel: '', jid, phone: null, name: 'Ana', isGroup: false, unread: 0, personId: 'ana', owed: null, last: null, heard: null, ...more }) as unknown as WaTalkDTO;
const msg = (id: string, min: number, body: string, mine = false): WaMessageDTO => ({ id, fromMe: mine, author: mine ? null : 'Ana', kind: 'text', body, sentAt: at(min) }) as unknown as WaMessageDTO;
const book = (more: Partial<MailBookDTO> = {}) => ({ contacts: [], chats: [], accounts: 1, ...more }) as MailBookDTO;
const chat = (more = {}) => ({ id: 'dm', kind: 'direct', memberIds: ['yo', 'ana'], unread: 0, ...more });
const files = (...names: string[]) => names.map((name) => ({ key: name, name, type: 'application/pdf', size: 10, blob: new Blob(['x']) }));

let n = 0;
beforeEach(() => {
  // Otra persona en este equipo: no queda nada de la prueba anterior.
  api.who = `yo${++n}`; api.hidden.clear();
  data.now = { me: { id: 'yo', name: 'Yo Mismo', primaryOrgId: 'mia' }, organizations: [], people: [{ id: 'yo', name: 'Yo Mismo', kind: 'human' }, { id: 'ana', name: 'Ana Torres', kind: 'human' }], conversations: [chat()], features: { mail: true, teams: true } } as unknown as BootstrapDTO;
  for (const f of Object.values(api)) if (vi.isMockFunction(f)) f.mockReset();
  api.mailBook.mockResolvedValue(book()); api.waBook.mockResolvedValue({ accounts: 1, people: [], chats: [], contacts: [] }); api.teamsBook.mockResolvedValue({ status: 'active', people: [], chats: [], accounts: [] });
});
/** Todo lo que se le ha pedido al servidor. */
const asked = () => Object.entries(api).flatMap(([k, f]) => (vi.isMockFunction(f) && f.mock.calls.length ? [`${k}×${f.mock.calls.length}`] : [])).sort();

describe('qué se pide y cuándo', () => {
  it('saber en qué canales hay algo son tres consultas, una vez por sesión; escoger una pestaña no pide nada', async () => {
    const { loadBooks } = await import('../src/canales-base.ts');
    loadBooks(); loadBooks(); await rest(); loadBooks(); await rest();
    openTab('dm', 'mail', { provider: 'google', id: 't1' }); openTab('dm', 'whatsapp', { accountId: 'a1', jid: 'j' });
    expect(asked()).toEqual(['mailBook×1', 'teamsBook×1', 'waBook×1']);
    expect(canales().tab.dm).toEqual({ tab: 'whatsapp', talk: { accountId: 'a1', jid: 'j' } });
  });
  it('donde el servidor no tiene Teams ni correo, ni se pregunta', async () => {
    const { loadBooks } = await import('../src/canales-base.ts');
    data.now = { ...data.now, features: { mail: false } };
    loadBooks(); await rest();
    expect(asked()).toEqual(['waBook×1']);
  });
  it('lo que ya se trajo no se vuelve a pedir al ir y volver; con «Actualizar», sí', async () => {
    api.teamsWith.mockResolvedValue({ numbers: [], chats: [], groups: [], accounts: [] });
    C.loadTeams('chat', 'dm'); C.loadTeams('chat', 'dm'); await rest(); C.loadTeams('chat', 'dm'); await rest();
    expect(api.teamsWith).toHaveBeenCalledTimes(1);
    C.loadTeams('chat', 'dm', true); await rest();
    expect(api.teamsWith).toHaveBeenCalledTimes(2);
  });
  it('mientras llega lo nuevo se sigue viendo lo que había, y si falla no se borra', async () => {
    api.mailThreads.mockResolvedValueOnce(list(row('a', 5))); C.loadList('chat', 'dm'); await rest();
    api.mailThreads.mockRejectedValueOnce(new Error('sin red')); C.loadList('chat', 'dm', true);
    expect(canales().lists[listKey('chat', 'dm')]).toMatchObject({ busy: true, data: { threads: [{ id: 'a' }] } });
    await rest();
    expect(canales().lists[listKey('chat', 'dm')]).toMatchObject({ busy: false, data: { threads: [{ id: 'a' }] }, error: { message: 'sin red' } });
  });
  it('si entra otra persona en este equipo, lo de la anterior no se ve ni llega tarde', async () => {
    let later!: (x: unknown) => void; api.mailThreads.mockReturnValueOnce(new Promise((r) => { later = r; }));
    C.loadList('chat', 'dm'); api.who = 'otra'; later(list(row('a', 5))); await rest();
    expect(canales().lists).toEqual({});
  });
  it('lo que parece de alguien se pregunta de vez en cuando, no cada vez que se ve su ficha; lo que ya contesté no vuelve a salir', async () => {
    api.teamsSuggest.mockResolvedValue([{ id: 'u1', name: 'Ana T.', email: null, loose: true }, { id: 'u2', name: 'Ana', email: 'ana@norte.example' }]);
    C.loadMaybe('teams', 'ana'); C.loadMaybe('teams', 'ana'); await rest(); C.loadMaybe('teams', 'ana'); await rest();
    expect(api.teamsSuggest).toHaveBeenCalledTimes(1);
    expect(canales().maybe['teams/ana']!.list).toEqual([{ address: 'u1', name: 'Ana T.', email: null, loose: true }, { address: 'u2', name: 'Ana', email: 'ana@norte.example', loose: undefined }]);
    C.settleMaybe('teams', 'ana', 'u1');
    expect(canales().maybe['teams/ana']!.list.map((x) => x.address)).toEqual(['u2']);
  });
  it('si no se pudo preguntar, la próxima vez que se mire se intenta otra vez', async () => {
    api.waSuggest.mockRejectedValueOnce(new Error('sin red')).mockResolvedValueOnce([{ phone: '573001', name: 'Ana' }]);
    C.loadMaybe('whatsapp', 'ana'); await rest(); C.loadMaybe('whatsapp', 'ana'); await rest();
    expect(canales().maybe['whatsapp/ana']!.list).toEqual([{ address: '573001', name: 'Ana' }]);
  });
});

describe('Teams al lado de WhatsApp', () => {
  const wa = talk('a1', '573001@s.whatsapp.net', { owed: { at: at(9), text: '¿Vienes?' } }), tm = talk('teams', '19:abc@unq.gbl.spaces', { owed: { at: at(3), text: '¿Firmas?' } });
  const both = async () => {
    api.waWith.mockResolvedValue({ numbers: [], chats: [wa], groups: [], accounts: [] }); api.teamsWith.mockResolvedValue({ numbers: [], chats: [tm], groups: [], accounts: [] });
    api.waMessages.mockResolvedValue({ messages: [msg('w1', 9, '¿Vienes?')], hasMore: false }); api.teamsMessages.mockResolvedValue({ messages: [msg('t1', 3, '¿Firmas?')], hasMore: false });
    C.loadWa('chat', 'dm'); C.loadTeams('chat', 'dm'); await rest(); await Promise.all([C.loadTalk(wa), C.loadTalk(tm)]);
  };
  const owed = () => [canales().wa[listKey('chat', 'dm')]?.data?.chats[0]?.owed?.text ?? null, canales().teams[listKey('chat', 'dm')]?.data?.chats[0]?.owed?.text ?? null];
  it('cada uno se lee de su cuenta, y contestar en uno no quita lo que falta en el otro', async () => {
    await both();
    expect([api.waMessages.mock.calls.length, api.teamsMessages.mock.calls.length]).toEqual([1, 1]);
    expect(owed()).toEqual(['¿Vienes?', '¿Firmas?']);
    C.answered(tm); expect(owed()).toEqual(['¿Vienes?', null]);
  });
  it('al contestar, su renglón dice lo último mío sin volver a pedirlo', async () => {
    await both(); const calls = api.waWith.mock.calls.length, said = () => [canales().wa[listKey('chat', 'dm')]!.data!.chats[0]!.last?.text ?? null, canales().teams[listKey('chat', 'dm')]!.data!.chats[0]!.last?.text ?? null];
    const before = said()[1]; C.answered(wa, 'Sí, a las 3');
    expect(said()).toEqual(['Sí, a las 3', before]); expect(canales().wa[listKey('chat', 'dm')]!.data!.chats[0]!.last?.mine).toBe(true);
    expect(owed()).toEqual([null, '¿Firmas?']); expect(api.waWith.mock.calls.length).toBe(calls);
  });
  it('«Ya está» de Teams se guarda como Teams', async () => {
    await both(); api.owedDone.mockResolvedValue({ ok: true });
    await C.settle([{ via: 'teams', at: tm.owed!.at, talk: { accountId: 'teams', jid: tm.jid }, owed: tm.owed! }]);
    expect(api.owedDone.mock.calls[0]![0]).toMatchObject({ of: { channel: 'teams', chatId: tm.jid }, undo: false }); expect(owed()).toEqual(['¿Vienes?', null]);
  });
  it('bloquear un chat en WhatsApp lo saca de aquí en el momento, y a Teams no lo toca', async () => {
    await both(); api.hidden.add(wa.jid); api.hides.forEach((f) => f());
    expect(owed()).toEqual([null, '¿Firmas?']); expect(Object.keys(canales().talks)).toEqual([talkKey(tm)]);
    expect(canales().wa[listKey('chat', 'dm')]!.data!.chats).toEqual([]);
  });
  it('también sale de la página de una relación, hasta el de quien no está en chaggu', async () => {
    await both(); api.waAround.mockResolvedValue({ accounts: [], people: [], chats: [wa], groups: [], outside: [wa], maybe: [{ ref: '573001', accountId: wa.accountId, jid: wa.jid, name: 'Ana', isGroup: false, participants: null, at: '' }] });
    api.waBook.mockResolvedValue({ accounts: 1, people: [], chats: [] }); await C.loadWaBook(true);
    C.loadWaAround('org:sur', { people: ['ana'], chats: [], orgs: [] }, true); await vi.waitFor(() => expect(canales().waAround['org:sur']?.data?.outside).toHaveLength(1));
    api.hidden.add(wa.jid); api.hides.forEach((f) => f());
    expect(canales().waAround['org:sur']!.data).toMatchObject({ chats: [], outside: [], maybe: [] });
  });
  it('al desconectar Teams, o cambiar de cuenta, lo de esa cuenta deja de verse; lo de WhatsApp sigue', async () => {
    await both(); api.teamsBook.mockResolvedValue({ status: 'none', people: [], chats: [], accounts: [] });
    await C.dropTeams();
    expect(canales()).toMatchObject({ teams: {}, teamsAround: {}, teamsBook: { status: 'none' } }); expect(Object.keys(canales().talks)).toEqual([talkKey(wa)]);
    expect(owed()).toEqual(['¿Vienes?', null]);
  });
  it('un mensaje de Teams: los archivos se abren allá, una tarjeta se dice que es una tarjeta', () => {
    const d = data.now as BootstrapDTO, [one, card] = C.waItems(tm, { messages: [{ ...msg('1', 5, 'Va el acta'), files: [{ name: 'Acta.docx', url: 'https://norte.example/acta' }] }, { ...msg('2', 4, ''), kind: 'card' }] as never, hasMore: false }, d, 'Alguien', 'Ana Torres');
    expect(one).toMatchObject({ channel: 'teams', author: { name: 'Ana Torres', personId: 'ana' }, files: [{ name: 'Acta.docx', url: 'https://norte.example/acta', path: null }] }); expect(card).toMatchObject({ channel: 'teams', card: true });
    expect(C.waItems(wa, { messages: [msg('1', 5, 'Hola')], hasMore: false }, d, 'Alguien')[0]!.channel).toBe('whatsapp');
  });
  it('Teams sale solo a quien lo tenga conectado, y donde hay un chat por allá', () => {
    const d = data.now as BootstrapDTO, has = (more: object, conv = chat()) => C.hasTeams(d, { status: 'active', people: [], chats: [], accounts: [], ...more } as never, conv as never);
    expect([C.hasTeams(d, null, chat() as never), has({}), has({ people: ['ana'] }), has({ people: ['ana'], status: 'expired' }), has({ people: ['ana'] }, chat({ kind: 'multi' }) as never), has({ chats: ['dm'] }, chat({ kind: 'multi' }) as never)]).toEqual([false, false, true, false, false, true]);
  });
});

describe('lo que contesto se ve en el momento', () => {
  const T = { provider: 'google' as const, id: 't1' }, place = threadKey(T);
  const full = (...items: object[]): MailThreadFullDTO => ({ ...row('t1', 0), items: items.map((i) => ({ from: ana, to: [], cc: [], reactions: [], added: [], files: [], mine: false, ours: false, trimmed: false, ...i })), cut: false, reply: { to: [ana], cc: [] }, lastId: 'z' }) as never;
  const go = (run: () => Promise<{ id?: string; queued?: boolean } | void>, more: object = {}, lost = () => false) => { const edit = vi.fn(), done = vi.fn(); C.goOut({ place, text: 'Va el acta', files: [], edit, look: () => {}, ...more }, run, { done, lost }); return { edit, done }; };
  const state = () => canales().going.map((g) => g.state);
  it('enviando, enviado, y se quita solo cuando el de verdad aparece en mi buzón', async () => {
    let ok!: () => void; const { done } = go(() => new Promise<void>((r) => { ok = r; }));
    expect(state()).toEqual(['sending']); expect(done).not.toHaveBeenCalled();
    ok(); await rest(); expect(state()).toEqual(['sent']); expect(done).toHaveBeenCalledTimes(1);
    api.mailThread.mockResolvedValue(full({ id: 'viejo', at: at(60), text: 'Va el acta', mine: true })); await C.loadThread(T, true);
    expect(state()).toEqual(['sent']);
    api.mailThread.mockResolvedValue(full({ id: 'nuevo', at: at(0), text: 'Va el acta', mine: true })); await C.loadThread(T, true);
    expect(state()).toEqual([]);
  });
  it('si no salió se queda con su texto y sus archivos: se reintenta igual o vuelve a la caja', async () => {
    let bad = true; const { edit, done } = go(async () => { if (bad) throw new Error('sin red'); }, { files: files('Acta.pdf') });
    await rest(); expect(canales().going[0]).toMatchObject({ state: 'failed', text: 'Va el acta', files: [{ name: 'Acta.pdf' }], error: { message: 'sin red' } });
    bad = false; canales().going[0]!.again(); expect(state()).toEqual(['sending']); await rest(); expect(state()).toEqual(['sent']); expect(done).toHaveBeenCalledTimes(1);
    bad = true; go(async () => { throw new Error('otra vez'); }); await rest(); canales().going[1]!.edit(); expect(state()).toEqual(['sent']); expect(edit).not.toHaveBeenCalled();
  });
  it('si antes de reintentar hay que mirar algo, vuelve a la caja de una', async () => {
    const { edit } = go(async () => { throw new Error('cambió a quién le llega'); }, {}, () => true);
    await rest(); expect([state(), edit.mock.calls.length]).toEqual([[], 1]);
  });
  it('dos iguales seguidos no se confunden, y uno que «no salió» solo se quita si de verdad salió', () => {
    const g = (key: string, state: 'sent' | 'failed', text = 'ok') => ({ key, at: at(1), text, state, had: new Set<string>() });
    const mine = (id: string, text: string, min = 0) => ({ id, at: at(min), text });
    expect([...C.arrivedAmong([g('a', 'sent'), g('b', 'sent')], [mine('1', 'ok')])]).toEqual(['a']);
    expect([...C.arrivedAmong([g('a', 'sent'), g('b', 'sent')], [mine('1', 'ok'), mine('2', 'ok')])]).toEqual(['a', 'b']);
    expect([...C.arrivedAmong([g('a', 'failed', 'Va el acta\n\nfirmada')], [mine('1', 'Otra cosa')])]).toEqual([]);
    expect([...C.arrivedAmong([g('a', 'failed', 'Va el acta\n\nfirmada')], [mine('1', 'Va el acta firmada')])]).toEqual(['a']);
    expect([...C.arrivedAmong([{ ...g('a', 'sent'), had: new Set(['1']) }], [mine('1', 'ok')])]).toEqual([]);
    expect([...C.arrivedAmong([{ ...g('a', 'sent'), real: '9' } as never], [mine('1', 'ok'), mine('9', 'ok')])]).toEqual(['a']);
  });
  it('sale en su sitio, con la copia oculta que solo yo veo', () => {
    go(async () => {}, { bcc: [p('jefe@mia.example')], files: files('Acta.pdf') });
    const [i, ...more] = C.goingItems(canales().going, place, { id: 'yo', name: 'Yo Mismo' }, { channel: 'mail', thread: { ...T, subject: 'S', lastId: '' } });
    expect(more).toEqual([]); expect(i).toMatchObject({ mine: true, channel: 'mail', text: 'Va el acta', bcc: [{ email: 'jefe@mia.example' }], files: [{ name: 'Acta.pdf', path: null }] });
    expect(C.goingItems(canales().going, 'google:otro', { id: 'yo', name: 'Yo' }, { channel: 'mail' })).toEqual([]);
  });
});

describe('muchos hilos de correo no tapan la conversación', () => {
  const rows = (...l: [string, number, Partial<MailThreadDTO>?][]) => l.map(([id, min, more]) => row(id, min, more)), ids = (r: { shown: readonly { id: string }[]; more: number }) => [r.shown.map((x) => x.id), r.more];
  it('en «Todo» un hilo es un solo renglón, tenga dos correos o veinte', () => {
    expect(C.rowItems(rows(['a', 9, { mails: 20 }], ['b', 5])).map((i) => [i.id, i.channel, i.row!.mails])).toEqual([['google:a', 'mail', 20], ['google:b', 'mail', 1]]);
  });
  it('de varios seguidos se ven los dos últimos y los que piden algo; esconder uno solo no vale la pena', () => {
    expect(ids(C.foldRows(rows(['a', 9], ['b', 8], ['c', 7], ['d', 6], ['e', 5])))).toEqual([['d', 'e'], 3]);
    expect(ids(C.foldRows(rows(['a', 9, { owed: true }], ['b', 8], ['c', 7], ['d', 6], ['e', 5])))).toEqual([['a', 'd', 'e'], 2]);
    expect(ids(C.foldRows(rows(['a', 9], ['b', 8], ['c', 7])))).toEqual([['a', 'b', 'c'], 0]);
  });
  it('lo que voy enviando se dice en su renglón, y uno que no salió nunca queda escondido', () => {
    const g = (id: string, state: string, min = 0) => ({ place: `google:${id}`, state, at: at(min), text: 'Va', files: [] }) as never;
    const sent = C.withGoing(rows(['a', 5, { owed: true }], ['b', 9, { owed: true }]), [g('b', 'sending')]);
    expect(sent.map((x) => [x.id, x.going, x.owed, x.last.mine, x.last.snippet])).toEqual([['b', 'sending', false, true, 'Va'], ['a', undefined, true, false, 'Hola']]);
    // Me escribieron después de lo que no salió: el renglón es de ellos y sigue faltando lo mío.
    expect(C.withGoing(rows(['a', 5, { owed: true }]), [g('a', 'failed', 30)])[0]).toMatchObject({ going: 'failed', owed: true, last: { mine: false } });
    // En el chat van del más viejo al más nuevo.
    expect(ids(C.foldRows([...C.withGoing(rows(['a', 9], ['b', 8], ['c', 7], ['d', 6], ['e', 5]), [g('a', 'failed', 60)])].reverse()))).toEqual([['a', 'd', 'e'], 2]);
  });
});

describe('un correo nuevo', () => {
  const letter = (more: object = {}) => C.justSent({ provider: 'google', from: yo.email, threadId: 't9', to: [{ ...ana, personId: 'ana' }], cc: [], subject: 'Permiso', body: 'Hola Ana', chat: 'dm', ...more })!;
  it('se abre completo apenas sale: en su hilo, con sus archivos, y en lo hablado con esa persona', async () => {
    api.mailThreads.mockResolvedValue(list(row('viejo', 50))); C.loadList('chat', 'dm'); C.loadList('person', 'ana'); await rest();
    const r = letter({ files: files('Permiso.pdf'), bcc: [p('jefe@mia.example')] });
    const it = C.mailItems(canales().threads[threadKey(r)]!.data!, null, data.now)[0]!;
    expect(it).toMatchObject({ mine: true, text: 'Hola Ana', bcc: [{ email: 'jefe@mia.example' }], files: [{ name: 'Permiso.pdf', path: null }] }); expect(it.files[0]!.blob).toBeInstanceOf(Blob);
    for (const k of [listKey('chat', 'dm'), listKey('person', 'ana')]) expect(canales().lists[k]!.data!.threads.map((x) => x.id)).toEqual(['t9', 'viejo']);
  });
  it('si el buzón todavía no lo encuentra no es un error: se sigue viendo lo que envié', async () => {
    const r = letter(); api.mailThread.mockRejectedValue(Object.assign(new Error('Correo no encontrado'), { code: 'not_found' }));
    await C.loadThread(r, true);
    expect(canales().threads[threadKey(r)]).toMatchObject({ error: null, busy: false, data: { items: [{ text: 'Hola Ana' }] } });
  });
  it('si no se sabe en cuál hilo quedó se puede leer, pero todavía no contestar', async () => {
    const r = letter({ provider: 'microsoft', threadId: undefined });
    expect([C.unsaved(r), canales().threads[threadKey(r)]!.data!.reply]).toEqual([true, null]);
    await C.loadThread(r, true); expect(api.mailThread).not.toHaveBeenCalled();
    // Aparece en el buzón: quien lo tenga abierto sigue en el de verdad, y la lista no lo repite.
    api.mailThreads.mockResolvedValue(list(row('AAQk', 0, { provider: 'microsoft', subject: 'Permiso', last: { from: yo, mine: true, ours: true, snippet: 'Hola Ana', at: at(0) } }))); C.loadList('chat', 'dm', true); await rest();
    expect(canales().real).toEqual({ [threadKey(r)]: { provider: 'microsoft', id: 'AAQk' } }); expect(canales().lists[listKey('chat', 'dm')]!.data!.threads.map((x) => x.id)).toEqual(['AAQk']);
  });
});

describe('a qué correo se le escribe', () => {
  const c = (address: string, label: 'work' | 'personal') => ({ id: address, personId: 'ana', channel: 'mail', address, label }), two = book({ contacts: [c('casa@gmail.com', 'personal'), c('ana@norte.example', 'work')] as never });
  it('por el que hablamos de último; si no se sabe, el del trabajo; sin ninguno, ninguno', async () => {
    expect(C.mailOf(data.now, two, 'ana')).toEqual({ name: 'Ana Torres', email: 'ana@norte.example', personId: 'ana' });
    api.mailThreads.mockResolvedValue(list(row('a', 5, { people: [p('casa@gmail.com')], last: { from: p('casa@gmail.com'), mine: false, ours: false, snippet: '', at: at(5) } }), row('b', 90))); C.loadList('person', 'ana'); await rest();
    expect(C.mailOf(data.now, two, 'ana')!.email).toBe('casa@gmail.com');
    expect([C.mailOf(data.now, book(), 'ana'), C.mailOf(data.now, null, 'ana')]).toEqual([null, null]);
  });
  it('un correo al grupo no le va a quien ya no trabaja ahí; en su chat sí se le puede escribir, con su nombre', () => {
    const left = { ...data.now, people: data.now.people.filter((x: { id: string }) => x.id !== 'ana'), former: [{ ...data.now.people.find((x: { id: string }) => x.id === 'ana')!, left: { at: at(9), by: 'company' as const } }] };
    expect(C.mailsOf(left, two, chat({ kind: 'multi' }) as never)).toEqual([]);
    expect(C.mailsOf(left, two, chat({ kind: 'direct' }) as never)).toEqual([{ name: 'Ana Torres', email: 'ana@norte.example', personId: 'ana' }]);
    const mine = { ...data.now, people: data.now.people.map((x: { id: string }) => (x.id === 'ana' ? { ...x, left: { at: at(9), by: 'me' as const } } : x)) };
    expect(C.mailsOf(mine, two, chat({ kind: 'multi' }) as never)).toEqual([]);
  });
  it('en un grupo que deja escribir en anónimo no se propone a nadie', () => {
    expect(C.mailsOf(data.now, two, chat({ kind: 'multi' }) as never).map((x) => x.email)).toEqual(['ana@norte.example']);
    expect(C.mailsOf(data.now, two, chat({ kind: 'multi', anonAllowed: true }) as never)).toEqual([]);
  });
});

describe('llegar a un chat a contestar algo', () => {
  it('lo que ya se trajo en su ficha o en su empresa se ve sin volver a buscarlo; de dos copias, la más nueva', async () => {
    api.mailThreads.mockResolvedValueOnce(list(row('a', 5))); C.loadList('person', 'ana'); await rest(); await new Promise((r) => setTimeout(r, 3));
    api.mailThreads.mockResolvedValueOnce(list(row('a', 5, { mails: 7 }))); C.loadList('chat', 'dm'); await rest();
    expect(C.threadAt(canales(), { provider: 'google', id: 'a' })!.mails).toBe(7); expect(C.threadAt(canales(), { provider: 'google', id: 'z' })).toBeUndefined();
    const g = talk('teams', '19:g@thread.v2', { isGroup: true, name: 'Marco' }); api.teamsWith.mockResolvedValue({ numbers: [], chats: [], groups: [g], accounts: [] }); C.loadTeams('person', 'ana'); await rest();
    expect(C.talkAt(canales(), { accountId: 'teams', jid: g.jid })!.name).toBe('Marco'); expect(C.talkAt(canales(), { accountId: 'a1', jid: g.jid })).toBeUndefined();
  });
});

describe('qué ha hecho cada quien en un hilo de correo', () => {
  const leo = p('leo@sur.example', 'Leo Mora'), rosa = p('rosa.vela@sur.example', 'Rosa Vela'), rosa2 = p('rosa.vela@sur-dev.example', 'Rosa Vela'), T = (d: number) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  const item = (id: string, day: number, from: typeof ana, to: (typeof ana)[], cc: (typeof ana)[] = [], more: object = {}) => ({ id, at: T(day), from, to, cc, text: 'Hola', trimmed: false, files: [], reactions: [], added: [], mine: from === yo, ours: false, ...more });
  const thread = (items: object[], more: Partial<MailThreadFullDTO> = {}): MailThreadFullDTO => ({ provider: 'google', id: 't1', accountEmail: yo.email, subject: 'Cobro', mails: items.length, people: [ana, leo, rosa, rosa2], items, cut: false, reply: { to: [ana], cc: [rosa2], subject: 'Re: Cobro' }, lastId: 'm9', owed: false, ...more }) as unknown as MailThreadFullDTO;
  const t = () => thread([item('1', 1, ana, [yo], [leo, rosa]), item('2', 2, yo, [ana], [leo, rosa]), item('3', 3, ana, [yo], [rosa2], { added: [leo], again: [rosa2] }), item('4', 4, ana, [yo], [rosa2])], { signs: { [ana.email]: { role: 'Tesorera', phones: ['300 555 0101'] } } });

  it('cuántas veces ha escrito, quién solo va en copia y a quién ya no le llega', () => {
    expect(C.partOf(t(), [ana.email])).toEqual({ wrote: 3, last: T(4), copied: false, added: null, moved: null, out: false, apart: false, sign: { role: 'Tesorera', phones: ['300 555 0101'] } });
    expect(C.partOf(t(), [leo.email])).toMatchObject({ wrote: 0, last: null, copied: true, out: true, sign: null });
    // A quien le escriben directo no «solo va en copia», aunque no haya contestado.
    expect(C.partOf(thread([item('1', 1, ana, [yo, leo])]), [leo.email])).toMatchObject({ wrote: 0, copied: false, out: false });
  });
  it('quién sumó a alguien y cuándo; si el hilo viene cortado no se sabe, y no se dice', () => {
    expect(C.partOf(t(), [leo.email]).added).toEqual({ by: ana, at: T(3) });
    expect(C.partOf(thread([item('1', 1, ana, [yo]), item('2', 2, yo, [ana], [leo], { added: [leo] })]), [leo.email]).added).toEqual({ by: null, at: T(2) });
    expect(C.partOf(thread([item('1', 1, ana, [yo]), item('2', 2, ana, [yo], [leo], { added: [leo] })], { cut: true }), [leo.email]).added).toBeNull();
  });
  it('si aparece desde otro dominio se avisa; otro correo de su misma empresa no es para alarmarse', () => {
    expect(C.partOf(t(), [rosa.email, rosa2.email]).moved).toEqual({ email: rosa2.email, at: T(3) });
    const same = p('rosa.vela@mail.sur.example', 'Rosa Vela'), th = thread([item('1', 1, ana, [yo], [rosa]), item('2', 2, ana, [yo], [same], { again: [same] })]);
    expect(C.partOf(th, [rosa.email, same.email]).moved).toBeNull();
  });
  it('un correo que no vieron todos dice a quiénes les llegó: contestarles a todos sería un error', () => {
    const c = (id: string | null, people: (typeof ana)[], lastId: string) => ({ id, people, of: id && '1', reply: null, owed: false, lastId }), circles = [c(null, [ana, leo], '4'), c('2', [ana, { email: 'yo.casa@gmail.com', name: yo.name }], '3')];
    const got = C.mailItems(thread([item('1', 1, ana, [yo], [leo]), item('2', 2, ana, [yo], [], { aside: '2' }), item('3', 3, yo, [ana], [], { aside: '2' }), item('4', 4, ana, [yo], [leo])], { circles }), book(), data.now);
    // Ni quien lo escribió ni yo se nombran. Otra dirección con mi nombre sí, por la dirección: puede ser de alguien más.
    const casa = { email: 'yo.casa@gmail.com', name: null };
    expect(got.map((i) => [i.aside, i.only])).toEqual([[undefined, undefined], ['2', [casa]], ['2', [ana, casa]], [undefined, undefined]]);
  });
  it('de dos firmas de la misma persona vale la del hilo más reciente', () => {
    const at = (day: number, role: string) => ({ data: thread([item('1', day, ana, [yo])], { signs: { [ana.email]: { role, phones: [] } } }), error: null, busy: false, at: 1 });
    expect(C.signsRead({ a: at(9, 'Gerente'), b: at(2, 'Analista'), c: { data: null, error: null, busy: true, at: 0 } } as never)).toEqual({ [ana.email]: { role: 'Gerente', phones: [] } });
  });
  it('si el correo dejó saber quién es alguien, la libreta se vuelve a leer', async () => {
    await C.loadBook(); api.mailBook.mockClear();
    api.mailThread.mockResolvedValueOnce(thread([item('1', 1, ana, [yo])])); await C.loadThread({ provider: 'google', id: 't1' }); expect(api.mailBook).not.toHaveBeenCalled();
    api.mailThread.mockResolvedValueOnce(thread([item('1', 1, ana, [yo])], { id: 't2', met: true })); await C.loadThread({ provider: 'google', id: 't2' }); await rest(); expect(api.mailBook).toHaveBeenCalledTimes(1);
  });
});
