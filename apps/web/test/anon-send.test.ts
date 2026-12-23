import { beforeEach, describe, expect, it, vi } from 'vitest';

// Lo anónimo no va por la cola de envíos: que salga una sola vez depende de estas reglas (CH125).
const saved = vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {} });
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } });
  return saved;
});
const { anonDraft, anonModeOf, keepAnonDraft, sendOnce, unsent } = await import('../src/anon-mode.ts');

const offline = () => new TypeError('Failed to fetch');
const refused = () => Object.assign(new Error('En anónimo no se publican teléfonos'), { permanent: true });
/** Un envío que contesta cuando yo diga, y con qué id salió. */
const slow = () => { let answer = (_: unknown) => {}; const ids: string[] = []; return { ids, ok: () => answer(null), run: (id: string) => { ids.push(id); return new Promise((r) => { answer = r; }); } }; };
beforeEach(() => { saved.clear(); anonModeOf(null); anonModeOf('ana'); });

describe('mandar una sola vez', () => {
  it('si se pierde la respuesta, el segundo intento lleva el mismo id', async () => {
    const ids: string[] = [], x = { what: 'hola', text: 'hola' };
    keepAnonDraft('g', 'hola');
    await expect(sendOnce('g', x, async (id) => { ids.push(id); throw offline(); })).rejects.toThrow();
    // El texto sigue ahí para volver a tocar «Enviar».
    expect(anonDraft('g')).toBe('hola');
    await sendOnce('g', x, async (id) => { ids.push(id); });
    expect(ids[0]).toHaveLength(36);
    expect(ids[1]).toBe(ids[0]);
    expect(anonDraft('g')).toBe('');
    // Decir lo mismo otra vez, a propósito, es otro mensaje.
    await sendOnce('g', x, async (id) => { ids.push(id); });
    expect(ids[2]).not.toBe(ids[0]);
  });
  it('si cambié el texto o la cita, o el servidor dijo que no, es otro intento', async () => {
    const ids: string[] = [], fails = (e: unknown) => async (id: string) => { ids.push(id); throw e; };
    await expect(sendOnce('g', { what: 'a|' }, fails(offline()))).rejects.toThrow();
    await expect(sendOnce('g', { what: 'a|cita' }, fails(refused()))).rejects.toThrow();
    await expect(sendOnce('g', { what: 'a|cita' }, fails(offline()))).rejects.toThrow();
    expect(new Set(ids).size).toBe(3);
  });
  it('mientras va en camino no sale otra vez, ni desde otra caja del mismo chat', async () => {
    const net = slow(), first = sendOnce('g', { what: 'hola', text: 'hola' }, net.run);
    expect(await sendOnce('g', { what: 'hola', text: 'hola' }, net.run)).toBeNull();
    expect(await sendOnce('g', { what: 'otra cosa' }, net.run)).toBeNull();
    // Otro chat no espera a este.
    await sendOnce('otro', { what: 'hola' }, async (id) => { net.ids.push(id); });
    net.ok(); await first;
    expect(net.ids).toHaveLength(2);
  });
  it('vaciar la caja después de una falla cierra ese intento', async () => {
    const ids: string[] = [], x = { what: 'hola', text: 'hola' };
    keepAnonDraft('g', 'hola');
    await expect(sendOnce('g', x, async (id) => { ids.push(id); throw offline(); })).rejects.toThrow();
    keepAnonDraft('g', ''); keepAnonDraft('g', 'hola');
    await sendOnce('g', x, async (id) => { ids.push(id); });
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe('lo que se sigue escribiendo mientras sale', () => {
  it('se queda en la caja', async () => {
    const net = slow(), sending = sendOnce('c:sala', { what: 'primero', text: 'primero' }, net.run);
    keepAnonDraft('c:sala', 'primero y otra cosa');
    net.ok(); await sending;
    expect(anonDraft('c:sala')).toBe('y otra cosa');
  });
  it('solo se quita lo enviado cuando sigue entero al comienzo', () => {
    expect(unsent('hola', 'hola')).toBe('');
    expect(unsent('  hola \n', 'hola')).toBe('');
    expect(unsent('hola\nque más', 'hola')).toBe('que más');
    // Le cambié una letra, o empecé de nuevo: nada de eso ha salido.
    expect(unsent('holas', 'hola')).toBe('holas');
    expect(unsent('chao', 'hola')).toBe('chao');
    expect(unsent('chao', '')).toBe('chao');
  });
});

it('si el servidor no contestó a tiempo, se dice en el idioma de la app y no como lo dice el navegador', async () => {
  const { errorText, setLang, t } = await import('../src/i18n.ts');
  await setLang('es');
  for (const e of [offline(), new DOMException('The operation timed out.', 'TimeoutError'), new DOMException('signal is aborted without reason', 'AbortError')]) expect(errorText(e)).toBe(t('err.network'));
  expect(errorText(refused())).toBe('En anónimo no se publican teléfonos');
});

describe('en un computador compartido', () => {
  it('lo que iba saliendo de una cuenta no frena ni toca la caja de la siguiente', async () => {
    const net = slow(), hers = sendOnce('g', { what: 'renuncio', text: 'renuncio' }, net.run);
    anonModeOf(null); anonModeOf('beto');
    keepAnonDraft('g', 'renuncio');
    const his: string[] = [];
    net.ok(); await hers;
    expect(anonDraft('g')).toBe('renuncio');
    await sendOnce('g', { what: 'renuncio', text: 'renuncio' }, async (id) => { his.push(id); });
    expect(his[0]).not.toBe(net.ids[0]);
    // Ni qué escribí ni con qué id queda en el dispositivo.
    expect([...saved.keys()]).toEqual([]);
  });
});
