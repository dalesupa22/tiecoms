import { renderToStaticMarkup } from 'react-dom/server';

/**
 * Una pantalla con sus efectos, sin navegador: lo que pide al abrirse, lo que le contestan y lo que se toca. Corre los ganchos de UN componente (el
 * que se le pasa); lo que tenga adentro se pinta como en el servidor. En la prueba:
 *   vi.mock('react', async (real) => (await import('./live.ts')).liveReact(await real()));
 */
interface Cell { v?: unknown; deps?: unknown[]; off?: void | (() => void) }
interface Run { cells: Cell[]; i: number; todo: (() => void)[]; dirty: boolean }
let now: Run | null = null;

const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
const cell = (first: () => Cell): Cell => now!.cells[now!.i++] ??= first();
const kept = (make: () => unknown, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.v = make(); c.deps = deps; } return c.v; };

export function liveReact(real: any) {
  const or = (name: string, live: (...a: any[]) => unknown) => (...a: any[]) => (now ? live(...a) : real[name](...a));
  return {
    ...real,
    // Sin getServerSnapshot no pinta en el servidor: se lee directo.
    useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
    useState: or('useState', (first) => {
      const run = now!, c = cell(() => ({ v: typeof first === 'function' ? first() : first }));
      return [c.v, (x: any) => { c.v = typeof x === 'function' ? x(c.v) : x; run.dirty = true; }];
    }),
    useRef: or('useRef', (v) => kept(() => ({ current: v }), [])),
    useMemo: or('useMemo', kept), useCallback: or('useCallback', (f, deps) => kept(() => f, deps)),
    useContext: or('useContext', (x) => x._currentValue),
    useEffect: or('useEffect', (go, deps) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; now!.todo.push(() => { c.off?.(); c.off = go(); }); } }),
  };
}

export function live<P>(Screen: (p: P) => unknown, first: P) {
  const run: Run = { cells: [], i: 0, todo: [], dirty: true };
  let tree: any, props = first;
  const draw = () => {
    for (let n = 0; run.dirty; n++) {
      if (n > 50) throw new Error('no deja de pintarse');
      run.dirty = false; run.i = 0; now = run;
      try { tree = Screen(props); } finally { now = null; }
      run.todo.splice(0).forEach((go) => go());
    }
  };
  /** Los elementos de la pantalla, también los que pone cada pieza la primera vez que se pinta. */
  function* all(x: any): Generator<any> {
    if (Array.isArray(x)) { for (const y of x) yield* all(y); return; }
    if (!x?.props) return;
    yield x;
    if (typeof x.type !== 'function') { yield* all(x.props.children); return; }
    now = { cells: [], i: 0, todo: [], dirty: false };
    let out: unknown; try { out = x.type(x.props); } finally { now = null; }
    yield* all(out);
  }
  const words = (x: unknown) => renderToStaticMarkup(x as never).replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const find = (type: string, text: string) => {
    const hit = [...all(tree)].find((x) => x.type === type && words(x).includes(text));
    if (!hit) throw new Error(`no está <${type}> «${text}» en: ${words(tree)}`);
    return hit;
  };
  /** Deja que conteste lo que se pidió y vuelve a pintar. */
  const settle = async () => { for (let n = 0; n < 6; n++) { await new Promise((r) => setTimeout(r)); draw(); } };
  const event = { preventDefault() {}, stopPropagation() {} };
  draw();
  return {
    settle, html: () => renderToStaticMarkup(tree), text: () => words(tree),
    has: (type: string, text = '') => [...all(tree)].some((x) => x.type === type && words(x).includes(text)),
    /** Los botones y enlaces que se ven, en orden. */
    acts: () => [...all(tree)].filter((x) => ['button', 'a'].includes(x.type) && x.props.style?.visibility !== 'hidden').map(words),
    tap: async (text: string, type = 'button') => { find(type, text).props.onClick(event); await settle(); },
    write: async (label: string, value: string) => { const box = [...all(find('label', label))].find((x) => x.type === 'input'); box.props.onChange({ target: { value }, currentTarget: { value } }); await settle(); },
    submit: async () => { [...all(tree)].find((x) => x.type === 'form').props.onSubmit(event); await settle(); },
    /** La pieza de adentro que trae los ganchos, para seguir con ella. */
    piece: (name: string) => { const x = [...all(tree)].find((y) => typeof y.type === 'function' && y.type.name === name); if (!x) throw new Error(`no está ${name}`); return live(x.type, x.props); },
    /** Escribe en la primera casilla que no tiene etiqueta aparte. */
    type: async (value: string) => { [...all(tree)].find((x) => x.type === 'input').props.onChange({ target: { value }, currentTarget: { value } }); await settle(); },
    /** Algo cambió por fuera (los datos de la app) o le cambian lo que recibe. */
    redraw: (p: P = props) => { props = p; run.dirty = true; draw(); },
  };
}
