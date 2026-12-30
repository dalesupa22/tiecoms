import { describe, expect, it, vi } from 'vitest';
import type { MailThreadDTO, MailThreadFullDTO } from '@tiecoms/contracts';
import { T, all, alone, ana, eva, leo, luz, mixed, once, p, thread, yo } from './hilo-ramas.ts';

/** Un hilo que se abre en varios (docs/CORREO.md › Un hilo es un árbol): dónde se lee cada cosa y a quiénes les llega lo que se escribe. Todo inventado. */
vi.hoisted(() => {
  const nothing = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' } };
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, visibilityState: 'visible' }); vi.stubGlobal('window', nothing); for (const [k, v] of Object.entries(nothing)) vi.stubGlobal(k, v);
});
vi.mock('../src/app-client.ts', async (real) => ({ ...(await real<object>()), client: { getState: () => ({ data: null }), mailFilePath: () => '/x', subscribeWaPrivacy() {}, isWaChatVisible: () => true, subscribe: () => () => {} } }));
const { NO_EDITS } = await import('../src/correo-nuevo.ts');
const { aimOf, aimed, answersBack, apartIn, asksIn, branches, circlesOf, hereOf, justTo, owedIs, reaches, toName } = await import('../src/correo-ramas.ts');
const { mailItems, rowOf, withGoing } = await import('../src/canales.ts');

const d = { me: { id: 'yo', name: yo.name }, organizations: [], people: [] } as never, read = (t: MailThreadFullDTO) => mailItems(t, null, d);
const draw = (t: MailThreadFullDTO) => branches(read(t), t.front ?? null).map((x) => ('branch' in x ? `${x.tail ? 'sigue' : 'aparte'}(${x.items.map((i) => i.id).join()})` : x.id));
const to = (t: MailThreadFullDTO, a: Parameters<typeof reaches>[1]) => reaches(t, a).list.map((x) => x.email.split('@')[0]);

describe('dónde se lee lo que va aparte', () => {
  it('un correo solo para mí se queda en su sitio', () => { expect(draw(once())).toEqual(['1', '2', '3']); });
  it('si el hilo siguió solo entre dos, se lee de corrido desde ahí', () => { expect(draw(alone())).toEqual(['1', '2', 'sigue(3,4,5)']); });
  it('mezclado con lo de todos va junto, donde quedó', () => { expect(draw(mixed())).toEqual(['1', '3', 'aparte(2,4)', '5']); });
  it('un hilo de siempre queda igual', () => { const t = thread([all('1', 1), ['2', 2, yo, [ana], [leo], 'Listo.', '1']]); expect(draw(t)).toEqual(['1', '2']); expect(t.circles).toBeUndefined(); });
  it('contestar a uno de más atrás se dice; al anterior, o varios al mismo, no', () => {
    const t = thread([all('1', 1), ['2', 2, leo, [yo], [ana], 'Dato.', '1'], ['3', 3, ana, [yo], [leo], 'Otro.', '1'], ['4', 4, leo, [yo], [ana], 'Sobre lo del lunes.', '2']]), i = read(t);
    expect(i.map((x, n) => answersBack(x, i[n - 1]))).toEqual([null, null, null, '2']);
  });
  it('quien solo está en un aparte no es de los de todos', () => { expect([...apartIn(mixed())]).toEqual([eva.email]); expect([...apartIn(once())]).toEqual([]); expect([...apartIn(thread([all('1', 1)]))]).toEqual([]); });
});

describe('quién espera respuesta', () => {
  it('cuenta la pregunta de un aparte aunque después alguien más haya escrito', () => {
    expect(asksIn(once()).map((x) => [x.on, x.item.id])).toEqual([['2', '2']]); expect(asksIn(once(), [null])).toEqual([]); expect(asksIn(alone())).toEqual([]);
  });
  it('«Ya está» quita todas, y deshacerlo devuelve solo las que había', () => {
    const t = once(); expect(asksIn(owedIs(t, false))).toEqual([]); expect(asksIn(owedIs(owedIs(t, false), true)).map((x) => x.on)).toEqual(['2']);
  });
  it('en la lista, cada quien ve su parte del hilo', () => {
    const t = mixed(), row = (here?: MailThreadDTO['here']) => rowOf({ ...t, ask: undefined, unread: false, last: { from: null, mine: false, ours: false, snippet: '', at: '' }, ...(here ? { here } : {}) }, t).last.snippet;
    expect(row()).toBe('Vamos con eso.'); expect(row(['2'])).toBe('Lo veo bien.');
    const r = rowOf({ ...once(), ask: undefined, owed: false, unread: false, here: [null, '2'], last: { from: null, mine: false, ours: false, snippet: '', at: '' } }, once());
    expect([r.last.snippet, r.owed, r.ask?.snippet]).toEqual(['Quedo pendiente.', true, '¿Entre nos, lo aprueban?']);
  });
});

