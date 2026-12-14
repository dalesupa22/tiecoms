import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { contactCard, contactParts, contactTargets, type MessageContact } from '../src/message-contacts.ts';
import { Formatted } from '../src/fmt.tsx';
import { RichText } from '../src/screens/RichText.tsx';

vi.mock('../src/i18n.ts', () => ({ locale: () => 'es' }));
vi.mock('../src/menu.tsx', () => ({ copyText: vi.fn(), toast: vi.fn() }));

const contacts = (s: string) => contactParts(s).filter((v): v is MessageContact => typeof v !== 'string');
const mail = 'ana+ventas@empresa.co';
const local = '300 123 4567';
const phone = '+573001234567';

describe('datos de contacto en mensajes', () => {
  it.each([
    [local, phone], ['300-123-4567', phone], ['300.123.4567', phone], ['3001234567', phone],
    ['+57 300 123 4567', phone], ['+57 (300) 123-4567', phone], ['(+57) 300 123 4567', phone],
    ['+57 300 123 4567', phone], ['57 3001234567', phone], ['573001234567', phone], ['0057 300 123 4567', phone],
    ['601 234 5678', '+576012345678'], ['(604) 123-4567', '+576041234567'],
    ['+1 (202) 555-0142', '+12025550142'], ['+34 612 34 56 78', '+34612345678'],
    ['0044 20 7946 0958', '+442079460958'], ['+52 55 1234 5678', '+525512345678'],
  ])('reconoce %s conservando el formato', (text, value) => {
    const parts = contactParts('Llama al ' + text + '.');
    expect(parts).toEqual(['Llama al ', { kind: 'phone', text, value }, '.']);
  });

  it('separa contactos consecutivos y paréntesis de la frase', () => {
    expect(contacts('(300 123 4567) o 3001234567 - 3012345678. 2 contactos').map(c => c.value)).toEqual([phone, phone, '+573012345678']);
  });
  it('conserva el texto original, las mayúsculas, los alias y los delimitadores', () => {
    const text = '🙂 <' + mail + '>, ' + phone + ' o Ana_Ventas_Latam@Soporte.Example.com.\nOtro: +1 (202) 555-0142.';
    expect(contacts(text).map(c => c.value)).toEqual([mail,phone,'Ana_Ventas_Latam@Soporte.Example.com','+12025550142']);
    expect(contactParts(text).map(p => typeof p === 'string' ? p : p.text).join('')).toBe(text);
  });

  it.each(['2026-12-14 15:00', '2026.12.14', '12/12/2026', '$ 3.000.000.000', 'COP 3001234567',
    '3001234567 COP', 'ID: 3001234567', 'Pedido #3001234567', 'NIT 3001234567-8', 'CC 3001234567', 'Factura 3001234567',
    '2f6bc921-3001234567-cd18', 'Archivo3001234567', '1234567890', '+571234567', '300 123\n4567',
    '1234567', '302 555', '+00 000 000 000', '+1234567890123456', '30012345678', '192.168.0.1',
    'bad..mail@site.co', 'a@-mail.com', 'a@b.c', '@gg', 'a@localhost', 'u@x.com@host.co',
    'www.example.com/3001234567', 'example.co/u@x.com', 'https://example.co/?m=3001234567',
    'https://app.chaggu.com/c/3001234567?m=2', 'ftp://a.es/ana@empresa.co', 'form=ana@empresa.co',
  ])('ignora %s', (s) => { expect(contacts(s)).toEqual([]); });

  it('no parte las direcciones ni crea acciones en código', () => {
    const body = 'Mi **Ana_Ventas_Sur@empresa.co**, _' + local + '_ y `' + mail + '`.\n```\n' + phone + '\n```';
    const html = renderToStaticMarkup(<RichText text={body} plain={(a, b) =>
      <Formatted text={body.slice(a,b)} plain={s => contactParts(s).map((c,i) => typeof c === 'string' ? c : <mark key={i}>{c.text}</mark>)} />} />);
    expect(html.match(/<mark>/g)).toHaveLength(2);
    expect(html).toContain('<strong><mark>Ana_Ventas_Sur@empresa.co</mark></strong>');
    expect(html).toContain('<mark>' + local + '</mark>');
    expect(html).toContain('<code>' + mail + '</code>');
  });

  it('genera destinos sin texto de chat ni parámetros de cabecera', () => {
    expect(contactTargets(contacts(local)[0]!)).toMatchObject({tel:'tel:'+phone, sms:'sms:'+phone, whatsapp:'https://wa.me/573001234567'});
    expect(contactTargets(contacts(mail)[0]!)).toMatchObject({mailto:'mailto:ana%2Bventas@empresa.co'});
    expect(contactTargets(contacts('ventas%0A@empresa.co')[0]!)).toMatchObject({mailto:'mailto:ventas%250A@empresa.co'});
  });

  it('crea una vCard sólo del dato seleccionado y protege los campos', () => {
    const [email, number] = contacts(mail + ' o ' + local);
    const card = contactCard(email!, 'Aleja; Pérez, Ángela\nTEL:999');
    expect(card).toContain('FN:Aleja\\; Pérez\\, Ángela TEL:999\r\n');
    expect(card).not.toContain('\r\nTEL:');
    expect(card).toContain('EMAIL;TYPE=INTERNET:' + mail + '\r\nEND:VCARD\r\n');
    expect(card).not.toContain(phone);
    expect(contactCard(number!, '')).toContain('TEL;TYPE=VOICE:' + phone + '\r\n');
    const long = contactCard(email!, '🌿'.repeat(60));
    expect(long.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
    expect(long.replace(/\r\n /g, '')).toContain('🌿'.repeat(60));
  });
  it('con entradas largas y marcadores incompletos no fragmenta el mensaje', () => {
    for (const s of ['3'.repeat(32000), 'a.'.repeat(15000)+'@example.co', '3-'.repeat(16000)]) {
      expect(contactParts(s)).toEqual([s]);
    }
  });
});
