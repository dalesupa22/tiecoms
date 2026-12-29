import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CommunityAccess } from '@tiecoms/contracts';

// La ficha de un grupo dice quién puede leer lo que se escribe ahí, y en una comunidad no siempre son «solo quienes están» (CH125).
const state = vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} });
  return { data: { me: { id: 'ana', primaryOrgId: 'o1' }, people: [{ id: 'ana', name: 'Ana', orgId: 'o1', kind: 'human' }], organizations: [{ id: 'o1', name: 'Ana SAS' }], conversations: [] as unknown[], workspaces: [], features: {}, preferences: {} }, communities: {}, conversations: {}, events: {}, issues: {}, scheduled: [] };
});
vi.mock('../src/app-client.ts', () => ({ client: { getState: () => state, subscribe: () => () => {}, subscribeWaPrivacy: () => {} }, platform: 'web', isDesktop: false, apiUrl: (p: string) => p, onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(), asset: (p: string) => p, useRoute: () => '/' }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: vi.fn(), mutedText: () => null, soundName: () => '', muteOptions: () => [], soundMenu: () => [], unmute: vi.fn() }));
vi.mock('../src/call.ts', () => ({ startCall: vi.fn() }));
vi.mock('../src/minute-clock.ts', () => ({ useMinuteClock: () => 0 }));
for (const [file, names] of Object.entries({ 'later.tsx': 'AddMembersDialog ConversationIssues EventRow IntegrationsPanel IssueDrawer IssueRow NewIssueDialog PersonalChatDialog newEvent openCompany openGroupAccess', 'screens/InboxList.tsx': 'RowAvatar', 'screens/PhotoCrop.tsx': 'PhotoCropDialog pickImage', 'screens/Profile.tsx': 'openProfile', 'screens/CanalesFicha.tsx': 'GroupChannels PersonChannels useWriteTo' })) vi.doMock(`../src/${file}`, () => Object.fromEntries(names.split(' ').map((n) => [n, () => null])));

const { ChatInfo } = await import('../src/screens/Info.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const says = (communityAccess?: CommunityAccess, kind = 'group') => {
  state.data.conversations = [{ id: 'c', kind, workspaceId: 'w', internalOrgId: 'o1', name: 'Charla', memberIds: ['ana'], managerIds: [], canPost: false, canManage: false, communityAccess }];
  return /class="info-scope">.*?<\/svg> ([^<]*)</.exec(renderToStaticMarkup(<ChatInfo id="c" onClose={() => {}} />))![1];
};

describe('quién puede leer un grupo', () => {
  it('uno para todos, o los avisos: la comunidad entera', () => {
    for (const a of ['everyone', 'announcements'] as const) expect(says(a)).toMatch(/todas las personas de la comunidad, también las que lleguen después/);
  });
  it('uno público: cualquiera de la comunidad que entre', () => expect(says('open')).toMatch(/Cualquier persona de la comunidad puede entrar y leer/));
  it('uno privado: quienes están y, desde que los aceptan, quienes pidan entrar', () => expect(says('private')).toMatch(/Solo quienes están.*aceptan.*también ve lo anterior/));
  it('uno oculto, o el de cualquier otro espacio: solo quienes están', () => {
    expect(says('hidden')).toBe(t('chat.scopeGroup'));
    expect(says()).toBe(t('chat.scopeGroup'));
    expect(says(undefined, 'internal')).toBe('Solo personas de Ana SAS.');
  });
});
