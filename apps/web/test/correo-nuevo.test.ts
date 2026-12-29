import { describe, expect, it } from 'vitest';
import { NO_EDITS, editList, isMail, knownMails, listsOf, mailsIn, matching, sameEdits, type Addr } from '../src/correo-nuevo.ts';

/** «Para», «Cc» y «Cco» (docs/CORREO.md › Escribir un correo). Todo inventado. */
const a = (email: string, name: string | null = null): Addr => ({ email, name });
const ana = a('ana@norte.example', 'Ana Torres'), leo = a('leo@norte.example', 'Leo Ruiz'), eva = a('eva@sur.example', 'Eva Paz'), jefe = a('jefe@mia.example');
const emails = (l: readonly Addr[]) => l.map((p) => p.email);

describe('lo que se escribe o se pega', () => {
  it('entiende una lista copiada de Gmail o de Outlook, con nombres, comillas y comas adentro', () => {
    expect(mailsIn('Ana Torres <Ana@Norte.example>, "Ruiz, Leo" <leo@norte.example>; eva@sur.example')).toEqual({ list: [a('ana@norte.example', 'Ana Torres'), a('leo@norte.example', 'Ruiz, Leo'), a('eva@sur.example')], rest: '' });
    expect(mailsIn('mailto:ana@norte.example.')).toEqual({ list: [a('ana@norte.example')], rest: '' });
  });
  it('lo repetido va una vez, y lo que no es un correo se queda en la caja para corregirlo', () => {
    expect(mailsIn('ana@norte.example ANA@norte.example')).toMatchObject({ list: [a('ana@norte.example')], rest: '' });
    expect(mailsIn('ana@norte.example, leo@norte')).toEqual({ list: [a('ana@norte.example')], rest: 'leo@norte' });
    expect(mailsIn('Ana')).toEqual({ list: [], rest: 'Ana' });
  });
  it('sabe qué es un correo', () => {
    expect(['ana@norte.example', "o'neil@norte.example", 'a.b+c@sub.norte.example'].map(isMail)).toEqual([true, true, true]);
    expect(['ana@norte', '.ana@norte.example', 'a..b@norte.example', 'ana@-norte.example', 'ana norte.example', `${'a'.repeat(260)}@norte.example`].some(isMail)).toBe(false);
  });
  it('un texto enorme pegado por error no congela la app', () => {
    const t = performance.now();
    for (const s of ['a'.repeat(200_000), '<'.repeat(200_000), 'a@'.repeat(100_000), '"'.repeat(200_000), 'a.'.repeat(100_000)]) mailsIn(s);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe('a quién proponer', () => {
  const thread = (at: string, ...people: Addr[]) => ({ people, last: { at } }) as never;
  const d = { people: [{ id: 'ana', name: 'Ana Torres' }] } as never;
  const book = { contacts: [{ id: '1', personId: 'ana', channel: 'mail', address: 'ana@norte.example', label: 'work' }, { id: '2', personId: null, outside: 'm:x@y.example', channel: 'whatsapp', address: '573001112233', label: 'work' }], chats: [], accounts: 1 } as never;
  it('primero mi libreta y después con quien he hablado, sin repetir, sin robots y sin mí', () => {
    const got = knownMails(d, book, [thread('2026-12-01', leo, a('no-reply@banco.example')), thread('2026-12-20', eva, ana, a('YO@mia.example'))], ['yo@mia.example', null]);
    expect(got).toEqual([{ ...ana, personId: 'ana' }, eva, leo]);
  });
  it('quien ya no trabaja ahí sale con su nombre, de último y marcado', () => {
    const gone = { people: [], former: [{ id: 'ana', name: 'Ana Torres', left: { by: 'company' } }] } as never;
    const got = knownMails(gone, book, [thread('2026-12-20', leo)], [], (p) => p.email === ana.email);
    expect(got).toEqual([leo, { ...ana, personId: 'ana', gone: true }]); expect(emails(matching(got, 'nort', new Set()))).toEqual(['leo@norte.example', 'ana@norte.example']);
  });
  it('por el comienzo del nombre, del apellido o del correo, sin tildes; quien ya está en la lista no sale otra vez', () => {
    const all = [ana, leo, a('jose@norte.example', 'José Núñez')], by = (q: string, not: string[] = []) => emails(matching(all, q, new Set(not)));
    expect([by('tor'), by('nunez'), by('leo'), by('nort'), by('orres'), by('  ')]).toEqual([['ana@norte.example'], ['jose@norte.example'], ['leo@norte.example'], emails(all), [], []]);
    expect(by('nort', ['leo@norte.example'])).toEqual(['ana@norte.example', 'jose@norte.example']);
  });
});

describe('cambiar a quién le llega una respuesta', () => {
  const reply = { to: [ana], cc: [leo] };
  it('sin tocar nada le llega a los del hilo, y nadie va en copia oculta', () => {
    expect(listsOf(reply, NO_EDITS)).toEqual({ to: [ana], cc: [leo], bcc: [] }); expect(sameEdits(NO_EDITS)).toBe(true);
  });
  it('quitar, volver a poner y sumar', () => {
    const out = editList(reply, NO_EDITS, 'cc', []);
    expect([listsOf(reply, out), sameEdits(out)]).toEqual([{ to: [ana], cc: [], bcc: [] }, false]);
    expect(sameEdits(editList(reply, out, 'cc', [leo]))).toBe(true);
    expect(listsOf(reply, editList(reply, NO_EDITS, 'to', [ana, eva])).to).toEqual([ana, eva]);
  });
  it('nadie queda en dos renglones: el que pasa a copia oculta sale de donde estaba', () => {
    const x = editList(reply, NO_EDITS, 'bcc', [leo, jefe]);
    expect(listsOf(reply, x)).toEqual({ to: [ana], cc: [], bcc: [leo, jefe] });
    expect(listsOf(reply, editList(reply, x, 'to', [ana, jefe]))).toEqual({ to: [ana, jefe], cc: [], bcc: [leo] });
  });
  it('si alguien entra al hilo mientras escribo, también le llega; a quien quité, no', () => {
    const x = editList(reply, NO_EDITS, 'cc', []);
    expect(listsOf({ to: [ana], cc: [leo, eva] }, x)).toEqual({ to: [ana], cc: [eva], bcc: [] });
  });
  it('un correo nuevo no tiene de dónde partir', () => {
    expect(listsOf(null, editList(null, NO_EDITS, 'to', [ana]))).toEqual({ to: [ana], cc: [], bcc: [] });
  });
  it('sumar solo copia oculta no cambia lo que ven los demás', () => {
    expect(sameEdits(editList(reply, NO_EDITS, 'bcc', [jefe]))).toBe(true);
  });
});
