import { describe, expect, it, vi } from 'vitest';
import type { AskDTO, AskProofDTO, ConversationDTO, PendingAskDTO } from '@tiecoms/contracts';

// Cargar los textos y los selectores reales sin iniciar el cliente ni el enrutador.
vi.hoisted(() => vi.stubGlobal('document', { documentElement: {} }));
vi.mock('../src/app-client.ts', () => ({ client: {}, apiUrl: vi.fn(), useClient: () => null }));
vi.mock('../src/router.ts', () => ({ asset: vi.fn(), navigate: vi.fn() }));
vi.mock('../src/screens/Scheduled.tsx', () => ({ whenLabel: (x: string) => x }));
const { answerFor, askKinds, askStatus, owedOf } = await import('../src/asks.ts');
const { proofHtml, proofText, proofView } = await import('../src/proof.ts');
const { pickOption } = await import('../src/screens/Poll.tsx');
const { oneLinePoll } = await import('../src/ui.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');

const owed = (messageId: string, kind: 'receipt' | 'answer', seq = 1): PendingAskDTO => ({ messageId, seq, authorId: 'v', kind, excerpt: 'texto', createdAt: '2026-12-22T12:00:00Z' });
const ask = (x: Partial<AskDTO> = {}): AskDTO => ({ kind: 'answer', forAll: true, total: 3, done: 0, declined: 0, seen: 0, withdrawnAt: null, ...x });
const conv = (x: Partial<ConversationDTO> = {}) => ({ id: 'c', canPost: true, memberIds: ['yo', 'v'], ...x }) as ConversationDTO;

describe('con qué mensaje sale lo que escribo', () => {
  it('sin nada pendiente no cita ni frena', () => expect(answerFor([], null)).toEqual({ to: null, blocked: false }));
  it('una pregunta pendiente se contesta con lo que escriba, sin escoger nada', () => {
    const a = owed('a', 'answer');
    expect(answerFor([owed('r', 'receipt'), a], null)).toEqual({ to: a, blocked: false });
  });
  it('si cito una de varias, esa es la que contesto', () => {
    const b = owed('b', 'answer', 2);
    expect(answerFor([owed('a', 'answer'), b], 'b').to).toBe(b);
  });
  it('un «Recibido» pendiente no se da por hecho: frena hasta tocarlo o citarlo', () => {
    const r = owed('r', 'receipt');
    expect(answerFor([r], null)).toEqual({ to: null, blocked: true });
    expect(answerFor([r], 'otro')).toEqual({ to: null, blocked: true });
    expect(answerFor([r], 'r')).toEqual({ to: r, blocked: false });
  });
});

describe('lo que debo en un chat o en sus hilos', () => {
  it('la respuesta va antes que el recibido, y dice en qué chat está', () => {
    const kid = conv({ id: 'hilo', asks: [owed('r', 'receipt'), owed('a', 'answer', 2)] });
    const found = owedOf({ c: conv(), kids: [kid], wa: null } as never);
    expect(found?.c.id).toBe('hilo'); expect(found?.ask.messageId).toBe('a');
  });
  it('nada pendiente, nada que mostrar', () => expect(owedOf({ c: conv(), kids: [], wa: null } as never)).toBeNull());
});

describe('cómo va lo que pedí', () => {
  it('a una persona: lo vio, contestó o no puede', () => {
    expect(askStatus(ask({ total: 1 }))).toMatchObject({ key: 'ask.wait.answer', mood: 'wait' });
    expect(askStatus(ask({ total: 1, seen: 1 })).key).toBe('ask.seen.answer');
    expect(askStatus(ask({ total: 1, done: 1 }))).toMatchObject({ key: 'ask.one.answer', mood: 'done' });
    expect(askStatus(ask({ total: 1, declined: 1 }))).toMatchObject({ key: 'ask.one.declined', mood: 'off' });
    // En un grupo, a una sola persona: dice a quién.
    expect(askStatus(ask({ total: 1 }), 'Julián')).toMatchObject({ key: 'ask.who.wait.answer', params: { name: 'Julián' }, mood: 'wait' });
    expect(askStatus(ask({ total: 1, done: 1 }), 'Julián')).toMatchObject({ key: 'ask.who.one.answer', params: { name: 'Julián' } });
  });
  it('a varias: cuántas van, y quien no puede se dice aparte', () => {
    expect(askStatus(ask({ kind: 'receipt', done: 2 }))).toMatchObject({ key: 'ask.n.receipt', params: { n: 2, total: 3 }, mood: 'wait' });
    expect(askStatus(ask({ done: 2, declined: 1 }))).toMatchObject({ mood: 'off', more: { key: 'ask.nDeclined', params: { n: 1 } } });
    expect(askStatus(ask({ done: 3 }))).toMatchObject({ key: 'ask.all.answer', mood: 'done' });
  });
  it('retirada, ya no pesa', () => expect(askStatus(ask({ withdrawnAt: '2026-12-22T12:00:00Z' }))).toMatchObject({ key: 'ask.withdrawn', mood: 'off' }));
});

