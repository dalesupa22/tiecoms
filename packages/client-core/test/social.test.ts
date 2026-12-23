import type { MessageDTO } from '@tiecoms/contracts';
import { describe, expect, it } from 'vitest';
import { TieComsClient } from '../src/client.ts';
import { PollTurns, cardMoved, pollAfterVote, withOwn } from '../src/social.ts';

const base = { id: 'm1', conversationId: 'c', seq: 1, authorId: 'ana', kind: 'text', body: '', createdAt: '2026-12-22T00:00:00Z', attachments: [] } as unknown as MessageDTO;
const poll = (secret: boolean, voters: string[], mine?: string[]) => ({
  ...base, poll: { id: 'p', question: '¿?', multiple: false, secret, voters: voters.length, closesAt: null, closedAt: null, ...(mine ? { mine } : {}),
    options: [{ id: 'a', text: 'A', votes: voters.length, ...(secret ? {} : { voterIds: voters }) }, { id: 'b', text: 'B', votes: 0, ...(secret ? {} : { voterIds: [] }) }] },
}) as MessageDTO;
const ask = (people: { userId: string; doneAt: string | null; how: string | null }[] | undefined, extra: object = {}) => ({
  ...base, ask: { kind: 'answer', forAll: true, total: 2, done: 0, declined: 0, seen: 0, withdrawnAt: null, ...(people ? { people } : {}), ...extra },
}) as unknown as MessageDTO;

describe('lo mío en un mensaje que llega igual para todos', () => {
  it('encuesta con nombres: sale de quiénes votaron; secreta: se conserva lo que ya sabía', () => {
    expect(withOwn(poll(false, ['yo', 'ana']), undefined, 'yo').poll!.mine).toEqual(['a']);
    expect(withOwn(poll(false, ['ana']), poll(false, ['yo'], ['a']), 'yo').poll!.mine).toEqual([]);
    expect(withOwn(poll(true, ['x']), poll(true, [], ['b']), 'yo').poll!.mine).toEqual(['b']);
    expect(withOwn(poll(true, ['x']), undefined, 'yo').poll!.mine).toEqual([]);
  });
  it('petición: con nombres se calcula; en un grupo muy grande se conserva', () => {
    expect(withOwn(ask([{ userId: 'yo', doneAt: null, how: null }]), undefined, 'yo').ask!.mine).toBe('pending');
    expect(withOwn(ask([{ userId: 'yo', doneAt: 'ya', how: 'reply' }]), undefined, 'yo').ask!.mine).toBe('done');
    expect(withOwn(ask([{ userId: 'yo', doneAt: 'ya', how: 'declined' }]), undefined, 'yo').ask!.mine).toBe('declined');
    expect(withOwn(ask([{ userId: 'otra', doneAt: null, how: null }]), undefined, 'yo').ask!.mine).toBeNull();
    expect(withOwn(ask(undefined), ask(undefined, { mine: 'done' }), 'yo').ask!.mine).toBe('done');
    expect(withOwn(ask(undefined), undefined, 'yo').ask!.mine).toBe('pending');
    expect(withOwn(ask(undefined), undefined, 'ana').ask!.mine).toBeNull();
  });
  it('al votar en una secreta que aún no muestra resultado solo cambia lo mío', () => {
    const open = { ...poll(true, ['x'], []).poll!, hidden: true };
    open.options = open.options.map((o) => ({ ...o, votes: 0 }));
    expect(pollAfterVote(open, ['b'], 'yo')).toMatchObject({ hidden: true, voters: 2, mine: ['b'], options: [{ votes: 0 }, { votes: 0 }] });
    expect(pollAfterVote(poll(false, ['ana'], []).poll!, ['b'], 'yo')).toMatchObject({ voters: 2, mine: ['b'], options: [{ votes: 1 }, { votes: 1, voterIds: ['yo'] }] });
  });
  it('un mensaje sin nada de esto pasa tal cual', () => { expect(withOwn(base, undefined, 'yo')).toBe(base); });
});

