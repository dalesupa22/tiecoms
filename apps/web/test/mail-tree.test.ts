/** Un hilo de correo es un árbol: reenvíos, gente que entra o sale y respuestas a uno solo (packages/contracts/src/mail-tree.ts, mail-quote.ts). */
import { describe, expect, it } from 'vitest';
import { answerTo, isAnswered, isAutoMail, isForward, mailToChat, mailTree, pathTo, quoteFor, quotedIn, whenIn, type MailPerson, type RawMail } from '@tiecoms/contracts';

const p = (email: string, name: string): MailPerson => ({ email, name });
const yo = p('leo@xer.example', 'Leo Ruiz'), ana = p('ana@norte.example', 'Ana Torres'), beto = p('beto@norte.example', 'Beto Cano'), eva = p('eva@xer.example', 'Eva Paz'), rosa = p('rosa@xer.example', 'Rosa Vela'), luz = p('luz@norte.example', 'Luz Mora'), jorge = p('jorge@norte.example', 'Jorge Díaz');
const mia = (e: string) => e === yo.email || e === 'leo.ruiz@otro.example';
type Extra = Partial<RawMail> & { re?: string | null };
/** `re`: a cuál contesta. Sin decirlo, al anterior; null, que el buzón no lo dice. */
const hilo = (...rows: [MailPerson, MailPerson[], MailPerson[]?, Extra?][]): RawMail[] => rows.map(([from, to, cc = [], { re, ...x } = {}], i) => ({
  id: String(i + 1), at: `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00Z`, from, to, cc, subject: i ? 'Re: Propuesta' : 'Propuesta', body: `Correo ${i + 1} sobre la propuesta.`, ...(re === null ? {} : { parent: re ?? (i ? String(i) : null) }), ...x,
}));
const nombres = (l: readonly MailPerson[]) => l.map((x) => x.name!.split(' ')[0]).sort().join(' ');
/** Cada aparte como «ids: quiénes», y lo de todos de primero. */
const ver = (m: RawMail[]) => { const t = mailTree(m, mia); return [t.main, ...t.asides].map((c) => `${c.mails.map((x) => x.id).join('')}: ${nombres(c.people)}`); };
const sitio = (m: RawMail[], id: string) => mailTree(m, mia).place.get(id)!;

