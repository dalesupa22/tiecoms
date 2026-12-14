import { useEffect, useState, type FormEvent } from 'react';
import type { OrgInvitationPreviewDTO } from '@tiecoms/contracts';
import { client, isDesktop, platform } from '../app-client.ts';
import { errorText, t } from '../i18n.ts';
import { sharedPath } from '../app-links.ts';
import { asset, navigate, queryParam } from '../router.ts';
import { connect as connectCalendar } from './Meetings.tsx';

/** Con qué se entró (Google o Microsoft): al volver se ofrece conectar ese mismo calendario. */
const SSO_PROVIDER = 'chaggu:sso-provider';
const askKey = (userId: string) => `chaggu:cal-ask:${userId}`;
const safe = <T,>(fn: () => T, fallback: T) => { try { return fn(); } catch { return fallback; } };

export function AuthScreen({ mode, after }: { mode: 'login' | 'signup'; after?: string }) {
  const orgToken = new URLSearchParams(location.search).get('org') ?? undefined;
  const [orgInvite, setOrgInvite] = useState<OrgInvitationPreviewDTO | null>(null);
  const [f, setF] = useState({ name: '', email: '', password: '', orgName: '', title: '' });
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  /** Correo corporativo: la cuenta nace al confirmar el correo (docs/REGISTRO.md). */
  const [confirmSent, setConfirmSent] = useState<{ email: string; orgName?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const joining = mode === 'signup' && !!orgToken;

  useEffect(() => {
    if (!joining) return;
    client.previewOrgInvitation(orgToken!).then((p) => { setOrgInvite(p); if (p.email) setF((x) => ({ ...x, email: p.email! })); }).catch((e) => setError(errorText(e)));
  }, [joining, orgToken]);

  // Llega desde el correo de invitación a un espacio: el correo invitado ya viene escrito.
  useEffect(() => {
    const m = /^\/invite\/([^/?#]+)/.exec(after ?? '');
    if (joining || !m) return;
    client.previewInvitation(decodeURIComponent(m[1]!)).then((p) => { if (p.email) setF((x) => (x.email ? x : { ...x, email: p.email! })); }).catch(() => {});
  }, [joining, after]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await client.login(f.email, f.password);
      else await client.signup({
        name: f.name, email: f.email, password: f.password, title: f.title || undefined,
        ...(after && after.startsWith('/') && !after.startsWith('//') ? { next: after } : {}),
        ...(joining ? { orgInviteToken: orgToken } : f.orgName.trim() ? { orgName: f.orgName.trim() } : {}),
      });
      navigate(after ?? '/', true);
    } catch (err: any) {
      if (err?.code === 'email_confirm_sent') setConfirmSent({ email: err.details?.email ?? f.email, orgName: err.details?.orgName });
      else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const q = after ? `?next=${encodeURIComponent(after)}` : '';
  async function sso(provider: 'google' | 'microsoft') {
    if (mode === 'signup' && !joining && !f.orgName.trim()) { setError(t('auth.ssoNeedsCompany')); return; }
    setBusy(true);
    setError(null);
    try {
      const url = await client.ssoStartUrl(provider, {
        next: after, ...(joining ? { orgInviteToken: orgToken } : mode === 'signup' ? { orgName: f.orgName.trim() } : {}),
        ...(isDesktop ? { redirectScheme: 'chaggu' as const } : {}),
      });
      if (!isDesktop) { safe(() => sessionStorage.setItem(SSO_PROVIDER, provider), undefined); location.assign(url); return; }
      // Escritorio: Google no deja entrar desde un WebView; se abre el navegador y vuelve por chaggu://auth/callback.
      await (window as any).__TAURI_INTERNALS__.invoke('plugin:opener|open_url', { url });
      setInfo(t('auth.ssoInBrowser'));
      setBusy(false);
    } catch (err: any) {
      setError(errorText(err));
      setBusy(false);
    }
  }
  if (confirmSent) return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo.svg')} alt="chaggu" width={180} height={78} />
        <h2 style={{ margin: 0 }}>📬 {t('confirm.checkTitle')}</h2>
        <p style={{ margin: 0 }}>{confirmSent.orgName ? t('confirm.checkJoin', { email: confirmSent.email, org: confirmSent.orgName }) : t('confirm.checkCreate', { email: confirmSent.email })}</p>
        <p className="small muted" style={{ margin: 0 }}>{t('confirm.checkSpam')}</p>
        <button className="btn" onClick={() => setConfirmSent(null)}>{t('confirm.changeEmail')}</button>
      </div>
    </div>
  );
  return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo-animado.svg')} alt="chaggu" width={220} height={96} />
        <p className="muted" style={{ fontSize: 16, margin: 0 }}>{t('brand.tagline')}</p>
        {joining && orgInvite && (
          <div className="card" style={{ padding: 14 }}>
            <b>{t('auth.joining', { org: orgInvite.orgName })}</b>
            <div className="small muted">{orgInvite.valid ? t('auth.joiningBy', { name: orgInvite.invitedByName }) : t('auth.inviteInvalid')}</div>
            {orgInvite.valid && !!orgInvite.groupNames?.length && <div className="small muted">{t('auth.joiningGroups', { groups: orgInvite.groupNames.join(', ') })}</div>}
          </div>
        )}
        {/* En móvil el SSO lo hacen las apps nativas; aquí la web y el escritorio (este por el navegador del sistema). */}
        {(platform === 'web' || isDesktop) && (
          <div className="sso">
            {mode === 'signup' && !joining && <label className="field"><span>{t('auth.company')}</span><input className="input" autoComplete="organization" value={f.orgName} onChange={set('orgName')} placeholder={t('auth.companyPh')} /><small className="hint">{t('auth.companyHint')}</small></label>}
            <button type="button" className="btn sso-btn" disabled={busy} onClick={() => sso('google')}><GoogleMark /> {t('auth.withGoogle')}</button>
            <button type="button" className="btn sso-btn" disabled={busy} onClick={() => sso('microsoft')}><MicrosoftMark /> {t('auth.withMicrosoft')}</button>
            <div className="sso-or"><span>{t('auth.orEmail')}</span></div>
          </div>
        )}
        <form onSubmit={submit}>
          {mode === 'signup' && (
            <>
              <label className="field"><span>{t('auth.name')}</span><input className="input" autoComplete="name" required value={f.name} onChange={set('name')} /></label>
              {!joining && platform !== 'web' && <label className="field"><span>{t('auth.company')}</span><input className="input" autoComplete="organization" required value={f.orgName} onChange={set('orgName')} placeholder={t('auth.companyPh')} /></label>}
              <label className="field"><span>{t('auth.title')}</span><input className="input" autoComplete="organization-title" value={f.title} onChange={set('title')} /></label>
            </>
          )}
          <label className="field"><span>{t('auth.email')}</span><input className="input" type="email" autoComplete="email" required value={f.email} onChange={set('email')} /></label>
          <label className="field"><span>{t('auth.password')}</span><input className="input" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'signup' ? 10 : 1} value={f.password} onChange={set('password')} />
            {mode === 'signup' && <small className="hint">{t('auth.passwordHint')}</small>}
          </label>
          {error && <div className="error" role="alert">{error}</div>}
          {info && !error && <div className="small muted" role="status">{info}</div>}
          <button className="btn primary" disabled={busy || (joining && orgInvite?.valid === false)}>{busy ? t('common.wait') : mode === 'login' ? t('auth.login') : joining ? t('auth.signupJoin') : t('auth.signup')}</button>
        </form>
        <div className="auth-switch">
          {mode === 'login'
            ? <>{t('auth.noAccount')} <a href={asset(`/signup${q}`)} onClick={(e) => { e.preventDefault(); navigate(`/signup${q}`); }}>{t('auth.createAccount')}</a></>
            : <>{t('auth.haveAccount')} <a href={asset(`/login${q}`)} onClick={(e) => { e.preventDefault(); navigate(`/login${q}`); }}>{t('auth.login')}</a></>}
        </div>
      </div>
    </div>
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

/** Regreso de Google/Microsoft: /auth/sso?code=… o ?error=…&message=… */
export function SsoReturnScreen() {
  const [error, setError] = useState<string | null>(null);
  /** Después de entrar con Google o Microsoft se pide, una vez, acceso a ese calendario (citas sin cruces, eventos en su agenda). */
  const [ask, setAsk] = useState<{ provider: 'google' | 'microsoft'; next: string } | null>(null);
  useEffect(() => {
    const code = queryParam('code');
    const next = queryParam('next');
    const failed = queryParam('error');
    if (failed) { setError(errorText({ code: failed, message: queryParam('message') })); return; }
    if (!code) { setError(t('err.sso_failed')); return; }
    // El código es de un solo uso: se quita de la barra de direcciones antes de canjearlo.
    history.replaceState(null, '', location.pathname);
    const to = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
    const provider = safe(() => sessionStorage.getItem(SSO_PROVIDER), null);
    safe(() => sessionStorage.removeItem(SSO_PROVIDER), undefined);
    client.ssoComplete(code).then(async () => {
      const me = client.getState().data?.me.id;
      // Con un destino explícito, posponer la invitación opcional al calendario.
      // Su autorización vuelve a Ajustes y se perdería el mensaje que abrió la persona.
      const target = new URL(to, location.href);
      if (!sharedPath(target.pathname, target.search) && (provider === 'google' || provider === 'microsoft') && me && !safe(() => localStorage.getItem(askKey(me)), null)) {
        const c = (await client.meetingConnections().catch(() => [])).find((x) => x.provider === provider);
        if (c?.available && c.status !== 'active') { setAsk({ provider, next: to }); return; }
      }
      navigate(to, true);
    }).catch((e) => setError(errorText(e)));
  }, []);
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

/** /confirmar/:token — el enlace del correo: muestra a qué empresa entra y crea la cuenta al tocar «Confirmar». */
export function ConfirmSignupScreen({ token }: { token: string }) {
  const [p, setP] = useState<{ email: string; name: string; orgName: string | null; joining: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { client.previewSignupConfirmation(token).then(setP).catch((e) => setError(errorText(e))); }, [token]);
  // Se confirma con un toque (no al abrir): los antivirus del correo abren los enlaces solos.
  const confirm = () => {
    setBusy(true);
    client.confirmSignup(token).then((r) => navigate(r?.next && r.next.startsWith('/c/') ? r.next : '/', true)).catch((e) => { setError(errorText(e)); setBusy(false); });
  };
  return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo.svg')} alt="chaggu" width={180} height={78} />
        {error ? <>
            <div className="error" role="alert">{error}</div>
            <button className="btn primary" onClick={() => navigate('/login', true)}>{t('auth.backToLogin')}</button>
          </>
          : !p ? <p className="muted">{t('common.wait')}</p>
          : <>
              <h2 style={{ margin: 0 }}>{t('confirm.hi', { name: p.name.split(' ')[0] ?? p.name })}</h2>
              <p style={{ margin: 0 }}>{p.joining && p.orgName ? t('confirm.join', { org: p.orgName }) : t('confirm.create', { org: p.orgName ?? '' })}</p>
              <div className="small muted">{p.email}</div>
              <button className="btn primary" disabled={busy} onClick={confirm}>{t('confirm.button')}</button>
            </>}
      </div>
    </div>
  );
}
