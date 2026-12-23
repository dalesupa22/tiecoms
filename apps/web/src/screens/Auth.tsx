import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { InvitationPreviewDTO, OrgInvitationPreviewDTO, SignupConfirmPreviewDTO, SignupOptionsDTO } from '@tiecoms/contracts';
import { client, isDesktop, platform } from '../app-client.ts';
import { codeText, errorText, getLang, t } from '../i18n.ts';
import { sharedPath } from '../app-links.ts';
import { asset, navigate, queryParam } from '../router.ts';
import { emailHint, emailNote, inviteIn, invitedBy, signupView, type Invited } from '../signup.ts';
import { OrgProof, whereInvited } from './Groups.tsx';
import { connect as connectCalendar } from './Meetings.tsx';

/** Con qué se entró (Google o Microsoft): al volver se ofrece conectar ese mismo calendario. */
const SSO_PROVIDER = 'chaggu:sso-provider';
const askKey = (userId: string) => `chaggu:cal-ask:${userId}`;
const safe = <T,>(fn: () => T, fallback: T) => { try { return fn(); } catch { return fallback; } };
/** Desde qué invitación tocó «Continuar con Google» para crear su cuenta: al volver entra de una a ese grupo. */
const JOINING = 'chaggu:joining';
/** El correo ya escrito al entrar, para no repetirlo al pedir otra contraseña. Nunca va en la dirección. */
let typed = '';
/**
 * Las cuentas que se pidieron en este navegador, con algo al azar que solo él y el servidor conocen: al confirmar aquí mismo no se vuelve a escribir la
 * contraseña (docs/REGISTRO.md). El mismo correo conserva el suyo, para que sirva el enlace de cualquiera de los que pidió. Quedan las últimas tres.
 */
const ASKED = 'chaggu:signup-asked';
const asked = () => safe(() => JSON.parse(localStorage.getItem(ASKED) ?? '[]') as { email: string; key: string }[], []);
const keyFor = (email: string) => safe(() => asked().find((x) => x.email === email.trim().toLowerCase())?.key, undefined);
const keepKey = (email: string, key: string | null) => {
  const mail = email.trim().toLowerCase();
  safe(() => localStorage.setItem(ASKED, JSON.stringify([...(key ? [{ email: mail, key }] : []), ...asked().filter((x) => x.email !== mail)].slice(0, 3))), undefined);
};
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');

/** El marco de estas pantallas: el logo y una columna. */
const Frame = ({ children }: { children: ReactNode }) => (
  <div className="auth"><div className="auth-card"><img src={asset('/chaggu-logo.svg')} alt="chaggu" width={180} height={78} />{children}</div></div>
);
const toLogin = () => navigate(`/login${location.search}`, true);
/** «Google», «Microsoft» o los dos: solo los que este servidor tiene. */
const ssoNames = (o: SignupOptionsDTO | null | undefined) => (o?.google && o.microsoft ? t('pw.or') : o?.google ? 'Google' : o?.microsoft ? 'Microsoft' : null);

/** Después de entrar. Crear la cuenta desde una invitación es aceptarla; si algo falla, su pantalla dice qué pasó. */
async function enter(to: string | undefined, joins: string | null) {
  if (joins) {
    try {
      navigate(whereInvited(await client.acceptInvitation(joins)), true);
      return;
    } catch { /* sigue a la invitación */ }
  }
  navigate(to ?? '/', true);
}