describe('quién vio cada correo de un hilo', () => {
  it('sumar a alguien no parte el hilo: se dice quién entró', () => {
    const m = hilo([ana, [yo]], [yo, [ana], [eva]], [eva, [ana], [yo]]);
    expect(ver(m)).toEqual(['123: Ana Eva']);
    expect(nombres(sitio(m, '2').added)).toBe('Eva');
    expect(sitio(m, '3').added).toEqual([]);
  });
  it('un reenvío a otra persona va aparte, con su respuesta, y nadie dice que la sumaron', () => {
    const m = hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo]], [yo, [ana], [], { re: '1' }]), t = mailTree(m, mia);
    expect(ver(m)).toEqual(['14: Ana', '23: Rosa']);
    expect(t.asides[0]).toMatchObject({ id: '2', of: '1', fwd: true });
    expect(sitio(m, '2')).toEqual({ aside: '2', added: [], left: [], fwd: true });
  });
  it('reenviarlo con copia a quien ya estaba es sumar a alguien', () => {
    expect(ver(hilo([ana, [yo]], [yo, [rosa], [ana], { subject: 'Fwd: Propuesta' }]))).toEqual(['12: Ana Rosa']);
  });
  it('alguien me contesta solo a mí, le contesto, y después todos siguen', () => {
    const m = hilo([ana, [yo, beto], [eva]], [beto, [yo], [], { re: '1' }], [yo, [beto]], [yo, [ana, beto], [eva], { re: '1' }], [ana, [yo, beto], [eva]]);
    expect(ver(m)).toEqual(['145: Ana Beto Eva', '23: Beto']);
    expect(mailTree(m, mia).asides[0]!.fwd).toBe(false);
  });
  it('le contesté por error solo a una persona y ella vuelve a escribirles a todos', () => {
    const m = hilo([ana, [yo, beto]], [yo, [ana]], [ana, [yo, beto]]);
    expect(ver(m)).toEqual(['13: Ana Beto', '2: Ana']);
  });
  it('un grupo que sigue sin alguien no se parte: se dice desde cuándo', () => {
    const m = hilo([ana, [yo, beto, jorge], [eva]], [beto, [ana, yo], [eva]], [yo, [ana, beto], [eva]]);
    expect(ver(m)).toEqual(['123: Ana Beto Eva']);
    expect(nombres(sitio(m, '2').left)).toBe('Jorge');
    expect(sitio(m, '3').left).toEqual([]);
  });
  it('si a quien dejaron por fuera le siguen escribiendo, aquello fue a sus espaldas', () => {
    const m = hilo([ana, [yo, beto, jorge], [eva]], [beto, [ana, yo], [eva]], [ana, [yo, beto, jorge], [eva], { re: '1' }]);
    expect(ver(m)).toEqual(['13: Ana Beto Eva Jorge', '2: Ana Beto Eva']);
    expect(sitio(m, '2').left).toEqual([]);
    // Lo que yo hable a solas con quien salió no cambia a quiénes les llega lo de todos: ahí nadie más la volvió a meter.
    const solas = hilo([ana, [yo], [beto, luz]], [ana, [yo], [beto]], [yo, [ana], [beto]], [yo, [luz], [], { re: '1' }], [luz, [yo]]);
    expect(ver(solas)).toEqual(['123: Ana Beto', '45: Luz']); expect(nombres(sitio(solas, '2').left)).toBe('Luz');
  });
  it('dejar por fuera a quien preguntó es un aparte, aunque queden varios', () => {
    expect(ver(hilo([jorge, [yo, ana, beto], [eva]], [ana, [yo, beto], [eva]]))).toEqual(['1: Ana Beto Eva Jorge', '2: Ana Beto Eva']);
  });
  it('«te paso con Luz»: lo que sigue solo con ella es un aparte', () => {
    const m = hilo([ana, [yo], [luz]], [luz, [yo]], [yo, [luz]]);
    expect(ver(m)).toEqual(['1: Ana Luz', '23: Luz']);
    expect(mailTree(m, mia).front).toBe('2');
  });
  it('contesta uno viejo, de antes de que sumaran a alguien: con varios sigue siendo de todos; si solo lo vi yo, no', () => {
    const cruzado = hilo([ana, [yo, beto]], [yo, [ana, beto], [eva]], [beto, [ana, yo], [], { re: '1' }]);
    expect(ver(cruzado)).toEqual(['123: Ana Beto Eva']);
    // Se contesta el que recibieron todos: si no, el buzón le citaría a Eva uno que no le mandaron.
    expect(mailTree(cruzado, mia).main).toMatchObject({ base: { id: '2' }, last: { id: '3' } });
    expect(ver(hilo([ana, [yo]], [yo, [ana], [eva]], [ana, [yo], [], { re: '1' }]))).toEqual(['12: Ana Eva', '3: Ana']);
  });
  it('sumaron a dos por separado y nadie los juntó: se sigue con los del último, y se dice desde dónde quedó alguien por fuera', () => {
    const m = hilo([ana, [yo, beto]], [beto, [ana, yo], [eva], { re: '1' }], [ana, [beto, yo], [luz], { re: '1' }]), t = mailTree(m, mia);
    expect(ver(m)).toEqual(['123: Ana Beto Luz']);
    // Lo que se contesta y lo que se cita lo tienen todos a los que les llega: a Eva no se le cita el de Ana y Luz.
    expect(t.main).toMatchObject({ base: { id: '3' }, known: [{ id: '3' }] });
    expect([sitio(m, '3').added, sitio(m, '3').left].map(nombres)).toEqual(['Luz', 'Eva']);
    // Sigue diciéndose en el mismo sitio aunque el hilo avance, y si alguien los junta ya nadie falta.
    const sigue: [MailPerson, MailPerson[], MailPerson[]?, Extra?] = [luz, [ana, beto, yo]], base: Parameters<typeof hilo> = [[ana, [yo, beto]], [beto, [ana, yo], [eva], { re: '1' }], [ana, [beto, yo], [luz], { re: '1' }], sigue];
    expect(hilo(...base).map((x) => nombres(sitio(hilo(...base), x.id).left))).toEqual(['', '', 'Eva', '']);
    const juntos = hilo(...base, [yo, [luz, ana, beto], [eva]]);
    expect(ver(juntos)).toEqual(['12345: Ana Beto Eva Luz']);
    expect(juntos.flatMap((x) => sitio(juntos, x.id).left)).toEqual([]);
  });
  it('a quien entra se le cita solo lo que ya tienen todos los que están: nadie se entera de lo que no le mandaron', () => {
    const tienen = (m: RawMail[]) => { const t = mailTree(m, mia); return [t.main, ...t.asides].map((c) => c.known.map((x) => x.id).join('')); };
    // Eva entró en el tercero: lo de antes no le llegó.
    expect(tienen(hilo([ana, [yo], [beto]], [yo, [ana], [beto]], [yo, [ana], [beto, eva]], [ana, [yo], [beto, eva]]))).toEqual(['34']);
    // Beto sí recibió lo de todos, hasta donde me escribió aparte; lo que siguió con los demás no va.
    expect(tienen(hilo([ana, [yo], [beto]], [yo, [ana], [beto]], [beto, [yo]], [ana, [yo], [beto], { re: '2' }], [yo, [beto], [], { re: '3' }]))).toEqual(['124', '1235']);
    // A Rosa solo le reenvié uno: lo que hablamos Ana y yo no es suyo.
    expect(tienen(hilo([ana, [yo]], [yo, [ana]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo]]))).toEqual(['12', '34']);
    // Un aviso automático no se cita. Y si sumaron a dos por separado, solo lo que tienen los que siguen.
    expect(tienen(hilo([ana, [yo]], [ana, [yo], [], { subject: 'Respuesta automática: Propuesta' }], [yo, [ana]]))).toEqual(['13']);
    expect(tienen(hilo([ana, [yo, beto]], [beto, [ana, yo], [eva], { re: '1' }], [ana, [beto, yo], [luz], { re: '1' }]))).toEqual(['3']);
  });
  it('dos reenvíos a la misma persona son un solo aparte', () => {
    expect(ver(hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [ana, [yo], [], { re: '1' }], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }]))).toEqual(['13: Ana', '24: Rosa']);
  });
  it('un aparte puede sumar a alguien, y también tener el suyo', () => {
    const m = hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo], [eva]], [eva, [yo]]);
    expect(ver(m)).toEqual(['1: Ana', '23: Eva Rosa', '4: Eva']);
    expect(nombres(sitio(m, '3').added)).toBe('Eva');
  });
  it('sin encabezados que digan a cuál contesta, se busca por quiénes están', () => {
    const solo = (m: RawMail[]) => m.map(({ parent: _p, ...x }) => x);
    expect(ver(solo(hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [ana, [yo]], [rosa, [yo]], [yo, [ana]])))).toEqual(['135: Ana', '24: Rosa']);
    expect(ver(solo(hilo([ana, [yo, beto], [eva]], [beto, [yo]], [yo, [beto]], [eva, [ana, yo, beto]])))).toEqual(['14: Ana Beto Eva', '23: Beto']);
  });
  it('un padre que no tengo, o uno posterior, no lo daña', () => {
    expect(ver(hilo([ana, [yo]], [yo, [ana], [], { re: '9' }], [ana, [yo], [], { re: '3' }]))).toEqual(['123: Ana']);
  });
  it('mis dos cuentas soy yo', () => {
    const otra = p('leo.ruiz@otro.example', 'Leo Ruiz');
    expect(ver(hilo([ana, [yo], [eva]], [otra, [ana], [eva]], [ana, [otra], [eva]]))).toEqual(['123: Ana Eva']);
  });
  it('la misma persona con otra dirección no es otra: queda la última que usó', () => {
    const t = mailTree(hilo([rosa, [yo]], [yo, [p('rosa.vela@personal.example', 'Rosa Vela')]]), mia);
    expect(t.asides).toEqual([]);
    expect(t.main.people.map((x) => x.email)).toEqual(['rosa.vela@personal.example']);
  });
  it('una dirección que a veces sale sin nombre, o con otro, es la misma persona', () => {
    const solo = (x: MailPerson): MailPerson => ({ email: x.email.toUpperCase(), name: null }), entero = p(beto.email, 'Beto Andrés Cano (Norte)');
    expect(ver(hilo([ana, [yo, beto], [eva]], [yo, [solo(ana)], [solo(beto), solo(eva)]], [entero, [yo], [ana, solo(eva)]]))).toEqual(['123: Ana Beto Eva']);
    // Un buzón que firman varios es uno solo, y no junta a quienes lo firman: lo que me dijo Ana a solas sigue aparte.
    const ventas = 'ventas@norte.example', m = hilo([p(ventas, 'Ana Torres'), [yo], [beto]], [yo, [p(ventas, 'Beto Cano')], [beto]], [ana, [yo]]);
    expect(mailTree(m, mia).asides.map((c) => c.mails.map((x) => x.id))).toEqual([['3']]);
  });
  it('mi alias también soy yo: a nadie se le contesta aparte por eso, y le sigue llegando mientras lo copien', () => {
    const alias = p('ventas.leo@xer.example', 'Leo Ruiz'), sigue = (cc: MailPerson[]) => { const t = mailTree(hilo([ana, [alias]], [yo, [ana]], [ana, [yo], cc]), mia); expect(t.asides).toEqual([]); return answerTo(t, t.main); };
    expect(sigue([alias])).toEqual({ to: [ana], cc: [alias] });
    // Puede ser alguien que se llama igual: lo que Ana me escribió solo a mí no le llega.
    expect(sigue([])).toEqual({ to: [ana], cc: [] });
    expect(mailTree(hilo([yo, [alias]]), mia).main.people).toEqual([alias]);
  });
  it('siguieron sin alguien y el buzón no dice a cuál contestan: tampoco vuelve a entrar', () => {
    const m = hilo([ana, [yo, beto], [eva]], [yo, [ana, beto], [eva]], [ana, [yo, beto], [], { re: null }]);
    expect(ver(m)).toEqual(['123: Ana Beto']); expect(nombres(sitio(m, '3').left)).toBe('Eva');
    // Aunque quien contesta sí hubiera recibido uno de antes de que entrara.
    expect(ver(hilo([ana, [yo, beto]], [beto, [ana, yo], [eva]], [yo, [ana, beto], [eva]], [ana, [yo, beto], [], { re: null }]))).toEqual(['1234: Ana Beto']);
  });
  it('empieza con un aviso automático: lo que después me escriben solo a mí sigue siendo aparte', () => {
    const m = hilo([p('no-reply@plataforma.example', 'Plataforma'), [yo], [ana, eva]], [ana, [yo], [], { re: null }]), t = mailTree(m, mia);
    expect(ver(m)).toEqual(['1: Ana Eva', '2: Ana']); expect(t.front).toBe('2');
  });
  it('el buzón de un área al que le escriben es alguien; uno que nadie lee, no', () => {
    const mercadeo = p('marketing@norte.example', 'Mercadeo'), avisos = p('avisos@norte.example', 'Avisos'), nadie = p('no-reply@norte.example', 'Norte'), a = (m: RawMail[]) => { const t = mailTree(m, mia); return answerTo(t, t.main); };
    expect(a(hilo([ana, [yo, mercadeo], [avisos, nadie]]))).toEqual({ to: [ana], cc: [mercadeo, avisos] });
    // Si solo escribe, es un aviso.
    expect(a(hilo([ana, [yo]], [avisos, [yo, ana]]))).toEqual({ to: [ana], cc: [] });
  });
  it('un correo que rebota después no cambia lo que ya se había escrito sin esa persona', () => {
    const m = hilo([yo, [ana, beto]], [beto, [yo]], [yo, [ana, beto], [], { re: '1' }], [p('mailer-daemon@googlemail.example', 'Mail Delivery'), [yo], [], { subject: 'Delivery Status Notification', body: `Address not found\nYour message was not delivered to ${ana.email} because the address couldn't be found.` }]), t = mailTree(m, mia);
    expect(ver(m)).toEqual(['134: Beto', '2: Beto']);
    expect(pathTo(m.map((x) => ({ id: x.id, ...(t.place.get(x.id)!.aside ? { aside: t.place.get(x.id)!.aside! } : {}) })), new Map([['2', '1']]), '3')).toEqual(['1', '3']);
  });
  it('contestan uno que no me mandaron y ya va alguien más: lo de antes queda entre los que estaban', () => {
    const m = hilo([beto, [yo]], [ana, [yo, beto], [eva], { re: null, orphan: true }]);
    expect(ver(m)).toEqual(['2: Ana Beto Eva', '1: Beto']);
    // Con los mismos de antes no hay nada que separar.
    expect(ver(hilo([ana, [yo, beto]], [beto, [ana, yo], [], { re: null, orphan: true }]))).toEqual(['12: Ana Beto']);
  });
  it('qué se cita: a quien nunca estuvo, lo que tienen todos; a quien dejaron por fuera, solo lo que alcanzó a recibir', () => {
    const m = hilo([ana, [yo, beto], [luz]], [yo, [ana, beto], [luz]], [ana, [yo, beto]], [beto, [yo, ana]]), t = mailTree(m, mia);
    const cita = (c: typeof t.main, ...l: MailPerson[]) => { const q = quoteFor(t, c, l); return [q.base?.id ?? null, q.known.map((x) => x.id).join(''), q.fresh]; };
    expect(ver(m)).toEqual(['1234: Ana Beto']);
    expect(cita(t.main, ana, beto)).toEqual(['4', '1234', false]); expect(cita(t.main, ana, beto, rosa)).toEqual(['4', '1234', true]);
    expect(cita(t.main, luz)).toEqual(['2', '12', false]); expect(cita(t.main, ana, beto, luz)).toEqual(['2', '12', false]); expect(cita(t.main, ana, luz, rosa)).toEqual(['2', '12', true]);
    // En un aparte con Rosa: Ana estuvo antes, pero nada de lo que Rosa tiene se lo mandaron.
    const otro = mailTree(hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo]]), mia), q = quoteFor(otro, otro.asides[0]!, [rosa, ana]);
    expect(q).toEqual({ base: null, known: [], fresh: false });
  });
  it('ya se le contestó a quien preguntó, aunque la respuesta haya quedado en otra parte del hilo', () => {
    /** ¿Lo último de la parte donde está ese correo ya tiene respuesta? */
    const ya = (m: RawMail[], id: string) => { const t = mailTree(m, mia), a = t.place.get(id)!.aside; return isAnswered(t, [t.main, ...t.asides].find((c) => c.id === a)!, mia); };
    // Siguieron sin Luz y le contesto a Ana sumándola otra vez: es la misma charla, y Luz vuelve.
    const sin = hilo([ana, [yo], [beto, luz]], [ana, [yo], [beto]], [yo, [ana], [beto, luz]]);
    expect(ver(sin)).toEqual(['123: Ana Beto Luz']); expect(nombres(sitio(sin, '2').left)).toBe('Luz'); expect(nombres(sitio(sin, '3').added)).toBe('Luz');
    // Ana me pregunta a solas y le contesto con todos en copia: mi respuesta queda en lo de todos, pero ya le contesté.
    const solas = hilo([ana, [yo], [beto, eva]], [ana, [yo]], [yo, [ana], [beto, eva]]);
    expect(ver(solas)).toEqual(['13: Ana Beto Eva', '2: Ana']); expect(ya(solas, '2')).toBe(true);
    // Pregunta a todos y le contesto solo a ella: también.
    expect(ya(hilo([ana, [yo], [beto, eva]], [yo, [ana]]), '1')).toBe(true);
    // No es contestarle: escribirles a todos de otra cosa, mandárselo a otra persona, ni lo que dije antes de que preguntara.
    expect(ya(hilo([ana, [yo], [beto, eva]], [ana, [yo]], [yo, [ana], [beto, eva], { re: '1' }]), '2')).toBe(false);
    expect(ya(hilo([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }]), '1')).toBe(false);
    expect(ya(hilo([ana, [yo], [beto]], [yo, [ana], [beto]], [ana, [yo], [beto]]), '3')).toBe(false);
  });
  it('ni un aviso automático ni un rebote cambian quiénes están ni con quién hablo', () => {
    const m = hilo([ana, [yo], [beto]], [yo, [ana], [beto]], [beto, [yo], [], { subject: 'Respuesta automática: Propuesta' }], [p('mailer-daemon@googlemail.example', 'Mail Delivery'), [yo], [], { subject: 'Delivery Status Notification', body: 'Address not found\nYour message was not delivered to beto@norte.example because the address couldn\'t be found.' }]), t = mailTree(m, mia);
    expect(t.asides).toEqual([]);
    // A Beto no le llegó: ya no se le contesta.
    expect(nombres(t.main.people)).toBe('Ana');
    expect(t.main.last!.id).toBe('2');
    // Si era la única persona, se queda: es con quien se hablaba.
    const solo = hilo([ana, [yo]], [yo, [ana]], [p('mailer-daemon@googlemail.example', 'Mail Delivery'), [yo], [], { body: 'Address not found\nYour message was not delivered to ana@norte.example because the address couldn\'t be found.' }]);
    expect(ver(solo)).toEqual(['123: Ana']);
    // Y si vuelve a escribir desde ahí, sí le llega.
    expect(nombres(mailTree([...m, ...hilo([beto, [yo], [ana]]).map((x) => ({ ...x, id: '9', at: '2026-12-20T10:00:00Z', parent: '2' }))], mia).main.people)).toBe('Ana Beto');
    expect(isAutoMail({ from: ana, subject: 'RE: Aceptado: Reunión' })).toBe(false);
    expect(isAutoMail({ from: ana, subject: 'Aceptado: Reunión' })).toBe(true);
    expect(isAutoMail({ from: ana, subject: 'Aceptado por gerencia: va la compra' })).toBe(false);
  });
  it('un hilo de puros avisos se lee como cualquiera, y el que empieza uno dice con quiénes', () => {
    const robot = p('no-reply@facturas.example', 'Facturas');
    expect(ver(hilo([robot, [yo]], [robot, [yo]]))).toEqual(['12: Facturas']);
    expect(ver(hilo([robot, [yo, ana, eva]], [ana, [yo]]))).toEqual(['1: Ana Eva', '2: Ana']);
  });
});

