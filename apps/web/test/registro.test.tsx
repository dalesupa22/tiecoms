import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BootstrapDTO, CompanyMatchDTO, InvitationPreviewDTO, OrgJoinRequestDTO, SignupConfirmPreviewDTO, SignupOptionsDTO } from '@tiecoms/contracts';

// Las pantallas del registro (docs/REGISTRO.md): lo que cada quien lee antes de entrar, y a dónde llega. El API de verdad se prueba en apps/api.
const web = vi.hoisted(() => {
  const at = { pathname: '/', search: '', origin: 'https://chat.ejemplo.test', href: 'https://chat.ejemplo.test/', assign: vi.fn() };
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() }; };
  vi.stubGlobal('document', { documentElement: {}, addEventListener: () => {} }); vi.stubGlobal('location', at); vi.stubGlobal('history', { replaceState: vi.fn() }); vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('localStorage', store()); vi.stubGlobal('sessionStorage', store());
  const go = (path: string) => { const u = new URL(path, at.origin); at.pathname = u.pathname; at.search = u.search; at.href = u.href; };
  return { at, go, state: { status: 'anonymous', data: null as any, communities: {} } };
});
vi.mock('react', async (real) => (await import('./live.ts')).liveReact(await real()));
const client = vi.hoisted(() => Object.fromEntries('signupOptions previewInvitation previewOrgInvitation acceptInvitation signup login confirmSignup previewSignupConfirmation passwordForgot previewPasswordReset resetPassword ssoStartUrl ssoComplete meetingConnections companyMatch answerCompanyMatch answerJoinRequest communityInvite createOrgInvitation request'
  .split(' ').map((n) => [n, vi.fn()])) as Record<string, ReturnType<typeof vi.fn>>);
vi.mock('../src/app-client.ts', () => ({ client: { ...client, getState: () => web.state, subscribe: () => () => {} }, apiUrl: (p: string) => p, isDesktop: false, platform: 'web', onOtherAccount: () => {}, useClient: (pick: (s: unknown) => unknown) => pick(web.state) }));
vi.mock('../src/router.ts', () => ({ navigate: vi.fn(web.go), asset: (p: string) => p, queryParam: (k: string) => new URLSearchParams(web.at.search).get(k) }));
vi.mock('../src/actions.tsx', () => ({ openDialog: vi.fn(), openCard: vi.fn() }));
vi.mock('../src/menu.tsx', () => ({ toast: vi.fn(), copyText: vi.fn(async () => true), menuProps: () => ({}), openMenuAt: vi.fn() }));
vi.mock('../src/ui.tsx', () => ({ Avatar: () => null, OrgMark: () => null, Modal: ({ title, children }: { title: string; children: unknown }) => <section><h2>{title}</h2>{children as never}</section>,
  conversationTitle: (_: unknown, c: { name: string }) => c.name, orgById: (d: BootstrapDTO, id: string | null) => d.organizations.find((o) => o.id === id) ?? null, personById: () => null }));
vi.mock('../src/companies-ui.tsx', () => ({ COMMUNITY_COLORS: ['#111'], CommunityFace: () => null, OwnFace: () => null, communityColor: () => '', communityTint: () => '' }));
// Lo demás que cargan esas pantallas (el chat, la agenda, los formularios) no hace falta aquí.
const rest = { 'screens/Assistant': 'openGgChat openSelfChat', 'screens/Silence': 'DndStrip', 'issue-bits': 'IssueCheck issueQuickMenu localIso', 'screens/Mentions': 'MentionsInbox MessageText', 'screens/Quick': 'QuickActions QuickSearchField QuickSearchSections',
  'screens/InboxList': 'Count InboxFilters InboxList MarkAllButton', 'screens/GroupsHome': 'GroupsBody GroupsTools', 'screens/PhotoCrop': 'PhotoCropDialog pickImage', 'screens/AnonMode': 'asMyself', 'screens/Meetings': 'connect', later: 'AddMembersDialog NewIssueDialog openCommunityInvite openRole',
  'screens/ShowForm': 'Block ContactsField CoverField GalleryField OffersField PapersField SiteField SiteImport showLack', 'showcase-ui': 'Banner Gallery LongText Offers Sites photoSrc', 'screens/Attachments': 'AttachmentsView', 'screens/Calendar': 'EventRow newEvent',
  'screens/Info': 'openChatInfo openPerson', 'screens/Reactions': 'openEmojiPicker', 'screens/CommunityBits': 'communityPath' };
for (const [file, names] of Object.entries(rest)) vi.doMock(`../src/${file}.tsx`, () => Object.fromEntries(names.split(' ').map((n) => [n, () => null])));

const { live } = await import('./live.ts');
const { AuthScreen, ConfirmSignupScreen, NoMail, PasswordScreen, SsoReturnScreen } = await import('../src/screens/Auth.tsx');
const { en } = await import('../src/i18n-en.ts');
const { CreateGroupDialog, InvitePreviewText, InviteToGroupDialog, OrgProof } = await import('../src/screens/Groups.tsx');
const { InviteScreen } = await import('../src/screens/Invite.tsx');
const { AddMembersDialog, InviteDialog } = await import('../src/screens/Dialogs.tsx');
const { openInvite } = await import('../src/screens/CommunityForms.tsx');
const { CompanyMatchCard, MatchView, NameMine } = await import('../src/screens/Welcome.tsx');
const { CompanyAdminScreen, JoinRequests } = await import('../src/screens/CompanyAdmin.tsx');
const { GroupInvite, WaCompaniesContext } = await import('../src/screens/WaCompanies.tsx');
const { navigate } = await import('../src/router.ts');
const { openCard } = await import('../src/actions.tsx');
const { toast } = await import('../src/menu.tsx');
const { setLang, t } = await import('../src/i18n.ts');
await setLang('es');

