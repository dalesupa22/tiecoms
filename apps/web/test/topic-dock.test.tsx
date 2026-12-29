import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConversationDTO, TopicDTO } from '@tiecoms/contracts';

/** La fila de temas (CH140): que se sepa qué es «Todo», qué es «General» y en cuál estás, sin tener que tocar nada. Todo inventado. */
const state = vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {}, addEventListener() {} }); return { data: { me: { id: 'yo' }, people: [{ id: 'ana', name: 'Ana Torres' }] }, topics: {} }; });
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => state }, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/menu.tsx', () => ({ menuProps: () => ({}), openMenuAt: vi.fn(), toast: vi.fn() }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn() }));
vi.mock('../src/asking.tsx', () => ({ askYes: vi.fn() }));
vi.mock('../src/ui.tsx', () => ({ Modal: () => null, personById: () => ({ name: 'Ana Torres' }) }));
vi.mock('../src/screens/AnonMode.tsx', () => ({ NamedHere: () => null }));

const { AddTopic, TOPIC_ALL, TopicDock, TopicEmpty } = await import('../src/screens/Topics.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const topic = (id: string, name: string, position: number, archivedAt: string | null = null) => ({ id, name, icon: '📄', color: 'blue', position, archivedAt, createdBy: 'ana', conversationId: 'g' }) as unknown as TopicDTO;
const list = [topic('c', 'Contrato', 0), topic('f', 'Firmas', 1), topic('v', 'Viaje', 2), topic('x', 'Viejo', 3, '2026-01-01T00:00:00Z')];
const draw = (filter: string | null, unread: Record<string, number> = {}, topics = list, canPost = true) => {
  const html = renderToStaticMarkup(<TopicDock conv={{ id: 'g', canPost } as ConversationDTO} list={topics} filter={filter} onFilter={() => {}} counts={{}} unread={unread} />);
  const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>.*?<\/button>/g)].map(([x]) => ({ text: x.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), on: x.includes('aria-selected="true"'), title: /title="([^"]*)"/.exec(x)?.[1] ?? '', isNew: x.includes('has-new') }));
  return { html, tabs, names: tabs.map((x) => x.text), on: tabs.filter((x) => x.on).map((x) => x.text) };
};

describe('la fila de temas', () => {
  it('«Todo» y «General» van de primeros y con su nombre, no solo con un dibujo', () => {
    expect(draw(null).names).toEqual(['Todo', '💬 General', '📄 Contrato', '📄 Firmas', '📄 Viaje']);
    // También cuando no son el escogido: antes, sin espacio, quedaban en un ícono que nadie entendía.
    expect(draw('f').names.slice(0, 2)).toEqual(['Todo', '💬 General']);
  });
  it('cada uno dice qué es al pasar por encima', () => {
    const [all, general] = draw(null).tabs;
    expect([all!.title, general!.title]).toEqual([t('topic.allHint'), t('topic.generalHint')]);
    expect(all!.title).not.toBe(general!.title);
  });
  it('siempre hay uno escogido, y solo uno', () => {
    expect([draw(null).on, draw(TOPIC_ALL).on, draw('f').on]).toEqual([['💬 General'], ['Todo'], ['📄 Firmas']]);
  });
  it('lo que tiene algo sin leer va adelante, con su número; «General» no se mueve pero también lo dice', () => {
    const { names, tabs } = draw(TOPIC_ALL, { '': 2, v: 3 });
    expect(names).toEqual(['Todo', '💬 General 2', '📄 Viaje 3', '📄 Contrato', '📄 Firmas']);
    expect(tabs.filter((x) => x.isNew).map((x) => x.text)).toEqual(['💬 General 2', '📄 Viaje 3']);
  });
  it('al leerlo no se va de su puesto mientras se siga en él', () => {
    // Se dibuja una sola vez (sin navegador no hay memoria entre dibujos): el tema abierto con algo sin leer va adelante.
    expect(draw('v', { v: 1, f: 1 }).names.slice(2)).toEqual(['📄 Firmas 1', '📄 Viaje 1', '📄 Contrato']);
  });
  it('sin temas activos, «General» y «Todo» serían lo mismo: queda uno', () => {
    expect(draw(null, {}, [list[3]!]).names).toEqual(['💬 Todo']);
    expect(draw(null, {}, [], false).html).toBe('');
  });
  it('«＋ Tema» va siempre al final y fuera de lo que se corre: con muchos temas quedaba escondido', () => {
    const add = renderToStaticMarkup(<AddTopic conv={{ id: 'g', canPost: true } as ConversationDTO} list={list} onAdd={() => {}} />);
    expect([add.includes(t('topic.add')), add.includes(`aria-label="${t('topic.newTitle')}"`)]).toEqual([true, true]);
    for (const topics of [list, [list[3]!]]) expect(draw(null, {}, topics).html.endsWith(`</div>${add}</div>`)).toBe(true);
  });
  it('quien no puede escribir no ve «＋ Tema», y los archivados se siguen encontrando', () => {
    expect(draw(null, {}, list, false).html).not.toContain('topic-add');
    expect(draw(null).html).toContain(t('topic.archivedN', { n: 1 }));
  });
  it('en inglés también llevan su nombre', async () => {
    await setLang('en');
    expect(draw(null).names.slice(0, 2)).toEqual(['All', '💬 General']);
    await setLang('es');
  });
});

describe('un tema sin nada que mostrar', () => {
  const empty = (more: object) => renderToStaticMarkup(<TopicEmpty name="Firmas" general={false} looking={false} onSeeAll={() => {}} {...more} />);
  it('mientras busca más atrás lo dice, en vez de asegurar que no hay mensajes', () => {
    expect(empty({ looking: true, onLookBack: () => {} })).toContain(t('topic.looking'));
    expect(empty({ looking: true })).not.toContain('<button');
  });
  it('si queda historia por ver no dice que esté vacío: deja buscar más atrás o ver todo el chat', () => {
    const html = empty({ onLookBack: () => {} });
    expect([t('topic.noneLately', { name: 'Firmas' }), t('topic.lookBack'), t('topic.seeWhole')].every((x) => html.includes(x))).toBe(true);
    expect(html).not.toContain(t('topic.empty', { name: 'Firmas' }));
  });
  it('vacío de verdad: un tema invita a escribir y «General» explica qué queda ahí', () => {
    expect(empty({})).toContain(t('topic.empty', { name: 'Firmas' }));
    expect(empty({ general: true, name: 'General' })).toContain(t('topic.generalEmpty'));
  });
});
