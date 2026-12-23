/** El formulario del perfil de una empresa (screens/CompanyAdmin.tsx): qué se llena y qué viaja al guardar. */
import type { OrgContactDTO, OrgProfileDTO, OrgProfilePatch } from '@tiecoms/contracts';
import { mergeForm, same, showOf, showPatch, type Show } from './showcase.ts';

export interface CompanyForm extends Show { name: string; tagline: string; industry: string; city: string; size: string; founded: string; description: string; color: string; contacts: OrgContactDTO[] }
export const toForm = (o: OrgProfileDTO): CompanyForm => ({
  ...showOf(o), name: o.name, tagline: o.tagline ?? '', industry: o.industry ?? '', city: o.city ?? '', size: o.size ?? '', founded: o.founded ? String(o.founded) : '',
  description: o.description ?? '', color: o.color ?? o.colorBg, contacts: o.contacts ?? [],
});
const TEXTS = ['tagline', 'industry', 'city', 'size', 'description', 'color'] as const;
const contactsIn = (f: CompanyForm) => f.contacts.map((c) => ({ userId: c.userId, topic: c.topic.trim() }));
/** Solo lo que cambió frente a lo guardado. */
const patchOf = (f: CompanyForm, was: CompanyForm): OrgProfilePatch => ({
  ...showPatch(f, was), ...(f.name.trim() !== was.name ? { name: f.name.trim() } : {}), ...(f.founded !== was.founded ? { founded: Number(f.founded) || null } : {}),
  ...Object.fromEntries(TEXTS.filter((k) => f[k].trim() !== was[k]).map((k) => [k, f[k].trim()])), ...(same(contactsIn(f), contactsIn(was)) ? {} : { contacts: contactsIn(f) }),
});
/**
 * Lo que se manda para que lo escrito (`mine`, que partió de `base`) quede sobre lo que hay ahora en el servidor (`there`). Un servidor anterior a la
 * vitrina no trae `gallery` y deja vacío lo que no le mandan: a ese le va todo, para que publicar o devolver una sola de las dos partes no borre un perfil.
 */
export function companyPatch(base: OrgProfileDTO, mine: CompanyForm, there: OrgProfileDTO): OrgProfilePatch {
  const now = toForm(there), f = mergeForm(toForm(base), mine, now);
  return { ...(there.gallery ? {} : patchOf(f, toForm({} as OrgProfileDTO))), ...patchOf(f, now) };
}
