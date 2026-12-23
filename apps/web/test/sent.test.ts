import { beforeEach, describe, expect, it, vi } from 'vitest';

// «Enviado» se dice cuando el servidor lo recibió, y reintentar no manda dos veces lo mismo (CH125).
const box = vi.hoisted(() => ({ end: new Map<string, (left: unknown) => void>(), out: [] as string[], discard: vi.fn(), went: [] as string[] }));
vi.mock('../src/app-client.ts', () => ({ client: { sent: (id: string) => new Promise((ok) => { box.end.set(id, ok); }), discard: box.discard } }));
vi.mock('../src/menu.tsx', () => ({ toast: vi.fn() }));
vi.mock('../src/router.ts', () => ({ navigate: (to: string) => box.went.push(to) }));
vi.mock('../src/i18n.ts', () => ({ t: (k: string) => k }));

const { sendAll, takeBack, waitsInChat, whyNot } = await import('../src/sent.ts');
const { toast } = await import('../src/menu.tsx');

const part = (key: string, fails = false) => ({ key, send: async () => { if (fails) throw new Error('Sin conexión'); box.out.push(key); return `${key}#${box.out.filter((x) => x === key).length}`; } });
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const no = (id: string, conversationId = 'b') => ({ clientMessageId: id, conversationId, error: 'Ya no puedes escribir aquí' }) as any;
beforeEach(() => { box.end.clear(); box.out.length = 0; box.went.length = 0; vi.clearAllMocks(); });

describe('mandar algo desde otra parte', () => {
  it('salen en orden y no termina hasta que el servidor contestó por todos', async () => {
    let left: unknown = 'esperando';
    void sendAll([part('a'), part('b'), part('c')], new Map()).then((x) => { left = x; });
    await settle();
    expect(box.out).toEqual(['a', 'b', 'c']);
    box.end.get('c#1')!(null); box.end.get('a#1')!(null); await settle();
    expect(left).toBe('esperando');
    box.end.get('b#1')!(null); await settle();
    expect(left).toEqual([]);
  });
  it('al reintentar solo sale lo que no llegó', async () => {
    const went = new Map<string, string>(), parts = [part('a'), part('b')];
    const first = sendAll(parts, went);
    await settle(); box.end.get('a#1')!(null); box.end.get('b#1')!(no('b#1'));
    const left = await first;
    expect(left.map((p) => p.clientMessageId)).toEqual(['b#1']);
    takeBack(left);
    expect(box.discard.mock.calls).toEqual([['b#1']]);
    const second = sendAll(parts, went);
    await settle();
    expect(box.out).toEqual(['a', 'b', 'b']);
    // Lo que ya había llegado se vuelve a mirar, no a mandar.
    box.end.get('a#1')!(null); box.end.get('b#2')!(null);
    expect(await second).toEqual([]);
  });
  it('si algo falla a mitad de camino, lo que ya va en la cola no se repite', async () => {
    const went = new Map<string, string>();
    await expect(sendAll([part('a'), part('b', true), part('c')], went)).rejects.toThrow('Sin conexión');
    expect(box.out).toEqual(['a']);
    void sendAll([part('a'), part('b'), part('c')], went);
    await settle();
    expect(box.out).toEqual(['a', 'b', 'c']);
  });
  it('dice por qué no salió, y si la ventana ya se cerró lleva al chat donde quedó', () => {
    expect(whyNot(no('x'))).toBe('chat.notSent · Ya no puedes escribir aquí');
    expect(whyNot({ ...no('x'), error: undefined })).toBe('chat.notSent');
    waitsInChat(no('x', 'grupo'));
    const [text, action] = vi.mocked(toast).mock.calls[0]!;
    expect(text).toBe('chat.notSent · Ya no puedes escribir aquí');
    action!.run();
    expect(box.went).toEqual(['/c/grupo']);
  });
});
