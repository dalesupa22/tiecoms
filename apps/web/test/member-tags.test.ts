import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BootstrapDTO, ConversationDTO } from '@tiecoms/contracts';

const { client } = vi.hoisted(() => ({ client: { setMemberTag: vi.fn(async () => ({ memberTags: {} })) } }));
vi.mock('../src/app-client.ts', () => ({ client }));
const { TAG_MAX, canTag, cleanTag, groupMembers, memberTag, saveMemberTag } = await import('../src/member-tags.ts');

const person = (id: string, name: string, orgId: string | null, x = {}) => ({ id, name, orgId, kind: 'human', title: null, area: null, company: null, ...x });
const d = {
  me: { id: 'yo', primaryOrgId: 'x' },
  organizations: [{ id: 'x', name: 'Xertify' }, { id: 'n', name: 'Estudio Norte' }, { id: 'a', name: 'Andes' }],
  people: [person('yo', 'Zoe', 'x'), person('lore', 'Lorena Tapias', 'x', { title: 'Operaciones' }), person('ana', 'Ana', 'x'), person('bot', 'Aviso', 'x', { kind: 'agent' }),
    person('mateo', 'Mateo', 'n'), person('ines', 'Inés', 'a'), person('sin', 'Sin Empresa', null)],
} as unknown as BootstrapDTO;
const group = (x = {}) => ({ id: 'g', kind: 'group', canManage: false, adminIds: ['lore'], memberIds: ['bot', 'sin', 'mateo', 'ana', 'yo', 'ines', 'lore'], memberTags: { mateo: 'Cuentas por pagar' }, ...x }) as unknown as ConversationDTO;
const names = (q = '') => groupMembers(d, group(), q).map((g) => [g.org?.name ?? null, g.people.map((p) => p.name)]);

beforeEach(() => vi.clearAllMocks());

describe('quién puede poner un rol', () => {
  it('cada persona el suyo; el de los demás, quien administra', () => {
    expect(canTag(group(), 'yo', 'yo')).toBe(true);
    expect(canTag(group(), 'mateo', 'yo')).toBe(false);
    expect(canTag(group({ canManage: true }), 'mateo', 'yo')).toBe(true);
  });
  it('en un directo no hay roles, y con un servidor que no los manda no se ofrece nada', () => {
    expect(canTag(group({ kind: 'direct', canManage: true }), 'yo', 'yo')).toBe(false);
    expect(canTag(group({ memberTags: undefined, canManage: true }), 'yo', 'yo')).toBe(false);
    expect(memberTag(group({ memberTags: undefined }), 'mateo')).toBeNull();
    expect(memberTag(undefined, 'mateo')).toBeNull();
  });
});

describe('guardar el rol', () => {
  it('limpia espacios y lo corta a lo que cabe', async () => {
    expect(cleanTag('  Líder   de\n proyecto ')).toBe('Líder de proyecto');
    expect(cleanTag('x'.repeat(90))).toHaveLength(TAG_MAX);
    await saveMemberTag('g', 'yo', '  Líder   de proyecto ');
    expect(client.setMemberTag).toHaveBeenCalledWith('g', 'yo', 'Líder de proyecto');
  });
  it('vacío o en blanco lo quita', async () => {
    await saveMemberTag('g', 'yo', '   ');
    await saveMemberTag('g', 'yo', null);
    expect(client.setMemberTag.mock.calls).toEqual([['g', 'yo', null], ['g', 'yo', null]]);
  });
  it('sin saltos de línea ni marcas invisibles, y sin partir un emoji al cortar', () => {
    expect(cleanTag('Líder\u202E\u200B de\u0000 compras')).toBe('Líder de compras');
    expect(cleanTag('👩‍💻 Desarrollo')).toBe('👩‍💻 Desarrollo');
    expect([...cleanTag('😀'.repeat(60))]).toHaveLength(TAG_MAX);
  });
});

describe('la lista de participantes', () => {
  it('mi empresa primero; yo, quienes administran, los demás por nombre y los bots al final', () => {
    expect(names()).toEqual([['Xertify', ['Zoe', 'Lorena Tapias', 'Ana', 'Aviso']], ['Andes', ['Inés']], ['Estudio Norte', ['Mateo']], [null, ['Sin Empresa']]]);
  });
  it('busca por nombre, rol, cargo o empresa, sin importar tildes', () => {
    expect(names('ines')).toEqual([['Andes', ['Inés']]]);
    expect(names('cuentas pagar')).toEqual([['Estudio Norte', ['Mateo']]]);
    expect(names('operaciones')).toEqual([['Xertify', ['Lorena Tapias']]]);
    expect(names('xertify ana')).toEqual([['Xertify', ['Ana']]]);
    expect(names('nadie')).toEqual([]);
  });
});
