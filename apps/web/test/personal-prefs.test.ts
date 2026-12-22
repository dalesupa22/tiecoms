import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ me: 'yo' as string | null, status: 'ready', answer: null as null | ((x: unknown) => void), sent: [] as unknown[], subs: [] as (() => void)[] }));
const saved = new Map<string, string>();
vi.stubGlobal('localStorage', {
  get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null,
  getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k),
});
vi.mock('../src/app-client.ts', () => ({
  useClient: () => null,
  client: {
    getState: () => ({ status: h.status, data: h.me ? { me: { id: h.me } } : null }), subscribe: (f: () => void) => { h.subs.push(f); return () => {}; },
    request: (_: string, x?: { method?: string; json?: unknown }) => (x?.method === 'PUT' ? (h.sent.push(x.json), Promise.resolve(x.json)) : new Promise((r) => { h.answer = r; })),
  },
}));
vi.mock('../src/theme.ts', () => ({ setAccentPreference: () => {}, setThemePreference: () => {} }));
vi.mock('../src/menu.tsx', () => ({ toast: () => {} }));
vi.mock('../src/i18n.ts', () => ({ errorText: String }));

const start = async () => { vi.resetModules(); h.subs = []; return import('../src/personal-prefs.ts'); };
const archived = (p: { conversations: Record<string, { archived?: boolean }> }) => Object.keys(p.conversations).filter((id) => p.conversations[id]!.archived);
beforeEach(() => { saved.clear(); h.me = 'yo'; h.status = 'ready'; h.answer = null; h.sent = []; });

describe('los archivados al abrir la app', () => {
  it('se saben desde el primer momento, antes de que responda el servidor', async () => {
    saved.set('chaggu:archived:yo', '["feria"]');
    const p = await start();
    expect(archived(p.personalPreferences())).toEqual(['feria']);
    const load = p.loadPersonalPreferences('yo');
    expect(h.answer).not.toBeNull();
    h.answer!({ sections: [], conversations: { feria: { archived: false }, viejo: { archived: true } } });
    await load;
    expect(archived(p.personalPreferences())).toEqual(['viejo']);
    expect(saved.get('chaggu:archived:yo')).toBe('["viejo"]');
  });
  it('no usa los de otra cuenta y los borra', async () => {
    saved.set('chaggu:archived:otra', '["feria"]');
    const p = await start();
    expect(archived(p.personalPreferences())).toEqual([]);
    expect(saved.size).toBe(0);
  });
  it('al cerrar sesión no queda nada', async () => {
    saved.set('chaggu:archived:yo', '["feria"]');
    const p = await start();
    p.personalPreferences();
    h.me = null; h.status = 'anonymous';
    h.subs.forEach((f) => f());
    expect(saved.size).toBe(0);
    expect(archived(p.personalPreferences())).toEqual([]);
  });
  it('un cambio parte de lo que tiene el servidor, nunca de lo recordado', async () => {
    saved.set('chaggu:archived:yo', '["feria"]');
    const p = await start();
    p.personalPreferences();
    const change = p.updatePersonalChat('dev', { font: 'serif' });
    await vi.waitFor(() => expect(h.answer).not.toBeNull());
    expect(h.sent).toEqual([]);
    h.answer!({ sections: [{ id: 's1', name: 'Clientes' }], conversations: { feria: { archived: true, font: 'mono' } } });
    await change;
    expect(h.sent).toEqual([{ sections: [{ id: 's1', name: 'Clientes' }], conversations: { feria: { archived: true, font: 'mono' }, dev: { font: 'serif' } } }]);
  });
});
