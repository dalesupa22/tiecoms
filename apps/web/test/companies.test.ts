import { describe, expect, it } from 'vitest';
import type { BootstrapDTO, ConversationDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { briefCompany, companiesIn, companiesShort, companyInk, companyTint, shortCompany } from '../src/companies.ts';

const org = (id: string, name: string, mine = false) => ({ id, name, mark: name[0]!, colorBg: '#dcd0f2', colorFg: '#3b2a5a', ...(mine ? { myRole: 'owner' as const } : {}) });
const who = (id: string, orgId: string | null, kind: 'human' | 'agent' = 'human') => ({ id, name: id, kind, orgId, title: null, area: null, guest: false, guestUntil: null });
const space = (id: string, organizationIds: string[], extra: Partial<WorkspaceDTO> = {}) => ({ id, name: id, department: null, glyph: null, owningOrgId: organizationIds[0]!, organizationIds, memberIds: [], myRole: 'member', createdAt: '', pinnedAt: null, ...extra }) as WorkspaceDTO;
const chat = (memberIds: string[], extra: Partial<ConversationDTO> = {}) => ({ id: 'c', kind: 'group', workspaceId: 'rel', memberIds, ...extra }) as ConversationDTO;
const d = {
  me: { id: 'yo', primaryOrgId: 'x' }, organizations: [org('x', 'Xertify', true), org('andes', 'Universidad de los Andes'), org('ros', 'Universidad del Rosario'), org('cons', 'Consultora Uno S.A.S.')],
  people: [who('yo', 'x'), who('ana', 'x'), who('a1', 'andes'), who('a2', 'andes'), who('r1', 'ros'), who('r2', 'ros'), who('r3', 'ros'), who('c1', 'cons'), who('bot', 'ros', 'agent'), who('suelto', null)],
  workspaces: [space('casa', ['x'], { isOrgHome: true }), space('rel', ['x', 'andes']), space('espera', ['x'], { counterpartName: 'Nestlé' }), space('ajena', ['andes'], { myRole: 'guest' }),
    space('com', ['x', 'andes', 'ros'], { community: {} as never }), space('tres', ['x', 'andes', 'ros'])],
} as unknown as BootstrapDTO;
const names = (c: ConversationDTO) => companiesIn(d, c).map((x) => `${x.name}:${x.people}`);

describe('con qué empresas es un chat', () => {
  it('sale de quiénes están adentro; mi empresa y los agentes no cuentan', () => {
    expect(names(chat(['yo', 'ana', 'a1', 'a2']))).toEqual(['Universidad de los Andes:2']);
    expect(names(chat(['yo', 'ana', 'bot', 'suelto'], { workspaceId: 'casa' }))).toEqual([]);
  });
  it('entre varias: primero la de la relación, luego por personas', () => {
    expect(names(chat(['yo', 'c1', 'r1', 'r2', 'r3', 'a1']))).toEqual(['Universidad de los Andes:1', 'Universidad del Rosario:3', 'Consultora Uno S.A.S.:1']);
  });
  it('si de la otra empresa aún no entra nadie, vale la de la relación (o la que se espera)', () => {
    expect(names(chat(['yo', 'ana']))).toEqual(['Universidad de los Andes:0']);
    expect(companiesIn(d, chat(['yo'], { workspaceId: 'espera' }))[0]).toMatchObject({ name: 'Nestlé', pending: true, org: null });
    expect(names(chat(['yo'], { workspaceId: 'ajena' }))).toEqual(['Universidad de los Andes:0']);
    // Entró primero alguien de otra: sigue siendo un grupo con Los Andes. Lo escrito a mano, en cambio, cede ante quien ya entró.
    expect(names(chat(['yo', 'c1']))).toEqual(['Universidad de los Andes:0', 'Consultora Uno S.A.S.:1']);
    expect(names(chat(['yo', 'a1'], { workspaceId: 'espera' }))).toEqual(['Universidad de los Andes:1']);
    expect(names(chat(['yo', 'r1'], { workspaceId: 'tres' }))).toEqual(['Universidad del Rosario:1']);
  });
  it('un grupo de mi casa con alguien de fuera sí dice de dónde es; un canal propio nunca', () => {
    expect(names(chat(['yo', 'ana', 'r1'], { workspaceId: 'casa' }))).toEqual(['Universidad del Rosario:1']);
    expect(names(chat(['yo', 'ana'], { kind: 'internal' }))).toEqual([]);
  });
  it('directos y chats de varios, igual; en una comunidad solo las de quienes están en ese grupo', () => {
    expect(names(chat(['yo', 'r1'], { kind: 'direct', workspaceId: null }))).toEqual(['Universidad del Rosario:1']);
    expect(names(chat(['yo', 'r1'], { workspaceId: 'com' }))).toEqual(['Universidad del Rosario:1']);
    expect(names(chat(['yo'], { workspaceId: 'com' }))).toEqual([]);
  });
});

describe('cómo se escribe', () => {
  it('corto y sin confundir: la universidad queda en «U.», y se va el «S.A.S.»', () => {
    expect(['Universidad de los Andes', 'Pontificia Universidad Javeriana', 'Consultora Uno S.A.S.', 'Colsubsidio, S.A.', 'Casa', 'SAS', 'Pepe E.S.P.', 'Acme Ltda'].map(shortCompany))
      .toEqual(['U. de los Andes', 'U. Javeriana', 'Consultora Uno', 'Colsubsidio', 'Casa', 'SAS', 'Pepe', 'Acme']);
  });
  it('una, dos o muchas', () => {
    const list = companiesIn(d, chat(['yo', 'a1', 'r1', 'c1']));
    expect(companiesShort(list.slice(0, 1))).toBe('U. de los Andes');
    expect(companiesShort(list.slice(0, 2))).toBe('Los Andes + Consultora Uno');
    expect(companiesShort(list)).toBe('Los Andes + 2');
    expect(['Universidad de los Andes', 'Universidad del Rosario', 'Universidad de la Sabana', 'Universidad de Antioquia', 'Pontificia Universidad Javeriana', 'Kiggu S.A.S.', 'U. de K', 'Casa'].map(briefCompany))
      .toEqual(['Los Andes', 'Rosario', 'La Sabana', 'Antioquia', 'Javeriana', 'Kiggu', 'U. de K', 'Casa']);
  });
  const lum = (rgb: number[]) => { const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * r! + .7152 * g! + .0722 * b!; };
  const cr = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + .05) / (y! + .05); };
  const rgb = (s: string) => s.match(/\d+/g)!.map(Number);
  const PAIRS = [['#dcd0f2', '#3b2a5a'], ['#e8d5a8', '#4a3a14'], ['#c5d8ee', '#1f3a54'], ['#ecc3d2', '#4d2338'], ['#f0c6b4', '#5a2e1e'], ['#c9dcc9', '#263b29'], ['#1b1917', '#ffffff'], ['#ff0000', '#ff0000']] as const;
  it('su color de fondo, igual: el nombre, lo de abajo y la etiqueta se leen encima en los dos temas', () => {
    // --ink, --ink-2 y la etiqueta (9 % de --ink sobre el tono, escrita con --ink) de cada tema.
    const themes = { light: { ink: [27, 25, 23], ink2: [92, 85, 76] }, dark: { ink: [244, 241, 234], ink2: [207, 200, 189] } };
    for (const [colorBg, colorFg] of [...PAIRS, ...['#2F6FDB', '#1A7F51', '#7C4DDB', '#0A7C87', '#B83280', '#C2410C', '#ffff00', '#000000', '#ffffff'].map((c) => [c, c] as const)]) {
      const tint = companyTint({ colorBg, colorFg });
      for (const theme of ['light', 'dark'] as const) {
        const { ink, ink2 } = themes[theme], back = rgb(tint[theme]), tag = back.map((v, i) => v * .91 + ink[i]! * .09);
        expect(cr(back, ink2), `${colorBg} ${theme}`).toBeGreaterThan(4.5);
        expect(cr(tag, ink), `${colorBg} ${theme}, etiqueta`).toBeGreaterThan(4.5);
      }
    }
    // El color de cada empresa se distingue del de la tarjeta, y uno que no se entiende queda neutro.
    expect(companyTint({ colorBg: '#f0c6b4', colorFg: '#5a2e1e' }).light).not.toBe('rgb(251 249 244)');
    expect(companyTint({ colorBg: 'rojo', colorFg: '' }).light).toBe('var(--paper-3)');
  });
  it('su color se deja leer en claro y en oscuro (AA)', () => {
    for (const [bg, fg] of PAIRS) {
      const ink = companyInk({ colorBg: bg!, colorFg: fg! });
      expect(cr(rgb(ink.light), [235, 230, 220])).toBeGreaterThan(4.5);
      expect(cr(rgb(ink.light), [224, 218, 206])).toBeGreaterThan(4.5);
      expect(cr(rgb(ink.dark), [27, 25, 23])).toBeGreaterThan(4.5);
      expect(cr(rgb(ink.dark), [42, 39, 36])).toBeGreaterThan(4.5);
    }
  });
});
