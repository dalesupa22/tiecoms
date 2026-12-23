/**
 * Dos apps de verdad contra un API local (API_URL): lo que una hace, la otra lo ve. Sin API_URL no corre.
 *   API_URL=http://127.0.0.1:3941 npx vitest run test/social-live.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TieComsClient } from '../src/client.ts';
import { MemoryStorage } from '../src/storage.ts';

const API = process.env.API_URL;
const run = randomUUID().slice(0, 8);
const until = async <T>(fn: () => T | undefined | null | false, what: string, ms = 4000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error(`no pasó: ${what}`); await new Promise((r) => setTimeout(r, 15)); }
};
type App = TieComsClient & { name: string };
let ana: App, beto: App;
const others: App[] = [];
const mail = (name: string) => `${name.toLowerCase()}.live.${run}@example.com`, PASS = 'clave-segura-123';
function device(name: string): App {
  let secret: string | null = null;
  const app = new TieComsClient({ baseUrl: API!, platform: 'web', deviceName: 'vitest', storage: new MemoryStorage(), secrets: { get: async () => secret, set: async (t) => { secret = t; } } }) as App;
  app.name = name;
  return app;
}
async function open(name: string, orgInviteToken?: string): Promise<App> {
  const app = device(name);
  // Cada alta desde otra IP, para no chocar con el límite por minuto.
  const original = globalThis.fetch;
  globalThis.fetch = (u, i: any = {}) => original(u, { ...i, headers: { ...(i.headers instanceof Headers ? Object.fromEntries(i.headers) : i.headers), 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } });
  try { await app.signup({ name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} ${run}` }), email: mail(name), password: PASS }); } finally { globalThis.fetch = original; }
  await until(() => app.getState().connection === 'online', `${name} en línea`);
  return app;
}
/** La misma persona en otro dispositivo, con los avisos que le llegan a su cuenta. */
async function elsewhere(a: App) {
  const app = device(a.name), heard: { type: string }[] = [];
  await app.login(mail(a.name), PASS);
  await until(() => app.getState().connection === 'online', `${a.name} en línea en otro dispositivo`);
  (app as unknown as { socket: { on: (name: string, f: (e: { type: string }) => void) => void } }).socket.on('account.event', (e) => heard.push(e));
  return { app, heard };
}
const me = (a: App) => a.getState().data!.me.id;
const chat = (a: App, id: string) => a.getState().data?.conversations.find((c) => c.id === id);
const msgs = (a: App, id: string) => a.getState().conversations[id]?.messages ?? [];
const find = (a: App, id: string, body: string) => msgs(a, id).find((m) => m.body.startsWith(body));

