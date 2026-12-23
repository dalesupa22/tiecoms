/**
 * De quién es un dominio (docs/REGISTRO.md). Queda comprobado si prueba un correo de él la misma persona que lo escribió. Si lo prueba alguien que
 * llega, entra a su nombre y escoge: es la mía (y entra o pide que la sumen) o no lo es (y abre la suya). Mientras no escoja, a esa empresa no se le
 * dice quién es, y ni invitarla ni agregarla le da el dominio.
 *   DATABASE_URL=… API_URL=… npx vitest run test/company-match.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthResult } from '@tiecoms/contracts';
import { brevo, mailOff, mailOn, mailsTo, mailTo } from './inbox.ts';
import { boot, call, fails, localDb, ok, run, type Actor } from './social-help.ts';

const auth = await import('../src/modules/auth.ts'), sso = await import('../src/modules/sso.ts'), { pool } = await import('../src/db.ts');
const { deleteAccount } = await import('../src/modules/account.ts'), { answerMatch: answer, answerRequest, companyMatch } = await import('../src/modules/company-match.ts'), { addDomain, listDomains, setJoinPolicy, verifyDomain } = await import('../src/modules/domains.ts'), { getAdmin } = await import('../src/modules/company.ts');
const { forgotPassword, resetPassword } = await import('../src/modules/password.ts');

const device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'web' as const, contract: '2026-09-23' });
const at = (who: string, domain: string) => `${who}.${run}@${domain}`;
const actor = (r: AuthResult): Actor => ({ token: r.accessToken, id: r.user.id, orgId: r.user.primaryOrgId!, name: r.user.name });
/** Una empresa de antes: nació escribiendo el correo, sin probarlo, y su dominio quedó pendiente. */
async function oldCompany(name: string, domain: string): Promise<Actor> {
  process.env.SIGNUP_MODE = 'open'; mailOff();
  const r = await auth.signup({ name, email: at(name.toLowerCase(), domain), orgName: `${name} SAS`, password: 'clave-segura-123', device: device() } as Parameters<typeof auth.signup>[0]);
  process.env.SIGNUP_MODE = 'corporate';
  return actor(r);
}
/** Entra con Google (`hd`: el dominio que maneja su empresa ahí). Devuelve su sesión. */
async function google(email: string, x: { hd?: string; name?: string; subject?: string } = {}): Promise<Actor> {
  const id = await sso.resolveUser({ provider: 'google', subject: x.subject ?? `g-${randomUUID()}`, tenant: x.hd ?? null, email, emailVerified: true,
    domainProof: x.hd ? { provider: 'google', tenant: x.hd } : null, name: x.name ?? 'Llega Nueva' }, {});
  const { tx } = await import('../src/db.ts');
  return actor(await tx(async (c) => { const s = await auth.createSession(c, id, device()); return auth.result(c, id, s.sessionId, s.refreshToken); }));
}
const status = async (orgId: string) => (await pool.query('SELECT domain, status FROM org_domains WHERE org_id = $1 ORDER BY domain', [orgId])).rows.map((r) => `${r.domain} ${r.status}`);
const org = async (id: string) => (await pool.query('SELECT o.id, o.name, o.solo, o.google_hd, m.role FROM users u JOIN organizations o ON o.id = u.primary_org_id JOIN organization_memberships m ON m.org_id = o.id AND m.user_id = u.id WHERE u.id = $1', [id])).rows[0];
/** Contesta por la empresa que ve en ese momento. */
const answerMatch = async (userId: string, say: { mine: boolean; orgName?: string }) => answer(userId, { orgId: (await companyMatch(userId)).match?.orgId ?? randomUUID(), ...say });
/** Crea su cuenta con contraseña y la confirma. `join`: lo que escoge, si le preguntan. */
async function withMail(email: string, x: { name?: string; orgName?: string; join?: boolean } = {}): Promise<Actor> {
  mailOn();
  await auth.signup({ name: x.name ?? 'Llega Nueva', email, orgName: x.orgName, password: 'clave-segura-123', device: device() } as Parameters<typeof auth.signup>[0]).catch(() => {});
  return actor(await auth.confirmSignup({ token: (await mailTo(email, mailsTo(email).length || 1)).token, device: device(), password: 'clave-segura-123', join: x.join }));
}
/** Invita a esa persona al equipo. Devuelve el enlace, que el API le contesta a quien invita. */
const inviteTo = async (a: Actor, email: string, role: 'member' | 'admin' = 'member') => (await ok<{ token: string }>(a, `/organizations/${a.orgId}/invitations`, { role, email })).token;
/** Quiénes piden entrar, como lo ve quien administra (sin nadie esperando no viene la lista). */
const asked = async (admin: Actor) => (await getAdmin(admin.id, admin.orgId)).requests ?? [];

