/**
 * CH102 Comunicados: solo el equipo (PLATFORM_ADMIN_EMAILS) los administra; las apps los leen sin sesión; el HTML se
 * sirve aislado. Necesita el API (API_URL) corriendo con PLATFORM_ADMIN_EMAILS=equipo.comunicados@example.com.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, headers: res.headers, text: await res.clone().text(), json: (await res.json().catch(() => ({}))) as any };
}
async function signup(email: string, name: string) {
  const r = await call('/auth/signup', { body: { name, orgName: `${name} ${run}`, email, password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'ios' } } });
  if (r.status !== 200) {
    const l = await call('/auth/login', { body: { email, password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'ios' } } });
    expect(l.status).toBe(200);
    return l.json.accessToken as string;
  }
  return r.json.accessToken as string;
}
const day = 86_400_000;
const base = () => ({
  name: `Prueba ${run}`, kind: 'scene', scene: 'christmas', params: { title: { es: 'Hola', en: 'Hi' }, penguins: 1 },
  startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString(),
  frequency: 'once', platforms: ['ios'], signedOut: true, priority: 99, enabled: true,
});

describe('comunicados', () => {
  let staff: string, person: string;
  beforeAll(async () => {
    staff = await signup('equipo.comunicados@example.com', 'Equipo');
    person = await signup(`persona.${run}@example.com`, 'Persona');
  });

  it('alguien que no es del equipo no puede verlos ni crearlos', async () => {
    expect((await call('/admin/announcements', { token: person })).status).toBe(403);
    expect((await call('/admin/announcements', { token: person, body: base() })).status).toBe(403);
    const boot = await call('/bootstrap', { token: person });
    expect(boot.json.me.platformAdmin).toBeUndefined();
  });

  it('el equipo crea uno y las apps lo leen sin sesión, con los parámetros completos', async () => {
    expect((await call('/bootstrap', { token: staff })).json.me.platformAdmin).toBe(true);
    const c = await call('/admin/announcements', { token: staff, body: base() });
    expect(c.status).toBe(200);
    const list = await call('/announcements/active?platform=ios&signedIn=0');
    const mine = list.json.announcements.find((a: any) => a.id === c.json.id);
    expect(mine.params.title).toEqual({ es: 'Hola', en: 'Hi' });
    expect(mine.params.penguins).toBe(1);
    expect(mine.params.durationMs).toBe(6200);
    // Otra plataforma no lo recibe.
    const web = await call('/announcements/active?platform=web&signedIn=1');
    expect(web.json.announcements.some((a: any) => a.id === c.json.id)).toBe(false);
    await call(`/admin/announcements/${c.json.id}`, { token: staff, method: 'DELETE' });
  });

  it('valida: fechas al revés y parámetros fuera de rango', async () => {
    expect((await call('/admin/announcements', { token: staff, body: { ...base(), endsAt: new Date(Date.now() - 2 * day).toISOString() } })).status).toBe(400);
    expect((await call('/admin/announcements', { token: staff, body: { ...base(), params: { penguins: 9 } } })).status).toBe(400);
  });

  it('«volver a mostrarlo» sube la revisión; apagarlo lo saca de la lista', async () => {
    const c = await call('/admin/announcements', { token: staff, body: base() });
    const u = await call(`/admin/announcements/${c.json.id}`, { token: staff, method: 'PUT', body: { ...base(), reshow: true } });
    expect(u.json.revision).toBe(2);
    await call(`/admin/announcements/${c.json.id}`, { token: staff, method: 'PUT', body: { ...base(), enabled: false } });
    await new Promise((r) => setTimeout(r, 50));
    const list = await call('/announcements/active?platform=ios&signedIn=1');
    expect(list.json.announcements.some((a: any) => a.id === c.json.id)).toBe(false);
    await call(`/admin/announcements/${c.json.id}`, { token: staff, method: 'DELETE' });
  });

  it('el HTML se sirve aislado (sandbox sin same-origin) y solo chaggu lo enmarca', async () => {
    const c = await call('/admin/announcements', { token: staff, body: { ...base(), kind: 'html', scene: null, params: {}, html: '<p>hola</p><script>parent.postMessage({type:"chaggu:close"},"*")</script>' } });
    expect(c.status).toBe(200);
    expect(c.json.frameUrl).toMatch(/^\/api\/v1\/announcements\/[0-9a-f-]{36}\/frame/);
    const f = await fetch(`${API}${c.json.frameUrl}`);
    expect(f.status).toBe(200);
    const csp = f.headers.get('content-security-policy') ?? '';
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("frame-ancestors 'self'");
    expect(await f.text()).toContain('<p>hola</p>');
    await call(`/admin/announcements/${c.json.id}`, { token: staff, method: 'DELETE' });
  });
});
