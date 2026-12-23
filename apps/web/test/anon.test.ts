import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AnonCommentDTO, AnonPostDTO } from '@tiecoms/contracts';

vi.hoisted(() => vi.stubGlobal('document', { documentElement: {} }));
const { setLang } = await import('../src/i18n.ts');
const { ago, commentTree, leakIn, mergeFeed, moderated, nextVote, parentsOf, rankOf, startsFolded, withVote } = await import('../src/anon.ts');
beforeAll(() => setLang('es'));

// El espacio anónimo (CH125): lo que decide la pantalla sin preguntarle al servidor.
const c = (id: string, parentId: string | null, score: number, min: number): AnonCommentDTO =>
  ({ id, postId: 'p', parentId, alias: null, mine: false, op: false, body: id, createdAt: `2026-12-22T10:${String(min).padStart(2, '0')}:00Z`, editedAt: null, removed: null, score, myVote: 0 });
const p = (id: string, min: number, extra: Partial<AnonPostDTO> = {}) => ({ id, seq: min, createdAt: `2026-12-22T10:0${min}:00Z`, mine: false, score: 0, myVote: 0, ...extra }) as AnonPostDTO;
const shape = (nodes: ReturnType<typeof commentTree>): unknown[] => nodes.map((n) => (n.kids.length ? [n.c.id, shape(n.kids)] : n.c.id));

describe('hilo anónimo', () => {
  const list = [c('a', null, 1, 1), c('b', null, 5, 2), c('a1', 'a', 0, 3), c('a2', 'a', 3, 4), c('a21', 'a2', 0, 5), c('suelto', 'ya-no-viene', 0, 6)];
  it('cada respuesta queda debajo de lo que contesta y lo más votado, primero', () => {
    const tree = commentTree(list, 'top');
    expect(shape(tree)).toEqual(['b', ['a', [['a2', ['a21']], 'a1']], 'suelto']);
    expect(tree.find((n) => n.c.id === 'a')!.under).toBe(3);
  });
  it('por fecha, lo último arriba', () => expect(commentTree(list, 'new').map((n) => n.c.id)).toEqual(['suelto', 'b', 'a']));
  it('votar no mueve nada bajo el dedo; lo mío recién escrito va de primero y lo ajeno, al final', () => {
    const rank = rankOf(commentTree(list, 'top'));
    const later = [...list.map((x) => (x.id === 'a' ? { ...x, score: 99 } : x)), c('ajeno', null, 50, 8), c('mio', null, 0, 9)];
    expect(commentTree(later, 'top', rank, new Set(['mio'])).map((n) => n.c.id)).toEqual(['mio', 'b', 'a', 'suelto', 'ajeno']);
  });
  it('un enlace a una respuesta abre todo lo que la contiene', () => expect([...parentsOf(list, 'a21')]).toEqual(['a2', 'a']));
  it('recoge lo muy bajado y, solo en hilos largos, lo muy adentro', () => {
    const node = commentTree(list, 'top').find((n) => n.c.id === 'a')!;
    expect([startsFolded(node, 0, 6), startsFolded(node, 2, 6), startsFolded(node, 2, 60)]).toEqual([false, false, true]);
    expect(startsFolded({ c: c('x', null, -4, 1), kids: [], under: 0 }, 0, 1)).toBe(true);
  });
});

describe('votos', () => {
  it('la misma flecha lo quita y la otra lo cambia por completo', () => {
    expect([nextVote(0, 1), nextVote(1, 1), nextVote(1, -1)]).toEqual([1, 0, -1]);
    expect(withVote({ score: 4, myVote: 1 as const }, -1)).toEqual({ score: 2, myVote: -1 });
  });
});