const all: SignupOptionsDTO = { mode: 'corporate', mail: true, google: true, microsoft: true };
const none: SignupOptionsDTO = { mode: 'corporate', mail: false, google: false, microsoft: false };
const inv = (more: Partial<InvitationPreviewDTO> = {}): InvitationPreviewDTO => ({ workspaceName: 'Obra', invitedByName: 'Ana Ruiz', invitedByOrg: 'Acme', invitedByDomain: 'acme.co', role: 'guest', email: null, expiresAt: '2027-01-06T00:00:00Z', valid: true, groupNames: ['Obra norte'], multiUse: true, orgHome: false, ...more });
/** La de alguien a su nombre: sin empresa ni dominio. */
const own = (email: string | null = null) => inv({ workspaceName: 'Eli Mora', invitedByName: 'Eli Mora', invitedByOrg: '', invitedByDomain: undefined, groupNames: ['Viaje'], email, multiUse: !email, workEmailOnly: true });
const error = (code: string, message = code, more: object = {}) => Object.assign(new Error(message), { code, details: {}, ...more });
const went = () => vi.mocked(navigate).mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.resetAllMocks(); vi.mocked(navigate).mockImplementation(web.go as never);
  web.go('/'); web.state.status = 'anonymous'; web.state.data = null; sessionStorage.clear(); localStorage.clear();
  client.signupOptions!.mockResolvedValue(all);
});

describe('crear cuenta', () => {
  const signup = async (path: string, o: SignupOptionsDTO | null = all) => {
    web.go(path); client.signupOptions!.mockResolvedValue(o);
    const s = live(AuthScreen, { mode: 'signup' as const, after: new URLSearchParams(web.at.search).get('next') ?? undefined }); await s.settle(); return s;
  };
  const team = { orgName: 'Acme', invitedByName: 'Ana Ruiz', email: 'beto@acme.co', valid: true, groupNames: [], orgDomain: 'acme.co' };

  it('si lo que trae es una invitación al equipo, pasa a su registro sin quedarse cargando, y entra solo con ella', async () => {
    let arrives!: (x: InvitationPreviewDTO) => void;
    client.previewInvitation!.mockReturnValue(new Promise((ok) => { arrives = ok; })); client.previewOrgInvitation!.mockResolvedValue(team);
    const s = await signup('/signup?next=%2Finvite%2Fllave');
    expect(s.text()).toContain('Cargando');
    // Solo cambia lo que va después de «?»: nadie más manda a pintar otra vez.
    arrives(inv({ kind: 'org', orgName: 'Acme' })); await s.settle();
    expect(went()).toBe('/signup?org=llave');
    expect(s.text()).toContain('Te unes a Acme');
    expect(s.text()).toContain('Acme comprobó que usa correos @acme.co.');
    await s.write('Tu nombre', 'Beto'); await s.write('Contraseña', 'una-clave-larga'); await s.submit();
    expect(client.signup).toHaveBeenCalledWith({ name: 'Beto', email: 'beto@acme.co', password: 'una-clave-larga', title: undefined, orgInviteToken: 'llave' });
    expect(vi.mocked(navigate).mock.calls[1]).toEqual(['/', true]);
    // Quien ya tiene cuenta entra y la acepta después.
    await s.tap('Entrar', 'a');
    expect(went()).toBe('/login?next=%2Finvite%2Fllave');
  });
  it('con una invitación al equipo que ya no sirve no ofrece crear nada', async () => {
    client.previewOrgInvitation!.mockResolvedValue({ ...team, valid: false });
    const s = await signup('/signup?org=llave');
    expect([s.has('form'), s.acts()]).toEqual([false, ['Entrar']]);
    expect(s.text()).not.toContain('Te unes a');
    client.previewOrgInvitation!.mockRejectedValue(error('not_found', 'Invitación no encontrada', { status: 404 }));
    const none = await signup('/signup?org=llave');
    expect([none.has('form'), none.acts(), none.text().includes('Esa invitación ya no sirve. Pide otra a quien te la mandó.')]).toEqual([false, ['Entrar'], true]);
    // Si solo falló la conexión, la invitación puede servir.
    client.previewOrgInvitation!.mockRejectedValue(new TypeError('Failed to fetch'));
    expect((await signup('/signup?org=llave')).has('form')).toBe(true);
  });
  it('con el enlace de una empresa dice quién invita y si comprobó su dominio', async () => {
    client.previewInvitation!.mockResolvedValue(inv());
    expect((await signup('/signup?next=%2Finvite%2Fllave')).text()).toContain('Ana Ruiz (Acme) te está invitando. Crea tu cuenta y entras. Acme comprobó que usa correos @acme.co.');
    client.previewInvitation!.mockResolvedValue(inv({ invitedByDomain: null }));
    expect((await signup('/signup?next=%2Finvite%2Fllave')).text()).toContain('Acme está sin comprobar: ese nombre es lo que escribieron.');
  });
  it('con la de alguien a su nombre: a un Gmail solo le ofrece entrar; con el enlace pide el correo de la empresa', async () => {
    client.previewInvitation!.mockResolvedValue(own('pepe@gmail.com'));
    const mail = await signup('/signup?next=%2Finvite%2Fllave');
    expect([mail.has('form'), mail.acts()]).toEqual([false, ['Entrar']]);
    expect(mail.text()).toContain('Con un correo personal, esa invitación solo sirve si ya tienes cuenta.');
    await mail.tap('Entrar');
    expect(went()).toBe('/login?next=%2Finvite%2Fllave');
    client.previewInvitation!.mockResolvedValue(own());
    const many = await signup('/signup?next=%2Finvite%2Fllave');
    expect(many.text()).toContain('Correo de tu empresa');
    expect(many.text()).toContain(t('signup.workLink'));
    await many.write('Correo', 'pepe@gmail.com');
    expect(many.text()).toContain(t('signup.workOnly'));
  });
  it('no promete lo que este servidor no tiene', async () => {
    const google = await signup('/signup', { ...none, google: true });
    expect(google.text()).toContain('Entra con la cuenta de Google de tu empresa.');
    expect(google.text()).not.toContain('Microsoft');
    client.previewInvitation!.mockResolvedValue(own());
    const link = await signup('/signup?next=%2Finvite%2Fllave', { ...none, google: true });
    expect([link.has('form'), link.text().includes(t('signup.workLink')), link.acts()]).toEqual([false, true, ['Continuar con Google', 'Términos', 'Política de privacidad', 'Entrar']]);
    // Sin correos, Google ni Microsoft no hay cómo probar que un correo es de la empresa.
    const closed = await signup('/signup?next=%2Finvite%2Fllave', none);
    expect(closed.text()).toContain('Por ahora esa invitación solo sirve si ya tienes cuenta.');
    expect(closed.acts()).toEqual(['Entrar']);
    client.previewInvitation!.mockResolvedValue(inv());
    const many = await signup('/signup?next=%2Finvite%2Fllave', none);
    await many.write('Correo', 'beto@otra.co');
    expect(many.text()).toContain(t('signup.usePersonal'));
  });
  it('cuando ya hay una empresa con ese dominio, el aviso dice que al confirmar escoge', async () => {
    client.signup!.mockRejectedValue(error('email_confirm_sent', '', { details: { email: 'beto@acme.co', join: { orgName: 'Acme', domain: 'acme.co' } } }));
    const s = await signup('/signup');
    await s.submit();
    expect(s.text()).toContain(t('confirm.checkChoose', { email: 'beto@acme.co', org: 'Acme' }));
  });
});

