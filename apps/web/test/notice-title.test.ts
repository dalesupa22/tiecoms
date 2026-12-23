import { describe, expect, it, vi } from 'vitest';
import type { BootstrapDTO, ConversationDTO } from '@tiecoms/contracts';

vi.mock('../src/app-client.ts', () => ({ platform: 'web', onOtherAccount: () => {}, client: { getState: () => ({ data: null }) } }));
vi.mock('../src/i18n.ts', () => ({ t: (key: string) => key, getLang: () => 'es' }));
vi.mock('../src/router.ts', () => ({ BASE: '', navigate: () => {} }));
vi.mock('../src/split.ts', () => ({}));
vi.mock('../src/sound.ts', () => ({}));
vi.mock('../src/bubbles.tsx', () => ({}));
vi.mock('../src/screens/Call.tsx', () => ({}));
vi.mock('../src/call.ts', () => ({}));
vi.mock('../src/menu.tsx', () => ({}));
const { groupNoticeTitle } = await import('../src/notices.ts');

const org = (id: string, name: string, extra = {}) => ({ id, name, mark: name[0]!, colorBg: '#dcd0f2', colorFg: '#3b2a5a', ...extra });
const space = (id: string, organizationIds: string[], extra = {}) => ({ id, name: id, owningOrgId: organizationIds[0]!, organizationIds, memberIds: [], myRole: 'member', counterpartName: null, ...extra });
const d = {
  me: { id: 'yo', primaryOrgId: 'x' },
  organizations: [org('x', 'Xertify', { myRole: 'owner' }), org('andes', 'Universidad de los Andes'), org('ros', 'Universidad del Rosario'), org('k', 'Kiggu S.A.S.')],
  people: Object.entries({ yo: 'x', james: 'andes', camila: 'ros', mono: 'k' }).map(([id, orgId]) => ({ id, name: id, kind: 'human', orgId })),
  workspaces: [space('casa', ['x'], { isOrgHome: true }), space('rel', ['x', 'andes']), space('espera', ['x'], { counterpartName: 'Nestlé' }), space('red', ['x', 'andes'], { name: 'Red de Registro', community: {} })],
} as unknown as BootstrapDTO;
const chat = (name: string, workspaceId: string | null, memberIds: string[], kind = 'group') => ({ id: name, name, kind, workspaceId, memberIds: ['yo', ...memberIds], memberTags: {} }) as unknown as ConversationDTO;

describe('el título de un aviso: «Empresa - Grupo»', () => {
  it('nombra a todas las que están adentro, igual que groupLabels en el servidor', () => {
    expect(groupNoticeTitle(d, chat('General', 'casa', []))).toBe('Xertify - General');
    expect(groupNoticeTitle(d, chat('Soporte', 'rel', ['james']))).toBe('Universidad de los Andes - Soporte');
    expect(groupNoticeTitle(d, chat('Comité', 'rel', ['camila', 'james']))).toBe('Los Andes + Rosario - Comité');
    expect(groupNoticeTitle(d, chat('Mesa', 'rel', ['camila', 'james', 'mono']))).toBe('Los Andes + 2 - Mesa');
    expect(groupNoticeTitle(d, chat('Pagos', 'espera', []))).toBe('Nestlé - Pagos');
  });
  it('una comunidad habla por sí misma, aunque adentro haya gente de varias', () => {
    expect(groupNoticeTitle(d, chat('Dudas', 'red', ['james', 'camila']))).toBe('Red de Registro - Dudas');
  });
  it('sin empresa que nombrar: directos, y lo que hice a mi nombre', () => {
    expect(groupNoticeTitle(d, chat('James', null, ['james'], 'direct'))).toBeNull();
    const solo = { ...d, organizations: d.organizations.map((o) => (o.id === 'x' ? { ...o, personId: 'yo' } : o)) } as BootstrapDTO;
    expect(groupNoticeTitle(solo, chat('Bocetos', 'casa', []))).toBe('Bocetos');
  });
});
