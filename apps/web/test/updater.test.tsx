import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/app-client.ts', () => ({ client: {}, isDesktop: true }));
vi.mock('../src/menu.tsx', () => ({ toast: vi.fn() }));
vi.mock('../src/asking.tsx', () => ({ askYes: vi.fn() }));
vi.mock('../src/i18n.ts', () => ({ t: (k: string, v?: { v?: string }) => (v?.v ? `${k}:${v.v}` : k), locale: () => 'es' }));
const { createUpdater, desktopCode } = await import('../src/updater.ts');
const { UpdateBar, backAfterUpdate } = await import('../src/update-desktop.tsx');
const { losable } = await import('../src/typing.ts');
type Step = import('../src/updater.ts').Step;
type Busy = import('../src/updater.ts').Busy;
type Release = import('../src/updater.ts').Release;

const NEW: Release = { version: '0.3.33', url: 'https://www.chaggu.com/descargas/chaggu-mac.dmg' }, NEXT: Release = { ...NEW, version: '0.3.34' };
function setup(x: { download?: (p: (n: number) => void) => Promise<void>; install?: () => Promise<void> } = {}) {
  const steps: Step[] = [], said: string[] = [];
  /** Lo que dice el servidor, lo que hay en el archivo de actualización (`null`: nada para este equipo) y la hora. */
  const state: { out: Release | null | 'offline'; file: string | null; busy: Busy[]; yes: boolean; now: number } = { out: NEW, file: '0.3.33', busy: [], yes: false, now: 0 };
  const native = {
    check: vi.fn(async () => state.file),
    download: vi.fn(x.download ?? (async (p: (n: number) => void) => { p(40); p(100); })),
    install: vi.fn((_version: string) => (x.install ?? (async () => {}))()),
  };
  const ask = vi.fn(async () => state.yes), published = vi.fn(async () => { if (state.out === 'offline') throw new Error('sin red'); return state.out; });
  const u = createUpdater({ native, published, busy: async () => state.busy.shift() ?? null, ask, say: (why) => said.push(why), show: (s) => steps.push(s), now: () => state.now });
  return { u, native, steps, said, ask, state, published, last: () => steps.at(-1), at: () => steps.map((s) => s.at) };
}