describe('a quiénes les llega lo que se escribe', () => {
  it('a quien me escribió de último: a todos o solo a esa persona', () => {
    expect(aimOf(once())).toEqual({ on: null, edits: NO_EDITS }); expect(to(once(), aimOf(once()))).toEqual(['leo', 'ana']);
    expect(aimOf(alone()).on).toBe('3'); expect(to(alone(), aimOf(alone()))).toEqual(['ana']); expect(reaches(alone(), aimOf(alone())).only).toBe(true); expect(reaches(once(), aimOf(once())).only).toBe(false);
  });
  it('lo que le pregunto aparte a alguien de mi equipo no cambia con quién hablo', () => {
    const t = thread([all('1', 1), ['2', 2, yo, [eva], [], 'Eva, ¿cómo lo ves?', '1']]); expect(aimOf(t).on).toBeNull();
    // Pero en el chat con Eva se le contesta a Eva.
    expect(to(t, aimOf(t, ['2']))).toEqual(['eva']);
  });
  it('con algo escrito no cambia solo; sin nada escrito, sigue a quien escriba', () => {
    const before = thread([all('1', 1)]), later = once(), now = aimed(before, aimOf(before)), solo = thread([all('1', 1), ['2', 2, ana, [yo], [], '¿Entre nos?', '1']]);
    expect(aimOf(solo, undefined, { ...now, writing: true }).on).toBeNull(); expect(aimOf(solo, undefined, { ...now, writing: false }).on).toBe('2');
    // Y al revés: escribiéndole solo a Ana, lo que llegue para todos no la suma al grupo.
    expect(aimOf(later, undefined, { ...aimed(solo, aimOf(solo)), writing: true }).on).toBe('2');
  });
  it('después de enviar se sigue con los mismos, hasta que alguien escriba en otra parte', () => {
    const t = once(), sent = aimed(t, justTo(t, [leo])), mine = thread([all('1', 1), ['2', 2, ana, [yo], [], '¿Entre nos, lo aprueban?', '1'], ['3', 3, leo, [yo], [ana], 'Quedo pendiente.', '1'], ['4', 4, yo, [leo], [], 'Solo para ti.', '3']]);
    expect(to(t, aimOf(t, undefined, undefined, sent))).toEqual(['leo']); expect(to(mine, aimOf(mine, undefined, undefined, sent))).toEqual(['leo']);
    const back = thread([all('1', 1), ['3', 3, leo, [yo], [ana], 'Quedo pendiente.', '1'], ['4', 4, yo, [leo], [], 'Solo para ti.', '3'], ['5', 5, ana, [yo], [leo], 'Sigo con lo de todos.', '3']]);
    expect(aimOf(back, undefined, undefined, sent)).toEqual({ on: null, edits: NO_EDITS });
  });
  it('si el aparte ya no existe se guarda a las personas: nunca pasa solo a ser para todos', () => {
    const t = thread([all('1', 1)]), was = { on: 'x', edits: NO_EDITS, to: [ana.email], had: new Set(['1']), writing: true };
    expect(to(t, aimOf(t, undefined, was))).toEqual(['ana']); expect(reaches(t, aimOf(t, undefined, was)).only).toBe(true);
  });
  it('solo a una persona: donde ya hablamos aparte o, si no, desde lo de todos y sin los demás', () => {
    expect(justTo(alone(), [ana])).toEqual({ on: '3', edits: NO_EDITS });
    const a = justTo(once(), [leo]); expect(a.on).toBeNull(); expect(to(once(), a)).toEqual(['leo']); expect(reaches(once(), a)).toMatchObject({ only: true, fresh: [] });
    // Con quien nada más está en el aparte se contesta en el aparte.
    expect(justTo(mixed(), [eva]).on).toBe('2');
  });
  it('a quien no estaba en esa parte se le avisa que le llega lo de antes', () => {
    const t = mixed(), add = (on: string | null) => reaches(t, { on, edits: { ...NO_EDITS, cc: [{ ...luz }], bcc: [{ ...eva }] } }).fresh.map((x) => x.email);
    expect(add(null)).toEqual([luz.email, eva.email]); expect(add('2')).toEqual([luz.email]);
  });
  it('otra dirección con mi nombre se nombra por la dirección: puede ser de alguien más', () => {
    const mine = p('yo.casa@correo.example', yo.name!), t = thread([['1', 1, ana, [yo], [mine, leo], 'Hola.'], ['2', 2, yo, [ana], [mine, leo], 'Hola, Ana.', '1']]);
    expect(toName(t, [ana, mine, leo])).toEqual([ana, { ...mine, name: null }, leo]); expect(to(t, aimOf(t)).sort()).toEqual(['ana', 'leo', 'yo.casa']);
  });
  it('con algo escrito no vuelve a entrar quien ya no iba; quien se suma al hilo después, sí', () => {
    const uno = all('1', 1), dos: typeof uno = ['2', 2, yo, [ana], [leo, luz], 'Va para los tres.', '1'], sin: typeof uno = ['3', 3, ana, [yo], [leo], 'Sigamos nosotros.', '2'];
    uno[4] = [leo, luz];
    const t = thread([uno, dos, sin]), was = { ...aimed(t, aimOf(t)), writing: true }; expect(was.to).toEqual([ana.email, leo.email]);
    // Luz vuelve a escribir y Ana le contesta a todo el mundo: lo que yo iba a decir era para Ana y Leo.
    const luego = thread([uno, dos, sin, ['4', 4, luz, [yo], [ana, leo], 'Sigo pendiente.', '2']]);
    expect(to(luego, aimOf(luego)).sort()).toEqual(['ana', 'leo', 'luz']); expect(to(luego, aimOf(luego, undefined, was)).sort()).toEqual(['ana', 'leo']); expect(reaches(luego, aimOf(luego, undefined, was)).only).toBe(true);
    const entra = thread([uno, dos, sin, ['4', 4, leo, [yo], [ana, eva], 'Sumo a Eva.', '3']]);
    expect(to(entra, aimOf(entra, undefined, was)).sort()).toEqual(['ana', 'eva', 'leo']);
    // La misma persona desde otra dirección no es otra.
    const otra = p('ana.torres@correo.example', ana.name!), cambia = thread([uno, dos, sin, ['4', 4, otra, [yo], [leo], 'Desde el celular.', '3']]);
    expect(aimOf(cambia, undefined, was)).toEqual({ on: null, edits: NO_EDITS }); expect(to(cambia, aimOf(cambia, undefined, was)).sort()).toEqual(['ana.torres', 'leo']);
    expect(aimOf(luego, undefined, { ...was, edits: { ...was.edits, bcc: [eva] } }).edits.bcc).toEqual([eva]);
  });
  it('a quien dejaron por fuera no se le avisa que le llega lo de antes: solo a quien nunca estuvo', () => {
    const t = thread([['1', 1, ana, [yo], [leo, luz], 'Va para los tres.'], ['2', 2, yo, [ana], [leo, luz], 'Listo.', '1'], ['3', 3, ana, [yo], [leo], 'Sigamos nosotros.', '2']]);
    expect(to(t, aimOf(t))).toEqual(['ana', 'leo']); expect(reaches(t, { on: null, edits: { ...NO_EDITS, cc: [leo, luz, eva] } }).fresh).toEqual([eva]);
  });
  it('en cuál parte del hilo está la gente del chat: con el hilo abierto se mira ahí, no en lo que decía la lista', () => {
    const t = mixed(), row = (people: string[][], need = 1, here?: MailThreadDTO['here']) => ({ near: { people, need }, ...(here ? { here } : {}) });
    expect(hereOf(row([[eva.email]]), t)).toEqual(['2']); expect(hereOf(row([[ana.email], [leo.email]], 2), t)).toEqual([null]); expect(hereOf(row([['otro@x.example', eva.email]], 1, [null]), t)).toEqual(['2']);
    expect(hereOf(row([[eva.email]], 1, ['2']), null)).toEqual(['2']); expect(hereOf({ here: [null] }, t)).toEqual([null]); expect(hereOf(row([[eva.email]]), thread([all('1', 1)]))).toBeUndefined(); expect(hereOf(undefined, t)).toBeUndefined();
    // En el chat con Eva se le contesta a Eva, y su renglón dice lo último de esa parte.
    expect(to(t, aimOf(t, hereOf(row([[eva.email]]), t)))).toEqual(['eva']);
    const r = rowOf({ ...t, ask: undefined, unread: false, last: { from: null, mine: false, ours: false, snippet: '', at: '' }, ...row([[eva.email]]) }, t); expect([r.last.snippet, r.here]).toEqual(['Lo veo bien.', ['2']]); expect(rowOf(r, t)).toBe(r);
  });
  it('un hilo de siempre es un solo círculo, con su respuesta', () => { const t = thread([all('1', 1)]); expect(circlesOf(t)).toEqual([{ id: null, people: t.people, of: null, reply: t.reply, owed: false, lastId: '1' }]); });
});

describe('lo que va saliendo', () => {
  const going = (aside?: string) => ({ key: 'g1', place: 'google:t1', at: T(9), text: 'Va saliendo', files: [], state: 'sending', bcc: [], ...(aside === undefined ? {} : { aside }) }) as never;
  const list = (here: MailThreadDTO['here'], aside?: string) => withGoing([{ ...mixed(), ask: undefined, unread: false, last: { from: leo, mine: false, ours: false, snippet: 'Sumo un dato.', at: T(3) }, ...(here ? { here } : {}) }], [going(aside)])[0]!;
  it('en el renglón de alguien no sale lo que le mando aparte a otra persona', () => {
    expect(list([null])).toMatchObject({ last: { mine: true, snippet: 'Va saliendo' } }); expect(list([null], '2')).toMatchObject({ last: { snippet: 'Sumo un dato.' } }); expect(list(['2'], '2')).toMatchObject({ last: { snippet: 'Va saliendo' } });
  });
});
