import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CommunityGroupDTO, WorkspaceDTO } from '@tiecoms/contracts';

// Los formularios de una comunidad cuando algo cambia por detrás: la cerraron, o alguien más guardó primero (CH125).
const state = vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} });
  return { data: { me: { id: 'ana', primaryOrgId: 'o1' }, people: [], organizations: [], conversations: [], workspaces: [] as unknown[] }, communities: {}, scheduled: [] };
});
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => state }, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: vi.fn() }));
vi.mock('../src/ui.tsx', () => ({ Avatar: () => null, Modal: ({ title, children }: { title: string; children: unknown }) => <section><h2>{title}</h2>{children as never}</section>, orgById: () => null, personById: () => null }));
vi.mock('../src/companies-ui.tsx', () => ({ COMMUNITY_COLORS: [], CommunityFace: () => null, OwnFace: () => null, communityColor: () => '', communityTint: () => '' }));
for (const x of ['Info', 'InboxList', 'PhotoCrop', 'Reactions', 'CommunityBits']) vi.doMock(`../src/screens/${x}.tsx`, () => ({ Count: () => null, PhotoCropDialog: () => null, communityPath: () => '/', openChatInfo: vi.fn(), openEmojiPicker: vi.fn(), openPerson: vi.fn(), pickImage: vi.fn() }));

const { GroupForm } = await import('../src/screens/CommunityGroups.tsx');
const { SettingsDialog, mergeWords, wordsOf } = await import('../src/screens/CommunityForms.tsx');
const { onlyChanged } = await import('../src/screens/CommunityUi.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const close = vi.fn(), ws = { id: 'w1', name: 'Gremio', owningOrgId: 'o1', memberIds: ['ana'], canManage: true, community: { description: 'De todos', joinPolicy: 'invite', membersCreate: false, icon: null, color: null, photoUrl: null } } as unknown as WorkspaceDTO;
const group = { conversationId: 'g1', name: 'Charla', description: 'Para hablar', access: 'private', joined: true, anon: false } as unknown as CommunityGroupDTO;
beforeEach(() => { state.data.workspaces = [ws]; });

describe('cerraron la comunidad con una ventana suya abierta', () => {
  const all = { 'Nuevo grupo': () => <GroupForm id="w1" onClose={close} />, 'Quién entra': () => <GroupForm id="w1" g={group} onClose={close} />, 'Ajustes': () => <SettingsDialog id="w1" onClose={close} /> };
  for (const [name, draw] of Object.entries(all)) {
    it(`${name}: no falla al pintar`, () => {
      expect(renderToStaticMarkup(draw())).not.toBe('');
      state.data.workspaces = [];
      expect(renderToStaticMarkup(draw())).toBe('');
    });
  }
});

describe('guardar solo lo que cambié', () => {
  const was = { name: 'Gremio', description: 'De todos', icon: null as string | null, membersCreate: false };
  it('lo que no toqué no viaja: otra persona pudo cambiarlo mientras tanto', () => {
    expect(onlyChanged({ ...was, name: 'Gremio del sur' }, was)).toEqual({ name: 'Gremio del sur' });
    expect(onlyChanged({ ...was, icon: '🌳', membersCreate: true }, was)).toEqual({ icon: '🌳', membersCreate: true });
  });
  it('quitar algo también es un cambio, y sin cambios no hay nada que mandar', () => {
    expect(onlyChanged({ ...was, description: '' }, was)).toEqual({ description: '' });
    expect(onlyChanged({ ...was }, was)).toEqual({});
  });
});

describe('las palabras que no se admiten', () => {
  it('se separan por comas, renglones o punto y coma, y con tilde o sin ella es la misma', () => {
    expect(wordsOf(' pérez, gómez;\n Perez ,, lópez')).toEqual(['Perez', 'gómez', 'lópez']);
    expect(wordsOf(' , \n')).toEqual([]);
  });
  it('lo que puse y quité va sobre las que haya ahora', () => {
    // Empecé con fulano y mengano; quité a fulano y puse a perencejo. Mientras tanto alguien agregó a zutano.
    expect(mergeWords(['fulano', 'mengano', 'zutano'], ['fulano', 'mengano'], ['mengano', 'perencejo'])).toEqual(['mengano', 'zutano', 'perencejo']);
    // La que otra persona ya quitó no vuelve porque yo la tenía en la caja; la que pusimos las dos queda una vez.
    expect(mergeWords(['mengano', 'Perencejo'], ['fulano', 'mengano'], ['fulano', 'mengano', 'perencejo'])).toEqual(['mengano', 'Perencejo']);
  });
});

it('el aviso al volver público un grupo existe en los dos idiomas', async () => {
  expect(t('cm.opening')).toContain('solo quienes ya están');
  await setLang('en');
  expect(t('cm.opening')).toContain('only to the people already in it');
  await setLang('es');
});
