/**
 * CH125 Abrir cuenta con el correo de la empresa (docs/REGISTRO.md): cualquiera puede si prueba que es suyo; con Gmail, Hotmail y demás se
 * entra invitado. La gente que ya está se crea por el API (modo abierto); la que llega, aquí mismo, con el modo de producción.
 *   DATABASE_URL=… API_URL=… npx vitest run test/signup-corporate.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CreateGroupInput, CreateInvitationInput, type AuthResult } from '@tiecoms/contracts';
import { brevo, inbox, mailOff, mailOn, mailTo } from './inbox.ts';
import { API, boot, call, chat, localDb, mail, ok, run, send, signup as member, type Actor } from './social-help.ts';

const auth = await import('../src/modules/auth.ts'), sso = await import('../src/modules/sso.ts'), { addDomain, renameOrg, setJoinPolicy, verifyDomain } = await import('../src/modules/domains.ts'), { setLogo, updateProfile } = await import('../src/modules/company.ts'), { pool } = await import('../src/db.ts'), { config } = await import('../src/config.ts');
const { createGroup } = await import('../src/modules/groups.ts'), { acceptInvitation, createInvitation, previewInvitation } = await import('../src/modules/workspaces.ts');

const device = (platform: 'web' | 'ios' | 'android' = 'web') => ({ deviceId: randomUUID(), name: 'vitest', platform, contract: '2026-09-23' });
const at = (who: string, domain: string) => `${who}.${run}@${domain}`;
/** Lo que guarda el navegador donde se pide la cuenta: al confirmar ahí mismo no se vuelve a escribir la contraseña. */
const KEY = 'esto-lo-guarda-mi-navegador';
const password = (email: string, extra: object = {}, ip?: string): Promise<AuthResult> => auth.signup({ name: 'Nadie Conocido', email, password: 'clave-segura-123', device: device(), confirmKey: KEY, ...extra } as Parameters<typeof auth.signup>[0], 'es', ip);
type Google = { hd?: string; next?: string; name?: string; platform?: string; verified?: boolean; provider?: 'google' | 'microsoft'; out?: NonNullable<Parameters<typeof sso.resolveUser>[1]['out']> };
const google = (email: string, x: Google = {}) => sso.resolveUser({
  provider: x.provider ?? 'google', subject: `g-${randomUUID()}`, tenant: x.hd ?? null, email, emailVerified: x.verified ?? true, domainProof: x.hd ? { provider: 'google', tenant: x.hd } : null, name: x.name ?? 'Con Google' }, { next: x.next, platform: x.platform, out: x.out });