describe('a quién le llega lo que conteste', () => {
  const nuestra = (e: string) => e.endsWith('@xer.example');
  const a = (m: RawMail[], id: string | null = mailTree(m, mia).front) => { const t = mailTree(m, mia), r = answerTo(t, id === null ? t.main : t.asides.find((c) => c.id === id)!, nuestra); return r && `${nombres(r.to)} · ${nombres(r.cc)}`; };
  it('a todos los que están: para quien escribió de afuera, y los demás en copia', () => {
    expect(a(hilo([ana, [yo], [luz]], [eva, [ana], [yo, luz]]))).toBe('Ana · Eva Luz');
    expect(a(hilo([yo, [ana, beto]]))).toBe('Ana · Beto');
    expect(a(hilo([yo, [yo]]))).toBeNull();
  });
  it('quien salió no vuelve, y quien entró de últimas no se queda por fuera', () => {
    expect(a(hilo([ana, [yo, beto, jorge]], [beto, [ana, yo], [eva]]))).toBe('Beto · Ana Eva');
    expect(a(hilo([ana, [yo], [jorge]], [eva, [ana], [yo, luz]]))).toBe('Ana · Eva Luz');
    // Entraron por separado: a los que recibieron el último, como en cualquier buzón.
    expect(a(hilo([ana, [yo, beto]], [beto, [ana, yo], [eva], { re: '1' }], [ana, [beto, yo], [luz], { re: '1' }]))).toBe('Ana · Beto Luz');
  });
  it('en un aparte, solo a los del aparte; y a todos aunque lo último haya sido aparte', () => {
    const m = hilo([ana, [yo, beto], [eva]], [beto, [yo]]);
    expect(a(m)).toBe('Beto · ');
    expect(a(m, null)).toBe('Ana · Beto Eva');
  });
  it('el aviso de que un correo rebotó no es a quien se le contesta; a un robot sí, si no hay nadie más', () => {
    const robot = p('no-reply@facturas.example', 'Facturas');
    expect(a(hilo([ana, [yo]], [p('mailer-daemon@googlemail.example', 'Mail Delivery'), [yo]]))).toBe('Ana · ');
    expect(a(hilo([robot, [yo]], [yo, [robot]]))).toBe('Facturas · ');
    expect(a(hilo([p('mailer-daemon@googlemail.example', 'Mail Delivery'), [yo]]))).toBeNull();
  });
  it('lo que se lleva a un chat: lo de todos no trae lo que me dijeron a solas; un aparte va con lo de antes', () => {
    const m = hilo([ana, [yo, beto], [eva]], [beto, [yo], [], { re: '1' }], [eva, [ana, beto, yo], [], { re: '1' }], [yo, [beto], [], { re: '2' }], [ana, [yo, beto, eva], [], { re: '3' }]), items = mailToChat(m, mia), of = new Map(mailTree(m, mia).asides.map((c) => [c.id!, c.of]));
    expect(pathTo(items, of, '5')).toEqual(['1', '3', '5']);
    expect(pathTo(items, of, '3')).toEqual(['1', '3']);
    expect(pathTo(items, of, '4')).toEqual(['1', '2', '4']);
  });
  it('contestar «RV: …» con el mismo asunto no es reenviarlo otra vez; mandárselo a otra persona, sí', () => {
    const m = hilo([ana, [yo]], [yo, [rosa], [], { subject: 'RV: Propuesta' }], [rosa, [yo], [], { subject: 'RV: Propuesta' }], [rosa, [eva], [yo], { subject: 'RV: Propuesta' }], [yo, [luz], [], { subject: 'RV: Propuesta' }]);
    expect(['2', '3', '5'].map((id) => sitio(m, id).fwd)).toEqual([true, false, true]);
  });
});

