import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO, MailThreadDTO, MailThreadFullDTO } from '@tiecoms/contracts';
import { T, all, alone, ana, eva, forwarded, leo, luz, mixed, once, thread, yo } from './hilo-ramas.ts';

/** Cómo se ve un hilo que se abre en varios y a quiénes dice la caja que les llega (docs/CORREO.md › Un hilo es un árbol). Todo inventado. */
const state = vi.hoisted(() => {
  const nothing = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' } };
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, visibilityState: 'visible' }); vi.stubGlobal('window', nothing); for (const [k, v] of Object.entries(nothing)) vi.stubGlobal(k, v);
  return { data: null as unknown as BootstrapDTO, conversations: {}, topics: {}, waRevision: 0 };
});
vi.mock('../src/app-client.ts', async (real) => ({ ...(await real<object>()), client: { getSessionIdentity: () => 'yo', getState: () => state, subscribeWaPrivacy() {}, isWaChatVisible: () => true, mailFilePath: () => '/x', subscribe: () => () => {} }, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/minute-clock.ts', () => ({ useMinuteClock: () => 0 }));

const { put } = await import('../src/canales-base.ts');
const { threadKey } = await import('../src/canales.ts');
const { MailOrThread, ThreadPane, ThreadRow, snip } = await import('../src/screens/Canales.tsx');
const { ThreadSees } = await import('../src/screens/Mail.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');

const REF = { provider: 'google' as const, id: 't1' };
beforeEach(() => {
  state.data = { me: { id: 'yo', name: yo.name, email: yo.email }, organizations: [], conversations: [], people: [], features: { mail: true, mailbox: true } } as unknown as BootstrapDTO;
  put({ book: { contacts: [], chats: [], accounts: 1 }, threads: {}, going: [] } as never);
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const draw = (th: MailThreadFullDTO, mail?: string) => { put({ threads: { [threadKey(REF)]: { data: th, error: null, busy: false, at: 1 } } } as never); return renderToStaticMarkup(<ThreadPane r={REF} mail={mail} />); };
/** Lo que se lee, en orden: cada correo por su número, y los avisos y apartes por lo que dicen. */
const lines = (html: string) => html.split(/(?=<(?:div|section|button)[^>]*(?:data-mail=|class="ch-sys (?:is-note|ch-split)|class="ch-apart ))/).slice(1).map((x) => /^<div[^>]*data-mail="([^"]+)"/.exec(x)?.[1] ?? text(x.startsWith('<section') ? /<b class="ellipsis">.*?<\/b>/.exec(x)![0] : x.slice(0, x.indexOf(x.startsWith('<div') ? '</div>' : '</button>'))));
const route = (html: string) => text(/class="ch-route"[^>]*>(.*?)<\/button>/.exec(html)![1]!), ph = (html: string) => /<textarea[^>]*placeholder="([^"]*)"/.exec(html)![1];
const bubble = (html: string, id: string) => html.split('data-mail="').slice(1).find((x) => x.startsWith(`${id}"`))!;

describe('un hilo que se abre en varios', () => {
  it('lo hablado aparte va junto y cerrado, con quién y lo último que se dijo', () => {
    const html = draw(mixed());
    expect(lines(html)).toEqual(['1', '3', 'Aparte con Eva', '5']);
    expect(html).toContain('Eva: Lo veo bien.'); expect(html).not.toContain('¿cómo lo ves?');
  });
  it('si siguió solo entre dos se dice una vez, donde empieza', () => {
    const html = draw(alone());
    expect(lines(html)).toEqual(['1', '2', 'Desde aquí, solo Ana y tú', '3', '4', '5']); expect(html).not.toContain('ch-alone');
  });
  it('un correo suelto dice a quién le llegó', () => {
    const html = draw(once());
    expect(lines(html)).toEqual(['1', '2', '3']); expect(text(bubble(html, '2'))).toContain('solo a ti'); expect(text(bubble(html, '3'))).not.toContain('solo a');
  });
  it('a quien dejaron por fuera se le nombra en el correo donde pasó', () => {
    const t = thread([all('1', 1), ['2', 2, ana, [yo, luz], [leo], 'Sumo a Luz.', '1'], ['3', 3, yo, [ana], [luz], 'Seguimos por aquí.', '2'], ['4', 4, luz, [yo], [ana], 'Listo.', '3']]);
    expect(lines(draw(t)).filter((x) => x.length > 1)).toEqual(['Ana sumó a Luz', 'Desde aquí, sin Leo']);
  });
  it('contestar a uno de más atrás lo muestra encima', () => {
    const html = draw(thread([all('1', 1, 'La fecha es el jueves.'), ['2', 2, leo, [yo], [ana], 'Dato aparte.', '1'], ['3', 3, ana, [yo], [leo], 'Otra cosa.', '2'], ['4', 4, leo, [yo], [ana], 'Me sirve.', '1']]));
    expect(bubble(html, '4')).toContain('class="ch-re"'); expect(text(bubble(html, '4'))).toContain('Ana La fecha es el jueves.'); expect(html.match(/class="ch-re"/g)).toHaveLength(1);
  });
});

describe('lo que un correo trae adentro', () => {
  const body = 'Les mando la factura del mes con los dos ajustes que pidieron.';
  it('un reenvío de algo que ya está en el hilo lleva hasta allá, sin repetirlo', () => {
    const html = draw(thread([all('1', 1, body), ['2', 2, yo, [eva], [], `Eva, ¿la revisas?\n\n${forwarded(ana, 1, body)}`, '1'], ['3', 3, eva, [yo], [], 'Está bien.', '2']]), '3');
    const b = bubble(html, '2'); expect(text(b)).toContain('Eva, ¿la revisas? Reenviado Ana Torres'); expect(b).toContain('class="ch-q is-there"');
  });
  it('un reenvío sin comentario muestra lo que reenvía', () => {
    const b = bubble(draw(thread([['1', 2, eva, [yo], [], forwarded(luz, 1, body)]])), '1');
    expect(text(b)).toContain('Reenviado Luz Sáenz'); expect(b).toContain(body); expect(b).not.toContain('is-there'); expect(b).not.toContain('No tiene texto');
  });
  it('si me sumaron después, lo de antes queda a un toque', () => {
    const html = draw(thread([['1', 2, ana, [yo], [leo], `Sumo a mi colega.\n\nEl lun, 30 de nov de 2026 a las 9:00, Leo Rey <${leo.email}> escribió:\n> ${body}`, 'fuera']]));
    expect(text(bubble(html, '1'))).toContain('Sumo a mi colega. Lo que venían hablando 1 correo'); expect(html).not.toContain(body);
  });
  it('en las listas, un reenvío sin comentario dice de quién es', () => {
    expect(snip(forwarded(luz, 1, body))).toBe('Reenvío del correo de Luz Sáenz'); expect(snip('Hola, Ana.')).toBe('Hola, Ana.');
    const th = { ...REF, accountEmail: yo.email, subject: 'Cobro', mails: 1, people: [eva], unread: false, owed: false, last: { from: eva, mine: false, ours: false, snippet: forwarded(luz, 1, body), at: T(2) } } as MailThreadDTO;
    expect(text(renderToStaticMarkup(<ThreadRow th={th} onOpen={() => {}} />))).toContain('Eva: Reenvío del correo de Luz Sáenz');
  });
});

describe('a quiénes les llega', () => {
  it('siempre se lee antes de escribir', () => {
    expect([route(draw(once())), ph(draw(once()))]).toEqual(['a todos: Leo y Ana', 'Responde a todos; sale como correo']);
    expect([route(draw(alone())), ph(draw(alone()))]).toEqual(['solo a Ana', 'Solo a Ana; sale como correo']);
    // Se llegó por ese correo: se contesta a quienes lo recibieron.
    expect(route(draw(once(), '2'))).toBe('solo a Ana'); expect(route(draw(mixed(), '4'))).toBe('solo a Eva');
  });
  it('un hilo de siempre queda igual', () => { const html = draw(thread([all('1', 1)])); expect([route(html), ph(html)]).toEqual(['para Ana + 1 en copia + 1', 'Responde; sale como correo']); expect(lines(html)).toEqual(['1']); });
  it('si alguien más espera respuesta en otra parte del hilo, se dice y se puede ir a contestarle', () => {
    const t = text(draw(once())); expect(t).toContain('Te toca responder: Ana escribió'); expect(t).toMatch(/Responder .*Ya está/);
  });
});

describe('el correo como llegó', () => {
  /** Lo que se ve al abrir un correo. `more`: lo que va saliendo, o por qué no se pudo leer el hilo. */
  const open = (th: MailThreadFullDTO | null, mail: string, more: { going?: object[]; error?: unknown; r?: null } = {}) => {
    put({ threads: { [threadKey(REF)]: { data: th, error: more.error ?? null, busy: false, at: 1 } }, going: more.going ?? [] } as never);
    return renderToStaticMarkup(<MailOrThread r={more.r === null ? null : REF} mail={mail}><p>Tal como llegó</p></MailOrThread>);
  };
  const boxes = (html: string) => html.match(/<textarea/g)?.length ?? 0;
  it('uno solo dice a todos los que les llega la respuesta, no solo quien lo escribió', () => {
    const html = open(thread([['1', 1, ana, [yo, luz], [leo, eva], '¿Lo aprueban?']]), '1');
    expect(html).toContain('Tal como llegó'); expect(html).not.toContain('ch-pane'); expect(boxes(html)).toBe(1);
    expect(route(html)).toBe('para Ana + 3 en copia + 3'); expect(ph(html)).toBe('Responde; sale como correo');
    expect(route(open(thread([['1', 1, ana, [yo], [], '¿Lo aprueban?']]), '1'))).toBe('para Ana');
  });
  it('si no se sabe quiénes están en el hilo no hay dónde escribir: se vuelve a intentar', () => {
    const html = open(null, '1', { error: new Error('Sin conexión') });
    expect(html).toContain('Tal como llegó'); expect(boxes(html)).toBe(0); expect(text(html)).toContain('Reintentar');
    expect(boxes(open(null, '1', { r: null }))).toBe(0);
  });
  it('al contestarlo ya es una conversación, con lo que se escribió a la vista', () => {
    const html = open(thread([all('1', 1)]), '1', { going: [{ key: 'go1', place: threadKey(REF), at: T(2), text: 'Sí, va.', files: [], state: 'sending', had: new Set(), again() {}, edit() {}, look() {} }] });
    expect(html).not.toContain('Tal como llegó'); expect(text(html)).toContain('Sí, va.'); expect(boxes(html)).toBe(1);
  });
  it('en «Correo original» se contesta a los que recibieron ese correo', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'mail', setItem() {} });
    try {
      for (const [id, to] of [['3', 'a todos: Leo y Ana'], ['4', 'solo a Eva']] as const) { const html = open(mixed(), id); expect(html).toContain('Tal como llegó'); expect(boxes(html)).toBe(1); expect(route(html)).toBe(to); }
    } finally { vi.stubGlobal('localStorage', undefined); }
  });
  it('a cuántos más les llega se ve también en un celular angosto', () => {
    const css = readFileSync(new URL('../src/canales.css', import.meta.url), 'utf8');
    expect(css.lastIndexOf('@media (max-width: 460px) { .ch-few { display: inline; } }')).toBeGreaterThan(css.indexOf('.ch-few { display: none; }'));
  });
});