export function AuthScreen({ mode, after: next }: { mode: 'login' | 'signup'; after?: string }) {
  const orgToken = new URLSearchParams(location.search).get('org') ?? undefined;
  /** Cambió solo lo que va después de «?»: la pantalla no se vuelve a montar, y hay que leerlo otra vez. */
  const [, reread] = useState('');
  const [orgInvite, setOrgInvite] = useState<OrgInvitationPreviewDTO | null>(null), [noInvite, setNoInvite] = useState(false);
  const [f, setF] = useState({ name: '', email: '', password: '', orgName: '', title: '' });
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  /** Correo corporativo: la cuenta nace al confirmar el correo (docs/REGISTRO.md). */
  const [confirmSent, setConfirmSent] = useState<{ email: string; orgName?: string; join?: SignupConfirmPreviewDTO['join'] } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const joining = mode === 'signup' && !!orgToken;
  // Quien crea su cuenta con la invitación al equipo ya queda adentro: no va a ninguna otra parte.
  const after = joining ? undefined : next;
  // Quién puede abrir una cuenta por su lado, y quién lo invita. undefined: preguntando; así no aparece un formulario que después se quita.
  const token = mode === 'signup' && !joining ? inviteIn(after) : null;
  const [opts, setOpts] = useState<SignupOptionsDTO | null | undefined>(undefined);
  const [invite, setInvite] = useState<InvitationPreviewDTO | null | undefined>(undefined);
  useEffect(() => { client.signupOptions().catch(() => null).then(setOpts); }, []);
  // Lo que salió mal al entrar no es de quien ahora crea su cuenta.
  useEffect(() => { setError(null); setInfo(null); }, [mode]);

  useEffect(() => {
    if (!joining) return;
    setNoInvite(false);
    client.previewOrgInvitation(orgToken!).then((p) => { setOrgInvite(p); if (p.email) setF((x) => ({ ...x, email: p.email! })); }).catch((e) => { const gone = e?.status === 404; setNoInvite(gone); setError(gone ? t('signup.dead') : errorText(e)); });
  }, [joining, orgToken]);

  // Llega desde la invitación a un grupo: si es para un correo, ya viene escrito.
  useEffect(() => {
    if (!token) return;
    client.previewInvitation(token).catch(() => null).then((p) => {
      // La del equipo de una empresa tiene su propio registro, que entra sin confirmar el correo.
      if (p?.valid && p.kind === 'org') { navigate(`/signup?org=${encodeURIComponent(token)}`, true); reread(token); return; }
      setInvite(p); if (p?.valid && p.email) setF((x) => ({ ...x, email: p.email! }));
    });
  }, [token]);

  const guest = invite?.valid ? invite : null;
  const invited: Invited = joining ? 'team' : guest ? invitedBy(guest) : null;
  const forEmail = (joining ? orgInvite?.email : guest?.email) ?? null;
  const loading = mode === 'signup' && (opts === undefined || (!!token && invite === undefined));
  const dead = joining && (noInvite || orgInvite?.valid === false);
  const view = mode === 'login' ? { closed: false, form: true, google: opts?.google ?? true, microsoft: opts?.microsoft ?? true } : signupView(opts ?? null, invited, dead);
  const note = mode === 'signup' ? emailNote(opts ?? null, invited, forEmail, f.email) : null, hint = emailHint(invited, forEmail);
  /** Con esa invitación solo entra quien ya tiene cuenta. */
  const accountOnly = !!guest && !loading && view.closed;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const confirmKey = keyFor(f.email) ?? newKey();
    try {
      if (mode === 'login') await client.login(f.email, f.password);
      else await client.signup({
        name: f.name, email: f.email, password: f.password, title: f.title || undefined,
        ...(after && after.startsWith('/') && !after.startsWith('//') ? { next: after } : {}),
        ...(joining ? { orgInviteToken: orgToken } : { confirmKey, ...(f.orgName.trim() ? { orgName: f.orgName.trim() } : {}) }),
      });
      await enter(after, guest ? token : null);
    } catch (err: any) {
      if (err?.code === 'email_confirm_sent') {
        keepKey(f.email, confirmKey);
        setConfirmSent({ email: err.details?.email ?? f.email, orgName: err.details?.orgName, join: err.details?.join });
      } else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  // Si ya tiene cuenta, la invitación al equipo la acepta después de entrar.
  const back = joining ? `/invite/${encodeURIComponent(orgToken!)}` : after, q = back ? `?next=${encodeURIComponent(back)}` : '';
  async function sso(provider: 'google' | 'microsoft') {
    setBusy(true);
    setError(null);
    try {
      const url = await client.ssoStartUrl(provider, {
        next: after, ...(joining ? { orgInviteToken: orgToken } : mode === 'signup' && f.orgName.trim() ? { orgName: f.orgName.trim() } : {}),
        ...(isDesktop ? { redirectScheme: 'chaggu' as const } : {}),
      });
      if (!isDesktop) {
        safe(() => { sessionStorage.setItem(SSO_PROVIDER, provider); if (guest) sessionStorage.setItem(JOINING, token!); else sessionStorage.removeItem(JOINING); }, undefined);
        location.assign(url);
        return;
      }
      // Escritorio: Google no deja entrar desde un WebView; se abre el navegador y vuelve por chaggu://auth/callback.
      await (window as any).__TAURI_INTERNALS__.invoke('plugin:opener|open_url', { url });
      setInfo(t('auth.ssoInBrowser'));
      setBusy(false);
    } catch (err: any) {
      setError(errorText(err));
      setBusy(false);
    }
  }
  if (confirmSent) {
    const { email, orgName, join } = confirmSent;
    return (
      <Frame>
        <h2>📬 {t('confirm.checkTitle')}</h2>
        <p role="status">{join ? t('confirm.checkChoose', { email, org: join.orgName }) : orgName ? t('confirm.checkJoin', { email, org: orgName }) : t('confirm.checkCreate', { email })}</p>
        <p className="small muted">{t('confirm.checkSpam')}</p>
        <button className="btn" onClick={() => setConfirmSent(null)}>{t('confirm.changeEmail')}</button>
      </Frame>
    );
  }
  // Al celular no entra por aquí con Google (lo hacen las apps): la web y el escritorio, este por el navegador del sistema.
  const quick = (platform === 'web' || isDesktop) && (view.google || view.microsoft);
  return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo-animado.svg')} alt="chaggu" width={220} height={96} />
        {mode === 'login' && <p className="muted" style={{ fontSize: 16, margin: 0 }}>{t('brand.tagline')}</p>}
        {mode === 'signup' && !joining && (loading ? <p className="muted" style={{ margin: 0 }}>{t('common.loading')}</p>
          : guest ? <InvitedBy inv={guest} only={!accountOnly ? null : invited === 'account' ? 'signup.accountOnly' : 'signup.accountNow'} />
          : <div className="auth-head">
              <h1>{t(view.closed ? 'signup.closedTitle' : 'signup.title')}</h1>
              <p>{t(view.closed ? 'signup.closed' : opts?.mode === 'corporate' ? (view.form ? 'signup.alone' : 'signup.aloneSso') : 'signup.any', { how: ssoNames(opts) ?? '' })}</p>
              {!!token && <div className="error" role="alert">{t('signup.dead')}</div>}
            </div>)}
        {joining && orgInvite && (
          <div className="card auth-invited">
            <b>{orgInvite.valid ? t('auth.joining', { org: orgInvite.orgName }) : orgInvite.orgName}</b>
            <div className="small muted">{orgInvite.valid ? t('auth.joiningBy', { name: orgInvite.invitedByName }) : t('auth.inviteInvalid')}</div>
            {orgInvite.valid && !!orgInvite.groupNames?.length && <div className="small muted">{t('auth.joiningGroups', { groups: orgInvite.groupNames.join(', ') })}</div>}
            {orgInvite.valid && <OrgProof org={orgInvite.orgName} domain={orgInvite.orgDomain} />}
          </div>
        )}
        {!loading && guest && !view.form && !accountOnly && hint && <p className="small muted">{t(hint)}</p>}
        {!loading && quick && (
          <div className="sso">
            {view.google && <button type="button" className="btn sso-btn" disabled={busy} onClick={() => sso('google')}><GoogleMark /> {t('auth.withGoogle')}</button>}
            {view.microsoft && <button type="button" className="btn sso-btn" disabled={busy} onClick={() => sso('microsoft')}><MicrosoftMark /> {t('auth.withMicrosoft')}</button>}
            {view.form && <div className="sso-or"><span>{t('auth.orEmail')}</span></div>}
          </div>
        )}
        {!loading && !view.form && error && <div className="error" role="alert">{error}</div>}
        {!loading && !view.form && info && !error && <div className="small muted" role="status">{info}</div>}
        {!loading && view.form && <form onSubmit={submit}>
          {mode === 'signup' && <label className="field"><span>{t('auth.name')}</span><input className="input" autoComplete="name" required value={f.name} onChange={set('name')} /></label>}
          <label className="field"><span>{t(mode === 'signup' && (invited === 'work' || (!invited && opts?.mode === 'corporate')) ? 'signup.workEmail' : 'auth.email')}</span>
            <input className="input" type="email" autoComplete="email" required value={f.email} onChange={set('email')} readOnly={mode === 'signup' && !!forEmail} aria-describedby={mode === 'signup' ? 'signup-mail' : undefined} />
            {mode === 'signup' && <small id="signup-mail" className={note?.warn ? 'signup-warn' : 'hint'} aria-live="polite">{note ? t(note.key, { email: forEmail ?? f.email.trim(), how: ssoNames(opts) ?? '' }) : hint && t(hint)}</small>}
          </label>
          <label className="field"><span>{t('auth.password')}</span><input className="input" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'signup' ? 10 : 1} value={f.password} onChange={set('password')} />
            {mode === 'signup' && <small className="hint">{t('auth.passwordHint')}</small>}
          </label>
          {/* Lo opcional va al final: con nombre, correo y contraseña ya puede entrar. */}
          {mode === 'signup' && !invited && <label className="field"><span>{t('signup.company')}</span><input className="input" autoComplete="organization" value={f.orgName} onChange={set('orgName')} placeholder={t('auth.companyPh')} /><small className="hint">{t('signup.companyHint')}</small></label>}
          {mode === 'signup' && <label className="field"><span>{t('auth.title')}</span><input className="input" autoComplete="organization-title" value={f.title} onChange={set('title')} /></label>}
          {error && <div className="error" role="alert">{error}</div>}
          {info && !error && <div className="small muted" role="status">{info}</div>}
          <button className="btn primary" disabled={busy}>{busy ? t('common.wait') : mode === 'login' ? t('auth.login') : invited ? t('auth.signupJoin') : t('auth.signup')}</button>
        </form>}
        {/* Mientras el servidor dice si salen correos guarda su lugar: nada se corre bajo el dedo. */}
        {mode === 'login' && (opts === undefined || opts?.mail) && <a className="auth-forgot" style={opts ? undefined : { visibility: 'hidden' }} href={asset(`/clave${q}`)}
          onClick={(e) => { e.preventDefault(); typed = f.email.trim(); navigate(`/clave${q}`); }}>{t('auth.forgot')}</a>}
        {accountOnly && <button type="button" className="btn primary" onClick={() => navigate(`/login${q}`)}>{t('auth.login')}</button>}
        {mode === 'signup' && !loading && !view.closed && <Terms />}
        {mode === 'signup' && !loading && !invited && <InviteCode open={view.closed} />}
        {!accountOnly && <div className="auth-switch">
          {mode === 'login'
            ? <>{t('auth.noAccount')} <a href={asset(`/signup${q}`)} onClick={(e) => { e.preventDefault(); navigate(`/signup${q}`); }}>{t('auth.createAccount')}</a></>
            : <>{t('auth.haveAccount')} <a href={asset(`/login${q}`)} onClick={(e) => { e.preventDefault(); navigate(`/login${q}`); }}>{t('auth.login')}</a></>}
        </div>}
      </div>
    </div>
  );
}

