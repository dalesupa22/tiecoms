/**
 * Invitar por correo (docs/REGISTRO.md): de parte de quién va y si comprobó su dominio, cuántas puede mandar una empresa al día, qué pasa con las
 * que no salen y con los correos que nadie ha confirmado. Contra el API, con su correo falso en BREVO_FAKE.
 *   DATABASE_URL=… API_URL=… BREVO_FAKE=… npx vitest run test/invite-mail.test.ts
 */
import { describe, expect, it } from 'vitest';
import { call, chat, colleague, fails, localDb, ok, run, signup, type Actor } from './social-help.ts';

const { pool } = await import('../src/db.ts');
const BREVO = process.env.BREVO_FAKE;
const sent = async (email: string) => ((await (await fetch(`${BREVO}/sent`)).json()) as any[]).filter((m) => m.to[0].email === email);
const to = (who: string, domain = 'cliente-pruebas.co') => `${who}.${run}@${domain}`;
const prove = (a: Actor, domain: string, status = 'dns') => pool.query("INSERT INTO org_domains (org_id, domain, status, token, verified_at) VALUES ($1,$2,$3,'x',now())", [a.orgId, domain, status]);
const spent = async (a: Actor) => (await pool.query('SELECT sent FROM invite_mail_days WHERE key = $1 ORDER BY day DESC LIMIT 1', [`org:${a.orgId}`])).rows[0]?.sent ?? 0;
const today = "(now() AT TIME ZONE 'America/Bogota')::date";
const company = (name: string, extra: object = {}) => ({ name, target: { kind: 'company', companyName: `Cliente ${name}` }, memberIds: [], ...extra });
const groups = async (a: Actor) => (await pool.query('SELECT name FROM conversations WHERE created_by = $1 ORDER BY created_at', [a.id])).rows.map((r) => r.name);