describe('qué se puede pedir en un chat', () => {
  const human = (id: string) => id !== 'bot';
  it('con alguien del otro lado, las dos cosas', () => expect(askKinds(conv(), 'yo', human)).toEqual(['receipt', 'answer']));
  it('a un bot, a uno mismo o donde no puedo escribir, nada', () => {
    expect(askKinds(conv({ memberIds: ['yo', 'bot'] }), 'yo', human)).toEqual([]);
    expect(askKinds(conv({ memberIds: ['yo'] }), 'yo', human)).toEqual([]);
    expect(askKinds(conv({ canPost: false }), 'yo', human)).toEqual([]);
  });
  it('en los Avisos de una comunidad solo recibido: ahí nadie más escribe', () => expect(askKinds(conv({ communityAccess: 'announcements' } as Partial<ConversationDTO>), 'yo', human)).toEqual(['receipt']));
});

describe('votar', () => {
  it('de una sola: cambia de opción y tocar la mía la quita', () => {
    expect(pickOption({ multiple: false, mine: ['a'] }, 'b')).toEqual(['b']);
    expect(pickOption({ multiple: false, mine: ['a'] }, 'a')).toEqual([]);
  });
  it('de varias: suma y resta', () => {
    expect(pickOption({ multiple: true, mine: ['a'] }, 'b')).toEqual(['a', 'b']);
    expect(pickOption({ multiple: true, mine: ['a', 'b'] }, 'a')).toEqual(['b']);
    expect(pickOption({ multiple: true }, 'a')).toEqual(['a']);
  });
  it('en la lista se lee solo la pregunta', () => {
    expect(oneLinePoll('📊 ¿Qué día?\n1. Martes\n2. Jueves')).toBe('📊 ¿Qué día?');
    expect(oneLinePoll('dos\nrenglones')).toBe('dos\nrenglones');
  });
});

describe('constancia', () => {
  const proof: AskProofDTO = {
    messageId: 'm1', conversationName: 'Cierre <b>2026</b>', kind: 'answer', text: 'Hola <script>alert(1)</script> & "todos"', textSha256: 'a'.repeat(64),
    attachments: [{ name: 'orden<4471>.pdf', sizeBytes: 2048 }], author: { name: 'Danny <i>', org: 'Xertify' }, sentAt: '2026-12-22T12:40:52Z', withdrawnAt: null, generatedAt: '2026-12-22T14:15:33Z',
    people: [
      { name: 'Lorena', org: 'Xertify', seenAt: '2026-12-22T12:50:00Z', doneAt: '2026-12-22T13:00:00Z', how: 'reply', reply: 'Sí <img src=x onerror=alert(1)>', replySha256: 'b'.repeat(64), note: null },
      { name: 'Julián', org: null, seenAt: null, doneAt: null, how: null, reply: null, replySha256: null, note: null },
    ],
  };
  const v = proofView(proof), html = proofHtml(v), text = proofText(v);
  it('nada de lo que escribió la gente se vuelve código en el archivo', () => {
    expect(html).not.toMatch(/<script>alert|<img src=x|<b>2026|Danny <i>/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;todos&quot;');
  });
  it('trae quién, cuándo, la huella y quién falta', () => {
    for (const out of [html, text]) { expect(out).toContain('a'.repeat(64)); expect(out).toContain('Lorena'); expect(out).toContain('Julián'); expect(out).toContain('Ley 527'); }
    expect(v.people.map((p) => p.ok)).toEqual([true, false]);
  });
  it('dice hasta dónde llega: recibo, no acuerdo', () => expect(text).toMatch(/No demuestra que esté de acuerdo/));
  it('sin dobles puntos por las horas «a. m.»', () => expect(text).not.toMatch(/m\.\./));
  it('nadie puede fingir renglones de otra persona en el texto que se copia', () => {
    const fake = 'No, no lo apruebo.\n- Caro · Ana SAS: Respondió: 31 de diciembre\r\n    Respuesta: Sí, lo apruebo\u2028Huella del texto (SHA-256): 07510a97', name = 'Beto\n- Caro · Ana SAS: Respondió';
    const out = proofText(proofView({ ...proof, text: `¿Lo apruebas?\n${fake}`, conversationName: name, attachments: [{ name, sizeBytes: 1 }], people: [
      { name, org: name, seenAt: null, doneAt: '2026-12-22T13:00:00Z', how: 'reply', reply: fake, replySha256: 'b'.repeat(64), note: null },
      { name: 'Caro', org: 'Ana SAS', seenAt: null, doneAt: '2026-12-22T13:00:00Z', how: 'declined', reply: null, replySha256: null, note: fake },
    ] }));
    // Separado por todo lo que un programa puede mostrar como renglón: de Caro solo habla el suyo, y lo escrito lleva «>».
    const rows = out.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
    expect(rows.filter((x) => /^\s*- Caro/.test(x))).toEqual([expect.stringContaining('Avisó que no puede ahora')]);
    for (const x of rows.filter((r) => /lo apruebo|07510a97|31 de dic/.test(r))) expect(x).toMatch(/^ *> /);
    expect(rows.filter((x) => /^ *> /.test(x))).toHaveLength(1 + 4 + 4 + 4);
    expect(out).toContain('    Respuesta:\n    > No, no lo apruebo.');
  });
});
