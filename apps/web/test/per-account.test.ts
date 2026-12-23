import { beforeEach, describe, expect, it, vi } from 'vitest';

// En un computador compartido, lo que una persona dejó a medio escribir no lo ve quien entra después (CH125).
const saved = vi.hoisted(() => {
  const saved = new Map<string, string>();
  // Como el de verdad: `Object.keys(localStorage)` da las claves guardadas.
  vi.stubGlobal('localStorage', new Proxy({}, {
    get: (_, k) => k === 'length' ? saved.size : k === 'key' ? (i: number) => [...saved.keys()][i] ?? null : k === 'getItem' ? (x: string) => saved.get(x) ?? null
      : k === 'setItem' ? (x: string, v: string) => { saved.set(x, v); } : k === 'removeItem' ? (x: string) => { saved.delete(x); } : undefined,
    ownKeys: () => [...saved.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  }));
  return saved;
});
const load = async () => { vi.resetModules(); return { drafts: await import('../src/drafts.ts'), mode: await import('../src/anon-mode.ts') }; };
beforeEach(() => saved.clear());

describe('borradores con nombre', () => {
  it('cada cuenta ve solo los suyos, y los recupera al volver', async () => {
    const { drafts: d } = await load();
    d.draftsOf('ana'); d.saveDraft('chat', 'Renuncio el lunes ');
    d.draftsOf(null); d.draftsOf('beto');
    expect(d.draftOf('chat')).toBe('');
    d.saveDraft('chat', 'hola');
    d.draftsOf(null); d.draftsOf('ana');
    expect(d.draftOf('chat')).toBe('Renuncio el lunes ');
  });
  it('los de antes de este cambio quedan a nombre de la cuenta que estaba abierta', async () => {
    saved.set('tiecoms:draft:chat', 'de antes'); saved.set('tiecoms:lang', 'es');
    const { drafts: d } = await load();
    d.draftsOf('ana');
    expect(d.draftOf('chat')).toBe('de antes');
    expect([...saved.keys()].sort()).toEqual(['tiecoms:draft:ana:chat', 'tiecoms:lang']);
    d.draftsOf('beto');
    expect(d.draftOf('chat')).toBe('');
  });
  it('sin sesión no se guarda nada, ni queda un mensaje preparado para otra persona', async () => {
    const { drafts: d } = await load();
    vi.stubGlobal('dispatchEvent', () => true);
    d.draftsOf('ana'); d.prefill('chat', 'Recordatorio');
    d.draftsOf(null); d.saveDraft('chat', 'se cerró la sesión mientras escribía');
    expect([...saved.keys()]).toEqual([]);
    d.draftsOf('beto');
    expect(d.takePrefill('chat')).toBeNull();
  });
});

/** Un envío programado que se deshizo, o que no se pudo programar: el texto vuelve a quedar sin enviar. */
describe('lo que no salió programado', () => {
  const x = { text: 'nos vemos el jueves', mentions: [], quote: null, ask: undefined };
  it('si su caja está a la vista, lo toma ella', async () => {
    const { drafts: d } = await load(), took = vi.fn((id: string) => id === 'chat');
    d.draftsOf('ana');
    const close = d.onGiveBack(took);
    expect(d.giveBack('chat', x)).toBe(true);
    expect(took).toHaveBeenCalledWith('chat', x);
    expect([...saved.keys()]).toEqual([]);
    // Otra caja, u otra vez cuando esa ya se cerró: queda de borrador.
    expect(d.giveBack('otro', x)).toBe(false);
    close();
    expect(d.giveBack('chat', x)).toBe(false);
    expect([d.draftOf('otro'), d.draftOf('chat')]).toEqual(['nos vemos el jueves', 'nos vemos el jueves']);
  });
  it('va junto a lo que se escribió después, nunca encima', async () => {
    const { drafts: d } = await load();
    d.draftsOf('ana'); d.saveDraft('chat', 'el proveedor llega a las 3');
    d.giveBack('chat', x);
    expect(d.draftOf('chat')).toBe('nos vemos el jueves\nel proveedor llega a las 3');
    expect([d.joined('', '  hola '), d.joined('hola ', ''), d.joined('', '')]).toEqual(['  hola ', 'hola ', '']);
  });
});

describe('escribir en anónimo', () => {
  it('lo empezado con el alias no pasa a la cuenta siguiente, ni si la caja se cierra después de salir', async () => {
    const { mode: m } = await load();
    m.anonModeOf('ana'); m.setWritesAnon('grupo', true); m.keepAnonDraft('grupo', 'me da pena decirlo');
    m.anonModeOf(null); m.keepAnonDraft('grupo', 'me da pena decirlo');
    expect(m.anonDraft('grupo')).toBe('');
    m.anonModeOf('beto');
    expect([m.anonDraft('grupo'), m.writesAnon('grupo')]).toEqual(['', false]);
    m.anonModeOf('ana');
    expect(m.writesAnon('grupo')).toBe(true);
  });
  it('dos pestañas: prenderlo en un grupo no lo apaga en el otro al recargar', async () => {
    const { mode: a } = await load(), { mode: b } = await load();
    a.anonModeOf('ana'); b.anonModeOf('ana');
    a.setWritesAnon('g1', true); b.setWritesAnon('g2', true);
    const { mode: again } = await load();
    again.anonModeOf('ana');
    expect([again.writesAnon('g1'), again.writesAnon('g2')]).toEqual([true, true]);
  });
  it('dos pestañas: lo que prendí en una vale en la otra, y lo que apagué no', async () => {
    const { mode: a } = await load(), { mode: b } = await load();
    b.catchUpAnon();
    a.anonModeOf('ana'); b.anonModeOf('ana');
    a.setWritesAnon('g1', true);
    expect(b.writesAnon('g1')).toBe(false);
    b.catchUpAnon();
    expect(b.writesAnon('g1')).toBe(true);
    // Creer que salgo con el alias y que salga mi nombre es lo que no puede pasar.
    a.setWritesAnon('g1', false); b.catchUpAnon();
    expect(b.writesAnon('g1')).toBe(true);
    // Lo de otra cuenta no llega aquí.
    a.anonModeOf('beto'); a.setWritesAnon('g2', true); b.catchUpAnon();
    expect(b.writesAnon('g2')).toBe(false);
  });
});