describe.skipIf(!API)('dos apps conectadas', () => {
  let con: string, obra: string;
  beforeAll(async () => {
    ana = await open('Ana');
    const invite = async () => (await ana.request<{ token: string }>(`/organizations/${ana.getState().data!.me.primaryOrgId}/invitations`, { method: 'POST', json: {} })).token;
    beto = await open('Beto', await invite());
    for (const n of ['Caro', 'Dani', 'Eva']) others.push(await open(n, await invite()));
    con = (await ana.request<{ id: string }>('/directs', { method: 'POST', json: { userId: me(beto) } })).id;
    obra = (await ana.request<{ conversationId: string }>('/groups', { method: 'POST', json: { name: 'Obra', target: { kind: 'org' }, memberIds: [me(beto), me(others[0]!)] } })).conversationId;
    for (const a of [ana, beto]) for (const id of [con, obra]) { await until(() => chat(a, id), `${a.name} ve el chat`); await a.openConversation(id); }
  });
  afterAll(async () => { for (const a of [ana, beto, ...others]) await a?.logout().catch(() => {}); });

  it('respuesta obligatoria: aparece al otro lado, frena lo que no es respuesta y lo deja salir como respuesta', async () => {
    await ana.send(con, '¿Apruebas el presupuesto?', null, null, { ask: { kind: 'answer' } });
    const pending = await until(() => chat(beto, con)?.asks, 'a Beto le piden respuesta');
    const q = await until(() => find(beto, con, '¿Apruebas'), 'le llegó el mensaje');
    expect(pending[0]!.messageId).toBe(q.id);
    expect(q.ask).toMatchObject({ kind: 'answer', mine: 'pending' });
    expect(find(ana, con, '¿Apruebas')!.ask!.mine ?? null).toBeNull();
    // Escribe otra cosa: no sale, y la app sabe por qué.
    await beto.send(con, 'Sí, dale');
    const stuck = await until(() => beto.getState().pending.find((p) => p.status === 'failed'), 'quedó sin salir');
    expect(stuck).toMatchObject({ needsAnswer: true, error: expect.stringContaining('pide tu respuesta') });
    beto.retryAsAnswer(stuck.clientMessageId);
    await until(() => !beto.getState().pending.length, 'salió como respuesta');
    const r = await until(() => find(ana, con, 'Sí, dale'), 'a Ana le llegó');
    expect(r.replyTo).toBe(q.id);
    await until(() => find(ana, con, '¿Apruebas')!.ask!.done === 1, 'Ana ve que contestó');
    await until(() => !chat(beto, con)?.asks, 'a Beto se le quita');
    expect(find(beto, con, '¿Apruebas')!.ask!.mine).toBe('done');
  });

  it('confirmar recibido y «pedir siempre», sin que contestar pida otra respuesta', async () => {
    await ana.setConversationPrefs(con, { alwaysAsk: 'receipt' });
    await ana.send(con, 'Te mandé el contrato');
    const m = await until(() => find(beto, con, 'Te mandé'), 'llegó');
    expect(m.ask).toMatchObject({ kind: 'receipt', auto: true, mine: 'pending' });
    await beto.setConversationPrefs(con, { alwaysAsk: 'answer' });
    // Beto contesta: aunque él también pide siempre, su respuesta no pide otra.
    await beto.send(con, 'Recibido, gracias', m.id);
    const r = await until(() => find(ana, con, 'Recibido, gracias'), 'llegó la respuesta');
    expect(r.ask ?? null).toBeNull();
    expect(chat(ana, con)!.asks).toBeUndefined();
    await ana.send(con, 'Otro aviso');
    const o = await until(() => find(beto, con, 'Otro aviso'), 'llegó otro');
    await beto.confirmAsk(o);
    expect(find(beto, con, 'Otro aviso')!.ask!.mine).toBe('done');
    await until(() => find(ana, con, 'Otro aviso')!.ask!.done === 1, 'Ana lo ve');
    await ana.setConversationPrefs(con, { alwaysAsk: null }); await beto.setConversationPrefs(con, { alwaysAsk: null });
  });

  it('encuesta: el voto se pinta ya, al otro lado llega y lo mío no se pierde aunque sea secreta', async () => {
    await ana.send(obra, '', null, null, { poll: { question: '¿Qué día?', options: ['Lunes', 'Martes'], secret: true } });
    const m = await until(() => find(beto, obra, '📊 ¿Qué día?'), 'llegó la encuesta');
    const lunes = m.poll!.options[0]!.id, { app: phone, heard } = await elsewhere(beto);
    await phone.openConversation(obra);
    const voting = beto.votePoll(m, [lunes]);
    expect(msgs(beto, obra).find((x) => x.id === m.id)!.poll).toMatchObject({ voters: 1, mine: [lunes] });
    await voting;
    await until(() => msgs(ana, obra).find((x) => x.id === m.id)!.poll!.voters === 1, 'Ana ve el voto');
    // En mi otro dispositivo también queda marcado, aunque el aviso de un voto secreto no diga qué escogí: lo pregunta.
    await until(() => msgs(phone, obra).find((x) => x.id === m.id)!.poll!.mine?.[0] === lunes, 'mi otro dispositivo lo marca');
    expect(heard.filter((e) => e.type === 'poll.voted')).toEqual([{ type: 'poll.voted', conversationId: obra, messageId: m.id }]);
    await phone.logout();
    expect(msgs(ana, obra).find((x) => x.id === m.id)!.poll!.mine).toEqual([]);
    // Llega el voto de otra persona: el mío sigue marcado.
    await others[0]!.openConversation(obra);
    await others[0]!.votePoll(m, [lunes]);
    await until(() => msgs(beto, obra).find((x) => x.id === m.id)!.poll!.voters === 2, 'Beto ve dos');
    expect(msgs(beto, obra).find((x) => x.id === m.id)!.poll!.mine).toEqual([lunes]);
    await ana.closePoll(m);
    await until(() => msgs(beto, obra).find((x) => x.id === m.id)!.poll!.closedAt, 'cerrada');
  });

  it('escribir deja el chat leído al instante, sin pasar por un número raro', async () => {
    const other = others[0]!;
    const g = (await ana.request<{ conversationId: string }>('/groups', { method: 'POST', json: { name: 'Finanzas', target: { kind: 'org' }, memberIds: [me(other)] } })).conversationId;
    await until(() => chat(other, g), 'está en el grupo');
    await ana.openConversation(g);
    for (let i = 0; i < 4; i++) await ana.send(g, `Aviso ${i}`);
    await until(() => (chat(other, g)?.unread ?? 0) >= 4, 'tiene no leídos');
    const seen: number[] = [];
    const stop = other.subscribe(() => seen.push(chat(other, g)?.unread ?? -1));
    await other.send(g, 'Listo, visto');
    await until(() => chat(other, g)?.unread === 0, 'quedó leído');
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(chat(other, g)!.unread).toBe(0);
    // Nunca sube antes de bajar.
    expect(Math.max(...seen)).toBeLessThanOrEqual(5);
  });

  it('guardados: se marcan ya, con su carpeta, y llegan a mi otro dispositivo', async () => {
    await ana.send(obra, 'La clave está en la bodega');
    const m = await until(() => find(beto, obra, 'La clave'), 'llegó');
    await beto.loadSaved();
    const f = await beto.createSavedFolder('Claves');
    const saving = beto.saveMessage(m.id, f.id);
    expect(beto.getState().saved).toMatchObject({ total: 1, messages: { [m.id]: f.id }, folders: [{ count: 1 }] });
    await saving;
    expect((await beto.listSaved({ folder: f.id })).items[0]!.message.id).toBe(m.id);
    await beto.unsaveMessage(m.id);
    expect(beto.getState().saved).toMatchObject({ total: 0, messages: {} });
  });

  const space = (a: App, id: string) => a.getState().data?.workspaces.find((w) => w.id === id);
  it('comunidad: llega sola a quien suman, y los grupos anónimos cuentan lo nuevo menos lo mío', async () => {
    const c = await ana.createCommunity({ name: 'Voces', anonRooms: [{ name: 'Desahogo' }], memberIds: [beto, ...others].map(me), groups: [{ name: 'General', access: 'everyone' }] });
    const { roomId: ideas } = await ana.createAnonRoom(c.id, { name: 'Ideas', icon: '💡' });
    await until(() => space(beto, c.id)?.community, 'Beto la ve');
    await beto.loadCommunity(c.id);
    expect(beto.getState().communities[c.id]!.groups.map((g) => g.name)).toEqual(['Avisos', 'General']);
    const p = await beto.anonPost(c.id, { roomId: ideas, title: '¿Podemos salir antes los viernes?' });
    await until(() => space(ana, c.id)?.community?.anon?.unread === 1, 'Ana tiene una nueva');
    await new Promise((r) => setTimeout(r, 200));
    expect(space(beto, c.id)!.community!.anon!.unread).toBe(0);
    for (const k of [p.id, ideas, c.id]) expect(ana.getState().anonRevision[k]).toBeGreaterThan(0);
    expect(space(ana, c.id)!.community!.anon!.rooms.map((x) => [x.name, x.unread])).toEqual([['Desahogo', 0], ['Ideas', 1]]);
    expect((await ana.anonFeed(c.id, { room: ideas })).posts.map((x) => x.id)).toEqual([p.id]);
    await ana.anonSeen(c.id, ideas);
    expect(space(ana, c.id)!.community!.anon!.unread).toBe(0);
    await ana.updateCommunity(c.id, { name: 'Voces del equipo' });
    await until(() => space(beto, c.id)?.name === 'Voces del equipo', 'le cambió el nombre');
    await ana.removeCommunityMember(c.id, me(beto));
    await until(() => !space(beto, c.id), 'la sacaron');
  });

  it('grupo privado: pedir entrar le llega a quien lo lleva, y al aceptar aparece solo', async () => {
    const c = await ana.createCommunity({ name: 'Con llave', memberIds: [me(beto)], groups: [{ name: 'Comité', access: 'private' }] });
    await until(() => space(beto, c.id)?.community, 'Beto la ve');
    const g = (await beto.loadCommunity(c.id)).groups.find((x) => x.name === 'Comité')!;
    expect(g).toMatchObject({ access: 'private', joined: false, hosts: [me(ana)] });
    expect(await beto.requestCommunityGroup(c.id, g.conversationId)).toMatchObject({ requested: true, joined: false });
    expect(beto.getState().communities[c.id]!.groups.find((x) => x.name === 'Comité')!.requested).toBe(true);
    await until(() => space(ana, c.id)?.community?.requests === 1, 'Ana ve la solicitud');
    await ana.answerCommunityRequest(c.id, g.conversationId, me(beto), true);
    await until(() => chat(beto, g.conversationId), 'Beto ya está');
    await until(() => !space(ana, c.id)?.community?.requests, 'ya no hay nada por contestar');
  });

  it('con un alias en un grupo: llega sin decir quién es, y lo mío lo reconozco solo yo', async () => {
    const c = await ana.createCommunity({ name: 'Franqueza', memberIds: [beto, ...others].map(me), groups: [{ name: 'Clima', access: 'everyone', anon: true }] });
    const g = await until(() => ana.getState().data?.conversations.find((x) => x.workspaceId === c.id && x.name === 'Clima'), 'el grupo');
    await until(() => chat(beto, g.id), 'Beto lo ve');
    for (const a of [ana, beto]) await a.openConversation(g.id);
    const { alias } = await beto.loadAnonMe(g.id);
    const sent = await beto.sendAnon(g.id, 'Nos falta escucharnos');
    expect(sent.anon!.key).toBe(alias.key);
    expect(beto.getState().pending).toEqual([]);
    const m = await until(() => find(ana, g.id, 'Nos falta'), 'llegó');
    expect(m.anon).toMatchObject({ name: alias.name });
    expect(JSON.stringify(m)).not.toContain(me(beto));
    expect((await ana.loadAnonMe(g.id)).alias.key).not.toBe(alias.key);
    await beto.editAnon(m.id, 'Nos falta escucharnos más');
    await until(() => find(ana, g.id, 'Nos falta escucharnos más'), 'cambió');
    await expect(ana.editAnon(m.id, 'otra cosa')).rejects.toThrow();
    await beto.removeAnon(m.id);
    await until(() => msgs(ana, g.id).find((x) => x.id === m.id)!.deletedAt, 'se borró');
  });

  it('tablero: lo que uno mueve el otro lo ve, y la lista dice cuántas hay nuevas', async () => {
    const c = await ana.createCommunity({ name: 'Gremio', memberIds: [me(beto)] });
    const { boardId } = await ana.createBoard(c.id, { name: 'Busco y ofrezco', columns: [{ name: 'Busco' }, { name: 'Resuelto', done: true }] });
    await until(() => space(beto, c.id)?.community?.boards?.length === 1, 'Beto ve el tablero');
    const [b] = [await beto.loadBoard(boardId), await ana.loadBoard(boardId)];
    const card = await ana.createCard(boardId, { title: 'Busco contador' });
    expect(ana.getState().boards[boardId]!.cards.map((x) => x.title)).toEqual(['Busco contador']);
    await until(() => beto.getState().boards[boardId]!.cards.length === 1, 'a Beto le llegó');
    await until(() => space(beto, c.id)!.community!.boards![0]!.fresh === 1, 'tiene una nueva');
    await beto.boardSeen(boardId, c.id);
    expect(space(beto, c.id)!.community!.boards![0]).toMatchObject({ fresh: 0, open: 1 });
    await beto.cardInterest(beto.getState().boards[boardId]!.cards[0]!, true);
    expect((await ana.cardDetail(card.id)).interestedIds).toEqual([me(beto)]);
    await ana.moveCard(card, b.columns[1]!.id);
    await until(() => beto.getState().boards[boardId]!.cards[0]!.doneAt, 'Beto la ve resuelta');
    await until(() => space(beto, c.id)!.community!.boards![0]!.open === 0, 'ya no cuenta');
  });

  it('compras: la cuota se paga, deja al día y se quita el aviso', async () => {
    const c = await ana.createCommunity({ name: 'Con cuota', memberIds: [me(beto)] });
    const fee = { kind: 'fee', name: 'Cuota', price: 10_000_000, per: 'person', validUntil: `${new Date().getFullYear() + 1}-12-31` } as const;
    await expect(ana.createStoreItem(c.id, fee)).rejects.toMatchObject({ details: { reason: 'need_seller' } });
    await ana.saveStore(c.id, { seller: { name: 'Gremio', taxId: '900.000.000-0', address: 'Calle 1 # 2-3', phone: '601 000 0000', email: 'g@ejemplo.com', returns: '' } });
    const { itemId } = await ana.createStoreItem(c.id, fee);
    await until(() => space(beto, c.id)?.community?.store?.due === 1, 'a Beto le falta');
    await beto.loadStore(c.id);
    const o = await beto.buy(c.id, itemId);
    expect(o).toMatchObject({ status: 'pending', payWith: 'test', seller: { name: 'Gremio' } });
    expect((await beto.payTest(c.id, o.id, false)).declined).toBe(true);
    await beto.payTest(c.id, o.id, true);
    expect(beto.getState().stores[c.id]).toMatchObject({ standing: { active: true }, orders: [{ status: 'paid' }] });
    expect(space(beto, c.id)!.community!.store!.due).toBe(0);
    expect((await ana.storePeople(itemId)).people.find((p) => p.userId === me(beto))!.order!.status).toBe('paid');
  });
});
