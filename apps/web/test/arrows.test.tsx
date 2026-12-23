import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkspaceDTO } from '@tiecoms/contracts';

// Grupos de opciones y pestañas con el teclado, y colores con nombre para quien no los ve (CH125).
const ws = { id: 'w1', name: 'Gremio', owningOrgId: 'o1', memberIds: ['ana'], canManage: true, community: { description: '', joinPolicy: 'invite', membersCreate: false, icon: null, color: '#C2410C', photoUrl: null } } as unknown as WorkspaceDTO;
const state = vi.hoisted(() => { vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} }); return { data: { me: { id: 'ana', primaryOrgId: 'o1' }, people: [], organizations: [], conversations: [], workspaces: [] as unknown[] }, communities: {} }; });
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => state }, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p, useRoute: () => '/' }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: vi.fn() }));
vi.mock('../src/ui.tsx', () => ({ Avatar: () => null, Modal: ({ children }: { children: unknown }) => <section>{children as never}</section>, orgById: () => null, personById: () => null }));
for (const x of ['Info', 'InboxList', 'PhotoCrop', 'Reactions', 'CommunityBits']) vi.doMock(`../src/screens/${x}.tsx`, () => ({ Count: () => null, PhotoCropDialog: () => null, communityPath: () => '/', openChatInfo: vi.fn(), openEmojiPicker: vi.fn(), openPerson: vi.fn(), pickImage: vi.fn() }));

const { arrows, keepFocus, tabStop } = await import('../src/arrows.ts');
const { Radios } = await import('../src/screens/CommunityUi.tsx');
const { SettingsDialog } = await import('../src/screens/CommunityForms.tsx');
const { COMMUNITY_COLORS } = await import('../src/companies-ui.tsx');
const { setLang } = await import('../src/i18n.ts');
await setLang('es');

/** A cuál se corrió la tira para que se viera entera. */
const shown = vi.fn();
/** Un grupo de botones de mentira: qué pasa al pulsar `key` parado en `from`. */
const group = (role: 'radio' | 'tab', n: number, off: number[] = []) => (key: string, from: number, pick = true, mods: object = {}) => {
  const log: string[] = [], all = Array.from({ length: n }, (_, i) => ({ disabled: off.includes(i), getAttribute: () => role, focus: () => log.push(`foco ${i}`), click: () => log.push(`escoge ${i}`), scrollIntoView: (how: object) => shown(i, how) }));
  arrows({ key, ...mods, target: { closest: () => all[from] }, currentTarget: { querySelectorAll: () => all }, preventDefault: () => log.push('lo atiende') } as never, pick);
  return log;
};

describe('las flechas en un grupo de opciones', () => {
  const press = group('radio', 4);
  it('pasan a la de al lado y la escogen, dando la vuelta', () => {
    expect(press('ArrowRight', 0)).toEqual(['lo atiende', 'foco 1', 'escoge 1']);
    expect(press('ArrowDown', 3)).toEqual(['lo atiende', 'foco 0', 'escoge 0']);
    expect(press('ArrowUp', 0)).toEqual(['lo atiende', 'foco 3', 'escoge 3']);
    expect(press('Home', 2)).toEqual(['lo atiende', 'foco 0', 'escoge 0']);
    expect(press('End', 2)).toEqual(['lo atiende', 'foco 3', 'escoge 3']);
  });
  it('se saltan las que no se pueden tocar', () => expect(group('radio', 4, [1, 2])('ArrowRight', 0)).toEqual(['lo atiende', 'foco 3', 'escoge 3']));
  it('si la siguiente está a medio ver en una tira que se corre, la muestran entera', () => {
    shown.mockClear(); press('ArrowRight', 1);
    expect(shown.mock.calls).toEqual([[2, { block: 'nearest', inline: 'nearest' }]]);
  });
  it('donde escoger ya hace algo, solo llevan el foco', () => expect(press('ArrowRight', 0, false)).toEqual(['lo atiende', 'foco 1']));
  it('lo demás no es suyo: otras teclas, o las flechas con ⌘, Alt o Mayús', () => {
    for (const k of ['Enter', ' ', 'Tab', 'a']) expect(press(k, 0)).toEqual([]);
    for (const m of ['metaKey', 'altKey', 'ctrlKey', 'shiftKey']) expect(press('ArrowRight', 0, true, { [m]: true })).toEqual([]);
  });
  it('en unas pestañas, arriba y abajo siguen corriendo la página', () => {
    const tab = group('tab', 3);
    expect(tab('ArrowDown', 0)).toEqual([]);
    expect(tab('ArrowLeft', 0)).toEqual(['lo atiende', 'foco 2', 'escoge 2']);
  });
});

describe('una pestaña que cambia de dirección', () => {
  it('le devuelve el foco solo a quien lo tenía: en Safari, un clic no enfoca el botón', () => {
    const doc = document as unknown as { activeElement: unknown }, tab = { focus: vi.fn(() => { doc.activeElement = tab; }) }, go = vi.fn(() => { doc.activeElement = null; });
    doc.activeElement = tab; keepFocus(tab as never, go);
    expect([go.mock.calls.length, doc.activeElement]).toEqual([1, tab]);
    doc.activeElement = null; keepFocus(tab as never, go);
    expect([go.mock.calls.length, tab.focus.mock.calls.length]).toEqual([2, 1]);
  });
});

describe('con Tab se entra una sola vez a cada grupo', () => {
  it('a lo escogido o, si no hay nada escogido, a lo primero', () => {
    expect(['a', 'b', 'c'].map((x) => tabStop(['a', 'b', 'c'], 'b', x))).toEqual([-1, 0, -1]);
    for (const on of [null, undefined, 'ya no está']) expect(['a', 'b', 'c'].map((x) => tabStop(['a', 'b', 'c'], on, x))).toEqual([0, -1, -1]);
  });
  it('así salen pintadas las opciones', () => {
    const html = renderToStaticMarkup(<Radios label="Quién entra" value="b" onChange={() => {}} options={[{ key: 'a', label: 'Todos' }, { key: 'b', label: 'Nadie' }] as never} />);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*tabindex="0"/i);
  });
});

describe('los colores de una comunidad', () => {
  it('se llaman por su nombre, en los dos idiomas, y hay un nombre para cada uno', async () => {
    state.data.workspaces = [ws];
    for (const [lang, orange, blue] of [['es', 'Naranja', 'Azul'], ['en', 'Orange', 'Blue']] as const) {
      await setLang(lang);
      const dots = renderToStaticMarkup(<SettingsDialog id="w1" onClose={() => {}} />).match(/<button[^>]*style="background:#[^>]*>/g)!;
      expect(dots).toHaveLength(COMMUNITY_COLORS.length);
      const names = dots.map((x) => /aria-label="([^"]*)"/.exec(x)?.[1]);
      expect(new Set(names).size).toBe(COMMUNITY_COLORS.length);
      expect(names[0]).toBe(blue);
      expect(dots.filter((x) => /aria-checked="true"/.test(x)).map((x) => /aria-label="([^"]*)"/.exec(x)![1])).toEqual([orange]);
    }
    await setLang('es');
  });
});
