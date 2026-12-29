import { describe, expect, it } from 'vitest';
import { phoneCountry, phoneGuesses, type BootstrapDTO, type MailBookDTO } from '@tiecoms/contracts';
import { isTheirs, likely, offersOf, signPhones } from '../src/add-contact.ts';

const of = (raw: string, kind: 'mail' | 'whatsapp', near = {}) => offersOf(raw, kind, near).offers.map((o) => o.address);

describe('un número como lo escribe cualquiera', () => {
  it('sale completo, con su indicativo', () => {
    expect(phoneGuesses('+57 300 555 0101')).toEqual(['573005550101']);
    expect(phoneGuesses('0051 987-654-301')).toEqual(['51987654301']);
    expect(phoneGuesses('300 555 0101', ['57'])).toEqual(['573005550101']);
    expect(phoneCountry('51987654301')).toEqual({ code: '51', iso: 'PE' });
  });
  it('nueve dígitos sirven en varios países: primero el de su gente y, si no se sabe, se escoge', () => {
    expect(phoneGuesses('987 654 301', ['51', '57'])).toEqual(['51987654301']);
    expect(phoneGuesses('987654301').length).toBeGreaterThan(1);
    expect(phoneGuesses('987654301').length).toBeLessThanOrEqual(3);
  });
  it('si le faltan números no se ofrece nada, ni otro país donde quepa por casualidad', () => {
    expect(phoneGuesses('300 55', ['57'])).toEqual([]);
    // Con 8 dígitos cabría en Honduras o en Uruguay: es uno de Perú (o de Colombia) al que le falta el final.
    for (const [raw, code] of [['987 654 33', '51'], ['300 555 01', '57'], ['51 987 654 33', '51'], ['57 300 555 010', '57'], ['305 555 123', '1']] as const) expect([raw, phoneGuesses(raw, [code])]).toEqual([raw, []]);
    for (const raw of ['+51 987 654 33', '+57 300 555 01', '0057 300 555 010', '573005550']) expect([raw, phoneGuesses(raw)]).toEqual([raw, []]);
    // Uno completo de otro país sí, aunque su gente sea de Perú; y el de un país que no se conoce, si trae el indicativo.
    expect(phoneGuesses('612 345 678', ['51'])).toEqual(['34612345678']); expect(phoneGuesses('+598 98 765 433', ['51'])).toEqual(['59898765433']);
    expect(phoneGuesses('+44 7911 123456', ['51'])).toEqual(['447911123456']); expect(phoneGuesses('+51 1 456 7890')).toEqual(['5114567890']);
    for (const raw of ['+1 305 555 1234', '+52 55 1234 5678', '+52 1 55 1234 5678', '+54 9 11 1234 5678', '+55 11 91234 5678', '+593 98 765 4321', '+507 6123 4567']) expect(phoneGuesses(raw)).toEqual([raw.replace(/\D/g, '')]);
    expect(offersOf('300 55', 'whatsapp', { codes: ['57'] })).toEqual({ offers: [], lacks: 'digits', name: false });
  });
});