describe('votar con varios toques seguidos', () => {
  const many = (secret: boolean, voted: string[][]) => ({
    ...base, poll: { id: 'p', question: '¿Qué días?', multiple: true, secret, voters: voted.filter((x) => x.length).length, closesAt: null, closedAt: null,
      options: ['l', 'm', 'x', 'j'].map((id, i) => ({ id, text: id, votes: voted.filter((x) => x.includes(id)).length, ...(secret ? {} : { voterIds: voted.flatMap((x, k) => (x.includes(id) ? [k ? 'ana' : 'yo'] : [])) }), i })) },
  }) as unknown as MessageDTO;
  /** Un chat con una encuesta y un servidor que contesta cuando la prueba lo diga. */
  function app(secret = false) {
    const c: any = new TieComsClient({ storage: {} } as any);
    c.schedulePersist = () => {};
    c.state = { ...c.state, data: { me: { id: 'yo' }, conversations: [] }, conversations: { c: { messages: [withOwn(many(secret, [[], ['l']]), undefined, 'yo')], loaded: true, lastEventSeq: 1 } } };
    const asked: { ids: string[]; answer: () => void; fail: () => void }[] = [];
    c.request = (_: string, { json }: any) => new Promise((answer, fail) => { asked.push({ ids: json.optionIds, answer: () => answer({ message: many(secret, [json.optionIds, ['l']]) }), fail: () => fail(new Error('sin red')) }); });
    const m = () => c.state.conversations.c.messages[0] as MessageDTO;
    const tap = (id: string) => { const mine = m().poll!.mine!; const p = c.votePoll(m(), mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id]); p.catch(() => {}); return p as Promise<void>; };
    const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    const live = (ids: string[]) => c.applyEvent({ type: 'message.updated', conversationId: 'c', eventSeq: 2, message: many(secret, [ids, ['l']]) });
    return { c, asked, m, tap, settle, live };
  }

  it('no se pierde ninguno: va uno a la vez, y de los que esperan solo el último', async () => {
    for (const secret of [false, true]) {
      const { asked, m, tap, settle, live, c } = app(secret);
      void tap('l');
      await settle();
      void tap('m'); void tap('x');
      await settle();
      expect(asked.map((a) => a.ids)).toEqual([['l']]);
      asked[0]!.answer(); live(['l']);
      await c.votedElsewhere('c', 'm1', ['l']);
      await settle();
      expect(m().poll!.mine).toEqual(['l', 'm', 'x']);
      void tap('j');
      await settle();
      expect(asked.map((a) => a.ids)).toEqual([['l'], ['l', 'm', 'x']]);
      asked[1]!.answer(); await settle();
      expect(m().poll!.mine).toEqual(['l', 'm', 'x', 'j']);
      asked[2]!.answer(); await settle();
      expect(asked).toHaveLength(3);
      expect(m().poll).toMatchObject({ mine: ['l', 'm', 'x', 'j'], voters: 2, options: [{ votes: 2 }, { votes: 1 }, { votes: 1 }, { votes: 1 }] });
      // Con todo confirmado, lo que elija desde otro dispositivo sí entra.
      await c.votedElsewhere('c', 'm1', ['j']);
      expect(m().poll!.mine).toEqual(['j']);
    }
  });
  it('la encuesta que llega mientras tanto no borra el toque que falta por confirmar', async () => {
    const turns = new PollTurns(), net = poll(true, ['x'], []).poll!;
    expect(turns.over('p', net)).toBe(net);
    let ok = () => {};
    const voting = turns.vote('p', [], ['b'], () => {}, () => new Promise<void>((r) => { ok = r; }));
    expect(turns.over('p', net)).toMatchObject({ mine: ['b'], voters: 2 });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    ok(); await voting;
    expect(turns.over('p', net)).toBe(net);
  });
  it('falla uno viejo: no pasa nada; falla el último: queda lo que el servidor sí tiene', async () => {
    const { asked, m, tap, settle } = app();
    const first = tap('l');
    await settle();
    const second = tap('m');
    asked[0]!.fail();
    await expect(first).resolves.toBeUndefined();
    await settle();
    expect(m().poll!.mine).toEqual(['l', 'm']);
    asked[1]!.answer();
    await second;
    const third = tap('x');
    await settle();
    asked[2]!.fail();
    await expect(third).rejects.toThrow('sin red');
    expect(m().poll).toMatchObject({ mine: ['l', 'm'], voters: 2, options: [{ votes: 2 }, { votes: 1 }, { votes: 0 }, { votes: 0 }] });
  });
});

