import { useCallback, useEffect, useState } from 'react';
import type { InvitationPreviewDTO } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { errorText, t } from '../i18n.ts';
import { asset, navigate } from '../router.ts';
import { invitedBy } from '../signup.ts';
import { InvitePreviewText, whereInvited } from './Groups.tsx';

export function InviteScreen({ token }: { token: string }) {
  const status = useClient((s) => s.status);
  const me = useClient((s) => s.data?.me);
  const [inv, setInv] = useState<InvitationPreviewDTO | null>(null);
  /** No abrió: ya no existe (`gone`), o solo falló la conexión. */
  const [lost, setLost] = useState<{ gone: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Ya no sirve, y con esta sesión tampoco está adentro. */
  const [outside, setOutside] = useState(false);

  const look = useCallback(() => {
    setLost(null);
    client.previewInvitation(token).then(setInv).catch((e) => { const gone = e?.status === 404; setLost({ gone, text: gone ? t('signup.dead') : errorText(e) }); });
  }, [token]);
  useEffect(look, [look]);
  // Vuelve por el enlace con el que entró hace meses: si sigue en ese grupo, el servidor la lleva allá.
  const dead = !!inv && !inv.valid, checking = dead && status === 'ready' && !outside;
  useEffect(() => { if (checking) client.acceptInvitation(token).then((r) => navigate(whereInvited(r), true)).catch(() => setOutside(true)); }, [checking, token]);

  async function accept() {
    setBusy(true);
    try {
      const r = await client.acceptInvitation(token);
      navigate(whereInvited(r), true);
    } catch (e: any) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const next = `/invite/${encodeURIComponent(token)}`, by = inv && invitedBy(inv);
  /** Con una que ya no sirve queda entrar: quien la usó tiene cuenta. */
  const go = (to: string) => <button className="btn primary" onClick={() => navigate(status === 'ready' ? '/' : to)}>{t(status === 'ready' ? 'share.openApp' : 'auth.login')}</button>;

  return (
    <div className="auth">
      <div className="auth-card">
        <img src={asset('/chaggu-logo.svg')} alt="chaggu" width={190} height={83} />
        {(lost ?? error) && <div className="error" role="alert">{lost?.text ?? error}</div>}
        {lost && (lost.gone ? go('/login') : <button className="btn primary" onClick={look}>{t('chat.retry')}</button>)}
        {(!inv || checking) && !lost && <div className="muted">{t('common.loading')}</div>}
        {inv && !checking && (
          <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="eyebrow">{t('invite.title')}</div>
            <InvitePreviewText inv={inv} />
            {inv.email && <div className="hint">{t('invite.forEmail', { email: inv.email })}</div>}
            {dead && <><div className="error" role="alert">{t('invite.invalid')}</div>{go(`/login?next=${encodeURIComponent(next)}`)}</>}
            {inv.valid && status === 'ready' && (
              <>
                <div className="hint">{t(inv.community ? 'cm.joinAs' : 'invite.as', { name: me?.name ?? '' })}</div>
                <button className="btn primary" disabled={busy} onClick={accept}>{busy ? t('invite.accepting') : t('invite.accept')}</button>
              </>
            )}
            {inv.valid && status === 'anonymous' && (
              <>{by !== 'me' && <div className="hint">{t(by === 'account' ? 'invite.accountOnly' : by === 'work' ? 'invite.workOnly' : 'invite.anyMail')}</div>}
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {/* Invitación a la empresa: el registro entra a la empresa y a sus grupos con el mismo token. */}
                {by !== 'account' && <button className="btn primary" onClick={() => navigate(inv.kind === 'org' ? `/signup?org=${encodeURIComponent(token)}` : `/signup?next=${encodeURIComponent(next)}`)}>{t('auth.createAccount')}</button>}
                <button className={by === 'account' ? 'btn primary' : 'btn'} onClick={() => navigate(`/login?next=${encodeURIComponent(next)}`)}>{t('invite.have')}</button>
              </div></>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