describe.skipIf(!localDb || !BREVO)('invitar por correo', () => {
  it('dice de parte de quién va: con el dominio que comprobó, sin comprobar, o a su nombre', async () => {
    const ana = await signup('AnaCorreo'), g = await ok(ana, '/groups', company('Obra')), firm = `AnaCorreo SAS ${run}`;
    const invite = (email?: string) => ok<{ token: string; url: string }>(ana, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], ...(email ? { email } : { multiUse: true }) });
    const a = await invite(to('uno')), team = await ok<{ token: string }>(ana, `/organizations/${ana.orgId}/invitations`, { email: to('equipo'), role: 'member' });
    for (const who of ['uno', 'equipo']) expect((await sent(to(who)))[0].textContent).toContain(`${firm} está sin comprobar: ese nombre es lo que escribieron.`);
    expect((await call(`/invitations/${a.token}`)).json).toMatchObject({ invitedByOrg: firm, invitedByDomain: null });
    expect((await call(`/org-invitations/${team.token}`)).json).toMatchObject({ orgName: firm, orgDomain: null });
    // Un dominio pendiente es lo mismo que nada.
    await prove(ana, `pendiente-${run}.co`, 'pending');
    expect((await call(`/invitations/${a.token}`)).json).toMatchObject({ invitedByDomain: null });
    await prove(ana, `obras-${run}.co`);
    await invite(to('dos'));
    expect((await sent(to('dos')))[0].textContent).toContain(`${firm} comprobó que usa correos @obras-${run}.co.`);
    expect((await call(`/invitations/${a.token}`)).json).toMatchObject({ invitedByDomain: `obras-${run}.co` });
    expect((await call(`/org-invitations/${team.token}`)).json).toMatchObject({ orgDomain: `obras-${run}.co` });
    // Quien está a su nombre no invita de parte de ninguna empresa.
    await pool.query('UPDATE organizations SET solo = true WHERE id = $1', [ana.orgId]);
    const c = await invite(to('tres'));
    expect((await sent(to('tres')))[0].textContent).toContain('AnaCorreo está en chaggu a su nombre, no de parte de una empresa.');
    const seen = (await call(`/invitations/${c.token}`)).json;
    expect([seen.invitedByOrg, 'invitedByDomain' in seen]).toEqual(['', false]);
    // Sus grupos propios viven en un espacio que se llama como ella: el correo dice el grupo, y no «te invitó a AnaCorreo».
    await ok(ana, '/groups', { name: 'Paseo', target: { kind: 'org', orgId: ana.orgId }, memberIds: [], inviteEmails: [to('cuatro')], inviteRole: 'guest' });
    const [mine] = await sent(to('cuatro'));
    expect(mine.subject).toBe('AnaCorreo te invitó a Paseo en chaggu');
    expect(mine.htmlContent).toContain('te invitó al grupo <b>Paseo</b>');
    expect(mine.htmlContent).not.toContain('distintas empresas');
  });

  it('sin comprobar su dominio una empresa manda 20 al día; al pasarse se le dice, y no queda nada a medias', async () => {
    const eva = await signup('EvaTope'), g = await ok(eva, '/groups', company('Primero'));
    const some = (n: number, tag: string) => Array.from({ length: n }, (_, i) => to(`${tag}${i}`));
    expect(await ok(eva, '/groups', company('Con quince', { inviteEmails: some(15, 'a') }))).toMatchObject({ invited: 15 });
    // Los de demostración no salen y no gastan. Reenviar sí.
    await ok(eva, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], email: `demo.${run}@example.com` });
    const last = await ok<{ id: string }>(eva, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], email: to('b') });
    await pool.query("UPDATE invitations SET email_sent_at = now() - interval '5 minutes' WHERE id = $1", [last.id]);
    await ok(eva, `/workspaces/${g.workspaceId}/invitations/${last.id}/resend`, {}, 'POST');
    expect(await spent(eva)).toBe(17);
    // Quedan tres: un grupo con cuatro no nace, ni salen tres de esos correos.
    const no = await fails(eva, 429, '/groups', company('No cabe', { inviteEmails: some(4, 'c') }));
    expect(no.error).toMatchObject({ code: 'invite_limit', details: { limit: 20 }, message: expect.stringContaining('Mientras tu empresa no compruebe su dominio puede mandar 20 invitaciones por correo al día') });
    expect([await groups(eva), await sent(to('c0')), await spent(eva)]).toEqual([['Primero', 'Con quince'], [], 17]);
    expect(await ok(eva, '/groups', company('Con tres', { inviteEmails: some(3, 'c') }))).toMatchObject({ invited: 3 });
    expect((await fails(eva, 429, `/organizations/${eva.orgId}/invitations`, { email: to('d'), role: 'member' })).error.code).toBe('invite_limit');
    expect((await pool.query('SELECT 1 FROM org_invitations WHERE org_id = $1', [eva.orgId])).rowCount).toBe(0);
    // El enlace para compartir no es un correo.
    await ok(eva, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], multiUse: true });
    // Con el dominio comprobado son 200. Y al otro día vuelve a empezar.
    await prove(eva, `evatope-${run}.co`);
    await ok(eva, `/organizations/${eva.orgId}/invitations`, { email: to('d'), role: 'member' });
    await pool.query('UPDATE invite_mail_days SET sent = 200 WHERE key = $1', [`org:${eva.orgId}`]);
    expect((await fails(eva, 429, `/organizations/${eva.orgId}/invitations`, { email: to('e'), role: 'member' })).error).toMatchObject({ details: { limit: 200 }, message: expect.stringContaining('Tu empresa puede mandar 200') });
    await pool.query('UPDATE invite_mail_days SET day = day - 1 WHERE key = $1', [`org:${eva.orgId}`]);
    await ok(eva, `/organizations/${eva.orgId}/invitations`, { email: to('e'), role: 'member' });
    expect(await spent(eva)).toBe(1);
    // A quien está a su nombre no se le habla de «tu empresa».
    await pool.query('DELETE FROM org_domains WHERE org_id = $1', [eva.orgId]); await pool.query('UPDATE organizations SET solo = true WHERE id = $1', [eva.orgId]); await pool.query('UPDATE invite_mail_days SET sent = 20 WHERE key = $1', [`org:${eva.orgId}`]);
    expect((await fails(eva, 429, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], email: to('f') })).error).toMatchObject({ details: { limit: 20 }, message: expect.stringContaining('A tu nombre puedes mandar 20') });
  });

  it('muchas a la vez tampoco se pasan del tope', async () => {
    const leo = await signup('LeoTope'), g = await ok(leo, '/groups', company('Obra'));
    await pool.query(`INSERT INTO invite_mail_days (key, day, sent) VALUES ($1, ${today}, 15)`, [`org:${leo.orgId}`]);
    const all = await Promise.all(Array.from({ length: 9 }, (_, i) => call(`/workspaces/${g.workspaceId}/invitations`, { token: leo.token, body: { role: 'member', conversationIds: [g.conversationId], email: to(`junto${i}`) } })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 429, 429, 429, 429]);
  });

  it('una empresa por cada subdominio no da más: entre todas las de un dominio son 200', async () => {
    const root = `raiz-${run}.co`, two = [await signup('SubUno'), await signup('SubDos')], other = await signup('SubOtra');
    await prove(two[0]!, `norte.${root}`); await prove(two[1]!, `sur.${root}`); await prove(other, `otra-${run}.co`);
    const add = (a: Actor, who: string) => call(`/organizations/${a.orgId}/invitations`, { token: a.token, body: { email: to(who), role: 'member' } });
    expect((await add(two[0]!, 'sub1')).status).toBe(200);
    await pool.query(`UPDATE invite_mail_days SET sent = 199 WHERE key = $1 AND day = ${today}`, [`site:${root}`]);
    expect((await add(two[1]!, 'sub2')).status).toBe(200);
    // Ninguna de las dos ha llegado a su tope: es el del dominio.
    const no = await add(two[0]!, 'sub3');
    expect([no.status, no.json.error, await spent(two[0]!), await spent(two[1]!)]).toEqual([429, expect.objectContaining({ code: 'invite_limit', message: `Entre todas las empresas de ${root} pueden mandar 200 invitaciones por correo al día, y ya no alcanza para esta. Comparte un enlace o sigue mañana.`, details: { limit: 200 } }), 1, 1]);
    expect((await add(other, 'sub3')).status).toBe(200);
  });

  it('una misma persona recibe hasta diez al día, vengan de donde vengan; después queda el enlace', async () => {
    const two = [await signup('AunaUno'), await signup('AunaDos')], who = to('buzon', 'persona-pruebas.co');
    const all: any[] = [];
    for (let i = 0; i < 14; i += 2) all.push(...await Promise.all(two.map((a, n) => ok(a, '/groups', company(`Grupo ${i + n}`, { inviteEmails: [n ? who : who.replace('@', `+${i}@`)] })))));
    const got = async () => ((await (await fetch(`${BREVO}/sent`)).json()) as any[]).filter((m) => m.to[0].email.startsWith(`buzon.${run}`)).length;
    // El grupo nace igual, y quien lo crea recibe el enlace de esa persona, que sirve.
    const left = all.flatMap((g) => g.unsent ?? []);
    expect([await got(), left.length, (await call(`/invitations/${left[0].url.split('/invite/')[1]}`)).json.valid]).toEqual([10, 4, true]);
    const direct = await ok(two[0]!, `/organizations/${two[0]!.orgId}/invitations`, { email: who, role: 'member' });
    expect([direct.emailSent, direct.emailStatus, await got()]).toEqual([false, 'skipped', 10]);
    // En la base queda una huella, no a quién.
    expect((await pool.query('SELECT 1 FROM invite_mail_days WHERE key LIKE $1', ['%persona-pruebas%'])).rowCount).toBe(0);
  });

  it('a una comunidad se invita a una comunidad', async () => {
    const mia = await signup('MiaComunidad'), c = await ok<{ id: string; conversationIds: string[] }>(mia, '/communities', { name: 'Vecinos', memberIds: [], groups: [{ name: 'General', access: 'everyone' }] });
    await ok(mia, `/workspaces/${c.id}/invitations`, { role: 'member', conversationIds: c.conversationIds, email: to('vecina') });
    const [m] = await sent(to('vecina'));
    expect([m.subject, m.htmlContent.includes('te invitó a la comunidad <b>Vecinos</b>'), /espacio compartido|distintas empresas/.test(m.htmlContent)]).toEqual(['MiaComunidad te invitó a Vecinos en chaggu', true, false]);
  });

  it('un id que no existe o está mal escrito es «no encontrado», no un error del servidor', async () => {
    const ida = await signup('IdaIds'), g = await ok(ida, '/groups', company('Obra')), nadie = '00000000-0000-4000-8000-000000000000';
    for (const [path, body, method] of [
      ['/organizations/no-es-un-id/invitations', { role: 'member', multiUse: true }, 'POST'], ['/workspaces/no-es-un-id/invitations', { role: 'member', conversationIds: [g.conversationId], multiUse: true }, 'POST'],
      ['/organizations/no-es-un-id/invitations', undefined, 'GET'], ['/workspaces/no-es-un-id/invitations', undefined, 'GET'],
      ...[['organizations', ida.orgId], ['workspaces', g.workspaceId]].flatMap(([kind, id]) => ['no-es-un-id', nadie].flatMap((inv) => [[`/${kind}/${id}/invitations/${inv}/resend`, {}, 'POST'], [`/${kind}/${id}/invitations/${inv}`, undefined, 'DELETE']])),
    ] as [string, object | undefined, string][]) expect([path, method, (await call(path, { token: ida.token, body, method })).status]).toEqual([path, method, 404]);
  });

  it('si un correo no sale, el grupo queda y quien lo crea recibe el enlace de esa persona, que sirve', async () => {
    const ines = await signup('InesNoSale'), bad = to('rebota'), good = to('llega');
    const g = await ok(ines, '/groups', company('Diseño', { inviteEmails: [bad, good, bad.toUpperCase()] }));
    expect(g).toEqual({ workspaceId: expect.any(String), conversationId: expect.any(String), invited: 2, unsent: [{ email: bad, url: expect.stringMatching(/\/invite\/[\w-]+$/) }] });
    expect(await sent(good)).toHaveLength(1);
    const token = g.unsent[0].url.split('/invite/')[1];
    expect((await call(`/invitations/${token}`)).json).toMatchObject({ valid: true, email: bad, groupNames: ['Diseño'] });
    // Cuando salen todos no se dice nada.
    expect(await ok(ines, '/groups', company('Otro', { inviteEmails: [to('llega2')] }))).not.toHaveProperty('unsent');
  });

  it('al reenviar contesta con el enlace nuevo, salga o no el correo, y el de antes deja de servir', async () => {
    const rosa = await signup('RosaReenvia'), g = await ok(rosa, '/groups', company('Obra'));
    const again = async (base: string, path: string, first: { id: string; token: string }) => {
      const r = await ok<{ token: string; url: string; emailSent: boolean }>(rosa, `${base}/${first.id}/resend`, {}, 'POST');
      expect(r.url.endsWith(encodeURIComponent(r.token)) && r.token !== first.token).toBe(true);
      expect([(await call(`${path}/${r.token}`)).json.valid, (await call(`${path}/${first.token}`)).status]).toEqual([true, 404]);
      return r;
    };
    const W = `/workspaces/${g.workspaceId}/invitations`, O = `/organizations/${rosa.orgId}/invitations`;
    const one = await again(W, '/invitations', await ok(rosa, W, { role: 'member', conversationIds: [g.conversationId], email: to('rebota.w') }));
    const two = await again(O, '/org-invitations', await ok(rosa, O, { role: 'member', email: to('rebota.o') }));
    expect([one.emailSent, one.url.includes('/invite/'), two.emailSent, two.url.includes('/signup?org=')]).toEqual([false, true, false, true]);
    const ok1 = await ok<{ id: string; token: string }>(rosa, W, { role: 'member', conversationIds: [g.conversationId], email: to('si.w') });
    await pool.query("UPDATE invitations SET email_sent_at = now() - interval '5 minutes' WHERE id = $1", [ok1.id]);
    expect((await again(W, '/invitations', ok1)).emailSent).toBe(true);
  });

  it('un correo que nadie ha confirmado no se casa con esa cuenta: a ese buzón le llega el enlace', async () => {
    const olga = await signup('OlgaCasa'), pepe = await colleague(olga, 'PepeSinConfirmar'), email = `pepe.${run}@buzon-pruebas.co`;
    await pool.query('UPDATE users SET email = $2 WHERE id = $1', [pepe.id, email]);
    const g = await ok(olga, '/groups', { name: 'Interno', target: { kind: 'org' }, memberIds: [pepe.id] });
    // Está en el equipo y en ese espacio, pero ese correo lo pudo escribir cualquiera.
    const made = await ok(olga, '/groups', { name: 'Reservado', target: { kind: 'org' }, memberIds: [], inviteEmails: [email] });
    expect([made.invited, await chat(pepe, made.conversationId)]).toEqual([1, undefined]);
    expect((await sent(email))).toHaveLength(1);
    for (const path of [`/organizations/${olga.orgId}/invitations`, `/workspaces/${g.workspaceId}/invitations`]) {
      expect((await ok(olga, path, { email, role: path.startsWith('/org') ? 'member' : 'guest', ...(path.startsWith('/org') ? {} : { conversationIds: [g.conversationId] }) })).emailSent).toBe(true);
    }
    // En Administrar empresa sigue pendiente: a quien tiene el buzón le falta aceptarla.
    const pending = async () => (await ok(olga, `/organizations/${olga.orgId}/admin`)).invitations.map((i: { email: string }) => i.email);
    expect(await pending()).toEqual([email]);
    // Con el correo confirmado sí es él: ya está, y se suma de una vez.
    await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [pepe.id]);
    expect(await pending()).toEqual([]);
    for (const path of [`/organizations/${olga.orgId}/invitations`, `/workspaces/${g.workspaceId}/invitations`]) {
      expect((await fails(olga, 409, path, { email, role: path.startsWith('/org') ? 'member' : 'guest', ...(path.startsWith('/org') ? {} : { conversationIds: [g.conversationId] }) })).error.code).toBe('already_member');
    }
    const direct = await ok(olga, '/groups', { name: 'Con Pepe', target: { kind: 'org' }, memberIds: [], inviteEmails: [email.toUpperCase()] });
    expect([direct.invited, !!(await chat(pepe, direct.conversationId)), (await sent(email)).length]).toEqual([1, true, 3]);
  });
});
