import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { OrderDTO, StoreItemDTO, StorePersonDTO } from '@tiecoms/contracts';

vi.hoisted(() => vi.stubGlobal('document', { documentElement: {} }));
const { errorText, setLang, t } = await import('../src/i18n.ts');
const { codeText, eventWhen, fileName, googleOf, icsOf, moneyInput, parseMoney, peopleCsv, receiptHtml, receiptOf, returnsText, soldWord, stageOf, stageText, stageTone } = await import('../src/store.ts');
beforeAll(() => setLang('es'));

// La tienda de una comunidad (CH125): plata, comprobantes y listas que no dependen del servidor.
const order = (x: Partial<OrderDTO> = {}) => ({ number: 14, itemName: 'Encuentro anual', qty: 1, unitPrice: 18_000_000, total: 18_000_000, currency: 'COP', status: 'paid', payWith: 'test', paidAt: '2026-12-22T15:00:00Z', sentAt: null, expiresAt: null, arrived: 0, checkedInAt: null, code: '7KQP3XZA', org: 'Los Andes', userId: 'u1', invoice: null, note: null, ...x }) as unknown as OrderDTO;

describe('lo que se escribe en la casilla del precio', () => {
  it('entiende puntos de miles, pesos y centavos', () => {
    expect(['150.000', '$ 1.250.000', '25.50', '25,5', '1,250.75', '90000', '0'].map(parseMoney)).toEqual([15_000_000, 125_000_000, 2550, 2550, 125_075, 9_000_000, 0]);
  });
  it('sin números no inventa un precio', () => expect(['', 'gratis', '$'].map(parseMoney)).toEqual([null, null, null]));
  it('lo que muestra es lo que vuelve a leer', () => {
    for (const n of [0, 63_000_000, 9_000_000, 125_000_000]) expect(parseMoney(moneyInput(n, 'COP'))).toBe(n);
    for (const n of [2550, 100, 199_999]) expect(parseMoney(moneyInput(n, 'USD'))).toBe(n);
  });
});

describe('palabras y fechas', () => {
  const sold = (kind: StoreItemDTO['kind'], n: number, price = 100) => soldWord({ kind, price, stats: { sold: n } as StoreItemDTO['stats'] });
  it('una persona pagó, dos pagaron; a lo gratis se inscriben', () => expect([sold('fee', 1), sold('fee', 2), sold('ticket', 1), sold('ticket', 1, 0), sold('product', 3)]).toEqual(['pagó', 'pagaron', 'vendido', 'inscrito', 'vendidos']));
  it('una hora al final de la frase no deja dos puntos seguidos', () => {
    expect(t('st.held', { when: '22 de diciembre a las 1:30 p. m.' })).toMatch(/1:30 p\. m\.$/);
    expect(t('st.held', { when: 'el viernes' })).toMatch(/el viernes\.$/);
  });
  it('si no deja comprar, dice por qué en los dos idiomas', async () => {
    const no = (reason: string, message: string) => errorText({ code: 'conflict', message, details: { reason } });
    expect(no('sold_out', 'Solo quedan 2')).toBe('Solo quedan 2');
    await setLang('en');
    try { expect([no('sold_out', 'Solo quedan 2'), no('need_fee', 'x'), no('has_sales', 'x'), no('otra', 'x')]).toEqual([t('err.why.sold_out'), t('err.why.need_fee'), t('err.why.has_sales'), t('err.conflict')]); }
    finally { await setLang('es'); }
  });
  it('el código se lee de a cuatro', () => expect([codeText('7KQP3XZA'), codeText('ABC')]).toEqual(['7KQP 3XZA', 'ABC']));
  it('el mismo día no se repite; de un día para otro, sí', () => {
    const at = (h: number, day = 8) => new Date(2027, 0, day, h).toISOString();
    expect(eventWhen(at(18), at(21)).match(/enero/g)).toHaveLength(1);
    expect(eventWhen(at(18), at(2, 9)).match(/enero/g)).toHaveLength(2);
  });
});

describe('en qué va una compra', () => {
  const said = { status: 'pending', payWith: 'manual', paidAt: null, code: null } as const;
  it('decir «Ya pagué» la pasa de «te toca» a «en camino»', () => {
    const all = [order(said), order({ ...said, sentAt: '2026-12-22T16:00:00Z' }), order({ ...said, status: 'expired' }), order(), order({ status: 'refunded' })].map(stageOf);
    expect(all).toEqual(['due', 'sent', 'expired', 'paid', 'refunded']);
    expect(all.map(stageTone)).toEqual(['is-due', '', '', 'is-ok', '']);
    expect([stageText('due'), stageText('due', true), stageText('sent')]).toEqual(['Por pagar', 'Sin pagar', 'Por confirmar']);
  });
  it('solo se llama comprobante si hubo pago, y cada caso dice qué sigue', () => {
    const at = (x: Partial<OrderDTO>) => receiptOf(order({ payWith: 'manual', ...x }), { community: 'Red', buyer: 'J' });
    expect([at({}).title, at(said).title, at({ status: 'refunded' }).title]).toEqual(['Comprobante #14', 'Compra #14', 'Comprobante #14']);
    const notes = [at({}), at(said), at({ ...said, sentAt: '2026-12-22T16:00:00Z' }), at({ ...said, status: 'cancelled' }), at({ status: 'refunded' })].map((r) => r.note);
    expect(new Set(notes).size).toBe(5);
    expect(notes[1]).not.toContain('pagada. No es una factura');
    expect(notes[3]).toBe(at({ ...said, status: 'expired' }).note);
  });
  it('en inglés también dice el nombre que trae el servidor', async () => {
    await setLang('en');
    try { expect(errorText({ code: 'conflict', message: 'x', details: { reason: 'other_event', name: 'Cena' } })).toContain('Cena'); }
    finally { await setLang('es'); }
  });
});

