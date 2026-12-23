import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO, ConversationDTO, OrganizationDTO } from '@tiecoms/contracts';

vi.mock('../src/app-client.ts', () => ({ client: {} }));
vi.mock('../src/i18n.ts', () => ({ t: (k: string, v?: Record<string, string>) => (v?.name ? `${k}:${v.name}` : k) }));
vi.mock('../src/later.tsx', () => ({ openCompany: vi.fn() }));
const { AuthorFrom, FromLine } = await import('../src/author-ui.tsx');
const { tagsShown } = await import('../src/member-tags.ts');

const org = { id: 'andes', name: 'Universidad de los Andes' } as OrganizationDTO;
const html = (x: Parameters<typeof AuthorFrom>[0]) => renderToStaticMarkup(<AuthorFrom {...x} />);
const words = (x: Parameters<typeof AuthorFrom>[0]) => html(x).replace(/<span class="org-short">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '|').split('|').filter(Boolean);

describe('junto al nombre: institución y rol', () => {
  it('salen los dos, primero la institución', () => {
    expect(words({ org, role: 'Coordinador TI' })).toEqual(['Universidad de los Andes', 'Coordinador TI']);
    expect(words({ org })).toEqual(['Universidad de los Andes']);
    expect(words({ role: 'Diseño' })).toEqual(['Diseño']);
  });
  it('con poco ancho va el nombre corto, y solo se repite cuando de verdad es otro', () => {
    expect(html({ org })).toContain('<span class="org-short">U. de los Andes</span>');
    expect(html({ org: { id: 'x', name: 'Xertify' } as OrganizationDTO })).not.toContain('org-short');
  });
  it('la hora va en el mismo bloque, y sola cuando no hay nada más que decir', () => {
    expect(words({ org, role: 'TI', children: <i>4:29</i> })).toEqual(['Universidad de los Andes', 'TI', '4:29']);
    expect(html({ children: <i>4:29</i> })).toBe('<i>4:29</i>');
  });
  it('quien no tiene empresa sale como invitado, también con rol', () => {
    expect(words({ guest: true, role: 'Asesora' })).toEqual(['common.guest', 'Asesora']);
  });
  it('sin nada que decir no ocupa sitio', () => { expect(html({})).toBe(''); expect(html({ org: null, role: '' })).toBe(''); });
  it('la institución abre su perfil; en la muestra de «Así se ve» solo se lee', () => {
    expect(html({ org, role: 'TI' })).toMatch(/<button[^>]*title="co\.view:Universidad de los Andes"/);
    expect(html({ org, role: 'TI', still: true })).not.toContain('<button');
  });
  it('al escoger a alguien con «@» también van los dos, en un renglón y sin puntos sueltos', () => {
    const line = (x: Parameters<typeof FromLine>[0]) => renderToStaticMarkup(<FromLine {...x} />).replace(/<span class="org-short">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, '');
    expect(line({ org, role: 'TI' })).toBe('Universidad de los Andes · TI');
    expect([line({ org }), line({ role: 'TI' }), line({ guest: true, role: 'TI' }), line({ org: null, role: null })]).toEqual(['Universidad de los Andes', 'TI', 'common.guest · TI', '']);
  });
  it('ninguna pantalla esconde la institución porque haya un rol', () => {
    const dir = new URL('../src/', import.meta.url);
    const css = [...readdirSync(dir), ...readdirSync(new URL('screens/', dir)).map((f) => `screens/${f}`)].filter((f) => f.endsWith('.css')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
    const hidden = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, who, what]) => /\.(msg-org|msg-id|role-chip)\b(?!\s+\.org-(full|short))/.test(who!) && /display:\s*none|visibility:\s*hidden/.test(what!)).map(([, who]) => who!.trim());
    expect(hidden).toEqual([]);
  });
});

describe('qué rol sale en los mensajes', () => {
  const person = (id: string, orgId: string | null, title: string | null = null, kind = 'human') => ({ id, orgId, title, kind, name: id });
  const people = [person('yo', 'x', 'Fundador'), person('lore', 'x', '  Operaciones '), person('james', 'andes', 'Coordinador TI'), person('ana', 'andes'), person('bot', 'andes', 'Agente', 'agent'), person('gmail', null, 'Asesor')];
  const d = { people } as unknown as BootstrapDTO;
  const chat = (memberIds: string[], x = {}) => ({ id: 'g', kind: 'group', memberIds, memberTags: {}, ...x }) as unknown as ConversationDTO;

  it('con varias empresas: el rol de aquí y, si no puso, su cargo', () => {
    expect(tagsShown(d, chat(['yo', 'lore', 'james', 'ana'], { memberTags: { james: 'Líder del proyecto' } }))).toEqual({ james: 'Líder del proyecto', yo: 'Fundador', lore: 'Operaciones' });
  });
  it('quien entró sin empresa también cuenta como otra parte', () => { expect(tagsShown(d, chat(['yo', 'gmail']))).toEqual({ yo: 'Fundador', gmail: 'Asesor' }); });
  it('entre colegas solo el rol que alguien escogió, y es el mismo objeto', () => {
    const memberTags = { lore: 'Cobros' };
    expect(tagsShown(d, chat(['yo', 'lore', 'bot'], { memberTags }))).toBe(memberTags);
  });
  it('un bot no tiene cargo, ni vuelve a un grupo de varias empresas', () => { expect(tagsShown(d, chat(['yo', 'james', 'bot']))).not.toHaveProperty('bot'); });
  it('en un directo no sale nada', () => { expect(tagsShown(d, chat(['yo', 'james'], { kind: 'direct', memberTags: undefined }))).toBeUndefined(); expect(tagsShown(d, undefined)).toBeUndefined(); });
});
