import { describe, expect, it } from 'vitest';
import type { CommunityCompanyDTO, OrgProfileDTO } from '@tiecoms/contracts';
import { addLinks, addOffers, findFirms, gapsOf, isSite, lacking, mergeForm, ORG_SIZES, paperDays, paperOld, sellerOf, showInput, showOf, showPatch, sizeText, webUrl } from '../src/showcase.ts';

const offer = (name: string, desc = '', more = {}) => ({ icon: '✨', name, desc, ...more });
const firm = (name: string, more: Partial<CommunityCompanyDTO> = {}) => ({ id: name, name, people: 1, tagline: null, industry: null, city: null, offers: [], ...more }) as unknown as CommunityCompanyDTO;

describe('la vitrina', () => {
  it('se guarda con las fotos por su id, y no guarda lo que quedó sin nombre ni enlaces vacíos o repetidos', () => {
    const pic = { id: 'f1', url: '/api/v1/avatars/f1' };
    expect(showInput({ ...showOf(null), website: ' empresa.com ', cover: pic, links: ['', 'x.com/a', ' x.com/a '], gallery: [{ ...pic, caption: '  ' }], offers: [offer('  '), offer(' Diplomas ', ' Con QR ', { url: '', photo: pic })] })).toEqual({
      cover: 'f1', website: 'empresa.com', links: ['x.com/a'], gallery: [{ id: 'f1', caption: null }], offers: [{ icon: '✨', name: 'Diplomas', desc: 'Con QR', tag: null, url: null, photoId: 'f1' }],
    });
    expect(showInput(showOf(null))).toEqual({ cover: null, website: null, links: [], gallery: [], offers: [] });
  });

  it('dice qué le falta al perfil, de lo que más ayuda a lo que menos', () => {
    const p = { cover: null, logoUrl: null, tagline: 'x', description: null, website: null, offers: [], contacts: [], documents: [] } as unknown as OrgProfileDTO;
    expect(gapsOf(p)).toEqual(['cover', 'logo', 'about', 'website', 'offers', 'contacts', 'papers']);
    expect(gapsOf({ ...p, description: 'y', website: 'https://a.co', offers: [offer('A')] } as OrgProfileDTO)).toEqual(['cover', 'logo', 'contacts', 'papers']);
  });

  it('una cámara de comercio de más de 30 días se avisa; los demás papeles no vencen', () => {
    const now = new Date(2026, 11, 22, 0, 30);
    expect([paperDays({ issuedOn: '2026-12-22' }, now), paperDays({ issuedOn: '2026-12-21' }, now), paperDays({ issuedOn: null }, now), paperDays({ issuedOn: '2027-01-02' }, now)]).toEqual([0, 1, null, 0]);
    expect([paperOld({ kind: 'existence', issuedOn: '2026-11-22' }, now), paperOld({ kind: 'existence', issuedOn: '2026-11-21' }, now), paperOld({ kind: 'rut', issuedOn: '2020-01-01' }, now)]).toEqual([false, true, false]);
  });

  it('«Me interesa» le llega a quien atiende ventas, o al primero si nadie lo dice', () => {
    const c = (topic: string) => ({ userId: topic, name: topic, avatarUrl: null, title: null, topic });
    expect(sellerOf([c('Pagos'), c('Atención a Clientes')])?.topic).toBe('Atención a Clientes');
    expect(sellerOf([c('Pagos'), c('Soporte')])?.topic).toBe('Pagos'); expect(sellerOf([])).toBeNull(); expect(sellerOf()).toBeNull();
  });

  it('solo abre direcciones de internet', () => {
    expect(['empresa.com', 'http://a.co/x', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.co', ''].map(webUrl)).toEqual(['https://empresa.com/', 'http://a.co/x', null, null, null, null]);
  });

  it('el tamaño se guarda en español y se lee en el idioma de cada quien', () => {
    expect(ORG_SIZES.map((x) => sizeText(x, 'en-US'))).toEqual(['1–10 people', '11–50 people', '51–200 people', '201–1,000 people', 'Over 1,000 people']);
    expect(ORG_SIZES.map((x) => sizeText(x, 'es-CO'))).toEqual([...ORG_SIZES]); expect(sizeText('Unas 300', 'en')).toBe('Unas 300');
  });

  it('el directorio encuentra por lo que ofrecen, sin tildes, y pone primero a quien lo ofrece', () => {
    const all = [firm('Zeta', { offers: [offer('Impresión de diplomas', 'En papel de seguridad'), offer('Sellos')] }), firm('Impresión Andina'), firm('Beta', { city: 'Medellín', industry: 'Eventos' })];
    expect(findFirms(all, '').map((x) => x.company.name)).toEqual(['Beta', 'Impresión Andina', 'Zeta']);
    expect(findFirms(all, 'impresion').map((x) => [x.company.name, x.hits.map((o) => o.name)])).toEqual([['Zeta', ['Impresión de diplomas']], ['Impresión Andina', []]]);
    expect(findFirms(all, 'papel seguridad').map((x) => x.company.name)).toEqual(['Zeta']);
    expect(findFirms(all, 'medellin eventos').map((x) => x.company.name)).toEqual(['Beta']); expect(findFirms(all, 'catering')).toEqual([]);
  });
});

describe('guardar sin borrar lo de otra persona', () => {
  const person = (userId: string, name: string, topic: string) => ({ userId, name, topic, avatarUrl: null, title: null });
  const base = { ...showOf({ website: 'acme.co', links: ['x.com/acme'], offers: [offer('Títulos', 'digitales'), offer('Soporte')] }), name: 'Acme', contacts: [person('ana', 'Ana', 'Ventas')] };
  it('solo viaja lo que cambió', () => {
    expect(showPatch(base, base)).toEqual({});
    expect(showPatch({ ...base, website: 'nuevo.co' }, base)).toEqual({ website: 'nuevo.co' });
    // Una tarjeta vacía no es un cambio.
    expect(showPatch({ ...base, offers: [...base.offers, offer('')] }, base)).toEqual({});
  });
  it('lo que no toqué queda como lo dejó la otra persona', () => {
    expect(mergeForm(base, { ...base, name: 'Acme S.A.S.' }, { ...base, website: 'otro.co' })).toMatchObject({ name: 'Acme S.A.S.', website: 'otro.co' });
    // Las dos cambiamos lo mismo: gana quien guarda de último.
    expect(mergeForm(base, { ...base, name: 'Mía' }, { ...base, name: 'Suya' }).name).toBe('Mía');
  });
  it('en las listas se mira cosa por cosa', () => {
    const mine = { ...base, offers: [offer('Títulos', 'con firma'), base.offers[1]!] }, theirs = { ...base, offers: [...base.offers, offer('Recién agregada')] };
    expect(mergeForm(base, mine, theirs).offers.map((o) => [o.name, o.desc])).toEqual([['Títulos', 'con firma'], ['Soporte', ''], ['Recién agregada', '']]);
    // Quité una y la otra persona corrigió la otra: se cumplen las dos cosas.
    expect(mergeForm(base, { ...base, offers: [base.offers[0]!] }, { ...base, offers: [offer('Títulos', 'nuevos'), base.offers[1]!] }).offers.map((o) => o.desc)).toEqual(['nuevos']);
    expect(mergeForm(base, { ...base, contacts: [] }, { ...base, contacts: [...base.contacts, person('luis', 'Luis', 'Pagos')] }).contacts.map((c) => c.userId)).toEqual(['luis']);
  });
  it('lo que trae la página se suma sin pisar lo escrito', () => {
    expect(addOffers([offer('Titulos', 'lo mío'), offer('')], [offer('Títulos', 'lo de la página'), offer('Otra')]).map((o) => [o.name, o.desc])).toEqual([['Titulos', 'lo mío'], ['Otra', '']]);
    expect(addLinks(['a.co', ' '], ['b.co', 'a.co'])).toEqual(['a.co', 'b.co']);
  });
  it('dice qué falta antes de guardar, y dónde', () => {
    expect(lacking(base)).toBeNull();
    expect(lacking({ ...base, website: 'acme' })).toEqual({ why: 'address', field: 'website', i: 0, text: 'acme' });
    expect(lacking({ ...base, links: ['x.com/a', 'no es un enlace'] })).toMatchObject({ why: 'address', field: 'links', i: 1 });
    expect(lacking({ ...base, offers: [offer('Títulos'), offer('', 'sin nombre')] })).toMatchObject({ why: 'name', field: 'offers', i: 1 });
    expect(lacking({ ...base, contacts: [person('ana', 'Ana', ' ')] })).toMatchObject({ why: 'topic', field: 'contacts', text: 'Ana' });
    expect(['acme.co', 'https://acme.co/a?b=1', 'wa.me/573001234567'].every(isSite)).toBe(true);
    expect(['acme', 'http://ana:clave@acme.co', 'mailto:ana@acme.co', 'javascript:alert(1)'].some(isSite)).toBe(false);
  });
});
