import { describe, expect, it } from 'vitest';
import { TieComsClient } from '../src/client.ts';

/** El perfil de una empresa: lo leído hace unos segundos se reusa, menos cuando se va a guardar encima. */
function app() {
  const c: any = new TieComsClient({ storage: {} } as any), asked: string[] = [];
  let tagline = 'Uno';
  c.request = async (path: string, init?: { method?: string; json?: { tagline?: string } }) => {
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    if (init?.json?.tagline) tagline = init.json.tagline;
    return { id: 'acme', tagline, documents: [] };
  };
  return { c, asked, other: (x: string) => { tagline = x; } };
}
const GET = 'GET /organizations/acme/profile', PUT = 'PUT /organizations/acme/profile';

describe('guardar el perfil de una empresa', () => {
  it('dos veces en menos de diez segundos: la segunda parte de lo que quedó en la primera', async () => {
    const { c, asked } = app();
    await c.loadCompany('acme'); await c.loadCompany('acme');
    expect(asked).toEqual([GET]);
    await c.saveCompany('acme', { tagline: 'Dos' });
    expect((await c.loadCompany('acme')).tagline).toBe('Dos');
    expect(asked).toEqual([GET, PUT, GET]);
  });
  it('lo que otra persona guardó hace un momento se ve al ir a guardar', async () => {
    const { c, asked, other } = app();
    await c.loadCompany('acme');
    other('De otra persona');
    expect((await c.loadCompany('acme')).tagline).toBe('Uno');
    expect((await c.loadCompany('acme', true)).tagline).toBe('De otra persona');
    expect(asked).toEqual([GET, GET]);
    expect(c.getState().companies.acme.tagline).toBe('De otra persona');
  });
  it('subir o quitar un papel también', async () => {
    const { c, asked } = app();
    await c.loadCompany('acme');
    await c.removeCompanyDocument('acme', 'rut');
    await c.loadCompany('acme');
    expect(asked).toEqual([GET, 'DELETE /organizations/acme/documents/rut', GET]);
  });
});