/** Quién lo invita y a qué, encima del formulario: para eso está creando la cuenta. `only`: por qué con esa invitación solo entra quien ya tiene una. */
function InvitedBy({ inv, only }: { inv: InvitationPreviewDTO; only: 'signup.accountOnly' | 'signup.accountNow' | null }) {
  const org = inv.invitedByOrg && inv.invitedByOrg !== inv.invitedByName ? ` (${inv.invitedByOrg})` : '';
  return (
    <div className="card auth-invited">
      <b>{(!inv.community && inv.groupNames?.length ? inv.groupNames.join(', ') : null) ?? inv.workspaceName}</b>
      <span className="small muted">{only ? t(only, { name: inv.invitedByName }) : t('signup.invitedBy', { name: inv.invitedByName, org })}</span>
      <OrgProof org={inv.invitedByOrg} domain={inv.invitedByDomain} />
    </div>
  );
}

/** «Al crear tu cuenta aceptas los Términos y la Política de privacidad», como en los celulares: nada que marcar. */
function Terms() {
  const site = 'https://www.chaggu.com', es = getLang() === 'es';
  const [a, b, c] = t('signup.terms', { terms: '\n', privacy: '\n' }).split('\n');
  return (
    <p className="auth-terms">{a}<a href={`${site}${es ? '/terminos/' : '/en/terms/'}`} target="_blank" rel="noreferrer">{t('signup.termsLink')}</a>{b}
      <a href={`${site}${es ? '/privacidad/' : '/en/privacy/'}`} target="_blank" rel="noreferrer">{t('signup.privacyLink')}</a>{c}</p>
  );
}