describe('agregar un dato sin pensar', () => {
  it('entiende lo que se copia: el enlace de WhatsApp o el nombre con su correo', () => {
    expect(of('https://wa.me/51987654301?text=Hola', 'whatsapp')).toEqual(['51987654301']);
    expect(of('Ana Torres <Ana@Norte.pe>,', 'mail')).toEqual(['ana@norte.pe']);
  });
  it('da igual en cuál casilla se escriba', () => {
    expect(offersOf('ana@norte.pe', 'whatsapp').offers).toEqual([{ channel: 'mail', address: 'ana@norte.pe' }]);
    expect(offersOf('+51 987 654 301', 'mail').offers).toEqual([{ channel: 'whatsapp', address: '51987654301' }]);
  });
  it('completa el correo con el de su empresa y, si no lo sabe, dice qué falta', () => {
    expect(of('ana', 'mail', { domains: ['norte.pe'] })).toEqual(['ana@norte.pe']);
    expect(of('ana@no', 'mail', { domains: ['norte.pe', 'sur.pe'] })).toEqual(['ana@norte.pe']);
    expect(offersOf('ana@norte', 'mail')).toMatchObject({ offers: [], lacks: 'mail' });
    expect(offersOf('ana maría', 'mail', { domains: ['norte.pe'] })).toMatchObject({ offers: [], lacks: 'mail' });
  });
  it('un nombre en la casilla del número se busca en mis contactos', () => {
    expect(offersOf('Ana', 'whatsapp')).toEqual({ offers: [], lacks: null, name: true });
    expect(offersOf('  ', 'whatsapp')).toEqual({ offers: [], lacks: null, name: false });
  });
  it('el país y el correo salen de su gente; el mío va de último', () => {
    const d = { organizations: [{ id: 'norte', name: 'Norte', mailDomain: 'norte.pe', verifiedDomain: null }], people: [{ id: 'ana', orgId: 'norte' }, { id: 'eva', orgId: 'norte', phone: '+56 9 8765 4301' }, { id: 'yo', orgId: 'mia', phone: '+57 300 555 0100' }] } as unknown as BootstrapDTO;
    const book = { contacts: [{ id: '1', personId: 'eva', channel: 'mail', address: 'eva@norte.com.pe', label: 'work' }, { id: '2', personId: 'yo', channel: 'mail', address: 'otro@lejos.co', label: 'work' }] } as unknown as MailBookDTO;
    expect(likely(d, book, { id: 'ana', orgId: 'norte' }, ['+57 300 555 0100'])).toEqual({ codes: ['56', '51', '57'], domains: ['norte.pe', 'norte.com.pe'] });
    // Sin empresa no se le ponen los datos de nadie más.
    expect(likely(d, book, { id: 'ana', orgId: null }, [])).toEqual({ codes: [], domains: [] });
    // Quien no está en chaggu: lo suyo primero, y si su correo es personal no se le inventa empresa.
    expect(likely(d, book, { id: null, orgId: null, mails: ['luz@sur.example', 'luz@gmail.com'], phones: ['13055550101'] }, ['+57 300 555 0100'])).toEqual({ codes: ['1', '57'], domains: ['sur.example'] });
    expect(likely(d, book, { id: null, orgId: 'norte', phones: ['51987654301'] })).toMatchObject({ codes: ['51', '56'], domains: ['norte.pe', 'norte.com.pe'] });
  });
  it('lo guardado es de quien se dijo, esté o no en chaggu', () => {
    const saved = { personId: null, outside: 'm:luz@sur.example' };
    expect(isTheirs(saved, { id: null, outside: 'm:luz@sur.example' })).toBe(true); expect(isTheirs(saved, { id: null, outside: 'w:573005550101' })).toBe(false);
    expect(isTheirs(saved, { id: 'ana' })).toBe(false); expect(isTheirs({ personId: 'ana' }, { id: 'ana' })).toBe(true); expect(isTheirs({ personId: null }, { id: null })).toBe(false);
  });
});

describe('el número con que alguien firma', () => {
  const of = (raw: string[], codes: string[] = ['57'], have: string[] = []) => signPhones(raw, codes, have).map((x) => [x.text, x.offer?.address ?? null]);
  it('un celular se guarda de un toque, con su país; el que ya tiene no vuelve a salir', () => {
    expect(of(['300 555 0101', '+51 987 654 301'])).toEqual([['300 555 0101', '573005550101'], ['+51 987 654 301', '51987654301']]);
    expect(of(['300 555 0101', '+52 55 1234 5678'], ['57'], ['573005550101', '5215512345678'])).toEqual([]);
    expect(of(['300 555 0101', '(300) 555-0101'])).toHaveLength(1);
  });
  it('uno fijo, uno con extensión o uno que cabe en dos países solo se copia', () => {
    expect(of(['601 555 0000', '601 555 0000 ext. 12'])).toEqual([['601 555 0000', null], ['601 555 0000 ext. 12', null]]);
    expect(of(['987 654 301'], [])).toEqual([['987 654 301', null]]); expect(of(['987 654 301'], ['51', '56'])).toEqual([['987 654 301', null]]);
  });
});