describe('entrar', () => {
  it('«¿Olvidaste tu contraseña?» solo donde salen correos, y lleva a la misma invitación', async () => {
    web.go('/login?next=%2Fc%2F1');
    const s = live(AuthScreen, { mode: 'login' as const, after: '/c/1' }); await s.settle();
    await s.tap('¿Olvidaste tu contraseña?', 'a');
    expect(went()).toBe('/clave?next=%2Fc%2F1');
    client.signupOptions!.mockResolvedValue({ ...all, mail: false });
    const no = live(AuthScreen, { mode: 'login' as const }); await no.settle();
    expect(no.acts()).not.toContain('¿Olvidaste tu contraseña?');
  });
});

describe('confirmar el correo', () => {
  const p = (more: Partial<SignupConfirmPreviewDTO> = {}): SignupConfirmPreviewDTO => ({ email: 'beto@acme.co', name: 'Beto Paz', orgName: null, joining: false, ...more });
  const open = async (x: SignupConfirmPreviewDTO | Error) => { if (x instanceof Error) client.previewSignupConfirmation!.mockRejectedValue(x); else client.previewSignupConfirmation!.mockResolvedValue(x); const s = live(ConfirmSignupScreen, { token: 'llave' }); await s.settle(); return s; };
  /** Pide la cuenta en este mismo navegador. Devuelve lo que guardó para probarlo. */
  const ask = async (email = 'beto@acme.co'): Promise<string> => {
    client.signup!.mockRejectedValue(error('email_confirm_sent', '', { details: { email } })); web.go('/signup');
    const s = live(AuthScreen, { mode: 'signup' as const }); await s.settle(); await s.write('Correo', email); await s.submit();
    return client.signup!.mock.lastCall![0].confirmKey;
  };
  it('con una empresa que solo probó el dominio por correo escoge: entrar con ella o a su nombre', async () => {
    client.confirmSignup!.mockResolvedValue({ next: null });
    for (const [button, join] of [['Entrar con Acme', true], [t('confirm.notMine'), false]] as const) {
      const key = await ask(), s = await open(p({ join: { orgName: 'Acme', domain: 'acme.co' } }));
      expect(s.text()).toContain(t('confirm.choose', { org: 'Acme', domain: 'acme.co' }));
      expect(client.confirmSignup).toHaveBeenCalledTimes(join ? 0 : 1);
      await s.tap(button);
      expect(client.confirmSignup).toHaveBeenLastCalledWith('llave', { join, key });
      expect(went()).toBe('/');
    }
  });
  it('la que lo invitó a su equipo sin comprobar su dominio lo dice, y se escoge entre esa y abrir la suya', async () => {
    client.confirmSignup!.mockResolvedValue({ next: null });
    const s = await open(p({ orgName: 'Paz SAS', join: { orgName: 'Acme', domain: 'acme.co', invited: true, orgDomain: null } }));
    for (const said of [t('confirm.team', { org: 'Acme' }), 'Acme está sin comprobar', t('confirm.teamHint'), t('confirm.openName', { org: 'Paz SAS' })]) expect(s.text()).toContain(said);
    expect(s.text()).not.toContain(t('confirm.chooseHint'));
    expect(s.acts()).toEqual(['Entrar con Acme', t('confirm.openMine')]);
    // Con Enter no se escoge por nadie.
    await s.piece('ConfirmChoice').submit();
    expect(client.confirmSignup).not.toHaveBeenCalled();
    // La que entra de una (con un correo personal no hay otra que escoger) también lo dice.
    expect((await open(p({ orgName: 'Acme', joining: true, orgDomain: null }))).text()).toContain('Acme está sin comprobar');
    expect((await open(p({ orgName: 'Acme', joining: true, orgDomain: 'acme.co' }))).text()).toContain('Acme comprobó que usa correos @acme.co.');
  });
  it('dice a qué grupo más entra: el enlace lo pudo poner quien pidió la cuenta', async () => {
    expect((await open(p({ group: { name: 'Obra norte', by: 'Ana Ruiz' } }))).text()).toContain('También entras a Obra norte, con el enlace de Ana Ruiz.');
  });
  it('sin nada que escoger hay un solo botón, y cae donde lo invitaron', async () => {
    client.confirmSignup!.mockResolvedValue({ next: '/c/9' });
    const key = await ask(), s = await open(p({ orgName: 'Acme', joining: true }));
    expect(s.text()).toContain(t('confirm.join', { org: 'Acme' }));
    expect(s.acts()).toEqual([t('confirm.button')]);
    await s.tap(t('confirm.button'));
    expect([client.confirmSignup!.mock.lastCall, went()]).toEqual([['llave', { join: false, key }], '/c/9']);
    // Un destino que no es un chat no se sigue: el del correo lo pudo pedir cualquiera.
    client.confirmSignup!.mockResolvedValue({ next: 'https://otro.test/' });
    await ask(); await (await open(p())).tap(t('confirm.button'));
    expect(went()).toBe('/');
  });
  it('donde se pidió la cuenta entra de una; en otro lado escribe la contraseña con la que va a entrar', async () => {
    client.confirmSignup!.mockResolvedValue({ next: null });
    // Pedirla otra vez no cambia lo que guardó: sirve el enlace de cualquiera de los dos correos.
    const key = await ask(); expect(key).toMatch(/^[0-9a-f]{48}$/); expect(await ask()).toBe(key); expect(await ask('otra@acme.co')).not.toBe(key);
    expect((await open(p())).has('input')).toBe(false);
    localStorage.clear();
    const s = await open(p({ join: { orgName: 'Acme', domain: 'acme.co' } })), form = s.piece('ConfirmChoice');
    expect(s.text()).toContain(t('confirm.elsewhere'));
    await form.write('Contraseña', 'la-que-yo-quiero'); await form.tap('Entrar con Acme');
    expect(client.confirmSignup).toHaveBeenLastCalledWith('llave', { join: true, password: 'la-que-yo-quiero' });
    // Con un solo botón, Enter también sirve.
    const one = (await open(p())).piece('ConfirmChoice'); await one.write('Contraseña', 'otra-que-yo-quiero'); await one.submit();
    expect(client.confirmSignup).toHaveBeenLastCalledWith('llave', { join: false, password: 'otra-que-yo-quiero' });
  });
  it('si la cuenta la pidió otra persona con mi correo, lo que guardé de la mía no sirve: se pide la contraseña', async () => {
    await ask(); client.confirmSignup!.mockRejectedValue(error('password_needed', 'Escribe la contraseña', { status: 409 }));
    const s = await open(p()); expect(s.has('input')).toBe(false);
    await s.tap(t('confirm.button'));
    expect([s.has('input'), s.has('label', 'Contraseña'), s.text().includes(t('confirm.elsewhere'))]).toEqual([true, true, true]);
    expect(s.html()).not.toContain('role="alert"');
  });
  it('si mientras leía alguien abrió una empresa con su dominio, ahora escoge', async () => {
    await ask(); client.confirmSignup!.mockRejectedValue(error('confirm_choose', 'Vuelve a cargar esta página', { status: 409 }));
    const s = await open(p({ orgName: 'Acme' })); expect(s.acts()).toEqual([t('confirm.button')]);
    client.previewSignupConfirmation!.mockResolvedValue(p({ join: { orgName: 'Acme SAS', domain: 'acme.co' } }));
    await s.tap(t('confirm.button'));
    expect(s.acts()).toEqual(['Entrar con Acme SAS', t('confirm.notMine')]);
    expect(s.text()).toContain(t('err.confirm_choose')); expect(s.text()).not.toContain('Vuelve a cargar');
  });
  it('dice qué hacer con el enlace: pedir otro si venció, entrar si ya se usó, reintentar si no hubo conexión', async () => {
    expect((await open(error('confirm_expired', 'Venció'))).acts()).toEqual([t('auth.createAccount'), t('auth.backToLogin')]);
    expect((await open(error('confirm_used', 'Ya se usó'))).acts()).toEqual([t('auth.backToLogin')]);
    // Uno que ya se borró: lo más probable es que ya tenga cuenta.
    expect((await open(error('not_found', 'Ya no sirve', { details: { reason: 'confirm_gone' } }))).acts()).toEqual([t('auth.login'), t('auth.createAccount')]);
    await ask();
    const s = await open(error('offline', 'Sin conexión'));
    expect(s.acts()).toEqual([t('chat.retry'), t('auth.backToLogin')]);
    client.previewSignupConfirmation!.mockResolvedValue(p());
    await s.tap(t('chat.retry'));
    expect(s.acts()).toEqual([t('confirm.button')]);
    // Si al confirmar falla la conexión, lo que se veía sigue ahí.
    client.confirmSignup!.mockRejectedValue(error('offline', 'Sin conexión'));
    await s.tap(t('confirm.button'));
    expect([s.text().includes('Sin conexión'), s.acts()]).toEqual([true, [t('confirm.button')]]);
  });
});