/** A quien le dictaron el código en vez de pasarle el enlace. */
function InviteCode({ open: first }: { open: boolean }) {
  const [open, setOpen] = useState(first), [code, setCode] = useState('');
  const ok = code.replace(/[^a-z0-9]/gi, '').length >= 8;
  if (!open) return <button type="button" className="btn ghost small auth-code" onClick={() => setOpen(true)}>{t('signup.haveCode')}</button>;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) navigate(`/invite/${encodeURIComponent(code.trim())}`); }}>
      <label className="field"><span>{t('join.label')}</span>
        <input className="input code-input" autoFocus={!first} autoCapitalize="characters" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} placeholder="K7QM-4XPA" /></label>
      <button className="btn" disabled={!ok}>{t('join.look')}</button>
    </form>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function MicrosoftMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" /><rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" /><rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}

/** Regreso de Google/Microsoft: /auth/sso?code=… o ?error=…&reason=… */
export function SsoReturnScreen() {
  const [error, setError] = useState<string | null>(null);
  /** Después de entrar con Google o Microsoft se pide, una vez, acceso a ese calendario (citas sin cruces, eventos en su agenda). */
  const [ask, setAsk] = useState<{ provider: 'google' | 'microsoft'; next: string } | null>(null);
  /** Se borró una contraseña puesta antes de comprobar el correo: se dice una vez, antes de seguir. `mail`: puede pedir otra. */
  const [cleared, setCleared] = useState<{ mail: boolean; go: () => void } | null>(null);
  useEffect(() => {
    const code = queryParam('code');
    const next = queryParam('next');
    const failed = queryParam('error');
    if (failed) { setError(codeText(failed, queryParam('reason'))); return; }
    if (!code) { setError(t('err.sso_failed')); return; }
    // El código es de un solo uso: se quita de la barra de direcciones antes de canjearlo.
    history.replaceState(null, '', location.pathname);
    const to = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
    const provider = safe(() => sessionStorage.getItem(SSO_PROVIDER), null);
    const joins = safe(() => sessionStorage.getItem(JOINING), null);
    safe(() => { sessionStorage.removeItem(SSO_PROVIDER); sessionStorage.removeItem(JOINING); }, undefined);
    const go = async () => {
      if (joins && joins === inviteIn(to)) { await enter(to, joins); return; }
      const me = client.getState().data?.me.id;
      // Con un destino explícito, posponer la invitación opcional al calendario.
      // Su autorización vuelve a Ajustes y se perdería el mensaje que abrió la persona.
      const target = new URL(to, location.href);
      if (!sharedPath(target.pathname, target.search) && (provider === 'google' || provider === 'microsoft') && me && !safe(() => localStorage.getItem(askKey(me)), null)) {
        const c = (await client.meetingConnections().catch(() => [])).find((x) => x.provider === provider);
        if (c?.available && c.status !== 'active') { setAsk({ provider, next: to }); return; }
      }
      navigate(to, true);
    };
    client.ssoComplete(code).then(async ({ notice }) => {
      if (notice !== 'password_cleared') return go();
      const o = await client.signupOptions().catch(() => null);
      setCleared({ mail: !!o?.mail, go: () => { setCleared(null); void go(); } });
    }).catch((e) => setError(errorText(e)));
  }, []);
  if (cleared) return (
    <Frame>
      <h2>{t('sso.clearedTitle')}</h2>
      <p>{t('sso.cleared')}{cleared.mail && ` ${t('sso.clearedNew')}`}</p>
      <button className="btn primary" onClick={cleared.go}>{t('sso.clearedGo')}</button>
    </Frame>
  );
  if (ask) {
    const name = ask.provider === 'google' ? 'Google Calendar' : 'Outlook';
    const later = () => { const me = client.getState().data?.me.id; if (me) safe(() => localStorage.setItem(askKey(me), String(Date.now())), undefined); navigate(ask.next, true); };
    return (
      <div className="auth">
        <div className="auth-card">
          <img src={asset('/chaggu-logo-animado.svg')} alt="chaggu" width={220} height={96} />
          <h2>{t('calAsk.title', { name })}</h2>
          <p className="muted">{t('calAsk.body', { name })}</p>
          <button className="btn primary" onClick={() => { const me = client.getState().data?.me.id; if (me) safe(() => localStorage.setItem(askKey(me), String(Date.now())), undefined); void connectCalendar(ask.provider); }}>{t('calAsk.allow', { name })}</button>
          <button className="btn ghost" onClick={later}>{t('calAsk.later')}</button>
          <p className="muted small">{t('calAsk.fine')}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo-animado.svg')} alt="chaggu" width={220} height={96} />
        {error
          ? <>
              <div className="error" role="alert">{error}</div>
              <button className="btn primary" onClick={() => navigate('/login', true)}>{t('auth.backToLogin')}</button>
            </>
          : <p className="muted">{t('common.wait')}</p>}
      </div>
    </div>
  );
}

/** Un enlace de un correo que no abrió: ya no sirve, o solo falló la conexión. */
interface Failed { code: string | null; text: string }
interface Act { label: string; run: () => void }
const failed = (e: any): Failed => ({ code: e?.code ?? null, text: errorText(e) });
/** Con estos no hay nada que reintentar. */
const DEAD = ['confirm_used', 'confirm_expired', 'reset_used', 'reset_expired', 'reset_sso_only', 'not_found', 'conflict', 'domain_claimed'];
const isDead = (e: Failed) => DEAD.includes(e.code ?? '');
/** Qué pasó y a dónde ir. `other`: pedir uno nuevo, si con eso se arregla. `enter`: puede que ya tenga cuenta, y entrar va primero. */
function LinkFailed({ e, retry, other, enter: first = false }: { e: Failed; retry: () => void; other: { label: string; path: string } | null; enter?: boolean }) {
  const again: Act | null = !isDead(e) ? { label: t('chat.retry'), run: retry } : other && { label: other.label, run: () => navigate(other.path, true) };
  const acts: Act[] = !again ? [{ label: t('auth.backToLogin'), run: toLogin }] : first && isDead(e) ? [{ label: t('auth.login'), run: toLogin }, again] : [again, { label: t('auth.backToLogin'), run: toLogin }];
  return (
    <>
      <div className="error" role="alert">{e.text}</div>
      {acts.map((a, i) => <button key={a.label} className={i ? 'btn' : 'btn primary'} onClick={a.run}>{a.label}</button>)}
    </>
  );
}

/** /confirmar/:token — el enlace del correo: muestra a qué empresa entra, o entre qué escoge, y crea la cuenta al tocar el botón. */
export function ConfirmSignupScreen({ token }: { token: string }) {
  const [p, setP] = useState<SignupConfirmPreviewDTO | null>(null);
  const [error, setError] = useState<Failed | null>(null);
  const [busy, setBusy] = useState(false);
  /** Esta cuenta no se pidió aquí: quien abre el enlace escribe la contraseña con la que va a entrar, y la de quien la pidió no sirve. */
  const [elsewhere, setElsewhere] = useState(false);
  const look = useCallback(() => {
    setError(null);
    client.previewSignupConfirmation(token).then((x) => { setP(x); if (!keyFor(x.email)) setElsewhere(true); }).catch((e) => setError(failed(e)));
  }, [token]);
  useEffect(look, [look]);
  // Se confirma con un toque (no al abrir): los antivirus del correo abren los enlaces solos.
  const confirm = (join: boolean, password?: string) => {
    setBusy(true); setError(null);
    client.confirmSignup(token, { join, ...(password ? { password } : { key: keyFor(p!.email) }) })
      .then((r) => { keepKey(p!.email, null); navigate(r.next?.startsWith('/c/') ? r.next : '/', true); })
      .catch((e) => {
        setBusy(false);
        // Aquí se pidió otra con este mismo correo, no esta.
        if (e?.code === 'password_needed') { setElsewhere(true); return; }
        setError(failed(e));
        // Alguien abrió una empresa con su dominio mientras leía: ahora sí hay que escoger.
        if (e?.code === 'confirm_choose') client.previewSignupConfirmation(token).then(setP).catch(() => {});
      });
  };
  return (
    <Frame>
      {error && (!p || isDead(error)) ? <LinkFailed e={error} retry={look} enter={error.code === 'not_found'} other={error.code === 'confirm_expired' || error.code === 'not_found' ? { label: t('auth.createAccount'), path: '/signup' } : null} />
        : !p ? <p className="muted">{t('common.wait')}</p>
        : <ConfirmChoice p={p} busy={busy} elsewhere={elsewhere} error={error && (error.code === 'confirm_choose' ? t('err.confirm_choose') : error.text)} confirm={confirm} />}
    </Frame>
  );
}

interface ConfirmProps { p: SignupConfirmPreviewDTO; busy: boolean; elsewhere: boolean; error: string | null; confirm: (join: boolean, password?: string) => void }
/** Nadie queda en el equipo de una empresa que no se sabe si es la suya sin decir que lo es: la que solo probó su dominio con un correo, o la que lo invitó sin comprobarlo. */
export function ConfirmChoice({ p, busy, elsewhere, error, confirm }: ConfirmProps) {
  const [password, setPassword] = useState('');
  const form = useRef<HTMLFormElement>(null), { join } = p, org = join?.orgName ?? p.orgName ?? '';
  const go = (yes: boolean) => { if (!elsewhere) confirm(yes); else if (!form.current || form.current.reportValidity()) confirm(yes, password); };
  return (
    // Con Enter no se escoge empresa: eso se toca.
    <form ref={form} onSubmit={(e) => { e.preventDefault(); if (!join) go(false); }}>
      <h2>{t('confirm.hi', { name: p.name.split(' ')[0] ?? p.name })}</h2>
      <p>{join?.invited ? t('confirm.team', { org }) : join ? t('confirm.choose', { org, domain: join.domain }) : !org ? t('confirm.account')
        : t(!p.joining ? 'confirm.create' : p.orgDomain === undefined ? 'confirm.join' : 'confirm.joinTeam', { org })}</p>
      <OrgProof org={org} domain={join ? join.orgDomain : p.orgDomain} />
      {join && <p className="small muted">{t(join.invited ? 'confirm.teamHint' : 'confirm.chooseHint')}</p>}
      {p.group && <p>{t('confirm.group', { group: p.group.name, name: p.group.by })}</p>}
      {!elsewhere ? <div className="small muted auth-mail">{p.email}</div> : <>
        <p>{t('confirm.elsewhere')}</p>
        <label className="field"><span>{t('auth.email')}</span><input className="input" type="email" autoComplete="username" readOnly value={p.email} /></label>
        <label className="field"><span>{t('auth.password')}</span><input className="input" type="password" autoComplete="new-password" required minLength={10} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
          <small className="hint">{t('auth.passwordHint')}</small></label>
      </>}
      {error && <div className="error" role="alert">{error}</div>}
      <button type="button" className="btn primary" disabled={busy} onClick={() => go(!!join)}>{busy ? t('common.wait') : join ? t('confirm.joinIt', { org }) : t('confirm.button')}</button>
      {join && <button type="button" className="btn" disabled={busy} onClick={() => go(false)}>{t(p.orgName ? 'confirm.openMine' : 'confirm.notMine')}</button>}
      {join && p.orgName && <p className="small muted">{t('confirm.openName', { org: p.orgName })}</p>}
      <p className="small muted">{t('confirm.notYou')}</p>
    </form>
  );
}

/** Contraseña olvidada: /clave pide el correo con el enlace, y /clave/:token, el de ese correo, pone la nueva. */
export function PasswordScreen({ token }: { token: string | null }) {
  return <Frame>{token ? <NewPassword token={token} /> : <AskPassword />}</Frame>;
}

function AskPassword() {
  const [opts, setOpts] = useState<SignupOptionsDTO | null | undefined>(undefined);
  const [email, setEmail] = useState(() => typed || client.getState().data?.me.email || '');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { typed = ''; client.signupOptions().catch(() => null).then(setOpts); }, []);
  const ask = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await client.passwordForgot(email.trim(), getLang()); setSent(true); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  if (opts === undefined) return <p className="muted">{t('common.wait')}</p>;
  // Sin saberlo (no contestó) se deja pedir: si no salen correos, el servidor lo dice.
  if (opts && !opts.mail) return <NoMail opts={opts} />;
  if (sent) return (
    <>
      <h2>📬 {t('confirm.checkTitle')}</h2>
      <p role="status">{t('pw.sent', { email: email.trim() })}</p>
      <p className="small muted">{t('pw.sentSpam')}</p>
      <button className="btn" onClick={() => setSent(false)}>{t('confirm.changeEmail')}</button>
      <button className="btn ghost" onClick={toLogin}>{t('auth.backToLogin')}</button>
    </>
  );
  return (
    <>
      <div className="auth-head"><h1>{t('pw.title')}</h1><p>{t('pw.lead')}</p></div>
      <form onSubmit={ask}>
        <label className="field"><span>{t('auth.email')}</span><input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy}>{t(busy ? 'common.wait' : 'pw.send')}</button>
      </form>
      <button className="btn ghost" onClick={toLogin}>{t('auth.backToLogin')}</button>
    </>
  );
}