describe('actualizar la app de computador sin descargar', () => {
  it('la baja callada y solo entonces la ofrece; un toque la instala', async () => {
    const x = setup();
    await x.u.look();
    expect(x.steps).toEqual([{ at: 'ready', version: '0.3.33' }]);
    expect(x.native.install).not.toHaveBeenCalled();
    await x.u.go();
    expect(x.at()).toEqual(['ready', 'checking', 'installing']);
    expect(x.native.install).toHaveBeenCalledExactlyOnceWith('0.3.33'); expect(x.native.download).toHaveBeenCalledTimes(1);
  });
  it('al día no muestra nada, y sin red queda como estaba', async () => {
    const a = setup(); a.state.out = null; await a.u.look(); expect(a.steps).toEqual([]);
    const b = setup(); await b.u.look(); b.state.out = 'offline'; await b.u.look(); expect(b.at()).toEqual(['ready']);
  });
  it('sin paquete para este equipo, o si el archivo dice otra versión, queda la descarga de siempre', async () => {
    for (const file of [null, '0.3.32', '0.3.34']) {
      const x = setup(); x.state.file = file; await x.u.look();
      expect(x.steps).toEqual([{ at: 'byHand', ...NEW, failed: false }]); expect(x.native.download).not.toHaveBeenCalled();
    }
  });
  it('si la bajada falla ofrece descargar y la vuelve a intentar sola, cada vez más espaciado y no para siempre', async () => {
    let bad = true; const x = setup({ download: async () => { if (bad) throw new Error('cortada'); } });
    await x.u.look(); expect(x.last()).toEqual({ at: 'byHand', ...NEW, failed: false });
    await x.u.look(); expect(x.native.download).toHaveBeenCalledTimes(1);
    for (const [min, times] of [[9, 1], [11, 2], [30, 2], [42, 3], [100, 3], [103, 4], [5000, 4]] as const) { x.state.now = min * 60_000; await x.u.look(); expect(x.native.download, `al minuto ${min}`).toHaveBeenCalledTimes(times); }
    // Otra versión empieza de cero, y si esta vez baja, ya se puede.
    bad = false; x.state.out = NEXT; x.state.file = '0.3.34'; await x.u.look(); expect(x.last()).toEqual({ at: 'ready', version: '0.3.34' });
  });
  it('si no se dejó instalar queda «Descargar», y no la vuelve a ofrecer al volver a la ventana', async () => {
    const x = setup({ install: async () => { throw new Error('solo lectura'); } });
    await x.u.look(); await x.u.go();
    expect(x.last()).toEqual({ at: 'byHand', ...NEW, failed: true });
    await x.u.look(); await x.u.look();
    expect(x.last()).toEqual({ at: 'byHand', ...NEW, failed: true }); expect(x.native.download).toHaveBeenCalledTimes(1);
    x.state.out = NEXT; x.state.file = '0.3.34'; await x.u.look(); expect(x.last()).toEqual({ at: 'ready', version: '0.3.34' });
  });
  it('una versión retirada deja de ofrecerse, y no se instala aunque ya estuviera bajada', async () => {
    const a = setup(); await a.u.look(); a.state.out = null; await a.u.look(); expect(a.last()).toEqual({ at: 'none' });
    const b = setup(); await b.u.look(); b.state.out = null; await b.u.go();
    expect(b.last()).toEqual({ at: 'none' }); expect(b.said).toEqual(['gone']); expect(b.native.install).not.toHaveBeenCalled();
  });
  it('si al tocarla ya salió otra, baja esa a la vista y espera otro toque: nunca instala una y dice otra', async () => {
    const x = setup(); await x.u.look(); x.state.out = NEXT; x.state.file = '0.3.34'; await x.u.go();
    expect(x.steps.slice(1)).toEqual([{ at: 'checking', version: '0.3.33' }, { at: 'getting', version: '0.3.34', percent: 0 }, { at: 'getting', version: '0.3.34', percent: 40 }, { at: 'getting', version: '0.3.34', percent: 100 }, { at: 'ready', version: '0.3.34' }]);
    expect(x.native.install).not.toHaveBeenCalled();
    await x.u.go(); expect(x.native.install).toHaveBeenCalledExactlyOnceWith('0.3.34');
  });
  it('sin poder comprobar que sigue publicada, espera', async () => {
    const x = setup(); await x.u.look(); x.state.out = 'offline'; await x.u.go();
    expect(x.last()).toEqual({ at: 'ready', version: '0.3.33' }); expect(x.said).toEqual(['offline']); expect(x.native.install).not.toHaveBeenCalled();
  });
  it('en una llamada no la corta; tampoco la que entra mientras contesta la pregunta', async () => {
    const x = setup(); await x.u.look();
    x.state.busy = ['call']; await x.u.go(); expect(x.said).toEqual(['call']);
    x.state.busy = ['unsaved', 'call']; x.state.yes = true; await x.u.go(); expect(x.said).toEqual(['call', 'call']);
    expect(x.last()).toEqual({ at: 'ready', version: '0.3.33' }); expect(x.native.install).not.toHaveBeenCalled();
    await x.u.go(); expect(x.native.install).toHaveBeenCalledTimes(1);
  });
  it('con algo sin guardar pregunta, y sigue solo si dicen que sí', async () => {
    const x = setup(); await x.u.look();
    x.state.busy = ['unsaved']; await x.u.go(); expect(x.ask).toHaveBeenCalledTimes(1); expect(x.native.install).not.toHaveBeenCalled();
    x.state.busy = ['unsaved', 'unsaved']; x.state.yes = true; await x.u.go(); expect(x.native.install).toHaveBeenCalledTimes(1);
  });
  it('dos toques seguidos no instalan dos veces, y volver a la ventana no baja dos veces ni interrumpe', async () => {
    let end = () => {}; const x = setup({ download: () => new Promise<void>((r) => { end = r; }) });
    const first = x.u.look(); void x.u.look(); await vi.waitFor(() => expect(x.native.download).toHaveBeenCalled());
    void x.u.look(); await x.u.go(); expect(x.steps).toEqual([]);
    end(); await first; expect(x.native.download).toHaveBeenCalledTimes(1);
    await Promise.all([x.u.go(), x.u.go(), x.u.look()]); expect(x.native.install).toHaveBeenCalledTimes(1);
  });
  it('la versión como número es la misma de app_releases', () => { expect(['0.3.32', '0.10.2', '1.7.32', 'dev'].map(desktopCode)).toEqual([332, 1002, 10732, 0]); });
});

