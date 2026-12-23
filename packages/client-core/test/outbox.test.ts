/** La cola de envíos: sale completa y en orden, solo con la cuenta de quien escribió, y es una para todas las pestañas (CH125). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../src/api.ts';
import { TieComsClient } from '../src/client.ts';
import { MemoryStorage } from '../src/storage.ts';

const KEY = 'u:beto:outbox';
/** Un cliente de Beto con la red en manos de la prueba: cada envío espera a que ella conteste. */
function app(storage = new MemoryStorage()) {
  const notices: any[] = [];
  const c: any = new TieComsClient({ baseUrl: 'http://api.invalid', platform: 'web', deviceName: 'prueba', storage, onNotice: (n: any) => notices.push(n) } as any);
  const row = (id: string) => ({ id, lastMessageSeq: 0, lastEventSeq: 0, lastReadSeq: 0, historyFromSeq: 0, unread: 0 });
  c.schedulePersist = () => {};
  c.state = { ...c.state, status: 'ready', data: { me: { id: 'beto' }, conversations: [row('uno'), row('dos')] } };
  c.lastBootstrapAt = Infinity;
  let seq = 0;
  const calls: { body: string; to: string; ok: (extra?: object) => Promise<void>; fail: (e: unknown) => Promise<void> }[] = [];
  const settle = () => vi.advanceTimersByTimeAsync(0);
  c.request = (path: string, { json }: any) => new Promise((ok, fail) => calls.push({
    body: json.body, to: path.split('/')[2]!,
    ok: async (extra = {}) => { ok({ message: { id: `m${++seq}`, seq, conversationId: path.split('/')[2], authorId: 'beto', kind: 'text', body: json.body, clientMessageId: json.clientMessageId, createdAt: new Date().toISOString(), ...extra } }); await settle(); },
    fail: async (e) => { fail(e); await settle(); },
  }));
  const say = async (body: string, to = 'uno', extra = {}) => { const id = await c.send(to, body, null, null, extra); await settle(); return id; };
  const disk = async () => ((await storage.get<any[]>(KEY)) ?? []).map((p) => p.body);
  return { c, calls, say, settle, disk, storage, notices, sent: () => calls.map((x) => x.body), waiting: () => c.state.pending.map((p: any) => p.body) };
}
const offline = () => new TypeError('Failed to fetch');
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('sale completa', () => {
  it('lo que se escribe mientras sale el anterior también sale, sin esperar a un tercero', async () => {
    const { c, calls, say, sent, disk } = app();
    await say('ya voy para allá'); await say('llevo las llaves');
    expect(sent()).toEqual(['ya voy para allá']);
    const second = c.sent(c.state.pending[1].clientMessageId);
    await calls[0]!.ok();
    expect(sent()).toEqual(['ya voy para allá', 'llevo las llaves']);
    await calls[1]!.ok();
    expect(await second).toBeNull();
    expect(c.state.pending).toEqual([]);
    expect(await disk()).toEqual([]);
  });
  it('el que no pudo salir se vuelve a intentar aunque se escriba otro, y el otro no se le adelanta', async () => {
    const { calls, say, sent } = app();
    await say('primero');
    await calls[0]!.fail(offline());
    await say('segundo');
    expect(sent()).toEqual(['primero']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent()).toEqual(['primero', 'primero']);
    await calls[1]!.ok();
    expect(sent()).toEqual(['primero', 'primero', 'segundo']);
  });
  it('un chat que espera no detiene a los demás, y uno que el servidor no quiere tampoco', async () => {
    const { c, calls, say, sent } = app();
    await say('no pasa'); await say('para el otro', 'dos'); await say('detrás');
    await calls[0]!.fail(offline());
    expect(sent()).toEqual(['no pasa', 'para el otro']);
    await calls[1]!.ok();
    await vi.advanceTimersByTimeAsync(5000);
    await calls[2]!.fail(new ApiRequestError(403, 'forbidden', 'No'));
    expect(sent()).toEqual(['no pasa', 'para el otro', 'no pasa', 'detrás']);
    await calls[3]!.ok();
    expect(c.state.pending).toMatchObject([{ body: 'no pasa', status: 'failed', error: 'No' }]);
    // Uno que ya no se va a intentar no deja relojes corriendo.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent()).toHaveLength(4);
  });
  it('al volver la conexión sale ya, sin esperar lo que faltaba', async () => {
    const { c, calls, say, sent } = app();
    await say('hola');
    for (let i = 0; i < 5; i++) { await calls[i]!.fail(offline()); if (i < 4) await vi.advanceTimersByTimeAsync(20_000); }
    expect(sent()).toHaveLength(5);
    await c.resync(); await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toHaveLength(6);
  });
});