describe('con quién sigo hablando si no escojo', () => {
  const front = (...x: Parameters<typeof hilo>) => mailTree(hilo(...x), mia).front;
  it('con quien me escribió de último, sea con todos o aparte', () => {
    expect(front([ana, [yo, beto]], [beto, [yo]])).toBe('2');
    expect(front([ana, [yo, beto]], [beto, [yo]], [ana, [yo, beto], [], { re: '1' }])).toBeNull();
  });
  it('lo que yo reenvié no cambia con quién hablo, hasta que me contesten', () => {
    expect(front([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }])).toBeNull();
    expect(front([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo]])).toBe('2');
    expect(front([ana, [yo]], [yo, [rosa], [], { subject: 'Fwd: Propuesta' }], [rosa, [yo]], [yo, [rosa]])).toBe('2');
  });
  it('un hilo vacío no se cae', () => { expect(mailTree([], mia)).toMatchObject({ front: null, asides: [], main: { mails: [], people: [], last: null, base: null } }); });
});

const RAYA = '---------- Forwarded message ---------\nDe: Ana Torres <ana@norte.example>\nDate: mié, 2 dic 2026 a la(s) 10:12 a.m.\nSubject: Propuesta de servicio\nTo: Leo Ruiz <leo@xer.example>\nCc: Eva Paz <eva@xer.example>\n\n\nHola, Leo:\n\n¿Puedes mandar la propuesta antes del viernes?\n\nQuedo atenta.\n\nAna Torres\nGerente';
describe('lo que trae adentro un correo', () => {
  it('reenviado desde Gmail: quién, cuándo, el asunto y lo que dijo', () => {
    expect(quotedIn(`Mira esto.\n\n${RAYA}`)).toEqual([{ from: ana, at: '2026-12-02T10:12', subject: 'Propuesta de servicio', text: 'Hola, Leo:\n\n¿Puedes mandar la propuesta antes del viernes?' }]);
    expect(isForward('Propuesta', `Mira esto.\n\n${RAYA}`)).toBe(true);
  });
  it('desde Outlook, en español y en inglés, con y sin raya', () => {
    const es = 'De: Ana Torres <ana@norte.example>\nEnviado el: miércoles, 2 de diciembre de 2026 10:12 a. m.\nPara: Leo Ruiz <leo@xer.example>; Beto Cano <beto@norte.example>\nCC: Eva Paz <eva@xer.example>\nAsunto: Propuesta de servicio\n\nHola a todos.';
    const en = '________________________________\nFrom: Ana Torres <ana@norte.example>\nSent: Wednesday, December 2, 2026 3:12 PM\nTo: Leo Ruiz <leo@xer.example>\nSubject: Propuesta de servicio\n\nHola a todos.';
    expect(quotedIn(`Para que lo veas.\n\n${es}`)).toEqual([{ from: ana, at: '2026-12-02T10:12', subject: 'Propuesta de servicio', text: 'Hola a todos.' }]);
    expect(quotedIn(`FYI\n\n${en}`)).toEqual([{ from: ana, at: '2026-12-02T15:12', subject: 'Propuesta de servicio', text: 'Hola a todos.' }]);
    expect(quotedIn('FYI\n\nDe: Ana Torres [mailto:ana@norte.example]\nEnviado: 02/12/2026 10:12\nPara: Leo\nAsunto: Hola\n\nVa.')[0]).toMatchObject({ from: ana, at: null, subject: 'Hola', text: 'Va.' });
  });
  it('desde Apple Mail, con la fecha de tercera y todo citado', () => {
    const x = 'Mira.\n\nInicio del mensaje reenviado:\n\n> De: Ana Torres <ana@norte.example>\n> Asunto: Propuesta\n> Fecha: 2 de diciembre de 2026, 10:12:00 GMT-5\n> Para: Leo Ruiz <leo@xer.example>\n>\n> Hola, Leo.\n> Te cuento mañana.\n\nY esto lo escribo yo debajo.';
    expect(quotedIn(x)).toEqual([{ from: ana, at: '2026-12-02T10:12', subject: 'Propuesta', text: 'Hola, Leo.\nTe cuento mañana.' }]);
    expect(isForward('Propuesta', x)).toBe(true);
  });
  it('una conversación entera, del más viejo al más nuevo, y cada quien dice lo suyo', () => {
    const x = 'Te sumo al tema.\n\nEl jue, 3 dic 2026 a la(s) 9:00 a.m., Beto Cano (<beto@norte.example>)\nescribió:\n\n> Yo creo que sí.\n>\n> El mié, 2 dic 2026 a la(s) 10:12 a.m., Ana Torres (<ana@norte.example>)\n> escribió:\n>\n>> ¿Alcanzamos a entregar esta semana?\n>>\n>> El mar, 1 dic 2026 a la(s) 8:00 a.m., Jorge Díaz <jorge@norte.example> escribió:\n>>\n>>> Arranquemos ya con la entrega.';
    expect(quotedIn(x).map((q) => [q.from?.name, q.at, q.text])).toEqual([['Jorge Díaz', '2026-12-01T08:00', 'Arranquemos ya con la entrega.'], ['Ana Torres', '2026-12-02T10:12', '¿Alcanzamos a entregar esta semana?'], ['Beto Cano', '2026-12-03T09:00', 'Yo creo que sí.']]);
  });
  it('un reenvío que trae otra conversación adentro', () => {
    const x = `Leo, ¿nos ayudas?\n\n${RAYA}\n\nEl mar, 1 dic 2026 a la(s) 8:00 a.m., Jorge Díaz <jorge@norte.example> escribió:\n\n> Ana, pídele la propuesta a Leo.`;
    expect(quotedIn(x).map((q) => q.from?.name)).toEqual(['Jorge Díaz', 'Ana Torres']);
    expect(quotedIn(x)[1]!.text).not.toContain('pídele');
  });
  it('lo que alguien cuenta no es un correo citado, ni una raya un encabezado', () => {
    for (const x of ['Hola.\n\n____________________\n\nLa tabla va arriba.', 'El cliente me escribió: necesita la factura.', 'Ruta del viaje\nDe: Bogotá\nPara: Cali\nFecha: 2 de diciembre', 'Sin nada citado.', '']) expect(quotedIn(x)).toEqual([]);
  });
  it('«RE: RV: …» ya es una respuesta; «RV: …» y «Fwd: …» son reenvíos', () => {
    for (const s of ['RV: Propuesta', 'Fwd: Propuesta', 'FW: x', ' fwd : x', 'Enc: x']) expect(isForward(s)).toBe(true);
    for (const s of ['RE: RV: Propuesta', 'Re: Fwd: x', 'Propuesta', 'Reenvío de la factura', 'Enviado: x']) expect(isForward(s)).toBe(false);
    // Contesta debajo de uno reenviado: la raya está citada, no la puso él.
    expect(isForward('Re: Propuesta', `Listo.\n\nEl jue, 3 dic 2026 a la(s) 9:00, Leo Ruiz (<leo@xer.example>) escribió:\n\n> ${RAYA.replace(/\n/g, '\n> ')}`)).toBe(false);
  });
  it('las fechas de cada buzón; la que se presta a duda no se dice', () => {
    expect(whenIn('Wed, Dec 2, 2026 at 3:12 PM')).toBe('2026-12-02T15:12');
    expect(whenIn('mié., 2 de dic. de 2026 a la(s) 12:05 a. m.')).toBe('2026-12-02T00:05');
    expect(whenIn('2026-12-02 15:12')).toBe('2026-12-02T15:12');
    expect(whenIn('22/12/2026 08:30')).toBe('2026-12-22T08:30');
    expect(whenIn('02/03/2026 08:30')).toBeNull();
    expect(whenIn('mañana')).toBeNull();
  });
  it('un correo enorme, o hecho para demorarlo, se lee igual de rápido', () => {
    const t = Date.now();
    for (const x of ['> '.repeat(90_000), 'De: a@b.co\n'.repeat(15_000), 'El 2 dic 2026 '.repeat(12_000), `${'_'.repeat(150)}\n`.repeat(1200), `${'Para: x@y.co,\n'.repeat(12_000)}`, `De: Ana <a@b.co>\n${'Asunto: x\n'.repeat(12_000)}`, `${'>'.repeat(300)} hola\n`.repeat(500), 'El 2 dic 2026, a (<a@b.co>) escribió:\n'.repeat(4000)]) { quotedIn(x); isForward('x', x); }
    expect(Date.now() - t).toBeLessThan(1500);
  });
});