/** Sin correos no hay cómo mandar el enlace: se dice cómo entrar, y solo con lo que este servidor tiene. */
export function NoMail({ opts }: { opts: SignupOptionsDTO }) {
  const how = ssoNames(opts);
  return (
    <>
      <div className="auth-head"><h1>{t('pw.title')}</h1><p>{t('pw.noMail')}</p></div>
      {how && <p>{t('pw.noMailSso', { how })}</p>}
      <p>{t(how ? 'pw.noMailElse' : 'pw.noMailLater')}</p>
      <button className="btn primary" onClick={toLogin}>{t('auth.backToLogin')}</button>
    </>
  );
}

function NewPassword({ token }: { token: string }) {
  const [email, setEmail] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<Failed | null>(null);
  const [busy, setBusy] = useState(false);
  const look = useCallback(() => { setError(null); client.previewPasswordReset(token).then((p) => setEmail(p.email)).catch((e) => setError(failed(e))); }, [token]);
  useEffect(look, [look]);
  const change = (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    client.resetPassword(token, password).then(() => navigate('/', true)).catch((err) => { setError(failed(err)); setBusy(false); });
  };
  if (error && (!email || isDead(error))) return <LinkFailed e={error} retry={look} other={error.code === 'reset_sso_only' ? null : { label: t('pw.again'), path: '/clave' }} />;
  if (!email) return <p className="muted">{t('common.wait')}</p>;
  return (
    <>
      <div className="auth-head"><h1>{t('pw.newTitle')}</h1><p className="auth-mail">{t('pw.for', { email })}</p></div>
      <form onSubmit={change}>
        <label className="field"><span>{t('pw.new')}</span><input className="input" type="password" autoComplete="new-password" required minLength={10} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
          <small className="hint">{t('auth.passwordHint')} {t('pw.closes')}</small></label>
        {error && <div className="error" role="alert">{error.text}</div>}
        <button className="btn primary" disabled={busy}>{t(busy ? 'common.wait' : 'pw.change')}</button>
      </form>
    </>
  );
}