describe('solo con la cuenta de quien escribió', () => {
  const swap = (c: any) => { void c.handleSignedOut(); c.state = { ...c.state, status: 'ready', data: { me: { id: 'caro' }, conversations: [] } }; };
  it('si a mitad de camino entra otra persona, lo que falta no sale', async () => {
    const { c, calls, settle, sent, storage } = app();
    // Los dos estaban en la cola cuando volvió la señal.
    void c.send('uno', 'renuncio el viernes'); void c.send('uno', 'no le digas a nadie'); await settle();
    swap(c);
    await calls[0]!.ok();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toEqual(['renuncio el viernes']);
    expect(await storage.get('u:caro:outbox')).toBeUndefined();
  });
  it('lo que la conexión no alcanzó a confirmar tampoco se reintenta con la otra', async () => {
    const { c, say, sent } = app();
    let lost: (e: Error) => void;
    c.socket = { connected: true, removeAllListeners() {}, disconnect() {}, timeout: () => ({ emitWithAck: () => new Promise((_, no) => { lost = no; }) }) };
    await say('renuncio el viernes');
    swap(c);
    lost!(new Error('operation has timed out'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toEqual([]);
  });
});

describe('una cola para todas las pestañas', () => {
  it('guardar en una no borra lo que otra dejó por enviar, y lo ya entregado no vuelve', async () => {
    const storage = new MemoryStorage(), closed = app(storage), open = app(storage);
    await closed.say('llego a las 3, no me esperen');
    await closed.calls[0]!.fail(offline());
    await open.say('hola', 'dos');
    expect(await open.disk()).toEqual(['llego a las 3, no me esperen', 'hola']);
    await open.calls[0]!.ok();
    expect(await open.disk()).toEqual(['llego a las 3, no me esperen']);
  });
  it('al volver la conexión, la que sigue abierta manda lo que dejó la que se cerró', async () => {
    const storage = new MemoryStorage(), closed = app(storage), open = app(storage);
    await closed.say('llego a las 3, no me esperen');
    await closed.calls[0]!.fail(offline());
    await open.c.resync(); await vi.advanceTimersByTimeAsync(0);
    expect(open.sent()).toEqual(['llego a las 3, no me esperen']);
    await open.calls[0]!.ok();
    expect(await open.disk()).toEqual([]);
    await open.c.resync(); await vi.advanceTimersByTimeAsync(0);
    expect(open.sent()).toHaveLength(1);
  });
  it('lo que el servidor no quiso se queda donde se escribió, y descartarlo lo quita de una vez', async () => {
    const storage = new MemoryStorage(), a = app(storage), b = app(storage);
    const id = await a.say('no pasa');
    await a.calls[0]!.fail(new ApiRequestError(403, 'forbidden', 'No'));
    await b.c.resync();
    expect(b.waiting()).toEqual([]);
    a.c.discard(id); await a.settle();
    expect(await a.disk()).toEqual([]);
  });
  it('sin forma de guardar de una vez (otras plataformas) también junta lo de las dos', async () => {
    const storage = new MemoryStorage(); (storage as any).update = undefined;
    const a = app(storage), b = app(storage);
    await a.say('una'); await b.say('otra', 'dos');
    expect(await a.disk()).toEqual(['una', 'otra']);
  });
});

it('pedí respuesta y el servidor es uno que aún no la sabe pedir: salió, pero sin exigirla, y se dice', async () => {
  const { calls, say, notices } = app();
  await say('¿quién lleva las llaves?', 'uno', { ask: { kind: 'answer' } });
  await calls[0]!.ok();
  expect(notices).toEqual([{ kind: 'askDropped', conversationId: 'uno' }]);
  await say('¿y el carro?', 'uno', { ask: { kind: 'answer' } });
  await calls[1]!.ok({ ask: { kind: 'answer', total: 1, done: 0 } });
  // «Pedir siempre» en un chat donde ya no hay a quién: sale normal, y eso no se avisa.
  await say('hola', 'uno', { ask: { kind: 'receipt', auto: true } });
  await calls[2]!.ok();
  expect(notices).toHaveLength(1);
});