describe('el árbol dentro de la conversación', () => {
  it('un reenvío de algo que ya está en el hilo lo señala, sin repetirlo; su nota es lo que se lee', () => {
    const m = hilo([ana, [yo], [], { body: 'Hola, Leo:\n\n¿Puedes mandar la propuesta antes del viernes?', at: '2026-12-02T15:12:00Z' }], [yo, [rosa], [], { subject: 'Fwd: Propuesta', body: `Rosa, ¿alcanzamos?\n\n${RAYA}`, at: '2026-12-03T10:00:00Z' }]), [, b] = mailToChat(m, mia);
    expect(b).toMatchObject({ text: 'Rosa, ¿alcanzamos?', aside: '2', fwd: true, quoted: [{ id: '1', text: '', from: ana }], added: [] });
    expect(b!.bare).toBeUndefined();
  });
  it('me reenviaron algo que no conozco: se lee completo, y sin nota lo de adentro es el mensaje', () => {
    const [b] = mailToChat(hilo([beto, [yo], [], { subject: 'RV: Propuesta', body: RAYA }]), mia);
    expect(b).toMatchObject({ fwd: true, bare: true, quoted: [{ from: ana, text: expect.stringContaining('antes del viernes') }] });
    expect(b!.aside).toBeUndefined();
  });
  it('me sumaron cuando ya venían hablando: sale lo de antes; en lo demás no se repite lo citado', () => {
    const cita = '\n\nEl mié, 2 dic 2026 a la(s) 10:12, Beto Cano (<beto@norte.example>) escribió:\n\n> ¿Quién nos ayuda con la propuesta del convenio?';
    const m = hilo([ana, [yo], [beto], { body: `Leo, te sumo.${cita}` }], [yo, [ana], [beto], { body: `Claro que sí.\n\nEl jue, 3 dic 2026 a la(s) 9:00, Ana Torres (<ana@norte.example>) escribió:\n\n> Leo, te sumo.` }]), b = mailToChat(m, mia);
    expect(b[0]).toMatchObject({ text: 'Leo, te sumo.', quoted: [{ from: beto, text: '¿Quién nos ayuda con la propuesta del convenio?' }] });
    expect(b[0]!.fwd).toBeUndefined();
    expect(b[1]!.quoted).toBeUndefined();
    // Contesta uno que no me mandaron: también se muestra.
    expect(mailToChat([...m.slice(0, 1), { ...m[1]!, from: beto, to: [yo], orphan: true, body: `Listo.${cita.replace('Quién', 'Alguien').replace('10:12', '11:30')}` }], mia)[1]!.quoted).toHaveLength(1);
  });
  it('desde cuándo siguen sin alguien', () => {
    expect(mailToChat(hilo([ana, [yo, beto, jorge], [eva]], [beto, [ana, yo], [eva]]), mia)[1]).toMatchObject({ left: [jorge], added: [] });
  });
  it('un hilo muy largo no se demora', () => {
    const gente = Array.from({ length: 30 }, (_, i) => p(`persona${i}@norte.example`, `Persona${'abcdefghijklmnopqrstuvwxyzABCD'[i]} Prueba`)), t = Date.now();
    const m = Array.from({ length: 400 }, (_, i): RawMail => ({ id: `${i}`, at: new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString(), from: gente[i % 30]!, to: [yo, ...gente.slice(i % 7, 10 + (i % 13))], cc: gente.slice(20 - (i % 5), 28), subject: 'Re: x', body: `Correo ${i}` }));
    mailToChat(m, mia);
    expect(Date.now() - t).toBeLessThan(1500);
  });
});