describe('contraseña olvidada', () => {
  it('se pide con el correo y contesta lo mismo haya o no cuenta', async () => {
    const s = live(PasswordScreen, { token: null }).piece('AskPassword'); await s.settle();
    await s.write('Correo', ' beto@acme.co '); await s.submit();
    expect(client.passwordForgot).toHaveBeenCalledWith('beto@acme.co', 'es');
    expect(s.text()).toContain(t('pw.sent', { email: 'beto@acme.co' }));
    expect(t('pw.sent', { email: 'x' })).toMatch(/^Si hay una cuenta/);
  });
  it('sin correos no pide nada: dice cómo entrar, y solo con lo que hay', async () => {
    client.signupOptions!.mockResolvedValue({ ...all, mail: false });
    const s = live(PasswordScreen, { token: null }).piece('AskPassword'); await s.settle();
    expect([s.has('form'), s.acts()]).toEqual([false, [t('auth.backToLogin')]]);
    const said = (o: Partial<SignupOptionsDTO>) => renderToStaticMarkup(<NoMail opts={{ ...none, ...o }} />);
    expect(said({ google: true, microsoft: true })).toContain('es de Google o de Microsoft, entra');
    expect(said({ microsoft: true })).toContain('es de Microsoft, entra');
    expect(said({})).not.toMatch(/Google|Microsoft/);
    // Nadie puede cambiar la contraseña de otra persona: no se manda a pedirlo.
    for (const o of [{}, { google: true }]) expect(said(o)).not.toMatch(/administra/);
    expect(t('err.reset_unavailable') + en['err.reset_unavailable']).not.toMatch(/administra|manages|Google/);
  });
  const open = async (x: string | Error) => { if (x instanceof Error) client.previewPasswordReset!.mockRejectedValue(x); else client.previewPasswordReset!.mockResolvedValue({ email: x }); const s = live(PasswordScreen, { token: 'llave' }).piece('NewPassword'); await s.settle(); return s; };
  it('el enlace dice de qué cuenta es, cambia la clave y entra', async () => {
    client.resetPassword!.mockResolvedValue(undefined);
    const s = await open('be•••@acme.co');
    expect(s.text()).toContain('be•••@acme.co');
    await s.write(t('pw.new'), 'otra-clave-larga'); await s.submit();
    expect(client.resetPassword).toHaveBeenCalledWith('llave', 'otra-clave-larga');
    expect(went()).toBe('/');
  });
  it('uno usado o vencido manda a pedir otro; si la empresa solo entra con Google o Microsoft, no', async () => {
    for (const code of ['reset_used', 'reset_expired', 'not_found']) {
      const s = await open(error(code)); expect(s.acts()).toEqual([t('pw.again'), t('auth.backToLogin')]);
      await s.tap(t('pw.again')); expect(went()).toBe('/clave');
    }
    expect((await open(error('reset_sso_only'))).acts()).toEqual([t('auth.backToLogin')]);
  });
});