describe('llevar el hilo a un chat', () => {
  /** Lo que se lee antes de llevarlo. `there`: quiénes están en ese chat. */
  const sees = (th: MailThreadFullDTO, id: string, there: string[] = []) => {
    state.data = { ...state.data, conversations: [{ id: 'c1', memberIds: ['yo', ...there] }] } as unknown as BootstrapDTO;
    put({ threads: { [threadKey(REF)]: { data: th, error: null, busy: false, at: 1 } }, book: { contacts: [{ channel: 'mail', address: luz.email, personId: 'luz' }], chats: [], accounts: 1 } } as never);
    const html = renderToStaticMarkup(<ThreadSees r={REF} id={id} picked={['c1']} />);
    return [/<p class="hint">(.*?)<\/p>/, /<div class="warn-box" role="status">(.*?)<\/div>/].map((r) => text(r.exec(html)?.[1] ?? ''));
  };
  const sinLuz = () => thread([['1', 1, ana, [yo], [leo, luz], 'Va para los tres.'], ['2', 2, yo, [ana], [leo, luz], 'Listo.', '1'], ['3', 3, ana, [yo], [leo], 'Sigamos nosotros.', '2']]);
  it('dice qué va de lo hablado aparte y qué no', () => {
    expect(sees(mixed(), '5')[0]).toMatch(/para todos.*No va lo que hablaste aparte con Eva\.$/); expect(sees(mixed(), '4')[0]).toContain('También va lo que hablaste aparte con Eva.');
    expect(sees(thread([all('1', 1)]), '1')).toEqual([expect.stringMatching(/^Verán todo lo que se escribió en el hilo/), '']);
  });
  it('si siguieron sin alguien, lo dice; y avisa cuando esa persona está en el chat', () => {
    expect(sees(sinLuz(), '3')).toEqual([expect.stringMatching(/Va también lo que se escribió sin Luz\.$/), '']);
    expect(sees(sinLuz(), '3', ['luz'])).toEqual([expect.not.stringContaining('sin Luz'), 'Ojo: Luz está en ese chat y va a ver lo que se escribió sin copiarle.']);
    // Hasta donde Luz todavía iba no hay nada que avisar.
    expect(sees(sinLuz(), '2', ['luz'])).toEqual([expect.not.stringContaining('sin Luz'), '']);
  });
});
