import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { vi.stubGlobal('location', { pathname: '/', search: '', href: 'http://x/', origin: 'http://x' }); vi.stubGlobal('window', { addEventListener() {} }); vi.stubGlobal('addEventListener', () => {}); });
const { parse } = await import('../src/router.ts');

describe('direcciones de una comunidad', () => {
  const at = (id: string | null, tab: string, item: string | null = null, post: string | null = null) => ({ name: 'community', id, tab, item, post });
  it.each([
    ['/comunidad', at(null, 'groups')], ['/comunidades', at(null, 'groups')], ['/comunidad/c1', at('c1', 'groups')], ['/comunidad/c1/personas', at('c1', 'people')], ['/comunidad/c1/empresas', at('c1', 'firms')], ['/comunidad/c1/empresas/x', at('c1', 'firms')],
    ['/comunidad/c1/anonimo', at('c1', 'anon')], ['/comunidad/c1/anonimo/r1', at('c1', 'anon', 'r1')], ['/comunidad/c1/anonimo/r1/p9', at('c1', 'anon', 'r1', 'p9')],
    ['/comunidad/c1/tablero/b1', at('c1', 'board', 'b1')], ['/comunidad/c1/tienda', at('c1', 'store')], ['/comunidad/c1/tienda/i1', at('c1', 'store', 'i1')],
    ['/comunidad/c1/loquesea/p9', at('c1', 'groups')], ['/comunidad/c1/tienda/i1/x', at('c1', 'store', 'i1')],
  ])('%s', (path, want) => expect(parse(path)).toEqual(want));
});