describe('comprobante', () => {
  it('dice qué, quién, cuánto y con qué se pagó; en prueba, que no se cobró', () => {
    const r = receiptOf(order(), { community: 'Red de Registro', buyer: 'James Orozco' });
    const value = (label: string) => r.lines.find((l) => l.label === label)?.value;
    expect(value('Comprador') ?? r.lines.map((l) => l.value).join('|')).toContain('James Orozco');
    expect(r.lines.some((l) => l.value === '7KQP 3XZA')).toBe(true);
    expect(r.note).not.toBe(receiptOf(order({ payWith: 'manual' }), { community: 'Red', buyer: 'J' }).note);
  });
  it('dice quién vendió y a quién reclamarle; en lo que no costó, no', () => {
    const seller = { name: 'Gremio', taxId: '900.000.000-0', address: 'Calle 1 # 2-3', phone: '601 000 0000', email: 'g@ejemplo.com', returns: '' };
    const all = (o: OrderDTO) => receiptOf(o, { community: 'Red', buyer: 'J' }).lines.map((l) => l.value).join('|');
    expect(all(order({ seller }))).toContain('Gremio · 900.000.000-0');
    expect(all(order({ seller }))).toContain('601 000 0000 · g@ejemplo.com · Calle 1 # 2-3');
    expect(all(order({ seller: null }))).not.toContain('Gremio');
    // Sin condiciones propias sale lo de la ley, que solo aplica en Colombia.
    expect(returnsText(seller, 'COP')).toContain('Ley 1480');
    expect(returnsText(seller, 'USD')).not.toContain('Ley 1480');
    expect(returnsText({ ...seller, returns: 'Cambios en 30 días' }, 'COP')).toBe('Cambios en 30 días');
  });
  it('un nombre con etiquetas no se vuelve página', () => {
    const html = receiptHtml(receiptOf(order({ itemName: '<img src=x onerror=alert(1)>' }), { community: '<b>Red</b>', buyer: 'J' }));
    expect(html).not.toContain('<img'); expect(html).not.toContain('<b>Red');
  });
});

describe('lista para contabilidad', () => {
  const people = [{ name: 'J', org: 'Los Andes', order: order({ note: '=HYPERLINK("http://x")' }) }, { name: 'Kiggu; S.A.S.', org: null, order: null }] as unknown as StorePersonDTO[];
  it('abre en columnas en español, y nada se ejecuta como fórmula', () => {
    const csv = peopleCsv({ currency: 'COP' }, people, () => 'James "Jimmy" Orozco'), [head, a, b] = csv.split('\r\n');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(head!.split(';').length).toBe(15);
    expect(a).toContain('"James ""Jimmy"" Orozco"'); expect(a).toContain('180000'); expect(a).toContain("'=HYPERLINK");
    expect(b).toContain('"Kiggu; S.A.S."');
  });
  it('dos colegas que pagaron la misma cuota salen las dos, y a quien cubre otra cuota no se le cobra', () => {
    const list = [{ name: 'Los Andes', org: 'Los Andes', order: order({ qty: 3, arrived: 2, checkedInAt: new Date(2026, 11, 22, 19).toISOString() }), others: [order({ number: 15, status: 'pending', sentAt: '2026-12-22T16:00:00Z', payWith: 'manual', paidAt: null })] }, { name: 'Rosario', org: 'Rosario', order: null, covered: true }] as unknown as StorePersonDTO[];
    const rows = peopleCsv({ currency: 'COP' }, list, () => 'J').trim().split('\r\n').slice(1).map((r) => r.split(';'));
    expect(rows.map((r) => [r[2], r[3], r[9]])).toEqual([['Pagado', '14', '2 de 3 · 2026-12-22 19:00'], ['Por confirmar (repetida)', '15', ''], ['Al día con otra', '', '']]);
  });
  it('un pago de la noche lleva la fecha de ese día aquí, no la de Londres', () => {
    const late = new Date(2026, 11, 22, 23, 30), day = '2026-12-22';
    const csv = peopleCsv({ currency: 'COP' }, [{ name: 'J', org: null, order: order({ paidAt: late.toISOString(), checkedInAt: late.toISOString() }) }] as unknown as StorePersonDTO[], () => 'J');
    expect(csv).toContain(`;${day};`); expect(csv).toContain(`;${day} 23:30;`);
  });
});

describe('al calendario', () => {
  const x = { id: 'i1', name: 'Encuentro, anual', startsAt: '2027-01-28T13:00:00Z', endsAt: null, place: 'Cra 7; Bogotá', url: 'https://app.chaggu.com/comunidad/c/tienda/i1' };
  it('escapa comas y puntos y coma, y sin hora de cierre dura dos horas', () => {
    const ics = icsOf(x);
    expect(ics).toContain('SUMMARY:Encuentro\\, anual'); expect(ics).toContain('LOCATION:Cra 7\\; Bogotá');
    expect(ics).toContain('DTSTART:20270128T130000Z'); expect(ics).toContain('DTEND:20270128T150000Z');
    expect(googleOf(x)).toContain('20270128T130000Z%2F20270128T150000Z');
  });
  it('el nombre del archivo no trae signos', () => expect([fileName('Encuentro: anual / 2027'), fileName('¿?')]).toEqual(['encuentro-anual-2027', 'chaggu']));
});
