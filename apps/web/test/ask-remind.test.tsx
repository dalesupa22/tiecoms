import { describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MessageDTO } from '@tiecoms/contracts';

// «Recordarles»: a quién nombra cuando faltan muchos, y qué dice de los que no caben (CH125).
const seen = vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} }); return { card: null as null | ((close: () => void) => unknown), body: null as unknown, state: { data: { me: { id: 'ana' }, people: [] as unknown[], organizations: [], conversations: [] as unknown[], workspaces: [] }, conversations: {} } }; });
const prefill = vi.hoisted(() => vi.fn());
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => seen.state, subscribe: () => () => {} }, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(seen.state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: (card: (close: () => void) => unknown) => { seen.card = card; } }));
vi.mock('../src/drafts.ts', () => ({ prefill }));
vi.mock('../src/ui.tsx', async (real) => ({ ...(await real<object>()), Avatar: () => null, Modal: ({ children }: { children: ReactNode }) => { seen.body = children; return <section>{children}</section>; } }));
vi.doMock('../src/screens/Info.tsx', () => ({ openPerson: vi.fn() }));

const { openAsk } = await import('../src/screens/SocialDialogs.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const people = Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `Persona ${i}`, orgId: 'o1', kind: 'human' }));
/** El diálogo de un mensaje mío que pide algo a `total` personas, de las que ya contestaron `done`. */
const draw = (total: number, done: number, kind = 'group') => {
  seen.state.data.people = people; seen.state.data.conversations = [{ id: 'c', kind, memberIds: ['ana', ...people.map((p) => p.id)] }];
  const list = people.slice(0, total).map((p, i) => ({ userId: p.id, seenAt: null, doneAt: i < done ? '2026-12-22T13:00:00Z' : null, how: i < done ? 'button' : null }));
  openAsk({ id: 'm', conversationId: 'c', authorId: 'ana', body: 'Mañana no hay servicio', createdAt: '2026-12-22T12:00:00Z', ask: { kind: 'receipt', total, done, declined: 0, seen: 0, withdrawnAt: null, people: list } } as unknown as MessageDTO);
  return renderToStaticMarkup(seen.card!(() => {}) as ReactElement);
};
/** Toca el botón que dice `label`. */
const tap = (label: string) => {
  const says = (n: ReactNode): string => (Array.isArray(n) ? n.map(says).join('') : isValidElement<{ children?: ReactNode }>(n) ? says(n.props.children) : typeof n === 'string' ? n : '');
  const find = (n: ReactNode): ReactElement<{ onClick: () => void }> | undefined => {
    if (Array.isArray(n)) { for (const x of n) { const hit = find(x); if (hit) return hit; } return undefined; }
    if (!isValidElement<{ children?: ReactNode }>(n)) return undefined;
    return n.type === 'button' && says(n) === label ? n as never : find(n.props.children);
  };
  find(seen.body as ReactNode)!.props.onClick();
};

describe('recordarles a quienes faltan', () => {
  it('nombra a cada uno de los que faltan, no solo a los primeros', () => {
    expect(draw(40, 10)).not.toContain('que es lo que cabe');
    tap(t('ask.remind'));
    const [chat, text, mentions] = prefill.mock.lastCall!;
    expect([chat, mentions.length, text.match(/@Persona/g).length]).toEqual(['c', 30, 30]);
    expect(mentions[0]).toEqual({ userId: 'p10', label: 'Persona 10' });
  });
  it('si no caben en un mensaje, nombra a 50 y dice cuántos quedan por fuera', () => {
    expect(draw(57, 0)).toContain('Las otras 7 no reciben el aviso');
    tap(t('ask.remind'));
    expect(prefill.mock.lastCall![2]).toHaveLength(50);
    expect(draw(51, 0)).toContain('La otra no recibe el aviso');
    expect(draw(50, 0)).not.toContain('no recibe');
  });
});