const code = (p: Promise<unknown>) => p.then(() => 'entró', (e) => e.code as string);
const exists = async (email: string) => (await pool.query('SELECT u.*, o.name AS org, o.solo, o.join_policy FROM users u JOIN organizations o ON o.id = u.primary_org_id WHERE u.email = $1', [email])).rows[0];
const says = (p: Promise<unknown>) => p.then(() => 'entró', (e) => e.message as string);
const lastToken = (email: string) => inbox.filter((m) => m.to === email && m.tag === 'signup-confirm').at(-1)!.token;
const confirm = (token: string, x: { join?: boolean; key?: string; password?: string } = { key: KEY }) => auth.confirmSignup({ token, device: device(), ...x });
const confirmLast = (email: string, join?: boolean) => confirm(lastToken(email), { key: KEY, join });
/** Un enlace para varios a un grupo compartido que hizo esa persona. */
async function linkBy(userId: string, name = 'Con un cliente'): Promise<string> {
  const g = await createGroup(userId, CreateGroupInput.parse({ name, target: { kind: 'company', companyName: 'Un cliente' }, memberIds: [] }));
  return `/invite/${(await createInvitation(userId, g.workspaceId, CreateInvitationInput.parse({ role: 'member', conversationIds: [g.conversationId], multiUse: true }))).token}`;
}
/** Con otros botones de entrar, como un servidor que no los tiene todos. */
async function buttons<T>(has: { google?: boolean; microsoft?: boolean }, run: () => Promise<T>): Promise<T> {
  const was = [config.google.clientId, config.microsoft.clientId] as const;
  Object.assign(config.google, { clientId: has.google ? was[0] : '' }); Object.assign(config.microsoft, { clientId: has.microsoft ? was[1] : '' });
  try { return await run(); } finally { Object.assign(config.google, { clientId: was[0] }); Object.assign(config.microsoft, { clientId: was[1] }); }
}
const inGroup = async (conversationId: string, userId: string) => !!(await pool.query('SELECT 1 FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [conversationId, userId])).rowCount;
const actor = (r: AuthResult): Actor => ({ token: r.accessToken, id: r.user.id, orgId: r.user.primaryOrgId!, name: r.user.name });

describe.skipIf(!localDb)('abrir cuenta', () => {
  let ana: Actor, home: { workspaceId: string; conversationId: string }, client: { workspaceId: string; conversationId: string; inviteUrl: string };
  /** El enlace que se manda por WhatsApp. `email`: uno a nombre de alguien. */
  const link = async (g: { workspaceId: string; conversationId: string }, role: 'guest' | 'member', extra: object = { multiUse: true }) => {
    const inv = await ok<{ token: string; id: string }>(ana, `/workspaces/${g.workspaceId}/invitations`, { role, conversationIds: [g.conversationId], ...extra });
    return { ...inv, next: `/invite/${inv.token}` };
  };
  beforeAll(async () => {
    ana = await member('Ana');
    home = await ok(ana, '/groups', { name: 'Obra norte', target: { kind: 'org' }, memberIds: [] });
    client = await ok(ana, '/groups', { name: 'Con el cliente', target: { kind: 'company', companyName: 'Cliente' }, memberIds: [], shareLink: true });
    await send(ana, home.conversationId, 'Hola a todos');
  });
  beforeEach(() => { process.env.SIGNUP_MODE = 'corporate'; mailOff(); });
  afterAll(() => { delete process.env.SIGNUP_MODE; mailOff(); brevo.close(); });

  it('con Gmail, Hotmail o uno desechable y sin invitación no nace nada, y se le dice qué hacer', async () => {
    mailOn();
    for (const domain of ['gmail.com', 'hotmail.com', 'outlook.es', 'yahoo.com.co', 'une.net.co', 'yopmail.com', 'algo.mailinator.com']) expect([domain, await code(password(at('solo', domain), { orgName: 'Bancolombia' }))]).toEqual([domain, 'work_email_needed']);
    expect(await code(google(at('solo', 'gmail.com')))).toBe('work_email_needed');
    expect(await exists(at('solo', 'gmail.com'))).toBeUndefined();
    expect(inbox.filter((m) => m.to.startsWith(`solo.${run}`))).toEqual([]);
    await expect(password(at('solo', 'gmail.com'))).rejects.toMatchObject({ status: 403, message: expect.stringContaining('se entra por invitación') });
  });

  it('con el de su empresa, cualquiera: confirma el correo y nace con ella; el siguiente se suma', async () => {
    mailOn();
    const domain = `acme-${run}.com.co`, first = at('uno', domain);
    expect(await code(password(first))).toBe('email_confirm_sent');
    expect(await exists(first)).toBeUndefined();
    // A sus colegas se les va a preguntar: el correo no promete que se suman.
    expect((await mailTo(first)).html).toContain('para crear tu empresa en chaggu. Después puedes invitar a tu equipo.');
    const one = await confirmLast(first);
    expect(await exists(first)).toMatchObject({ org: `Acme-${run}`, solo: false, join_policy: 'auto' });
    // Quien lo ve desde otra empresa sabe con qué dominio entró; verificada solo la hacen Google, Microsoft o el DNS.
    expect((await boot(actor(one))).organizations.find((o) => o.id === one.user.primaryOrgId)).toMatchObject({ mailDomain: domain, verification: 'none', verifiedDomain: null });
    // Ese dominio solo se ha probado con el correo de alguien: que los demás se sumen es una decisión, y la ven antes de confirmar.
    await expect(password(at('dos', domain))).rejects.toMatchObject({ code: 'email_confirm_sent', message: expect.stringContaining(`ahí escoges si entras con Acme-${run} o a tu nombre`), details: { join: { orgName: `Acme-${run}`, domain } } });
    expect(await auth.previewSignupConfirmation(lastToken(at('dos', domain)))).toEqual({ email: at('dos', domain), name: 'Nadie Conocido', orgName: null, joining: false, join: { orgName: `Acme-${run}`, domain } });
    expect((await confirmLast(at('dos', domain), true)).user.primaryOrgId).toBe(one.user.primaryOrgId);
    // Sin decirlo (o diciendo que no) entra a su nombre, y en esa empresa no aparece.
    for (const [who, join] of [['cuatro', undefined], ['cinco', false]] as const) {
      expect(await code(password(at(who, domain), { name: 'Otra Persona' }))).toBe('email_confirm_sent');
      const alone = await confirmLast(at(who, domain), join);
      expect(await exists(at(who, domain))).toMatchObject({ org: 'Otra Persona', solo: true });
      expect((await boot(actor(one))).people.some((p) => p.id === alone.user.id)).toBe(false);
    }
    // Google Workspace y Microsoft lo prueban sin enlace.
    await google(at('tres', domain), { hd: domain });
    expect((await exists(at('tres', domain))).primary_org_id).toBe(one.user.primaryOrgId);
  });

  it('si la empresa que ya está se comprobó con Google o con el DNS, el que confirma se suma sin que le pregunten', async () => {
    const domain = `firme-${run}.com`;
    await google(at('jefa', domain), { hd: domain });
    mailOn();
    await expect(password(at('otro', domain))).rejects.toMatchObject({ code: 'email_confirm_sent', message: expect.stringContaining(`para unirte a Firme-${run}`) });
    const seen = await auth.previewSignupConfirmation(lastToken(at('otro', domain)));
    expect(seen).toMatchObject({ orgName: `Firme-${run}`, joining: true });
    expect(seen).not.toHaveProperty('join');
    expect((await confirmLast(at('otro', domain))).user.primaryOrgId).toBe((await exists(at('jefa', domain))).primary_org_id);
  });

  it('sin con qué mandar el enlace no se cree en lo que alguien escriba: entra con Google o Microsoft', async () => {
    const domain = `banco-${run}.com`;
    expect(await code(password(at('gerente', domain)))).toBe('work_email_sso');
    expect(await exists(at('gerente', domain))).toBeUndefined();
    await google(at('gerente', domain), { hd: domain });
    expect((await exists(at('gerente', domain))).org).toBe(`Banco-${run}`);
  });

  it('una cuenta de Google abierta con ese correo no prueba que siga en la empresa', async () => {
    const domain = `exempleado-${run}.com`, { next } = await link(client, 'member');
    // Sin correos no hay otra forma de probarlo: a quien invitaron se le dice que entre con uno personal.
    expect(await code(google(at('ex', domain)))).toBe('work_email_ask');
    await expect(google(at('ex', domain), { next })).rejects.toMatchObject({ code: 'work_email_or_personal', message: expect.stringContaining('con un correo personal') });
    mailOn();
    expect(await code(google(at('ex', domain)))).toBe('work_email_unproven');
    // Ni le abre la cuenta de quien hoy tiene ese correo.
    await code(password(at('ex', domain))); await confirmLast(at('ex', domain));
    expect(await code(google(at('ex', domain)))).toBe('sso_link_unproven');
  });

  it('con el enlace de un grupo entra quien sea, también con Gmail o Hotmail: a su nombre, como invitado', async () => {
    const { next } = await link(home, 'guest'), email = at('pepe', 'hotmail.com');
    const pepe = actor(await password(email, { name: 'Pepe Pérez', orgName: 'Bancolombia', next }));
    // La empresa que escribió queda en su perfil: nadie lo ve como Bancolombia.
    expect(await exists(email)).toMatchObject({ org: 'Pepe Pérez', solo: true, profile_company: 'Bancolombia', email_verified_at: null });
    expect((await boot(pepe)).organizations.map((o) => o.name)).toEqual(['Pepe Pérez']);
    expect(await ok(pepe, `/invitations/${next.slice(8)}/accept`, {})).toMatchObject({ conversationIds: [home.conversationId] });
    expect((await chat(pepe, home.conversationId))?.name).toBe('Obra norte');
    await send(pepe, home.conversationId, 'Buenas, ya entré');
    const d = await boot(ana), seen = d.people.find((p) => p.id === pepe.id)!;
    expect(seen).toMatchObject({ name: 'Pepe Pérez', guest: true });
    expect(d.organizations.some((o) => o.name === 'Bancolombia')).toBe(false);
    // Con Google es lo mismo, y en el grupo con otra empresa tampoco suma la suya.
    const g = await link(client, 'member'), lola = at('lola', 'gmail.com');
    const id = await google(lola, { next: g.next, name: 'Lola' });
    expect(await exists(lola)).toMatchObject({ id, org: 'Lola', solo: true });
    await acceptInvitation(id, g.token, {});
    const inClient = await boot(ana);
    expect(inClient.people.find((p) => p.id === id)).toMatchObject({ guest: true });
    expect(inClient.organizations.some((o) => o.name === 'Lola')).toBe(false);
  });

  it('quien va a su nombre es una persona: puede ser la otra parte de una relación, pero no una empresa más', async () => {
    const rel = await ok<{ workspaceId: string; conversationId: string }>(ana, '/groups', { name: 'Diseño', target: { kind: 'company', companyName: 'La diseñadora' }, memberIds: [] });
    const enter = async (who: string, name: string) => {
      const email = at(who, 'gmail.com'), g = await link(rel, 'member', { email }), one = actor(await password(email, { name, next: g.next }));
      await ok(one, `/invitations/${g.token}/accept`, {});
      return one;
    };
    const laura = await enter('laura', 'Laura Pineda'), d = await boot(ana), at1 = (x: typeof d) => x.workspaces.find((w) => w.id === rel.workspaceId)!;
    expect(d.people.find((p) => p.id === laura.id)).toMatchObject({ orgId: null, guest: false });
    expect(d.organizations.find((o) => o.id === laura.orgId)).toMatchObject({ name: 'Laura Pineda', personId: laura.id });
    expect(at1(d).organizationIds.sort()).toEqual([ana.orgId, laura.orgId].sort());
    // Sin la tarjeta de «llegó otra empresa».
    const { rows: [last] } = await pool.query("SELECT body FROM messages WHERE conversation_id = $1 AND author_id = $2 AND kind = 'system' ORDER BY seq DESC LIMIT 1", [rel.conversationId, laura.id]);
    expect(JSON.parse(last.body)).toEqual({ k: 'member.joined', name: 'Laura Pineda' });
    // La relación ya tiene sus dos partes: el siguiente entra como invitado, aunque lo inviten como participante.
    const mono = await enter('mono', 'Mono Pérez'), now = await boot(ana);
    expect(now.people.find((p) => p.id === mono.id)).toMatchObject({ orgId: null, guest: true });
    expect(at1(now).organizationIds).not.toContain(mono.orgId);
    // Su empresa es él mismo, también cuando todavía no tiene ningún grupo suyo.
    expect((await boot(mono)).organizations.find((o) => o.id === mono.orgId)).toMatchObject({ personId: mono.id, myRole: 'owner' });
  });

  it('a su nombre no se pone el de una empresa ni su logo, hasta que compruebe el dominio', async () => {
    const { next } = await link(home, 'guest'), rita = actor(await password(at('rita', 'gmail.com'), { name: 'Rita', next }));
    for (const change of [() => renameOrg(rita.id, rita.orgId, 'Bancolombia'), () => updateProfile(rita.id, rita.orgId, { name: 'Bancolombia' } as Parameters<typeof updateProfile>[2]), () => setLogo(rita.id, rita.orgId, Buffer.from('x'))]) await expect(change()).rejects.toMatchObject({ status: 403, details: { reason: 'solo' } });
    expect((await boot(rita)).organizations.find((o) => o.id === rita.orgId)).toMatchObject({ name: 'Rita', personId: rita.id });
    const domain = `rita-${run}.co`, { txtValue } = await addDomain(rita.id, rita.orgId, domain);
    await verifyDomain(rita.id, rita.orgId, domain, async () => [[txtValue]]);
    expect(await renameOrg(rita.id, rita.orgId, 'Rita Consultores')).toMatchObject({ name: 'Rita Consultores' });
    expect((await boot(rita)).organizations.find((o) => o.id === rita.orgId)?.personId).toBeUndefined();
  });

  it('quien entró con un correo personal no le abre la puerta a otro igual; si está en una empresa, sí', async () => {
    const { next } = await link(home, 'guest'), beto = actor(await password(at('beto', 'gmail.com'), { name: 'Beto', next }));
    const g = await ok(beto, '/groups', { name: 'De Beto', target: { kind: 'org' }, memberIds: [] });
    const invite = async (path: string, body: object) => `/invite/${(await ok<{ token: string }>(beto, path, { multiUse: true, ...body })).token}`;
    const group = await invite(`/workspaces/${g.workspaceId}/invitations`, { role: 'guest', conversationIds: [g.conversationId] });
    // Quien lo crea y quien lo abre saben que con Gmail y sin cuenta no sirve; el de alguien con empresa no trae ese aviso.
    const share = (who: Actor, x: typeof g, email?: string) => createInvitation(who.id, x.workspaceId, CreateInvitationInput.parse({ role: 'guest', conversationIds: [x.conversationId], ...(email ? { email } : { multiUse: true }) }));
    const linked = (who: Actor, name: string) => createGroup(who.id, CreateGroupInput.parse({ name, target: { kind: 'org' }, memberIds: [], shareLink: true }));
    for (const x of [await share(beto, g), await share(beto, g, at('amiga', 'gmail.com')), await linked(beto, 'Otro de Beto'), await previewInvitation(group.slice(8))]) expect(x).toMatchObject({ workEmailOnly: true });
    for (const x of [await share(ana, home), await linked(ana, 'Otro de Ana'), await share(beto, g, at('amiga', `amiga-${run}.com`)), await previewInvitation((await link(home, 'guest')).token)]) expect(x).not.toHaveProperty('workEmailOnly');
    // Y el correo de la invitación también lo dice; el que manda una empresa no, porque con ese sí crea la cuenta.
    mailOn();
    await share(beto, g, at('vecina', 'gmail.com')); await share(ana, home, at('clienta', 'gmail.com'));
    expect((await mailTo(at('vecina', 'gmail.com'))).text).toContain('Para crear una con un correo personal te tiene que invitar una empresa.');
    expect((await mailTo(at('clienta', 'gmail.com'))).text).not.toContain('te tiene que invitar');
    mailOff();
    // Tampoco arma un equipo: su cuenta no es una empresa.
    expect(await call(`/organizations/${beto.orgId}/invitations`, { token: beto.token, body: { role: 'member', multiUse: true } })).toMatchObject({ status: 403, json: { error: { details: { reason: 'solo_team' } } } });
    await expect(password(at('primo', 'gmail.com'), { next: group })).rejects.toMatchObject({ status: 403, code: 'invite_needs_work_email', message: expect.stringContaining('usa el correo de tu empresa') });
    expect(await code(google(at('primo', 'gmail.com'), { next: group }))).toBe('invite_needs_work_email');
    // Con el correo de una empresa no hace falta que lo inviten.
    expect(await code(google(at('primo', `primo-${run}.com`), { hd: `primo-${run}.com`, next: group }))).toBe('entró');
    // Xertify lo suma a su equipo: ya invita en nombre de una empresa.
    const org = await ok<{ token: string }>(ana, `/organizations/${ana.orgId}/invitations`, { role: 'member', multiUse: true });
    await ok(beto, `/invitations/${org.token}/accept`, {});
    // Y deja de estar a su nombre: es de Xertify para todos, y su grupo sigue siendo suyo.
    expect((await boot(ana)).people.find((p) => p.id === beto.id)).toMatchObject({ orgId: ana.orgId, guest: false });
    const his = await boot(beto);
    expect([his.me.primaryOrgId, his.conversations.some((c) => c.id === g.conversationId)]).toEqual([ana.orgId, true]);
    expect(await code(password(at('primo', 'gmail.com'), { next: group }))).toBe('entró');
  });

  it('el correo para confirmar no repite lo que escriba quien lo pide', async () => {
    mailOn();
    const email = at('buzon', `ajena-${run}.com`);
    await code(password(email, { name: 'http://premio.example Gana', orgName: 'Entra a http://premio.example' }));
    expect(inbox.find((m) => m.to === email)!.raw).not.toMatch(/premio|Gana/);
    await code(password(email, { name: 'Lucía Gómez' }));
    expect(inbox.filter((m) => m.to === email).at(-1)!.raw).toContain('Hola Lucía, confirma tu correo');
  });

  it('el enlace para confirmar dice si no existe, si ya se usó o si venció', async () => {
    mailOn();
    const email = at('uso', `enlaces-${run}.com`), late = at('tarde', `enlaces-${run}.com`), both = async (token: string, why: object) => {
      await expect(auth.previewSignupConfirmation(token)).rejects.toMatchObject(why);
      await expect(confirm(token)).rejects.toMatchObject(why);
    };
    for (const x of ['corto', 'x'.repeat(43)]) await both(x, { status: 404, code: 'not_found', details: { reason: 'confirm_cut' } });
    // Uno que ya se borró: lo más probable es que quien vuelve ya tenga cuenta.
    await both('x'.repeat(32), { status: 404, code: 'not_found', message: expect.stringContaining('Si ya tienes cuenta, entra con tu correo'), details: { reason: 'confirm_gone' } });
    await code(password(email));
    await confirmLast(email);
    await both(lastToken(email), { status: 410, code: 'confirm_used' });
    await code(password(late));
    await pool.query("UPDATE signup_confirmations SET expires_at = now() - interval '1 second' WHERE email = $1", [late]);
    await both(lastToken(late), { status: 410, code: 'confirm_expired' });
    expect(await exists(late)).toBeUndefined();
  });

  it('el mismo enlace con el correo de una empresa pide probarlo, y al confirmar deja adentro del grupo', async () => {
    const { next } = await link(client, 'member'), domain = `cliente-${run}.com`, email = at('jefa', domain);
    expect(await code(password(email, { next }))).toBe('work_email_or_personal');
    mailOn();
    expect(await code(password(email, { next }))).toBe('email_confirm_sent');
    expect(await confirmLast(email)).toMatchObject({ next: `/c/${client.conversationId}` });
  });

  it('a quien invitan por su correo le sirve su enlace, y sin el enlace debe probar que el correo es suyo', async () => {
    const email = at('maria', 'gmail.com'), { next } = await link(home, 'guest', { email });
    // El enlace es de María: a otro correo no le abre la puerta, y se le dice para cuál es sin mostrarlo entero.
    for (const other of [at('otro', 'gmail.com'), at('otro', `otra-${run}.com`)]) await expect(password(other, { next })).rejects.toMatchObject({
      status: 403, code: 'invite_other_email', message: 'Esta invitación es para m…@gmail.com. Crea tu cuenta con ese correo o pide que te inviten a este.', details: { email: 'm…@gmail.com' } });
    // Las apps publicadas no mandan el enlace: sin correo no hay cómo saber que es ella…
    expect(await code(password(email))).toBe('work_email_needed');
    // …con correo le llega uno, y con Google ya está probado.
    mailOn();
    expect(await code(password(email))).toBe('email_confirm_sent');
    // Al entrar ya está en el grupo: no tiene que buscar el enlace.
    expect(await confirmLast(email)).toMatchObject({ next: `/c/${home.conversationId}` });
    expect(await exists(email)).toMatchObject({ org: 'Nadie Conocido', solo: true });
    const juan = at('juan', 'gmail.com');
    await link(home, 'guest', { email: juan });
    const id = await google(juan, { name: 'Juan' });
    expect(await exists(juan)).toMatchObject({ solo: true });
    expect(await inGroup(home.conversationId, id)).toBe(true);
    // A quien una empresa invitó a su equipo, en su equipo.
    const nora = at('nora', 'hotmail.com');
    await ok(ana, `/organizations/${ana.orgId}/invitations`, { role: 'member', email: nora });
    expect(await code(password(nora))).toBe('email_confirm_sent');
    expect((await confirmLast(nora)).user.primaryOrgId).toBe(ana.orgId);
  });

  it('un enlace vencido, anulado o de otro no es una invitación', async () => {
    const dead = await link(home, 'guest'), late = await link(home, 'guest');
    await pool.query('UPDATE invitations SET revoked_at = now() WHERE id = $1', [dead.id]);
    await pool.query("UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE id = $1", [late.id]);
    // Con uno que no abre nada, abrirlo otra vez no sirve: que pida otro.
    const again = { code: 'work_email_needed', message: 'Esa invitación ya no sirve: pide otra a quien te la mandó.', details: { reason: 'invite_dead' } };
    for (const next of [dead.next, late.next, `/invite/${randomUUID()}`]) await expect(password(at('colado', 'gmail.com'), { next })).rejects.toMatchObject(again);
    for (const next of ['/invite/%E0%A4%A', '/c/loquesea', undefined]) await expect(password(at('colado', 'gmail.com'), { next })).rejects.toMatchObject({ code: 'work_email_needed', message: expect.stringContaining('abre el enlace que te mandaron') });
    process.env.SIGNUP_MODE = 'invite';
    await expect(password(at('colado', 'gmail.com'), { next: dead.next })).rejects.toMatchObject({ ...again, status: 503, code: 'signup_paused' });
    process.env.SIGNUP_MODE = 'corporate';
    // Quien lo hizo ya no está en ese grupo.
    const eva = await member('Eva'), g = await ok(eva, '/groups', { name: 'De Eva', target: { kind: 'org' }, memberIds: [] });
    const inv = await ok<{ token: string }>(eva, `/workspaces/${g.workspaceId}/invitations`, { role: 'guest', conversationIds: [g.conversationId], multiUse: true });
    await pool.query('UPDATE conversation_memberships SET removed_at = now() WHERE conversation_id = $1 AND user_id = $2', [g.conversationId, eva.id]);
    await expect(password(at('colado', 'gmail.com'), { next: `/invite/${inv.token}` })).rejects.toMatchObject(again);
  });

  it('a una empresa que pide invitación: por su cuenta no entra; con el enlace de un grupo que hizo alguien de ella sí, y con el de otra gente entra a su nombre', async () => {
    const domain = `cerrada-${run}.com`, boss = await google(at('jefa', domain), { hd: domain }), org = (await exists(at('jefa', domain))).primary_org_id;
    await setJoinPolicy(boss, org, 'invite');
    await expect(google(at('sola', domain), { hd: domain })).rejects.toMatchObject({ status: 409, code: 'domain_claimed', details: { orgName: `Cerrada-${run}`, domain } });
    await google(at('socia', domain), { hd: domain, next: await linkBy(boss) });
    expect((await exists(at('socia', domain))).primary_org_id).toBe(org);
    // El de otra empresa no: con otra cuenta cualquiera se hace uno. Entra a ese grupo, no al equipo.
    for (const [who, g] of [['tercera', home], ['cuarta', client]] as const) {
      const { next, token } = await link(g, g === home ? 'guest' : 'member'), id = await google(at(who, domain), { hd: domain, name: 'Tercera', next });
      await acceptInvitation(id, token, {});
      expect([await exists(at(who, domain)), await inGroup(g.conversationId, id)]).toEqual([expect.objectContaining({ org: 'Tercera', solo: true }), true]);
    }
    // Tampoco el de una colega a la que ya sacaron.
    const old = await linkBy(boss, 'De antes');
    await pool.query('UPDATE organization_memberships SET suspended_at = now() WHERE org_id = $1 AND user_id = $2', [org, boss]);
    await google(at('quinta', domain), { hd: domain, name: 'Quinta', next: old });
    expect(await exists(at('quinta', domain))).toMatchObject({ solo: true });
  });

  it('en una universidad el correo es también el de los estudiantes: nace al comprobar su dominio por DNS, no con quien llegue, aunque lo inviten', async () => {
    const domain = `u-${run}.edu.co`, { next, token } = await link(client, 'member');
    // El estudiante entra a su nombre y no se queda con la universidad, llegue solo o con el enlace de la empresa donde hace su práctica.
    for (const [who, link] of [['estudiante', undefined], ['practicante', next]] as const) {
      const id = await google(at(who, domain), { hd: domain, name: 'Estu', next: link });
      expect(await exists(at(who, domain))).toMatchObject({ org: 'Estu', solo: true });
      if (link) { await acceptInvitation(id, token, {}); expect(await inGroup(client.conversationId, id)).toBe(true); }
    }
    expect((await pool.query('SELECT 1 FROM org_domains WHERE domain = $1', [domain])).rowCount).toBe(0);
    const id = await google(at('decana', domain), { hd: domain, next }), org = (await exists(at('decana', domain))).primary_org_id, { txtValue } = await addDomain(id, org, domain);
    await verifyDomain(id, org, domain, async () => [[txtValue]]); await renameOrg(id, org, 'La U');
    expect(await exists(at('decana', domain))).toMatchObject({ org: 'La U', solo: false, join_policy: 'invite' });
    // Con un enlace que hizo alguien de la universidad se entra a ella; con el de otra empresa, no.
    await google(at('profesor', domain), { hd: domain, next: await linkBy(id) });
    expect((await exists(at('profesor', domain))).primary_org_id).toBe(org);
    await google(at('tesista', domain), { hd: domain, name: 'Tesista', next });
    expect(await exists(at('tesista', domain))).toMatchObject({ org: 'Tesista', solo: true });
    await google(at('otra', domain), { hd: domain, name: 'Otra' });
    expect(await exists(at('otra', domain))).toMatchObject({ org: 'Otra', solo: true });
    mailOn();
    expect(await code(password(at('otro', domain)))).toBe('email_confirm_sent');
    await confirmLast(at('otro', domain));
    expect(await exists(at('otro', domain))).toMatchObject({ solo: true });
    mailOff();
    // A quien invitan solo a un grupo de otra empresa no se le cierra la puerta: entra a su nombre.
    await google(at('invitada', domain), { hd: domain, name: 'Invi', next: (await link(home, 'guest')).next });
    expect(await exists(at('invitada', domain))).toMatchObject({ org: 'Invi', solo: true });
    await setJoinPolicy(id, org, 'auto');
    await google(at('egresada', domain), { hd: domain });
    expect((await exists(at('egresada', domain))).primary_org_id).toBe(org);
  });

  it('si alguien abrió una cuenta con un correo ajeno, quien entra con Google se queda con ella y la clave del otro deja de servir', async () => {
    const { next } = await link(home, 'guest'), email = at('victima', 'gmail.com'), intruder = await password(email, { next });
    expect((await call('/bootstrap', { token: intruder.accessToken })).status).toBe(200);
    expect(await google(email)).toBe(intruder.user.id);
    expect((await exists(email)).password_hash).toBeNull();
    expect((await call('/bootstrap', { token: intruder.accessToken })).status).toBe(401);
    // Con el correo ya probado, volver a vincular no toca nada.
    const at2 = at('dueno', 'gmail.com');
    await link(home, 'guest', { email: at2 }).then((l) => password(at2, { next: l.next }));
    await pool.query("UPDATE users SET email_verified_at = now() WHERE email = $1", [at2]);
    await google(at2);
    expect((await exists(at2)).password_hash).toBeTruthy();
  });

  it('en pausa solo entra quien fue invitado, también a un grupo, y no se dice quién ya tiene cuenta', async () => {
    delete process.env.SIGNUP_MODE; process.env.SIGNUP_INVITE_ONLY = 'true'; mailOn();
    try {
      expect(auth.signupOptions()).toMatchObject({ mode: 'invite', mail: true });
      expect(await code(password(at('nadie', `otra-${run}.com`)))).toBe('signup_paused');
      const { next } = await link(home, 'guest'), email = at('invitado', 'gmail.com');
      expect(await code(password(email, { next }))).toBe('entró');
      expect(await code(password(email))).toBe('signup_paused');
      // Con el modo escrito manda ese, y la pausa queda puesta para el código de antes: volver atrás no abre la puerta.
      process.env.SIGNUP_MODE = 'corporate';
      expect(auth.signupOptions()).toMatchObject({ mode: 'corporate' });
      expect(await code(password(email))).toBe('conflict');
      expect(await code(password(at('nadie', `otra-${run}.com`)))).toBe('email_confirm_sent');
    } finally { delete process.env.SIGNUP_INVITE_ONLY; }
  });

  it('desde la app de un celular, sin el enlace, se le dice algo que sí le va a servir', async () => {
    const how = 'Copia el enlace que te mandaron y ábrelo en el navegador del celular para crear tu cuenta; después entras a la app con ese mismo correo';
    for (const platform of ['ios', 'android'] as const) await expect(password(at('movil', 'gmail.com'), { device: device(platform) })).rejects.toMatchObject({ code: 'work_email_needed', message: expect.stringContaining(how), details: { reason: 'open_in_browser' } });
    await expect(google(at('movil', 'gmail.com'), { platform: 'ios' })).rejects.toMatchObject({ code: 'work_email_needed', message: expect.stringContaining(how) });
    expect(await says(password(at('movil', 'gmail.com')))).not.toContain('celular');
    // Lo invitaron por correo y todavía no hay con qué confirmárselo: su propio enlace le sirve sin probar nada.
    const email = at('invitadomovil', 'gmail.com'), firm = at('invitadomovil', `movil-${run}.com`);
    for (const to of [email, firm]) await link(home, 'guest', { email: to });
    await expect(password(firm, { device: device('ios') })).rejects.toMatchObject({ code: 'work_email_open_link', message: 'Copia el enlace que te mandaron y ábrelo en el navegador del celular para crear tu cuenta con este mismo correo; después entras a la app con él.' });
    await expect(password(firm)).rejects.toMatchObject({ code: 'work_email_open_link', message: 'Abre el enlace que te mandaron y crea tu cuenta con este mismo correo: con ese entras sin confirmar.' });
    process.env.SIGNUP_MODE = 'invite';
    await expect(password(at('movil', `pausa-${run}.com`), { device: device('android') })).rejects.toMatchObject({ code: 'signup_paused', message: expect.stringContaining('ábrelo en el navegador del celular') });
    expect(await says(password(at('movil', `pausa-${run}.com`)))).toBe('El registro está temporalmente suspendido. Pide a alguien que ya esté en chaggu que te invite.');
  });

  it('a quien no usa Google ni Microsoft se le dice qué más puede hacer, y no se le ofrece una contraseña que no le va a servir', async () => {
    const domain = `sinnada-${run}.com`, email = at('ana', domain);
    expect(await says(password(email))).toContain('Si tu empresa no usa Google ni Microsoft, pide a alguien que ya esté en chaggu que te invite.');
    // Google o Microsoft no verificaron su correo. Sin correos ni cuenta, la contraseña no lo lleva a ningún lado.
    for (const [provider, starts] of [['google', 'Google no ha verificado'], ['microsoft', 'Tu organización no ha verificado']] as const) {
      const e = await google(email, { verified: false, provider }).then(() => null, (x) => x);
      expect(e).toMatchObject({ status: 403, code: 'sso_unverified_ask', message: expect.stringContaining('que ya esté en chaggu que te invite') });
      expect(e.message.startsWith(starts) && !/contraseña/.test(e.message)).toBe(true);
    }
    mailOn();
    await expect(google(email, { verified: false })).rejects.toMatchObject({ code: 'sso_email_unverified', message: 'Google no ha verificado el correo de esta cuenta. Crea tu cuenta con tu correo y una contraseña.' });
    await code(password(email)); await confirmLast(email); mailOff();
    await expect(google(email, { verified: false })).rejects.toMatchObject({ code: 'sso_email_unverified', message: 'Google no ha verificado el correo de esta cuenta. Entra con tu correo y contraseña.' });
    // En pausa no se crea nada con contraseña, salgan correos o no. Y se contesta igual tenga o no cuenta: ese correo nadie lo probó.
    process.env.SIGNUP_MODE = 'invite';
    for (const mail of [mailOn, mailOff]) {
      mail();
      const said = await Promise.all([email, at('nadie', domain)].map((x) => google(x, { verified: false, provider: 'microsoft' }).catch((e) => e)));
      for (const e of said) expect(e).toMatchObject({ status: 503, code: 'signup_paused', details: { reason: 'sso_paused' } });
      expect([said[0].message === said[1].message, /[Cc]rea tu cuenta/.test(said[0].message)]).toEqual([true, false]);
    }
  });

  it('solo se nombran los botones que ese servidor tiene', async () => {
    const domain = `botones-${run}.com`, email = at('ana', domain), mine = at('botones', 'hotmail.com'), firm = at('conclave2', domain);
    await password(mine, { next: (await link(home, 'guest')).next }); mailOn(); await code(password(firm)); await confirmLast(firm); mailOff();
    const { next } = await link(client, 'member'), wrong = () => auth.login({ email, password: 'no-es-esta-clave', device: device() });
    await buttons({ google: true }, async () => {
      await expect(password(email)).rejects.toMatchObject({ code: 'work_email_sso', message: 'Para entrar con el correo de tu empresa usa «Continuar con Google»: así se confirma que es tuyo. Si tu empresa no usa Google, pide a alguien que ya esté en chaggu que te invite.', details: { reason: 'sso_one', how: 'Google' } });
      for (const run of [() => password(email), () => password(email, { next }), () => google(firm), wrong]) expect(await says(run())).not.toContain('Microsoft');
      await expect(google(firm)).rejects.toMatchObject({ code: 'sso_link_password' });
      await expect(wrong()).rejects.toMatchObject({ details: { reason: 'wrong_login', how: 'Google' } });
    });
    await buttons({}, async () => {
      await expect(password(email)).rejects.toMatchObject({ code: 'work_email_ask', message: 'Por ahora chaggu no puede confirmar que ese correo sea de tu empresa. Pide a alguien que ya esté en chaggu que te invite.' });
      for (const run of [() => password(email, { next }), wrong]) expect(await says(run())).not.toMatch(/Google|Microsoft/);
      expect(await wrong().catch((e) => e.details)).toBeUndefined();
    });
    await expect(wrong()).rejects.toMatchObject({ message: 'Correo o contraseña incorrectos. Si entraste con Google o Microsoft, usa ese botón.', details: { reason: 'wrong_login', how: 'Google/Microsoft' } });
  });

  it('ya hay una cuenta: a un correo personal no se le ofrece Microsoft, y la clave olvidada solo si salen correos', async () => {
    const mine = at('conclave', 'hotmail.com');
    await password(mine, { next: (await link(home, 'guest')).next });
    await expect(google(mine)).rejects.toMatchObject({ code: 'sso_link_password', message: 'Ya hay una cuenta con ese correo y Google no puede confirmar que hoy sea tuyo. Entra con tu contraseña.' });
    mailOn();
    expect(await says(google(mine))).toBe('Ya hay una cuenta con ese correo y Google no puede confirmar que hoy sea tuyo. Entra con tu contraseña. Si no la recuerdas, toca «¿Olvidaste tu contraseña?».');
    await expect(google(mine)).rejects.not.toMatchObject({ message: expect.stringContaining('Microsoft') });
    // Las apps instaladas no tienen ese botón: se cambia en el navegador.
    for (const platform of ['ios', 'android', 'macos', 'windows']) expect(await says(google(mine, { platform }))).toBe(`Ya hay una cuenta con ese correo y Google no puede confirmar que hoy sea tuyo. Entra con tu contraseña. Si no la recuerdas, cámbiala en el navegador: ${config.publicOrigin}/clave`);
    // Con motivo, para que se entienda también en inglés: llegue sin invitación, con el correo de una empresa o ya con el enlace en la mano.
    const taken = { status: 409, code: 'conflict', message: 'Ya existe una cuenta con ese correo', details: { reason: 'email_taken' } }, firm = at('conclave', `yatiene-${run}.com`);
    await expect(password(mine)).rejects.toMatchObject(taken);
    await expect(password(mine, { next: (await link(home, 'guest')).next })).rejects.toMatchObject(taken);
    await code(password(firm)); const first = lastToken(firm);
    await pool.query('INSERT INTO signup_confirmations (email, name, password_hash, token_hash, expires_at) SELECT email, name, password_hash, sha256($2::bytea), expires_at FROM signup_confirmations WHERE email = $1', [firm, 'x'.repeat(32)]);
    await confirm(first);
    await expect(password(firm)).rejects.toMatchObject(taken);
    // Otro enlace del mismo correo, que alguien usa después: la cuenta ya nació.
    await pool.query('UPDATE signup_confirmations SET used_at = NULL WHERE email = $1 AND token_hash = sha256($2::bytea)', [firm, 'x'.repeat(32)]);
    await expect(confirm('x'.repeat(32), { password: 'otra-clave-larga' })).rejects.toMatchObject(taken);
  });

  it('la invitación a su correo le sirve aunque llegue sin el enlace: con el de una empresa, si prueba que es suyo', async () => {
    mailOn();
    // A un grupo: abre su propia empresa y ya está en él.
    const alma = at('alma', `almacen-${run}.com`);
    await link(client, 'member', { email: alma });
    expect(await code(password(alma))).toBe('email_confirm_sent');
    const a = await confirmLast(alma);
    expect([a.next, await inGroup(client.conversationId, a.user.id), (await exists(alma)).solo]).toEqual([`/c/${client.conversationId}`, true, false]);
    // Al equipo de una empresa que no ha comprobado ese dominio: lo dice, y escoge entre esa y abrir la suya. Invitarla no la vuelve de allá.
    const org = (await exists(mail('Ana'))).org;
    for (const [who, join] of [['rosa', true], ['rocio', undefined]] as const) {
      const domain = `contratista-${who}-${run}.com`, email = at(who, domain);
      await ok(ana, `/organizations/${ana.orgId}/invitations`, { role: 'member', email });
      expect(await code(password(email))).toBe('email_confirm_sent');
      // El correo lo puede pedir cualquiera: ese nombre se ve al confirmar, no en el asunto.
      const m = await mailTo(email);
      expect([m.subject, m.html.includes('antes de entrar ves cuál es'), m.raw.includes(org)]).toEqual(['Confirma tu correo para crear tu cuenta de chaggu', true, false]);
      expect(await auth.previewSignupConfirmation(lastToken(email))).toEqual({ email, name: 'Nadie Conocido', orgName: `Contratista-${who}-${run}`, joining: false, join: { orgName: org, domain, invited: true, orgDomain: null } });
      const { user } = await confirmLast(email, join);
      expect([user.primaryOrgId === ana.orgId, (await exists(email)).solo, (await pool.query('SELECT org_id, status FROM org_domains WHERE domain = $1', [domain])).rows]).toEqual([!!join, false, join ? [] : [{ org_id: user.primaryOrgId, status: 'email' }]]);
    }
    // Con Google es igual, y se le lleva al grupo aunque no traía a dónde ir.
    const iris = at('iris', `iris-${run}.com`), out: Google['out'] = {};
    await link(home, 'guest', { email: iris });
    const id = await google(iris, { hd: `iris-${run}.com`, out });
    expect([out!.next, await inGroup(home.conversationId, id)]).toEqual([`/c/${home.conversationId}`, true]);
    // Google lo verificó alguna vez, que no prueba que siga en esa empresa: por ahí no entra a nada.
    const ex = at('ex2', `iris-${run}.com`);
    await link(home, 'guest', { email: ex });
    expect(await code(google(ex))).toBe('work_email_unproven');
  });

  it('con SU enlace y sin probar el correo, si su empresa ya está en chaggu entra a su nombre al grupo que lo invitó', async () => {
    const domain = `yaesta-${run}.com`, email = at('nuevo', domain);
    await google(at('primera', domain), { hd: domain });
    const { next, token } = await link(client, 'member', { email });
    // Sin correos no hay cómo probarlo, y antes le salía un 409.
    const nuevo = actor(await password(email, { name: 'Nuevo Allá', next }));
    expect(await exists(email)).toMatchObject({ org: 'Nuevo Allá', solo: true });
    await ok(nuevo, `/invitations/${token}/accept`, {});
    expect(await inGroup(client.conversationId, nuevo.id)).toBe(true);
    // El de varios no alcanza: por ahí entraría cualquiera con un correo de esa empresa.
    expect(await code(password(at('otro', domain), { next: (await link(client, 'member')).next }))).toBe('work_email_or_personal');
  });

  it('a quien le reenvían la invitación de otro le basta el correo de su empresa: entra, pero no a ese grupo', async () => {
    const domain = `reenvio-${run}.com`, { next } = await link(home, 'guest', { email: at('maria', domain) }), pedro = at('pedro', domain), luis = at('luis', domain);
    // Sin probarlo no: se le dice para quién es.
    expect(await code(password(pedro, { next }))).toBe('invite_other_email');
    const id = await google(pedro, { hd: domain, next });
    expect([await exists(pedro), await inGroup(home.conversationId, id)]).toEqual([expect.objectContaining({ solo: false }), false]);
    mailOn();
    expect(await code(password(luis, { next }))).toBe('email_confirm_sent');
    const joined = await confirmLast(luis);
    expect([joined.user.primaryOrgId, joined.next ?? null, await inGroup(home.conversationId, joined.user.id)]).toEqual([(await exists(pedro)).primary_org_id, null, false]);
    // En pausa el enlace de otro no abre nada, y se dice por qué.
    process.env.SIGNUP_MODE = 'invite';
    expect(await code(google(at('tarde', domain), { hd: domain, next }))).toBe('invite_other_email');
  });

  it('los Gmail son el mismo buzón con puntos, sin ellos o con «+algo»; los de otros correos no', async () => {
    const { next } = await link(home, 'guest', { email: `Paula.Rios.${run}@gmail.com` });
    expect(await code(password(`paularios${run}+chaggu@googlemail.com`, { next }))).toBe('entró');
    const h = await link(home, 'guest', { email: `paula.rios.${run}@hotmail.com` });
    expect(await code(password(`paularios${run}@hotmail.com`, { next: h.next }))).toBe('invite_other_email');
    // Con sesión, igual: el enlace de otro no la mete.
    const hugo = await member('Hugo'), r = await call(`/invitations/${h.token}/accept`, { token: hugo.token, body: {} });
    expect([r.status, r.json.error]).toEqual([403, expect.objectContaining({ code: 'invite_other_email', message: 'Esta invitación es para p…@hotmail.com. Entra con la cuenta de ese correo o pide que te inviten a este.' })]);
    // También el enlace de un equipo.
    const team = await ok<{ token: string }>(ana, `/organizations/${ana.orgId}/invitations`, { role: 'member', email: `leo.${run}@gmail.com` });
    expect(await code(password(at('otroleo', 'gmail.com'), { orgInviteToken: team.token }))).toBe('invite_other_email');
    expect((await password(`l.e.o.${run}@gmail.com`, { orgInviteToken: team.token })).user.primaryOrgId).toBe(ana.orgId);
  });

  it('una empresa sin nadie no le cierra la puerta a su gente: suelta el dominio al irse la última, y si no queda nadie activo entra como dueña', async () => {
    const { deleteAccount } = await import('../src/modules/account.ts');
    const domain = `cerro-${run}.com`, last = await google(at('ultima', domain), { hd: domain }), old = (await exists(at('ultima', domain))).primary_org_id;
    const role = async (email: string) => (await pool.query('SELECT m.role, m.org_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1', [email])).rows;
    // Con alguien más adentro no se suelta nada.
    const mate = await google(at('penultima', domain), { hd: domain });
    await deleteAccount(mate, { confirmEmail: at('penultima', domain) });
    expect((await pool.query('SELECT status FROM org_domains WHERE domain = $1', [domain])).rows).toEqual([{ status: 'idp' }]);
    await deleteAccount(last, { confirmEmail: at('ultima', domain) });
    expect((await pool.query('SELECT 1 FROM org_domains WHERE domain = $1', [domain])).rowCount).toBe(0);
    await google(at('nueva', domain), { hd: domain });
    expect(await role(at('nueva', domain))).toEqual([{ role: 'owner', org_id: expect.not.stringMatching(old) }]);
    // La única persona quedó desactivada: la siguiente recibe la empresa, y no como una más.
    const other = `solitaria-${run}.com`;
    await google(at('unica', other), { hd: other });
    const org = (await exists(at('unica', other))).primary_org_id;
    await pool.query('UPDATE users SET disabled_at = now() WHERE email = $1', [at('unica', other)]);
    await google(at('segunda', other), { hd: other }); await google(at('tercera', other), { hd: other });
    expect([await role(at('segunda', other)), await role(at('tercera', other))]).toEqual([[{ role: 'owner', org_id: org }], [{ role: 'member', org_id: org }]]);
  });

  it('quien está a su nombre y se cambia el nombre, se lo cambia en todas partes', async () => {
    const { updateProfile: updateMe } = await import('../src/modules/profile.ts');
    const { next } = await link(home, 'guest'), olga = actor(await password(at('olga', 'gmail.com'), { name: 'Olga Ruiz', next }));
    await updateMe(olga.id, { name: 'Olga Ruiz Mejía' });
    expect((await boot(olga)).organizations.find((o) => o.id === olga.orgId)).toMatchObject({ name: 'Olga Ruiz Mejía', mark: 'OR' });
    // A la empresa de alguien no le pasa.
    const before = (await exists(mail('Ana'))).org;
    await updateMe(ana.id, { name: 'Ana María' });
    expect((await exists(mail('Ana'))).org).toBe(before);
  });

  it('la contraseña que escribió quien pidió la cuenta solo vale donde la pidió: desde otro lado la pone quien abre el enlace', async () => {
    mailOn();
    const login = (email: string, x: string) => code(auth.login({ email, password: x, device: device() }));
    // La víctima abre el enlace que pidió otra persona con su correo: sin escribir una contraseña no pasa nada, y el enlace le sigue sirviendo.
    const email = at('victima', `ajena2-${run}.com`), needs = { status: 409, code: 'password_needed' };
    await code(password(email, { password: 'la-del-atacante-1', confirmKey: 'algo-que-guardo-el-atacante' }));
    for (const x of [{}, { key: KEY }, { key: '' }]) await expect(confirm(lastToken(email), x)).rejects.toMatchObject(needs);
    expect(await exists(email)).toBeUndefined();
    // Las apps instaladas no guardan nada: caen en lo mismo.
    const app = at('celular', `ajena2-${run}.com`);
    await code(password(app, { confirmKey: undefined, device: device('ios') }));
    await expect(confirm(lastToken(app))).rejects.toMatchObject(needs);
    for (const who of [email, app]) {
      await confirm(lastToken(who), { password: 'la-que-yo-quiero-2' });
      expect([await login(who, 'la-del-atacante-1'), await login(who, 'clave-segura-123'), await login(who, 'la-que-yo-quiero-2')]).toEqual(['unauthorized', 'unauthorized', 'entró']);
    }
    // Donde la pidió entra de una, con la que escribió.
    const mine = at('mia', `ajena2-${run}.com`);
    await code(password(mine)); await confirmLast(mine);
    expect(await login(mine, 'clave-segura-123')).toBe('entró');
    // Del navegador queda solo la huella.
    expect((await pool.query("SELECT 1 FROM signup_confirmations s WHERE to_jsonb(s)::text LIKE '%' || $1 || '%'", [KEY])).rowCount).toBe(0);
    // Si las dos pidieron, cada quien con lo suyo: la que confirma primero apaga el enlace de la otra.
    const both = at('dos', `ajena2-${run}.com`);
    await code(password(both, { password: 'la-del-atacante-1', confirmKey: 'algo-que-guardo-el-atacante' })); const his = lastToken(both);
    await code(password(both)); await confirmLast(both);
    expect([await code(confirm(his, { key: 'algo-que-guardo-el-atacante' })), await login(both, 'la-del-atacante-1'), await login(both, 'clave-segura-123')]).toEqual(['confirm_used', 'unauthorized', 'entró']);
  });

  it('a un mismo buzón le llegan cinco por hora, se escriba como se escriba; y de una misma conexión salen cien', async () => {
    mailOn();
    const domain = `buzon-${run}.com`, all = await Promise.all(Array.from({ length: 12 }, (_, i) => code(password(`victima+${i}@${domain}`))));
    expect(all.filter((x) => x === 'email_confirm_sent')).toHaveLength(5); expect(new Set(all)).toEqual(new Set(['email_confirm_sent', 'too_many_requests']));
    expect(inbox.filter((m) => m.to.endsWith(`@${domain}`))).toHaveLength(5);
    // El de Gmail es el mismo con puntos o sin ellos. A otra persona de esa empresa no le toca nada.
    await link(home, 'guest', { email: `victima${run}@gmail.com` });
    const gmail = await Promise.all(['victima', 'v.ictima', 'v.i.ctima', 'vic.tima', 'vict.ima', 'victi.ma', 'victim.a'].map((x) => code(password(`${x}${run}@gmail.com`))));
    expect(gmail.filter((x) => x === 'email_confirm_sent')).toHaveLength(5);
    expect(await code(password(`otra@${domain}`))).toBe('email_confirm_sent');
    // Pasada la hora vuelve a poder.
    await pool.query("UPDATE signup_confirmations SET created_at = created_at - interval '61 minutes' WHERE email::text LIKE $1", [`victima+%@${domain}`]);
    expect(await code(password(`victima@${domain}`))).toBe('email_confirm_sent');
    const ip = `203.0.113.7-${run}`;
    expect(await code(password(at('una', domain), {}, ip))).toBe('email_confirm_sent');
    await pool.query(`INSERT INTO signup_confirmations (email, name, password_hash, token_hash, expires_at, ip_key) SELECT 'x' || n || '.${run}@${domain}', 'X', 'h', sha256(gen_random_uuid()::text::bytea), now(), c.ip_key
      FROM generate_series(1, 99) n, (SELECT ip_key FROM signup_confirmations WHERE email = $1) c`, [at('una', domain)]);
    await expect(password(at('dos', domain), {}, ip)).rejects.toMatchObject({ status: 429, code: 'signup_limit' });
    expect(await code(password(at('dos', domain), {}, `203.0.113.8-${run}`))).toBe('email_confirm_sent');
  });

  it('dos colegas que confirman a la vez: a quien llega segundo le toca escoger, no pedir una invitación', async () => {
    mailOn();
    for (let i = 0; i < 3; i++) {
      const domain = `ala-vez-${i}-${run}.com`, two = ['uno', 'dos'].map((x) => at(x, domain));
      for (const x of two) await code(password(x));
      const out = await Promise.all(two.map((x) => confirmLast(x).then((r) => r.user.primaryOrgId!, (e) => e)));
      const won = out.find((x) => typeof x === 'string'), late = out.findIndex((x) => typeof x !== 'string');
      // Si de verdad se cruzaron; si no, la segunda ya vio la empresa y quedó a su nombre, como dijo.
      if (late < 0) continue;
      expect(out[late]).toMatchObject({ status: 409, code: 'confirm_choose', message: expect.stringContaining('escoge si es la tuya') });
      expect((await auth.previewSignupConfirmation(lastToken(two[late]!))).join).toEqual({ orgName: `Ala-vez-${i}-${run}`, domain });
      expect((await confirmLast(two[late]!, true)).user.primaryOrgId).toBe(won);
    }
  });

  it('antes de confirmar se ve a qué grupo más entra: el enlace lo pudo poner quien pidió la cuenta', async () => {
    mailOn();
    const { next } = await link(client, 'member'), email = at('curiosa', `curiosa-${run}.com`), seen = async (extra: object) => { await code(password(email, extra)); return (await auth.previewSignupConfirmation(lastToken(email))).group; };
    expect([await seen({ next }), await seen({}), await seen({ next: '/invite/ya-no-existe' })]).toEqual([{ name: 'Con el cliente', by: expect.stringMatching(/^Ana/) }, undefined, undefined]);
  });

  it('la pantalla sabe qué se puede sin tener sesión', async () => {
    const r = await call('/auth/signup/options');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ mode: 'open', mail: expect.any(Boolean), google: expect.any(Boolean), microsoft: expect.any(Boolean) });
    // La pide todo el que abre la entrada: una oficina sale por la misma IP y no se puede quedar sin «¿Olvidaste tu contraseña?».
    const same = await Promise.all(Array.from({ length: 40 }, () => fetch(`${API}/api/v1/auth/signup/options`, { headers: { 'x-forwarded-for': '10.77.7.7' } })));
    expect(same.filter((x) => x.status !== 200)).toEqual([]);
  });
});