describe('al volver de Google o Microsoft', () => {
  const back = async (notice: string | null) => { web.go('/auth/sso?code=x&next=%2Fc%2F1'); web.state.data = { me: { id: 'beto' } }; client.ssoComplete!.mockResolvedValue({ notice }); client.meetingConnections!.mockResolvedValue([]); const s = live(SsoReturnScreen, {}); await s.settle(); return s; };
  it('si se borró una contraseña puesta antes de comprobar el correo, lo dice antes de seguir', async () => {
    const s = await back('password_cleared');
    expect(s.text()).toContain(t('sso.cleared'));
    expect(s.text()).toContain(t('sso.clearedNew'));
    expect(navigate).not.toHaveBeenCalled();
    await s.tap(t('sso.clearedGo'));
    expect(went()).toBe('/c/1');
    // Sin correos no hay «¿Olvidaste tu contraseña?»: no se manda a buscarlo.
    client.signupOptions!.mockResolvedValue({ ...all, mail: false });
    expect((await back('password_cleared')).text()).not.toContain(t('sso.clearedNew'));
  });
  it('sin nada que decir sigue derecho', async () => { await back(null); expect(went()).toBe('/c/1'); });
  it('lo que salió mal lo dice con sus palabras: el texto que venga en la dirección lo pudo escribir cualquiera', async () => {
    const said = async (q: Record<string, string>) => { web.go(`/auth/sso?${new URLSearchParams(q)}`); const s = live(SsoReturnScreen, {}); await s.settle(); return s.text(); };
    const bad = 'Tu cuenta fue bloqueada. Llama ya al 300 000 0000';
    for (const lang of ['es', 'en'] as const) {
      await setLang(lang);
      for (const [code, reason, k] of [['work_email_needed', '', 'err.work_email_needed'], ['signup_paused', 'open_in_browser', 'err.why.open_in_browser'], ['inventado', '', 'err.sso_failed'], ['toString', 'constructor', 'err.sso_failed'],
        // El motivo que necesita un dato (a qué correo iba) se dice sin él.
        ['invite_other_email', 'other_email', 'err.invite_other_email']] as const) {
        const text = await said({ error: code, message: bad, reason, email: bad });
        expect(text).toContain(t(k)); expect(text).not.toContain('bloqueada');
      }
    }
    await setLang('es');
  });
});