describe('lo que llega mientras alguien lee', () => {
  const shown = [p('uno', 3), p('dos', 2), p('tres', 1)], AS_OF = '2026-12-22T10:03:30.000Z';
  it('actualiza en su sitio y cuenta aparte lo nuevo de otras personas', () => {
    const m = mergeFeed(shown, [p('nuevo', 5), p('mio', 4, { mine: true }), p('dos', 2, { score: 9 }), p('uno', 3), p('tres', 1)], true, AS_OF);
    expect(m.posts.map((x) => [x.id, x.score])).toEqual([['uno', 0], ['dos', 9], ['tres', 0]]);
    expect(m.fresh).toBe(1);
  });
  it('quita lo que ya no está solo si la respuesta trae todo', () => {
    expect(mergeFeed(shown, [p('uno', 3)], true, AS_OF).posts.map((x) => x.id)).toEqual(['uno']);
    expect(mergeFeed(shown, [p('uno', 3)], false, AS_OF).posts).toHaveLength(3);
  });
  it('moderar se ve enseguida: lo fijado sube y lo quitado desaparece', () => {
    const all = [p('uno', 3), p('dos', 2), p('tres', 1)], ids = (x: AnonPostDTO[]) => x.map((y) => y.id);
    expect(ids(moderated(all, p('dos', 2, { pinned: true }), 'hot', false))).toEqual(['dos', 'uno', 'tres']);
    // En «Lo más votado» no hay fijadas arriba, y lo que ya estaba fijado no se mueve al cerrarlo.
    expect(ids(moderated(all, p('dos', 2, { pinned: true }), 'top', false))).toEqual(['uno', 'dos', 'tres']);
    const pinned = [p('uno', 3, { pinned: true }), p('dos', 2, { pinned: true })];
    expect(moderated(pinned, p('dos', 2, { pinned: true, locked: true }), 'hot', false).map((x) => [x.id, !!x.locked])).toEqual([['uno', false], ['dos', true]]);
    expect(ids(moderated(all, p('dos', 2, { removed: 'moderator' }), 'hot', false))).toEqual(['uno', 'tres']);
    // «Deshacer» la devuelve a donde estaba.
    expect(ids(moderated([p('uno', 3), p('tres', 1)], p('dos', 2), 'hot', false, 1))).toEqual(['uno', 'dos', 'tres']);
    // En «Lo mío» se queda, para que quien la escribió sepa qué pasó.
    expect(ids(moderated(all, p('dos', 2, { removed: 'moderator' }), 'hot', true))).toEqual(['uno', 'dos', 'tres']);
  });
  it('una publicación vieja que no se había traído no es nueva', () => expect(mergeFeed(shown, [p('vieja', 0)], false, AS_OF).fresh).toBe(0));
});

describe('hace cuánto', () => {
  const now = Date.parse('2026-12-22T15:00:00Z');
  it('nunca da la hora exacta', () => {
    expect(ago('2026-12-22T14:59:40Z', now)).toBe('ahora');
    expect(ago('2026-12-22T14:35:00Z', now)).toMatch(/25/);
    expect(ago('2026-12-22T11:42:00Z', now)).toMatch(/hace 3/);
    for (const iso of ['2026-12-22T11:42:00Z', '2026-12-19T11:42:00Z', '2026-12-01T11:42:00Z', '2025-12-01T11:42:00Z']) expect(ago(iso, now)).not.toMatch(/42|:/);
  });
});

describe('lo que delataría a quien escribe', () => {
  it('teléfonos y correos no pasan', () => {
    for (const x of ['escríbanme al 310 555 12 34', 'mi cel es 3105551234', 'llamar a +57 310 555 1234', 'soy ana@acme.co']) expect(leakIn(x, 'Ana Díaz')).toBe('contact');
  });
  it('plata, fechas y cifras sí pasan', () => {
    for (const x of ['son $3.105.551.234 al año', 'del 2026-12-01 al 2026-12-24', 'la norma 27001 y la 9001', 'me pagan 3.500.000']) expect(leakIn(x, 'Ana Díaz')).toBeNull();
  });
  it('avisa si firma con su nombre, no si es una palabra corriente', () => {
    expect(leakIn('Atte., José', 'José Pérez')).toBe('name');
    expect(leakIn('jose perez de ventas', 'José Pérez')).toBe('name');
    expect(leakIn('que haya paz en la oficina', 'Paz Rodríguez')).toBeNull();
    expect(leakIn('atte. Paz Rodríguez', 'Paz Rodríguez')).toBe('name');
    expect(leakIn('hablé con Josefina', 'José Pérez')).toBeNull();
  });
  it('avisa si pega un enlace de chaggu que dice quién lo hizo; uno de otra página, no', () => {
    for (const x of ['entren por https://app.chaggu.com/signup?org=abc123', 'https://app.chaggu.com/invite/Xy9', 'el archivo: app.chaggu.com/archivo/k3', 'https://cita.chaggu.com/ana', 'https://app.chaggu.com/sala/abc']) expect(leakIn(x, 'Ana Díaz'), x).toBe('link');
    for (const x of ['https://www.chaggu.com', 'miren https://acme.co/noticias', 'la cita/reunión es mañana', 'https://app.chaggu.com/c/123']) expect(leakIn(x, 'Ana Díaz'), x).toBeNull();
  });
});