describe('la franja en cada paso', () => {
  const bar = (step: Step) => renderToStaticMarkup(<UpdateBar step={step} go={() => {}} />);
  it('sin nada que hacer no se ve', () => { expect(bar({ at: 'none' })).toBe(''); });
  it('lista: un botón. Donde no se puede, el enlace de descarga', () => {
    expect(bar({ at: 'ready', version: '0.3.33' })).toMatch(/update\.ready:0\.3\.33.*<button type="button" class="btn small primary">update\.now<\/button>/);
    for (const failed of [false, true]) { const h = bar({ at: 'byHand', ...NEW, failed }); expect(h).toContain(`href="${NEW.url}"`); expect(h).toContain(failed ? 'update.failed:0.3.33' : 'update.desktop:0.3.33'); expect(h).not.toContain('<button'); }
  });
  it('mientras instala el botón sigue ahí, sin efecto; mientras baja se ve cuánto va', () => {
    for (const at of ['checking', 'installing'] as const) expect(bar({ at, version: '0.3.33' })).toMatch(/aria-disabled="true".*<progress/);
    expect(bar({ at: 'getting', version: '0.3.34', percent: 45 })).toMatch(/45 %.*<progress[^>]*max="100" value="45"/);
  });
});

describe('lo que se perdería si la app se cierra', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, x: { kept?: boolean; editable?: boolean } = {}) => ({ tagName, isContentEditable: !!x.editable, getAttribute: (k: string) => attrs[k] ?? null, closest: (q: string) => (x.kept && q === '[data-kept]' ? {} : null) }) as unknown as HTMLElement;
  it('cuentan las cajas de texto y los renglones de un formulario', () => {
    for (const x of [el('TEXTAREA'), el('INPUT'), el('INPUT', { type: 'text', placeholder: 'Nombre del grupo' }), el('INPUT', { type: 'url' }), el('DIV', {}, { editable: true })]) expect(losable(x)).toBe(true);
  });
  it('no cuentan los buscadores, el correo y la clave de la entrada, ni lo que se guarda solo', () => {
    for (const x of [el('INPUT', { type: 'search' }), el('INPUT', { placeholder: 'Buscar persona' }), el('INPUT', { 'aria-label': 'Search messages' }), el('INPUT', { type: 'email' }), el('INPUT', { type: 'password' }), el('INPUT', { type: 'checkbox' }), el('SELECT'), el('TEXTAREA', {}, { kept: true })]) expect(losable(x)).toBe(false);
  });
});

describe('al volver a abrir', () => {
  it('regresa a la pantalla en la que estaba, una vez y solo si fue hace un momento', () => {
    const kept = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, removeItem: (k: string) => kept.delete(k) });
    const left = (path: unknown, ago = 5000) => kept.set('chaggu:volver', JSON.stringify({ path, at: Date.now() - ago }));
    expect(backAfterUpdate()).toBeNull();
    left('/c/abc?m=1'); expect(backAfterUpdate()).toBe('/c/abc?m=1'); expect(backAfterUpdate()).toBeNull();
    left('/c/abc', 10 * 60_000); expect(backAfterUpdate()).toBeNull();
    for (const bad of ['//otro.sitio', 'https://otro.sitio', 7, null]) { left(bad); expect(backAfterUpdate()).toBeNull(); }
    kept.set('chaggu:volver', '{'); expect(backAfterUpdate()).toBeNull();
    vi.unstubAllGlobals();
  });
});
