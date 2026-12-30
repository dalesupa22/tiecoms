import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO, SharedMailDTO } from '@tiecoms/contracts';

/** La ventana de un correo que alguien llevó a un chat (docs/CORREO.md › Leer un correo): se lee entero y a la gente se la puede tocar. Todo inventado. */
const state = vi.hoisted(() => {
  const nothing = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' } };
  vi.stubGlobal('document', { documentElement: { dataset: {} }, addEventListener() {}, visibilityState: 'visible' }); vi.stubGlobal('window', nothing); for (const [k, v] of Object.entries(nothing)) vi.stubGlobal(k, v);
  return { data: null as unknown as BootstrapDTO, mails: {} as Record<string, SharedMailDTO>, conversations: {}, topics: {}, waRevision: 0 };
});
const card = vi.hoisted(() => ({ draw: null as null | ((close: () => void) => ReactNode) }));
vi.mock('../src/app-client.ts', async (real) => ({ ...(await real<object>()), client: { getSessionIdentity: () => 'yo', getState: () => state, subscribeWaPrivacy() {}, isWaChatVisible: () => true, mailFilePath: () => '/x', subscribe: () => () => {} }, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/minute-clock.ts', () => ({ useMinuteClock: () => 0 }));
vi.mock('../src/anon-mode.ts', async (real) => ({ ...(await real<object>()), useWritesAnon: () => false }));
vi.mock('../src/actions.tsx', async (real) => ({ ...(await real<object>()), openCard: (draw: (close: () => void) => ReactNode) => { card.draw = draw; } }));

const { put } = await import('../src/canales-base.ts');
const { MailMeta, mailWhen } = await import('../src/screens/MailHead.tsx');
const { openMailDrawer } = await import('../src/screens/Mail.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');

const p = (email: string, name: string | null = null) => ({ email, name });
const ana = p('ana@andina.pe', 'Ana Torres'), luz = p('luz@sur.example', 'Luz S.'), yo = p('Yo@Mia.example', 'Yo Mismo'), eva = p('eva@mia.example', 'Eva Paz'), robot = p('no-reply@andina.pe', 'Avisos');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Las personas del encabezado, en orden: «→» si se puede tocar. */
const people = (html: string) => html.split(/(?=<(?:button|span|div)[^>]*class="mail-(?:chip|from)")/).slice(1).map((x) => `${x.startsWith('<button') ? '→ ' : ''}${/class="ellipsis">([^<]*)</.exec(x)?.[1]}`);
const mail = (more: Partial<SharedMailDTO> = {}): SharedMailDTO => ({ id: 'e1', conversationId: 'c1', sharedBy: 'yo', provider: 'google', accountEmail: 'yo@mia.example', direction: 'in', from: ana, to: [yo], cc: [luz], subject: 'RE: Cobro de enero', snippet: 'Hola', body: 'Hola.\n\nQuedo atenta.', full: true,
  sentAt: '2026-01-05T15:00:00.000Z', attachments: [], messageId: 'm1', comment: null, status: 'pending', repliedAt: null, repliedBy: null, scheduledReply: null, issueId: null, commentCount: 0, lastComments: [], createdAt: '2026-01-05T16:00:00.000Z', webLink: 'https://correo.example/1', ...more }) as SharedMailDTO;
const open = (more: Partial<SharedMailDTO> = {}, mode?: 'read' | 'comments' | 'reply') => { state.mails = { e1: mail(more) }; openMailDrawer('e1', mode); return renderToStaticMarkup(<>{card.draw!(() => {})}</>); };
const LONG = Array.from({ length: 30 }, (_, i) => `Párrafo ${i + 1} con lo que quedó pendiente de la reunión.`).join('\n\n');

beforeEach(() => {
  card.draw = null; put({ book: { contacts: [{ id: '1', personId: 'luz', channel: 'mail', address: luz.email, label: 'work' }], chats: [], accounts: 1 }, threads: {} } as never);
  state.data = { me: { id: 'yo', name: 'Yo Mismo', email: 'yo@mia.example' }, organizations: [], conversations: [{ id: 'c1', name: 'Cobros', canPost: true, memberIds: ['yo', 'eva'] }], features: { mail: true, mailbox: true },
    people: [{ id: 'yo', name: 'Yo Mismo', kind: 'human' }, { id: 'luz', name: 'Luz Sáenz', kind: 'human' }, { id: 'eva', name: 'Eva Paz', kind: 'human' }] } as unknown as BootstrapDTO;
});

describe('el encabezado de un correo', () => {
  const head = (more: object = {}) => renderToStaticMarkup(<MailMeta from={ana} to={[yo, luz]} cc={[robot]} date={null} provider="google" {...more} />);
  it('cada persona se puede tocar, con el nombre que tiene en chaggu; ni lo mío ni un buzón automático', () => {
    expect(people(head())).toEqual(['→ Ana Torres', 'Tú', '→ Luz Sáenz', 'Avisos']);
    expect(head()).toContain('aria-label="Ver a Ana Torres"');
  });
  it('en el correo que llevó otra persona, su dirección es ella y no yo', () => {
    expect(people(head({ to: [p('buzon@mia.example', 'Ventas'), yo], cc: [], owner: { email: 'buzon@mia.example', id: 'eva' } }))).toEqual(['→ Ana Torres', '→ Eva Paz', 'Tú']);
  });
  it('si va a mucha gente salen los primeros y el resto queda a un toque', () => {
    const html = head({ to: [yo, ...Array.from({ length: 9 }, (_, i) => p(`p${i}@andina.pe`, `Persona ${i}`))], cc: [luz] });
    expect(people(html)).toHaveLength(5); expect(text(html)).toContain('Ver 7 más'); expect(text(html)).not.toContain('CC');
    // Por uno solo no vale la pena esconder nada.
    expect(text(head({ to: [yo, ana, luz], cc: [eva, robot] }))).not.toContain('Ver');
  });
  it('un WhatsApp no tiene direcciones: no se toca a nadie', () => expect(people(head({ provider: 'whatsapp', from: p('', 'Lorena'), to: [], cc: [] }))).toEqual(['Lorena']));
  it('el día, como uno lo diría', () => {
    const at = (days: number) => { const d = new Date(); d.setDate(d.getDate() - days); d.setHours(12, 0, 0, 0); return mailWhen(d.toISOString()); };
    expect(at(0)).toMatch(/^Hoy, 12:00/); expect(at(1)).toMatch(/^Ayer, 12:00/); expect(mailWhen('2020-03-04T17:00:00.000Z')).toContain('2020');
  });
});

describe('la ventana de un correo', () => {
  it('para leer sale entero, y abajo solo los botones: ni caja abierta ni teclado encima', () => {
    const html = open({ body: LONG });
    expect(html).not.toContain('is-clamped'); expect(html).toContain('Párrafo 30'); expect(html).not.toContain('<textarea');
    expect(text(html)).toMatch(/Responder a Ana Comentar al equipo$/); expect(text(html)).not.toContain('Nadie ha comentado');
    expect(html).toContain('<h2 class="mail-subject">Cobro de enero</h2>');
  });
  it('al responder también se lee entero; si se vino a los comentarios sale recortado, con cómo verlo completo', () => {
    expect(open({ body: LONG }, 'reply')).not.toContain('is-clamped'); expect(open({ body: LONG }, 'reply')).toContain('mail-reply-text');
    const html = open({ body: LONG }, 'comments'); expect(html).toContain('is-clamped'); expect(html).toContain('Ver el correo completo'); expect(html).toContain('<textarea');
    // Uno corto no se recorta: no habría con qué abrirlo.
    expect(open({}, 'comments')).not.toContain('is-clamped');
  });
  it('«Por responder» y «Abrir en Gmail» se tocan solo en el que traje yo; el de otra persona se comenta', () => {
    expect(open()).toMatch(/<button[^>]*class="mail-act is-due"/); expect(open()).toContain('aria-label="Abrir en Gmail"');
    const html = open({ sharedBy: 'eva', accountEmail: eva.email, webLink: null });
    expect(html).not.toContain('is-due'); expect(html).not.toContain('Abrir en Gmail'); expect(text(html)).toContain('Por responder'); expect(text(html)).toMatch(/Comentar al equipo$/); expect(text(html)).not.toContain('Responder a');
  });
  it('un WhatsApp no se responde desde aquí', () => expect(text(open({ provider: 'whatsapp', accountEmail: null, from: p('', 'Lorena'), to: [], cc: [], subject: 'Soporte' }))).not.toContain('Responder a'));
  it('su tarea se abre desde el encabezado, o se crea ahí', () => {
    expect(open({ issueId: 't1' })).toMatch(/<button[^>]*class="mail-act"[^>]*>.*?Ver tarea/); expect(text(open())).toContain('Crear tarea');
    state.data.conversations[0]!.canPost = false; expect(text(open())).not.toMatch(/Crear tarea|Comentar al equipo|Responder a/);
  });
  it('en una ventana baja nada se aplasta: baja todo junto', () => {
    const css = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    expect(css('screens/MailReader.css')).toContain('.mail-drawer-b > * { flex-shrink: 0; }'); expect(css('screens/MailReader.css')).toContain('.mail-drawer .mail-body:not(.is-clamped) { max-height: none; overflow: visible; }');
    expect(css('styles.css')).toMatch(/\.mail-body \{ flex-shrink: 0;/);
  });
});
