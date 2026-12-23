import { describe, expect, it } from 'vitest';
import type { OrgProfileDTO } from '@tiecoms/contracts';
import { companyPatch, toForm } from '../src/company-form.ts';

const acme = (more: Partial<OrgProfileDTO> = {}): OrgProfileDTO => ({
  id: 'acme', name: 'Acme', mark: 'A', colorBg: '#eeeeee', colorFg: '#111111', logoUrl: null, color: '#224466', tagline: 'Firmas que valen', website: 'acme.co', description: 'Lo de siempre',
  industry: 'Software', city: 'Bogotá', size: '11–50 personas', founded: 1998, offers: [{ icon: '🎓', name: 'Títulos', desc: 'digitales' }], verified: true, domain: 'acme.co', cover: null, links: ['x.com/acme'], gallery: [], ...more,
});

describe('guardar el perfil de una empresa', () => {
  it('viaja solo lo que cambió', () => {
    const base = acme();
    expect(companyPatch(base, toForm(base), base)).toEqual({});
    expect(companyPatch(base, { ...toForm(base), tagline: ' Otro lema ' }, base)).toEqual({ tagline: 'Otro lema' });
    expect(companyPatch(base, { ...toForm(base), city: '', founded: '' }, base)).toEqual({ city: '', founded: null });
  });
  it('lo que otra persona guardó mientras tanto no se devuelve', () => {
    const base = acme();
    expect(companyPatch(base, { ...toForm(base), tagline: 'Otro lema' }, acme({ city: 'Cali', website: 'nuevo.co' }))).toEqual({ tagline: 'Otro lema' });
  });
  it('a un servidor anterior, que vacía lo que no le mandan, le va todo', () => {
    const old = acme(); delete old.gallery; delete old.links; delete old.cover;
    const sent = companyPatch(old, { ...toForm(old), tagline: 'Otro lema' }, old);
    expect(sent).toMatchObject({ name: 'Acme', tagline: 'Otro lema', website: 'acme.co', description: 'Lo de siempre', industry: 'Software', city: 'Bogotá', size: '11–50 personas', founded: 1998, color: '#224466' });
    expect(sent.offers).toMatchObject([{ name: 'Títulos', desc: 'digitales' }]);
    // Quitar algo también le llega.
    expect(companyPatch(old, { ...toForm(old), offers: [], website: '' }, old)).toMatchObject({ offers: [], website: null, tagline: 'Firmas que valen' });
  });
});