describe('guardados', () => {
  const list = (messages: Record<string, string | null>) => ({ total: Object.keys(messages).length, messages, folders: [] });
  /** Una app con sus guardados y un servidor que contesta cuando la prueba lo diga. */
  function app(messages: Record<string, string | null>) {
    const nothing = { get: async () => null, set: async () => {}, remove: async () => {} };
    const c: any = new TieComsClient({ apiOrigin: 'http://127.0.0.1:1', storage: nothing, secrets: nothing, device: { deviceId: 'p', name: 'p', platform: 'web' } } as any);
    c.state = { ...c.state, saved: list(messages) };
    const asked: { path: string; answer: (v: unknown) => void; fail: (e: Error) => void }[] = [];
    c.request = (path: string) => new Promise((answer, fail) => { asked.push({ path, answer, fail }); });
    const now = async (path: string) => { for (let i = 0; i < 20; i++) { await Promise.resolve(); const hit = asked.findIndex((x) => x.path === path); if (hit >= 0) return asked.splice(hit, 1)[0]!; } throw new Error(`no se pidió ${path}`); };
    return { c, now, saved: () => Object.keys(c.getState().saved.messages) };
  }

  it('una lista que venía de antes no revive lo que acabo de quitar', async () => {
    const { c, now, saved } = app({ m1: null });
    const loading = c.loadSaved();
    const old = await now('/saved/index');
    const removing = c.unsaveMessage('m1');
    expect(saved()).toEqual([]);
    old.answer(list({ m1: null }));
    await Promise.resolve();
    expect(saved()).toEqual([]);
    (await now('/saved/messages/m1')).answer({});
    await removing;
    (await now('/saved/index')).answer(list({}));
    await loading;
    expect(saved()).toEqual([]);
  });

  it('si el servidor no acepta un cambio, vuelve solo ese mensaje', async () => {
    const { c, now, saved } = app({ m1: null });
    const removing = c.unsaveMessage('m1');
    const saving = c.saveMessage('m2');
    expect(saved()).toEqual(['m2']);
    (await now('/saved/messages/m1')).fail(new Error('sin red'));
    await expect(removing).rejects.toThrow('sin red');
    (await now('/saved/messages/m2')).answer({});
    await saving;
    expect(saved().sort()).toEqual(['m1', 'm2']);
  });
});

describe('tableros: se pintan antes de que conteste el servidor', () => {
  const card = (id: string, columnId: string) => ({ id, columnId, boardId: 't', doneAt: null, interested: 0, iAmIn: false }) as any;
  const board = () => ({ id: 't', columns: [{ id: 'a', done: false }, { id: 'z', done: true }], cards: [card('1', 'a'), card('2', 'a'), card('3', 'z')] }) as any;
  const order = (cards: any[]) => cards.map((c) => c.id + c.columnId).join(' ');
  it('mover: delante de otra, al final, y lo que llega a una columna que termina queda hecho', () => {
    const b = board();
    expect(order(cardMoved(b, '2', 'a', '1'))).toBe('2a 1a 3z');
    expect(order(cardMoved(b, '1', 'z', '3'))).toBe('2a 1z 3z');
    const done = cardMoved(b, '1', 'z', null);
    expect([order(done), !!done.at(-1)!.doneAt]).toEqual(['2a 3z 1z', true]);
    expect(cardMoved({ ...b, cards: done }, '1', 'a', null).at(-1)!.doneAt).toBeNull();
    // La vecina ya no está ahí (la movió otra persona): al final. Sobre sí misma, o si ya no existe, nada.
    expect(order(cardMoved(b, '1', 'a', '3'))).toBe('2a 3z 1a');
    expect(cardMoved(b, '1', 'a', '1')).toBe(b.cards);
    expect(cardMoved(b, 'x', 'a', null)).toBe(b.cards);
  });
  it('si el servidor no acepta el cambio, vuelve a como está allá; lo que llega mientras tanto no lo pisa', async () => {
    const c: any = new TieComsClient({ baseUrl: 'http://x', platform: 'web', deviceName: 't', storage: { get: async () => null, set: async () => {}, del: async () => {}, clearPrefix: async () => {} } as any });
    c.state = { ...c.state, boards: { t: board() } };
    let fail: (e: Error) => void;
    c.request = (path: string) => (path === '/boards/t' ? Promise.resolve(board()) : new Promise((_, no) => { fail = no; }));
    const moving = c.moveCard(card('1', 'a'), 'z');
    expect(order(c.state.boards.t.cards)).toBe('2a 3z 1z');
    await c.loadBoard('t');
    expect(order(c.state.boards.t.cards)).toBe('2a 3z 1z');
    fail!(new Error('no'));
    await expect(moving).rejects.toThrow('no');
    await new Promise((r) => setTimeout(r));
    expect(order(c.state.boards.t.cards)).toBe('1a 2a 3z');
  });
});