describe.skipIf(!localDb)('de quién es el dominio', () => {
  let n = 0;
  const fresh = (what = 'dudosa') => `${what}${++n}-${run}.com`;
  beforeEach(() => { process.env.SIGNUP_MODE = 'corporate'; mailOff(); });
  afterAll(() => { delete process.env.SIGNUP_MODE; mailOff(); brevo.close(); });

  it('si quien lo escribió prueba un correo de ese dominio, queda comprobado', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain);
    expect(await status(ana.orgId)).toEqual([`${domain} pending`]);
    // Google lo verificó alguna vez: no dice que hoy sea de esa empresa.
    await expect(google(at('ana', domain))).rejects.toMatchObject({ code: 'sso_link_unproven' });
    expect(await status(ana.orgId)).toEqual([`${domain} pending`]);
    const back = await google(at('ana', domain), { hd: domain });
    expect([back.id, await status(ana.orgId)]).toEqual([ana.id, [`${domain} idp`]]);
    expect((await boot(back)).organizations.find((o) => o.id === ana.orgId)).toMatchObject({ mailDomain: domain });
    // Quien ya entraba con Google, también: la empresa puso el dominio después.
    const other = fresh(), subject = `g-${randomUUID()}`, beto = await google(at('beto', other), { hd: other, subject });
    await pool.query("UPDATE org_domains SET status = 'pending', verified_at = NULL WHERE org_id = $1", [beto.orgId]);
    await google(at('beto', other), { hd: other, subject });
    expect(await status(beto.orgId)).toEqual([`${other} idp`]);
  });

  it('que otra empresa también lo haya escrito no impide comprobar el propio; el de una universidad solo se comprueba por DNS', async () => {
    const domain = fresh(), beto = await oldCompany('Beto', fresh());
    await addDomain(beto.id, beto.orgId, domain);
    const ana = await oldCompany('Ana', domain);
    await google(at('ana', domain), { hd: domain });
    expect([await status(ana.orgId), (await status(beto.orgId)).includes(`${domain} pending`)]).toEqual([[`${domain} idp`], true]);
    const campus = `u${++n}-${run}.edu.co`, deca = await oldCompany('Deca', fresh());
    await addDomain(deca.id, deca.orgId, campus);
    // Un estudiante entra a su nombre, y ni a él le preguntan ni a la universidad la comprueban.
    const estu = await google(at('estu', campus), { hd: campus, name: 'Estu' });
    expect([await org(estu.id), await companyMatch(estu.id)]).toEqual([expect.objectContaining({ solo: true }), { match: null }]);
    expect(await status(deca.orgId)).toContain(`${campus} pending`);
  });

  it('escribir el dominio de otra empresa e invitar a su gente no se lo da: ni con Google, ni con el correo, ni recuperando una cuenta que le abrieron', async () => {
    const domain = fresh('victima'), malo = await oldCompany('Malo', fresh());
    await addDomain(malo.id, malo.orgId, domain);
    const pending = async () => expect(await status(malo.orgId)).toContain(`${domain} pending`);
    const invited = { orgId: malo.orgId, orgName: 'Malo SAS', domain, proven: false, invited: true, enters: true, opens: true, asked: false, declined: false };
    // Con Google queda a su nombre, y el inicio le dice quién la invitó y que no ha comprobado nada.
    const gerente = at('gerente', domain); await inviteTo(malo, gerente);
    const g = await google(gerente, { hd: domain, name: 'Gerente' });
    expect([await org(g.id), (await companyMatch(g.id)).match]).toEqual([expect.objectContaining({ solo: true, name: 'Gerente' }), invited]); await pending();
    // Quien sí entra a esa empresa tampoco le lleva el dominio: la siguiente colega escoge igual.
    const una = at('una', domain); await inviteTo(malo, una);
    expect((await withMail(una, { join: true })).orgId).toBe(malo.orgId); await pending();
    await google(una, { hd: domain }); await pending();
    // Le abre la cuenta a otra con el enlace que el API le devuelve al invitar. Cuando ella la recupera, con Google o cambiando la contraseña, tampoco.
    for (const [who, back] of [['dos', (e: string) => google(e, { hd: domain })], ['tres', async (e: string) => {
      mailOn(); await forgotPassword({ email: e }, `198.51.100.${++n}-${run}`);
      return actor(await resetPassword({ token: (await mailTo(e, mailsTo(e).length || 1)).token, password: 'la-que-yo-quiero-2', device: device() }));
    }]] as const) {
      const email = at(who, domain), token = await inviteTo(malo, email, 'admin'); mailOff();
      const opened = actor(await auth.signup({ name: 'Otra', email, orgInviteToken: token, password: 'la-del-atacante-1', device: device() } as Parameters<typeof auth.signup>[0]));
      // Ni aunque el dominio lo escriba esa misma cuenta, que hasta ahora maneja él.
      await addDomain(opened.id, malo.orgId, domain);
      expect((await back(email)).id).toBe(opened.id); await pending();
    }
    // La dueña de verdad abre la suya, y con eso queda comprobado para ella.
    expect(await answerMatch(g.id, { mine: false, orgName: 'Banco de Verdad' })).toMatchObject({ done: 'created', match: null });
    expect([await org(g.id), await status((await org(g.id)).id)]).toEqual([expect.objectContaining({ name: 'Banco de Verdad', solo: false, role: 'owner' }), [`${domain} idp`]]);
    // De ahí en adelante su gente llega a la de ella, aunque la hayan invitado a la otra.
    const cuatro = at('cuatro', domain); await inviteTo(malo, cuatro);
    expect((await google(cuatro, { hd: domain })).orgId).toBe((await org(g.id)).id);
  });

  it('si la que lo invitó no comprobó ese dominio y otra dice tenerlo, le pregunta por la primera y después por la otra', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), malo = await oldCompany('Malo', fresh());
    await inviteTo(malo, at('nora', domain));
    const nora = await google(at('nora', domain), { hd: domain });
    expect((await companyMatch(nora.id)).match).toMatchObject({ orgId: malo.orgId, invited: true, enters: true, opens: false });
    expect(await answerMatch(nora.id, { mine: false })).toEqual({ match: { orgId: ana.orgId, orgName: 'Ana SAS', domain, proven: false, invited: false, enters: false, opens: true, asked: false, declined: false } });
    expect(await answerMatch(nora.id, { mine: false, orgName: 'La de Nora' })).toMatchObject({ done: 'created', match: null });
    // Si la que lo invitó tiene adentro a alguien que probó un correo de ahí, es la que más parece la suya: por esa va la pregunta.
    const other = fresh(), eva = await oldCompany('Eva', fresh());
    await inviteTo(eva, at('uno', other)); await withMail(at('uno', other), { join: true });
    await inviteTo(eva, at('dos', other)); await inviteTo(malo, at('dos', other));
    const dos = await google(at('dos', other), { hd: other });
    expect((await companyMatch(dos.id)).match).toMatchObject({ orgId: eva.orgId, invited: true });
    // «Es la mía» con la invitación entra de una, y la invitación queda usada.
    expect(await answerMatch(dos.id, { mine: true })).toEqual({ done: 'joined', orgId: eva.orgId, match: null });
    expect((await org(dos.id)).id).toBe(eva.orgId);
    expect((await pool.query('SELECT accepted_by FROM org_invitations WHERE org_id = $1 AND email = $2', [eva.orgId, at('dos', other)])).rows).toEqual([{ accepted_by: dos.id }]);
  });

  it('una empresa tiene hasta cinco dominios sin comprobar, y al mes dejan de contar si nadie de ahí está adentro', async () => {
    const malo = await oldCompany('Malo', fresh()), apart = Array.from({ length: 8 }, (_, i) => `aparta${i}-${n}-${run}.com`);
    // Uno es el de su correo. Todos a la vez tampoco pasan.
    const out = await Promise.all(apart.map((d) => addDomain(malo.id, malo.orgId, d).then(() => 'quedó', (e) => e.code as string)));
    expect([out.filter((x) => x === 'quedó').length, out.filter((x) => x === 'domain_limit').length]).toEqual([4, 4]);
    const full = await fails(malo, 409, `/organizations/${malo.orgId}/domains`, { domain: `otro-${run}.com` });
    expect(full.error).toMatchObject({ code: 'domain_limit', message: 'Tu empresa ya tiene 5 dominios sin comprobar. Comprueba uno antes de agregar otro.', details: { limit: 5 } });
    // Volver a escribir uno que ya tiene no es otro.
    const [one, two] = apart.filter((_, i) => out[i] === 'quedó') as [string, string];
    await addDomain(malo.id, malo.orgId, one);
    const age = (d: string) => pool.query("UPDATE org_domains SET created_at = created_at - interval '31 days' WHERE org_id = $1 AND domain = $2", [malo.orgId, d]);
    expect((await companyMatch((await google(at('ya', one), { hd: one })).id)).match).toMatchObject({ orgId: malo.orgId });
    await age(one); await age(two);
    // La primera persona de ahí abre la suya, como si nadie lo hubiera escrito.
    expect(await org((await google(at('primera', two), { hd: two })).id)).toMatchObject({ solo: false, role: 'owner' });
    await addDomain(malo.id, malo.orgId, `otro-${run}.com`);
    // El de una empresa de antes, con su gente adentro, sigue contando.
    const domain = fresh(), ana = await oldCompany('Ana', domain);
    await pool.query("UPDATE org_domains SET created_at = created_at - interval '90 days' WHERE org_id = $1", [ana.orgId]);
    expect((await companyMatch((await google(at('nora', domain), { hd: domain })).id)).match).toMatchObject({ orgId: ana.orgId });
  });

  it('quien dijo que no era su empresa y se arrepiente entra desde el inicio', async () => {
    const domain = fresh('firme'), ana = await withMail(at('ana', domain), { name: 'Ana' }), nora = await withMail(at('nora', domain), { name: 'Nora' });
    expect([await status(ana.orgId), (await org(nora.id)).solo]).toEqual([[`${domain} email`], true]);
    const match = { orgId: ana.orgId, orgName: `Firme${n}-${run}`, domain, proven: true, invited: false, enters: true, opens: false, asked: false, declined: false };
    expect((await companyMatch(nora.id)).match).toEqual(match);
    // La que pide invitación, se le pide; y quien probó su correo hace más de un mes pudo haber dejado la empresa.
    await setJoinPolicy(ana.id, ana.orgId, 'invite'); expect((await companyMatch(nora.id)).match).toEqual({ ...match, enters: false }); await setJoinPolicy(ana.id, ana.orgId, 'auto');
    await pool.query("UPDATE company_matches SET proved_at = now() - interval '31 days' WHERE user_id = $1", [nora.id]);
    expect((await companyMatch(nora.id)).match).toEqual({ ...match, enters: false });
    // Volver a entrar con Google lo prueba hoy.
    await google(at('nora', domain), { hd: domain });
    expect(await answerMatch(nora.id, { mine: true })).toEqual({ done: 'joined', orgId: ana.orgId, match: null });
    expect([(await org(nora.id)).id, await asked(ana)]).toEqual([ana.orgId, []]);
    // A quien dice que no, no se le pregunta más por esa, ni al volver a entrar.
    const leo = await withMail(at('leo', domain), { name: 'Leo' });
    expect(await answerMatch(leo.id, { mine: false })).toEqual({ match: null });
    await google(at('leo', domain), { hd: domain });
    expect([await companyMatch(leo.id), (await org(leo.id)).solo]).toEqual([{ match: null }, true]);
    expect((await call('/me/company-match', { token: leo.token, body: { mine: true, orgId: ana.orgId } })).json.error.details).toEqual({ reason: 'match_gone' });
  });

  it('quien llega y lo prueba entra a su nombre y ve quién dice tenerlo; a esa empresa no se le dice nada', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), nora = await google(at('nora', domain), { hd: domain, name: 'Nora Díaz' });
    expect(await org(nora.id)).toMatchObject({ name: 'Nora Díaz', solo: true });
    expect(await ok(nora, '/me/company-match')).toEqual({ match: { orgId: ana.orgId, orgName: 'Ana SAS', domain, proven: false, invited: false, enters: false, opens: true, asked: false, declined: false } });
    expect(await status(ana.orgId)).toEqual([`${domain} pending`]);
    const seen = JSON.stringify([await boot(ana), await getAdmin(ana.id, ana.orgId), (await pool.query('SELECT payload FROM outbox WHERE payload::text LIKE $1', [`%${ana.id}%`])).rows]);
    expect([seen.includes(nora.id), seen.includes('Nora'), await asked(ana)]).toEqual([false, false, []]);
    // Con contraseña es lo mismo: confirma el correo y le preguntan.
    const raul = await withMail(at('raul', domain), { name: 'Raúl' });
    expect([await org(raul.id), (await companyMatch(raul.id)).match]).toEqual([expect.objectContaining({ solo: true }), expect.objectContaining({ orgId: ana.orgId, proven: false })]);
    // A quien ya está en una empresa no le preguntan nada.
    expect(await companyMatch(ana.id)).toEqual({ match: null });
  });

  it('«es la mía»: les llega a quienes administran y la agregan; eso no comprueba el dominio', async () => {
    const domain = fresh(); let ana = await oldCompany('Ana', domain);
    process.env.SIGNUP_MODE = 'open';
    const { token } = await auth.createOrgInvitation(ana.id, ana.orgId, { role: 'member', expiresInDays: 7, multiUse: true } as Parameters<typeof auth.createOrgInvitation>[2]);
    const mate = actor(await auth.signup({ name: 'Colega', email: `colega.${n}.${run}@gmail.com`, orgInviteToken: token, password: 'clave-segura-123', device: device() } as Parameters<typeof auth.signup>[0]));
    process.env.SIGNUP_MODE = 'corporate'; mailOn();
    const nora = await google(at('nora', domain), { hd: domain, name: 'Nora Díaz' });
    expect(await answerMatch(nora.id, { mine: true })).toEqual({ done: 'asked', orgId: ana.orgId, match: { orgId: ana.orgId, orgName: 'Ana SAS', domain, proven: false, invited: false, enters: false, opens: true, asked: true, declined: false } });
    // Pedirlo dos veces no manda dos correos.
    expect(await answerMatch(nora.id, { mine: true })).toMatchObject({ done: 'asked' });
    const m = await mailTo(at('ana', domain));
    expect([m.tag, m.subject, m.text.includes(`/empresa/${ana.orgId}`), m.text.includes(`@${domain}`)]).toEqual(['join-request', 'Nora Díaz pide entrar a Ana SAS en chaggu', true, true]);
    expect(mailsTo(`colega.${n}.${run}@gmail.com`)).toEqual([]);
    // Y si tienen chaggu abierto, les aparece sin recargar.
    const { rows: told } = await pool.query("SELECT payload->'userIds' AS who FROM outbox WHERE topic = 'account.event' AND payload->'event'->>'reason' = 'org.join_requested' AND payload->'userIds' ? $1", [ana.id]);
    expect(told).toEqual([{ who: [ana.id] }]);
    const request = { userId: nora.id, name: 'Nora Díaz', email: at('nora', domain), avatarUrl: null, domain, askedAt: expect.any(String) };
    expect(await asked(ana)).toEqual([request]);
    expect((await getAdmin(mate.id, mate.orgId)).requests).toBeUndefined();
    // Todavía no está adentro, y solo quien administra contesta.
    expect((await org(nora.id)).solo).toBe(true);
    await fails(mate, 403, `/organizations/${ana.orgId}/requests/${nora.id}`, { accept: true });
    await fails(nora, 404, `/organizations/${ana.orgId}/requests/${nora.id}`, { accept: true });
    expect(await ok(ana, `/organizations/${ana.orgId}/requests/${nora.id}`, { accept: true })).toEqual({ status: 'added' });
    expect(await org(nora.id)).toMatchObject({ id: ana.orgId, role: 'member' });
    expect([await status(ana.orgId), await asked(ana), await companyMatch(nora.id)]).toEqual([[`${domain} pending`], [], { match: null }]);
    // Ni cuando Nora vuelve a entrar con Google: el dominio lo escribió Ana, y lo comprueba ella.
    await google(at('nora', domain), { hd: domain }); expect(await status(ana.orgId)).toEqual([`${domain} pending`]);
    // Y como lo escribió antes de probar su correo y hay alguien más adentro que no ha probado el suyo, le toca volver a escribirlo: esa cuenta la pudo abrir otro.
    ana = await google(at('ana', domain), { hd: domain }); expect(await status(ana.orgId)).toEqual([`${domain} pending`]);
    await ok(ana, `/organizations/${ana.orgId}/domains`, { domain });
    await google(at('ana', domain), { hd: domain }); expect(await status(ana.orgId)).toEqual([`${domain} idp`]);
    expect((await boot(ana)).people.some((p) => p.id === nora.id)).toBe(true);
    expect((await fails(ana, 409, `/organizations/${ana.orgId}/requests/${nora.id}`, { accept: true })).error.details).toEqual({ reason: 'request_gone' });
  });

  it('si le dicen que no, lo sabe y puede volver a pedirlo al otro día', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), nora = await google(at('nora', domain), { hd: domain });
    await answerMatch(nora.id, { mine: true });
    expect(await answerRequest(ana.id, ana.orgId, nora.id, false)).toEqual({ status: 'declined' });
    expect([await asked(ana), (await companyMatch(nora.id)).match, (await org(nora.id)).solo]).toEqual([[], expect.objectContaining({ asked: false, declined: true }), true]);
    const again = await fails(nora, 409, '/me/company-match', { mine: true, orgId: ana.orgId });
    expect([again.error.message, again.error.details]).toEqual([expect.stringContaining('Ana SAS contestó que no'), { reason: 'match_declined', orgName: 'Ana SAS' }]);
    await pool.query("UPDATE company_matches SET declined_at = declined_at - interval '25 hours' WHERE user_id = $1", [nora.id]);
    expect(await answerMatch(nora.id, { mine: true })).toMatchObject({ done: 'asked', match: { asked: true, declined: false } });
    expect(await asked(ana)).toHaveLength(1);
    // Aunque después la empresa compruebe el dominio, a quien le dijeron que no tampoco entra sin que la agreguen.
    await answerRequest(ana.id, ana.orgId, nora.id, false);
    await verifyDomain(ana.id, ana.orgId, domain, async () => [[(await listDomains(ana.id, ana.orgId))[0]!.txtValue]]);
    expect((await companyMatch(nora.id)).match).toMatchObject({ proven: true, declined: true });
    await expect(answerMatch(nora.id, { mine: true })).rejects.toMatchObject({ details: { reason: 'match_declined' } });
    expect((await org(nora.id)).solo).toBe(true);
  });

  it('«no es la mía»: su organización pasa a ser empresa con ese dominio, y la otra pierde ese pendiente', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), nora = await google(at('nora', domain), { hd: domain, name: 'Nora' }), own = (await org(nora.id)).id;
    expect(await ok(nora, '/me/company-match', { mine: false, orgId: ana.orgId, orgName: 'Textiles Nora' })).toEqual({ done: 'created', orgId: own, match: null });
    expect(await org(nora.id)).toEqual({ id: own, name: 'Textiles Nora', solo: false, google_hd: domain, role: 'owner' });
    expect([await status(own), await status(ana.orgId), await listDomains(ana.id, ana.orgId)]).toEqual([[`${domain} idp`], [], []]);
    // Y sus colegas se suman a la suya.
    expect((await google(at('otra', domain), { hd: domain })).orgId).toBe(own);
    expect((await fails(nora, 409, '/me/company-match', { mine: false, orgId: ana.orgId })).error.details).toEqual({ reason: 'match_gone' });
    // Sin escribir un nombre, el que había puesto al registrarse; si no puso, el que sale del correo.
    const named = fresh(), sin = fresh('sinnombre');
    await oldCompany('Ana', named); await oldCompany('Ana', sin);
    const raul = await withMail(at('raul', named), { name: 'Raúl', orgName: 'Raúl y Cía' }), luz = await google(at('luz', sin), { hd: sin });
    await answerMatch(raul.id, { mine: false }); await answerMatch(luz.id, { mine: false });
    expect([(await org(raul.id)).name, (await boot(raul)).me.company ?? null, (await org(luz.id)).name]).toEqual(['Raúl y Cía', null, `Sinnombre${n}-${run}`]);
  });

  it('quien borra su cuenta deja de pedir, y no queda nada de lo que había dicho', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), nora = await google(at('nora', domain), { hd: domain });
    await answerMatch(nora.id, { mine: true });
    expect(await asked(ana)).toHaveLength(1);
    await pool.query("INSERT INTO password_resets (user_id, email_key, ip_key, expires_at) VALUES ($1,'x','x',now())", [nora.id]);
    await pool.query("INSERT INTO signup_confirmations (email, name, password_hash, token_hash, expires_at) VALUES ($1,'Nora','h',sha256($2::bytea),now())", [at('nora', domain), Buffer.from(nora.id)]);
    await deleteAccount(nora.id, { confirmEmail: at('nora', domain) });
    expect(await asked(ana)).toEqual([]);
    const { rows } = await pool.query('SELECT (SELECT count(*)::int FROM company_matches WHERE user_id = $1) AS a, (SELECT count(*)::int FROM password_resets WHERE user_id = $1) AS b, (SELECT count(*)::int FROM signup_confirmations WHERE email = $2) AS c', [nora.id, at('nora', domain)]);
    expect(rows).toEqual([{ a: 0, b: 0, c: 0 }]);
  });

  it('el DNS le gana a un correo o a Google: quien maneja el dominio lo puede reclamar aunque otra empresa lo haya probado así', async () => {
    const domain = fresh(), nora = await google(at('nora', domain), { hd: domain }), beto = await oldCompany('Beto', fresh()), eva = await oldCompany('Eva', fresh());
    expect(await status(nora.orgId)).toEqual([`${domain} idp`]);
    const { txtValue } = await addDomain(beto.id, beto.orgId, domain);
    // Escribirlo no se lo quita a nadie: hace falta el registro.
    await verifyDomain(beto.id, beto.orgId, domain, async () => [['otra cosa']]);
    expect(await status(nora.orgId)).toEqual([`${domain} idp`]);
    await verifyDomain(beto.id, beto.orgId, domain, async () => [[txtValue]]);
    expect([await status(nora.orgId), (await status(beto.orgId)).includes(`${domain} dns`)]).toEqual([[`${domain} pending`], true]);
    await expect(addDomain(eva.id, eva.orgId, domain)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('ya pertenece a otra empresa') });
  });

  it('si donde lo dicen ya no queda nadie, no se le pregunta: abre la suya', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain);
    await pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [ana.id]);
    const nora = await google(at('nora', domain), { hd: domain });
    expect([await org(nora.id), await companyMatch(nora.id)]).toEqual([expect.objectContaining({ solo: false, role: 'owner' }), { match: null }]);
    expect(await status(nora.orgId)).toEqual([`${domain} idp`]);
  });

  it('si entretanto la empresa lo comprobó, entra de una vez (o pide permiso, si allá se entra invitado)', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), nora = await google(at('nora', domain), { hd: domain }), raul = await google(at('raul', domain), { hd: domain }), eva = await google(at('eva', domain), { hd: domain });
    const { txtValue } = (await listDomains(ana.id, ana.orgId))[0]!;
    await verifyDomain(ana.id, ana.orgId, domain, async () => [[txtValue]]);
    expect((await companyMatch(nora.id)).match).toMatchObject({ orgId: ana.orgId, proven: true });
    expect(await answerMatch(nora.id, { mine: true })).toEqual({ done: 'joined', orgId: ana.orgId, match: null });
    expect(await org(nora.id)).toMatchObject({ id: ana.orgId, role: 'member' });
    await setJoinPolicy(ana.id, ana.orgId, 'invite');
    expect(await answerMatch(raul.id, { mine: true })).toMatchObject({ done: 'asked', match: { proven: true, asked: true } });
    // Con el dominio ya comprobado no puede abrir otra con él: solo deja de preguntarle.
    expect(await answerMatch(eva.id, { mine: false })).toEqual({ match: null });
    expect([(await org(eva.id)).solo, await status(ana.orgId)]).toEqual([true, [`${domain} dns`]]);
  });

  it('dos que dicen a la vez que no es la suya: la primera se queda con el dominio y a la otra le sale la de ella', async () => {
    const domain = fresh();
    await oldCompany('Ana', domain);
    const two = [await google(at('uno', domain), { hd: domain }), await google(at('dos', domain), { hd: domain })];
    const out = await Promise.all(two.map((x) => answerMatch(x.id, { mine: false, orgName: x.name }).then((r) => r.done ?? 'nada', (e) => e.details?.reason)));
    expect(out.filter((x) => x === 'created')).toHaveLength(1);
    expect(['match_gone', 'domain_taken']).toContain(out.find((x) => x !== 'created'));
    expect((await pool.query("SELECT 1 FROM org_domains WHERE domain = $1 AND status = 'idp'", [domain])).rowCount).toBe(1);
    const other = two[out.indexOf('created') === 0 ? 1 : 0]!, winner = two.find((x) => x !== other)!;
    // Y como las dos son de la misma empresa, le sale la de su colega: entra de una vez.
    expect((await companyMatch(other.id)).match).toMatchObject({ orgId: winner.orgId, proven: true });
    expect(await answerMatch(other.id, { mine: true })).toMatchObject({ done: 'joined', orgId: winner.orgId });
  });

  it('contesta por la empresa que vio: si entretanto otra comprobó el dominio, no entra a esa sin saberlo', async () => {
    const domain = fresh(), ana = await oldCompany('Ana', domain), beto = await oldCompany('Beto', fresh()), nora = await google(at('nora', domain), { hd: domain });
    const { txtValue } = await addDomain(beto.id, beto.orgId, domain);
    await verifyDomain(beto.id, beto.orgId, domain, async () => [[txtValue]]);
    for (const mine of [true, false]) expect((await fails(nora, 409, '/me/company-match', { mine, orgId: ana.orgId })).error).toMatchObject({ message: 'Esto ya cambió: vuelve a cargar chaggu', details: { reason: 'match_gone' } });
    await fails(nora, 400, '/me/company-match', { mine: true });
    expect([(await org(nora.id)).solo, (await companyMatch(nora.id)).match]).toEqual([true, expect.objectContaining({ orgId: beto.orgId, proven: true })]);
  });
});
