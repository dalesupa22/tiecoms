import { describe, expect, it, vi } from 'vitest';
import { cleanSubject, isDesk, mailToChat, personKey, reSubject, signatureOf, whatTheySaid, type RawMail, type BootstrapDTO, type ConversationDTO } from '@tiecoms/contracts';
import { byThread, chagguItems, foundIn, hasMail, hasWa, holding, joinThreads, phoneLines, routeOf, rowOf, sidesOf, together, unsaved, waItems, waText, withLetters, type Item, type Letter } from '../src/canales.ts';
import { client } from '../src/app-client.ts';

vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {}, addEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, location: { pathname: '/', search: '', href: 'http://localhost/' }, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal('location', { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' });
});

const p = (email: string, name: string) => ({ email, name });
const ana = p('ana@norte.example', 'Ana Torres'), leo = p('leo@xer.example', 'Leo Ruiz'), eva = p('eva@xer.example', 'Eva Paz');
const mail = (id: string, from: typeof ana, to: typeof ana[], body: string, cc: typeof ana[] = []): RawMail => ({ id, at: `2026-12-0${id}T10:00:00Z`, from, to, cc, subject: 'Re: Cobro', body });

describe('un hilo de correo como conversación', () => {
  it('corta lo citado aunque Gmail parta el encabezado en dos renglones', () => {
    expect(whatTheySaid('Listo, va hoy.\n\nEl mié, 2 dic 2026 a la(s) 12:54 p.m., Ana Torres (ana@norte.example)\nescribió:\n\n> Hola')).toBe('Listo, va hoy.');
  });
  it('quita despedida y firma, no lo que viene antes', () => {
    expect(whatTheySaid('Hola.\n\nVa el soporte.\n\nSaludos,\n\n*Ana*\n<https://www.instagram.com/x/>')).toBe('Hola.\n\nVa el soporte.');
    expect(whatTheySaid('Saludos')).toBe('Saludos');
  });
  it('no confunde una frase que empieza por «El» con un encabezado citado', () => {
    expect(whatTheySaid('El pago sale el viernes.\n\nQuedo pendiente.')).toBe('El pago sale el viernes.\n\nQuedo pendiente.');
  });
  it('une renglones partidos y conserva las listas', () => {
    expect(whatTheySaid('Este renglón es largo y el correo lo partió justo antes de\nterminar.\n\n   -\n\n   Uno\n   -\n\n   Dos')).toBe('Este renglón es largo y el correo lo partió justo antes de terminar.\n\n• Uno\n• Dos');
  });
  it('una reacción de Gmail va sobre su mensaje, y quien entra en copia sale una vez', () => {
    const b = mailToChat([
      mail('1', ana, [leo], '¿Llegó el pago?'), mail('2', leo, [ana], 'Sí, sumo a Eva.', [eva]),
      mail('3', ana, [leo], '💙\n\nAna Torres reaccionó a través de Gmail\n<https://x>\n\nEl 2 dic 2026, Leo Ruiz (leo@xer.example)\nescribió:\n\n> Sí, sumo a Eva.\n>\n>> ¿Llegó el pago?', [eva]),
    ]);
    expect(b).toHaveLength(2);
    expect(b[1]).toMatchObject({ reactions: [{ emoji: '💙', by: 'Ana Torres' }], added: [eva] });
    expect(cleanSubject('RE: Fwd: Cobro')).toBe('Cobro');
  });
  it('respuestas intercaladas entre lo citado: se quedan', () => {
    expect(whatTheySaid('El lun, 1 dic 2026, Ana escribió:\n> ¿Cuántos son?\n\nSon doce.\n\n> ¿Cuándo?\n\nEl viernes.')).toContain('Son doce.');
    expect(whatTheySaid('El lun, 1 dic 2026, Ana escribió:\n> ¿Cuántos son?\n\nSon doce.\n\n> ¿Cuándo?\n\nEl viernes.')).toContain('El viernes.');
  });
  const LEGAL = 'AVISO LEGAL: Este mensaje y los archivos adjuntos son confidenciales y para uso exclusivo de su destinatario. Si usted lo recibió por error, avise al remitente y elimínelo de inmediato. Está prohibida su divulgación, copia o distribución sin autorización.';
  it('el aviso legal sobra, con la despedida que tenga; quien habla de algo confidencial sí se lee', () => {
    expect(whatTheySaid(`Queda radicado hoy.\n\nMuchos saludos,\n\nRosa Vela\nAuxiliar\n\n${LEGAL}`)).toBe('Queda radicado hoy.');
    expect(whatTheySaid(`Queda radicado hoy.\n\n${LEGAL}`)).toBe('Queda radicado hoy.');
    expect(whatTheySaid('Ana, este mensaje es confidencial: no lo reenvíes todavía.')).toBe('Ana, este mensaje es confidencial: no lo reenvíes todavía.');
    // Si no trae nada más, se muestra: no se deja un mensaje en blanco.
    expect(whatTheySaid(LEGAL)).toBe(LEGAL);
  });
  it('«Cordial saludo» al empezar es un saludo, no la despedida', () => {
    expect(whatTheySaid('Estimada Ana:\n\nCordial saludo,\n\nLe comparto el informe del mes para su revisión.\n\nCordial saludo,\n\nRosa Vela\nAuxiliar')).toBe('Estimada Ana:\n\nCordial saludo,\n\nLe comparto el informe del mes para su revisión.');
  });
  it('lo que alguien cuenta que le escribieron no es una cita', () => {
    for (const x of ['Hola Leo,\n\nEl cliente me escribió: necesita la factura hoy.\n¿La puedes mandar?', 'El jueves 3 hablé con Ana y me escribió: listo', 'On Monday the client wrote: please send it.\n\nCan you?', 'El cliente me escribió:\n\nnecesita la factura']) expect(whatTheySaid(x)).toBe(x);
    for (const head of ['El 2 dic 2026, a la(s) 12:54, Ana Torres <ana@norte.example> escribió:', 'On Wed, Dec 2, 2026 at 3:00 PM Ana Torres <\nana@norte.example> wrote:', 'Am Mi., 2. Dez. 2026 um 12:54 Uhr schrieb Ana <ana@norte.example>:\nAna schrieb: ']) expect(whatTheySaid(`Va hoy.\n\n${head}\n\n> Hola`)).toMatch(/^Va hoy\./);
    expect(whatTheySaid('Va hoy.\n\nOn Wed, Dec 2, 2026 at 3:00 PM Ana Torres <\nana@norte.example> wrote:\n\n> Hola')).toBe('Va hoy.');
  });
  it('un correo corto que abre con «Cordial saludo» conserva lo que dice', () => {
    expect(whatTheySaid('Estimada Ana,\n\nCordial saludo.\n\nAdjunto factura.\n\nPedro Ruiz', 'Pedro Ruiz')).toBe('Estimada Ana,\n\nCordial saludo.\n\nAdjunto factura.');
    expect(whatTheySaid('Señora Ana Torres\n\nCordial saludo,\n\nPago realizado hoy.', 'Pedro Ruiz')).toContain('Pago realizado hoy.');
    expect(whatTheySaid('Buen día\n\nCordial saludo,\n\nYa quedó listo.\n\nPedro Ruiz\nGerente', 'Pedro Ruiz')).toBe('Buen día\n\nCordial saludo,\n\nYa quedó listo.');
    expect(whatTheySaid('Hola,\n\nQuedo atenta.\n\nAna Torres', 'Ana Torres')).toBe('Hola,\n\nQuedo atenta.');
    // Con algo dicho antes sí es la despedida.
    expect(whatTheySaid('Listo.\n\nCordial saludo,\n\nPedro Ruiz\nGerente', 'Pedro Ruiz')).toBe('Listo.');
  });
  it('lo escrito debajo de un hilo muy largo no se pierde', () => {
    let quoted = '> Hola'; for (let i = 1; i <= 7; i++) quoted = `> El lun, ${i} dic 2026 a la(s) 9:0${i}, Ana (ana@norte.example)\n> escribió:\n>\n${quoted.replace(/^/gm, '> ')}`;
    expect(whatTheySaid(`El mar, 8 dic 2026 a la(s) 10:00, Ana (ana@norte.example)\nescribió:\n\n${quoted}\n\nVa firmado.`)).toContain('Va firmado.');
  });
  it('sobra lo que agrega el celular o el antivirus; la posdata se queda', () => {
    expect(whatTheySaid('Voy en camino.\n\nEnviado desde mi iPhone')).toBe('Voy en camino.');
    expect(whatTheySaid('Te confirmo mañana.\n\nSaludos,\nAna Torres\n\nPD: el lunes es festivo.')).toBe('Te confirmo mañana.\n\nPD: el lunes es festivo.');
  });
  it('quien firma solo con su nombre', () => {
    const b = mailToChat([mail('1', ana, [leo], 'Va el acta firmada.\n\nAna Torres\nDirectora jurídica\nTel. 300 000 0000')]);
    expect(b[0]!.text).toBe('Va el acta firmada.');
  });
  it('alguien que ya estaba y aparece con otra dirección: se dice, y no como si lo acabaran de sumar', () => {
    const solo = { email: 'rosa.vela@andina.co', name: null as never }, rosa = p('rosa.vela@andina-dev.pe', 'Rosa Vela'), otra = p('rosa.mora@correo.example', 'Rosa Mora');
    const b = mailToChat([mail('1', ana, [leo], 'Va la factura.', [solo]), mail('2', ana, [leo], 'Sumo a Rosa.', [rosa, otra]), mail('3', p('ana@otro.example', 'Torres, Ana'), [leo], 'Cambiamos de cuenta.')]);
    expect(b.map((x) => [x.added.map((y) => y.email), x.again?.map((y) => `${y.name} ${y.email}`)])).toEqual([[[], undefined], [[otra.email], [`Rosa Vela ${rosa.email}`]], [[], ['Torres, Ana ana@otro.example']]]);
  });
  it('dos direcciones de la misma persona, y lo que no alcanza para saberlo', () => {
    const same = (...l: [string, string | null][]) => new Set(l.map(([email, name]) => personKey({ email, name }))).size === 1;
    expect(same(['ana.torres@a.co', null], ['x@b.co', 'Ana Torres'], ['y@c.co', 'Torres, Ana'], ['ana.torres85@d.co', 'ana.torres85@d.co'], ['z@e.co', 'Ana M. Torres'])).toBe(true);
    expect([same(['ventas@a.co', 'Ventas'], ['ventas@b.co', 'Ventas']), same(['s@a.co', 'Servicio al Cliente'], ['s@b.co', 'Servicio al Cliente']), same(['ana@a.co', 'Ana'], ['ana@b.co', 'Ana']), same(['ana.torres@a.co', null], ['ana.mora@a.co', null])]).toEqual([false, false, false, false]);
  });
  it('la respuesta sale con el asunto del último, sin repetir «Re:»', () => {
    expect([reSubject('Cobro'), reSubject('RE: Cobro'), reSubject('Fwd: Cobro')]).toEqual(['Re: Cobro', 'RE: Cobro', 'Re: Fwd: Cobro']);
  });
  it('un correo enorme no se demora', () => {
    const start = Date.now();
    for (const s of ['> '.repeat(100_000), 'El '.repeat(70_000), '\n'.repeat(200_000), '-'.repeat(200_000), ' \n>'.repeat(60_000), 'Saludos,\n'.repeat(20_000), `${LEGAL}\n\n`.repeat(400)]) whatTheySaid(s);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('lo que alguien dice de sí en su firma', () => {
  const s = (body: string, name: string | null = 'Ana Torres') => { const x = signatureOf(body, name); return [x.role, ...x.phones]; };
  it('su cargo y su teléfono, firme como firme', () => {
    expect(s('Va el acta.\n\nCordialmente,\n\nAna Torres\nCoordinadora Académica\nUniversidad del Norte\nCel. 300 555 0101\nwww.norte.example')).toEqual(['Coordinadora Académica', '300 555 0101']);
    expect(s('Confirmo.\n\n-- \nAna Torres\nCoordinadora\n+57 (300) 555-0101')).toEqual(['Coordinadora', '+57 (300) 555-0101']);
    expect(s('Listo.\n\nAna Torres | Gerente de Compras | Andina SAC | +51 987 654 301')).toEqual(['Gerente de Compras', '+51 987 654 301']);
    expect(s('Listo.\n\nSaludos,\nAna Torres - Jefa de Cartera')).toEqual(['Jefa de Cartera']);
    expect(s('Attached.\n\nBest regards,\n\nAna Torres\nSenior Account Manager\nT +1 305 555 0123')).toEqual(['Senior Account Manager', '+1 305 555 0123']);
  });
  it('solo de la firma: ni lo que cuenta, ni lo citado, ni el aviso legal', () => {
    expect(s('Hola Leo, la gerente me pidió el informe. ¿Me ayudas con el 300 555 0101?')).toEqual([null]);
    expect(s('Listo.\n\nEl mié, 2 dic 2026 a la(s) 12:54, Leo Ruiz (leo@x.example)\nescribió:\n\n> Hola\n> --\n> Leo Ruiz\n> Gerente\n> 300 555 0102')).toEqual([null]);
    expect(s('Va.\n\nSaludos,\n\nAna Torres\n\nAVISO LEGAL: Este mensaje es confidencial. El responsable del tratamiento de datos personales es Andina. Si lo recibió por error, elimínelo.')).toEqual([null]);
    expect(s('Va.\n\nSaludos,\nAna Torres\nPD: la directora llega el lunes 12.')).toEqual([null]);
  });
  it('una cuenta, un NIT o una fecha no son un teléfono, y una empresa no es un cargo', () => {
    expect(s('Va la factura.\n\nSaludos,\n\nAna Torres\nTesorera\nNIT 900.123.456-7\nCuenta 193-1234567-0-69\nTel: 601 555 0000')).toEqual(['Tesorera', '601 555 0000']);
    expect(s('Va.\n\nSaludos,\n\nAna Torres\nConsultores Andinos\nLima, 28-12-2026')).toEqual([null]);
  });
  it('una firma enorme no se demora', () => {
    const start = Date.now();
    for (const x of ['Hola\n' + 'Saludos,\n'.repeat(20_000) + '-- \n' + '3 '.repeat(100_000), '-- \n' + ('1 '.repeat(190) + '\n').repeat(2000), '-- \n' + 'Ana Torres | '.repeat(20_000)]) signatureOf(x, 'Ana Torres');
    isDesk({ email: `${'a'.repeat(60)}@x.example`, name: 'Ventas '.repeat(50_000) }); expect(Date.now() - start).toBeLessThan(1500);
  });
  it('el buzón de una empresa no es una persona; quien se apellida como uno, sí', () => {
    const desk = (email: string, name: string | null = null) => isDesk({ email, name });
    expect([desk('ventas@andina.pe'), desk('admon.andina@andina.pe', 'Administración Andina'), desk('facturacion@andina.pe', 'facturacion@andina.pe'), desk('x@andina.pe', 'Servicio al Cliente')]).toEqual([true, true, true, true]);
    expect([desk('ana.torres@andina.pe'), desk('carlos.ventas@andina.pe', 'Carlos Ventas'), desk('luz.mesa@andina.pe', 'Luz Mesa'), desk('andina@andina.pe', 'Andina')]).toEqual([false, false, false, false]);
  });
});

describe('quiénes están en un hilo', () => {
  const d = { me: { id: 'yo', primaryOrgId: 'norte' }, people: [{ id: 'eva', name: 'Eva Paz', orgId: 'norte' }, { id: 'luz', name: 'Luz Sáenz', orgId: 'sur' }], organizations: [{ id: 'norte', name: 'Norte', myRole: 'admin', mailDomain: 'norte.example' }, { id: 'sur', name: 'Sur Legal' }] } as unknown as BootstrapDTO;
  const book = { contacts: [{ personId: 'eva', channel: 'mail', address: 'eva@norte.example' }, { personId: 'luz', channel: 'mail', address: 'luz@sur.example' }] } as never;
  const sides = (...people: { email: string; name: string | null }[]) => sidesOf(d, book, { people, items: [] } as never).map((s) => [s.name, s.ends.join(' '), s.list.map((x) => `${x.name}${x.emails.length > 1 ? ` ×${x.emails.length}` : ''}${x.personId ? ` #${x.personId}` : ''}`)]);
  it('un renglón por empresa aunque tenga dominio en dos países, y cada quien una vez', () => {
    expect(sides({ email: 'admon@andina.pe', name: 'Admon Andina' }, { email: 'rosa.vela@andina.pe', name: null }, { email: 'eva@norte.example', name: 'Eva' }, { email: 'leo.mora@andina.co', name: 'Leo Mora' }, { email: 'rosa.vela@andina-dev.co', name: 'Rosa Vela' }, { email: 'leo.vela@gmail.com', name: 'Leo Vela' }, { email: 'luz@sur.example', name: null })).toEqual([
      ['Andina', '.pe .co', ['Admon Andina', 'Leo Mora']], ['Andina-dev', '.co', ['Rosa Vela ×2']], ['', '', ['Leo Vela']], ['Sur Legal', '', ['Luz Sáenz #luz']], ['Norte', '', ['Eva Paz #eva']],
    ]);
  });
  it('de cada empresa se llega a toda su gente: por ella si está en chaggu y, si no, por todos sus dominios', () => {
    const at = sidesOf(d, book, { people: [{ email: 'admon@andina.pe', name: 'Admon' }, { email: 'leo.mora@mail.andina.co', name: 'Leo Mora' }, { email: 'luz@sur.example', name: null }, { email: 'rosa@gmail.com', name: 'Rosa Gil' }, { email: 'eva@norte.example', name: null }], items: [] } as never);
    expect(Object.fromEntries(at.map((s) => [s.name, s.key]))).toEqual({ Andina: 'at:andina.pe,andina.co', 'Sur Legal': 'org:sur', '': null, Norte: null });
  });
  it('dos personas de chaggu que se llaman igual siguen siendo dos', () => {
    const two = { ...d, people: [...d.people, { id: 'eva2', name: 'Eva Paz', orgId: 'sur' }] } as unknown as BootstrapDTO, both = { contacts: [...(book as { contacts: object[] }).contacts, { personId: 'eva2', channel: 'mail', address: 'eva@sur.example' }] } as never;
    expect(sidesOf(two, both, { people: [{ email: 'eva@norte.example', name: null }, { email: 'eva@sur.example', name: null }], items: [] } as never).flatMap((s) => s.list.map((x) => x.personId))).toEqual(['eva2', 'eva']);
  });
});

describe('el renglón de un hilo que ya abrí', () => {
  const row = { provider: 'google', id: 't', accountEmail: null, subject: 'Contrato', mails: 4, people: [], last: { from: ana, mine: false, ours: false, snippet: '¿Quién firma?', at: '2026-12-27T16:00:00Z' }, unread: true, owed: true } as never;
  const item = (at: string, mine: boolean, text: string) => ({ id: at, at, from: mine ? leo : ana, mine, ours: mine, text, reactions: [], added: [], files: [] });
  it('acabo de contestar: dice lo mío, y deja de faltar y de estar sin leer', () => {
    expect(rowOf(row, { mails: 5, owed: false, items: [item('2026-12-27T16:00:00Z', false, '¿Quién firma?'), item('2026-12-28T18:00:00Z', true, 'Firma\n\nCamilo.')] } as never)).toMatchObject({ mails: 5, owed: false, unread: false, last: { mine: true, snippet: 'Firma Camilo.', at: '2026-12-28T18:00:00Z' } });
  });
  it('nada más nuevo adentro (una reacción, por ejemplo): el renglón queda igual', () => {
    expect(rowOf(row, { mails: 4, owed: true, items: [item('2026-12-27T15:00:00Z', false, 'Hola')] } as never)).toBe(row);
    expect(rowOf(row, { mails: 4, owed: false, items: [item('2026-12-27T15:00:00Z', false, 'Hola')] } as never)).toMatchObject({ owed: false, last: { snippet: '¿Quién firma?' } });
  });
});

describe('un correo nuevo que acabo de enviar', () => {
  const at = new Date().toISOString(), soon = new Date(Date.now() + 90_000).toISOString(), row = (over: object) => ({ provider: 'microsoft', id: 'x', accountEmail: null, subject: 'Permiso', mails: 1, people: [ana], last: { from: leo, mine: true, ours: true, snippet: 'Hola', at }, unread: false, owed: false, ...over }) as never;
  const list = (...threads: never[]) => ({ threads, next: null, failed: [], accounts: 1, known: 1, others: 1 }), ids = (d: { threads: { id: string }[] }) => d.threads.map((x) => x.id);
  const google: Letter = { keys: ['person/ana'], th: row({ provider: 'google', id: 'g1' }) }, outlook: Letter = { keys: ['person/ana'], th: row({ id: 'new:1' }) }, viejo = row({ id: 'viejo', subject: 'Otra cosa', last: { from: ana, mine: false, ours: false, snippet: 'Hola', at: '2026-12-01T10:00:00Z' } });
  it('sale de primero en lo hablado con esa persona, y en ninguna otra lista', () => {
    expect(ids(withLetters('lists', 'person/ana', list(viejo), [google, outlook]))).toEqual(['g1', 'new:1', 'viejo']);
    expect(ids(withLetters('lists', 'person/beto', list(viejo), [google, outlook]))).toEqual(['viejo']);
    const around = (people: string[], domains: string[]) => ids(withLetters('mailAround', 'org:norte', { ...list(viejo), people: people.map((email) => ({ email })) as never, domains }, [outlook]));
    expect([around(['ana@norte.example'], []), around([], ['norte.example']), around(['otra@sur.example'], ['sur.example'])]).toEqual([['new:1', 'viejo'], ['new:1', 'viejo'], ['viejo']]);
  });
  it('cuando llega el de verdad no queda repetido, aunque ya le hayan contestado', () => {
    expect(ids(withLetters('lists', 'person/ana', list(row({ provider: 'google', id: 'g1', mails: 2 })), [google]))).toEqual(['g1']);
    expect(ids(withLetters('lists', 'person/ana', list(row({ id: 'real', subject: 'RE: permiso', last: { from: ana, mine: false, ours: false, snippet: 'Sí', at: soon } }), row({ id: 'new:1' })), [outlook]))).toEqual(['real']);
  });
  it('uno viejo con el mismo asunto no lo tapa; a los diez minutos deja de esperarse', () => {
    expect(ids(withLetters('lists', 'person/ana', list(row({ id: 'real', last: { from: ana, mine: false, ours: false, snippet: 'Sí', at: '2026-11-02T10:00:00Z' } })), [outlook]))).toEqual(['new:1', 'real']);
    const old: Letter = { keys: ['person/ana'], th: row({ id: 'new:2', last: { from: leo, mine: true, ours: true, snippet: 'Hola', at: new Date(Date.now() - 11 * 60_000).toISOString() } }) };
    expect(ids(withLetters('lists', 'person/ana', list(old.th as never), [old]))).toEqual([]);
    expect([unsaved(outlook.th), unsaved(google.th)]).toEqual([true, false]);
  });
  it('quien lo tenía abierto sigue en el de verdad cuando aparece', () => {
    const real = row({ id: 'AAQk', last: { from: leo, mine: true, ours: true, snippet: 'Hola', at: soon } });
    expect(foundIn([viejo, real], [google, outlook])).toEqual({ 'microsoft:new:1': { provider: 'microsoft', id: 'AAQk' } });
    expect(foundIn([viejo, outlook.th], [google, outlook])).toEqual({});
  });
});

describe('dos cuentas mías', () => {
  const row = (id: string, account: string, at: string, over = {}) => ({ provider: 'google', id, accountEmail: account, subject: 'Visita', mails: 1, people: [ana], last: { from: ana, mine: false, ours: false, snippet: 'Hola', at }, unread: false, owed: false, ...over }) as never;
  it('al traer más, el mismo hilo por la otra cuenta no se repite; otro de la misma cuenta o de otra hora sí sale', () => {
    const first = [row('a', 'leo@norte.example', '2026-12-10T10:00:00Z')], ids = (l: { id: string }[]) => l.map((x) => x.id);
    expect(ids(joinThreads(first, [row('b', 'leo@otra.example', '2026-12-10T10:00:30Z', { subject: 'Re: Visita' })]))).toEqual(['a']);
    // Mismo remitente, asunto y minuto, pero dicen otra cosa: son dos correos.
    expect(ids(joinThreads(first, [row('e', 'leo@otra.example', '2026-12-10T10:00:30Z', { last: { from: ana, mine: false, ours: false, snippet: 'Va la otra factura', at: '2026-12-10T10:00:30Z' } })]))).toEqual(['e', 'a']);
    expect(ids(joinThreads(first, [row('c', 'leo@norte.example', '2026-12-10T10:00:30Z'), row('d', 'leo@otra.example', '2026-12-09T10:00:00Z')]))).toEqual(['c', 'a', 'd']);
  });
});

describe('chaggu dentro de «Todo»', () => {
  it('muestra los avisos en una línea y lo de una sola vista sin abrirlo; lo borrado no sale', () => {
    const m = (seq: number, x: object) => ({ id: `m${seq}`, conversationId: 'c', seq, authorId: 'eva', clientMessageId: null, kind: 'text', body: '', replyTo: null, mergedFrom: null, forwarded: null, createdAt: `2026-12-28T10:0${seq}:00.000Z`, editedAt: null, deletedAt: null, ...x });
    const messages = [m(1, { body: 'Hola' }), m(2, { kind: 'system', body: '{"k":"call.missed"}' }), m(3, { viewOnce: true }), m(4, { body: 'x', deletedAt: '2026-12-28T10:05:00.000Z' }), m(5, { kind: 'system', body: '{"k":"issue.created"}' }), m(6, { authorId: 'yo', body: 'Listo' })];
    const spy = vi.spyOn(client, 'getState').mockReturnValue({ data: { me: { id: 'yo' } }, conversations: { c: { messages } } } as never);
    const got = chagguItems('c', () => 'Eva', (x) => (x.viewOnce ? '① Mensaje' : x.body.includes('issue') ? null : 'Llamada perdida'));
    spy.mockRestore();
    expect(got.map((i) => [i.seq, i.text, !!i.note, i.mine])).toEqual([[1, 'Hola', false, false], [2, 'Llamada perdida', true, false], [3, '① Mensaje', false, false], [6, 'Listo', false, true]]);
  });
});

describe('por dónde sale lo que escribo en «Todo»', () => {
  it('por chaggu, haya escrito por donde haya escrito; otro canal solo si lo escojo y sigue ahí', () => {
    expect(routeOf(null, [])).toBe('chaggu');
    expect(routeOf(null, ['wa', 'mail'])).toBe('chaggu');
    expect(routeOf('mail', ['wa', 'mail'])).toBe('mail');
    // Se quitó ese hilo o se bloqueó ese chat: lo escrito no se va por donde ya no está.
    expect(routeOf('mail', ['wa'])).toBe('chaggu');
  });
});

describe('todo junto', () => {
  const at = (id: string, h: number, channel: 'chaggu' | 'mail'): Item => ({ id, channel, at: `2026-12-01T${String(h).padStart(2, '0')}:00:00Z`, mine: false, ours: false, author: { key: 'a', name: 'Ana' }, text: id, files: [], reactions: [] });
  it('mezcla por fecha', () => {
    expect(together([{ items: [at('c1', 9, 'chaggu'), at('c2', 12, 'chaggu')], since: null }, { items: [at('m1', 8, 'mail'), at('m2', 10, 'mail')], since: null }]).map((i) => i.id)).toEqual(['m1', 'c1', 'm2', 'c2']);
  });
  it('un correo más viejo que lo cargado de chaggu espera: si no, parecería que no se habló nada en medio', () => {
    const parts = [{ items: [at('c1', 9, 'chaggu')], since: '2026-12-01T09:00:00Z' }, { items: [at('m1', 8, 'mail'), at('m2', 10, 'mail')], since: null }];
    expect(together(parts).map((i) => i.id)).toEqual(['c1', 'm2']);
    // Para ver lo anterior hay que seguir cargando chaggu, que es lo que frena.
    expect(holding(parts)).toBe(parts[0]);
    expect(holding([parts[1]!])).toBeNull();
  });
  it('un chat tiene correo cuando alcanza lo guardado; donde hay anónimos, solo si lo puse a mano', () => {
    const d = { me: { id: 'yo' }, people: ['ana', 'eva', 'gg'].map((id) => ({ id, kind: id === 'gg' ? 'agent' : 'human' })) } as unknown as BootstrapDTO;
    const conv = (memberIds: string[], more = {}) => ({ id: 'g', kind: 'multi', memberIds: ['yo', ...memberIds], ...more }) as unknown as ConversationDTO;
    const book = (who: string[], chats: string[] = [], accounts = 1) => ({ contacts: who.map((personId) => ({ id: personId, personId, channel: 'mail' as const, address: `${personId}@x.co`, label: 'work' as const })), chats, accounts });
    expect(hasMail(d, book(['ana']), conv(['ana', 'eva']))).toBe(false);
    expect(hasMail(d, book(['ana', 'eva']), conv(['ana', 'eva']))).toBe(true);
    expect(hasMail(d, book(['ana']), conv(['ana', 'gg']))).toBe(true);
    expect(hasMail(d, book(['ana', 'eva'], [], 0), conv(['ana', 'eva']))).toBe(false);
    expect(hasMail(d, book(['ana', 'eva']), conv(['ana', 'eva'], { anonAllowed: true }))).toBe(false);
    expect(hasMail(d, book([], ['g']), conv(['ana', 'eva'], { anonAllowed: true }))).toBe(true);
  });
});

describe('la bandeja', () => {
  const one = (id: string, threadId: string | null, from: typeof ana, more = {}) => ({ provider: 'google', id, threadId, from, to: [leo], subject: 'Cobro', snippet: '', date: `2026-12-0${id}T10:00:00Z`, unread: false, hasAttachments: false, box: 'inbox', ...more }) as any;
  it('un renglón por conversación, con lo último, cuántos son y quiénes escribieron', () => {
    const rows = byThread([one('5', 'a', ana), one('4', 'b', eva), one('3', 'a', leo, { box: 'sent' }), one('2', 'a', eva, { unread: true }), one('1', 'a', ana)]);
    expect(rows.map((r) => [r.m.id, r.n, r.unread, r.who.map((p) => p.name)])).toEqual([['5', 4, true, ['Ana Torres', 'Eva Paz']], ['4', 1, false, ['Eva Paz']]]);
  });
  it('sin conversación cada correo va aparte, y el robot que avisa un rebote no es alguien que escribió', () => {
    expect(byThread([one('2', null, ana), one('1', null, ana)])).toHaveLength(2);
    expect(byThread([one('2', 'a', p('mailer-daemon@googlemail.com', 'Mail Delivery Subsystem')), one('1', 'a', ana)])[0]!.who).toEqual([ana]);
  });
});

describe('vista previa de un correo llevado al chat', () => {
  it('un asunto cortado a la mitad se muestra, no «»', async () => {
    const { systemText } = await import('../src/i18n.ts');
    const body = JSON.stringify({ k: 'mail.shared', emailId: 'e'.repeat(36), provider: 'google', subject: `Cobro "mensual" ${'largo '.repeat(20)}` });
    const text = systemText(body.slice(0, 140));
    expect(text).toContain('Cobro "mensual" largo');
    expect(text).toContain('…');
  });
});

describe('WhatsApp junto a lo demás', () => {
  const d = { me: { id: 'yo', name: 'Yo Mismo' }, people: [{ id: 'ana', name: 'Ana Torres' }] } as unknown as BootstrapDTO;
  const said = (id: string, more: object = {}) => ({ id, fromMe: false, author: 'Anita', kind: 'text', body: 'Hola', sentAt: '2026-12-01T10:00:00Z', ...more }) as any;
  const group = { accountId: 'a1', jid: 'g@g.us', name: 'Urgencias', isGroup: true, personId: null }, one = { ...group, jid: '573001112233@s.whatsapp.net', name: 'Anita', isGroup: false, personId: 'ana' };
  it('en un grupo, quien tiene su número en mi libreta sale como la misma persona de chaggu', () => {
    const items = waItems(group, { messages: [said('1', { authorPhone: '573001112233' }), said('2', { authorPhone: '573009998877', author: 'Rosa' }), said('3', { author: null }), said('4', { fromMe: true, author: null })], hasMore: false } as any, d, 'Alguien', undefined, [{ address: '573001112233', personId: 'ana' }]);
    expect(items.map((i) => [i.author.name, i.author.personId, i.mine])).toEqual([['Ana Torres', 'ana', false], ['Rosa', undefined, false], ['Alguien', undefined, false], ['Yo Mismo', 'yo', true]]);
  });
  it('en un directo manda el nombre de chaggu, no como la guardé en el celular', () => {
    expect(waItems(one, { messages: [said('1')], hasMore: false } as any, d, 'Alguien', 'Ana Torres')[0]!.author).toMatchObject({ name: 'Ana Torres', personId: 'ana' });
  });
  it('la pestaña sale con lo que haya: en un directo por su número; en un grupo, si se le puso uno', () => {
    const all = { me: { id: 'yo' }, people: [{ id: 'ana', kind: 'human' }, { id: 'gg', kind: 'agent' }] } as unknown as BootstrapDTO;
    const conv = (kind: string, more = {}) => ({ id: 'c', kind, memberIds: ['yo', 'ana', 'gg'], ...more }) as unknown as ConversationDTO, book = (more = {}) => ({ accounts: 1, chats: [], people: [], contacts: [], ...more }) as any;
    expect([hasWa(all, null, conv('direct')), hasWa(all, book(), conv('direct')), hasWa(all, book({ people: ['ana'] }), conv('direct')), hasWa(all, book({ people: ['ana'], accounts: 0 }), conv('direct'))]).toEqual([false, false, true, false]);
    expect([hasWa(all, book({ people: ['ana'] }), conv('multi')), hasWa(all, book({ chats: ['c'] }), conv('multi'))]).toEqual([false, true]);
  });
  it('de quien no está en mi libreta queda su número: por ahí se llega a su ficha', () => {
    const items = waItems(group, { messages: [said('1', { authorPhone: '573005550101' }), said('2', { authorPhone: '573005550102', author: 'Rosa' }), said('3', { fromMe: true, author: null, authorPhone: '573005550103' })], hasMore: false } as any, d, 'Alguien', undefined, [{ address: '573005550101', personId: 'ana' }]);
    expect(items.map((i) => i.author.phone)).toEqual([undefined, '573005550102', undefined]);
    const solo = (more: object) => waItems({ ...one, ...more }, { messages: [said('1')], hasMore: false } as any, d, 'Alguien')[0]!.author.phone;
    expect([solo({ personId: null, phone: '573005550104' }), solo({ phone: '573005550104' })]).toEqual(['573005550104', undefined]);
  });
  it('un archivo que todavía no llega se dice, y lo que venía escrito se conserva', () => {
    const [wait, gone] = waItems(one, { messages: [said('1', { kind: 'image', body: '', media: { status: 'pending' } }), said('2', { kind: 'document', body: 'El acta', media: { status: 'failed' } })], hasMore: false } as any, d, 'Alguien');
    expect([wait!.media, wait!.text, gone!.media, gone!.text]).toEqual(['pending', waText({ kind: 'image', body: '', media: { status: 'pending' } } as any), 'failed', 'El acta']);
  });
  it('sus números: cada uno con su chat, y los que no tienen chat también', () => {
    const w = { numbers: [{ id: '1', personId: 'ana', address: '573001112233', label: 'work' }, { id: '2', personId: 'ana', address: '573004445566', label: 'personal' }], chats: [{ ...one, phone: '573001112233' }] } as any;
    expect(phoneLines(w).map((x) => [x.number?.address, x.talk?.jid])).toEqual([['573001112233', one.jid], ['573004445566', undefined]]);
  });
});