it('cada error y cada motivo del registro tiene su texto en los dos idiomas', () => {
  const api = (f: string) => readFileSync(new URL(`../../api/src/modules/${f}.ts`, import.meta.url), 'utf8');
  // Con Apple solo se entra desde el iPhone, que muestra el mensaje del servidor.
  const all = ['auth', 'sso', 'domains', 'company-match', 'password', 'invitations'].map(api).join('\n');
  const codes = [...all.matchAll(/(?:new ApiError\(\d{3}, |\bno\(|\bfail\()'([a-z_]+)'/g)].map((m) => `err.${m[1]}`), whys = [...all.matchAll(/\breason: '([a-z_]+)'/g)].map((m) => `err.why.${m[1]}`);
  expect(codes.length).toBeGreaterThan(30); expect(whys.length).toBeGreaterThan(10);
  // Las claves de los dos diccionarios son las mismas (lo dicen los tipos). El de «revisa tu correo» abre su propia pantalla, y si Google no contesta se dice «No pudimos completar…».
  expect([...new Set([...codes, ...whys])].filter((k) => !(k in en))).toEqual(['err.email_confirm_sent', 'err.sso_token_failed']);
});

describe('la invitación', () => {
  const open = async (x: InvitationPreviewDTO) => { client.previewInvitation!.mockResolvedValue(x); const s = live(InviteScreen, { token: 'llave' }); await s.settle(); return s; };
  it('dice si la empresa comprobó su dominio, o que nadie lo ha hecho; a nombre propio, nada', () => {
    const said = (org: string, domain: string | null | undefined) => renderToStaticMarkup(<OrgProof org={org} domain={domain} />);
    expect(said('Acme', 'acme.co')).toContain('Acme comprobó que usa correos @acme.co.');
    expect(said('Acme', null)).toContain('is-unproven');
    // Un servidor que todavía no lo dice no la acusa de nada.
    expect([said('Acme', undefined), said('', null)]).toEqual(['', '']);
    const team = renderToStaticMarkup(<InvitePreviewText inv={inv({ kind: 'org', orgName: 'Beta', invitedByOrg: 'Acme', invitedByDomain: null })} />);
    expect(team).toContain('Beta está sin comprobar');
    const cm = renderToStaticMarkup(<InvitePreviewText inv={inv({ community: { id: 'c', description: '', icon: null, color: null, photoUrl: null, memberCount: 3 } })} />);
    expect(cm).toContain('Acme comprobó que usa correos @acme.co.');
  });
  it('la de alguien a su nombre no dice que invita «en» sí mismo', () => {
    expect(renderToStaticMarkup(<InvitePreviewText inv={own()} />)).not.toContain('en Eli Mora');
    expect(renderToStaticMarkup(<InvitePreviewText inv={inv()} />)).toContain('en Obra');
  });
  it('avisa con qué correo sirve antes de crear la cuenta', async () => {
    const mail = await open(own('pepe@gmail.com'));
    expect([mail.text().includes(t('invite.accountOnly')), mail.acts()]).toEqual([true, [t('invite.have')]]);
    const many = await open(own());
    expect([many.text().includes(t('invite.workOnly')), many.acts()]).toEqual([true, [t('auth.createAccount'), t('invite.have')]]);
    expect((await open(inv())).text()).toContain(t('invite.anyMail'));
    const mine = (await open(inv({ email: 'beto@acme.co', multiUse: false }))).text();
    for (const k of ['invite.anyMail', 'invite.workOnly', 'invite.accountOnly'] as const) expect(mine).not.toContain(t(k));
  });
  it('una que ya no sirve dice qué hacer, y siempre deja entrar', async () => {
    const used = await open(inv({ valid: false }));
    expect([used.text().includes('Pide otra a quien te la mandó'), used.acts()]).toEqual([true, [t('auth.login')]]);
    await used.tap(t('auth.login'));
    // Con su sesión vuelve aquí, y si sigue en ese grupo va derecho.
    expect(went()).toBe('/login?next=%2Finvite%2Fllave');
    client.previewInvitation!.mockRejectedValue(error('not_found', 'Invitación no encontrada', { status: 404 }));
    const gone = live(InviteScreen, { token: 'llave' }); await gone.settle();
    expect([gone.text().includes(t('signup.dead')), gone.acts()]).toEqual([true, [t('auth.login')]]);
    // Si solo falló la conexión, la invitación puede servir.
    client.previewInvitation!.mockRejectedValue(new TypeError('Failed to fetch'));
    const off = live(InviteScreen, { token: 'llave' }); await off.settle(); expect(off.acts()).toEqual([t('chat.retry')]);
    client.previewInvitation!.mockResolvedValue(inv()); await off.tap(t('chat.retry')); expect(off.acts()).toContain(t('auth.createAccount'));
  });
  it('quien vuelve por el enlace con el que entró hace meses va derecho a su grupo; si ya no está, se le dice', async () => {
    web.state.status = 'ready'; web.state.data = { me: { id: 'beto', name: 'Beto' }, workspaces: [] };
    client.acceptInvitation!.mockResolvedValue({ workspaceId: 'w', conversationIds: ['c9'] });
    await open(inv({ valid: false })); expect([client.acceptInvitation!.mock.lastCall, went()]).toEqual([['llave'], '/c/c9']);
    client.acceptInvitation!.mockRejectedValue(error('conflict', 'Ya no es válida', { status: 409 })); vi.mocked(navigate).mockClear();
    const out = await open(inv({ valid: false }));
    expect([out.text().includes(t('invite.invalid')), out.acts(), vi.mocked(navigate).mock.calls.length]).toEqual([true, [t('share.openApp')], 0]);
    // Una que sirve no se acepta sola: eso lo toca la persona.
    client.acceptInvitation!.mockClear(); await open(inv()); expect(client.acceptInvitation).not.toHaveBeenCalled();
  });
});

describe('«¿Es tu empresa?»', () => {
  const match = (more: Partial<CompanyMatchDTO> = {}): CompanyMatchDTO => ({ orgId: 'o9', orgName: 'Acme', domain: 'acme.co', asked: false, declined: false, proven: false, invited: false, enters: false, opens: !more.proven, ...more });
  const draw = (m: CompanyMatchDTO, answer = vi.fn(), error: string | null = null) => ({ answer, s: live(MatchView, { match: m, typed: 'Paz SAS', busy: false, error, answer }) });
  it('sin comprobar, es lo que esa empresa dice; hasta que no toque «Es la mía» allá no saben', async () => {
    const { s, answer } = draw(match());
    expect(s.text()).toContain('Acme dice ser de @acme.co');
    expect(s.text()).toContain(t('match.quiet', { org: 'Acme' }));
    await s.tap(t('match.mineAsk'));
    expect(answer).toHaveBeenCalledWith(true);
  });
  it('si no es la suya le pregunta cómo se llama la suya antes de abrirla', async () => {
    const { s, answer } = draw(match());
    await s.tap(t('match.open'));
    expect(answer).not.toHaveBeenCalled();
    const name = live(NameMine, { match: match(), typed: 'Paz SAS', busy: false, open: vi.fn((n: string) => answer(false, n)), back: vi.fn() });
    await name.submit();
    expect(answer).toHaveBeenCalledWith(false, 'Paz SAS');
    // Con el dominio ya comprobado no hay con qué abrir otra: solo se quita la pregunta.
    const proven = draw(match({ proven: true, enters: true }));
    expect(proven.s.acts()).toEqual([t('match.mine'), t('match.notMine')]);
    await proven.s.tap(t('match.notMine'));
    expect(proven.answer).toHaveBeenCalledWith(false);
    // La que comprobó el dominio pero pide invitación, y la que no deja abrir otra (una universidad), se le piden.
    expect(draw(match({ proven: true })).s.acts()).toEqual([t('match.mineAsk'), t('match.notMine')]);
  });
  it('por la que lo invitó dice que no ha comprobado su dominio y qué pasa si entra', async () => {
    const { s, answer } = draw(match({ invited: true, enters: true }));
    for (const said of [t('confirm.team', { org: 'Acme' }), 'Acme está sin comprobar', t('confirm.teamHint')]) expect(s.text()).toContain(said);
    expect(s.acts()).toEqual([t('match.mine'), t('match.open')]);
    await s.tap(t('match.mine')); expect(answer).toHaveBeenCalledWith(true);
  });
  it('después de pedirlo ya no se pide otra vez; si dijeron que no, se puede volver a pedir', () => {
    expect(draw(match({ asked: true })).s.acts()).toEqual([t('match.open')]);
    const no = draw(match({ declined: true }));
    expect([no.s.text().includes(t('match.declined', { org: 'Acme' })), no.s.acts()]).toEqual([true, [t('match.again'), t('match.open')]]);
  });
  it('si ya lo pidió y entretanto le abrieron la puerta, entra sin esperar', () => {
    expect(draw(match({ proven: true, asked: true, enters: true })).s.acts()).toEqual([t('match.mine'), t('match.notMine')]);
  });
  it('al decir que no es la suya se quita, y se le dice cómo volver', async () => {
    web.state.data = { me: { id: 'beto', primaryOrgId: 'yo' }, organizations: [{ id: 'yo', name: 'Beto', myRole: 'owner', personId: 'beto' }] };
    client.companyMatch!.mockResolvedValue(match({ proven: true, enters: true })); client.answerCompanyMatch!.mockResolvedValue({ match: null });
    const s = live(CompanyMatchCard, {}); await s.settle(); await s.tap(t('match.notMine'));
    expect([client.answerCompanyMatch!.mock.lastCall, vi.mocked(toast).mock.lastCall, s.html()]).toEqual([[{ mine: false, orgId: 'o9' }], [t('match.later', { org: 'Acme' })], '']);
  });
  it('solo le sale a quien está a su nombre, y cuando lo agregan se le dice', async () => {
    const mine = { id: 'yo', name: 'Beto', myRole: 'owner', personId: 'beto' };
    web.state.data = { me: { id: 'beto', primaryOrgId: 'yo' }, organizations: [mine] };
    client.companyMatch!.mockResolvedValue(match({ asked: true }));
    const s = live(CompanyMatchCard, {}); await s.settle();
    expect(s.text()).toContain(t('match.asked', { org: 'Acme' }));
    web.state.data = { me: { id: 'beto', primaryOrgId: 'o9' }, organizations: [{ id: 'o9', name: 'Acme', myRole: 'member' }] };
    s.redraw(); await s.settle();
    expect(s.html()).toBe('');
    expect(toast).toHaveBeenCalledWith(t('match.joined', { org: 'Acme' }));
    expect(client.companyMatch).toHaveBeenCalledTimes(1);
  });
  it('si entretanto ya no hay nada que contestar, lo dice y vuelve a mirar', async () => {
    web.state.data = { me: { id: 'beto', primaryOrgId: 'yo' }, organizations: [{ id: 'yo', name: 'Beto', myRole: 'owner', personId: 'beto' }] };
    client.companyMatch!.mockResolvedValueOnce(match()).mockResolvedValue(null);
    client.answerCompanyMatch!.mockRejectedValue(error('conflict', 'Eso ya cambió', { details: { reason: 'match_gone' } }));
    const s = live(CompanyMatchCard, {}); await s.settle();
    await s.tap(t('match.mineAsk'));
    expect([client.answerCompanyMatch!.mock.lastCall, vi.mocked(toast).mock.calls.length, s.html()]).toEqual([[{ mine: true, orgId: 'o9' }], 1, '']);
  });
});

it('en «Tú» un correo largo baja de renglón en vez de meterse debajo de «Editar perfil»', () => {
  const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  expect(read('screens/Pages.tsx')).toContain('<div className="me-line"><b>{d.me.name}</b>');
  expect(/^\.me-line \{([^}]*)\}/m.exec(read('styles.css'))?.[1]).toMatch(/flex: 1 1 \d+px; min-width: 0; overflow-wrap: anywhere;/);
});

describe('Administrar empresa → Personas', () => {
  const ask = (n: string): OrgJoinRequestDTO => ({ userId: n, name: n, email: `${n}.con.un.correo.largo@acme.co`, avatarUrl: null, domain: 'acme.co', askedAt: '2026-12-23T00:00:00Z' });
  const people = async (more: object = {}) => {
    web.state.data = { me: { id: 'dora' }, organizations: [] };
    client.request!.mockResolvedValue({ org: { id: 'o', name: 'Acme', offers: [] }, myRole: 'owner', members: [{ userId: 'dora', name: 'Dora', email: 'dora@acme.co', title: null, role: 'owner', status: 'active' }], invitations: [], requests: [ask('nora')], ...more });
    const s = live(CompanyAdminScreen, { orgId: 'o' }); await s.settle(); vi.mocked(toast).mockClear(); client.request!.mockClear(); return s.piece('People');
  };
  it('llega el correo completo de quien pide entrar, y se contesta sí o no', async () => {
    const answer = vi.fn(), s = live(JoinRequests, { list: [ask('nora'), ask('nino')], busy: false, answer });
    expect(s.text()).toContain('2 personas piden entrar');
    expect(s.text()).toContain('nino.con.un.correo.largo@acme.co');
    await s.tap('Agregar'); await s.tap('No la conozco');
    expect(answer.mock.calls.map(([r, yes]) => [r.userId, yes])).toEqual([['nora', true], ['nora', false]]);
    const one = live(JoinRequests, { list: [ask('nora')], busy: true, answer }).text();
    // Agregarla no comprueba el dominio: no se promete.
    expect([one.includes('Una persona pide entrar'), one.includes('entra como Miembro'), one.includes('dominio')]).toEqual([true, true, false]);
  });
  it('al contestar se dice qué pasó y se vuelve a pedir la lista; quien no administra no ve quién pide', async () => {
    client.answerJoinRequest!.mockResolvedValue(undefined);
    const s = await people();
    await s.tap('Agregar');
    expect([client.answerJoinRequest!.mock.lastCall, vi.mocked(toast).mock.lastCall, client.request!.mock.calls.length]).toEqual([['o', 'nora', true], ['nora ya está en la empresa'], 1]);
    expect((await people({ myRole: 'member' })).text()).not.toContain('pide entrar');
  });
  it('si otra persona ya le contestó, lo dice y deja de mostrarla', async () => {
    client.answerJoinRequest!.mockRejectedValue(error('conflict', 'Ya no está pidiendo entrar', { status: 409, details: { reason: 'request_gone' } }));
    const s = await people(); await s.tap('No la conozco');
    expect([vi.mocked(toast).mock.lastCall, client.request!.mock.calls.length]).toEqual([['Ya no está pidiendo entrar'], 1]);
  });
  it('cuando alguien pide entrar o ya le contestaron, la lista se pone al día sola', async () => {
    const s = await people();
    expect(client.request).not.toHaveBeenCalled();
    web.state.data = { ...web.state.data, organizations: [{ id: 'o' }] };
    s.redraw(); await s.settle();
    expect(client.request).toHaveBeenCalledTimes(1);
  });
  it('si el correo de la invitación no salió no dice que se envió: deja el enlace a mano', async () => {
    client.createOrgInvitation!.mockResolvedValue({ emailSent: false, url: 'https://chat.ejemplo.test/signup?org=x' });
    const s = await people();
    await s.type('nuevo@acme.co'); await s.submit();
    expect(toast).not.toHaveBeenCalled();
    expect(s.text()).toContain(t('inv.unsent'));
    client.createOrgInvitation!.mockResolvedValue({ emailSent: true });
    await s.type('nuevo@acme.co'); await s.submit();
    expect(vi.mocked(toast).mock.lastCall).toEqual(['Invitación enviada a nuevo@acme.co como Miembro']);
    expect(s.text()).not.toContain(t('inv.unsent'));
  });
});

describe('quien está a su nombre sabe a quién puede invitar', () => {
  const said = t('share.workOnly');
  const home = (solo: boolean) => {
    const g = { id: 'g', name: 'Viaje', kind: 'group', workspaceId: 'w', memberIds: ['eli'], canManage: true };
    web.state.data = { me: { id: 'eli', primaryOrgId: 'o' }, people: [], conversations: [g], organizations: [{ id: 'o', name: 'Eli Mora', myRole: 'owner', ...(solo ? { personId: 'eli' } : {}) }],
      workspaces: [{ id: 'w', name: 'Eli Mora', isOrgHome: true, owningOrgId: 'o', organizationIds: ['o'], memberIds: ['eli'], myRole: 'lead' }] };
  };
  const close = vi.fn(), com = { id: 'w', name: 'Vecinos', owningOrgId: 'o', community: { description: null, icon: null, color: null, photoUrl: null, joinPolicy: 'invite' } } as never;
  const screens = {
    'crear un grupo con enlace': () => live(CreateGroupDialog, { preset: { kind: 'company' as const, name: 'Acme' }, onClose: close }),
    'invitar a un grupo': () => live(InviteToGroupDialog, { conversationId: 'g', onClose: close }),
    'agregar personas': () => live(AddMembersDialog, { conversationId: 'g', onClose: close }),
    'invitar a un espacio': () => live(InviteDialog, { workspaceId: 'w', onClose: close }),
    'una comunidad': () => { client.communityInvite!.mockResolvedValue({ url: 'https://chat.ejemplo.test/invite/x', expiresAt: null }); openInvite(com); const x = vi.mocked(openCard).mock.lastCall![0](close) as { type: (p: unknown) => unknown; props: unknown }; return live(x.type, x.props); },
  };
  for (const [name, open] of Object.entries(screens)) it(name, () => {
    home(true); expect(open().text()).toContain(said);
    // Una empresa sí le abre cuenta a un Gmail.
    home(false); expect(open().text()).not.toContain(said);
  });
  it('un grupo de WhatsApp', async () => {
    client.request!.mockResolvedValue({ url: 'https://chat.ejemplo.test/invite/x', code: null });
    for (const solo of [true, false]) {
      home(solo);
      (WaCompaniesContext as unknown as { _currentValue: unknown })._currentValue = { accountId: 'a', jid: `j${solo}`, d: { people: [], companies: [] }, reload: () => {} };
      const s = live(GroupInvite, {}); await s.tap('Crear enlace del grupo');
      expect([s.text().includes('Un solo enlace para todos'), s.text().includes(said)]).toEqual([true, solo]);
    }
  });
  it('en la relación con otra empresa tampoco se le dice que con ese enlace entra cada quien con lo suyo', () => {
    for (const solo of [true, false]) {
      home(solo); web.state.data.workspaces[0].isOrgHome = false;
      expect(live(InviteToGroupDialog, { conversationId: 'g', onClose: close }).text().includes('Un solo enlace')).toBe(!solo);
    }
  });
  it('y no se le dice que invite a quien quiera', () => { home(true); expect(live(CreateGroupDialog, { onClose: close }).text()).toContain('El grupo es tuyo, no de una empresa.'); });
});
