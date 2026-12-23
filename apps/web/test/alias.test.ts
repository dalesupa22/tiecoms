import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANON_USER_ID, type AnonAliasDTO, type BootstrapDTO, type ConversationDTO, type MessageDTO } from '@tiecoms/contracts';

const saved = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('document', { documentElement: {}, addEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, location: { pathname: '/', search: '', href: 'http://localhost/' }, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal('location', { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } });
  return saved;
});
const { setLang } = await import('../src/i18n.ts');
const ui = await import('../src/ui.tsx');
const { conversationText } = await import('../src/conversation-copy.ts');
beforeAll(() => setLang('es'));

// Escribir con un alias en un grupo (CH125): el nombre que se ve en cada parte y en qué grupos lo prendí.
const alias = (key: string, name: string, nameEn: string): AnonAliasDTO => ({ key, name, nameEn, emoji: '🐺', color: '#7c4d9e' });
const lobo = alias('a1', 'Lobo Lila', 'Lilac Wolf'), gallo = alias('a2', 'Gallo Rosa', 'Pink Rooster');
const d = {
  me: { id: 'danny' }, organizations: [], workspaces: [], conversations: [],
  people: [{ id: 'danny', name: 'Danny Suárez', kind: 'human', orgId: null }, { id: 'james', name: 'James Orozco', kind: 'human', orgId: null }, { id: ANON_USER_ID, name: 'Anónimo', kind: 'agent', orgId: null }],
} as unknown as BootstrapDTO;
const msg = (authorId: string, anon?: AnonAliasDTO) => ({ id: `m-${anon?.key ?? authorId}`, authorId, body: 'hola', createdAt: '2026-12-22T17:00:00Z', kind: 'text', ...(anon ? { anon } : {}) }) as unknown as MessageDTO;

describe('quién firma', () => {
  it('el alias completo y en el idioma de quien lee, nunca la cuenta que comparten', async () => {
    const m = msg(ANON_USER_ID, lobo);
    expect([ui.authorOf(d, m)!.name, ui.authorShort(d, m), ui.authorShort(d, msg('james'))]).toEqual(['Lobo Lila', 'Lobo Lila', 'James']);
    await setLang('en');
    expect(ui.authorShort(d, m)).toBe('Lilac Wolf');
    await setLang('es');
  });
  it('dos alias seguidos son dos personas; el mismo alias, una', () => {
    expect(ui.sameAuthor(msg(ANON_USER_ID, lobo), msg(ANON_USER_ID, gallo))).toBe(false);
    expect(ui.sameAuthor(msg(ANON_USER_ID, lobo), msg(ANON_USER_ID, { ...lobo }))).toBe(true);
    expect(ui.sameAuthor(msg('james'), msg('james'))).toBe(true);
  });
  it('al copiar la conversación también va el alias', () => {
    const text = conversationText(d, 'Dudas técnicas', [{ message: msg(ANON_USER_ID, lobo) }, { message: msg('james') }]);
    expect(text).toContain('Lobo Lila'); expect(text).toContain('James Orozco'); expect(text).not.toContain('Anónimo');
  });
  it('lo último del grupo en la lista dice el alias', () => {
    const c = { id: 'g', kind: 'group', memberIds: ['danny', 'james'], lastMessage: null, lastHumanPreview: { authorId: ANON_USER_ID, body: 'hola', anon: gallo } } as unknown as ConversationDTO;
    expect(JSON.stringify(ui.conversationPreview(d, c))).toContain('Gallo Rosa');
  });
  it('si borraron lo último y no tengo lo anterior, lo dice', () => {
    const c = (p: object) => ({ id: 'g', kind: 'group', memberIds: ['danny'], lastHumanPreview: null, lastMessagePreview: null, ...p }) as unknown as ConversationDTO;
    expect(ui.conversationPreview(d, c({ lastMessagePreview: '' }))).toBe('Mensaje eliminado');
    expect(ui.conversationPreview(d, c({}))).toBeNull();
  });
  it('la cara del autor es la de su alias', () => { expect(ui.authorOf(d, msg(ANON_USER_ID, gallo))!.alias).toBe(gallo); expect(ui.authorOf(d, msg('james'))!.alias).toBeUndefined(); });
  it('la cuenta «Anónimo» no es nadie a quien escribirle', () => expect(d.people.filter((p) => !ui.isNobody(p.id)).map((p) => p.id)).toEqual(['danny', 'james']));
});

describe('en qué grupos escribo en anónimo', () => {
  beforeEach(() => { vi.resetModules(); saved.clear(); });
  const load = () => import('../src/anon-mode.ts');
  it('sigue prendido al recargar y se apaga donde lo apago', async () => {
    const a = await load();
    a.anonModeOf('danny'); a.setWritesAnon('g1', true); a.setWritesAnon('g2', true); a.setWritesAnon('g2', false);
    vi.resetModules();
    const b = await load();
    b.anonModeOf('danny');
    expect([b.writesAnon('g1'), b.writesAnon('g2')]).toEqual([true, false]);
    b.setWritesAnon('g1', false);
    expect(saved.size).toBe(0);
  });
  it('otra cuenta en el mismo computador no lo hereda', async () => {
    const a = await load();
    a.anonModeOf('danny'); a.setWritesAnon('g1', true);
    a.anonModeOf('lorena');
    expect(a.writesAnon('g1')).toBe(false);
    a.anonModeOf('danny');
    expect(a.writesAnon('g1')).toBe(true);
  });
  it('lo que dejé a medias no se guarda en el dispositivo, y el alias tampoco', async () => {
    const a = await load();
    a.anonModeOf('danny'); a.setWritesAnon('g1', true); a.keepAnonDraft('g1', 'me da pena decirlo');
    expect(a.anonDraft('g1')).toBe('me da pena decirlo');
    expect([...saved.entries()]).toEqual([['chaggu:anon-mode:danny', '["g1"]']]);
    a.keepAnonDraft('g1', '');
    expect(a.anonDraft('g1')).toBe('');
  });
  it('algo raro guardado ahí no rompe nada ni prende el modo', async () => {
    saved.set('chaggu:anon-mode:danny', '{"g1":true}');
    const a = await load();
    a.anonModeOf('danny');
    expect(a.writesAnon('g1')).toBe(false);
  });
});
